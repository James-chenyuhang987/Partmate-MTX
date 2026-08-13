#!/usr/bin/env python3
"""自动和声 Web UI v2: 上传 -> 分析 -> 导演面板(自定义/AI) -> 用户提交 -> 制作
任务 = jobs/<id>/ 目录; 状态: analyzing -> awaiting -> producing -> done/failed
"""
import json, os, re, subprocess, time, uuid
from concurrent.futures import ThreadPoolExecutor
from fastapi import FastAPI, UploadFile, File, Request
from fastapi.responses import HTMLResponse, FileResponse, JSONResponse

HDIR = os.path.dirname(os.path.abspath(__file__))
JOBS = os.path.join(HDIR, 'jobs')
os.makedirs(JOBS, exist_ok=True)
app = FastAPI()
pool = ThreadPoolExecutor(max_workers=1)

BASE_ENV = {'AUDIO': os.path.join(HDIR, 'venv/bin/python'), 'SEP': 'mvsep',
            'SVC': os.environ.get('SVC', 'modal'),
            'SVC_APP': os.environ.get('SVC_APP', 'harmony-svc-ying')}

# 段落名 -> 导演面板默认值 (与 SECTION_RULES 行为对齐)
DEFAULTS = {
    'verse':   dict(voices=0, h1='off',   h2='off',   direction='below', echo=False, double=False),
    'chorus1': dict(voices=1, h1='tails', h2='off',   direction='below', echo=False, double=False),
    'chorus':  dict(voices=2, h1='full',  h2='tails', direction='below', echo=True,  double=False),
    'final':   dict(voices=3, h1='full',  h2='full',  direction='below', echo=True,  double=True),
}

ANALYZE_STAGES = ['人声分离', '段落检测', '和弦检测', '编排渲染']
PRODUCE_STAGES = ['按指令重排', '参考音色', 'AI 换声', '混音']


def jdir(jid):
    return os.path.join(JOBS, jid)


def run_stage(jid, stage, extra_env=None):
    d = jdir(jid)
    song = next(f for f in os.listdir(d) if f.startswith('song'))
    with open(os.path.join(d, 'run.log'), 'a') as log:
        r = subprocess.run(
            [os.path.join(HDIR, 'auto_harmony.sh'), os.path.join(d, song), os.path.join(d, 'out')],
            env={**os.environ, **BASE_ENV, 'STAGE': stage, **(extra_env or {})},
            stdout=log, stderr=subprocess.STDOUT, cwd=HDIR)
    if stage == 'analyze':
        open(os.path.join(d, 'awaiting' if r.returncode == 0 else 'failed'), 'w').close()
    else:
        open(os.path.join(d, 'done' if r.returncode == 0 else 'failed'), 'w').close()


@app.get('/api/status')
def api_status():
    return {'available': True}


@app.post('/api/upload')
async def upload(file: UploadFile = File(...)):
    jid = time.strftime('%m%d%H%M%S') + '-' + uuid.uuid4().hex[:6]
    d = jdir(jid)
    os.makedirs(d)
    ext = os.path.splitext(file.filename or 'song.mp3')[1] or '.mp3'
    with open(os.path.join(d, 'song' + ext), 'wb') as f:
        f.write(await file.read())
    open(os.path.join(d, 'name'), 'w').write(file.filename or 'song')
    pool.submit(run_stage, jid, 'analyze')
    return {'job': jid}


def _valid(jid):
    return re.fullmatch(r'[0-9]+-[0-9a-f]+', jid) and os.path.isdir(jdir(jid))


@app.get('/api/job/{jid}')
def status(jid: str):
    if not _valid(jid):
        return JSONResponse({'error': 'not found'}, status_code=404)
    d = jdir(jid)
    for state in ('done', 'failed'):
        if os.path.exists(os.path.join(d, state)):
            return {'state': state}
    producing = os.path.exists(os.path.join(d, 'producing'))
    awaiting = os.path.exists(os.path.join(d, 'awaiting'))
    if awaiting and not producing:
        return {'state': 'awaiting'}
    stages = PRODUCE_STAGES if producing else ANALYZE_STAGES
    marks = ['按导演指令重排|跳过分析', '参考音色', 'SVC 换声', '混音'] if producing else \
            ['人声分离', '段落检测', '和弦检测', '编排+渲染']
    stage = 0
    try:
        log = open(os.path.join(d, 'run.log')).read()
        pos = len(log) if not producing else log.rfind('produce')
        seg = log if not producing else log[max(0, pos - 200):]
        for k, m in enumerate(marks):
            if re.search(m, log if not producing else log[log.rfind('== produce'):] or log):
                stage = k + 1
    except FileNotFoundError:
        pass
    return {'state': 'producing' if producing else 'analyzing',
            'stage': stage, 'total': len(stages),
            'label': stages[min(stage, len(stages) - 1)] if stage else '排队中'}


