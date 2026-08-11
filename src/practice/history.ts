/**
 * 练习历史（localStorage）：每次跟唱存一条命中率记录 + 逐小节得分，
 * 支持与上一次同曲同声部对比（提案验收项"前后对比"），
 * 以及跨次识别"老大难"小节（连着几遍都栽在同一处）。
 */

export interface TakeRecord {
  timestamp: string; // ISO
  piece: string;
  part: string;
  guideLevel: string;
  within50Pct: number;
  worstMeasure: number | null;
  /** 逐小节得分 0–100；老记录可能没有这个字段 */
  measures?: Record<string, number>;
  /** 判定口径版本（评分字典）；口径变更后跨次对比要能识别。老记录可能没有 */
  scoringVersion?: string;
}

export interface RecurringWeakness {
  measure: number;
  /** 最近这些次里，有几次这个小节是弱的 */
  weakTakes: number;
  /** 参与统计的次数 */
  totalTakes: number;
  /** 这些次里该小节的平均分 */
  avgScore: number;
}

const KEY = 'partmate.history.v1';
const MAX_RECORDS = 100;
/** 低于这个分算"这一小节没唱好" */
export const WEAK_SCORE = 70;
/** 跨次统计只看最近几遍 */
export const RECENT_TAKES = 4;
/** 至少栽过几遍才算"老大难"——两遍可能是巧合 */
export const MIN_WEAK_TAKES = 2;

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

/**
 * 上一次同曲同声部的记录（用于前后对比）；无则 null。
 *
 * 传 scoringVersion 时只认同口径的记录：口径一变，命中率的含义就变了，
 * 拿两个口径的数字相减会报出一个纯属换算造成的"进步"。
 */
export function previousComparable(
  list: TakeRecord[],
  piece: string,
  part: string,
  scoringVersion?: string,
): TakeRecord | null {
  for (let i = list.length - 1; i >= 0; i--) {
    const r = list[i];
    if (r.piece !== piece || r.part !== part) continue;
    if (scoringVersion !== undefined && r.scoringVersion !== scoringVersion) continue;
    return r;
  }
  return null;
}

/** 同曲同声部是否存在旧口径的记录（用于提示"口径已更新，不与更早记录对比"）。 */
export function hasStaleVersionRecord(
  list: TakeRecord[],
  piece: string,
  part: string,
  scoringVersion: string,
): boolean {
  return list.some((r) => r.piece === piece && r.part === part && r.scoringVersion !== scoringVersion);
}

/**
 * 反复栽跟头的小节：最近 RECENT_TAKES 次同曲同声部里，
 * 有 ≥MIN_WEAK_TAKES 次低于 WEAK_SCORE 的小节，按平均分升序。
 * 规则每次只看当次演唱，看不见这个——这是跨次才有的信息。
 */
export function recurringWeakMeasures(
  list: TakeRecord[],
  piece: string,
  part: string,
): RecurringWeakness[] {
  const recent = list
    .filter((r) => r.piece === piece && r.part === part && r.measures)
    .slice(-RECENT_TAKES);
  if (recent.length < MIN_WEAK_TAKES) return [];

  const tally = new Map<number, { weak: number; total: number; sum: number }>();
  for (const take of recent) {
    for (const [key, score] of Object.entries(take.measures as Record<string, number>)) {
      const measure = Number(key);
      if (!Number.isFinite(measure) || !Number.isFinite(score)) continue;
      const t = tally.get(measure) ?? { weak: 0, total: 0, sum: 0 };
      t.total += 1;
      t.sum += score;
      if (score < WEAK_SCORE) t.weak += 1;
      tally.set(measure, t);
    }
  }

  return [...tally.entries()]
    .filter(([, t]) => t.weak >= MIN_WEAK_TAKES)
    .map(([measure, t]) => ({
      measure,
      weakTakes: t.weak,
      totalTakes: t.total,
      avgScore: Math.round(t.sum / t.total),
    }))
    .sort((a, b) => a.avgScore - b.avgScore);
}
