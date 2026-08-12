#!/usr/bin/env python3
"""伴奏能量 -> 粗糙 verse/chorus 分段。副歌伴奏满、主歌薄。
用法: python3 make_sections.py no_vocals.wav sections_auto.json
ponytail: 能量阈值一刀切, 不够准就换 MSAF/结构分析, 现在先听效果
"""
import sys, json
import numpy as np
import librosa

inst_path, out_path = sys.argv[1], sys.argv[2]
y, sr = librosa.load(inst_path, sr=22050, mono=True)
rms = librosa.feature.rms(y=y, frame_length=4096, hop_length=sr)[0]   # 1 帧/秒
sm = np.convolve(rms, np.ones(5) / 5, 'same')                          # 5s 平滑
loud = sm > np.percentile(sm, 55)

# 连续段 + 吸收 <8s 的碎段
segs = []
for i, v in enumerate(loud):
    if segs and segs[-1][0] == v:
        segs[-1][2] = i + 1
    else:
        segs.append([v, i, i + 1])
merged = []
for s in segs:
    if s[2] - s[1] < 8 and merged:
        merged[-1][2] = s[2]
    else:
        merged.append(s)

sections = [{'name': 'chorus' if v else 'verse', 'start': float(a), 'end': float(b)}
            for v, a, b in merged]
for s in reversed(sections):          # 最后一个副歌 -> final (3 声部全开)
    if s['name'] == 'chorus':
        s['name'] = 'final'; break
for s in sections:                    # 第一个副歌 -> chorus1 (只进 1 声部接句尾)
    if s['name'] == 'chorus':
        s['name'] = 'chorus1'; break
json.dump(sections, open(out_path, 'w'), indent=1)
for s in sections:
    print(f"{s['start']:6.0f}-{s['end']:4.0f}s  {s['name']}")
