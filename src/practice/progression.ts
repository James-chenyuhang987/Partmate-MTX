/**
 * 训练进度：掌握度 / 引导渐撤 / 复习间隔——移植 part-mate-flow 的 review.js。
 *
 * 与 base44 版的关键差别：他们维护一个可变的 Issue/AbilityState 实体存掌握度，
 * 我们**直接从已有的演唱历史推**（同段落最近几遍的小节分做指数加权）。
 * 少一份要同步的状态，就少一处会和真实成绩对不上的地方。
 *
 * 教学依据：运动技能学习里"练习期表现"与"保持/迁移"是两回事——引导给多了
 * 当场唱得好，撤掉就不会。所以升档必须靠无引导复测，而不是靠练了几遍。
 */
import { SCORING } from '../scoring/dictionary';
import type { TakeRecord } from './history';

const P = SCORING.progression;

export type GuideStep = 'full' | 'weak' | 'none';

/** 目标小节区间在某一遍里的平均分；这段没分（没唱到）为 null。 */
export function rangeScore(
  measures: Record<string, number> | undefined,
  fromMeasure: number,
  toMeasure: number,
): number | null {
  if (!measures) return null;
  const vals: number[] = [];
  for (const [key, score] of Object.entries(measures)) {
    const m = Number(key);
    if (!Number.isFinite(m) || !Number.isFinite(score)) continue;
    if (m >= fromMeasure && m <= toMeasure) vals.push(score);
  }
  return vals.length > 0 ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
}

/**
 * 这一段的掌握度：按时间顺序对同曲同声部的小节分做指数加权（新的权重大）。
 *
 * 注意这只是加权平均，不是知识追踪模型——别把它说成学习者建模。
 */
export function masteryFor(
  history: TakeRecord[],
  where: { piece: string; part: string; fromMeasure: number; toMeasure: number; scoringVersion?: string },
): number | null {
  let mastery: number | null = null;
  for (const take of history) {
    if (take.piece !== where.piece || take.part !== where.part) continue;
    if (where.scoringVersion !== undefined && take.scoringVersion !== where.scoringVersion) continue;
    const score = rangeScore(take.measures, where.fromMeasure, where.toMeasure);
    if (score === null) continue;
    mastery = mastery === null ? score : mastery * (1 - P.masteryNewWeight) + score * P.masteryNewWeight;
  }
  return mastery === null ? null : Math.round(mastery);
}

/**
 * 下一档引导：全引导 → 弱引导 → 无引导，没通过就退回去。
 * 只有掌握度够了才降档——撤引导撤早了，练的是挫败感。
 */
export function nextGuideLevel(
  { current, mastery, passed }: { current: GuideStep; mastery: number; passed: boolean },
): GuideStep {
  if (!passed) return current === 'none' ? 'weak' : 'full';
  if (current === 'full') return mastery >= P.fullToWeakMastery ? 'weak' : 'full';
  if (current === 'weak') return mastery >= P.weakToNoneMastery ? 'none' : 'weak';
  return 'none';
}

/** 隔几天再练这段：掌握度低的第二天就回来，无引导连续通过才拉长。 */
export function reviewIntervalDays(
  { mastery, unguidedPassed, successfulRetests }:
  { mastery: number; unguidedPassed?: boolean; successfulRetests: number },
): number {
  const d = P.reviewDays;
  if (unguidedPassed === false) return d.veryWeak; // 无引导没过 → 明天再来
  if (mastery < 60) return d.veryWeak;
  if (mastery < 75) return d.weak;
  if (mastery < 85) return d.fair;
  if (unguidedPassed && successfulRetests >= P.stableRetests) return d.stable;
  return unguidedPassed ? d.passed : d.fair;
}

const GUIDE_CN: Record<GuideStep, string> = { full: '全引导', weak: '弱引导', none: '无引导' };

/** 复盘页那句"下一步"：练什么档、隔几天。没有可判据时返回 null。 */
export function describeNextStep(
  { mastery, current, passed, successfulRetests }:
  { mastery: number | null; current: GuideStep; passed: boolean; successfulRetests: number },
): string | null {
  if (mastery === null) return null;
  const next = nextGuideLevel({ current, mastery, passed });
  const days = reviewIntervalDays({ mastery, unguidedPassed: current === 'none' ? passed : undefined, successfulRetests });
  const when = days === 1 ? '明天' : `${days} 天后`;
  const move = next === current
    ? `继续用${GUIDE_CN[next]}练`
    : `${GUIDE_CN[current]} → ${GUIDE_CN[next]}`;
  return `下一步：${move}，${when}回来复习这段（这段掌握度 ${mastery}）`;
}
