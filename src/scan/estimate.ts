/**
 * OMR 耗时预估：按"文件规模"推测，不再一刀切。
 *
 * 规模单位（units）：图片恒为 1（识别前都被归一到 2600px，耗时近似恒定）；
 * PDF = 页数（Audiveris 逐页处理，耗时按页线性涨）。
 *
 * 模型三级退化：
 *   1. 样本 ≥3 且页数有差异 → 最小二乘拟合 sec = a + b·units
 *      （a 吃掉 JVM 启动等固定开销，b 是每页速率）
 *   2. 有样本但拟合不了 → 每单位速率的中位数 × units
 *   3. 无样本 → 引擎查表值 × units
 */

export interface ScanSample {
  units: number;
  sec: number;
}

const MIN_ESTIMATE_S = 3;
const MAX_ESTIMATE_S = 600; // 服务端引擎超时 5 分钟，预估别越过它太多

/**
 * PDF 页数：扫描字节里的 /Type /Page 计数（排除 /Pages）。
 * 对象流压缩的 PDF 可能数不到 → 按体积兜底（普通扫描件每页约 500KB）。
 */
export function pdfPageCount(bytes: Uint8Array): number {
  const text = new TextDecoder('latin1').decode(bytes);
  const matches = text.match(/\/Type\s*\/Page(?![a-zA-Z])/g);
  if (matches && matches.length > 0) return matches.length;
  return Math.max(1, Math.round(bytes.length / (500 * 1024)));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function clamp(sec: number): number {
  return Math.round(Math.min(MAX_ESTIMATE_S, Math.max(MIN_ESTIMATE_S, sec)));
}

export function estimateSeconds(samples: ScanSample[], units: number, fallbackPerUnitS: number): number {
  const clean = samples.filter(
    (s) => Number.isFinite(s.units) && Number.isFinite(s.sec) && s.units > 0 && s.sec > 0,
  );
  if (clean.length === 0) return clamp(fallbackPerUnitS * units);

  // 一级：最小二乘（需要页数上有变化，否则斜率不可辨识）
  const distinctUnits = new Set(clean.map((s) => s.units)).size;
  if (clean.length >= 3 && distinctUnits >= 2) {
    const n = clean.length;
    const sx = clean.reduce((a, s) => a + s.units, 0);
    const sy = clean.reduce((a, s) => a + s.sec, 0);
    const sxx = clean.reduce((a, s) => a + s.units * s.units, 0);
    const sxy = clean.reduce((a, s) => a + s.units * s.sec, 0);
    const denom = n * sxx - sx * sx;
    if (denom > 0) {
      let b = (n * sxy - sx * sy) / denom;
      let a = (sy - b * sx) / n;
      // 物理约束：固定开销与每页速率都不为负；违反则此拟合不可信，走比率
      if (b >= 0 && a >= 0) {
        return clamp(a + b * units);
      }
    }
  }

  // 二级：每单位速率中位数
  const rate = median(clean.map((s) => s.sec / s.units));
  return clamp(rate * units);
}
