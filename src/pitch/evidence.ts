/**
 * 一次跟唱的证据强度评估（战略文档 §5"把不确定性做成产品功能"的最小版）。
 *
 * 信号弱时系统不该装作确定：不出确定性诊断、不叫 LLM 点评（它只会一本正经
 * 地解释噪声），改为列出候选解释——每条来自规则触发的解释库、必须绑定练法。
 *
 * ponytail: 当前只有一个音高检测器，做不了文档里的 evidence_agreement
 * （多检测源仲裁）——先把 strength 这半边做实；上第二个检测器（如能量
 * onset）后再谈 CONFLICTING_EVIDENCE。
 */
import type { NoteModel } from '../vendor/sing-attune/score-model';
import type { SessionFrame } from '../vendor/sing-attune/session-recording';
import { SCORING, isVoicedFrame } from '../scoring/dictionary';

export type EvidenceLevel = 'supported' | 'low';

export interface EvidenceMetrics {
  /** 有参考音对齐的帧数 */
  alignedFrames: number;
  /** 对齐帧的平均置信度 */
  avgConf: number;
  /** 低置信帧占比（全帧口径——设备/噪声问题的信号） */
  lowConfRatio: number;
  /** 覆盖率：唱到的参考音数 / 应唱的参考音数 */
  noteCoverage: number;
}

export interface ExplanationCandidate {
  id: string;
  /** 现象说明（只陈述可观测现象，不推断生理原因） */
  text: string;
  /** 绑定的练法——不允许只说可能不给动作（文档 §5.2） */
  guidance: string;
}

export interface EvidenceAssessment {
  level: EvidenceLevel;
  metrics: EvidenceMetrics;
  /** level = low 时的候选解释（规则触发，非 LLM 生成） */
  candidates: ExplanationCandidate[];
}

/** 判弱阈值（v1 经验值，待黄金集校准）：写在这里而不是散在逻辑里 */
const LOW_AVG_CONF = 0.68;
const LOW_CONF_RATIO = 0.45;
const LOW_NOTE_COVERAGE = 0.5;
const MIN_ALIGNED_FRAMES = 30;

/**
 * 候选解释库：每条有触发规则、现象表述、绑定练法。
 * "所有可能" = 所有被当前证据触发的候选（文档 §7），不让 LLM 凭常识脑补。
 */
const EXPLANATION_LIBRARY: Array<{
  id: string;
  trigger: (m: EvidenceMetrics) => boolean;
  text: string;
  guidance: string;
}> = [
  {
    id: 'weak-signal',
    trigger: (m) => m.lowConfRatio > LOW_CONF_RATIO || m.avgConf < LOW_AVG_CONF,
    text: '本次录音信号较弱（低置信帧偏多）——可能是距离麦克风太远、环境噪声或音量较小',
    guidance: '靠近麦克风、减少环境噪声后再唱一遍；如果自己听起来正常，可以先继续练，不必反复纠结这一处',
  },
  {
    id: 'short-take',
    trigger: (m) => m.noteCoverage < LOW_NOTE_COVERAGE && m.alignedFrames >= MIN_ALIGNED_FRAMES,
    text: '本次只唱到了一部分参考音（可能中途停顿或只唱了片段）',
    guidance: '完整唱完一遍再看统计；只想练某一段可以用 Shift+点击设循环区间，循环内的统计是可信的',
  },
  {
    id: 'too-few-frames',
    trigger: (m) => m.alignedFrames < MIN_ALIGNED_FRAMES,
    text: '有效演唱数据太少，不足以支撑任何结论',
    guidance: '戴好耳机、点播放跟完至少一个乐句，再看反馈',
  },
];

/** 评估一次跟唱的证据强度；弱则给出候选解释。 */
export function assessTakeEvidence(frames: SessionFrame[], notes: NoteModel[]): EvidenceAssessment {
  const aligned = frames.filter((f) => isVoicedFrame(f) && f.expected_midi !== null);
  const avgConf = aligned.length > 0
    ? aligned.reduce((s, f) => s + f.conf, 0) / aligned.length
    : 0;
  // 低置信占比只看"该唱的时候"：乐句间隙与休止本来就没音高，算进来会把
  // 每个正常的人都判成设备有问题
  const shouldSing = frames.filter((f) => f.expected_midi !== null);
  const lowConfRatio = shouldSing.length > 0
    ? shouldSing.filter((f) => f.conf < SCORING.pitch.dotMinConf).length / shouldSing.length
    : 1;

  // 覆盖率按"唱到的参考音"算（帧级会被长音权重带偏）
  const sungKeys = new Set(
    aligned.map((f) => `${f.measure}|${f.expected_midi}`),
  );
  const noteKeys = new Set(notes.map((n) => `${n.measure}|${n.midi}`));
  const noteCoverage = noteKeys.size > 0 ? sungKeys.size / noteKeys.size : 0;

  const metrics: EvidenceMetrics = {
    alignedFrames: aligned.length,
    avgConf,
    lowConfRatio,
    noteCoverage,
  };

  const candidates = EXPLANATION_LIBRARY
    .filter((e) => e.trigger(metrics))
    .map(({ id, text, guidance }) => ({ id, text, guidance }));

  return {
    level: candidates.length > 0 ? 'low' : 'supported',
    metrics,
    candidates,
  };
}
