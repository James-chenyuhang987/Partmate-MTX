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
import { hasSystematicOffset, type PitchPatterns } from '../pitch/pitch-patterns';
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
  /** 音准问题的形态（整体偏 / 大跳失准 / 长音晃）——每遍都算得出，处方才不会单一 */
  pitchPatterns?: PitchPatterns;
  within50Pct: number;
  worstMeasure: number | null;
  /** 疗效档案挑练法；不传就用保守默认 */
  rxPicker?: RxPicker;
}

/** 处方稳定 id：疗效归档用它，改标题不影响历史 */
export type RxId =
  | 'entry_prep' | 'count_in_entry' | 'counter_part' | 'fatigue_relief'
  | 'steady_pulse' | 'duration_hold' | 'slow_loop'
  | 'pitch_anchor' | 'interval_anchor' | 'sustain_hold' | 'listen_echo';

/** 触发处方的问题类型：疗效统计按「这类问题 × 这个练法」聚合 */
export type IssueKind =
  | 'entry' | 'bias' | 'fatigue' | 'rushing' | 'dragging' | 'duration_short' | 'pitch'
  | 'offset' | 'leap' | 'wobble';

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

/**
 * 把问题小节收成一个区间：先剔掉已被更高优先级处方覆盖的小节，剩下的取前 3 小节。
 *
 * 先剔除再收区间，顺序很重要：若第 6 小节已归大跳处方、第 9 小节还在晃，
 * 直接以 6 为锚点会整段撞上去，把第 9 小节的问题一起丢掉（测试抓到过）。
 */
function spanOf(measures: number[], taken: Prescription[] = []): { from: number; to: number } | null {
  const free = measures.filter((m) => !taken.some((p) => m >= p.fromMeasure && m <= p.toMeasure));
  if (free.length === 0) return null;
  const from = free[0];
  const to = Math.min(free[free.length - 1], from + 2);
  return { from, to };
}

const measureText = (s: { from: number; to: number }): string =>
  (s.from === s.to ? `${s.from} 小节` : `${s.from}–${s.to} 小节`);


/** 一般音准薄弱的两个练法：降速跟唱（保守默认）/ 先听后唱。 */
function pickPitchRx(measure: number, picker?: RxPicker): Prescription {
  const options: Prescription[] = [
    {
      id: 'slow_loop',
      issueKind: 'pitch',
      title: '降速巩固',
      reason: `第 ${measure} 小节音准最薄弱——降速循环，唱稳再提速`,
      steps: [
        '70% 速度跟着引导音唱，先把正确的音高印在耳朵里',
        '第二遍把自己的音量放小一点，专注听准而不是唱响',
        '最后一遍试着不看谱，凭听觉把音找准',
      ],
      fromMeasure: measure,
      toMeasure: measure,
      tempoMultiplier: 0.7,
      guideLevel: 'full',
    },
    {
      id: 'listen_echo',
      issueKind: 'pitch',
      title: '先听后唱',
      reason: `第 ${measure} 小节音准最薄弱——先只听不唱，把音记住再开口`,
      steps: [
        '第一遍只听引导音，不出声，手指跟着谱子走',
        '第二遍在心里默唱，仍然不出声——脑子里先把音摆对',
        '第三遍才真唱，唱完立刻和引导音对一遍差在哪',
      ],
      fromMeasure: measure,
      toMeasure: measure,
      tempoMultiplier: 0.9,
      guideLevel: 'full',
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

  // R2.8 音准的**形态**：同样是"唱不准"，成因不同、练法完全不同。
  // 这三条只需要逐帧的实唱与参考音，每遍都算得出——所以处方不会再只剩降速巩固。
  const pat = take.pitchPatterns;
  if (pat) {
    // ① 整句朝一个方向偏：参考音没建立起来，降速练不掉，要先把基准音钉住
    if (hasSystematicOffset(pat) && pat.systematicCents !== null) {
      const low = pat.systematicCents < 0;
      const cents = Math.abs(pat.systematicCents);
      out.push({
        id: 'pitch_anchor',
        issueKind: 'offset',
        title: '音高锚点校准',
        reason: `整段一致${low ? '偏低' : '偏高'}约 ${cents} 音分（${Math.round(pat.consistency * 100)}% 的音同方向）——`
          + '这不是听不准某个音，是基准音没建立起来',
        steps: [
          '先只听不唱：把引导音的第一个长音听三遍，记住这个高度',
          `跟着引导音唱同一个长音，注意自己习惯性${low ? '往下够' : '往上顶'}——刻意反方向修一点`,
          '再唱整句，中途如果飘了，回到那个长音重新对一次',
        ],
        fromMeasure: 1,
        toMeasure: Math.max(1, take.worstMeasure ?? 1),
        tempoMultiplier: 0.85,
        guideLevel: 'full',
        offlineHint: cents >= 80 ? '偏差接近一个半音，也请确认自己选的声部与八度是否正确' : undefined,
      });
    }
    // ② 只在大跳处偏：音程感问题，降速没用，要拆骨干音。
    // 一种形态只开一张卡：连着好几个小节都跳不准时合成一个区间，别刷同名处方
    const leap = spanOf(pat.leapMissMeasures, out);
    if (leap) {
      const m = leap.from;
      out.push({
        id: 'interval_anchor',
        issueKind: 'leap',
        title: '音程锚点练习',
        reason: `第 ${measureText(leap)}有大跳（四度以上）没跳准——平稳的地方唱得住，一跳就偏`,
        steps: [
          '只唱跳进的两个音：低音 → 高音，慢速反复四遍，把这个距离唱熟',
          '中间加一个过渡音把跳进填成级进，唱两遍，再去掉过渡音直接跳',
          '放回乐句里唱，起跳前先在心里想好目标音的高度',
        ],
        fromMeasure: Math.max(1, m - 1),
        toMeasure: leap.to,
        tempoMultiplier: 0.8,
        guideLevel: 'full',
      });
    }
    // ③ 长音晃：支撑问题，练的是"稳住"，不是"找准"
    const wob = spanOf(pat.wobbleMeasures, out);
    if (wob) {
      out.push({
        id: 'sustain_hold',
        issueKind: 'wobble',
        title: '长音稳定练习',
        reason: `第 ${measureText(wob)}的长音音高晃动明显——起音是对的，但保持不住`,
        steps: [
          '单独把这个长音唱满，眼睛盯住实时音高点，让它停在中线上不上下跑',
          '同一个音做渐强渐弱，确认音高不随音量变化——这一步最能暴露支撑问题',
          '放回乐句里唱，长音后半段格外注意别松',
        ],
        fromMeasure: wob.from,
        toMeasure: wob.to,
        tempoMultiplier: 0.9,
        guideLevel: 'weak',
      });
    }
  }

  // R3 音准兜底：整体命中不达标时练最薄弱小节（已被前面处方覆盖则跳过）。
  // 两个练法：降速跟唱 / 先听后唱——同样的诊断也能出不同练法，由疗效档案挑
  if (
    take.worstMeasure !== null
    && take.within50Pct < PITCH_RX_BELOW_PCT
    && !out.some((p) => take.worstMeasure! >= p.fromMeasure && take.worstMeasure! <= p.toMeasure)
  ) {
    out.push(pickPitchRx(take.worstMeasure, take.rxPicker));
  }

  return out.slice(0, MAX_PRESCRIPTIONS);
}
