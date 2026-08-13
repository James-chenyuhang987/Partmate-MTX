#!/usr/bin/env python3
"""SVC 只转有声段: 抠出活动段拼紧凑音频 -> Modal 转换一次 -> 放回原位。
和声覆盖率 20-60%, 静音也过模型纯属烧钱烧时间。
用法: svc_compact.py 源.wav 参考.wav 输出.wav   (环境变量 SVC_APP / SVC_STEPS 同 svc_cloud)
"""
import os, sys
import numpy as np
import soundfile as sf
from scipy import signal as sps
import modal

SR = 44100
PAD = int(0.3 * SR)      # 段前后各留 0.3s 上下文
GAP = int(0.5 * SR)      # 拼接段之间隔 0.5s 静音, 转换后按同样位置切回

src_p, ref_p, out_p = sys.argv[1], sys.argv[2], sys.argv[3]
y, _ = sf.read(src_p, dtype='float32')
if y.ndim > 1:
    y = y.mean(1)

env = np.abs(sps.lfilter(*sps.butter(2, 20 / (SR / 2), 'low'), np.abs(y)))
act = env > 10 ** (-55 / 20)
# 活动段: 合并 <1s 的间隙
segs, s = [], None
i = 0
idx = np.flatnonzero(np.diff(act.astype(int)))
bounds = [0] + (idx + 1).tolist() + [len(y)]
for a, b in zip(bounds[:-1], bounds[1:]):
    if act[a]:
        if segs and a - segs[-1][1] < SR:
            segs[-1][1] = b
        else:
            segs.append([a, b])
segs = [[max(0, a - PAD), min(len(y), b + PAD)] for a, b in segs]

if not segs:
    sf.write(out_p, np.zeros_like(y), SR)
    print('[svc-compact] 全静音, 跳过转换')
    sys.exit(0)

compact, placemap, pos = [], [], 0
gap = np.zeros(GAP, np.float32)
for a, b in segs:
    compact.append(y[a:b]); compact.append(gap)
    placemap.append((a, pos, b - a))
    pos += (b - a) + GAP
compact = np.concatenate(compact)
ratio = len(compact) / len(y)
print(f"[svc-compact] {len(segs)} 段, 压缩到 {ratio:.0%}")

sf.write('/tmp/_svc_compact_in.wav', compact, SR)
f = modal.Function.from_name(os.environ.get('SVC_APP', 'harmony-svc'), 'convert')
data = f.remote(open('/tmp/_svc_compact_in.wav', 'rb').read(),
                open(ref_p, 'rb').read(), int(os.environ.get('SVC_STEPS', 100)))
open('/tmp/_svc_compact_out.wav', 'wb').write(data)
conv, csr = sf.read('/tmp/_svc_compact_out.wav', dtype='float32')
if conv.ndim > 1:
    conv = conv.mean(1)
if csr != SR:
    import librosa
    conv = librosa.resample(conv, orig_sr=csr, target_sr=SR)

out = np.zeros(len(y), np.float32)
fade = int(0.02 * SR)
for a, pos, ln in placemap:
    seg = conv[pos:pos + ln]
    if len(seg) < ln:
        seg = np.pad(seg, (0, ln - len(seg)))
    w = np.ones(ln, np.float32)
    w[:fade] = np.linspace(0, 1, fade); w[-fade:] = np.linspace(1, 0, fade)
    out[a:a + ln] += seg * w
sf.write(out_p, out, SR)
print(f"[svc-compact] {out_p}")
