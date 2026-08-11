/**
 * 节奏评估。移植自 part-mate-flow 的 RhythmEvaluator V2，阈值/权重收进评分字典。
 *
 * 四个子维度（战略文档 §4 的"节奏最小闭环"）：
 *   起音 IOI（Huber 三段映射，节拍自适应容差）/ 时值完整度 / 节奏稳定度
 *   （乐句内偏差离散度 + 趋势斜率——越唱越赶/拖）/ 进入（休止后，固定 150ms 口径）。
 * 数据不足时诚实回 null，不给自动分。
 */
import { SCORING } from '../scoring/dictionary';
import type { MatchedNoteEvent } from './onset-detector';
import type { RhythmScoreModel } from './score-events';

const R = SCORING.rhythm;

export interface RhythmIssue {
  priority: number;
  measure: number | null;
  /** 跨小节问题（rushing/dragging）的结束小节；单点问题不填 */
  toMeasure?: number;
  type: 'entry' | 'rushing' | 'dragging' | 'duration_short' | 'low_coverage';
  message: string;
}

export interface RhythmResult {
  /** 数据不足为 null（诚实报告，不自动给分） */
  rhythmScore: number | null;
  onsetScore: number;
  entryScore: number;
  durationScore: number;
  stabilityScore: number;
  /** 可判定事件占比 0–1 */
  coverage: number;
  avgAbsOnsetErrorMs: number;
  durationShortCount: number;
  issues: RhythmIssue[];
}

/** 常规音的节拍自适应容差。 */
export function tempoToleranceMs(beatMs: number): number {
  return Math.max(R.tempoToleranceMinMs, Math.min(R.tempoToleranceMaxMs, R.tempoToleranceBeatRatio * beatMs));
}

/** Huber 三段映射：|Δt|/τ ≤ 0.5 → 100；0.5–2.0 线性到 0；>2.0 → 0。 */
export function huberScore(deltaMs: number, tau: number): number {
  const e = Math.abs(deltaMs) / tau;
  if (e <= R.huberFullZone) return 100;
  if (e <= R.huberZeroZone) return 100 * (1 - (e - R.huberFullZone) / (R.huberZeroZone - R.huberFullZone));
  return 0;
}

export function evaluateRhythm(model: RhythmScoreModel, matched: MatchedNoteEvent[]): RhythmResult {
  const tau = tempoToleranceMs(model.beatMs);
  const judgeable = matched.filter((e) => e.status === 'matched' && e.deltaMs !== null);
  const coverage = matched.length > 0 ? judgeable.length / matched.length : 0;

  if (judgeable.length === 0) {
    return {
      rhythmScore: null,
      onsetScore: 0,
      entryScore: 0,
      durationScore: 0,
      stabilityScore: 0,
      coverage,
      avgAbsOnsetErrorMs: 0,
      durationShortCount: 0,
      issues: [{ priority: 99, measure: null, type: 'low_coverage', message: '本段起音检测不足，节奏无法可靠评分' }],
    };
  }

  // 起音（常规）与进入（休止后）分开算
  let onsetSum = 0;
  let onsetCount = 0;
  let entrySum = 0;
  let entryCount = 0;
  const absErrors: number[] = [];
  const issues: RhythmIssue[] = [];
  for (const e of judgeable) {
    const delta = e.deltaMs as number;
    const score = huberScore(delta, e.ref.isEntry ? SCORING.entry.toleranceMs : tau);
    absErrors.push(Math.abs(delta));
    if (e.ref.isEntry) {
      entrySum += score;
      entryCount++;
      if (score < 60) {
        issues.push({
          priority: 1,
          measure: e.ref.measure,
          type: 'entry',
          message: `第${e.ref.measure}小节休止后${delta > 0 ? '晚进' : '早进'}约${Math.abs(Math.round(delta))}ms`,
        });
      }
    } else {
      onsetSum += score;
      onsetCount++;
    }
  }
  const onsetScore = onsetCount > 0 ? onsetSum / onsetCount : 0;
  // 曲子没有休止后进入时，进入维度用起音分代理（不空转拉低总分）
  const entryScore = entryCount > 0 ? entrySum / entryCount : onsetScore;

  // 时值完整度
  const withRatio = judgeable.filter((e) => e.ratio !== null);
  let durationScore = 0;
  let durationShortCount = 0;
  if (withRatio.length > 0) {
    let sum = 0;
    for (const e of withRatio) {
      const r = e.ratio as number;
      let s: number;
      if (r >= R.durationOkLow && r <= R.durationOkHigh) s = 100;
      else if (r < R.durationOkLow) s = Math.max(0, 100 * (r / R.durationOkLow));
      else s = Math.max(0, 100 * (1 - (r - R.durationOkHigh) / R.durationOkLow));
      sum += s;
      if (r < R.durationOkLow) {
        durationShortCount++;
        // 只点名长音（短音的 ratio 噪声大）
        if (e.ref.expectedDurationMs >= model.beatMs * 1.5) {
          issues.push({
            priority: 4,
            measure: e.ref.measure,
            type: 'duration_short',
            message: `第${e.ref.measure}小节长音只保持了目标时值的 ${Math.round(r * 100)}%`,
          });
        }
      }
    }
    durationScore = sum / withRatio.length;
  }

  // 稳定度 + 赶/拖趋势
  const stabilityScore = computeStability(judgeable, issues);

  const w = R.weights;
  const rhythmScore = Math.round(
    w.onset * onsetScore + w.duration * durationScore + w.stability * stabilityScore + w.entry * entryScore,
  );

  return {
    rhythmScore,
    onsetScore: Math.round(onsetScore),
    entryScore: Math.round(entryScore),
    durationScore: Math.round(durationScore),
    stabilityScore: Math.round(stabilityScore),
    coverage: Math.round(coverage * 100) / 100,
    avgAbsOnsetErrorMs: Math.round(absErrors.reduce((a, b) => a + b, 0) / absErrors.length),
    durationShortCount,
    issues: issues.sort((a, b) => a.priority - b.priority),
  };
}

