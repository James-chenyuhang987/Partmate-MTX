/**
 * 在线校对 — 嵌入 Flat.io 编辑器（免费 community 档含编辑模式）。
 *
 * OMR 结果 → loadMusicXML（.mxl 二进制或 XML 文本都吃）→ 用户在完整
 * 编辑器里改音高/节奏 → getMusicXML() 导回 → 重新进检测管线。
 *
 * appId：localhost 开发不受限；线上域名需在 flat.io/developers/apps
 * 免费注册一个 App 并把域名加白名单，然后填到下面 FLAT_APP_ID
 * （或 localStorage 'partmate.flat-app-id' 覆盖）。
 * 注意：谱子会上传到 flat.io 的服务器——数据敏感场景改用 MuseScore 回路。
 */
import Embed from 'flat-embed';

const FLAT_APP_ID = '6a6daf0c4eb7a389e1db357d'; // flat.io App（白名单：partmate.bnds.fun）

function appId(): string | undefined {
  return localStorage.getItem('partmate.flat-app-id') ?? (FLAT_APP_ID || undefined);
}

/**
 * Flat 的 JS API 在生产域名要付费 Embed 计划（FEATURE_NOT_AVAILABLE），
 * localhost 开发不受限——校对是团队的活，本地用足够；
 * 若日后购买计划或换 appId，配置 localStorage 'partmate.flat-app-id' 即自动启用。
 */
export function flatEditorAvailable(): boolean {
  const host = location.hostname;
  return host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1'
    || localStorage.getItem('partmate.flat-app-id') !== null;
}

/** flat SDK 的 rejection 常是 {code, message} 对象，别让它变成 [object Object] */
function errText(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'object' && err !== null) return JSON.stringify(err);
  return String(err);
}

export function openFlatEditor(source: Blob, name: string): Promise<File | null> {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'mask-overlay';
    overlay.innerHTML = `
      <div class="mask-panel flat-panel">
        <div class="mask-toolbar">
          <span>在线校对：直接修改音符/节奏，完成后回到跟练</span>
          <button data-act="done" class="mask-go">完成校对</button>
          <button data-act="cancel">取消</button>
        </div>
        <div class="flat-container"></div>
      </div>`;
    document.body.append(overlay);

    const id = appId();
    const embed = new Embed(overlay.querySelector('.flat-container') as HTMLElement, {
      embedParams: {
        mode: 'edit',
        controlsPosition: 'top',
        ...(id ? { appId: id } : {}), // 未配置时省略整个键（undefined 会被序列化进 URL）
      },
    });

    let busy = false;
    function close(result: File | null): void {
      overlay.remove();
      resolve(result);
    }

    overlay.addEventListener('click', async (e) => {
      const act = (e.target as HTMLElement).dataset?.act;
      if (busy || !act) return;
      if (act === 'cancel') {
        close(null);
        return;
      }
      if (act === 'done') {
        busy = true;
        try {
          const xml = (await embed.getMusicXML()) as string;
          const base = name.replace(/\.[^.]+$/, '');
          close(new File([xml], `${base}-校对.musicxml`, { type: 'application/xml' }));
        } catch (err) {
          busy = false;
          alert(`导出失败：${errText(err)}`);
        }
      }
    });

    void (async () => {
      try {
        const bytes = new Uint8Array(await source.arrayBuffer());
        // XML 文本给字符串，.mxl 给二进制（SDK 两种都支持）
        const isXml = bytes[0] === 0x3c || (bytes[0] === 0xef && bytes[3] === 0x3c);
        await embed.loadMusicXML(isXml ? new TextDecoder().decode(bytes) : bytes);
      } catch (err) {
        close(null);
        alert(`在线编辑器加载失败：${errText(err)}\n（域名需在 flat.io App 的 Embed 白名单里，或改用 MuseScore 校对）`);
      }
    })();
  });
}
