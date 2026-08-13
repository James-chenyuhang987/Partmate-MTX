#!/usr/bin/env python3
"""调用 Modal 上的 SVC。用法: svc_cloud.py 源.wav 参考.wav 输出.wav
环境变量 SVC_APP 选模型: harmony-svc (seed-vc, 默认) | harmony-svc-ying (YingMusic)"""
import os, sys
import modal

src, ref, out = sys.argv[1], sys.argv[2], sys.argv[3]
f = modal.Function.from_name(os.environ.get('SVC_APP', 'harmony-svc'), "convert")
data = f.remote(open(src, 'rb').read(), open(ref, 'rb').read(), int(os.environ.get('SVC_STEPS', 100)))
open(out, 'wb').write(data)
print(f"[svc-cloud] {out}  {len(data)/1e6:.1f}MB")
