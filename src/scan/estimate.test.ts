import { describe, expect, it } from 'vitest';
import { estimateSeconds, pdfPageCount } from './estimate';

function pdfBytes(pages: number, extra = ''): Uint8Array {
  const body = ['%PDF-1.4', '<< /Type /Pages /Count 3 >>']; // /Pages 不能被计入
  for (let i = 0; i < pages; i++) body.push(`<< /Type /Page /Parent 1 0 R >>`);
  body.push(extra, '%%EOF');
  return new TextEncoder().encode(body.join('\n'));
}

describe('pdfPageCount', () => {
  it('counts /Type /Page objects, excluding /Pages', () => {
    expect(pdfPageCount(pdfBytes(1))).toBe(1);
    expect(pdfPageCount(pdfBytes(5))).toBe(5);
  });

  it('handles no-space form /Type/Page', () => {
    const bytes = new TextEncoder().encode('%PDF <</Type/Page>> <</Type/Page>> <</Type/Pages>>');
    expect(pdfPageCount(bytes)).toBe(2);
  });

  it('falls back to size heuristic for object-stream PDFs', () => {
    // 数不到 /Type /Page：按 500KB/页估
    const bytes = new Uint8Array(1_500_000); // ≈3 页
    bytes.set(new TextEncoder().encode('%PDF-1.7 compressed'));
    expect(pdfPageCount(bytes)).toBe(3);
  });

  it('never returns less than 1', () => {
    expect(pdfPageCount(new TextEncoder().encode('%PDF tiny'))).toBe(1);
  });
});

describe('estimateSeconds', () => {
  it('falls back to table × units with no samples', () => {
    expect(estimateSeconds([], 1, 20)).toBe(20);
    expect(estimateSeconds([], 5, 20)).toBe(100);
  });

  it('uses per-unit rate median with few samples', () => {
    const samples = [{ units: 1, sec: 10 }, { units: 1, sec: 14 }];
    expect(estimateSeconds(samples, 1, 60)).toBe(12);
    expect(estimateSeconds(samples, 4, 60)).toBe(48);
  });

  it('fits a + b·units when pages vary（固定开销被 a 吃掉）', () => {
    // 真实模型：4s 启动 + 每页 15s
    const samples = [
      { units: 1, sec: 19 },
      { units: 2, sec: 34 },
      { units: 5, sec: 79 },
    ];
    // 8 页应约 4 + 15×8 = 124，比率法会给 ~150
    const est = estimateSeconds(samples, 8, 60);
    expect(est).toBeGreaterThan(115);
    expect(est).toBeLessThan(133);
  });

  it('rejects a degenerate fit (negative intercept/slope) and falls back to rate', () => {
    const samples = [
      { units: 1, sec: 100 },
      { units: 2, sec: 10 },
      { units: 3, sec: 5 },
    ];
    const est = estimateSeconds(samples, 4, 60);
    expect(est).toBeGreaterThan(0); // 不会给出负数或荒谬值
  });

  it('clamps into [3, 600] and ignores garbage samples', () => {
    expect(estimateSeconds([{ units: 1, sec: 0.1 }], 1, 1)).toBe(3);
    expect(estimateSeconds([{ units: 1, sec: 500 }], 10, 60)).toBe(600);
    expect(estimateSeconds([{ units: NaN, sec: 9 }, { units: 0, sec: 9 }], 2, 20)).toBe(40);
  });
});
