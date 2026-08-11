/**
 * OMR 辅助导入服务（提案：Audiveris 服务端，识别结果必须人工校对后回导）。
 *
 * POST /api/omr        body = 文件原始字节，header x-filename 带原文件名
 *   → 调本机 OMR 引擎 → 返回 MusicXML(.xml/.mxl) 字节
 * GET  /api/omr/status → { engine: 'audiveris' | 'oemer' | 'mock' | null }
 *
 * 引擎解析顺序：
 *   1. 环境变量 OMR_CMD（模板，含 {in} 与 {outdir}）——测试/换引擎用
 *   2. audiveris（-batch -export，清晰扫描件/PDF 首选，支持多页）
 *   3. homr（uvx homr，手机拍照首选；transformer，CPU 可跑，首次运行自动下载模型）
 *   4. oemer（同为图片引擎，homr 的分割模型即源于它，作兜底）
 * 图片引擎遇到 PDF 时先用 macOS sips 转首页 PNG（只转第一页——多页请装 Audiveris）
 *
 * 纯 node 标准库，无依赖。启动：npm run omr（端口 8017，vite 代理 /api）。
 */
import { createServer } from 'node:http';
import { execFile, spawn } from 'node:child_process';
import { access, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, extname, normalize, resolve } from 'node:path';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { allowedMeasures, parseModelJson, validateModelOutput } from './explain-guard.mjs';
import { fixZeroDurationRests, mergeMusicXml, naturalSort, pageStartMeasures } from './merge-musicxml.mjs';
import { normalizeVocalParts, parseVocalPartsHint } from './normalize-vocal-parts.mjs';

// 本地开发从 .env 读密钥（容器里走 compose 的 env_file）；文件不存在就跳过
try { process.loadEnvFile(); } catch { /* 无 .env */ }

const execFileP = promisify(execFile);
const PORT = 8017;
/** 容器里绑 0.0.0.0；本地开发默认只绑回环 */
const HOST = process.env.HOST ?? '127.0.0.1';
/** 设置 DIST_DIR 时同时托管前端静态文件（Docker 单容器部署用） */
const DIST_DIR = process.env.DIST_DIR ? resolve(process.env.DIST_DIR) : null;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.xml': 'application/xml',
  '.musicxml': 'application/xml',
  '.json': 'application/json',
};

async function serveStatic(req, res) {
  const path = decodeURIComponent((req.url ?? '/').split('?')[0]);
  let file = normalize(join(DIST_DIR, path === '/' ? 'index.html' : path));
  if (!file.startsWith(DIST_DIR)) {
    res.writeHead(403).end();
    return;
  }
  try {
    await access(file);
  } catch {
    file = join(DIST_DIR, 'index.html'); // 单页应用兜底
  }
  const data = await readFile(file);
  res.writeHead(200, { 'content-type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream' });
  res.end(data);
}
// 用户 14MB/25 小节的真实 PDF 在冷 JVM 下 5 分钟不够（曾在 08:05 撞线被杀）
const EXEC_TIMEOUT_MS = 15 * 60 * 1000;
const IS_MAC = process.platform === 'darwin';

/** 图像工具跨平台：macOS 用 sips；Linux 用 pdftoppm(poppler) + ImageMagick */
async function pdfFirstPageToPng(pdfPath, outPng) {
  if (IS_MAC) {
    await execFileP('sips', ['-s', 'format', 'png', pdfPath, '--out', outPng], { timeout: 60_000 });
    return;
  }
  // pdftoppm 输出 <prefix>-1.png（单页时可能无编号，两种都试）
  const prefix = outPng.replace(/\.png$/, '');
  await execFileP('pdftoppm', ['-png', '-r', '300', '-f', '1', '-l', '1', pdfPath, prefix], { timeout: 60_000 });
  try { await access(outPng); } catch {
    await execFileP('mv', [`${prefix}-1.png`, outPng]);
  }
}

/**
 * 尺寸归一：过大缩小（引擎像素上限/速度），过小放大——
 * 微信/QQ 压缩图的谱线间距常只有几像素，Audiveris 直接判 sheet invalid，
 * 插值放大虽不增加细节，但能把 interline 抬进可识别区间。
 */
async function normalizeSize(imgPath, targetPx, minPx) {
  if (IS_MAC) {
    const { stdout } = await execFileP('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', imgPath], { timeout: 30_000 });
    const px = Math.max(...[...stdout.matchAll(/pixel(?:Width|Height): (\d+)/g)].map((m) => Number(m[1])), 0);
    if (px > targetPx || (px > 0 && px < minPx)) {
      await execFileP('sips', ['-Z', String(targetPx), imgPath], { timeout: 60_000 });
    }
    return;
  }
  if (await which('convert')) {
    const { stdout } = await execFileP('identify', ['-format', '%w %h', imgPath], { timeout: 30_000 });
    const px = Math.max(...stdout.trim().split(/\s+/).map(Number), 0);
    if (px > targetPx || (px > 0 && px < minPx)) {
      await execFileP('convert', [imgPath, '-resize', `${targetPx}x${targetPx}`, imgPath], { timeout: 60_000 });
    }
  }
}

async function which(cmd) {
  try {
    await execFileP('which', [cmd]);
    return true;
  } catch {
    return false;
  }
}

/** Audiveris 可执行文件：PATH、macOS .app、或 Linux deb 安装路径。 */
async function findAudiveris() {
  if (await which('audiveris')) return 'audiveris';
  const candidates = [
    '/Applications/Audiveris.app/Contents/MacOS/Audiveris', // macOS dmg
    '/opt/audiveris/bin/Audiveris', // Ubuntu/Debian deb
  ];
  for (const bin of candidates) {
    try {
      await access(bin);
      return bin;
    } catch { /* 下一个 */ }
  }
  return null;
}

