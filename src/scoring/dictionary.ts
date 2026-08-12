/**
 * 评分字典（判定口径的唯一真源）—— 战略文档 P0「统一检测与评分口径」。
 *
 * 实时圆点、乐句反馈、复盘统计、处方触发、无引导通过线全部从这里取值：
 * 同一遍演唱在任何页面得出同一结论。改任何阈值 = 改这里 + 升版本号，
 * 历史记录携带版本号，跨次对比时能识别口径变更。
 *
 * 每项写清【定义 / 单位 / 窗口】。阈值不是真理——是当前版本的口径，
 * 待教师黄金集建立后在其上校准迭代（文档 §3.3）。
 */

/** 判定口径版本：任何阈值变更必须升版本（历史记录/上报都携带它）
 *  v2：并入 part-mate-flow 的节奏检测栈（起音 DP 匹配 + Huber 评分）
 *  v3：音准/证据统计改为只看发声帧（此前换气与辅音帧按"跑调"计入，命中率被显著低估） */
export const SCORING_VERSION = 'v3';

export const SCORING = {
  /** 音准（帧级）：唱出音高与参考音的偏差 */
  pitch: {
    /** 命中：|偏差| ≤ 50 音分（绿）。提案原始口径 */
    greenCents: 50,
    /** 宽容命中：|偏差| ≤ 100 音分（黄）；再大为红 */
    amberCents: 100,
    /** 实时圆点的最低置信度（pitchy clarity），低于则灰点不判 */
    dotMinConf: 0.6,
    /** 帧级统计采样的最低置信度（乐句汇总与复盘统计共用，见 isVoicedFrame） */
    summaryMinConf: 0.55,
  },

  /** 进入（节奏维度）：休止后起音的时机 */
  entry: {
    /** 准确窗口：|起音 − 应进入| ≤ 150ms；早于为抢拍、晚于为滞后 */
    toleranceMs: 150,
    /** "休止后进入"的判定：与前音间隔 ≥ 0.25 拍 */
    gapBeats: 0.25,
    /** 起音搜索窗：应进入时刻前 300ms ～ 后 600ms；窗内未出现目标音 = 漏进 */
    windowBeforeMs: 300,
    windowAfterMs: 600,
    /** 起音音高容差：目标 ±1 半音内视为进入 */
    pitchToleranceSemitones: 1,
    /** 起音帧最低置信度 */
    minConf: 0.6,
  },

  /** 偏向声部（"被带跑"）诊断 */
  bias: {
    /** 前置：本人先唱错（偏离自声部 > 50 音分） */
    ownErrorCents: 50,
    /** 错音贴近其他声部参考 < 30 音分才算"贴上去了" */
    nearOtherCents: 30,
    /** 连续 ≥ 2 个音才成立（单音不算被带跑） */
    minConsecutiveNotes: 2,
    /** 参与诊断的帧最低置信度 */
    minConf: 0.55,
    /** 每个音至少 3 帧才可判 */
    minFramesPerNote: 3,
  },

  /**
   * 音准问题的形态诊断（"怎么偏的"，决定开哪种练法）。
   *
   * 这些阈值影响**诊断与处方**，不影响任何分数——命中率、节奏分一个都不动，
   * 所以不升 SCORING_VERSION，历史成绩照旧可比。
   */
  pitchPattern: {
    /** 整体偏移达到这么多音分才算"系统性"（半个命中窗） */
    systematicCents: 25,
    /** 且至少这么高比例的音朝同一方向偏（否则是忽高忽低，不是整体偏） */
    systematicConsistency: 0.7,
    /** 跳进多少半音以上算"大跳"（四度及以上） */
    leapSemitones: 5,
    /** 大跳后偏差超过命中线就算没对准 */
    leapMissCents: 50,
    /** 长音晃动：时值至少这么多拍才算长音 */
    wobbleMinBeats: 1,
    /** 音符内部离散度达到这么多音分算晃 */
    wobbleStdCents: 35,
    /** 参与诊断的帧最低置信度 / 每个音最少帧数 */
    minConf: 0.55,
    minFramesPerNote: 3,
    /** 可判的音少于这个数就不下结论 */
    minNotesForDiagnosis: 4,
  },

  /** 音区疲劳（高音区乐句后半段渐进偏低） */
  fatigue: {
    /** 后半段相对前半段的下沉量 > 40 音分 */
    dropCents: 40,
    /** 且后半段自身确实偏低（< −20 音分），排除"从更高处回落" */
    secondHalfFlatCents: -20,
    /** 高音区判定：乐句最高音落在本声部音域的上 40%（比值 0.6 起） */
    highRegisterRatio: 0.6,
    /** 音域 < 3 半音无从区分高低音区，跳过 */
    minPartRangeSemitones: 3,
    minConf: 0.55,
    /** 每半段至少 4 帧 */
    minFramesPerHalf: 4,
  },

  /** 乐句切分与乐句级偏向 */
  phrase: {
    /** 乐句边界：音间空隙 ≥ 0.75 拍 */
    gapBeats: 0.75,
    /** 乐句整体偏向：均值 |偏差| ≥ 15 音分且方向一致率 ≥ 0.7 */
    biasMeanCents: 15,
    biasConsistency: 0.7,
    /** 汇总置信度参考值 */
    confidenceReference: 0.8,
  },

  /** 无引导复测 */
  retest: {
    /** 通过线：音准命中率（≤50 音分）≥ 70% */
    passPct: 70,
  },

  /** 处方路由 */
  prescription: {
    /** 一次最多开 3 张（多了没人练） */
    max: 3,
    /** 音准处方触发：命中率 < 85% */
    pitchRxBelowPct: 85,
    /** 处方练几遍后自动收尾出反馈：1 = 唱一遍就给反馈（练习流程参数，不参与判分） */
    loopRepeats: 1,
  },

  /**
   * 训练进度策略（移植自 part-mate-flow 的 review/effectiveness 思路）。
   *
   * 这些是**教学策略参数**，不是判分口径：它们决定"下一步怎么练、什么时候再练、
   * 哪种练法对你更有效"，一个数都不参与算分。所以改这里不升 SCORING_VERSION，
   * 历史成绩的可比性不受影响。
   */
  progression: {
    /** 练后比练前高这么多分才算"明显改善"（低于此视为没练出效果） */
    effectiveGain: 5,
    /** 疗效置信收缩：样本量 n 的权重 = n/(n+k)，防"1 次 +18"压过"8 次 +12" */
    shrinkK: 3,
    /** 掌握度更新（指数加权）：新一遍占的权重 */
    masteryNewWeight: 0.4,
    /** 引导降档线：掌握度到这里才从全引导降到弱引导 / 从弱引导撤到无引导 */
    fullToWeakMastery: 70,
    weakToNoneMastery: 82,
    /** 复习间隔（天）：掌握度越低越快复习；无引导连续通过才拉长 */
    reviewDays: { veryWeak: 1, weak: 2, fair: 4, passed: 7, stable: 14 },
    /** 连续通过几次无引导复测才算稳定（拉到最长间隔） */
    stableRetests: 3,
    /** 保持率判定：无引导复测比练后掉不超过这么多分，算"保持住了" */
    retentionDropTolerance: 5,
  },

  /** 小节分（喂热力图/历史）：参与统计的帧最低置信度 */
  measureScore: {
    minConf: 0.55,
  },

  /**
   * 节奏检测（v2 并入，算法来自 part-mate-flow 原型）：
   * 声学起音（能量上升/谱通量峰/音高变化三路候选）经单调 DP 匹配到参考音，
   * 起音偏差走 Huber 三段映射，四子项加权出节奏分。
   */
  rhythm: {
    /** 起音搜索窗：参考起音 ±600ms 内收集候选 */
    matchWindowMs: 600,
    /** DP 里跳过（漏唱）一个参考音的代价 */
    missedPenalty: 100,
    /** 视为起音的最低 RMS（低于此为环境底噪） */
    minRmsForOnset: 0.012,
    /** 常规音起音容差：0.25 拍，夹在 [100, 180]ms（节拍自适应） */
    tempoToleranceMinMs: 100,
    tempoToleranceMaxMs: 180,
    tempoToleranceBeatRatio: 0.25,
    /** Huber 三段：|Δt|/τ ≤ 0.5 → 100 分；0.5–2.0 线性衰减到 0；> 2.0 → 0 */
    huberFullZone: 0.5,
    huberZeroZone: 2.0,
    /** 时值完整度：实际/期望 ∈ [0.8, 1.2] 满分，两侧线性衰减 */
    durationOkLow: 0.8,
    durationOkHigh: 1.2,
    /** 节奏分权重：起音 45% + 时值 20% + 稳定 20% + 进入 15%（战略文档 §4.4） */
    weights: { onset: 0.45, duration: 0.2, stability: 0.2, entry: 0.15 },
    /** 装饰音/极短音（< 0.25 拍）不参与判定 */
    minJudgeableBeats: 0.25,
  },

  /**
   * 指挥端 ScoreMatrix 的跨次汇合：EWMA 新值 = 0.7×旧值 + 0.3×本次。
   * ponytail: 服务端镜像值在 server/omr-server.mjs（EWMA_OLD）——纯 node
   * 服务不引 TS，两处同改；真要共享再抽 .mjs 常量文件
   */
  conductor: {
    ewmaOld: 0.7,
  },
} as const;

