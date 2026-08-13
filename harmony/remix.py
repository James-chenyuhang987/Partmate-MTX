#!/usr/bin/env python3
"""把 (SVC 转换后的) 和声 stems 过 BGV 链混音。复用 harmony_poc 的处理函数。
用法: python3 remix.py lead.wav out_dir stem1.wav stem2.wav ... [--instrumental inst.wav]
"""
import sys, os
import numpy as np
import soundfile as sf
from scipy import signal as sps
from harmony_poc import SR, load_mono, bgv_chain, pan_stereo, plate_ir, lufs_ish

args = [a for a in sys.argv[1:] if not a.startswith('--')]
inst_path, bed_path, dirs_path, masks = None, None, None, []
if '--directives' in sys.argv:
    dirs_path = sys.argv[sys.argv.index('--directives') + 1]
    args.remove(dirs_path) if dirs_path in args else None
if '--instrumental' in sys.argv:
    inst_path = sys.argv[sys.argv.index('--instrumental') + 1]
    args.remove(inst_path)
if '--bed' in sys.argv:   # 原曲直接做底, 分离人声只用于分析/SVC, 主唱零分离损伤
    bed_path = sys.argv[sys.argv.index('--bed') + 1]
    args.remove(bed_path)
if '--masks' in sys.argv:
    k = sys.argv.index('--masks') + 1
    while k < len(sys.argv) and not sys.argv[k].startswith('--'):
        masks.append(sys.argv[k]); args.remove(sys.argv[k]); k += 1

lead_path, out_dir, stems = args[0], args[1], args[2:]
os.makedirs(out_dir, exist_ok=True)
y = load_mono(lead_path)


def align_to(x, ref, max_ms=250):
    """SVC 重合成有整体时间漂移, 包络互相关测出后补偿"""
    d = 64
    a, b = np.abs(ref[::d]), np.abs(x[::d])
    n = min(len(a), len(b)); a, b = a[:n], b[:n]
    w = int(max_ms / 1000 * SR / d)
    lag = max(range(-w, w + 1), key=lambda k: np.dot(a[w:n-w], b[w+k:n-w+k])) * d
    if lag > 0:   return np.concatenate([x[lag:], np.zeros(lag, x.dtype)])
    if lag < 0:   return np.concatenate([np.zeros(-lag, x.dtype), x[:lag]])
    return x


def gate_by(x, ref, thresh_db=-58, dilate_ms=120, pre_ms=320):
    """SVC 静音段产生底噪, 用 RAW 掩膜门掉。
    阈值 -58: 字头清辅音很轻, 阈值太高会掐头; pre_ms: 掩膜前移提前开门"""
    env = np.abs(sps.lfilter(*sps.butter(2, 20 / (SR / 2), 'low'), np.abs(ref)))
    mask = (env > 10 ** (thresh_db / 20)).astype(np.float32)
    mask = np.roll(mask, -int(SR * pre_ms / 1000)); mask[-int(SR * pre_ms / 1000):] = 0
    from scipy.ndimage import uniform_filter1d
    n = int(SR * dilate_ms / 1000)
    mask = (uniform_filter1d(mask, 2 * n) * 2).clip(0, 1)   # 膨胀+平滑, O(n)
    return x * mask


bus = np.zeros((len(y), 2), np.float32)
pans = [-0.6, 0.6, -0.25, 0.25]
for i, p in enumerate(stems):
    x = load_mono(p)
    x = np.pad(x, (0, max(0, len(y) - len(x))))[:len(y)]
    if i < len(masks):
        ref = load_mono(masks[i])
        ref = np.pad(ref, (0, max(0, len(y) - len(ref))))[:len(y)]
        if os.path.abspath(p) != os.path.abspath(masks[i]):
            x = align_to(x, ref)
        x = gate_by(x, ref)
    bus += pan_stereo(bgv_chain(x, SR, gain_db=-4.5), pans[i % len(pans)])

ir = plate_ir(SR, decay=1.1)
wet = np.stack([sps.fftconvolve(bus[:, c], ir)[:len(bus)] for c in range(2)], 1)
bus = bus + 0.16 * wet.astype(np.float32)

# ① 段落电平自动化: 导演的 gain_db 生效 (500ms 缓变)
if dirs_path and os.path.exists(dirs_path):
    import json
    genv = np.zeros(len(bus), np.float32)
    for sec in json.load(open(dirs_path)).get('sections', []):
        a, b = int(sec['start'] * SR), min(len(bus), int(sec['end'] * SR))
        genv[a:b] = float(sec.get('gain_db', 0))
    from scipy.ndimage import uniform_filter1d
    genv = uniform_filter1d(genv, int(0.5 * SR))   # O(n), np.convolve 在这里是 O(n*k) 灾难

    bus *= (10 ** (genv / 20))[:, None]

# ② 主唱侧链让位: 主唱响时 BGV 退 0~2dB, 贴合呼吸
env = np.abs(sps.lfilter(*sps.butter(2, 8 / (SR / 2), 'low'), np.abs(y))).astype(np.float32)
ref95 = np.percentile(env[env > 1e-4], 95) if (env > 1e-4).any() else 1.0
duck = 10 ** (-2.0 * np.clip(env / (ref95 + 1e-9), 0, 1) / 20)
bus *= duck[:, None]

sf.write(os.path.join(out_dir, 'BGV_bus.wav'), bus, SR)

if bed_path:
    import librosa as _lr
    bed, bsr = sf.read(bed_path, dtype='float32', always_2d=True)
    if bed.shape[1] == 1:
        bed = np.repeat(bed, 2, axis=1)
    if bsr != SR:
        bed = _lr.resample(bed.T, orig_sr=bsr, target_sr=SR).T
    n = min(len(bed), len(bus))
    mix = bed[:n] * 0.9 + bus[:n]
else:
    mix = np.stack([y, y], 1) * 0.9 + bus
    if inst_path:
        inst = load_mono(inst_path)
        n = min(len(inst), len(mix))
        mix = mix[:n] + np.stack([inst[:n], inst[:n]], 1) * 0.9
peak = np.abs(mix).max()
if peak > 0.99:
    mix = mix / peak * 0.99
sf.write(os.path.join(out_dir, 'MIX.wav'), mix, SR)
print(f"[remix] {out_dir}/MIX.wav  {lufs_ish(mix):.1f} dBFS(RMS)")
