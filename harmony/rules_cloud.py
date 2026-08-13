#!/usr/bin/env python3
"""调用 Modal 上的规则层 (转谱+编排+渲染)。
用法: rules_cloud.py vocals.wav 输出目录 [--directives d.json]
输出目录会得到 RAW_*.wav / plan.json / notes.json (缓存供导演二次编排)
需要 sections.json / chords.json 已在输出目录的上级 (即 $OUT)。
"""
import os, sys
import modal

voc, out_dir = sys.argv[1], sys.argv[2]
directives = None
if '--directives' in sys.argv:
    directives = open(sys.argv[sys.argv.index('--directives') + 1]).read()
base = os.path.dirname(os.path.abspath(out_dir))
os.makedirs(out_dir, exist_ok=True)

nc_path = os.path.join(base, 'notes_cache.json')
notes_cache = open(nc_path).read() if os.path.exists(nc_path) else None

f = modal.Function.from_name("harmony-rules", "analyze_render")
files = f.remote(
    vocals=open(voc, 'rb').read(),
    sections=open(os.path.join(base, 'sections.json')).read(),
    chords=open(os.path.join(base, 'chords.json')).read(),
    directives=directives,
    notes_cache=notes_cache,
)
for name, data in files.items():
    dst = nc_path if name == 'notes.json' else os.path.join(out_dir, name)
    open(dst, 'wb').write(data)
print(f"[rules-cloud] {len(files)} 个文件 -> {out_dir}")