@app.get('/api/job/{jid}/direction')
def direction(jid: str):
    if not _valid(jid):
        return JSONResponse({'error': 'not found'}, status_code=404)
    try:
        sections = json.load(open(os.path.join(jdir(jid), 'out', 'sections.json')))
    except FileNotFoundError:
        return JSONResponse({'error': 'not ready'}, status_code=404)
    rows = []
    for s in sections:
        dv = DEFAULTS.get(s['name'], DEFAULTS['chorus'])
        rows.append({'start': s['start'], 'end': s['end'], 'name': s['name'],
                     'why': '', **dv})
    return {'sections': rows}


@app.post('/api/job/{jid}/ai')
def ai_direct(jid: str):
    if not _valid(jid):
        return JSONResponse({'error': 'not found'}, status_code=404)
    out = os.path.join(jdir(jid), 'out')
    dst = os.path.join(out, 'ai_directives.json')
    r = subprocess.run([BASE_ENV['AUDIO'], os.path.join(HDIR, 'llm_director.py'), out, dst],
                       capture_output=True, text=True, timeout=240)
    try:
        dirs = json.load(open(dst))
        if not dirs.get('sections'):
            raise ValueError(r.stderr[-200:])
    except Exception as e:
        return JSONResponse({'error': f'AI 导演失败: {e}'}, status_code=500)
    rows = [{'start': s['start'], 'end': s['end'], 'name': 'AI',
             'voices': s['voices'], 'h1': s['h1_style'], 'h2': s['h2_style'],
             'direction': s['direction'], 'echo': s['echo'], 'double': s['double'],
             'why': s.get('why', '')} for s in dirs['sections']]
    return {'sections': rows}


@app.post('/api/job/{jid}/produce')
async def produce(jid: str, request: Request):
    if not _valid(jid):
        return JSONResponse({'error': 'not found'}, status_code=404)
    d = jdir(jid)
    if not os.path.exists(os.path.join(d, 'awaiting')):
        return JSONResponse({'error': 'not awaiting'}, status_code=400)
    body = await request.json()
    rows = body.get('sections')
    if rows:   # 有指令: 写 directives.json; 无指令: 走分析阶段的默认编排
        dirs = {'sections': [
            {'start': float(r['start']), 'end': float(r['end']),
             'voices': int(r['voices']), 'h1_style': r['h1'], 'h2_style': r['h2'],
             'direction': r['direction'], 'echo': bool(r['echo']),
             'double': bool(r['double']), 'gain_db': 0, 'why': r.get('why', '')}
            for r in rows]}
        json.dump(dirs, open(os.path.join(d, 'out', 'directives.json'), 'w'),
                  ensure_ascii=False)
    open(os.path.join(d, 'producing'), 'w').close()
    pool.submit(run_stage, jid, 'produce')
    return {'ok': True}


@app.get('/api/job/{jid}/{kind}')
def audio(jid: str, kind: str):
    if not _valid(jid):
        return JSONResponse({'error': 'bad request'}, status_code=400)
    if kind == 'plan':
        p = os.path.join(jdir(jid), 'out', 'rules', 'plan.json')
        if not os.path.exists(p):
            return JSONResponse({'error': 'not ready'}, status_code=404)
        return JSONResponse(json.load(open(p)))
    if kind not in ('mix', 'bgv'):
        return JSONResponse({'error': 'bad request'}, status_code=400)
    p = os.path.join(jdir(jid), 'out', 'final', 'MIX.mp3' if kind == 'mix' else 'BGV.mp3')
    if not os.path.exists(p):
        return JSONResponse({'error': 'not ready'}, status_code=404)
    return FileResponse(p, media_type='audio/mpeg', filename=f'harmony_{kind.upper()}.mp3')


