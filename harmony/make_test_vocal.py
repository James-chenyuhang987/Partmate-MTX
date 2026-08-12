#!/usr/bin/env python3
"""合成一段"假唱"作为管线自检素材 —— 不是给人听的,只用来验证代码跑通。"""
import numpy as np, soundfile as sf
from scipy import signal as sps

SR = 44100
rng = np.random.default_rng(3)

# F# minor 里的一段旋律 (MIDI), None = 换气
MELODY = [(66,.5),(68,.5),(69,1.0),(None,.35),(71,.5),(69,.5),(66,1.2),(None,.5),
          (69,.5),(71,.5),(73,1.0),(None,.35),(71,.5),(69,.5),(68,1.4),(None,.6),
          (66,.4),(69,.4),(73,.4),(71,1.6),(None,.4)]

def formant(x, sr, freqs=(700,1220,2600), bws=(90,110,170)):
    out = np.zeros_like(x)
    for f, bw in zip(freqs, bws):
        b, a = sps.iirpeak(f / (sr / 2), f / bw)
        out += sps.lfilter(b, a, x)
    return out

sig = []
for midi, dur in MELODY:
    n = int(dur * SR)
    if midi is None:
        sig.append(rng.normal(0, 0.004, n))                      # 换气噪声
        continue
    t = np.arange(n) / SR
    vib = 1 + 0.006 * np.sin(2 * np.pi * 5.2 * t) * np.clip(t / 0.35, 0, 1)
    drift = 1 + rng.normal(0, 0.0015)
    f0 = 440 * 2 ** ((midi - 69) / 12) * vib * drift
    ph = 2 * np.pi * np.cumsum(f0) / SR
    src = sum(np.sin(k * ph) / k ** 1.4 for k in range(1, 26))    # 谐波源
    v = formant(src, SR)
    env = np.minimum(np.clip(t / 0.04, 0, 1), np.clip((dur - t) / 0.06, 0, 1))
    sig.append(v * env * 0.25)

y = np.concatenate(sig).astype(np.float32)
y += rng.normal(0, 0.0008, len(y))
y /= np.abs(y).max() * 1.15
sf.write('lead_test.wav', y, SR)
print(f"lead_test.wav  {len(y)/SR:.1f}s  {len(MELODY)} 事件")
