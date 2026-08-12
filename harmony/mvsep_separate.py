#!/usr/bin/env python3
"""MVSep API 分离 (BS Roformer 124 bands, 榜单第一)。
用法: python3 mvsep_separate.py song.mp3 输出目录/
输出: 输出目录/vocals.wav + no_vocals.wav (与 demucs 布局兼容)
token 读 MVSEP_API_TOKEN 环境变量或脚本同目录 .mvsep_token 文件
"""
import os, sys, time
import requests

HOST = 'https://hk.mvsep.com/api'   # 香港节点, 大陆延迟最低

def token():
    t = os.environ.get('MVSEP_API_TOKEN')
    if t:
        return t.strip()
    p = os.path.join(os.path.dirname(os.path.abspath(__file__)), '.mvsep_token')
    return open(p).read().strip()

def separate(song, out_dir):
    os.makedirs(out_dir, exist_ok=True)
    print(f"[mvsep] 上传 {os.path.basename(song)} ...")
    # 124 bands (add_opt1=171) 是 premium 专属, 免费档自动降级到默认 Roformer (SDR 11.89)
    for opts in ({'sep_type': 40, 'add_opt1': 171}, {'sep_type': 40}):
        r = requests.post(f'{HOST}/separation/create',
                          data={'api_token': token(), **opts},
                          files={'audiofile': open(song, 'rb')}, timeout=300)
        j = r.json()
        if r.ok and j.get('success'):
            break
        print(f"[mvsep] {opts} 被拒: {j.get('errors')}, 降级重试")
    else:
        raise SystemExit(f"[mvsep] 创建失败: {j}")
    h = j['data']['hash']
    print(f"[mvsep] 任务 {h}, 轮询中 ...")
    t0 = time.time()
    while True:
        time.sleep(8)
        g = requests.get(f'{HOST}/separation/get', params={'hash': h}, timeout=60).json()
        st = g.get('status')
        if st == 'done':
            break
        if st == 'failed':
            raise SystemExit(f"[mvsep] 处理失败: {g}")
        print(f"  {st} ({time.time()-t0:.0f}s)")
    import subprocess
    for f in g['data']['files']:
        name = f['url'].split('/')[-1].lower()
        kind = 'vocals' if '_vocals' in name else 'no_vocals'   # 命名: *_vocals / *_other
        tmp = os.path.join(out_dir, name)
        print(f"[mvsep] 下载 {name} -> {kind}.wav")
        with requests.get(f['url'], stream=True, timeout=600) as resp:
            resp.raise_for_status()
            with open(tmp, 'wb') as fh:
                for chunk in resp.iter_content(1 << 20):
                    fh.write(chunk)
        subprocess.run(['ffmpeg', '-v', 'quiet', '-y', '-i', tmp,
                        os.path.join(out_dir, f'{kind}.wav')], check=True)
        os.remove(tmp)
    print(f"[mvsep] 完成, 用时 {time.time()-t0:.0f}s")

if __name__ == '__main__':
    separate(sys.argv[1], sys.argv[2])
