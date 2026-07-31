/**
 * 练习历史（localStorage）：每次跟唱存一条命中率记录，
 * 支持与上一次同曲同声部的成绩对比（提案验收项"前后对比"）。
 */

export interface TakeRecord {
  timestamp: string; // ISO
  piece: string;
  part: string;
  guideLevel: string;
  within50Pct: number;
  worstMeasure: number | null;
}

const KEY = 'partmate.history.v1';
const MAX_RECORDS = 100;

export function loadHistory(): TakeRecord[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(parsed) ? (parsed as TakeRecord[]) : [];
  } catch {
    return [];
  }
}

export function appendHistory(record: TakeRecord): TakeRecord[] {
  const list = [...loadHistory(), record].slice(-MAX_RECORDS);
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* 存满就只留内存态，不阻塞流程 */
  }
  return list;
}

/** 上一次同曲同声部的记录（用于前后对比）；无则 null。 */
export function previousComparable(list: TakeRecord[], piece: string, part: string): TakeRecord | null {
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].piece === piece && list[i].part === part) return list[i];
  }
  return null;
}