PAGE = '''<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>自动和声</title><style>
:root{--bg:#0f1115;--card:#1a1e26;--fg:#e8eaf0;--dim:#8b93a7;--acc:#7aa2ff;--ok:#5dd39e}
*{box-sizing:border-box;margin:0}body{background:var(--bg);color:var(--fg);
font:15px/1.6 -apple-system,'PingFang SC','Microsoft YaHei',sans-serif;
min-height:100vh;display:flex;flex-direction:column;align-items:center;padding:44px 14px}
h1{font-size:26px;margin-bottom:4px}p.sub{color:var(--dim);margin-bottom:30px}
#drop{width:min(760px,100%);border:2px dashed #39415a;border-radius:16px;padding:48px 24px;
text-align:center;cursor:pointer;transition:.2s;background:var(--card)}
#drop:hover{border-color:var(--acc);background:#1e2430}#drop b{color:var(--acc)}
#drop small{color:var(--dim);display:block;margin-top:8px}
.job{width:min(760px,100%);background:var(--card);border-radius:12px;padding:16px 18px;margin-top:14px}
.nm{font-weight:600;margin-bottom:8px;word-break:break-all}
.bar{height:6px;background:#2a3040;border-radius:3px;overflow:hidden}
.bar i{display:block;height:100%;background:var(--acc);transition:width .5s}
.st{color:var(--dim);font-size:13px;margin-top:6px}
audio{width:100%;margin-top:10px}
a.dl{color:var(--acc);font-size:13px;margin-right:14px;text-decoration:none}
.done .st{color:var(--ok)}.failed .st{color:#e06c75}
.panel{margin-top:12px;border-top:1px solid #2a3040;padding-top:12px}
.panel h3{font-size:15px;margin-bottom:8px}
.row{display:flex;flex-wrap:wrap;gap:6px;align-items:center;background:#161a22;
border-radius:8px;padding:8px 10px;margin-bottom:6px;font-size:13px}
.row .t{color:var(--acc);min-width:88px;font-variant-numeric:tabular-nums}
.row select,.row input[type=number]{background:#232939;color:var(--fg);border:1px solid #39415a;
border-radius:6px;padding:3px 6px;font-size:13px}
.row label{color:var(--dim);display:flex;align-items:center;gap:3px}
.why{width:100%;color:var(--dim);font-size:12px;font-style:italic}
.btns{display:flex;gap:10px;margin-top:10px}
button{background:var(--acc);color:#0f1115;border:0;border-radius:8px;padding:9px 18px;
font-size:14px;font-weight:600;cursor:pointer}button.ghost{background:#232939;color:var(--fg)}
button:disabled{opacity:.5;cursor:wait}
</style></head><body>
<h1>🎤 自动和声</h1><p class="sub">上传歌曲 → 分析 → 你来导演（或让 AI 导演）→ 制作</p>
<div id="drop"><b>点击选择</b> 或拖入音频文件<small>mp3 / flac / wav · 上限 60MB</small>
<input type="file" id="f" accept="audio/*" hidden></div>
<div id="jobs"></div>
<script>
const drop=document.getElementById('drop'),f=document.getElementById('f'),jobs=document.getElementById('jobs');
const VO=[0,1,2,3],ST={'full':'整句','tails':'句尾','off':'关'},DI={'below':'下方','above':'上方','mixed':'混合'};
drop.onclick=()=>f.click();
['dragover','dragleave','drop'].forEach(e=>drop.addEventListener(e,ev=>{ev.preventDefault();
  if(e==='drop'&&ev.dataTransfer.files[0])send(ev.dataTransfer.files[0]);}));
f.onchange=()=>f.files[0]&&send(f.files[0]);
function el(html){const d=document.createElement('div');d.innerHTML=html;return d.firstElementChild}
function sel(opts,val,labels){return '<select>'+opts.map(o=>
  `<option value="${o}"${o==val?' selected':''}>${labels?labels[o]??o:o}</option>`).join('')+'</select>'}
async function send(file){
  if(file.size>60*1024*1024)return alert('文件超过 60MB');
  const card=el(`<div class="job"><div class="nm">${file.name.replace(/</g,'&lt;')}</div>
    <div class="bar"><i style="width:3%"></i></div><div class="st">上传中…</div><div class="panel" hidden></div></div>`);
  jobs.prepend(card);
  const fd=new FormData();fd.append('file',file);
  const r=await fetch('api/upload',{method:'POST',body:fd});
  if(!r.ok){card.querySelector('.st').textContent='上传失败';card.classList.add('failed');return}
  poll((await r.json()).job,card);
}
function poll(id,card){
  const bar=card.querySelector('.bar i'),st=card.querySelector('.st');
  const t=setInterval(async()=>{
    const j=await(await fetch('api/job/'+id)).json();
    if(j.state==='analyzing'||j.state==='producing'){
      const base=j.state==='producing'?50:0;
      bar.style.width=(base+(j.stage/j.total)*(j.state==='producing'?45:45)||5)+'%';
      st.textContent=(j.state==='producing'?'制作中: ':'分析中: ')+j.label;
    }else if(j.state==='awaiting'){
      clearInterval(t);bar.style.width='50%';st.textContent='分析完成 — 请导演你的和声';
      showPanel(id,card);
    }else if(j.state==='done'){
      clearInterval(t);bar.style.width='100%';card.classList.add('done');st.textContent='完成';
      card.querySelector('.panel').hidden=true;
      card.insertAdjacentHTML('beforeend',`<audio controls src="api/job/${id}/mix"></audio>
      <div><a class="dl" href="api/job/${id}/mix" download>下载完整 MIX</a>
      <a class="dl" href="api/job/${id}/bgv" download>下载纯和声</a></div>`);
    }else if(j.state==='failed'){clearInterval(t);card.classList.add('failed');st.textContent='处理失败'}
  },3000)}
function rowHtml(s){
  return `<div class="row" data-s="${s.start}" data-e="${s.end}">
    <span class="t">${Math.round(s.start)}–${Math.round(s.end)}s</span>
    声部 ${sel(VO,s.voices)}
    高声部 ${sel(Object.keys(ST),s.h1,ST)}
    低声部 ${sel(Object.keys(ST),s.h2,ST)}
    方向 ${sel(Object.keys(DI),s.direction,DI)}
    <label><input type="checkbox" ${s.echo?'checked':''}>回声</label>
    <label><input type="checkbox" ${s.double?'checked':''}>加厚</label>
    ${s.why?`<div class="why">💡 ${s.why.replace(/</g,'&lt;')}</div>`:''}
  </div>`}
async function showPanel(id,card){
  const panel=card.querySelector('.panel');panel.hidden=false;
  const d=await(await fetch(`api/job/${id}/direction`)).json();
  render(d.sections);
  function render(rows){
    panel.innerHTML='<h3>🎬 导演面板 — 每段和声怎么唱由你定</h3>'+
      rows.map(rowHtml).join('')+
      `<div class="btns"><button class="ghost" id="ai">✨ AI 导演一版</button>
      <button id="go">开始制作</button></div>`;
    panel.querySelector('#ai').onclick=async ev=>{
      ev.target.disabled=true;ev.target.textContent='AI 思考中…';
      const r=await fetch(`api/job/${id}/ai`,{method:'POST'});
      if(r.ok){render((await r.json()).sections)}
      else{ev.target.disabled=false;ev.target.textContent='✨ AI 导演一版';alert('AI 导演失败,请重试')}
    };
    panel.querySelector('#go').onclick=async ev=>{
      ev.target.disabled=true;
      const rows=[...panel.querySelectorAll('.row')].map(r=>{
        const sel=r.querySelectorAll('select'),cb=r.querySelectorAll('input[type=checkbox]');
        return {start:+r.dataset.s,end:+r.dataset.e,voices:+sel[0].value,
                h1:sel[1].value,h2:sel[2].value,direction:sel[3].value,
                echo:cb[0].checked,double:cb[1].checked};
      });
      await fetch(`api/job/${id}/produce`,{method:'POST',
        headers:{'Content-Type':'application/json'},body:JSON.stringify({sections:rows})});
      poll(id,card);
    };
  }
}
</script></body></html>'''


@app.get('/', response_class=HTMLResponse)
def index():
    return PAGE