async function detectEngine() {
  if (process.env.OMR_CMD) return 'mock';
  if (await findAudiveris()) return 'audiveris';
  if (await which('uvx')) return 'homr';
  if (await which('oemer')) return 'oemer';
  return null;
}

/**
 * 递归找输出目录里的全部 MusicXML，按自然序返回（audiveris 把长谱切成
 * mvt1/mvt2/… 多个文件——只取第一个会丢掉后面的小节）。
 */
async function findResults(dir) {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  const paths = entries
    .filter((e) => e.isFile() && /\.(mxl|musicxml|xml)$/i.test(e.name))
    .map((e) => join(e.parentPath ?? e.path, e.name));
  return naturalSort(paths);
}

/**
 * 输入预处理：图片统一缩到 2600px 内。
 * 高分辨率导出图轻松超过 Audiveris 的 2000 万像素上限（会直接拒收），
 * homr/oemer 则是推理速度随像素数暴涨；2600px 对两边都够用。
 * ponytail: 2600 是经验安全值，识别质量下降时首先调回原图试
 * Audiveris 的 PDF 不预处理——它自己处理多页与 DPI 更好。
 */
async function prepareInput(engine, inputPath, outDir) {
  const isPdf = extname(inputPath).toLowerCase() === '.pdf';
  if (isPdf && engine === 'audiveris') return inputPath;
  let img = inputPath;
  if (isPdf) {
    img = join(outDir, 'page1.png'); // 首页 only——多页请装 Audiveris
    await pdfFirstPageToPng(inputPath, img);
  }
  await normalizeSize(img, 2600, 1600);
  return img;
}

/** 读出结果里的 MusicXML 文本（.mxl 解 zip，跳过 META-INF）。 */
async function readResultXml(resultPath) {
  if (resultPath.toLowerCase().endsWith('.mxl')) {
    const { stdout } = await execFileP(
      'unzip', ['-p', resultPath, '-x', 'META-INF/*'],
      { timeout: 30_000, maxBuffer: 64 * 1024 * 1024 },
    );
    return stdout;
  }
  return readFile(resultPath, 'utf8');
}

/**
 * 校对线索：voice-1 时值与拍号不符的小节（OMR 常见错：多算/漏算拍）。
 * 纯文本扫描（MusicXML 机器生成、结构规整）；时值为 0 的小节可能是
 * 全休止或音在其他 voice，不报，避免误报。
 */
function suspectMeasures(xml) {
  const suspects = new Set();
  for (const partMatch of xml.matchAll(/<part\s[^>]*>[\s\S]*?<\/part>/g)) {
    let div = 1;
    let beats = 4;
    let beatType = 4;
    for (const m of partMatch[0].matchAll(/<measure[^>]*number="([^"]*)"[\s\S]*?<\/measure>/g)) {
      const body = m[0];
      const d = body.match(/<divisions>(\d+)<\/divisions>/);
      if (d) div = Number(d[1]);
      const b = body.match(/<beats>(\d+)<\/beats>/);
      if (b) beats = Number(b[1]);
      const bt = body.match(/<beat-type>(\d+)<\/beat-type>/);
      if (bt) beatType = Number(bt[1]);
      const expected = (div * beats * 4) / beatType;
      // 弱起小节（implicit / 第 0 小节）本来就不满拍——divisions/拍号照常
      // 解析（往往就声明在这里），只跳过时值检查
      if (/^<measure[^>]*implicit="yes"/.test(body) || m[1] === '0') continue;
      let total = 0;
      for (const n of body.matchAll(/<note[\s>][\s\S]*?<\/note>/g)) {
        const note = n[0];
        if (note.includes('<chord/>')) continue;
        const voice = note.match(/<voice>(\d+)<\/voice>/);
        if (voice && voice[1] !== '1') continue;
        const dur = note.match(/<duration>(\d+)<\/duration>/);
        if (dur) total += Number(dur[1]);
      }
      if (total > 0 && total !== expected) suspects.add(Number(m[1]) || m[1]);
    }
  }
  return [...suspects].sort((a, b) => a - b);
}

/** 把引擎输出里的已知失败模式翻译成用户能行动的中文。 */
function friendlyEngineError(err) {
  const log = `${err?.stdout ?? ''}\n${err?.stderr ?? ''}\n${err?.message ?? ''}`;
  if (/too low interline|resolution is too low/i.test(log)) {
    return '图片分辨率太低：请上传原图（微信/QQ 发送会压缩，试试"原图"选项），或凑近拍清晰些';
  }
  if (/Too large image/i.test(log)) {
    return '图片过大，请裁剪掉谱面以外的部分再试';
  }
  if (/invalid|Sheet ignored/i.test(log)) {
    return '未能在图片中识别出五线谱：请确认是印刷五线谱、拍摄端正、光照均匀（不支持简谱）';
  }
  return null;
}

/**
 * 拆页并行数；0（默认）= 整本识别。
 * 取舍（实测同一份 9 页谱）：拆页 3 实例 2 分钟出结果但声部拼成 8 个
 * （各页谱表检测不稳、数量页页不同，事后按特征拼不回去）；整本 5 分钟
 * 但 Audiveris 自己做跨页声部归并，出来是干净的声部。合唱陪练里声部
 * 正确是硬需求——准确优先，要速度自行设 OMR_PAGE_PARALLELISM=3。
 */
const PAGE_PARALLELISM = Number(process.env.OMR_PAGE_PARALLELISM ?? 0);

/** 多页 PDF 拆成单页文件；单页/非 PDF/无 pdfseparate 时返回空数组（走整本路径）。 */
async function splitPdfPages(input, outDir) {
  if (extname(input).toLowerCase() !== '.pdf') return [];
  const pagesDir = join(outDir, 'pages');
  try {
    await execFileP('mkdir', ['-p', pagesDir]);
    await execFileP('pdfseparate', [input, join(pagesDir, 'page-%03d.pdf')], { timeout: 60_000 });
  } catch {
    return []; // 拆不了（无 poppler/加密 PDF）：整本串行照跑
  }
  const files = (await readdir(pagesDir)).filter((f) => f.endsWith('.pdf')).sort();
  return files.length > 1 ? files.map((f) => join(pagesDir, f)) : [];
}

