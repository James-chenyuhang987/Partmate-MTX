#!/usr/bin/env python3
"""伴奏 -> 逐拍和弦检测 (chroma 模板匹配)。
用法: python3 make_chords.py no_vocals.wav chords.json
ponytail: 24 个大小三和弦模板 + 碎段吸收, 不够准再上 madmom/CRF
"""
import sys, json
import numpy as np
import librosa

inst, out = sys.argv[1], sys.argv[2]
y, sr = librosa.load(inst, sr=22050, mono=True)
tempo, beats = librosa.beat.beat_track(y=y, sr=sr)
chroma = librosa.feature.chroma_cqt(y=y, sr=sr)
bf = librosa.util.fix_frames(beats, x_min=0, x_max=chroma.shape[1] - 1)
csync = librosa.util.sync(chroma, bf, aggregate=np.median)
btimes = librosa.frames_to_time(bf, sr=sr)

names = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B']
templates, labels = [], []
for r in range(12):
    for q, ivs in (('', [0, 4, 7]), ('m', [0, 3, 7])):
        t = np.zeros(12); t[[(r + i) % 12 for i in ivs]] = 1
        templates.append(t / np.linalg.norm(t)); labels.append(names[r] + q)
T = np.array(templates)
sims = T @ (csync / (np.linalg.norm(csync, axis=0, keepdims=True) + 1e-9))
best = sims.argmax(0)

segs = []
for i, b in enumerate(best[:len(btimes)]):
    t1 = float(btimes[i + 1]) if i + 1 < len(btimes) else float(btimes[i]) + 0.5
    if segs and segs[-1]['sym'] == labels[b]:
        segs[-1]['end'] = t1
    else:
        segs.append({'sym': labels[b], 'start': float(btimes[i]), 'end': t1})
merged = []
for s in segs:   # 短于 0.8s 的碎段并入前一段 (和弦不会两拍一换)
    if merged and s['end'] - s['start'] < 0.8:
        merged[-1]['end'] = s['end']
    else:
        merged.append(s)
json.dump(merged, open(out, 'w'))
print(f"{len(merged)} 段和弦, 前 8 段: " + " ".join(s['sym'] for s in merged[:8]))
