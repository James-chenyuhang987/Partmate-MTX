#!/usr/bin/env python3
"""调用 Modal 上的 seed-vc。用法: svc_cloud.py 源.wav 参考.wav 输出.wav"""
import sys
import modal

src, ref, out = sys.argv[1], sys.argv[2], sys.argv[3]
f = modal.Function.from_name("harmony-svc", "convert")
data = f.remote(open(src, 'rb').read(), open(ref, 'rb').read())
open(out, 'wb').write(data)
print(f"[svc-cloud] {out}  {len(data)/1e6:.1f}MB")
