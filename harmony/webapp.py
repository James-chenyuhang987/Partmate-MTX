#!/usr/bin/env python3
"""自动和声 Web UI: 上传歌曲 -> 自动生成和声 MIX
跑法: uvicorn webapp:app --host 127.0.0.1 --port 8018
任务 = /opt/harmony/jobs/<id>/ 目录, 无数据库; 单 worker 串行跑 (4核小机器)
"""
import os, re, subprocess, time, uuid
from concurrent.futures import ThreadPoolExecutor
from fastapi import FastAPI, UploadFile, File
from fastapi.responses import HTMLResponse, FileResponse, JSONResponse

HDIR = os.path.dirname(os.path.abspath(__file__))
JOBS = os.path.join(HDIR, 'jobs')
os.makedirs(JOBS, exist_ok=True)
SVC_MODE = os.environ.get('SVC', 'skip')   # Modal 部署好后改 systemd 里的 SVC=modal
app = FastAPI()
pool = ThreadPoolExecutor(max_workers=1)   # ponytail: 串行队列, 并发等有用户再说

STAGES = ['人声分离', '段落检测', '编排渲染', '参考音色', 'AI 换声', '混音']


def run_job(jid, song_path):
    d = os.path.join(JOBS, jid)
    with open(os.path.join(d, 'run.log'), 'w') as log:
        r = subprocess.run(
            [os.path.join(HDIR, 'auto_harmony.sh'), song_path, os.path.join(d, 'out')],
            env={**os.environ, 'AUDIO': os.path.join(HDIR, 'venv/bin/python'),
                 'SEP': 'mvsep', 'SVC': SVC_MODE},
            stdout=log, stderr=subprocess.STDOUT, cwd=HDIR)
    open(os.path.join(d, 'done' if r.returncode == 0 else 'failed'), 'w').close()


@app.post('/api/upload')
async def upload(file: UploadFile = File(...)):
    jid = time.strftime('%m%d%H%M%S') + '-' + uuid.uuid4().hex[:6]
    d = os.path.join(JOBS, jid)
    os.makedirs(d)
    ext = os.path.splitext(file.filename or 'song.mp3')[1] or '.mp3'
    song = os.path.join(d, 'song' + ext)
    with open(song, 'wb') as f:
        f.write(await file.read())
    open(os.path.join(d, 'name'), 'w').write(file.filename or 'song')
    pool.submit(run_job, jid, song)
    return {'job': jid}


@app.get('/api/job/{jid}')
def status(jid: str):
    if not re.fullmatch(r'[0-9]+-[0-9a-f]+', jid):
        return JSONResponse({'error': 'bad id'}, status_code=400)
    d = os.path.join(JOBS, jid)
    if not os.path.isdir(d):
        return JSONResponse({'error': 'not found'}, status_code=404)
    if os.path.exists(os.path.join(d, 'done')):
        return {'state': 'done'}
    if os.path.exists(os.path.join(d, 'failed')):
        return {'state': 'failed'}
    stage, total = 0, len(STAGES)
    try:
        for line in open(os.path.join(d, 'run.log')):
            m = re.match(r'== (\d)/6', line)
            if m:
                stage = int(m.group(1))
    except FileNotFoundError:
        pass
    return {'state': 'running', 'stage': stage, 'total': total,
            'label': STAGES[stage - 1] if stage else '排队中'}


@app.get('/api/job/{jid}/{kind}')
def audio(jid: str, kind: str):
    if not re.fullmatch(r'[0-9]+-[0-9a-f]+', jid) or kind not in ('mix', 'bgv'):
        return JSONResponse({'error': 'bad request'}, status_code=400)
    p = os.path.join(JOBS, jid, 'out', 'final', 'MIX.mp3' if kind == 'mix' else 'BGV.mp3')
    if not os.path.exists(p):
        return JSONResponse({'error': 'not ready'}, status_code=404)
    name = 'harmony_' + (kind.upper()) + '.mp3'
    return FileResponse(p, media_type='audio/mpeg', filename=name)


