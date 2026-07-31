/**
 * 处方路由（提案：硬编码规则选择处方，优先级 进入 > 节奏 > 音准）。
 *
 * 输入一次跟唱的诊断结果，输出至多 3 张处方卡。规则就是数据，
 * LLM（若接入）只负责解释与鼓励，不参与判分与路由。
 */
import type { EntryResult } from '../pitch/entry-tracker';
import type { BiasSpan } from '../pitch/bias';

export type GuideLevel = 'full' | 'weak' | 'none';

export interface TakeData {
  entries: EntryResult[];
  biasSpans: BiasSpan[];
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
}

export const MAX_PRESCRIPTIONS = 3;
/** 无引导复测通过线（音准命中 ≤50 音分的比例） */
export const RETEST_PASS_PCT = 70;
/** 音准处方触发线：整体命中低于该值才开"降速巩固" */
const PITCH_RX_BELOW_PCT = 85;

const VERDICT_CN = { early: '抢拍', late: '滞后', missed: '漏进', ok: '' } as const;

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
