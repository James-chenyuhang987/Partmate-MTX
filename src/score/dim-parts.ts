/**
 * 非选中声部半透明：在 OSMD 渲染出的 SVG 里，给其他声部的每个小节盖一层
 * 半透明白色矩形。不依赖 OSMD 的染色 API（1.8 无稳定接口，上游 renderer
 * 的 setHighlightedPart 因此是 no-op），只用图形小节的 boundingBox——
 * 与点谱定位同一套数据。谱线、符干、歌词一起变淡，视觉上就是"透明度降低"。
 *
 * 注意：osmd.render()（如窗口缩放触发 autoResize）会重建 SVG 把矩形抹掉，
 * 调用方需在重渲染后重新调用。
 */
import type { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import { instrumentNames } from './parser';

type AnyObj = Record<string, any>;

const DIM_CLASS = 'part-dim';
const DIM_OPACITY = '0.75';
/** 版刻单位的上下留白，把歌词/加线也罩进来 */
const PAD_UNITS = 1;

function finite(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function dim(v: AnyObj, key: string): number | null {
  return finite(v?.[key]) ?? finite(v?.[key]?.realValue);
}

export function dimOtherParts(osmd: OpenSheetMusicDisplay, partName: string): void {
  const anyOsmd = osmd as unknown as AnyObj;
  const svg: SVGSVGElement | null = anyOsmd.container?.querySelector?.('svg') ?? null;
  if (!svg) return;

  svg.querySelectorAll(`.${DIM_CLASS}`).forEach((el) => el.remove());

  // instrument 对象 → 解析时的同一套（去重后）声部名
  const instruments: AnyObj[] = anyOsmd.Sheet?.Instruments ?? [];
  const names = instrumentNames(instruments);
  const nameOf = new Map<AnyObj, string>(instruments.map((ins, i) => [ins, names[i]]));

  const scale = 10 * (anyOsmd.Zoom || 1); // 版刻单位 → SVG 用户坐标
  const measureList: AnyObj[][] = anyOsmd.GraphicSheet?.MeasureList ?? [];

  for (const row of measureList) {
    if (!Array.isArray(row)) continue;
    for (const gm of row) {
      // 声部识别走 ParentStaff.ParentInstrument，与 MeasureList 的行列朝向无关
      const ins = gm?.ParentStaff?.ParentInstrument;
      if (!ins || nameOf.get(ins) === partName) continue;

      const box = gm?.boundingBox;
      const x = finite(box?.absolutePosition?.x);
      const y = finite(box?.absolutePosition?.y);
      const w = dim(box?.size ?? {}, 'width');
      const h = dim(box?.size ?? {}, 'height');
      if (x === null || y === null || w === null || h === null || w <= 0 || h <= 0) continue;

      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      rect.setAttribute('class', DIM_CLASS);
      rect.setAttribute('x', String(x * scale));
      rect.setAttribute('y', String((y - PAD_UNITS) * scale));
      rect.setAttribute('width', String(w * scale));
      rect.setAttribute('height', String((h + 2 * PAD_UNITS) * scale));
      rect.setAttribute('fill', '#ffffff');
      rect.setAttribute('fill-opacity', DIM_OPACITY);
      rect.setAttribute('pointer-events', 'none'); // 不挡点谱定位
      svg.append(rect);
    }
  }
}