/**
 * 这一帧是否"真在唱"——判定口径的一部分，所以放在字典里。
 *
 * mic-source 检测不到音高时发的是 {midi: 0, conf: 0}（不是 null），换气、辅音、
 * 乐句间隙都长这样。只按 midi !== null 过滤等于不过滤，这些帧会被当成
 * "偏离参考音 6000 音分"计入命中率、最薄弱小节与覆盖率。
 */
export function isVoicedFrame<T extends { midi: number | null; conf: number }>(
  frame: T,
): frame is T & { midi: number } {
  return frame.midi !== null && frame.midi > 0 && frame.conf >= SCORING.pitch.summaryMinConf;
}

/**
 * 音准问题的性质：是"差一点"还是"唱到别的音上"。
 *
 * ≤50 与 ≤100 音分两把尺子的差距才是信息，宽的那把单独摆出来只是个没人看懂
 * 的数字（原来那张"宽容命中"卡）。所以宽口径留在后台，只出结论。
 *
 * 下面两个是展示阈值，不参与判分，也不影响跨次可比性——所以不升 SCORING_VERSION。
 */
const OFF_NOTE_PCT = 15; // 超过一个半音的帧占比达到这个数，就说明真唱到别的音上了
const NEAR_MISS_PCT = 20; // 落在半音到一个半音之间的帧占比达到这个数：音对但不准

