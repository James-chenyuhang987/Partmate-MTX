/**
 * 处方路由（提案：硬编码规则选择处方，优先级 进入 > 节奏 > 音准）。
 *
 * 输入一次跟唱的诊断结果，输出至多 3 张处方卡。规则就是数据，
 * LLM（若接入）只负责解释与鼓励，不参与判分与路由。
 */
import type { EntryResult } from '../pitch/entry-tracker';
import type { BiasSpan } from '../pitch/bias';
import type { FatigueSpan } from '../pitch/fatigue';
import type { RhythmIssue } from '../rhythm/rhythm-evaluator';
import { SCORING } from '../scoring/dictionary';

export type GuideLevel = 'full' | 'weak' | 'none';

export interface TakeData {
  entries: EntryResult[];
  biasSpans: BiasSpan[];
  fatigueSpans: FatigueSpan[];
  /** 节奏栈的问题清单（RhythmEvaluator.issues）；无节奏数据时省略 */
  rhythmIssues?: RhythmIssue[];
  within50Pct: number;
  worstMeasure: number | null;
}

export interface Prescription {
  title: string;
  reason: string;
  fromMeasure: number;
  toMeasure: number;
  tempoMultiplier: number;
  guideLevel: GuideLevel;
  /** 对抗练习：循环时调高的干扰声部 */
  raisePart?: string;
  /** 移调过渡（音区疲劳处方：先移低小三度唱顺，再回原调复测） */
  transposeSemitones?: number;
  /** 线下动作提示（系统练不了的部分，例如发声方法要当面学） */
  offlineHint?: string;
}

export const MAX_PRESCRIPTIONS: number = SCORING.prescription.max;
/** 无引导复测通过线（音准命中 ≤50 音分的比例） */
export const RETEST_PASS_PCT: number = SCORING.retest.passPct;
/** 音准处方触发线：整体命中低于该值才开"降速巩固" */
const PITCH_RX_BELOW_PCT = SCORING.prescription.pitchRxBelowPct;

const VERDICT_CN = { early: '抢拍', late: '滞后', missed: '漏唱', ok: '' } as const;

export function retestPassed(within50Pct: number): boolean {
  return within50Pct >= RETEST_PASS_PCT;
}

export function buildPrescriptions(take: TakeData): Prescription[] {
  const out: Prescription[] = [];

  // R1 进入（最高优先级）：按小节聚合，前一小节起循环，降速，全引导
  const entryProblems = take.entries.filter((e) => e.verdict !== 'ok');
  const entryMeasures = [...new Set(entryProblems.map((e) => e.note.measure))].sort((a, b) => a - b);
  for (const m of entryMeasures) {
    const kinds = [...new Set(
      entryProblems.filter((e) => e.note.measure === m).map((e) => VERDICT_CN[e.verdict]),
    )].join('、');
    out.push({
      title: '进入预备练习',
      reason: `第 ${m} 小节进入${kinds}——提前一小节起，数好拍再进`,
      fromMeasure: Math.max(1, m - 1),
      toMeasure: m,
      tempoMultiplier: 0.8,
      guideLevel: 'full',
    });
  }

  // R2 归因：被带跑段做对抗练习（弱引导 + 调高干扰声部）
  for (const s of take.biasSpans) {
    out.push({
      title: '对抗练习',
      reason: `第 ${s.fromMeasure}${s.toMeasure !== s.fromMeasure ? `–${s.toMeasure}` : ''} 小节被 ${s.part} 带跑——弱引导下顶住干扰声部`,
      fromMeasure: s.fromMeasure,
      toMeasure: s.toMeasure,
      tempoMultiplier: 0.9,
      guideLevel: 'weak',
      raisePart: s.part,
    });
  }

  // R2.5 音区疲劳（提案第三条诊断规则）：拆短 + 降速 + 移低小三度过渡，
  // 并提示线下请教发声方法——气息问题系统练不会，只能当面学
  for (const f of take.fatigueSpans) {
    out.push({
      title: '音区疲劳缓解',
      reason: `第 ${f.fromMeasure}${f.toMeasure !== f.fromMeasure ? `–${f.toMeasure}` : ''} 小节后半句一路沉了 ${f.dropCents} 音分——是气息撑不住，不是听不准`,
      fromMeasure: f.fromMeasure,
      toMeasure: f.toMeasure,
      tempoMultiplier: 0.8,
      guideLevel: 'full',
      transposeSemitones: -3, // 移低小三度过渡，唱顺后回原调复测
      offlineHint: '这段建议线下请教老师的发声与气息方法',
    });
  }

  // R2.7 节奏（优化方案 §6–9）：不同节奏错误配不同练法，不是统一降速重复。
  // low_coverage 等无定位问题不开处方——检测不到 ≠ 节奏不好（方案 §16）。
  // entry 型节奏 issue 不在此路由：R1（音高证据的进入检测）已开进入预备练习，避免同小节双卡。
  for (const iss of take.rhythmIssues ?? []) {
    if (iss.measure === null) continue;
    const to = iss.toMeasure ?? iss.measure;
    if (out.some((p) => iss.measure! <= p.toMeasure && to >= p.fromMeasure)) continue;
    if (iss.type === 'rushing' || iss.type === 'dragging') {
      out.push({
        title: '稳拍专项练习',
        reason: `${iss.message}——降速循环建立稳定内拍，唱稳再逐级提回原速`,
        fromMeasure: iss.measure,
        toMeasure: to,
        tempoMultiplier: 0.75,
        guideLevel: 'full',
      });
    } else if (iss.type === 'duration_short') {
      out.push({
        title: '时值保持练习',
        reason: `${iss.message}——起音后撑住，到目标拍点再收音`,
        fromMeasure: Math.max(1, iss.measure - 1),
        toMeasure: iss.measure,
        tempoMultiplier: 0.8,
        guideLevel: 'full',
      });
    }
  }

  // R3 音准：整体命中不达标时，降速循环最薄弱小节（已被前面处方覆盖则跳过）
  if (
    take.worstMeasure !== null
    && take.within50Pct < PITCH_RX_BELOW_PCT
    && !out.some((p) => take.worstMeasure! >= p.fromMeasure && take.worstMeasure! <= p.toMeasure)
  ) {
    out.push({
      title: '降速巩固',
      reason: `第 ${take.worstMeasure} 小节音准最薄弱——降速循环，唱稳再提速`,
      fromMeasure: take.worstMeasure,
      toMeasure: take.worstMeasure,
      tempoMultiplier: 0.7,
      guideLevel: 'full',
    });
  }

  return out.slice(0, MAX_PRESCRIPTIONS);
}
