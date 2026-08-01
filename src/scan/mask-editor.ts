/**
 * 涂抹遮罩编辑器：扫描识别前，让用户把干扰项（标题、手写标记、印章、
 * 装饰图案、不需要的声部区域）涂掉——涂过的区域导出时填成纸白。
 *
 * 业界同类：PlayScore/ScanScore 的拍摄预处理与区域工具；这里做手动版，
 * 引擎无关（纯图像预处理），手机触屏可用（pointer events）。
 *
 * 显示层画半透明红（用户能看到涂了哪），导出层把同样笔迹画成白色。
 */

interface Stroke {
  size: number;
  points: Array<[number, number]>; // 图像原始坐标
}

const BRUSH_SIZES = [24, 48, 96];

export function openMaskEditor(file: File): Promise<File | null> {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'mask-overlay';
    overlay.innerHTML = `
      <div class="mask-panel">
        <div class="mask-toolbar">
          <span>涂掉干扰项（标题/手写/印章/不要的区域），涂过处按纸白处理</span>
          <span class="mask-brushes"></span>
          <button data-act="undo">撤销</button>
          <button data-act="clear">清空</button>
          <button data-act="skip">跳过涂抹</button>
          <button data-act="go" class="mask-go">开始识别</button>
          <button data-act="cancel">取消</button>
        </div>
        <div class="mask-canvas-wrap"><canvas></canvas></div>
      </div>`;
    const canvas = overlay.querySelector('canvas') as HTMLCanvasElement;
    const g = canvas.getContext('2d') as CanvasRenderingContext2D;

    const strokes: Stroke[] = [];
    let brush = BRUSH_SIZES[1];
    let drawing: Stroke | null = null;
    const img = new Image();

    // 笔刷选择
    const brushBox = overlay.querySelector('.mask-brushes') as HTMLElement;
    for (const size of BRUSH_SIZES) {
      const b = document.createElement('button');
      b.textContent = size === 24 ? '细' : size === 48 ? '中' : '粗';
      b.dataset.size = String(size);
      if (size === brush) b.classList.add('active');
      b.addEventListener('click', () => {
        brush = size;
        brushBox.querySelectorAll('button').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
      });
      brushBox.append(b);
    }

    function paintStrokes(ctx: CanvasRenderingContext2D, color: string): void {
      ctx.strokeStyle = color;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const s of strokes) {
        ctx.lineWidth = s.size;
        ctx.beginPath();
        for (let i = 0; i < s.points.length; i++) {
          const [x, y] = s.points[i];
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        if (s.points.length === 1) ctx.lineTo(s.points[0][0] + 0.1, s.points[0][1]);
        ctx.stroke();
      }
    }

    function redraw(): void {
      g.clearRect(0, 0, canvas.width, canvas.height);
      g.drawImage(img, 0, 0);
      g.save();
      g.globalAlpha = 0.45;
      paintStrokes(g, '#e03030');
      g.restore();
    }

    /** 屏幕坐标 → 图像原始坐标（canvas 用 CSS 缩放显示） */
    function toImageXY(e: PointerEvent): [number, number] {
      const r = canvas.getBoundingClientRect();
      return [((e.clientX - r.left) / r.width) * canvas.width, ((e.clientY - r.top) / r.height) * canvas.height];
    }

    canvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      drawing = { size: brush, points: [toImageXY(e)] };
      strokes.push(drawing);
      redraw();
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drawing) return;
      drawing.points.push(toImageXY(e));
      redraw();
    });
    canvas.addEventListener('pointerup', () => {
      drawing = null;
    });

    function close(result: File | null): void {
      overlay.remove();
      resolve(result);
    }

    overlay.addEventListener('click', (e) => {
      const act = (e.target as HTMLElement).dataset?.act;
      if (act === 'undo') {
        strokes.pop();
        redraw();
      } else if (act === 'clear') {
        strokes.length = 0;
        redraw();
      } else if (act === 'cancel') {
        close(null);
      } else if (act === 'skip') {
        close(file);
      } else if (act === 'go') {
        if (strokes.length === 0) {
          close(file);
          return;
        }
        // 导出：原图 + 白色笔迹（纸白，OMR 视同空白区域）
        const out = document.createElement('canvas');
        out.width = canvas.width;
        out.height = canvas.height;
        const og = out.getContext('2d') as CanvasRenderingContext2D;
        og.drawImage(img, 0, 0);
        paintStrokes(og, '#ffffff');
        out.toBlob((blob) => {
          if (!blob) {
            close(file);
            return;
          }
          close(new File([blob], file.name.replace(/\.[^.]+$/, '') + '-masked.png', { type: 'image/png' }));
        }, 'image/png');
      }
    });

    img.onload = () => {
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      redraw();
      document.body.append(overlay);
    };
    img.onerror = () => close(file); // 图挂了就跳过涂抹直接识别
    img.src = URL.createObjectURL(file);
  });
}