export function pitchGapVerdict(
  within50Pct: number,
  within100Pct: number,
): { text: string; tone: 'warn' | 'bad' } | null {
  const offNote = 100 - within100Pct;
  const nearMiss = within100Pct - within50Pct;
  if (offNote >= OFF_NOTE_PCT) {
    return { text: `有 ${Math.round(offNote)}% 的时间唱到了别的音上`, tone: 'bad' };
  }
  if (nearMiss >= NEAR_MISS_PCT) {
    return { text: '音是对的，只是不够准（偏差多在半个半音以上）', tone: 'warn' };
  }
  return null;
}

/**
 * 各指标的人话解释（复盘卡片上的小 ⓘ）。
 *
 * 放在字典里而不是 UI 里：解释要引用阈值，写在别处早晚和阈值对不上。
 * 面向团员，不是面向开发——说清"量的是什么、怎么算、看它能判断什么"。
 */
export const METRIC_HELP: Record<string, string> = {
  音准: `每 46 毫秒测一次你唱的音高，和谱面上该唱的音比。相差不超过 ${SCORING.pitch.greenCents} 音分（半个半音）就算这一帧命中，最后取命中帧的比例。`
    + '换气、辅音这些没有音高的瞬间不算在内——它们不是唱错。'
    + '脚注里的"唱到 X% 的音"是覆盖率：只唱了几个音时命中率会偏高，两个数要一起看。'
    + `另外还按 ${SCORING.pitch.amberCents} 音分（一整个半音）宽算一遍，用来判断你是"差一点"还是"唱到别的音上"——结论直接写在上面的标签里。`,

  起唱准时率: `只看休止或换气之后重新开口的那些音：你的起音时刻与谱面该进入的时刻相差不超过 ${SCORING.entry.toleranceMs} 毫秒算准。`
    + '数字是"准确进入次数 / 总进入次数"。合唱里最容易出问题的就是这里——一个人早半拍，整段就散了。',

  漏唱次数: `该进的地方，在应进入时刻前 ${SCORING.entry.windowBeforeMs} 毫秒到后 ${SCORING.entry.windowAfterMs} 毫秒这个窗口里，`
    + '始终没有唱出目标音，就记一次漏唱。它记的是"没唱"，不是"唱不准"——所以和音准分开看。',

  节奏: '第二套检测，不看音高：只听声音的能量什么时候起来（起音），所以唱错音但时机对，节奏照样算对。'
    + `四项加权得出——起音准度 ${SCORING.rhythm.weights.onset * 100}%、时值 ${SCORING.rhythm.weights.duration * 100}%、`
    + `节奏稳定度 ${SCORING.rhythm.weights.stability * 100}%、起唱准时率 ${SCORING.rhythm.weights.entry * 100}%。`
    + `起音容差随速度变（0.25 拍，夹在 ${SCORING.rhythm.tempoToleranceMinMs}–${SCORING.rhythm.tempoToleranceMaxMs} 毫秒）。`
    + '检测证据不足时这张卡不出现——不给猜出来的分。',

  时值: `每个音实际唱了多久 ÷ 谱面要求多久。落在 ${SCORING.rhythm.durationOkLow}–${SCORING.rhythm.durationOkHigh} 倍算满分，`
    + '收得太早或拖太长都扣分。脚注只点名长音：短音的收音时刻本来就测不准，点名会冤枉人。',

  节奏稳定度: '同一乐句里各个音起音偏差的离散程度（占 60%）加上漂移趋势（占 40%）。'
    + '它量的是起音时机稳不稳，不是音高抖不抖——整句越唱越赶、或越唱越拖，都会压低这一项。',
};