async function runEngine(theJob, engine, inputPath, outDir) {
  if (engine === 'mock') {
    const cmd = process.env.OMR_CMD.replaceAll('{in}', inputPath).replaceAll('{outdir}', outDir);
    await execWatched(theJob, 'sh', ['-c', cmd], { timeout: EXEC_TIMEOUT_MS });
    return;
  }
  const input = await prepareInput(engine, inputPath, outDir);
  if (engine === 'audiveris') {
    const bin = await findAudiveris();
    const argsFor = (file) => [
      '-batch', '-export', '-output', outDir,
      // 歌词 OCR：简中 + 英文（需要 tessdata，容器里已带；本机没装则自动忽略）
      '-constant', 'org.audiveris.omr.text.Language.defaultSpecification=chi_sim+eng',
      // 关掉"首行缩进=新乐章"检测：引擎按语义乱切（各段声部数还不一致）。
      // 注意与下面的"按页拆"区分：页边界是我们自己控制的物理切分
      '-constant', 'org.audiveris.omr.sheet.ProcessingSwitches.indentations=false',
      // 页内子步骤并行（默认关）；页间并行靠下面的按页拆
      '-constant', 'org.audiveris.omr.util.OmrExecutors.defaultParallelism=true',
      file,
    ];

    // 多页 PDF 按页拆开并行识别：Audiveris 页间流水线是串行的（实测整机
    // 只吃 ~40% CPU），拆页开多实例才能吃满多核；产物由 mergeMusicXml
    // 按声部特征拼回（页边界切分正是它的用武之地）
    const pages = PAGE_PARALLELISM > 1 ? await splitPdfPages(input, outDir) : [];
    if (pages.length <= 1) {
      await execWatched(theJob, bin, argsFor(input), { timeout: EXEC_TIMEOUT_MS });
      return;
    }
    const errors = [];
    let next = 0;
    const worker = async () => {
      for (;;) {
        if (theJob.cancelled) return; // 取消/弃单后不再领新页（否则杀了也白杀）
        const mine = next++;
        if (mine >= pages.length) return;
        try {
          await execWatched(theJob, bin, argsFor(pages[mine]), { timeout: EXEC_TIMEOUT_MS });
        } catch (err) {
          errors.push(err); // 单页失败（封面页/插图页很正常）不拖垮整本
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PAGE_PARALLELISM, pages.length) }, worker));
    if (errors.length === pages.length) throw errors[0]; // 全军覆没才算失败
    if (errors.length > 0) console.warn(`[omr] ${errors.length}/${pages.length} 页识别失败（已跳过）`);
    return;
  }
  if (engine === 'homr') {
    // homr 把 .musicxml 输出在输入图片旁边——findResult 扫整个工作目录
    await execWatched(theJob, 'uvx', ['homr', input], { timeout: EXEC_TIMEOUT_MS });
    return;
  }
  await execWatched(theJob, 'oemer', [input, '-o', join(outDir, 'result.musicxml')], { timeout: EXEC_TIMEOUT_MS });
}

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25MB：手机原图/扫描 PDF 足够

async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_UPLOAD_BYTES) throw new Error('文件超过 25MB 上限');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// ── 指挥端 ScoreMatrix（数据模型借鉴 base44 版 sing-part-mate）───────────────
// 行：{ memberName, pieceTitle, part, measure, score, updatedAt }
// 更新按提案能力模型：EWMA 新值 = 0.7×旧值 + 0.3×本次
const DATA_DIR = process.env.DATA_DIR ?? join(process.cwd(), 'data');
const MATRIX_PATH = join(DATA_DIR, 'score-matrix.json');
const EWMA_OLD = 0.7;

const matrix = new Map(); // key: member|piece|part|measure → row
try {
  const rows = JSON.parse(await readFile(MATRIX_PATH, 'utf8'));
  for (const r of rows) matrix.set(`${r.memberName}|${r.pieceTitle}|${r.part}|${r.measure}`, r);
  console.log(`[matrix] loaded ${matrix.size} rows`);
} catch { /* 首次运行无文件 */ }

async function saveMatrix() {
  await execFileP('mkdir', ['-p', DATA_DIR]);
  await writeFile(MATRIX_PATH, JSON.stringify([...matrix.values()]));
}

// ── 团员自愿提交的跟唱录音（指挥端收听）──────────────────────────────────────
// 隐私边界：只有团员在复盘页点「提交给指挥」才会有内容到这里（按钮即同意）；
// 系统其余部分只存结构化音高帧。文件落 data/ 卷（重建不丢），指挥可删。
const RECORDINGS_DIR = join(DATA_DIR, 'recordings');
const RECORDINGS_INDEX = join(DATA_DIR, 'recordings.json');
const MAX_RECORDING_BYTES = 30 * 1024 * 1024; // ~30 分钟 opus，足够整曲
const MAX_RECORDINGS = 200; // 磁盘保险丝：超了拒收，提示指挥清理

let recordings = [];
try {
  recordings = JSON.parse(await readFile(RECORDINGS_INDEX, 'utf8'));
  console.log(`[rec] loaded ${recordings.length} recordings`);
} catch { /* 首次运行无文件 */ }

async function saveRecordingsIndex() {
  await execFileP('mkdir', ['-p', RECORDINGS_DIR]);
  await writeFile(RECORDINGS_INDEX, JSON.stringify(recordings));
}

const RECORDING_EXT = { 'audio/webm': '.webm', 'audio/mp4': '.m4a', 'audio/ogg': '.ogg' };

function recordingExt(contentType) {
  const base = String(contentType ?? '').split(';')[0].trim();
  return RECORDING_EXT[base] ?? '.webm';
}

