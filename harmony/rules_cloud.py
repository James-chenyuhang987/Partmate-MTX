#!/usr/bin/env python3
"""调用 Modal 规则层。v2: flac 上下行 + 可选容器内导演 (单次往返)。
用法: rules_cloud.py vocals.wav 输出目录 [--directives d.json] [--director]
sections.json/chords.json 需在输出目录上级 ($OUT)。--director 时导演指令回写 $OUT/directives.json
"""
import io, os, sys
import numpy as np
import soundfile as sf
import modal

voc, out_dir = sys.argv[1], sys.argv[2]
directives = None
if '--directives' in sys.argv:
    directives = open(sys.argv[sys.argv.index('--directives') + 1]).read()
use_director = '--director' in sys.argv
base = os.path.dirname(os.path.abspath(out_dir))
os.makedirs(out_dir, exist_ok=True)

# 上行: wav -> 16bit flac, 体积减半以上
y, sr = sf.read(voc, dtype='float32')
buf = io.BytesIO()
sf.write(buf, y, sr, format='FLAC', subtype='PCM_16')

director = None
if use_director:
    hdir = os.path.dirname(os.path.abspath(__file__))
    director = {'base': os.environ.get('LLM_BASE_URL', 'https://ai.bnds.fun/v1'),
                'key': os.environ.get('LLM_API_KEY') or open(os.path.join(hdir, '.llm_key')).read().strip(),
                'model': os.environ.get('LLM_MODEL', 'gpt-5.4-mini')}

nc_path = os.path.join(base, 'notes_cache.json')
f = modal.Function.from_name("harmony-rules", "analyze_render")
files = f.remote(
    vocals=buf.getvalue(),
    sections=open(os.path.join(base, 'sections.json')).read(),
    chords=open(os.path.join(base, 'chords.json')).read(),
    directives=directives,
    notes_cache=open(nc_path).read() if os.path.exists(nc_path) else None,
    director=director,
)
for name, data in files.items():
    if name.endswith('.flac'):   # 下行: flac -> wav (下游按 RAW_*.wav 找文件)
        a, asr = sf.read(io.BytesIO(data), dtype='float32')
        sf.write(os.path.join(out_dir, name.replace('.flac', '.wav')), a, asr)
    elif name == 'notes.json':
        open(nc_path, 'wb').write(data)
    elif name == 'directives.json':
        open(os.path.join(base, 'directives.json'), 'wb').write(data)
    else:
        open(os.path.join(out_dir, name), 'wb').write(data)
print(f"[rules-cloud] {len(files)} 个文件 -> {out_dir}")
