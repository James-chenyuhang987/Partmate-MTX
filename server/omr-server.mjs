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
import { execFile } from 'node:child_process';
import { access, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);
const PORT = 8017;
const EXEC_TIMEOUT_MS = 5 * 60 * 1000; // OMR 很慢，给 5 分钟

async function which(cmd) {
  try {
    await execFileP('which', [cmd]);
    return true;
  } catch {
    return false;
  }
}

/** Audiveris 可执行文件：PATH 里的，或 macOS .app 内的。 */
async function findAudiveris() {
  if (await which('audiveris')) return 'audiveris';
  const appBin = '/Applications/Audiveris.app/Contents/MacOS/Audiveris';
  try {
    await access(appBin);
    return appBin;
  } catch {
    return null;
  }
}

async function detectEngine() {
  if (process.env.OMR_CMD) return 'mock';
  if (await findAudiveris()) return 'audiveris';
  if (await which('uvx')) return 'homr';
  if (await which('oemer')) return 'oemer';
  return null;
}

/** 递归找输出目录里的 MusicXML（audiveris 出 .mxl，oemer 出 .musicxml）。 */
async function findResult(dir) {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  const hit = entries.find((e) => e.isFile() && /\.(mxl|musicxml|xml)$/i.test(e.name));
  if (!hit) return null;
  return join(hit.parentPath ?? hit.path, hit.name);
}

async function runEngine(engine, inputPath, outDir) {
  if (engine === 'mock') {
    const cmd = process.env.OMR_CMD.replaceAll('{in}', inputPath).replaceAll('{outdir}', outDir);
    await execFileP('sh', ['-c', cmd], { timeout: EXEC_TIMEOUT_MS });
    return;
  }
  if (engine === 'audiveris') {
    const bin = await findAudiveris();
    await execFileP(bin, ['-batch', '-export', '-output', outDir, inputPath], { timeout: EXEC_TIMEOUT_MS });
    return;
  }
  // 图片引擎：PDF 先转首页 PNG（sips 只转第一页——多页请装 Audiveris）
  let img = inputPath;
  if (extname(inputPath).toLowerCase() === '.pdf') {
    img = join(outDir, 'page1.png');
    await execFileP('sips', ['-s', 'format', 'png', inputPath, '--out', img], { timeout: 60_000 });
  }
  // 手机原图动辄 4000px+，识别不需要——缩到 2600px 内能把 CPU 推理提速数倍
  // ponytail: 2600 是经验安全值，识别质量下降时首先调回原图试
  const MAX_PX = 2600;
  const { stdout: dims } = await execFileP('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', img], { timeout: 30_000 });
  const px = [...dims.matchAll(/pixel(?:Width|Height): (\d+)/g)].map((m) => Number(m[1]));
  if (Math.max(...px, 0) > MAX_PX) {
    await execFileP('sips', ['-Z', String(MAX_PX), img], { timeout: 60_000 });
  }
  if (engine === 'homr') {
    // homr 把 .musicxml 输出在输入图片旁边；img 已在 outDir（PDF 转来的）
    // 或 work 根（原始图片）——findResult 扫的是整个 work 目录
    await execFileP('uvx', ['homr', img], { timeout: EXEC_TIMEOUT_MS });
    return;
  }
  await execFileP('oemer', [img, '-o', join(outDir, 'result.musicxml')], { timeout: EXEC_TIMEOUT_MS });
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

const server = createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/api/omr/status') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ engine: await detectEngine() }));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/omr') {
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
      const safeExt = extname(filename).toLowerCase() || '.png';
      const work = await mkdtemp(join(tmpdir(), 'partmate-omr-'));
      const inputPath = join(work, `input${safeExt}`);
      await writeFile(inputPath, await readBody(req));

      const outDir = join(work, 'out');
      await execFileP('mkdir', ['-p', outDir]);
      await runEngine(engine, inputPath, outDir);

      // 扫整个工作目录：audiveris/oemer 出在 outDir，homr 出在输入旁边
      const resultPath = await findResult(work);
      if (!resultPath) {
        res.writeHead(422, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: `引擎（${engine}）没有产出 MusicXML——图片可能不够清晰，或不是印刷谱` }));
        return;
      }
      const data = await readFile(resultPath);
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'x-result-ext': extname(resultPath).toLowerCase(),
        'x-engine': engine,
      });
      res.end(data);
      return;
    }
    res.writeHead(404).end();
  } catch (err) {
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: String(err?.message ?? err).slice(0, 500) }));
  }
});

server.listen(PORT, '127.0.0.1', async () => {
  console.log(`[omr] listening on 127.0.0.1:${PORT}, engine: ${await detectEngine() ?? '未安装'}`);
});