function handleReport(body) {
  const { memberName, pieceTitle, part, scores } = body;
  if (typeof memberName !== 'string' || !memberName.trim()
    || typeof pieceTitle !== 'string' || typeof part !== 'string'
    || typeof scores !== 'object' || scores === null) {
    return { ok: false, error: '缺字段：memberName/pieceTitle/part/scores' };
  }
  const name = memberName.trim().slice(0, 40);
  let updated = 0;
  for (const [m, raw] of Object.entries(scores)) {
    const measure = Number(m);
    const score = Number(raw);
    if (!Number.isFinite(measure) || !Number.isFinite(score)) continue;
    const key = `${name}|${pieceTitle}|${part}|${measure}`;
    const prev = matrix.get(key);
    const next = prev ? Math.round(EWMA_OLD * prev.score + (1 - EWMA_OLD) * score) : Math.round(score);
    matrix.set(key, {
      memberName: name, pieceTitle, part, measure,
      score: Math.max(0, Math.min(100, next)),
      updatedAt: new Date().toISOString(),
    });
    updated++;
  }
  return { ok: true, updated };
}

function buildHeatmap(pieceTitle) {
  const rows = [...matrix.values()].filter((r) => r.pieceTitle === pieceTitle);
  const parts = {};   // part → measure → 平均分
  const members = {}; // part → measure → [{name, score}]（升序=最弱在前）
  const names = new Set();
  for (const r of rows) {
    names.add(r.memberName);
    ((members[r.part] ??= {})[r.measure] ??= []).push({ name: r.memberName, score: r.score });
  }
  for (const [part, byMeasure] of Object.entries(members)) {
    parts[part] = {};
    for (const [m, list] of Object.entries(byMeasure)) {
      parts[part][m] = Math.round(list.reduce((s, x) => s + x.score, 0) / list.length);
      list.sort((a, b) => a.score - b.score);
    }
  }
  return { parts, members, memberCount: names.size, rowCount: rows.length };
}

// ── LLM 解释与鼓励（提案：只接收结构化诊断标签，不参与判分与路由）──────────────
// key 只存服务端环境变量，浏览器永远拿不到。未配置时前端自动隐藏该模块。
const LLM_BASE_URL = process.env.LLM_BASE_URL ?? 'https://ai.bnds.fun/v1';
const LLM_MODEL = process.env.LLM_MODEL ?? 'gpt-5.4-mini';
const LLM_API_KEY = process.env.LLM_API_KEY ?? '';
const LLM_TIMEOUT_MS = 30_000;

const LLM_SYSTEM = `你是中学/大学合唱团的助理指挥，正在给一位刚练完的团员写反馈。

输入分两部分：
1【判定结论】系统按固定规则算出的事实（命中率、薄弱小节、进入问题、被带跑、处方）。
  这些是既成事实，你必须采信，不得改写、不得给出与之矛盾的说法。
2【逐句观察】每个乐句的命中率、平均偏差、句内走向（负=越唱越低）以及最差乐句的
  逐音符偏差。这部分是给你看"形态"的原料——趋势、反复出现的位置、音程类型的问题。

只输出一个 JSON 对象，字段如下：
{
  "note": "给团员看的话：中文 2-3 句、60-120 字，口语、鼓励但不浮夸。先肯定一处做得好的
           （数据里确实有才说），再点出最该改的一处，最后给一句可执行的下一步。
           不要用'作为AI''根据数据显示'开场，不要罗列条目，不要 Markdown。",
  "pattern": "只在【逐句观察】里看出规则没点出的模式时填，一句话，中文；
              例如'高音乐句普遍越唱越低''每次休止之后第一个音都偏低'。没看出来就填 null。",
  "cites": [你在 note 和 pattern 里提到的所有小节号，整数数组；没提到就给空数组]
}`;

function buildDiagnosisPrompt(d) {
  const lines = [
    '【判定结论】（规则算出，必须采信）',
    `曲目：${d.pieceTitle || '未命名'}，声部：${d.part || '未知'}`,
    `引导档：${{ full: '全引导', weak: '弱引导', none: '无引导（复测）' }[d.guideLevel] ?? d.guideLevel}`,
    `音准命中率（偏差≤50音分的帧占比）：${Math.round(d.within50Pct)}%`,
  ];
  if (d.worstMeasure != null) lines.push(`音准最薄弱：第 ${d.worstMeasure} 小节`);
  if (d.deltaPct != null) lines.push(`较上次同曲同声部：${d.deltaPct >= 0 ? '提高' : '下降'} ${Math.abs(Math.round(d.deltaPct))}%`);
  if (d.guideLevel === 'none') lines.push(`无引导复测：${d.retestPassed ? '通过' : '未通过'}（通过线 70%）`);
  if (d.entryIssues?.length) {
    lines.push(`进入问题：${d.entryIssues.slice(0, 4).map((e) => `第${e.measure}小节${e.verdict}`).join('、')}`);
  }
  if (d.biasSpans?.length) {
    lines.push(`被带跑：${d.biasSpans.slice(0, 3).map((b) => `第${b.fromMeasure}${b.toMeasure !== b.fromMeasure ? `–${b.toMeasure}` : ''}小节被${b.part}带跑`).join('、')}`);
  }
  if (d.fatigueSpans?.length) {
    lines.push(`音区疲劳：${d.fatigueSpans.slice(0, 3).map((f) => `第${f.fromMeasure}${f.toMeasure !== f.fromMeasure ? `–${f.toMeasure}` : ''}小节后半句沉了${f.dropCents}音分`).join('、')}`);
  }
  if (d.recurring?.length) {
    lines.push(`老大难（跨次统计）：${d.recurring.slice(0, 3).map((r) => `第${r.measure}小节最近${r.totalTakes}遍错了${r.weakTakes}遍`).join('、')}`);
  }
  if (d.prescriptions?.length) {
    lines.push(`系统已生成的处方：${d.prescriptions.slice(0, 3).map((p) => p.title).join('、')}`);
  }

  const phrases = d.observation?.phrases ?? [];
  if (phrases.length > 0) {
    lines.push('', '【逐句观察】（给你看形态；正=偏高，负=偏低）');
    lines.push('乐句 | 小节 | 命中% | 平均音分 | 句内走向 | 最高音');
    for (const p of phrases.slice(0, 40)) {
      const range = p.fromMeasure === p.toMeasure ? `${p.fromMeasure}` : `${p.fromMeasure}-${p.toMeasure}`;
      lines.push(`${p.id} | ${range} | ${p.hitPct} | ${p.meanCents >= 0 ? '+' : ''}${p.meanCents} | ${p.trendCents >= 0 ? '+' : ''}${p.trendCents} | ${p.peakNote}`);
    }
  }
  for (const g of d.observation?.detail ?? []) {
    lines.push(`乐句 ${g.phraseId} 逐音符偏差：${g.notes.map((n) => `第${n.measure}小节${n.expected}${n.meanCents >= 0 ? '+' : ''}${n.meanCents}`).join('、')}`);
  }
  return lines.join('\n');
}


