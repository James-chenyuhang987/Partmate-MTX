/**
 * 指挥端热力图（视觉与交互借鉴 base44 版 sing-part-mate 的 Heatmap.jsx）：
 * 声部 × 小节表格，5 档色阶，点格子看各团员得分，最薄弱 Top5，指挥建议。
 * 数据来自 /api/heatmap（真实跟唱上报的 EWMA 矩阵，不是 mock）。
 */

interface HeatmapData {
  parts: Record<string, Record<string, number>>;
  members: Record<string, Record<string, Array<{ name: string; score: number }>>>;
  memberCount: number;
  rowCount: number;
}

/** 与 base44 版一致的 5 档色阶 */
function cellClass(score: number): string {
  if (score >= 85) return 'hm-5';
  if (score >= 70) return 'hm-4';
  if (score >= 55) return 'hm-3';
  if (score >= 40) return 'hm-2';
  return 'hm-1';
}

/** 概览数字（指挥端仪表盘的统计卡用）；数据不可用时返回 null。 */
export interface HeatmapSummary { memberCount: number; weakCount: number }

export async function renderHeatmap(
  container: HTMLElement, pieceTitle: string, totalMeasures: number,
): Promise<HeatmapSummary | null> {
  container.textContent = '加载中…';
  let data: HeatmapData;
  try {
    data = await (await fetch(`/api/heatmap?piece=${encodeURIComponent(pieceTitle)}`)).json() as HeatmapData;
  } catch {
    container.textContent = '热力图加载失败（需要 npm run omr 服务）';
    return null;
  }

  container.textContent = '';
  const parts = Object.keys(data.parts).sort();
  if (parts.length === 0) {
    container.textContent = `《${pieceTitle || '未命名'}》还没有任何上报数据——填好名字，让团员们唱起来。`;
    return null;
  }

  const info = document.createElement('p');
  info.className = 'hm-info';
  info.textContent = `${data.memberCount} 名团员 · ${data.rowCount} 条小节记录（多次演唱按 EWMA 汇合）`;
  container.append(info);

  // 声部 × 小节表
  const wrap = document.createElement('div');
  wrap.className = 'hm-scroll';
  const table = document.createElement('table');
  table.className = 'hm-table';
  const head = table.insertRow();
  head.insertCell().textContent = '声部';
  for (let m = 1; m <= totalMeasures; m++) head.insertCell().textContent = String(m);

  const detail = document.createElement('div');
  detail.className = 'hm-detail';

  for (const part of parts) {
    const row = table.insertRow();
    row.insertCell().textContent = part;
    for (let m = 1; m <= totalMeasures; m++) {
      const cell = row.insertCell();
      const score = data.parts[part][m];
      if (score === undefined) {
        cell.textContent = '—';
        cell.className = 'hm-0';
        continue;
      }
      cell.textContent = String(score);
      cell.className = cellClass(score);
      cell.addEventListener('click', () => {
        const list = data.members[part]?.[m] ?? [];
        detail.textContent = `${part} 第 ${m} 小节 · 平均 ${score} 分 — `
          + list.map((x) => `${x.name} ${x.score}`).join('，');
      });
    }
  }
  wrap.append(table);

  // 色阶图例
  const legend = document.createElement('div');
  legend.className = 'hm-legend';
  for (const [cls, label] of [['hm-1', '< 40'], ['hm-2', '40–55'], ['hm-3', '55–70'], ['hm-4', '70–85'], ['hm-5', '≥ 85']] as const) {
    const item = document.createElement('span');
    const chip = document.createElement('i');
    chip.className = cls;
    item.append(chip, label);
    legend.append(item);
  }

  container.append(wrap, legend, detail);

  // 最薄弱 Top5（借鉴其 weakest 列表）
  const entries: Array<{ part: string; measure: number; score: number }> = [];
  for (const [part, byM] of Object.entries(data.parts)) {
    for (const [m, score] of Object.entries(byM)) entries.push({ part, measure: Number(m), score });
  }
  entries.sort((a, b) => a.score - b.score);
  const weakest = entries.slice(0, 5).filter((e) => e.score < 85);
  if (weakest.length > 0) {
    const box = document.createElement('div');
    box.className = 'hm-weakest';
    const h = document.createElement('b');
    h.textContent = '最薄弱位置：';
    box.append(h);
    box.append(weakest.map((w, i) => `${i + 1}. ${w.part} 第 ${w.measure} 小节（${w.score}分）`).join('　'));
    container.append(box);

    const tip = document.createElement('p');
    tip.className = 'hm-tip';
    const top = weakest[0];
    tip.textContent = `💡 指挥建议：${top.part} 第 ${top.measure} 小节全声部最薄弱，下次排练建议从这里开始；`
      + `团员可用"对抗练习"在干扰声部下巩固该段。`;
    container.append(tip);
  }

  return { memberCount: data.memberCount, weakCount: entries.filter((e) => e.score < 60).length };
}
