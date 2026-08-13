#!/usr/bin/env python3
"""'Ooh' 铺底声部原型: 从主唱里取最长的稳定元音, 循环+变调到和弦音, 铺成长音垫。
用法: make_pad.py vocals.wav plan.json chords.json 起始s 结束s out_pad.wav
ponytail: 循环拼贴而非真时间拉伸, 垫子藏在混响后面够用; 不够再上 WORLD/SVC
"""
import json, sys
import numpy as np
import soundfile as sf
sys.path.insert(0, __file__.rsplit('/', 1)[0])
from harmony_poc import SR, load_mono, shift_full

MIDI_A4 = 69


def main():
    voc, plan_f, chords_f, t0, t1, out_f = sys.argv[1:7]
    t0, t1 = float(t0), float(t1)
    y = load_mono(voc)
    plan = json.load(open(plan_f))
    notes = plan[0]['notes']
    chords = [c for c in json.load(open(chords_f))
              if c['end'] > t0 and c['start'] < t1 and c.get('sym') not in (None, '-', 'N')]

    # 元音原料: 全曲最长的音符 (中段最稳)
    src = max(notes, key=lambda n: n['end'] - n['start'])
    s, e = src['start'], src['end']
    seg = y[s + (e - s) // 4: e - (e - s) // 4].copy()
    src_midi = src['lead_midi'] + src['semitones'] * 0   # lead 原音高
    src_midi = src['lead_midi']
    med = float(np.median([n['lead_midi'] for n in notes]))

    def loop_fill(seg, n_samples):
        """交叠循环把元音铺满时长"""
        fade = min(len(seg) // 3, int(0.3 * SR))
        w = np.ones(len(seg), np.float32)
        w[:fade] = np.linspace(0, 1, fade); w[-fade:] = np.linspace(1, 0, fade)
        seg = seg * w
        hop = len(seg) - fade
        out = np.zeros(n_samples + len(seg), np.float32)
        pos = 0
        while pos < n_samples:
            out[pos:pos + len(seg)] += seg
            pos += hop
        return out[:n_samples]

    pad = np.zeros(len(y), np.float32)
    for c in chords:
        a = int(max(c['start'], t0) * SR)
        b = int(min(c['end'], t1) * SR)
        if b - a < int(0.5 * SR):
            continue
        root_pc = __import__('harmony_poc').parse_chord(c['sym'])
        if not root_pc:
            continue
        # 垫子音 = 和弦根音+五音, 放在主唱中位下方 5-12 半音的舒适带
        from harmony_poc import PC_NAMES
        root = PC_NAMES.get(c['sym'][0].upper() + (c['sym'][1] if len(c['sym']) > 1 and c['sym'][1] in '#b' else '').replace('b', 'B'), 0)
        for iv, g in ((0, 1.0), (7, 0.7)):
            pc = (root + iv) % 12
            tgt = med - 6
            m = int(tgt - ((tgt - pc) % 12))   # pc 对齐且 <= med-6
            semis = m - src_midi
            while semis > 4: semis -= 12
            while semis < -16: semis += 12
            body = loop_fill(seg, b - a)
            body = shift_full(np.pad(body, (0, 4096)), SR, semis)[:b - a]
            fade = min(int(0.6 * SR), (b - a) // 3)
            w = np.ones(b - a, np.float32)
            w[:fade] = np.sin(np.linspace(0, np.pi / 2, fade)) ** 2
            w[-fade:] = np.cos(np.linspace(0, np.pi / 2, fade)) ** 2
            pad[a:b] += body * w * g * 0.5
    peak = np.abs(pad).max()
    if peak > 0.9:
        pad *= 0.9 / peak
    sf.write(out_f, pad, SR)
    print(f"[pad] {t0:.0f}-{t1:.0f}s, {len(chords)} 个和弦段 -> {out_f}")


if __name__ == '__main__':
    main()