async function callCoach(messages) {
  const resp = await fetch(`${LLM_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${LLM_API_KEY}` },
    body: JSON.stringify({ model: LLM_MODEL, messages }),
    signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
  });
  if (!resp.ok) return { error: `上游 ${resp.status}` };
  const data = await resp.json();
  const raw = data?.choices?.[0]?.message?.content?.trim();
  return raw ? { raw } : { error: '上游无内容' };
}

async function handleExplain(body) {
  if (!LLM_API_KEY) return { status: 503, payload: { error: 'LLM 未配置' } };
  const messages = [
    { role: 'system', content: LLM_SYSTEM },
    { role: 'user', content: buildDiagnosisPrompt(body) },
  ];
  const allowed = allowedMeasures(body);

  // Hard Supervisor（战略文档 §6）：结构 + 小节白名单 + Claims 级一致性
  // （进入方向/带跑证据/越界因果）全部代码判。违规 → 带违规清单重写，
  // 上限 1 次；仍违规才放弃（前端静默隐藏点评，主训练流程不受影响）。
  let lastError = '上游格式不符';
  for (let attempt = 0; attempt < 2; attempt++) {
    const { raw, error } = await callCoach(messages);
    if (error) return { status: 502, payload: { error } };

    const verdict = validateModelOutput(parseModelJson(raw), allowed, body);
    if (verdict.ok) {
      if (attempt > 0) console.log('[explain] 重写后通过审核');
      return {
        status: 200,
        payload: { text: verdict.note, pattern: verdict.pattern, cites: verdict.cites },
      };
    }
    if (verdict.reason === 'format') return { status: 502, payload: { error: '上游格式不符' } };

    const violations = verdict.violations ?? [];
    console.warn(`[explain] 审核拦截（${verdict.reason}）：${violations.join('；')}`);
    lastError = `审核未通过：${violations.join('；')}`;
    messages.push(
      { role: 'assistant', content: raw },
      {
        role: 'user',
        content: '你的输出未通过事实审核，存在以下问题：\n'
          + violations.map((v, i) => `${i + 1}. ${v}`).join('\n')
          + '\n请修正后重新输出（只输出 JSON，保持原格式；删除或改写违规内容，不要新增诊断数据里没有的断言）。',
      },
    );
  }
  return { status: 422, payload: { error: lastError } };
}

// ── 任务调度：双并发 + FIFO 排队 ─────────────────────────────────────────────
// 整本模式一个 JVM 约 160% CPU / 1GB 内存，4 核 5.8GB 的 VPS 容得下两个同跑；
// 再多的进排队（多人用户测试场景：人人都能提交，不再吃 429 手动重试）。
const MAX_CONCURRENT = Number(process.env.OMR_MAX_CONCURRENT ?? 2);
const MAX_QUEUE = 5; // 排队上限：body 常驻内存（最大 95MB/个），别让人挤爆

/** 全部任务：id → job（queued/running/done/error；结束后由清扫器回收） */
const jobs = new Map();
/** 等待中的任务（FIFO） */
const queue = [];
let runningCount = 0;

/** 有空位就从队头拉任务开跑。 */
function pumpQueue() {
  while (runningCount < MAX_CONCURRENT && queue.length > 0) {
    const next = queue.shift();
    if (next.state !== 'queued') continue; // 排队时被取消/弃单
    next.state = 'running';
    next.startedAt = Date.now();
    runningCount++;
    console.log(`[omr] 开跑 ${next.filename}（排队 ${Math.round((Date.now() - next.enqueuedAt) / 1000)}s）job=${next.id.slice(0, 8)}`);
    void processOmrJob(next).finally(() => {
      runningCount--;
      pumpQueue();
    });
  }
}

/**
 * 引擎专用 exec：spawn + detached 让引擎自成进程组——取消/超时必须杀整组，
 * 引擎往往是"启动器 → java/实际进程"两层，只杀外层会留下孤儿继续烧 CPU
 * （实测：execFile 会忽略 detached 选项，组杀 ESRCH，必须用 spawn）。
 * 子进程登记在 job 上：并发任务的暂停/取消互不殃及。
 * 错误对象带 stdout/stderr/message，与 execFileP 同形（friendlyEngineError 靠它们）。
 */
function execWatched(theJob, file, args, { timeout } = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(file, args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    theJob.children.add(child);
    if (theJob.paused) signalGroup(child, 'SIGSTOP'); // 暂停中启动的实例立即冻结
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    // 暂停期间不计入超时：到点时若在暂停就顺延一个周期
    let timer = null;
    const armTimeout = () => {
      if (!timeout) return;
      timer = setTimeout(() => {
        if (theJob.paused) armTimeout();
        else killGroup(child);
      }, timeout);
    };
    armTimeout();
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      theJob.children.delete(child);
      if (code === 0) {
        resolvePromise({ stdout, stderr });
        return;
      }
      const err = new Error(`${file} 退出 ${code ?? signal}：${stderr.slice(-400)}`);
      Object.assign(err, { code, signal, stdout, stderr });
      reject(err);
    });
  });
}

