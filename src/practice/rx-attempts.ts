/**
 * 处方疗效档案（localStorage）——移植 part-mate-flow 的 effectiveness 思路。
 *
 * 我们原来"开了药从不看疗效"：处方按硬编码优先级推，练完有没有用不回收，
 * 同一张没用的处方会一直推给同一个人。这里补上那一环：
 * 每次处方练习记「练前 / 练后 / 提升」，按 问题类型 × 处方 聚合出有效率与保持率，
 * 用来在**同一个问题的多个练法之间**做个性化选择。
 *
 * 只用本地存储：疗效是个人训练数据，没有理由上云（对照 base44 版把它塞进
 * 托管数据库 + 账号体系，那与"识别完就删"的隐私原则冲突）。
 */
import { SCORING } from '../scoring/dictionary';

const P = SCORING.progression;

export interface RxAttempt {
  timestamp: string; // ISO
  scoringVersion: string;
  piece: string;
  part: string;
  /** 处方稳定 id（改标题不影响历史归档） */
  rxId: string;
  /** 触发它的问题类型：entry/bias/fatigue/rushing/dragging/duration_short/pitch */
  issueKind: string;
  fromMeasure: number;
  toMeasure: number;
  guideLevel: string;
  /** 练前：目标小节的平均分（来自开处方那一遍） */
  baselineScore: number;
  /** 练后：同一批小节在处方练习那一遍的平均分 */
  postScore: number;
  gain: number;
  effective: boolean;
  /** 无引导复测回填：那时这段还剩多少分（null=还没测过） */
  retentionScore?: number | null;
  retentionKept?: boolean;
}

export interface RxStats {
  count: number;
  avgGain: number;
  effectiveCount: number;
  effectiveRate: number;
  /** 做过保持检查的次数 */
  retentionCount: number;
  /** 保持住的比例；没检查过为 null */
  retentionRate: number | null;
}

const KEY = 'partmate.rxAttempts.v1';
const MAX_ATTEMPTS = 200;

export function loadRxAttempts(): RxAttempt[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(parsed) ? (parsed as RxAttempt[]) : [];
  } catch {
    return [];
  }
}

function save(list: RxAttempt[]): RxAttempt[] {
  const capped = list.slice(-MAX_ATTEMPTS);
  try {
    localStorage.setItem(KEY, JSON.stringify(capped));
  } catch {
    /* 存满就只留内存态，不阻塞练习 */
  }
  return capped;
}

/** 记一次处方实验；gain/effective 由这里算，调用方只给前后分。 */
export function appendRxAttempt(
  a: Omit<RxAttempt, 'gain' | 'effective'>,
  list: RxAttempt[] = loadRxAttempts(),
): { attempts: RxAttempt[]; attempt: RxAttempt } {
  const gain = Math.round(a.postScore - a.baselineScore);
  const attempt: RxAttempt = { ...a, gain, effective: gain >= P.effectiveGain };
  return { attempts: save([...list, attempt]), attempt };
}

/**
 * 无引导复测回填保持率：这是区分"当时练会了"和"真学会了"的唯一依据。
 *
 * 复测唱的是整首，所以**所有**还没查过的带引导处方一次都能查——各按自己的
 * 目标小节取分。只填最近一张的话，先练的那几张永远等不到保持率。
 *
 * @param scoreOf 给定小节区间，返回这次复测在该区间的得分；没唱到返回 null
 */
export function backfillRetention(
  scoreOf: (fromMeasure: number, toMeasure: number) => number | null,
  where: { piece: string; part: string },
  list: RxAttempt[] = loadRxAttempts(),
): { attempts: RxAttempt[]; updated: RxAttempt[] } {
  const updated: RxAttempt[] = [];
  const next = list.map((a) => {
    if (a.piece !== where.piece || a.part !== where.part) return a;
    if (a.guideLevel === 'none') return a; // 复测本身不算被检查的对象
    if (a.retentionScore != null) return a; // 已经查过
    const score = scoreOf(a.fromMeasure, a.toMeasure);
    if (score === null) return a; // 这次没唱到这段，留着下次查
    const filled: RxAttempt = {
      ...a,
      retentionScore: Math.round(score),
      retentionKept: score >= a.postScore - P.retentionDropTolerance,
    };
    updated.push(filled);
    return filled;
  });
  return { attempts: updated.length > 0 ? save(next) : list, updated };
}