PAGE = '''<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>自动和声</title><style>
:root{--bg:#0f1115;--card:#1a1e26;--fg:#e8eaf0;--dim:#8b93a7;--acc:#7aa2ff;--ok:#5dd39e}
*{box-sizing:border-box;margin:0}body{background:var(--bg);color:var(--fg);
font:16px/1.6 -apple-system,'PingFang SC','Microsoft YaHei',sans-serif;
min-height:100vh;display:flex;flex-direction:column;align-items:center;padding:48px 16px}
h1{font-size:28px;margin-bottom:6px}p.sub{color:var(--dim);margin-bottom:36px}
#drop{width:min(560px,100%);border:2px dashed #39415a;border-radius:16px;padding:56px 24px;
text-align:center;cursor:pointer;transition:.2s;background:var(--card)}
#drop:hover,#drop.over{border-color:var(--acc);background:#1e2430}
#drop b{color:var(--acc)}#drop small{color:var(--dim);display:block;margin-top:8px}
.job{width:min(560px,100%);background:var(--card);border-radius:12px;padding:18px 20px;margin-top:16px}
.job .nm{font-weight:600;margin-bottom:8px;word-break:break-all}
.bar{height:6px;background:#2a3040;border-radius:3px;overflow:hidden}
.bar i{display:block;height:100%;background:var(--acc);transition:width .5s}
.st{color:var(--dim);font-size:13px;margin-top:6px}
audio{width:100%;margin-top:10px}
a.dl{color:var(--acc);font-size:13px;margin-right:14px;text-decoration:none}
.done .st{color:var(--ok)}.failed .st{color:#e06c75}
</style></head><body>
<h1>🎤 自动和声</h1><p class="sub">上传一首歌，AI 自动编排并演唱和声</p>
<div id="drop"><b>点击选择</b> 或拖入音频文件<small>mp3 / flac / wav · 上限 60MB</small>
<input type="file" id="f" accept="audio/*" hidden></div>
<div id="jobs"></div>
<script>
const drop=document.getElementById('drop'),f=document.getElementById('f'),jobs=document.getElementById('jobs');
drop.onclick=()=>f.click();
['dragover','dragleave','drop'].forEach(e=>drop.addEventListener(e,ev=>{ev.preventDefault();
  drop.classList.toggle('over',e==='dragover');if(e==='drop'&&ev.dataTransfer.files[0])send(ev.dataTransfer.files[0]);}));
f.onchange=()=>f.files[0]&&send(f.files[0]);
async function send(file){
  if(file.size>60*1024*1024)return alert('文件超过 60MB');
  const el=card(file.name,'上传中…');
  const fd=new FormData();fd.append('file',file);
  const r=await fetch('api/upload',{method:'POST',body:fd});
  if(!r.ok){el.querySelector('.st').textContent='上传失败';el.classList.add('failed');return}
  poll((await r.json()).job,el);
}
function card(name,st){const d=document.createElement('div');d.className='job';
  d.innerHTML=`<div class="nm">${name.replace(/</g,'&lt;')}</div><div class="bar"><i style="width:3%"></i></div><div class="st">${st}</div>`;
  jobs.prepend(d);return d}
async function poll(id,el){
  const bar=el.querySelector('.bar i'),st=el.querySelector('.st');
  const t=setInterval(async()=>{
    const j=await(await fetch('api/job/'+id)).json();
    if(j.state==='running'){bar.style.width=(j.stage/j.total*90||5)+'%';st.textContent=j.label+` (${j.stage}/${j.total})`}
    else if(j.state==='done'){clearInterval(t);bar.style.width='100%';el.classList.add('done');
      st.textContent='完成';
      el.insertAdjacentHTML('beforeend',`<audio controls src="api/job/${id}/mix"></audio>
      <div><a class="dl" href="api/job/${id}/mix" download>下载完整 MIX</a>
      <a class="dl" href="api/job/${id}/bgv" download>下载纯和声</a></div>`)}
    else if(j.state==='failed'){clearInterval(t);el.classList.add('failed');st.textContent='处理失败，请换一首试试'}
  },3000)}
</script></body></html>'''


@app.get('/', response_class=HTMLResponse)
def index():
    return PAGE