/** 给引擎进程组发信号（组已散就退回单发）。 */
function signalGroup(child, sig) {
  try {
    process.kill(-child.pid, sig); // 负 pid = 进程组
  } catch {
    try { child.kill(sig); } catch { /* 进程已退出 */ }
  }
}

function killGroup(child) {
  signalGroup(child, 'SIGKILL');
}

/** 取消一个任务：排队中直接出队，跑着的杀引擎（拆页 worker 也不再领新页）。 */
function cancelJob(theJob, reason) {
  theJob.state = 'error';
  theJob.errorStatus = 499;
  theJob.errorText = reason;
  theJob.cancelled = true;
  theJob.body = null; // 排队副本立即释放内存
  const qi = queue.indexOf(theJob);
  if (qi !== -1) queue.splice(qi, 1); // 尸体别占排位（后面的人排位要前移）
  for (const child of theJob.children) killGroup(child);
}

/** 暂停/继续一个任务的全部引擎实例（SIGSTOP 冻结，不占 CPU；SIGCONT 原地继续）。 */
function setJobPaused(theJob, paused) {
  theJob.paused = paused;
  for (const child of theJob.children) signalGroup(child, paused ? 'SIGSTOP' : 'SIGCONT');
}

/**
 * 弃单看门狗的宽限期：前端每 2s 轮询一次，但浏览器对后台标签页有强节流
 * （最低约每分钟醒一次）——切去别的标签不是弃单，宽限必须给到分钟级。
 */
const CANCEL_AFTER_MS = Number(process.env.OMR_CANCEL_MS ?? 3 * 60 * 1000);

// 全局清扫器：排队中的弃单也要清（看门狗只管跑着的），结束的任务回收内存
setInterval(() => {
  const now = Date.now();
  for (const [id, j] of jobs) {
    if (j.state === 'queued' && now - j.lastPollAt > CANCEL_AFTER_MS) {
      cancelJob(j, '任务已取消（页面已离开，无人查询结果）');
      console.log(`[omr] 排队弃单 job=${id.slice(0, 8)}`);
    }
    // 结束 10 分钟后回收（结果早被前端取走；轮询会得到"任务不存在"）
    if (j.state !== 'queued' && j.state !== 'running' && now - j.lastPollAt > 10 * 60 * 1000) {
      jobs.delete(id);
    }
  }
}, 15000).unref();

/** 后台跑完整识别流程，结果/错误写回 job；并发额度由 pumpQueue 管理。 */
async function processOmrJob(theJob) {
  const { engine, filename } = theJob;
  const body = theJob.body;
  theJob.body = null; // 写盘后就不需要常驻内存了
  const safeExt = extname(filename).toLowerCase() || '.png';
  const work = await mkdtemp(join(tmpdir(), 'partmate-omr-'));
  // 用户关了网页就没人再轮询——别让 Audiveris 空烧 CPU、占着并发额度
  const watchdog = setInterval(() => {
    if (theJob.state !== 'running') return;
    if (Date.now() - theJob.lastPollAt < CANCEL_AFTER_MS) return;
    console.log(`[omr] 弃单取消 job=${theJob.id.slice(0, 8)}（${Math.round(CANCEL_AFTER_MS / 1000)}s 无轮询）`);
    cancelJob(theJob, '任务已取消（页面已离开，无人查询结果）');
  }, 15000);
  try {
    const inputPath = join(work, `input${safeExt}`);
    await writeFile(inputPath, body);
    const outDir = join(work, 'out');
    await execFileP('mkdir', ['-p', outDir]);

    try {
      await runEngine(theJob, engine, inputPath, outDir);
    } catch (err) {
      if (theJob.state === 'error') return; // 看门狗已取消：别覆盖取消原因
      const friendly = friendlyEngineError(err);
      theJob.state = 'error';
      theJob.errorStatus = friendly ? 422 : 500;
      theJob.errorText = friendly ?? String(err?.message ?? err).slice(0, 300);
      return;
    }

    // 扫整个工作目录：audiveris/oemer 出在 outDir，homr 出在输入旁边
    const resultPaths = await findResults(work);
    if (resultPaths.length === 0) {
      theJob.state = 'error';
      theJob.errorStatus = 422;
      theJob.errorText = `引擎（${engine}）没有产出 MusicXML——图片可能不够清晰，或不是印刷五线谱`;
      return;
    }
    // 统一返回未压缩 XML（下游的在线校正/导出都吃文本）；
    // 多个输出（Audiveris 切乐章）按序合并成一首
    let payload;
    let ext = extname(resultPaths[0]).toLowerCase();
    let suspects = [];
    let mergedCount = 1;
    try {
      const texts = [];
      for (const p of resultPaths) texts.push(await readResultXml(p));
      const { xml: mergedXml, merged, padded } = mergeMusicXml(texts);
      const repairedXml = fixZeroDurationRests(mergedXml); // 零时值整小节休止会炸掉 OSMD
      mergedCount = merged;
      if (merged > 1) {
        console.warn(`[omr] 合并 ${merged}/${resultPaths.length} 段`
          + (padded > 0 ? `，声部数不一致处垫了 ${padded} 个休止小节` : ''));
      }
      let xml = repairedXml;
      if (theJob.vocalParts !== null) {
        try {
          const normalized = normalizeVocalParts(repairedXml, theJob.vocalParts);
          xml = normalized.xml;
          theJob.normalizedVocalParts = normalized.vocalPartsAfter;
          theJob.prunedPartIds = normalized.removedPartIds;
          theJob.mergedPartIds = normalized.mergedPartIds;
          console.log(`[omr] 声部整理 ${normalized.vocalPartsBefore} → ${normalized.vocalPartsAfter}`
            + (normalized.removedPartIds.length > 0 ? `，清理 ${normalized.removedPartIds.join(',')}` : '')
            + (normalized.mergedPartIds.length > 0 ? `，并入 ${normalized.mergedPartIds.join(',')}` : ''));
        } catch (err) {
          theJob.normalizeWarning = String(err?.message ?? err).slice(0, 180);
          console.warn(`[omr] 声部整理失败，返回原识别结果：${theJob.normalizeWarning}`);
        }
      }
      suspects = suspectMeasures(xml);
      theJob.pageStarts = pageStartMeasures(xml); // 对谱核对锚点（印刷小节号进不了 XML）
      payload = Buffer.from(xml, 'utf8');
      ext = '.musicxml';
    } catch {
      payload = await readFile(resultPaths[0]); // 解包/合并失败就原样回第一段（罕见）
    }
    theJob.resultData = payload;
    theJob.resultExt = ext;
    theJob.suspects = suspects;
    theJob.mergedCount = mergedCount;
    theJob.state = 'done';
    // 用户要求：识别产物不留档，上传与结果都随任务清理（finally 里 rm 工作目录）
  } catch (err) {
    if (theJob.state !== 'error') {
      theJob.state = 'error';
      theJob.errorStatus = 500;
      theJob.errorText = String(err?.message ?? err).slice(0, 300);
    }
  } finally {
    clearInterval(watchdog);
    // 结束也必留痕（成功/失败/被杀都要能从日志看出来，别再靠反推）
    const sec = Math.round((Date.now() - theJob.startedAt) / 1000);
    if (theJob.state === 'done') {
      console.log(`[omr] 完成 job=${theJob.id.slice(0, 8)}（${sec}s，${(theJob.resultData.length / 1024).toFixed(0)}KB）`);
    } else {
      console.warn(`[omr] 失败 job=${theJob.id.slice(0, 8)}（${sec}s）：${theJob.errorText}`);
    }
    void execFileP('rm', ['-rf', work]).catch(() => {}); // 别让 /tmp 越积越多
  }
}