function summarize(rows: RxAttempt[]): RxStats {
  const checked = rows.filter((r) => r.retentionScore != null);
  return {
    count: rows.length,
    avgGain: rows.reduce((s, r) => s + r.gain, 0) / rows.length,
    effectiveCount: rows.filter((r) => r.effective).length,
    effectiveRate: rows.filter((r) => r.effective).length / rows.length,
    retentionCount: checked.length,
    retentionRate: checked.length > 0 ? checked.filter((r) => r.retentionKept).length / checked.length : null,
  };
}

/**
 * 某个练法在某类问题上的表现。
 * 优先用「这类问题 + 这张处方」的记录；没有就退到「这张处方」的全部记录。
 * 只统计同口径的记录——分数含义变了就不能混着算。
 */
export function rxStats(
  attempts: RxAttempt[],
  rxId: string,
  issueKind: string,
  scoringVersion?: string,
): RxStats | null {
  const usable = attempts.filter(
    (a) => a.rxId === rxId && (scoringVersion === undefined || a.scoringVersion === scoringVersion),
  );
  const sameIssue = usable.filter((a) => a.issueKind === issueKind);
  const rows = sameIssue.length > 0 ? sameIssue : usable;
  return rows.length > 0 ? summarize(rows) : null;
}

/**
 * 疗效综合分（用于在同一问题的多个练法之间排序）。
 *
 * 平均改善 × 有效率，加保持率奖惩，再按样本量向 fallback 收缩：
 * 练过 1 次的不该盖过练过 8 次的。数据为空时就是 fallback（= 规则给的先验顺序）。
 */
export function effectivenessScore(stats: RxStats | null, fallback: number): number {
  if (!stats || stats.count === 0) return fallback;
  const shrink = stats.count / (stats.count + P.shrinkK);
  const retentionBonus = stats.retentionRate === null ? 0 : (stats.retentionRate - 0.5) * 6;
  const observed = stats.avgGain * (0.6 + 0.4 * stats.effectiveRate) + retentionBonus;
  return observed * shrink + fallback * (1 - shrink);
}

/**
 * 同一问题的多个练法里挑一个：按疗效综合分排，规则给的顺序作先验。
 *
 * 先验分递减（数组第一个是规则认为最稳的），所以没数据时永远选第一个；
 * 只有当另一个练法在这个人身上反复更管用时，才会被翻盘。
 */
export function pickByEffectiveness<T extends { id: string; issueKind: string }>(
  options: T[],
  attempts: RxAttempt[],
  scoringVersion?: string,
): T {
  return [...options]
    .map((option, i) => ({
      option,
      score: effectivenessScore(
        rxStats(attempts, option.id, option.issueKind, scoringVersion),
        (options.length - i) * 2, // 规则先验：越靠前分越高
      ),
    }))
    .sort((a, b) => b.score - a.score)[0].option;
}

/** 一句人话的疗效说明（挂在处方卡上）；没数据时返回 null，不编话。 */
export function describeStats(stats: RxStats | null): string | null {
  if (!stats || stats.count === 0) return null;
  const gain = stats.avgGain >= 0 ? `+${stats.avgGain.toFixed(1)}` : stats.avgGain.toFixed(1);
  const retention = stats.retentionRate === null
    ? ''
    : `，复测时 ${Math.round(stats.retentionRate * 100)}% 保持住了`;
  return `这张处方你练过 ${stats.count} 次、${stats.effectiveCount} 次明显改善，平均 ${gain} 分${retention}`;
}
