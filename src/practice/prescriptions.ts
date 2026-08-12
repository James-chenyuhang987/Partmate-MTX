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

/**
 * 同一问题有多个练法时挑一个。规则给出安全候选（数组第一个是保守默认），
 * 由调用方按疗效档案决定最终用哪个——判分与候选生成仍然是纯规则，
 * 个性化只作用在"选哪个练法"这一步。
 */
export type RxPicker = (options: Prescription[]) => Prescription;

export interface TakeData {
  entries: EntryResult[];
  biasSpans: BiasSpan[];
  fatigueSpans: FatigueSpan[];
  /** 节奏栈的问题清单（RhythmEvaluator.issues）；无节奏数据时省略 */
  rhythmIssues?: RhythmIssue[];
  within50Pct: number;
  worstMeasure: number | null;
  /** 疗效档案挑练法；不传就用保守默认 */
  rxPicker?: RxPicker;
}

/** 处方稳定 id：疗效归档用它，改标题不影响历史 */
export type RxId =
  | 'entry_prep' | 'count_in_entry' | 'counter_part' | 'fatigue_relief'
  | 'steady_pulse' | 'duration_hold' | 'slow_loop';

/** 触发处方的问题类型：疗效统计按「这类问题 × 这个练法」聚合 */
export type IssueKind =
  | 'entry' | 'bias' | 'fatigue' | 'rushing' | 'dragging' | 'duration_short' | 'pitch';

export interface Prescription {
  id: RxId;
  issueKind: IssueKind;
  title: string;
  reason: string;
  /** 怎么练的三步（最后一步撤掉提示自检）——照 part-mate-flow 的 steps 结构 */
  steps?: string[];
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

/**
 * 进入问题的两个练法。默认走"降速预备"（保守、给引导多），
 * 但若疗效档案说"数拍进入"在这个人身上更管用，就用它。
 */
function pickEntryRx(measure: number, kinds: string, picker?: RxPicker): Prescription {
  const options: Prescription[] = [
    {
      id: 'entry_prep',
      issueKind: 'entry',
      title: '进入预备练习',
      reason: `第 ${measure} 小节进入${kinds}——提前一小节起，数好拍再进`,
      steps: [
        `降速到 80%，从第 ${Math.max(1, measure - 1)} 小节起唱，跟着引导进`,
        '把注意力放在进入前那一拍：先把气准备好，别等到该出声才吸',
        '最后一遍不看谱，只靠数拍进——这才算记住了',
      ],
      fromMeasure: Math.max(1, measure - 1),
      toMeasure: measure,
      tempoMultiplier: 0.8,
      guideLevel: 'full',
    },
    {
      id: 'count_in_entry',
      issueKind: 'entry',
      title: '数拍进入练习',
      reason: `第 ${measure} 小节进入${kinds}——原速下把"等待"变成主动数拍`,
      steps: [
        '休止处出声数拍，数到进入那一拍立刻起唱',
        '改成心里默数，保持同样的准确度',
        '原速走一遍完整乐句，确认不再抢或拖',
      ],
      fromMeasure: Math.max(1, measure - 1),
      toMeasure: measure,
      tempoMultiplier: 1.0,
      guideLevel: 'weak',
    },
  ];
  return picker ? picker(options) : options[0];
}

export function buildPrescriptions(take: TakeData): Prescription[] {
  const out: Prescription[] = [];

  // R1 进入（最高优先级）：按小节聚合。同一个进入问题有两个练法（降速预备 /
  // 原速数拍），选哪个交给疗效档案——这是"个性化"真正落地的地方。
  const entryProblems = take.entries.filter((e) => e.verdict !== 'ok');
  const entryMeasures = [...new Set(entryProblems.map((e) => e.note.measure))].sort((a, b) => a - b);
  for (const m of entryMeasures) {
    const kinds = [...new Set(
      entryProblems.filter((e) => e.note.measure === m).map((e) => VERDICT_CN[e.verdict]),
    )].join('、');
    out.push(pickEntryRx(m, kinds, take.rxPicker));
  }

  // R2 归因：被带跑段做对抗练习（弱引导 + 调高干扰声部）
  for (const s of take.biasSpans) {
    out.push({
      id: 'counter_part',
      issueKind: 'bias',
      title: '对抗练习',
      reason: `第 ${s.fromMeasure}${s.toMeasure !== s.fromMeasure ? `–${s.toMeasure}` : ''} 小节被 ${s.part} 带跑——${s.part} 会被调大，而且每两小节故意唱错一个音，顶住别跟`,
      steps: [
        `先听清两条线的区别：${s.part} 调大了，你自己声部的引导压低了`,
        `${s.part} 会故意唱错几个音（不是程序出错）——听得见又不被带走，才是声部独立`,
        '最后一遍完全靠自己带住旋律',
      ],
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
      id: 'fatigue_relief',
      issueKind: 'fatigue',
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
        id: 'steady_pulse',
        issueKind: iss.type,
        title: '稳拍专项练习',
        reason: `${iss.message}——降速循环建立稳定内拍，唱稳再逐级提回原速`,
        steps: [
          '降到 75% 走一遍，注意每一拍都踩在引导音上，别抢也别等',
          '把手放在腿上跟着拍点轻点，让身体记住这个速度',
          '逐级提到 85%、原速，每一档都要能稳住才往上加',
        ],
        fromMeasure: iss.measure,
        toMeasure: to,
        tempoMultiplier: 0.75,
        guideLevel: 'full',
      });
    } else if (iss.type === 'duration_short') {
      out.push({
        id: 'duration_hold',
        issueKind: 'duration_short',
        title: '时值保持练习',
        reason: `${iss.message}——起音后撑住，到目标拍点再收音`,
        steps: [
          '单独把这个长音唱满，数够全部拍数再收',
          '加渐强渐弱，确认音高不随音量往下掉',
          '放回乐句里唱，收音时在心里数最后半拍',
        ],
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
      id: 'slow_loop',
      issueKind: 'pitch',
      title: '降速巩固',
      reason: `第 ${take.worstMeasure} 小节音准最薄弱——降速循环，唱稳再提速`,
      steps: [
        '70% 速度跟着引导音唱，先把正确的音高印在耳朵里',
        '第二遍把自己的音量放小一点，专注听准而不是唱响',
        '最后一遍试着不看谱，凭听觉把音找准',
      ],
      fromMeasure: take.worstMeasure,
      toMeasure: take.worstMeasure,
      tempoMultiplier: 0.7,
      guideLevel: 'full',
    });
  }

  return out.slice(0, MAX_PRESCRIPTIONS);
}