const server = createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/api/explain/status') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ enabled: Boolean(LLM_API_KEY) }));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/explain') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const { status, payload } = await handleExplain(body);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/report') {
      const body = JSON.parse((await readBody(req)).toString('utf8'));
      const result = handleReport(body);
      if (result.ok) await saveMatrix();
      res.writeHead(result.ok ? 200 : 400, { 'content-type': 'application/json' });
      res.end(JSON.stringify(result));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/pieces') {
      const byPiece = new Map();
      for (const r of matrix.values()) {
        const p = byPiece.get(r.pieceTitle) ?? { pieceTitle: r.pieceTitle, members: new Set(), maxMeasure: 0 };
        p.members.add(r.memberName);
        p.maxMeasure = Math.max(p.maxMeasure, r.measure);
        byPiece.set(r.pieceTitle, p);
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify([...byPiece.values()].map((p) => ({
        pieceTitle: p.pieceTitle, memberCount: p.members.size, maxMeasure: p.maxMeasure,
      }))));
      return;
    }
    if (req.method === 'GET' && req.url?.startsWith('/api/heatmap')) {
      const piece = new URL(req.url, 'http://x').searchParams.get('piece') ?? '';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(buildHeatmap(piece)));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/omr/status') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ engine: await detectEngine() }));
      return;
    }
    // 提交识别任务：立即返回 jobId，前端轮询取结果。
    // 之前是同步长请求，多页 PDF 超过 Cloudflare 免费版 ~100s 代理超时被掐（HTTP 524）。
    if (req.method === 'POST' && req.url === '/api/omr') {
      if (queue.length >= MAX_QUEUE) {
        res.writeHead(429, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: `排队的谱子太多了（${queue.length} 份在等），请稍候再试` }));
        return;
      }
      const engine = await detectEngine();
      if (!engine) {
        res.writeHead(503, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          error: '未检测到 OMR 引擎。安装其一：Audiveris（github.com/Audiveris/audiveris，推荐，支持 PDF）'
            + ' 或 oemer（pipx install oemer，仅图片）。',
        }));
        return;
      }
      const filename = decodeURIComponent(req.headers['x-filename'] ?? 'input.png');
      const body = await readBody(req); // 读完再应答，避免半截上传占坑
      const theJob = {
        id: randomUUID(),
        state: 'queued',
        enqueuedAt: Date.now(),
        startedAt: Date.now(), // 开跑时会刷新
        lastPollAt: Date.now(), // 弃单看门狗/清扫器：多久没人来问了
        engine,
        filename,
        vocalParts: parseVocalPartsHint(req.headers['x-vocal-parts']),
        body,
        children: new Set(),
        paused: false,
        cancelled: false,
      };
      jobs.set(theJob.id, theJob);
      queue.push(theJob);
      // 接单必留痕：没有这行，"上传了但 CPU 很低"这类问题只能靠猜
      console.log(`[omr] 接单 ${filename}（${(body.length / 1024 / 1024).toFixed(1)}MB）→ ${engine}, job=${theJob.id.slice(0, 8)}，排队第 ${queue.length} 位`);
      pumpQueue();
      res.writeHead(202, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jobId: theJob.id }));
      return;
    }

    // 轮询任务：queued/running 秒回，done 返回二进制结果——每次请求都远短于 CF 超时
    if (req.method === 'GET' && req.url?.startsWith('/api/omr/job')) {
      const id = new URL(req.url, 'http://x').searchParams.get('id');
      const theJob = jobs.get(id);
      if (!theJob) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: '任务不存在或已过期（服务可能重启过），请重新扫描' }));
        return;
      }
      theJob.lastPollAt = Date.now();
      if (theJob.state === 'queued') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ state: 'queued', position: queue.indexOf(theJob) + 1 }));
        return;
      }
      if (theJob.state === 'running') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          state: 'running',
          paused: theJob.paused,
          elapsedS: Math.round((Date.now() - theJob.startedAt) / 1000),
        }));
        return;
      }
      if (theJob.state === 'error') {
        res.writeHead(theJob.errorStatus ?? 500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ state: 'error', error: theJob.errorText }));
        return;
      }
      const resultHeaders = {
        'content-type': 'application/octet-stream',
        'x-result-ext': theJob.resultExt,
        'x-engine': theJob.engine,
        'x-suspect-measures': theJob.suspects.join(','),
        'x-page-starts': (theJob.pageStarts ?? []).join(','),
        'x-merged-count': String(theJob.mergedCount ?? 1),
      };
      if (theJob.normalizedVocalParts) {
        resultHeaders['x-normalized-vocal-parts'] = String(theJob.normalizedVocalParts);
        resultHeaders['x-pruned-parts'] = (theJob.prunedPartIds ?? []).join(',');
        resultHeaders['x-merged-parts'] = (theJob.mergedPartIds ?? []).join(',');
      }
      if (theJob.normalizeWarning) {
        resultHeaders['x-normalize-warning'] = encodeURIComponent(theJob.normalizeWarning);
      }
      res.writeHead(200, resultHeaders);
      res.end(theJob.resultData);
      return;
    }
    // ── 团员录音：提交 / 列表 / 播放 / 删除 ──
    if (req.method === 'POST' && req.url === '/api/recording') {
      if (recordings.length >= MAX_RECORDINGS) {
        res.writeHead(507, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: '服务器录音已满，请指挥在指挥端清理后再提交' }));
        return;
      }
      const contentType = req.headers['content-type'] ?? 'audio/webm';
      const body = await readBody(req);
      if (body.length > MAX_RECORDING_BYTES) {
        res.writeHead(413, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: '录音太长（上限约 30 分钟）' }));
        return;
      }
      const rec = {
        id: randomUUID(),
        member: decodeURIComponent(req.headers['x-member'] ?? '').slice(0, 40) || '匿名',
        piece: decodeURIComponent(req.headers['x-piece'] ?? '').slice(0, 80),
        part: decodeURIComponent(req.headers['x-part'] ?? '').slice(0, 40),
        durationS: Number(req.headers['x-duration']) || null,
        size: body.length,
        contentType: String(contentType).split(';')[0].trim() || 'audio/webm',
        at: Date.now(),
      };
      await execFileP('mkdir', ['-p', RECORDINGS_DIR]);
      await writeFile(join(RECORDINGS_DIR, rec.id + recordingExt(contentType)), body);
      recordings.push(rec);
      await saveRecordingsIndex();
      console.log(`[rec] 收到录音 ${rec.member}/${rec.piece}/${rec.part}（${Math.round(rec.size / 1024)}KB）`);
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: rec.id }));
      return;
    }
    if (req.method === 'GET' && req.url?.startsWith('/api/recordings')) {
      const piece = new URL(req.url, 'http://x').searchParams.get('piece');
      const list = recordings
        .filter((r) => !piece || r.piece === piece)
        .sort((a, b) => b.at - a.at)
        .map(({ id, member, piece: p, part, durationS, size, at }) => ({ id, member, piece: p, part, durationS, size, at }));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(list));
      return;
    }
    if ((req.method === 'GET' || req.method === 'DELETE') && req.url?.startsWith('/api/recording?')) {
      const id = new URL(req.url, 'http://x').searchParams.get('id');
      const rec = recordings.find((r) => r.id === id);
      if (!rec) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: '录音不存在或已删除' }));
        return;
      }
      const file = join(RECORDINGS_DIR, rec.id + recordingExt(rec.contentType));
      if (req.method === 'DELETE') {
        recordings = recordings.filter((r) => r.id !== id);
        await saveRecordingsIndex();
        void execFileP('rm', ['-f', file]).catch(() => {});
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      try {
        const data = await readFile(file);
        res.writeHead(200, { 'content-type': rec.contentType, 'content-length': data.length });
        res.end(data);
      } catch {
        res.writeHead(410, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: '录音文件丢失' }));
      }
      return;
    }
    // 识别任务的配套控制：暂停（SIGSTOP 冻结引擎，不烧 CPU）/ 继续 / 取消。
    // 只作用于 id 指定的那一单——并发任务互不殃及。
    if (req.method === 'POST' && /^\/api\/omr\/(pause|resume|cancel)(\?|$)/.test(req.url ?? '')) {
      const action = req.url.match(/^\/api\/omr\/(\w+)/)[1];
      const id = new URL(req.url, 'http://x').searchParams.get('id');
      const theJob = jobs.get(id);
      const controllable = theJob && (theJob.state === 'running' || (theJob.state === 'queued' && action === 'cancel'));
      if (!controllable) {
        res.writeHead(409, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: '没有可控制的识别任务' }));
        return;
      }
      if (action === 'cancel') {
        console.log(`[omr] 手动取消 job=${theJob.id.slice(0, 8)}${theJob.state === 'queued' ? '（排队中）' : ''}`);
        cancelJob(theJob, '已取消');
      } else {
        setJobPaused(theJob, action === 'pause');
        console.log(`[omr] ${action === 'pause' ? '暂停' : '继续'} job=${theJob.id.slice(0, 8)}`);
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, paused: theJob.paused }));
      return;
    }
    if (DIST_DIR && req.method === 'GET' && !req.url?.startsWith('/api')) {
      await serveStatic(req, res);
      return;
    }
    res.writeHead(404).end();
  } catch (err) {
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: String(err?.message ?? err).slice(0, 500) }));
  }
});

server.listen(PORT, HOST, async () => {
  console.log(`[omr] listening on ${HOST}:${PORT}, engine: ${await detectEngine() ?? '未安装'}, static: ${DIST_DIR ?? 'off'}`);
});