function computeStability(judgeable: MatchedNoteEvent[], issues: RhythmIssue[]): number {
  const byPhrase = new Map<number | null, MatchedNoteEvent[]>();
  for (const e of judgeable) {
    const list = byPhrase.get(e.ref.phraseId);
    if (list) list.push(e);
    else byPhrase.set(e.ref.phraseId, [e]);
  }

  const phraseScores: number[] = [];
  for (const events of byPhrase.values()) {
    events.sort((a, b) => a.ref.expectedOnsetMs - b.ref.expectedOnsetMs);
    if (events.length < 2) continue;
    const deltas = events.map((e) => e.deltaMs as number);
    const mean = deltas.reduce((a, b) => a + b, 0) / deltas.length;
    const std = Math.sqrt(deltas.reduce((a, b) => a + (b - mean) ** 2, 0) / deltas.length);

    // 趋势斜率（最小二乘）：整句越唱越赶/拖
    const n = deltas.length;
    const xMean = (n - 1) / 2;
    let num = 0;
    let den = 0;
    for (let i = 0; i < n; i++) {
      num += (i - xMean) * (deltas[i] - mean);
      den += (i - xMean) ** 2;
    }
    const slope = den > 0 ? num / den : 0;

    const dispScore = Math.max(0, 100 * (1 - std / 150));
    const trendScore = Math.max(0, 100 * (1 - Math.abs(slope) / 50));
    phraseScores.push(Math.max(0, Math.min(100, 0.6 * dispScore + 0.4 * trendScore)));

    if (events.length >= 4) {
      const drift = deltas[deltas.length - 1] - deltas[0];
      if (Math.abs(drift) > 120) {
        const from = events[0].ref.measure;
        const to = events[events.length - 1].ref.measure;
        issues.push({
          priority: 3,
          measure: from,
          toMeasure: to,
          type: drift < 0 ? 'rushing' : 'dragging',
          message: `第${from}–${to}小节整句${drift < 0 ? '越唱越赶' : '越唱越拖'}（漂移约${Math.abs(Math.round(drift))}ms）`,
        });
      }
    }
  }

  return phraseScores.length > 0
    ? phraseScores.reduce((a, b) => a + b, 0) / phraseScores.length
    : 70; // 全是孤音无从谈稳定：给中性分，不奖不罚
}
