/**
 * 声伴 PartMate — Day-1 spike: 分声部跟练 + 实时音准反馈闭环。
 *
 * Wiring (all detection/playback machinery is vendored from sing-attune):
 *   MusicXML → ScoreRenderer/extractScoreModel → PlaybackEngine (per-part gains
 *   = 混音台) → ScoreCursor follows engine.currentBeat → click-to-seek.
 *   Mic → MicPitchSource (pitchy) → PitchInterpreter (live dot) +
 *   PhraseSummaryTracker (乐句级判定).
 */
import { ScoreRenderer } from './score/renderer';
import { dimOtherParts } from './score/dim-parts';
import { applyPartHints, type PartHints } from './score/parser';
import { METRIC_HELP, SCORING, SCORING_VERSION, pitchGapVerdict } from './scoring/dictionary';
import { loopAction, type LoopRegion } from './practice/loop-region';
import {
  appendRxAttempt, backfillRetention, describeStats, loadRxAttempts, pickByEffectiveness, rxStats,
  type RxAttempt,
} from './practice/rx-attempts';
import { describeNextStep, masteryFor, rangeScore } from './practice/progression';
import { endTour, startTour } from './ui/tour';
import { countWrong, withInterference, type InterferenceNote } from './practice/interference';
import { gameKindFor } from './practice/rhythm-game';
import { closeGame, runRhythmGame } from './practice/game-view';
import { MouthCoach, type MouthState } from './ui/mouth-coach';
import { initHarmonyView } from './harmony/harmony-view';
import { saveTake } from './profile/recordings-store';
import { initProfileView, releaseProfileAudio, renderProfile } from './profile/profile-view';
import { MicPitchSource } from './pitch/mic-source';
import { PlaybackEngine, beatToSeconds } from './vendor/sing-attune/engine';
import { SoundfontLoader } from './vendor/sing-attune/soundfont';
import { ScoreCursor } from './vendor/sing-attune/cursor';
import { extractMeasureHitZones, measureBoundaryFromPoint } from './vendor/sing-attune/click-seek';
import { PitchInterpreter, noteKey } from './vendor/sing-attune/interpretation';
import { PhraseSummaryTracker, type PhraseSummary } from './vendor/sing-attune/phrase-summary';
import { MIN_CONFIDENCE_FOR_DOT, nearestExpectedNote } from './vendor/sing-attune/accuracy';
import { midiToNoteName } from './vendor/sing-attune/note-name';
import type { NoteModel, ScoreModel } from './vendor/sing-attune/score-model';
import type { ScoreCursor as ScoreCursorType } from './vendor/sing-attune/cursor';
import { ColorDebouncer } from './pitch/color-debounce';
import { PitchGraphCanvas } from './vendor/sing-attune/graph';
import {
  recordSessionFrame,
  sessionStats,
  setSessionRecordingEnabled,
  startSessionRecording,
  stopSessionRecording,
} from './vendor/sing-attune/session-recording';
import { renderReview } from './pitch/review-view';
import { clickTone, loadCalibLatencyMs, runClapCalibration } from './pitch/calibration';
import { EntryTracker, type EntryResult } from './pitch/entry-tracker';
import { analyzeBias } from './pitch/bias';
import { detectFatigue } from './pitch/fatigue';
import { analyzePitchPatterns } from './pitch/pitch-patterns';
import { assessTakeEvidence, type EvidenceAssessment } from './pitch/evidence';
import { FeatureExtractor } from './rhythm/feature-extractor';
import { matchOnsets, type FeatureFrame } from './rhythm/onset-detector';
import { buildRhythmScoreModel } from './rhythm/score-events';
import { evaluateRhythm, type RhythmResult } from './rhythm/rhythm-evaluator';
import { buildObservation } from './pitch/observation';
import {
  buildPrescriptions, RETEST_PASS_PCT, retestPassed,
  type GuideLevel, type IssueKind, type Prescription, type RxId,
} from './practice/prescriptions';
import {
  appendHistory, hasStaleVersionRecord, loadHistory, previousComparable, recurringWeakMeasures,
} from './practice/history';
import { measureScores } from './practice/measure-scores';
import { renderHeatmap } from './conductor/heatmap-view';
import { DemoTrack } from './audio/demo-track';
import { openMaskEditor } from './scan/mask-editor';
import { estimateSeconds, pdfPageCount, type ScanSample } from './scan/estimate';
import { scanHintHeaders } from './scan/part-hints';
import { PitchCorrector } from './edit/pitch-corrector';
import type { SessionFrame } from './vendor/sing-attune/session-recording';
import { elapsedToBeat } from './vendor/sing-attune/timing';
import './style.css';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

// ── Audio graph ───────────────────────────────────────────────────────────────
const ctx = new AudioContext();
const soundfont = new SoundfontLoader();
const engine = new PlaybackEngine(ctx, soundfont);
const mic = new MicPitchSource();

let renderer: ScoreRenderer | null = null;
let cursor: ScoreCursorType | null = null;
let model: ScoreModel | null = null;
let selectedPart = '';
let partNotes: NoteModel[] = [];
/**
 * 当前移调（半音，音区疲劳处方的"移低小三度过渡"）。引擎移调后，判定的
 * 参考音必须同步移调，否则整段都会被判成错——所有检测一律走 sungNotes()。
 */
let activeTranspose = 0;
function sungNotes(): NoteModel[] {
  if (activeTranspose === 0) return partNotes;
  return partNotes.map((n) => ({ ...n, midi: n.midi + activeTranspose }));
}
let tracker: PhraseSummaryTracker | null = null;
let entryTracker: EntryTracker | null = null;
const interpreter = new PitchInterpreter();
const dotDebouncer = new ColorDebouncer();
let rafId: number | null = null;
let countInTimer: ReturnType<typeof setTimeout> | null = null;
let lastReadoutMs = 0;
let liveGraph: PitchGraphCanvas | null = null;

// 练习闭环状态
let loopRegion: LoopRegion | null = null; // beat 区间 [from, to)，repeatsLeft=null 为无限
let pendingLoopStartBeat: number | null = null; // shift+点击设起点后待终点
let measureStarts = new Map<number, number>(); // 小节号 → 起始 beat（任意拍号通用）
let guideLevel: GuideLevel = 'full';
let activeRaisePart: string | null = null; // 对抗练习中调高的干扰声部
/** 本遍干扰声部实际唱的音（含故意的错音）；非对抗练习为 null */
let takeInterference: NoteModel[] | null = null;
let takeEntries: EntryResult[] = []; // 本次跟唱的进入判定（供处方路由）
/** 正在练的处方（练前分在这里；练完结算疗效） */
let activeRx: {
  rxId: RxId; issueKind: IssueKind; fromMeasure: number; toMeasure: number; baselineScore: number;
} | null = null;
let takeGuideLevel: GuideLevel = 'full'; // 本次跟唱的引导档（判无引导复测）

setSessionRecordingEnabled(true);

// ── 小节 ↔ beat ──────────────────────────────────────────────────────────────
function buildMeasureMap(m: ScoreModel): void {
  measureStarts = new Map();
  if (m.measureStartBeats && m.measureStartBeats.length > 0) {
    // 首选：SourceMeasure 真实起拍（全休止小节、OMR 超拍/欠拍小节都覆盖）
    for (const { measure, beat } of m.measureStartBeats) measureStarts.set(measure, beat);
    return;
  }
  // 兜底：从音符推（全休止小节会缺条目）
  for (const n of m.notes) {
    const cur = measureStarts.get(n.measure);
    if (cur === undefined || n.beat_start < cur) measureStarts.set(n.measure, n.beat_start);
  }
}

function measureRangeToBeats(fromMeasure: number, toMeasure: number): { from: number; to: number } {
  const from = measureStarts.get(fromMeasure) ?? 0;
  const to = measureStarts.get(toMeasure + 1) ?? model?.total_beats ?? from + 4;
  return { from, to };
}

function beatToMeasure(beat: number): number {
  let best = 1;
  for (const [measure, start] of measureStarts) {
    if (start <= beat && (measureStarts.get(best) ?? 0) <= start) best = measure;
  }
  return best;
}

// ── 小节循环 ──────────────────────────────────────────────────────────────────
/** @param repeats 唱几遍后自动收尾；null = 无限（手动循环） */
function setLoopBeats(from: number, to: number, repeats: number | null = null): void {
  loopRegion = from < to
    ? { from, to, repeatsLeft: repeats }
    : { from: to, to: from, repeatsLeft: repeats };
  updateLoopStatus();
  $('loop-clear-btn').hidden = false;
}

function updateLoopStatus(): void {
  if (!loopRegion) return;
  const range = `第 ${beatToMeasure(loopRegion.from)}–${beatToMeasure(Math.max(loopRegion.from, loopRegion.to - 0.01))} 小节`;
  const left = loopRegion.repeatsLeft;
  $('loop-status').textContent = left === null
    ? `循环：${range}`
    : left <= 1
      ? `专项练习：${range}（唱完这遍自动出反馈）`
      : `专项练习：${range} · 还剩 ${left} 遍（唱完自动出反馈）`;
}

function clearLoop(): void {
  loopRegion = null;
  pendingLoopStartBeat = null;
  $('loop-status').textContent = '';
  $('loop-clear-btn').hidden = true;
}

// ── 范唱音频（上传 + DTW 对齐，可替代合成引导音）─────────────────────────────
let demoTrack: DemoTrack | null = null;
/** 引导音源：合成钢琴 or 范唱音频 */
let useDemoAudio = false;

function demoActive(): boolean {
  return useDemoAudio && demoTrack !== null && demoTrack.aligned;
}

/** 播放中？（两种音源统一） */
function isPlaying(): boolean {
  return demoActive() ? (demoTrack as DemoTrack).playing : engine.playing;
}

/** 当前 beat（两种音源统一；未播放时回落到 engine 的 cue 位置） */
function liveBeat(): number {
  if (demoActive() && (demoTrack as DemoTrack).playing) return (demoTrack as DemoTrack).currentBeat;
  return engine.currentBeat;
}

/** 当前播放位置换算为"倍速=1"的秒数（实时图与录制共用的时间域）。 */
function playbackSec(): number {
  return model ? beatToSeconds(liveBeat(), model.tempo_marks, 1) : 0;
}

/** 低置信提示框：现象 + 绑定练法（候选来自规则库，不是 LLM 生成）。 */
function renderConfidenceNote(evidence: EvidenceAssessment): void {
  const box = $('confidence-note');
  box.hidden = evidence.level !== 'low';
  box.textContent = '';
  if (evidence.level !== 'low') return;
  const head = document.createElement('b');
  head.textContent = '◇ 本次检测置信度较低——以下候选解释供参考（不必当成定论）';
  const list = document.createElement('ul');
  for (const c of evidence.candidates) {
    const li = document.createElement('li');
    li.textContent = c.text;
    const guide = document.createElement('div');
    guide.className = 'cn-guide';
    guide.textContent = `→ ${c.guidance}`;
    li.append(guide);
    list.append(li);
  }
  box.append(head, list);
}

/** 渲染一次跟唱的完整复盘：统计行 + 卷帘 + 处方卡（可用合成帧调试）。 */
function renderTakeReview(frames: SessionFrame[], entries: EntryResult[], record = false): void {
  if (frames.length < 10) return;
  const stats = sessionStats({ frames });
  // 证据强度评估：信号弱时不装作确定（低置信框 + 跳过 LLM 点评）
  const evidence = assessTakeEvidence(frames, sungNotes());
  renderConfidenceNote(evidence);

  // 节奏维度（第二证据源）：声学起音 DP 匹配 + Huber 评分。
  // 只在真唱（有特征帧）时可算；合成帧调试与证据不足时诚实缺席
  let rhythm: RhythmResult | null = null;
  if (model && takeFeatureFrames.length >= 50) {
    const rhythmModel = buildRhythmScoreModel(sungNotes(), model.tempo_marks);
    const onsetPitchFrames = frames.map((f) => ({
      t: f.t,
      midi: f.midi ?? 0,
      voiced: f.midi !== null && f.conf >= SCORING.pitch.dotMinConf,
    }));
    const matched = matchOnsets(rhythmModel, takeFeatureFrames, onsetPitchFrames);
    rhythm = evaluateRhythm(rhythmModel, matched);
  }
  // 偏向声部诊断（核心差异化：被谁带跑）
  // 对抗练习时用实际播出去的音（含故意的错音）判"被带跑"——拿谱面原音比会冤枉人
  const biasSpans = model
    ? analyzeBias(frames, sungNotes(), takeInterference ?? model.notes, selectedPart)
    : [];
  const biasText = biasSpans
    .map((s) => `第 ${s.fromMeasure}${s.toMeasure !== s.fromMeasure ? `–${s.toMeasure}` : ''} 小节被 ${s.part} 带跑（${s.noteCount} 个音）`)
    .join('；');
  // 无引导复测：本次以"无引导"档演唱即视为复测
  const retestText = takeGuideLevel === 'none'
    ? `无引导复测：${retestPassed(stats.within50Pct) ? '✅ 通过' : '❌ 未通过'} · `
    : '';
  // 移调过渡时的成绩不可比（换了调），不入历史也不上报指挥端
  const comparable = activeTranspose === 0;
  const scores = model ? measureScores(frames, measureStarts, model.total_beats) : {};

  // 上报指挥端 ScoreMatrix（填了名字才报；失败静默，不打断练习）
  if (record && comparable && model) {
    const name = $<HTMLInputElement>('member-name').value.trim();
    if (name && Object.keys(scores).length > 0) {
      void fetch('/api/report', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ memberName: name, pieceTitle: model.title, part: selectedPart, scores }),
      }).catch(() => { /* 离线/服务未起：跳过 */ });
    }
  }

  // 前后对比 + 历史记录（调试渲染不入库）
  let deltaText = '';
  let deltaPct: number | null = null;
  if (record && comparable && model) {
    const history = loadHistory();
    const prev = previousComparable(history, model.title, selectedPart, SCORING_VERSION);
    if (prev) {
      deltaPct = stats.within50Pct - prev.within50Pct;
      deltaText = ` · 较上次 ${deltaPct >= 0 ? '↑' : '↓'}${Math.abs(deltaPct).toFixed(0)}%`;
    } else if (hasStaleVersionRecord(history, model.title, selectedPart, SCORING_VERSION)) {
      deltaText = ` · 判定口径已更新（${SCORING_VERSION}），不与更早的记录比`;
    }
    appendHistory({
      scoringVersion: SCORING_VERSION,
      timestamp: new Date().toISOString(),
      piece: model.title,
      part: selectedPart,
      guideLevel: takeGuideLevel,
      within50Pct: stats.within50Pct,
      worstMeasure: stats.worstMeasure,
      measures: Object.fromEntries(
        Object.entries(scores).map(([m, s]) => [m, s]),
      ), // 逐小节分：跨次识别"老大难"要用
    });
    renderHistoryList();
  }

  // 老大难小节：最近几遍反复栽在同一处——单次规则看不见，跨次才有
  const recurring = record && comparable && model
    ? recurringWeakMeasures(loadHistory(), model.title, selectedPart)
    : [];
  const recurringBox = $('recurring-note');
  recurringBox.hidden = recurring.length === 0;
  if (recurring.length > 0) {
    recurringBox.textContent = '⟳ 老大难：'
      + recurring.slice(0, 3)
        .map((r) => `第 ${r.measure} 小节最近 ${r.totalTakes} 遍里错了 ${r.weakTakes} 遍（均分 ${r.avgScore}）`)
        .join('；');
  }

  const gapText = pitchGapVerdict(stats.within50Pct, stats.within100Pct);
  $('review-stats').textContent =
    retestText
    + `音准命中 ${stats.within50Pct.toFixed(0)}%（每帧音高与谱面相差 ≤50 音分）`
    + (gapText ? ` · ${gapText.text}` : '')
    + deltaText
    + (stats.worstMeasure !== null ? ` · 最薄弱：第 ${stats.worstMeasure} 小节` : '')
    + (biasText ? ` · ⚠ ${biasText}` : '');
  $('review').hidden = false;

  // 处方疗效结算：这一遍如果是在练某张处方，就把练前/练后分记进疗效档案
  const rxOutcome = record && comparable && model
    ? settleRxAttempt(scores)
    : null;

  // 音区疲劳（提案第三条诊断规则）：高音区乐句后半段渐进偏低
  const fatigueSpans = detectFatigue(frames, sungNotes());
  const attempts = loadRxAttempts();
  // 音准问题的形态（整体偏 / 大跳失准 / 长音晃）：每遍都算得出，处方才不会只剩降速
  const pitchPatterns = analyzePitchPatterns(frames, sungNotes());
  const rx = buildPrescriptions({
    entries,
    biasSpans,
    fatigueSpans,
    rhythmIssues: rhythm?.issues,
    pitchPatterns,
    within50Pct: stats.within50Pct,
    worstMeasure: stats.worstMeasure,
    // 同一问题有多个练法时，按这个人的疗效档案挑（没数据就用规则给的第一个）
    rxPicker: (options) => pickByEffectiveness(options, attempts, SCORING_VERSION),
  });
  renderPrescriptions(rx, attempts);

  // 下一步建议（引导渐撤 + 复习间隔）：练的那一段的掌握度决定换不换档
  const measuresObj = Object.fromEntries(Object.entries(scores).map(([m, s]) => [m, s]));
  const nextStep = model
    ? describeNextStep({
      mastery: masteryFor(loadHistory(), {
        piece: model.title,
        part: selectedPart,
        fromMeasure: 1,
        toMeasure: Math.ceil(model.total_beats / 4),
        scoringVersion: SCORING_VERSION,
      }),
      current: takeGuideLevel,
      passed: retestPassed(stats.within50Pct),
      successfulRetests: countSuccessfulRetests(model.title, selectedPart),
    })
    : null;

  // 本次成绩留档：分步面板按需重绘（画布在隐藏的面板里量不到宽度）
  lastTakeSeq = takeSeq; // 这份成绩属于第几遍——录音存档要拿它核对
  lastTake = {
    frames,
    summary: {
      rhythm,
      within50Pct: stats.within50Pct,
      within100Pct: stats.within100Pct,
      noteCoverage: evidence.metrics.noteCoverage,
      worstMeasure: stats.worstMeasure,
      entriesOk: entries.filter((e) => e.verdict === 'ok').length,
      entriesTotal: entries.length,
      missed: entries.filter((e) => e.verdict === 'missed').length,
      guideLevel: takeGuideLevel,
      deltaPct,
      passed: retestPassed(stats.within50Pct),
      transposed: activeTranspose !== 0,
      measures: measuresObj,
      rxOutcome,
      nextStep,
      interferenceWrongMeasures: [...new Set(
        (takeInterference ?? []).filter((n) => (n as InterferenceNote).wrong).map((n) => n.measure),
      )].sort((a, b) => a - b),
    },
  };

  // 唱完自动落到对应步骤（语义照 base44 版 getLoopStep）：
  // 复测通过看报告，复测未过留在复测页，其余进练习反馈。
  showStep(takeGuideLevel === 'none'
    ? (retestPassed(stats.within50Pct) ? 5 : 4)
    : 2);

  // 助理指挥点评：判定与路由已在上面全部完成，LLM 只拿【判定结论】+【逐句观察】
  // 写解释与鼓励，外加提示规则没覆盖到的形态模式（提示不写回分数、不改处方）。
  // 证据弱时不叫它——LLM 会一本正经地解释噪声，低置信框已给出候选与练法
  if (evidence.level === 'low') {
    $('coach-note').hidden = true;
    return;
  }
  void requestCoachNote({
    pieceTitle: model?.title ?? '',
    part: selectedPart,
    guideLevel: takeGuideLevel,
    within50Pct: stats.within50Pct,
    worstMeasure: stats.worstMeasure,
    deltaPct,
    retestPassed: retestPassed(stats.within50Pct),
    entryIssues: entries.filter((e) => e.verdict !== 'ok')
      .map((e) => ({ measure: e.note.measure, verdict: VERDICT_CN[e.verdict] })),
    biasSpans: biasSpans.map((b) => ({ part: b.part, fromMeasure: b.fromMeasure, toMeasure: b.toMeasure })),
    fatigueSpans: fatigueSpans.map((f) => ({ fromMeasure: f.fromMeasure, toMeasure: f.toMeasure, dropCents: f.dropCents })),
    prescriptions: rx.map((p) => ({ title: p.title })),
    observation: buildObservation(frames, sungNotes()),
    recurring: recurring.slice(0, 5),
  });
}

const VERDICT_CN: Record<string, string> = { early: '抢拍', late: '滞后', missed: '漏唱', ok: '' };

/** 调本站 /api/explain（密钥只在服务端）；未配置或失败就静默隐藏。 */
async function requestCoachNote(diagnosis: Record<string, unknown>): Promise<void> {
  const box = $('coach-note');
  box.hidden = false;
  box.className = 'pending';
  box.textContent = '助理指挥正在看你的这一遍…';
  try {
    const resp = await fetch('/api/explain', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(diagnosis),
    });
    if (!resp.ok) throw new Error(String(resp.status));
    const { text, pattern } = (await resp.json()) as { text: string; pattern: string | null };
    box.className = '';
    box.textContent = text;
    // 模式提示：LLM 从形态里看出、规则还没覆盖的东西——标注为"提示"，不参与判分
    if (pattern) {
      const tag = document.createElement('span');
      tag.className = 'coach-pattern';
      tag.textContent = `发现的规律：${pattern}`;
      box.append(tag);
    }
  } catch {
    box.hidden = true; // 没配 LLM 或网络不通：当它不存在
  }
}

/** 结束录制；帧数够就渲染复盘。 */
function endTakeReview(): void {
  const session = stopSessionRecording();
  if (!session) return;
  renderTakeReview(session.frames, takeEntries, true);
}

// ── 练习历史 ──────────────────────────────────────────────────────────────────
const GUIDE_CN: Record<string, string> = { full: '全引导', weak: '弱引导', none: '无引导' };

function renderHistoryList(): void {
  const list = loadHistory();
  const ul = $('history-list');
  ul.innerHTML = '';
  $('history-empty').hidden = list.length > 0;
  for (const r of [...list].reverse().slice(0, 20)) {
    const li = document.createElement('li');
    const when = new Date(r.timestamp).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    li.textContent = `${when} · ${r.piece || '未命名'} · ${r.part} · ${GUIDE_CN[r.guideLevel] ?? r.guideLevel} · 命中 ${r.within50Pct.toFixed(0)}%`
      + (r.worstMeasure !== null ? `（薄弱：第 ${r.worstMeasure} 小节）` : '');
    ul.append(li);
  }
}
renderHistoryList();

// ── 处方卡 ────────────────────────────────────────────────────────────────────
/** 连续通过了几次无引导复测（从最近往前数，遇到一次没过就停）。 */
function countSuccessfulRetests(piece: string, part: string): number {
  const list = loadHistory().filter(
    (r) => r.piece === piece && r.part === part && r.guideLevel === 'none'
      && r.scoringVersion === SCORING_VERSION,
  );
  let n = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    if (!retestPassed(list[i].within50Pct)) break;
    n += 1;
  }
  return n;
}

/**
 * 结算上一张处方的疗效：练前分来自开处方那一遍，练后分是这一遍的同批小节。
 * 无引导复测则改为回填保持率（练会了 ≠ 记住了）。
 */
function settleRxAttempt(scores: Record<number, number>): string | null {
  if (!model) return null;
  const measures = Object.fromEntries(Object.entries(scores).map(([m, s]) => [m, s]));
  const where = { piece: model.title, part: selectedPart };

  // 无引导复测：把所有待查处方的保持率一次填掉（复测唱整首，每段都有分）
  if (takeGuideLevel === 'none') {
    const { updated } = backfillRetention(
      (from, to) => rangeScore(measures, from, to),
      where,
    );
    if (updated.length === 0) return null;
    return updated
      .map((a) => (a.retentionKept
        ? `保持住了：第 ${a.fromMeasure}–${a.toMeasure} 小节撤掉引导仍有 ${a.retentionScore} 分`
        : `没保持住：第 ${a.fromMeasure}–${a.toMeasure} 小节撤引导后掉到 ${a.retentionScore} 分（练完时 ${a.postScore}）`))
      .join('；');
  }

  if (!activeRx) return null;
  const post = rangeScore(measures, activeRx.fromMeasure, activeRx.toMeasure);
  if (post === null) return null; // 这遍没唱到那几小节，不算一次实验

  const { attempt } = appendRxAttempt({
    timestamp: new Date().toISOString(),
    scoringVersion: SCORING_VERSION,
    piece: model.title,
    part: selectedPart,
    rxId: activeRx.rxId,
    issueKind: activeRx.issueKind,
    fromMeasure: activeRx.fromMeasure,
    toMeasure: activeRx.toMeasure,
    guideLevel: takeGuideLevel,
    baselineScore: activeRx.baselineScore,
    postScore: post,
  });
  activeRx = null;
  const sign = attempt.gain >= 0 ? '+' : '';
  return attempt.effective
    ? `这张处方有效：第 ${attempt.fromMeasure}–${attempt.toMeasure} 小节 ${attempt.baselineScore} → ${attempt.postScore} 分（${sign}${attempt.gain}）`
    : `这张处方这次没练出效果：第 ${attempt.fromMeasure}–${attempt.toMeasure} 小节 ${attempt.baselineScore} → ${attempt.postScore} 分（${sign}${attempt.gain}）`;
}

function renderPrescriptions(list: Prescription[], attempts: RxAttempt[] = []): void {
  const box = $('prescriptions');
  box.innerHTML = '';
  if (list.length === 0) return;
  for (const rx of list) {
    const card = document.createElement('div');
    card.className = 'rx-card';
    const title = document.createElement('b');
    title.textContent = rx.title;
    const reason = document.createElement('p');
    reason.textContent = rx.reason;
    const btn = document.createElement('button');
    btn.textContent = rx.transposeSemitones
      ? `开始练习（${Math.round(rx.tempoMultiplier * 100)}% 速度 · 移低小三度）`
      : `开始练习（${Math.round(rx.tempoMultiplier * 100)}% 速度）`;
    btn.addEventListener('click', () => startPrescription(rx));

    // 教学模式 / 游戏模式二选一（移植 part-mate-flow 的 TRAINING_MODES）。
    // 游戏只对节奏与起唱类问题开放——按空格测不出音准，那种情形老实说没有游戏。
    const gameKind = gameKindFor(rx.issueKind);
    const modes = document.createElement('div');
    modes.className = 'rx-modes';
    const teachBtn = document.createElement('button');
    teachBtn.className = 'mini';
    teachBtn.textContent = '📖 教学模式';
    teachBtn.title = '跟着上面三步在真谱面上练（会开麦判定，成绩进疗效档案）';
    teachBtn.dataset.on = '1';
    const gameBtn = document.createElement('button');
    gameBtn.className = 'mini';
    gameBtn.textContent = '🎮 游戏模式';
    gameBtn.title = gameKind
      ? '节奏跑酷：音符到判定线时敲空格。练"数拍子"这件事，游戏分不进能力评估'
      : '这类问题没有游戏模式——按空格测不出音准，只能在真谱面上唱';
    gameBtn.disabled = gameKind === null;
    modes.append(teachBtn, gameBtn);

    teachBtn.addEventListener('click', () => {
      closeGame();
      $('game-host').hidden = true;
      teachBtn.dataset.on = '1';
      delete gameBtn.dataset.on;
      btn.hidden = false;
    });
    gameBtn.addEventListener('click', () => {
      if (!gameKind) return;
      gameBtn.dataset.on = '1';
      delete teachBtn.dataset.on;
      btn.hidden = true; // 游戏模式下不走真谱面
      stop();
      runRhythmGame($('game-host'), {
        kind: gameKind,
        // 关卡速度跟着处方的降速倍率走，和真练一致
        beatMs: Math.round(600 / rx.tempoMultiplier),
        title: `${rx.title} · 节奏跑酷`,
        onDone: (score) => {
          const line = $('game-note-line');
          line.hidden = false;
          line.textContent = score.passed
            ? `过关：平均偏差 ${score.maeMs}ms。这一局只练了拍点感——真正算数的是回到谱面上唱一遍。`
            : `没过关：${score.maeMs === null ? '一下都没敲中' : `平均偏差 ${score.maeMs}ms、漏敲 ${score.missed}`}。多来两局，然后回谱面上唱。`;
        },
      });
    });
    card.append(title, reason, modes);
    // 怎么练的三步（最后一步撤掉提示自检）
    if (rx.steps && rx.steps.length > 0) {
      const ol = document.createElement('ol');
      ol.className = 'rx-steps';
      for (const step of rx.steps) {
        const li = document.createElement('li');
        li.textContent = step;
        ol.append(li);
      }
      card.append(ol);
    }
    card.append(btn);
    // 疗效档案：这张处方过去在你身上管不管用（没数据就不说）
    const note = describeStats(rxStats(attempts, rx.id, rx.issueKind, SCORING_VERSION));
    if (note) {
      const p = document.createElement('p');
      p.className = 'rx-effect';
      p.textContent = `📈 ${note}`;
      card.append(p);
    }
    if (rx.offlineHint) {
      const hint = document.createElement('p');
      hint.className = 'rx-offline';
      hint.textContent = `🧑‍🏫 ${rx.offlineHint}`;
      card.append(hint);
    }
    box.append(card);
  }
}

/** 统一设移调：引擎、谱面、判定参考音、状态条一起走。 */
function setTranspose(semitones: number): void {
  activeTranspose = semitones;
  engine.setTransposeSemitones(semitones);
  renderer?.applyVisualTranspose(semitones);
  const box = $('transpose-status');
  box.hidden = semitones === 0;
  if (semitones !== 0) {
    box.textContent = `移调 ${semitones > 0 ? '+' : ''}${semitones} 半音（过渡练习，成绩不计入历史）`;
  }
  $('transpose-clear-btn').hidden = semitones === 0;
}

/** 设速度倍率（走 input 事件链，engine/谱面/状态条一起跟上）。 */
function setTempoMultiplier(mult: number): void {
  const slider = $<HTMLInputElement>('tempo');
  slider.value = String(mult);
  slider.dispatchEvent(new Event('input'));
}

function startPrescription(rx: Prescription): void {
  // 练前分：开这张处方的那一遍里，目标小节的平均分。练完拿同一批小节比。
  const baseline = lastTake ? rangeScore(lastTake.summary.measures, rx.fromMeasure, rx.toMeasure) : null;
  activeRx = baseline === null ? null : {
    rxId: rx.id,
    issueKind: rx.issueKind,
    fromMeasure: rx.fromMeasure,
    toMeasure: rx.toMeasure,
    baselineScore: baseline,
  };
  stop();
  showStep(1); // 处方练习也要看着谱子唱（循环区间会画在光标上）
  const range = measureRangeToBeats(rx.fromMeasure, rx.toMeasure);
  // 唱完就收尾出反馈——处方练习必须有终点，否则闭环卡在循环里
  setLoopBeats(range.from, range.to, SCORING.prescription.loopRepeats);
  setTempoMultiplier(rx.tempoMultiplier);
  $<HTMLSelectElement>('guide-level').value = rx.guideLevel;
  guideLevel = rx.guideLevel;
  activeRaisePart = rx.raisePart ?? null;
  // 移调过渡（音区疲劳处方）：唱顺后手动调回原调复测
  setTranspose(rx.transposeSemitones ?? 0);
  applyMixerDefaults();
  engine.seekToBeat(range.from);
  void play();
}

function startTakeRecording(): void {
  if (!model) return;
  startSessionRecording({
    title: model.title,
    part: selectedPart,
    tempoMarks: model.tempo_marks,
    notes: sungNotes(),
  });
  // 进入检测只在真唱时开——只听不唱不该刷"漏进"
  entryTracker = new EntryTracker(sungNotes(), model.tempo_marks);
  takeFeatureFrames = [];
  takeEntries = [];
  takeGuideLevel = guideLevel;
}

void soundfont.load(ctx).catch((err) => {
  console.warn('Soundfont unavailable — engine falls back to synth tones', err);
});

// ── Score loading ─────────────────────────────────────────────────────────────
/** 最近加载的谱源（导出 MusicXML 用）；OMR 结果时 fromOmr=true 显示校对横幅 */
let loadedSource: { blob: Blob; name: string; fromOmr: boolean } | null = null;

/**
 * 谱面在隐藏的分步面板里排版出来的宽度是 0（OSMD 按容器宽度断行），
 * 所以隐藏时加载的谱子要等面板露出来再重排一次。
 */
let pendingScoreRender = false;

/**
 * 手机上把谱面缩小一点：320px 宽的容器按原尺寸排版，一行只放得下两三个音符，
 * 整首曲子要滚很久。缩到 0.72 后一行能放下一个完整乐句，反而更好读。
 */
const MOBILE_SCORE_ZOOM = 0.72;
function scoreZoomFor(width: number): number {
  return width <= 720 ? MOBILE_SCORE_ZOOM : 1;
}

/**
 * 手机上不画谱内标题：长中文曲名在 320px 容器里两端都会被裁（OSMD 的老问题），
 * 而顶栏本来就显示着曲名——省一块空间，还少一处显示不全。
 */
function applyScoreLayoutForWidth(width: number): void {
  if (!renderer) return;
  renderer.osmd.zoom = scoreZoomFor(width);
  renderer.osmd.setOptions({ drawTitle: width > 720 });
}

function applyPendingScoreRender(): void {
  if (!pendingScoreRender || !renderer?.loaded) return;
  pendingScoreRender = false;
  applyScoreLayoutForWidth(window.innerWidth);
  renderer.osmd.render();
  dimOtherParts(renderer.osmd, selectedPart);
}

/** 视口跨过手机断点时重排谱面（转屏、桌面缩窗口都会走到）。 */
let lastScoreZoom = scoreZoomFor(window.innerWidth);
window.addEventListener('resize', () => {
  const zoom = scoreZoomFor(window.innerWidth);
  if (zoom === lastScoreZoom || !renderer?.loaded) return;
  lastScoreZoom = zoom;
  applyScoreLayoutForWidth(window.innerWidth);
  renderer.osmd.render();
  dimOtherParts(renderer.osmd, selectedPart);
});

async function loadScore(source: File | string, fromOmr = false, hints?: PartHints): Promise<void> {
  const container = $('score');
  container.innerHTML = '';
  renderer = new ScoreRenderer(container);
  // 缩放与"画不画标题"必须在 load 之前设——load 内部会渲染一次，
  // 设在后面就白设了（得再渲染一遍才生效）
  applyScoreLayoutForWidth(window.innerWidth);
  // 后处理：按提示折叠"逻辑声部漂移"（divisi 让引擎多认声部）+ 同行双音拆 ·上/·下
  model = applyPartHints(await renderer.load(source), hints);
  // 调试句柄（无麦环境下验证复盘渲染用）
  const w = window as unknown as Record<string, unknown>;
  w.__osmd = renderer.osmd;
  w.__engine = engine;
  // 第二参数 true 时走完整记录路径（写历史/上报），用于验证跨次逻辑
  w.__debugReview = (frames: unknown, record = false) =>
    renderTakeReview(frames as SessionFrame[], [], record as boolean);
  w.__partNotes = () => partNotes;
  w.__model = () => model;
  w.__demoTrack = () => demoTrack;
  w.__loadOmr = (url: string, hints?: PartHints) => loadScore(url, true, hints); // 模拟 OMR 导入路径
  w.__setFeatureFrames = (ff: FeatureFrame[]) => { takeFeatureFrames = ff; }; // 无麦环境验证节奏链
  // 无麦环境验证复测/疗效链：真流程里 takeGuideLevel 由开麦时的档位决定
  w.__setTakeGuide = (level: GuideLevel) => { takeGuideLevel = level; };
  w.__cursor = () => cursor;

  buildMeasureMap(model);
  clearLoop();
  setTranspose(0); // 换谱回原调
  pendingScoreRender = $('pane-1').hidden || $('view-practice').hidden;
  showStep(1);

  // 换谱后旧范唱的对齐失效
  demoTrack?.stop();
  demoTrack = null;
  useDemoAudio = false;
  $('demo-source-label').hidden = true;
  $('demo-offset-label').hidden = true;

  // 导出与 OMR 校对横幅
  if (typeof source === 'string') {
    const resp = await fetch(source);
    loadedSource = { blob: await resp.blob(), name: source.split('/').pop() ?? 'score.musicxml', fromOmr };
  } else {
    loadedSource = { blob: source, name: (source as File).name ?? 'score.musicxml', fromOmr };
  }
  $('export-btn').hidden = false;
  // 音高校正只支持未压缩 XML 源（OMR 结果与 .musicxml 都是；.mxl 请先在 MuseScore 转存）
  $('pitch-edit-btn').hidden = !/\.(musicxml|xml)$/i.test(loadedSource.name);
  $('omr-banner').hidden = !fromOmr;
  $('omr-suspects').textContent = ''; // 扫描路径随后用服务端校验结果填充

  const partSelect = $<HTMLSelectElement>('part-select');
  partSelect.innerHTML = '';
  for (const p of model.parts) {
    const option = document.createElement('option');
    option.value = p;
    option.textContent = p; // part names come from the uploaded file — never innerHTML
    partSelect.append(option);
  }
  selectPart(model.parts[0] ?? '');
  buildMixer();
  refreshInterferenceOptions();

  cursor = new ScoreCursor(renderer.osmd, model);
  engine.stop();
  engine.schedule(model.notes, model.tempo_marks, selectedPart, currentTempoMultiplier());
  $('status').textContent = `已加载《${model.title || '未命名'}》 — ${model.parts.length} 个声部，共 ${Math.ceil(model.total_beats / 4)} 小节`;
}

/** 声部按钮组（照 base44 版的药丸选择器）；隐藏的 #part-select 仍是取值的唯一真源。 */
const PART_COLORS = ['#c9a84c', '#4a9ebf', '#7bc4a0', '#9b7bc4', '#e07a35', '#d97b9b'];

function renderPartPills(): void {
  const box = $('part-pills');
  box.innerHTML = '';
  const parts = model?.parts ?? [];
  if (parts.length === 0) {
    const hint = document.createElement('span');
    hint.className = 'pills-empty';
    hint.textContent = '加载曲目后可选择声部';
    box.append(hint);
    return;
  }
  parts.forEach((part, i) => {
    const pill = document.createElement('button');
    pill.className = part === selectedPart ? 'pill active' : 'pill';
    pill.textContent = part; // 声部名来自上传的文件——只走 textContent
    if (part === selectedPart) pill.style.background = PART_COLORS[i % PART_COLORS.length];
    pill.addEventListener('click', () => {
      const select = $<HTMLSelectElement>('part-select');
      select.value = part;
      select.dispatchEvent(new Event('change')); // 走原有的 change 链（selectPart + engine）
    });
    box.append(pill);
  });
}

function selectPart(part: string): void {
  selectedPart = part;
  partNotes = model ? model.notes.filter((n) => n.part === part) : [];
  renderPartPills();
  applyMixerDefaults();
  if (model) refreshInterferenceOptions(); // 干扰声部不能是自己那条线
  if (renderer?.loaded) dimOtherParts(renderer.osmd, part);
  if (model) updateTaskCard();
  // 歌词行（不识谱团员的主视图）：本声部有歌词才显示
  lyricNotes = partNotes.filter((n) => n.lyric);
  lastLyricIdx = -2;
  $('lyric-line').hidden = lyricNotes.length === 0;
  if (lyricNotes.length > 0) updateLyricLine(0);
}

// ── 歌词行 ────────────────────────────────────────────────────────────────────
let lyricNotes: NoteModel[] = [];
let lastLyricIdx = -2;

function updateLyricLine(beat: number): void {
  if (lyricNotes.length === 0) return;
  let idx = -1;
  for (let i = 0; i < lyricNotes.length; i++) {
    if (lyricNotes[i].beat_start <= beat) idx = i;
    else break;
  }
  if (idx === lastLyricIdx) return;
  lastLyricIdx = idx;
  const line = $('lyric-line');
  line.textContent = '';
  for (let i = Math.max(0, idx - 2); i < Math.min(lyricNotes.length, Math.max(0, idx) + 9); i++) {
    const span = document.createElement('span');
    span.textContent = lyricNotes[i].lyric as string;
    if (i < idx) span.className = 'past';
    else if (i === idx) span.className = 'current';
    line.append(span);
  }
}

// autoResize 已关（它会在背后重渲染、抹掉遮罩）；缩放重渲染在这里统一做
let resizeTimer: ReturnType<typeof setTimeout> | undefined;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (!renderer?.loaded) return;
    renderer.osmd.render();
    dimOtherParts(renderer.osmd, selectedPart);
  }, 400);
});

// 混音台：engine 自带 per-part GainNode，这里只是暴露滑杆
function buildMixer(): void {
  const mixer = $('mixer');
  mixer.innerHTML = '';
  if (!model) return;
  for (const part of model.parts) {
    const row = document.createElement('label');
    row.className = 'mixer-row';
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.min = '0';
    slider.max = '1';
    slider.step = '0.05';
    slider.dataset.part = part;
    slider.addEventListener('input', () => engine.setPartGain(part, Number(slider.value)));
    row.append(`${part} `, slider);
    mixer.append(row);
  }
  applyMixerDefaults();
}

/**
 * 这一遍实际播出去的音符。对抗练习时干扰声部会故意唱错几个音——
 * 每次开播重新生成（换个位置错，免得背下来），并留给复盘的被带跑检测用：
 * 你贴上去的是实际听到的错音，检测必须拿同一份比，否则会判成"你自己跑调"。
 */
function playbackNotes(): NoteModel[] {
  if (!model) return [];
  if (!activeRaisePart || activeRaisePart === selectedPart) {
    takeInterference = null;
    return model.notes;
  }
  takeInterference = withInterference(model.notes, activeRaisePart, 4);
  const wrong = countWrong(takeInterference);
  $('loop-status').textContent += wrong > 0 ? ` · 干扰声部会唱错 ${wrong} 处，顶住别跟` : '';
  return takeInterference;
}

// ── 干扰声部开关：原来只有"被带跑"处方才会触发，正常练根本遇不到 ──────────────
/** 手动开的干扰声部（与处方开的走同一条链路：activeRaisePart） */
function refreshInterferenceOptions(): void {
  const sel = $<HTMLSelectElement>('interfere-part');
  const others = (model?.parts ?? []).filter((p) => p !== selectedPart);
  sel.innerHTML = '';
  for (const p of others) {
    const o = document.createElement('option');
    o.value = p;
    o.textContent = p; // 声部名来自上传的谱面文件——只用 textContent
    sel.append(o);
  }
  sel.disabled = !$<HTMLInputElement>('interfere-on').checked || others.length === 0;
  // 换了声部后原来选的干扰声部可能就是自己了，重新对齐一次
  if ($<HTMLInputElement>('interfere-on').checked && others.length > 0) applyInterferenceToggle();
}

function applyInterferenceToggle(): void {
  const on = $<HTMLInputElement>('interfere-on').checked;
  const sel = $<HTMLSelectElement>('interfere-part');
  sel.disabled = !on || sel.options.length === 0;
  activeRaisePart = on && sel.value ? sel.value : null;
  applyMixerDefaults();
  $('interfere-hint').hidden = !activeRaisePart;
  if (activeRaisePart) {
    $('interfere-hint').textContent = `${activeRaisePart} 会被调大，并且每两小节故意唱错一个音——顶住别跟着走，练完在报告页揭晓错在哪几小节`;
  }
}

$('interfere-on').addEventListener('change', applyInterferenceToggle);
$('interfere-part').addEventListener('change', applyInterferenceToggle);

// ── 摄像头口型教练（画面）：显式开启，画面不离开本机，结论不计入评分 ──────────────
/** 跟唱那一行的入口：滚到面板并直接开摄像头 */
$('mouth-jump').addEventListener('click', () => {
  $('mouth-panel').scrollIntoView({ block: 'center', behavior: 'auto' });
  if (!mouthCoach?.running) $('mouth-toggle').click();
});

let mouthCoach: MouthCoach | null = null;

function updateMouthUI(s: MouthState): void {
  $('mouth-fill').style.width = `${Math.round(s.openness * 100)}%`;
  $('mouth-target').style.left = `${Math.round(s.target * 100)}%`;
  const hint = $('mouth-hint');
  hint.textContent = s.text;
  hint.dataset.level = s.level;
}

/** 谱面右侧让出多宽给浮窗（与 CSS 的 #score.with-cam 一致；改一处必须改另一处） */
const CAM_GUTTER_PX = 292;
/** 浮窗宽度（与 CSS 的 .beside-score width 一致） */
const CAM_WIDTH_PX = 276;
/** 窄于这个宽度就不贴谱面了——谱子本身都不够宽，让出一条会挤成条 */
const CAM_BESIDE_MIN_WIDTH = 1000;

/**
 * 浮窗开关：开着摄像头就浮到谱面右边（唱歌时眼睛在谱面上，埋在设置卡里等于看不见）。
 *
 * 贴谱面靠 JS 给坐标——CSS 没法把一个元素对齐到另一个元素，而浮窗又不能搬进
 * 谱面容器里（挪动 <video> 在部分浏览器会中断视频流）。
 * 同时给谱面加 with-cam 让出一条空档，浮窗落在空档里，不盖音符。
 */
function setMouthFloating(on: boolean): void {
  const panel = $('mouth-panel');
  panel.classList.toggle('floating', on);
  panel.classList.remove('collapsed');
  $('mouth-stub').hidden = !on;
  $('mouth-collapse').hidden = !on;
  $('mouth-collapse').textContent = '收起画面';

  const beside = on && window.innerWidth >= CAM_BESIDE_MIN_WIDTH;
  panel.classList.toggle('beside-score', beside);
  $('score').classList.toggle('with-cam', beside);
  // 谱面宽度变了：OSMD 按容器宽度断行，必须重排，否则右边一截被空档吃掉
  if (renderer?.loaded) {
    renderer.osmd.render();
    dimOtherParts(renderer.osmd, selectedPart);
  }
  if (beside) placeMouthBesideScore();
  else {
    panel.style.top = '';
    panel.style.left = '';
  }
  $('mouth-stub').textContent = beside
    ? '📹 摄像头口型教练已贴在谱面右侧——唱歌时眼睛在谱面上也看得见。'
    : '📹 摄像头口型教练已浮在屏幕角落——唱歌时眼睛在谱面上也看得见。';
}

/**
 * 把浮窗放到谱面右侧的空档里，跟着滚动走。
 *
 * 坐标取**变窄之后**的谱面右边缘 + 一点间距——谱面已经让出了 CAM_GUTTER_PX，
 * 所以这里直接贴它的右边就落在空档里。（最早写成 right − gutter，等于把浮窗
 * 又压回谱面身上，音符全被盖住。）
 */
function placeMouthBesideScore(): void {
  const panel = $('mouth-panel');
  if (!panel.classList.contains('beside-score')) return;
  const r = $('score').getBoundingClientRect();
  const box = panel.getBoundingClientRect();
  const width = box.width || CAM_WIDTH_PX;
  // 按浮窗**实际高度**夹取，别用估值——画面展开与收起时高度差一大截，
  // 用固定 220px 估高会让展开态的下半截掉到视口外面
  const height = box.height || 300;
  const top = Math.max(8, Math.min(r.top + 8, window.innerHeight - height - 8));
  panel.style.top = `${top}px`;
  // 谱面已让出 CAM_GUTTER_PX，贴它的右缘就落在空档里；空档不够宽时退到视口右边
  const gutterLeft = Math.min(r.right + (CAM_GUTTER_PX - width) / 2, window.innerWidth - width - 8);
  panel.style.left = `${Math.round(Math.max(8, gutterLeft))}px`;
}

window.addEventListener('scroll', placeMouthBesideScore, true);
window.addEventListener('resize', () => {
  // 视口变化可能跨过"够不够宽贴谱面"的界线，重算一次
  if ($('mouth-panel').classList.contains('floating')) setMouthFloating(true);
});

$('mouth-collapse').addEventListener('click', () => {
  const collapsed = $('mouth-panel').classList.toggle('collapsed');
  $('mouth-collapse').textContent = collapsed ? '展开画面' : '收起画面';
});

$('mouth-toggle').addEventListener('click', () => {
  void (async () => {
    const btn = $<HTMLButtonElement>('mouth-toggle');
    if (mouthCoach?.running) {
      mouthCoach.stop();
      mouthCoach = null;
      $('mouth-body').hidden = true;
      setMouthFloating(false);
      btn.textContent = '开启摄像头';
      delete btn.dataset.on;
      return;
    }
    mouthCoach = new MouthCoach(
      $<HTMLVideoElement>('mouth-video'),
      // 当前该唱的音：没在播就没有目标（休止/停止时不瞎提示）
      () => (isPlaying() && model
        ? nearestExpectedNote(liveBeat(), sungNotes(), 0, false)?.midi ?? null
        : null),
      () => {
        const midis = sungNotes().map((n) => n.midi);
        return midis.length > 0
          ? { lo: Math.min(...midis), hi: Math.max(...midis) }
          : { lo: 60, hi: 72 };
      },
      updateMouthUI,
    );
    try {
      await mouthCoach.start();
      $('mouth-body').hidden = false;
      setMouthFloating(true);
      btn.textContent = '关闭摄像头';
      btn.dataset.on = '1';
    } catch {
      mouthCoach = null;
      // 失败也要让面板浮出来——否则这句提示藏在 display:none 里，用户只会觉得点了没反应
      setMouthFloating(true);
      $('mouth-hint').textContent = '拿不到摄像头（没授权或设备被占用），摄像头口型教练已停用';
      $('mouth-hint').dataset.level = 'high';
      $('mouth-body').hidden = false;
    }
  })();
});

/** 把滑杆当前值写入 engine（schedule 会重建增益结点，之后必须重放一遍）。 */
function applyMixerFromSliders(): void {
  document.querySelectorAll<HTMLInputElement>('#mixer input').forEach((slider) => {
    engine.setPartGain(slider.dataset.part ?? '', Number(slider.value));
  });
}

/**
 * 引导档配比（提案的三档渐撤）：
 * 全引导：自己 1.0 / 其他 0.35；弱引导：自己 0.4 / 其他 0.7；
 * 无引导（复测）：自己 0 / 其他 1.0。对抗练习额外抬高干扰声部。
 */
const GUIDE_PRESETS: Record<GuideLevel, { own: number; others: number }> = {
  full: { own: 1, others: 0.35 },
  weak: { own: 0.4, others: 0.7 },
  none: { own: 0, others: 1 },
};

function applyMixerDefaults(): void {
  const preset = GUIDE_PRESETS[guideLevel];
  document.querySelectorAll<HTMLInputElement>('#mixer input').forEach((slider) => {
    const part = slider.dataset.part ?? '';
    let gain = part === selectedPart ? preset.own : preset.others;
    if (part === activeRaisePart) gain = Math.min(1, preset.others + 0.3);
    slider.value = String(gain);
  });
  applyMixerFromSliders();
}

// ── Transport ─────────────────────────────────────────────────────────────────
function currentTempoMultiplier(): number {
  return Number($<HTMLInputElement>('tempo').value);
}

function cancelCountIn(): void {
  if (countInTimer !== null) {
    clearTimeout(countInTimer);
    countInTimer = null;
  }
}

async function play(): Promise<void> {
  if (!model || !cursor || isPlaying() || countInTimer !== null) return;
  // 循环激活时，起点在区间外就从循环起点开始
  if (loopRegion && (engine.startBeat < loopRegion.from || engine.startBeat >= loopRegion.to)) {
    engine.seekToBeat(loopRegion.from);
  }
  // 先等 AudioContext 真正跑起来（autoplay 策略下首次点击时它是 suspended，
  // currentTime 冻结——预备拍和正拍必须挂在同一个活的音频时钟上才对得齐）。
  if (ctx.state === 'suspended') await ctx.resume();

  tracker = new PhraseSummaryTracker(sungNotes(), model.tempo_marks);
  interpreter.reset();
  dotDebouncer.reset();
  $('phrases').innerHTML = '';
  $('review').hidden = true;
  if (mic.running) startTakeRecording();
  cursor.osmd.cursor.show();

  if (demoActive()) {
    // 范唱模式：录音自带前奏，不加预备拍；engine 保持静默
    (demoTrack as DemoTrack).play(engine.startBeat, currentTempoMultiplier());
    tick();
    return;
  }

  // 预备拍：一小节 4 拍，速度与当前倍速一致；正拍 = t0 + 4*spb，
  // 通过 engine.play 的 startDelayS 挂到同一音频时钟，零漂移。
  const bpm = (model.tempo_marks[0]?.bpm ?? 120) * currentTempoMultiplier();
  const spbS = 60 / bpm;
  const t0 = ctx.currentTime + 0.1;
  for (let i = 0; i < 4; i++) clickTone(ctx, t0 + i * spbS, i === 0);

  engine.schedule(playbackNotes(), model.tempo_marks, selectedPart, currentTempoMultiplier());
  applyMixerFromSliders(); // schedule() 重建了各声部 GainNode，滑杆值要重放
  engine.play(engine.startBeat, 0.1 + 4 * spbS);
  $('status').textContent = '预备拍…';
  countInTimer = setTimeout(() => {
    countInTimer = null;
    $('status').textContent = '';
  }, 4 * spbS * 1000); // 仅清提示文字，时序正确性不依赖它
  tick();
}

function tick(): void {
  if (!cursor) return;
  if (!isPlaying()) {
    // 范唱播完（audio.ended）也走正常收尾出复盘
    if (demoActive() && (demoTrack as DemoTrack).audio.ended) stop();
    return;
  }
  const beat = liveBeat();
  // 小节循环：到终点跳回起点；处方循环唱够遍数就收尾（否则永远出不了反馈）
  if (loopRegion) {
    const action = loopAction(loopRegion, beat);
    if (action === 'finish') {
      stop();
      return;
    }
    if (action === 'rewind') {
      if (loopRegion.repeatsLeft !== null) {
        loopRegion.repeatsLeft -= 1;
        updateLoopStatus();
      }
      if (demoActive()) (demoTrack as DemoTrack).seekToBeat(loopRegion.from);
      else engine.seekToBeat(loopRegion.from);
      cursor.seekToBeat(loopRegion.from);
      rafId = requestAnimationFrame(tick);
      return;
    }
  }
  // 曲终自动停（engine 本身不会自停），顺带触发复盘
  if (model && beat >= model.total_beats + 4) {
    stop();
    return;
  }
  // 单帧渲染异常绝不允许杀死 rAF 链（否则光标/歌词/图全体冻结、
  // 曲终自动停也失效——OMR 畸形谱曾以此形态"卡死"播放）
  try {
    cursor.seekToBeat(beat);
    updateLyricLine(beat);
    if (mic.running) liveGraph?.tick(playbackSec()); // 只听不唱时不滚动
  } catch (err) {
    console.warn('[tick] 单帧异常（已跳过继续播放）:', err);
  }
  rafId = requestAnimationFrame(tick);
}

function pause(): void {
  cancelCountIn();
  engine.pause();
  if (demoActive()) {
    // 暂停位置回写 engine 的 cue，恢复播放从这里继续
    engine.seekToBeat((demoTrack as DemoTrack).currentBeat);
    (demoTrack as DemoTrack).pause();
  }
  if (rafId !== null) cancelAnimationFrame(rafId);
}

// ── 录音提交（自愿）────────────────────────────────────────────────────────
// 默认只存结构化音高帧、不存原始录音（战略文档 §16）；本功能是显式例外：
// 团员点「提交给指挥」才上传——按钮即同意，不点即丢弃（仅内存，换次即清）。
let takeRecorder: MediaRecorder | null = null;
let takeChunks: Blob[] = [];
let takeRecStartMs = 0;

/** 声学特征帧（第二证据源：起音/节奏检测；与音高帧同时间域） */
let featureExtractor: FeatureExtractor | null = null;
let takeFeatureFrames: FeatureFrame[] = [];
/** 最近一次跟唱的录音（内存暂存，等用户决定是否提交） */
let lastTakeAudio: { blob: Blob; mime: string; durationS: number; startedAt: number } | null = null;

/**
 * 本遍编号：录音的 onstop 是异步的，回来时要确认"复盘算的是不是同一遍"
 * ——唱太短没出复盘时，直接读 lastTake 会把上一遍的命中率贴到这一遍上。
 */
let takeSeq = 0;
let lastTakeSeq = -1;

function startTakeAudioCapture(): void {
  takeSeq += 1;
  const stream = mic.mediaStream;
  if (!stream || typeof MediaRecorder === 'undefined') return;
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
    .find((m) => MediaRecorder.isTypeSupported(m));
  if (!mime) return;
  try {
    takeChunks = [];
    takeRecStartMs = performance.now();
    takeRecorder = new MediaRecorder(stream, { mimeType: mime });
    takeRecorder.ondataavailable = (e) => { if (e.data.size > 0) takeChunks.push(e.data); };
    takeRecorder.start(1000);
  } catch {
    takeRecorder = null; // 老浏览器：不支持就没有提交按钮，功能静默降级
  }
}

function stopTakeAudioCapture(): void {
  if (!takeRecorder) return;
  const recorder = takeRecorder;
  const durationS = Math.round((performance.now() - takeRecStartMs) / 1000);
  const seq = takeSeq; // 关掉录音的这一刻锁定编号（下面的 onstop 是异步的）
  takeRecorder = null;
  recorder.onstop = () => {
    if (takeChunks.length === 0) return;
    const mime = recorder.mimeType || 'audio/webm';
    const blob = new Blob(takeChunks, { type: mime });
    takeChunks = [];
    if (blob.size < 20_000) return; // 不到一两秒的误触不留
    lastTakeAudio = { blob, mime, durationS, startedAt: Date.now() };
    updateRecordingRow();
    // 本机留档（个人项目页）：不经过服务端，纯本地缓存。失败不打断练习。
    const member = currentMember();
    if (member === '') return; // 没填名字就没有归属，不留档
    void saveTake({
      member,
      piece: model?.title ?? '',
      part: selectedPart,
      guideLevel: takeGuideLevel,
      durationS,
      size: blob.size,
      mime,
      at: Date.now(),
      // 命中率只在"复盘确实是这一遍算的"时候才贴，否则诚实留空
      within50Pct: lastTakeSeq === seq ? (lastTake?.summary.within50Pct ?? null) : null,
    }, blob).catch((err) => console.warn('[profile] 本机录音存档失败', err));
  };
  try { recorder.stop(); } catch { /* 已停 */ }
}

/** 复盘区的录音行：有录音才显示；提交后显示回执。 */
function updateRecordingRow(submittedText = ''): void {
  const row = $('recording-row');
  const btn = $<HTMLButtonElement>('submit-recording-btn');
  row.hidden = lastTakeAudio === null;
  if (lastTakeAudio === null) return;
  const kb = Math.round(lastTakeAudio.blob.size / 1024);
  $('recording-meta').textContent = submittedText !== ''
    ? submittedText
    : `本次跟唱录音 ${kb}KB——仅存在你的浏览器里；提交后指挥可在指挥端收听`;
  btn.disabled = submittedText !== '';
  btn.textContent = submittedText !== '' ? '已提交' : '🎙 提交给指挥';
}

async function submitRecording(): Promise<void> {
  if (!lastTakeAudio || !model) return;
  const member = $<HTMLInputElement>('member-name').value.trim();
  if (member === '') {
    $('recording-meta').textContent = '请先在「练习设置」里填名字，指挥才知道是谁的录音';
    return;
  }
  const btn = $<HTMLButtonElement>('submit-recording-btn');
  btn.disabled = true;
  btn.textContent = '提交中…';
  try {
    const resp = await fetch('/api/recording', {
      method: 'POST',
      body: lastTakeAudio.blob,
      headers: {
        'content-type': lastTakeAudio.mime,
        'x-member': encodeURIComponent(member),
        'x-piece': encodeURIComponent(model.title || '未命名'),
        'x-part': encodeURIComponent(selectedPart),
        'x-duration': String(lastTakeAudio.durationS),
      },
    });
    if (!resp.ok) {
      const detail = (await resp.json().catch(() => null)) as { error?: string } | null;
      throw new Error(detail?.error ?? `HTTP ${resp.status}`);
    }
    updateRecordingRow('✓ 已提交给指挥（指挥端「团员录音」可收听）');
  } catch (err) {
    btn.disabled = false;
    btn.textContent = '🎙 提交给指挥';
    $('recording-meta').textContent = `提交失败：${err instanceof Error ? err.message : err}——稍后再试`;
  }
}

$('submit-recording-btn').addEventListener('click', () => { void submitRecording(); });

/** 停麦（不出复盘）；曲终自动停与手动停止共用。 */
function stopMic(): void {
  if (!mic.running) return;
  stopTakeAudioCapture(); // 先收录音（stop 后流的轨道就没了）
  featureExtractor?.stop();
  featureExtractor = null;
  mic.stop();
  $<HTMLButtonElement>('mic-btn').textContent = '开始跟唱';
  $('pitch-graph').hidden = true;
}

function stop(): void {
  const lastT = isPlaying() ? playbackSec() * 1000 : null;
  cancelCountIn();
  engine.stop();
  demoTrack?.stop();
  if (rafId !== null) cancelAnimationFrame(rafId);
  cursor?.stop();
  stopMic(); // 曲终自动停止（tick 里到尾会调 stop()），手动停止同样收麦
  if (entryTracker && lastT !== null) {
    entryTracker.finalize(lastT).forEach(renderEntryResult);
  }
  entryTracker = null;
  endTakeReview();
}

// ── 音高校正模式 ──────────────────────────────────────────────────────────────
let corrector: PitchCorrector | null = null;
let correctorOriginal: { blob: Blob; name: string; fromOmr: boolean } | null = null;

async function enterPitchEdit(): Promise<void> {
  if (!renderer || !loadedSource) return;
  stop();
  const xml = await loadedSource.blob.text();
  correctorOriginal = { ...loadedSource };
  corrector = new PitchCorrector(
    renderer.osmd,
    xml,
    async (nextXml) => {
      // 每次修改：只重渲染谱面（模型等状态在"完成"时统一重建）
      await renderer!.load(nextXml);
      dimOtherParts(renderer!.osmd, selectedPart);
    },
    (label) => { $('pitch-sel-label').textContent = label; },
  );
  $('pitch-toolbar').hidden = false;
  $('pitch-sel-label').textContent = '点谱面上的音符选中（↑↓=音级，Alt+↑↓=半音，Shift+↑↓=八度；归错行的音用「移上/下行」搬）';
}

async function exitPitchEdit(save: boolean): Promise<void> {
  if (!corrector || !correctorOriginal) return;
  const editor = corrector;
  const original = correctorOriginal;
  corrector = null;
  correctorOriginal = null;
  editor.clearSelectionOverlay();
  $('pitch-toolbar').hidden = true;
  if (save) {
    const xml = editor.exportXml();
    const name = original.name.replace(/(-校对)?\.(musicxml|xml)$/i, '') + '-校对.musicxml';
    await loadScore(new File([xml], name, { type: 'application/xml' }), original.fromOmr);
    $('status').textContent = '音高校正已保存——记得「导出 MusicXML」留档；节奏问题请在 MuseScore 处理';
  } else {
    await loadScore(new File([original.blob], original.name, { type: original.blob.type }), original.fromOmr);
    $('status').textContent = '已放弃校正，恢复原谱';
  }
}

$('pitch-edit-btn').addEventListener('click', () => { void enterPitchEdit(); });
$('pe-step-up').addEventListener('click', () => { void corrector?.shiftStep(1); });
$('pe-step-down').addEventListener('click', () => { void corrector?.shiftStep(-1); });
$('pe-up').addEventListener('click', () => { void corrector?.shift(1); });
$('pe-down').addEventListener('click', () => { void corrector?.shift(-1); });
$('pe-oct-up').addEventListener('click', () => { void corrector?.shift(12); });
$('pe-oct-down').addEventListener('click', () => { void corrector?.shift(-12); });
$('pe-done').addEventListener('click', () => { void exitPitchEdit(true); });
$('pe-cancel').addEventListener('click', () => { void exitPitchEdit(false); });
window.addEventListener('keydown', (e) => {
  if (!corrector || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
  e.preventDefault();
  const dir = e.key === 'ArrowUp' ? 1 : -1;
  // 默认=音级（OMR 认错线的标准修法）；Shift=八度；Alt=半音
  if (e.shiftKey) void corrector.shift(dir * 12);
  else if (e.altKey) void corrector.shift(dir);
  else void corrector.shiftStep(dir as 1 | -1);
});

// ── Click-to-seek（访谈用户点名要的"一键定位"）────────────────────────────────
$('score').addEventListener('click', (event) => {
  if (!renderer || !cursor) return;
  const svg = $('score').querySelector('svg');
  const ctm = svg?.getScreenCTM();
  if (!svg || !ctm) return;
  const point = svg.createSVGPoint();
  point.x = event.clientX;
  point.y = event.clientY;
  const local = point.matrixTransform(ctm.inverse());
  // OSMD 渲染的 SVG 用户坐标 = 版刻单位 × unitInPixels(10) × Zoom；
  // 而 hit zones 的 boundingBox 用的是版刻单位，这里除回去。
  const scale = 10 * (renderer.osmd.Zoom || 1);

  // 校正模式：点击=选音符，不定位播放
  if (corrector) {
    corrector.handleClick(local.x / scale, local.y / scale);
    return;
  }
  // 吸附到小节起点（提案交互就是"点小节定位"）：第 1 小节的命中区含
  // 谱号/拍号前缀，按 x 插值会让第一拍永远点不到，吸附后无此问题。
  const boundary = measureBoundaryFromPoint(
    extractMeasureHitZones(renderer.osmd), local.x / scale, local.y / scale,
  );
  if (!boundary) return;

  // shift+点击：两次设定循环区间（起点小节 → 终点小节）
  if (event.shiftKey) {
    if (pendingLoopStartBeat === null) {
      pendingLoopStartBeat = boundary.startBeat;
      $('loop-status').textContent = `循环起点：第 ${beatToMeasure(boundary.startBeat)} 小节（shift+点击终点小节）`;
      $('loop-clear-btn').hidden = false;
    } else {
      setLoopBeats(pendingLoopStartBeat, boundary.endBeat);
      pendingLoopStartBeat = null;
    }
    return;
  }

  const beat = boundary.startBeat;
  engine.seekToBeat(beat);
  if (demoActive()) (demoTrack as DemoTrack).seekToBeat(beat); // 点谱定位到范唱对应时刻
  cursor.osmd.cursor.show();
  cursor.seekToBeat(beat);
  $('status').textContent = `定位到第 ${beatToMeasure(beat)} 小节`;
});

// ── 跟唱检测 ──────────────────────────────────────────────────────────────────
/** 八度归一：取距参考音最近的八度（男声高/低八度记谱补偿，提案判定规则）。 */
function octaveNormalize(midi: number, refMidi: number): number {
  return midi + 12 * Math.round((refMidi - midi) / 12);
}

/** 提案硬性前置：跟唱必须戴耳机（外放会让麦克风收到伴奏，判定全偏）。 */
let headphonesConfirmed = false;

async function ensureHeadphones(): Promise<boolean> {
  if (headphonesConfirmed) return true;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    if (devices.some((d) => d.kind === 'audiooutput'
      && /head|airpod|buds|earphone|bluetooth|耳机/i.test(d.label))) {
      headphonesConfirmed = true;
      return true;
    }
  } catch { /* 枚举不可用就走人工确认 */ }
  headphonesConfirmed = window.confirm(
    '跟唱前请先戴上耳机 🎧\n\n外放时麦克风会收到伴奏声，音准判定会全部失真。\n已经戴好耳机了吗？',
  );
  return headphonesConfirmed;
}

async function toggleMic(): Promise<void> {
  const btn = $<HTMLButtonElement>('mic-btn');
  if (mic.running) {
    stopMic();
    endTakeReview();
    return;
  }
  if (!(await ensureHeadphones())) return;

  $('pitch-graph').hidden = false;
  if (liveGraph === null) {
    // 背景跟主题（默认色是上游的另一套深蓝）
    liveGraph = new PitchGraphCanvas($('pitch-graph'), { backgroundColor: '#0d1a26' });
  } else {
    liveGraph.clear();
  }
  if (engine.playing) startTakeRecording();

  // t 域：把 currentBeat 反解为"倍速=1 时的播放毫秒"，这样 tracker 内部的
  // elapsedToBeat 在任何变速下都还原出同一个 beat。
  const getTimeMs = (): number | null => {
    if (!isPlaying() || !model) return null;
    // 预备拍期间不采样（合成模式才有预备拍），免得哼唱声污染第一个音的判定
    if (!demoActive() && ctx.currentTime < engine.startAudioTime) return null;
    // 延迟补偿：mic 帧携带的是"环路延迟之前"的声音，把时间轴回拨
    // （校准值为实际 ms，×倍速换算到 归一化=倍速1 的时间域）
    const rate = demoActive() ? (demoTrack as DemoTrack).audio.playbackRate : engine.tempoMultiplier;
    return beatToSeconds(liveBeat(), model.tempo_marks, 1) * 1000
      - loadCalibLatencyMs() * rate;
  };

  await mic.start(ctx, getTimeMs, (frame) => {
    // beat 从（已补偿的）frame.t 反解，而非 engine.currentBeat——单一时间源
    const beat = model ? elapsedToBeat(frame.t, 0, model.tempo_marks) : 0;
    // 临时分支（divisi）拍上有 2 个合法参考音：按唱到的音高就近取，
    // 唱哪条线都算对——武断取一个会把唱另一条线的人整段判红
    const useOctaveNorm = $<HTMLInputElement>('octave-norm').checked;
    const expected = nearestExpectedNote(beat, sungNotes(), frame.midi, useOctaveNorm);
    const midi = expected && useOctaveNorm && frame.conf >= MIN_CONFIDENCE_FOR_DOT
      ? octaveNormalize(frame.midi, expected.midi)
      : frame.midi;

    // 实时滚动音高图 + 录制（复盘数据源），都用八度归一后的音高
    liveGraph?.pushFrame({ ...frame, midi }, expected?.midi ?? null);
    liveGraph?.autoCenterOnMidi(expected?.midi ?? null);
    recordSessionFrame({ t: frame.t, midi, conf: frame.conf }, expected);

    // Live dot：颜色经 3 帧去抖，文字限频 150ms，消除逐帧闪跳
    const dot = $('live-dot');
    const readout = $('live-note');
    const throttleOk = performance.now() - lastReadoutMs >= 150;
    if (expected) {
      const out = interpreter.processFrame({
        t: frame.t,
        midi,
        conf: frame.conf,
        expectedMidi: expected.midi,
        expectedNoteKey: noteKey(expected.beat_start, expected.midi, expected.part),
        confidenceThreshold: MIN_CONFIDENCE_FOR_DOT,
      });
      dot.dataset.color = dotDebouncer.push(out.color);
      if (throttleOk) {
        lastReadoutMs = performance.now();
        const cents = Math.round((out.filteredMidi - expected.midi) * 100);
        readout.textContent = frame.conf >= MIN_CONFIDENCE_FOR_DOT
          ? `唱 ${midiToNoteName(out.filteredMidi)} / 应唱 ${midiToNoteName(expected.midi)} (${cents >= 0 ? '+' : ''}${cents} 音分)`
          : '…';
      }
    } else {
      dot.dataset.color = dotDebouncer.push('grey');
      if (throttleOk) {
        lastReadoutMs = performance.now();
        readout.textContent = frame.conf >= MIN_CONFIDENCE_FOR_DOT ? midiToNoteName(midi) : '…';
      }
    }

    // 乐句级汇总
    if (tracker && expected) {
      for (const summary of tracker.pushFrame({ t: frame.t, midi, conf: frame.conf })) {
        renderPhraseSummary(summary);
      }
    }

    // 进入检测（节奏维度；提案优先级 进入 > 节奏 > 音准）
    if (entryTracker) {
      entryTracker.pushFrame({ t: frame.t, midi, conf: frame.conf }).forEach(renderEntryResult);
    }
  });
  btn.textContent = '停止跟唱';
  lastTakeAudio = null; // 新一遍开始：上一遍的暂存作废
  updateRecordingRow();
  startTakeAudioCapture();
  // 声学特征并联（与 pitchy 共用 AnalyserNode、同一播放时钟）
  if (mic.analyserNode) {
    featureExtractor = new FeatureExtractor(mic.analyserNode, getTimeMs);
    featureExtractor.start((frame) => { takeFeatureFrames.push(frame); });
  }
}

function renderEntryResult(r: EntryResult): void {
  const li = document.createElement('li');
  const where = `第 ${r.note.measure} 小节 ${midiToNoteName(r.note.midi)}`;
  const ms = r.deviationMs === null ? 0 : Math.abs(Math.round(r.deviationMs));
  li.textContent = {
    ok: `✓ 进入准确 ${where}（偏差 ${ms}ms）`,
    early: `进入抢拍 ${where}（早了 ${ms}ms）`,
    late: `进入滞后 ${where}（晚了 ${ms}ms）`,
    missed: `漏唱 ${where}（窗口内未检测到目标音）`,
  }[r.verdict];
  li.dataset.verdict = r.verdict;
  $('phrases').prepend(li);
  takeEntries.push(r); // 供处方路由
}

function renderPhraseSummary(summary: PhraseSummary): void {
  const li = document.createElement('li');
  const notes = summary.noteSummaries
    .map((n) => {
      const mark = n.badge === 'green' ? '✓' : n.badge === 'amber' ? '~' : '✗';
      const dir = n.direction === 'flat' ? '↓偏低' : n.direction === 'sharp' ? '↑偏高' : '';
      return `${n.label}${mark}${dir}`;
    })
    .join(' ');
  li.textContent = `乐句 ${summary.phraseId}：命中 ${summary.withinTolerancePct.toFixed(0)}% — ${notes}`;
  $('phrases').prepend(li);
}

// ── UI events ─────────────────────────────────────────────────────────────────
$<HTMLInputElement>('file-input').addEventListener('change', (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (file) void loadScore(file).catch((err) => { $('status').textContent = `加载失败：${err}`; });
});
$('sample-btn').addEventListener('click', () => {
  void loadScore('/scores/jasmine-satb.musicxml').catch((err) => { $('status').textContent = `加载失败：${err}`; });
});

// ── OMR 扫描导入 / 导出 ───────────────────────────────────────────────────────
/**
 * 扫描前的小问题：预期人声声部数（帮助折叠"逻辑声部漂移"——divisi 段落
 * 会让引擎把 2 声部认成 4 个）。返回 null=用户取消；vocalParts null=自动。
 */
function askScanHints(): Promise<PartHints | null> {
  return new Promise((resolve) => {
    const overlay = $('scan-hint-overlay');
    overlay.hidden = false;
    const done = (result: PartHints | null): void => {
      overlay.hidden = true;
      overlay.querySelectorAll('button').forEach((b) => { b.onclick = null; });
      resolve(result);
    };
    overlay.querySelectorAll<HTMLButtonElement>('button[data-parts]').forEach((b) => {
      b.onclick = () => done({ vocalParts: b.dataset.parts === 'auto' ? null : Number(b.dataset.parts) });
    });
    $<HTMLButtonElement>('scan-hint-cancel').onclick = () => done(null);
  });
}

$<HTMLInputElement>('scan-input').addEventListener('change', (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  (e.target as HTMLInputElement).value = '';
  if (!file) return;
  void (async () => {
    const hints = await askScanHints();
    if (!hints) return; // 取消
    if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
      void scanImport(file, hints); // PDF 不走涂抹（Audiveris 自己处理多页）
      return;
    }
    // 图片先过涂抹遮罩：把标题/手写/印章等干扰项涂掉再识别
    const masked = await openMaskEditor(file);
    if (masked) void scanImport(masked, hints);
  })();
});

/** 各引擎每单位（1 张图 / 1 页 PDF）的初始预估（秒）——只在没有历史样本时使用 */
const ENGINE_ESTIMATE_S: Record<string, number> = { audiveris: 20, homr: 180, oemer: 240, mock: 5 };

function loadScanSamples(engine: string): ScanSample[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(`partmate.omr-times2.${engine}`) ?? '[]') as unknown;
    return Array.isArray(parsed) ? (parsed as ScanSample[]) : [];
  } catch {
    return [];
  }
}

function recordScanSample(engine: string, sample: ScanSample): void {
  try {
    const key = `partmate.omr-times2.${engine}`;
    localStorage.setItem(key, JSON.stringify([...loadScanSamples(engine), sample].slice(-12)));
  } catch { /* 存不上就算了 */ }
}


const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 上传体积上限：Cloudflare 免费版 100MB，留点余量（nginx 同步设了 100m） */
const MAX_UPLOAD_MB = 95;

/** 扫描任务的控制状态（暂停/取消按钮与 scanImport 共享；单飞任务，一份就够） */
const scanCtl = {
  xhr: null as XMLHttpRequest | null,
  jobId: '',
  paused: false,
  cancelled: false,
};

/** POST 文件并回报真实上传进度（fetch 拿不到 upload progress，只能 XHR）。 */
function uploadFile(
  url: string,
  file: File,
  onProgress: (sentBytes: number, totalBytes: number) => void,
  headers: Record<string, string> = {},
): Promise<{ ok: boolean; status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    scanCtl.xhr = xhr; // 取消按钮在上传阶段要 abort 它
    xhr.open('POST', url);
    xhr.setRequestHeader('x-filename', encodeURIComponent(file.name));
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded, e.total); };
    xhr.onload = () => resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, text: xhr.responseText });
    // 与 fetch 的断连报错同形，走同一个"上传中断"翻译分支
    xhr.onerror = () => reject(new TypeError('Failed to fetch'));
    xhr.onabort = () => reject(new TypeError('Failed to fetch'));
    xhr.send(file);
  });
}

async function scanImport(file: File, hints?: PartHints): Promise<void> {
  if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
    $('status').textContent =
      `文件太大（${Math.round(file.size / 1024 / 1024)}MB，上限 ${MAX_UPLOAD_MB}MB）——`
      + 'PDF 请拆页或压缩后再导入';
    return;
  }
  // 按文件规模预估：PDF 数页数，图片恒为 1 单位（识别前都归一到 2600px）
  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  const units = isPdf ? pdfPageCount(new Uint8Array(await file.arrayBuffer())) : 1;

  let engine = '';
  try {
    const st = (await (await fetch('/api/omr/status')).json()) as { engine?: string };
    engine = st.engine ?? '';
  } catch { /* 引擎未知就用默认表 */ }
  const estimateS = estimateSeconds(loadScanSamples(engine), units, ENGINE_ESTIMATE_S[engine] ?? 60);
  const unitsText = units > 1 ? `（${units} 页）` : '';

  // 两段式进度：先"上传"（XHR 真实字节数），后"识别"（按历史样本估时）。
  // 慢网络上传 19MB 要好几分钟，混成一根"识别预计 40s"的条只会让人以为卡死。
  const bar = $('scan-bar');
  $('scan-progress').hidden = false;
  bar.style.width = '0%';
  scanCtl.xhr = null;
  scanCtl.jobId = '';
  scanCtl.paused = false;
  scanCtl.cancelled = false;
  $('scan-pause-btn').hidden = true; // 上传阶段只有取消
  const mb = (b: number): string => (b / 1024 / 1024).toFixed(1);
  $('scan-time').textContent = `上传 0%（0/${mb(file.size)}MB）`;
  $('status').textContent = `上传中（${file.name}）…`;
  let timer: ReturnType<typeof setInterval> | null = null;
  let ranQuarterTicks = 0; // 识别阶段的计时（暂停期间不累计）
  try {
    const submit = await uploadFile('/api/omr', file, (sent, total) => {
      bar.style.width = `${((sent / total) * 100).toFixed(1)}%`;
      $('scan-time').textContent = `上传 ${Math.round((sent / total) * 100)}%（${mb(sent)}/${mb(total)}MB）`;
    }, scanHintHeaders(hints));
    if (!submit.ok) {
      const detail = JSON.parse(submit.text || 'null') as { error?: string } | null;
      throw new Error(detail?.error ?? `HTTP ${submit.status}（OMR 服务没起？先 npm run omr）`);
    }
    const { jobId } = JSON.parse(submit.text) as { jobId: string };
    scanCtl.jobId = jobId;
    $('scan-pause-btn').textContent = '⏸';

    // 识别阶段：从这里才起表（预估样本也不再混入上传耗时；排队/暂停期间不走表）
    let queuedPos: number | null = null; // null = 已在跑
    bar.style.width = '0%';
    $('status').textContent = `OMR 识别中（${file.name}）…`;
    timer = setInterval(() => {
      if (queuedPos !== null) {
        $('scan-time').textContent = `排队中（第 ${queuedPos} 位）`;
        return;
      }
      if (scanCtl.paused) {
        $('scan-time').textContent = `已暂停（${Math.round(ranQuarterTicks / 4)}s）`;
        return;
      }
      ranQuarterTicks++;
      const sec = ranQuarterTicks / 4;
      bar.style.width = `${Math.min(95, (sec / estimateS) * 100).toFixed(1)}%`;
      $('scan-time').textContent = `识别 ${Math.round(sec)}s / 预计约 ${estimateS}s${unitsText}`;
    }, 250);

    let resp: Response;
    for (;;) {
      await sleep(2000);
      resp = await fetch(`/api/omr/job?id=${jobId}`);
      const type = resp.headers.get('content-type') ?? '';
      if (type.includes('json')) {
        const j = (await resp.json()) as { state?: string; paused?: boolean; position?: number; error?: string };
        if (j.state === 'queued') {
          queuedPos = j.position ?? 1;
          $('scan-pause-btn').hidden = true; // 排队中没有可暂停的东西（取消仍可用）
          continue;
        }
        if (j.state === 'running') {
          queuedPos = null;
          $('scan-pause-btn').hidden = false;
          // 暂停状态以服务器为真源（多标签页/手滑重复点都不会失同步）
          scanCtl.paused = j.paused === true;
          $('scan-pause-btn').textContent = scanCtl.paused ? '▶' : '⏸';
          continue;
        }
        throw new Error(j.error ?? `识别失败（HTTP ${resp.status}）`);
      }
      if (!resp.ok) throw new Error(`识别失败（HTTP ${resp.status}）`);
      break; // 二进制结果到手
    }

    const ext = resp.headers.get('x-result-ext') ?? '.musicxml';
    const usedEngine = resp.headers.get('x-engine') ?? engine;
    recordScanSample(usedEngine, { units, sec: ranQuarterTicks / 4 });
    const blob = await resp.blob();
    const name = file.name.replace(/\.[^.]+$/, '') + ext;
    await loadScore(new File([blob], name), true, hints);
    // 服务端在原始 XML 上做的时值校验（OSMD 解析会把溢出归一化，前端看不到）
    const suspects = resp.headers.get('x-suspect-measures');
    // 对谱核对表：印刷小节号进不了 XML，页边界是仅存锚点——拿纸质谱
    // 对每页页首的印刷号，30 秒定位小节错位发生在哪一页
    const pageStarts = (resp.headers.get('x-page-starts') ?? '').split(',').filter(Boolean);
    $('omr-suspects').textContent = (suspects
      ? ` 系统检测到第 ${suspects.split(',').join('、')} 小节时值异常，校对时重点检查。`
      : '')
      + (pageStarts.length > 1
        ? ` 各页起始小节：${pageStarts.map((m, i) => `第${i + 1}页=${m}`).join('、')}——请与纸质谱页首的印刷小节号核对，对不上的那一页里有小节切分错误。`
        : '');
    const mergedCount = Number(resp.headers.get('x-merged-count') ?? 1);
    const normalizedVocalParts = Number(resp.headers.get('x-normalized-vocal-parts') ?? 0);
    const prunedParts = (resp.headers.get('x-pruned-parts') ?? '').split(',').filter(Boolean);
    const normalizeWarningRaw = resp.headers.get('x-normalize-warning');
    const normalizeWarning = normalizeWarningRaw ? decodeURIComponent(normalizeWarningRaw) : '';
    $('status').textContent = `OMR（${usedEngine}）识别完成`
      + (mergedCount > 1 ? `——引擎把谱子切成了 ${mergedCount} 段，已自动按序合并` : '')
      + (normalizedVocalParts > 0 ? `——已整理为 ${normalizedVocalParts} 个人声谱表` : '')
      + (prunedParts.length > 0 ? `，清理 ${prunedParts.length} 条识别残留` : '')
      + (normalizeWarning ? `——声部整理未完成：${normalizeWarning}` : '')
      + '——请校对后再用于检测';
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (scanCtl.cancelled || msg === '已取消') {
      $('status').textContent = '已取消识别';
    } else {
      // fetch 网络层断连（如代理掐掉超大 body）只会抛 "Failed to fetch"，翻译成人话
      $('status').textContent = /failed to fetch|load failed|networkerror/i.test(msg)
        ? `扫描导入失败：上传中断（文件 ${Math.round(file.size / 1024 / 1024)}MB）——网络不稳或文件过大，可压缩后重试`
        : `扫描导入失败：${msg}`;
    }
  } finally {
    if (timer !== null) clearInterval(timer);
    scanCtl.xhr = null;
    scanCtl.jobId = '';
    $('scan-pause-btn').hidden = true;
    bar.style.width = '100%';
    setTimeout(() => {
      $('scan-progress').hidden = true;
      bar.style.width = '0%';
    }, 400); // 跳满停留一下再收
  }
}

// 扫描任务的暂停/取消（单飞任务，控制当前 scanCtl 指向的那一单）
$('scan-pause-btn').addEventListener('click', () => {
  void (async () => {
    if (!scanCtl.jobId) return;
    const action = scanCtl.paused ? 'resume' : 'pause';
    try {
      const r = await fetch(`/api/omr/${action}?id=${scanCtl.jobId}`, { method: 'POST' });
      const { paused } = (await r.json()) as { paused?: boolean };
      scanCtl.paused = paused === true;
      $('scan-pause-btn').textContent = scanCtl.paused ? '▶' : '⏸';
    } catch { /* 网络抖动：下次轮询会把状态纠正回来 */ }
  })();
});
$('scan-cancel-btn').addEventListener('click', () => {
  scanCtl.cancelled = true;
  if (scanCtl.jobId) {
    void fetch(`/api/omr/cancel?id=${scanCtl.jobId}`, { method: 'POST' }).catch(() => {});
  } else {
    scanCtl.xhr?.abort(); // 还在上传：直接掐断
  }
});

// ── 范唱音频上传/切换 ─────────────────────────────────────────────────────────
$<HTMLInputElement>('demo-input').addEventListener('change', (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  (e.target as HTMLInputElement).value = '';
  if (file) void loadDemoAudio(file);
});

async function loadDemoAudio(file: File): Promise<void> {
  if (!model) {
    $('status').textContent = '请先加载谱子，再上传范唱';
    return;
  }
  stop();
  if (ctx.state === 'suspended') void ctx.resume();
  $('status').textContent = `范唱对齐中（${file.name}）…约几秒`;
  try {
    const track = new DemoTrack();
    await track.load(file);
    await track.align(file, model, model.notes, ctx);
    demoTrack = track;
    useDemoAudio = true;
    $('demo-source-label').hidden = false;
    $('demo-offset-label').hidden = false;
    $<HTMLSelectElement>('demo-source').value = 'demo';
    $<HTMLInputElement>('demo-offset').value = '0';
    $('status').textContent = `范唱已对齐（${file.name}）——点谱面任意小节即可定位到音频对应位置`;
  } catch (err) {
    demoTrack = null;
    useDemoAudio = false;
    $('status').textContent = `范唱对齐失败：${err instanceof Error ? err.message : err}`;
  }
}

$('demo-source').addEventListener('change', (e) => {
  useDemoAudio = (e.target as HTMLSelectElement).value === 'demo';
  stop();
});
$<HTMLInputElement>('demo-offset').addEventListener('input', (e) => {
  if (demoTrack) demoTrack.offsetS = Number((e.target as HTMLInputElement).value) || 0;
});

$('export-btn').addEventListener('click', () => {
  if (!loadedSource) return;
  const url = URL.createObjectURL(loadedSource.blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = loadedSource.name;
  a.click();
  URL.revokeObjectURL(url);
});
$('part-select').addEventListener('change', (e) => {
  selectPart((e.target as HTMLSelectElement).value);
  engine.selectPart(selectedPart);
});
$('play-btn').addEventListener('click', () => { void play(); });
$('pause-btn').addEventListener('click', pause);
$('stop-btn').addEventListener('click', stop);
$<HTMLInputElement>('tempo').addEventListener('input', () => {
  const m = currentTempoMultiplier();
  $('tempo-label').textContent = `${Math.round(m * 100)}%`;
  engine.setTempoMultiplier(m);
  if (demoTrack) demoTrack.audio.playbackRate = m; // 范唱变速不变调
});
$('mic-btn').addEventListener('click', () => { void toggleMic(); });
$('loop-clear-btn').addEventListener('click', clearLoop);
$<HTMLSelectElement>('guide-level').addEventListener('change', (e) => {
  guideLevel = (e.target as HTMLSelectElement).value as GuideLevel;
  activeRaisePart = null; // 手动切档退出处方开的对抗模式
  applyInterferenceToggle(); // 手动开的干扰声部要留着——勾选框还勾着就得有效
  // 复测必须在原调进行（提案：移低小三度过渡 → 原调复测）
  if (guideLevel === 'none' && activeTranspose !== 0) setTranspose(0);
  applyMixerDefaults();
});
$('transpose-clear-btn').addEventListener('click', () => {
  stop();
  setTranspose(0);
});

// ── 登录名（本机录音归档 + 指挥端上报共用同一个名字）──────────────────────────
// 没有账号体系：名字就是身份。存 localStorage，个人项目页按它过滤本机录音，
// 指挥端上报也用它——两处用同一个 key，改名字不会出现"成绩和录音对不上"。
const MEMBER_KEY = 'partmate.member-name';
const nameInput = $<HTMLInputElement>('member-name');

function currentMember(): string {
  return (localStorage.getItem(MEMBER_KEY) ?? '').trim();
}

/** 写入登录名，并把首页胶囊与练习设置里的输入框一起对齐。 */
function setMember(name: string): void {
  const clean = name.trim().slice(0, 40);
  localStorage.setItem(MEMBER_KEY, clean);
  if (nameInput.value !== clean) nameInput.value = clean;
  $('home-user').hidden = clean === '';
  $('home-user-name').textContent = clean;
  $('home-user-avatar').textContent = clean.slice(0, 1);
}

setMember(currentMember());
// 练习设置里改名字 = 改登录名（同一件事，不再是两个概念）
nameInput.addEventListener('input', () => setMember(nameInput.value));

// ── 指挥端热力图 ──────────────────────────────────────────────────────────────

// ── 双端路由（团员端 / 指挥端独立页面，哈希切换）──────────────────────────────
interface PieceInfo { pieceTitle: string; memberCount: number; maxMeasure: number }
let pieces: PieceInfo[] = [];

interface RecordingInfo {
  id: string; member: string; piece: string; part: string;
  durationS: number | null; size: number; at: number;
}

/** 指挥端「团员录音」列表：播放 + 删除（听完清理，磁盘有保险丝）。 */
async function loadRecordingsList(): Promise<void> {
  const box = $('recordings-list');
  let list: RecordingInfo[] = [];
  try {
    list = (await (await fetch('/api/recordings')).json()) as RecordingInfo[];
  } catch { /* 服务不可用时保持空态 */ }
  box.textContent = '';
  if (list.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'pane-empty';
    empty.textContent = '还没有提交的录音——团员在「练习反馈」页可以自愿提交本次跟唱。';
    box.append(empty);
    return;
  }
  for (const rec of list) {
    const row = document.createElement('div');
    row.className = 'rec-item';
    const who = document.createElement('span');
    who.className = 'rec-who';
    who.textContent = `${rec.member} · ${rec.part}`;
    const what = document.createElement('span');
    what.className = 'rec-when';
    const when = new Date(rec.at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    what.textContent = `${rec.piece || '未命名'} · ${when}`
      + (rec.durationS ? ` · ${rec.durationS}s` : '');
    const audio = document.createElement('audio');
    audio.controls = true;
    audio.preload = 'none'; // 别一进页面就拉全部音频
    audio.src = `/api/recording?id=${rec.id}`;
    const del = document.createElement('button');
    del.className = 'mini';
    del.textContent = '✕';
    del.title = '删除这条录音';
    del.addEventListener('click', () => {
      void fetch(`/api/recording?id=${rec.id}`, { method: 'DELETE' })
        .then(() => loadRecordingsList())
        .catch(() => {});
    });
    row.append(who, what, audio, del);
    box.append(row);
  }
}

async function loadConductorPage(): Promise<void> {
  void loadRecordingsList();
  const select = $<HTMLSelectElement>('piece-select');
  const prev = select.value;
  try {
    pieces = (await (await fetch('/api/pieces')).json()) as PieceInfo[];
  } catch {
    $('heatmap').textContent = '服务不可用（本地开发需 npm run omr）';
    return;
  }
  select.innerHTML = '';
  if (pieces.length === 0) {
    $('heatmap').textContent = '还没有任何上报数据——团员端填好名字唱一遍，这里就会长出热力图。';
    return;
  }
  for (const p of pieces) {
    const option = document.createElement('option');
    option.value = p.pieceTitle;
    option.textContent = `${p.pieceTitle || '未命名'}（${p.memberCount} 人）`;
    select.append(option);
  }
  if (pieces.some((p) => p.pieceTitle === prev)) select.value = prev;
  refreshConductorHeatmap();
}

function refreshConductorHeatmap(): void {
  const title = $<HTMLSelectElement>('piece-select').value;
  const info = pieces.find((p) => p.pieceTitle === title);
  if (!info) return;
  $('cond-sub').textContent = `《${title || '未命名'}》· 声部 × 小节 · 一眼识别全团薄弱位置`;
  $('stat-pieces').textContent = String(pieces.length);
  $('stat-measures').textContent = String(info.maxMeasure);
  $('stat-members').textContent = String(info.memberCount);
  void renderHeatmap($('heatmap'), title, info.maxMeasure).then((sum) => {
    $('stat-weak').textContent = sum ? String(sum.weakCount) : '—';
    $('stat-members-sub').textContent = sum ? '本曲已上报' : '等待上报';
  });
}

type ViewName = 'home' | 'practice' | 'conductor' | 'harmony' | 'profile';

function showView(view: ViewName): void {
  $('view-login').hidden = true;
  $('tour-btn').hidden = false; // 登录页收起过它
  $('view-home').hidden = view !== 'home';
  $('view-practice').hidden = view !== 'practice';
  $('view-conductor').hidden = view !== 'conductor';
  $('view-harmony').hidden = view !== 'harmony';
  $('view-profile').hidden = view !== 'profile';
  if (view !== 'practice') stop(); // 离开练习页就别继续放音频了
  if (view !== 'profile') releaseProfileAudio(); // 录音的 objectURL 几 MB 一条，走了就还回去
  if (view === 'conductor') void loadConductorPage();
  if (view === 'profile') void renderProfile(currentMember());
  if (view === 'practice') applyPendingScoreRender(); // 隐藏时排版的谱面宽度是错的
  const hash = view === 'home' ? '' : `#${view}`;
  if (location.hash !== hash) history.replaceState(null, '', location.pathname + hash);
  currentTour = view === 'practice'
    ? 'member'
    : view === 'conductor'
      ? 'conductor'
      : view === 'profile' ? 'profile' : 'home';
  endTour(false); // 换页先收掉上一页的引导，别指着已经藏起来的元素
  // 首次进这一页自动放一遍（看过就不再打扰）；等面板显示出来再量位置
  window.setTimeout(() => startTour(currentTour), 260);
}

/** 当前页面对应哪套新手引导（右下角按钮重放它） */
let currentTour = 'home';
$('tour-btn').addEventListener('click', () => startTour(currentTour, true));

$('home-student').addEventListener('click', () => showView('practice'));
$('home-conductor').addEventListener('click', () => showView('conductor'));
$('home-harmony').addEventListener('click', () => showView('harmony'));
$('home-profile').addEventListener('click', () => showView('profile'));
$('profile-back').addEventListener('click', () => showView('home'));
$('home-switch-user').addEventListener('click', () => showLogin(currentMember()));
initProfileView(currentMember);
$('harmony-back').addEventListener('click', () => showView('home'));
initHarmonyView(ctx); // 和声工坊：多轨播放器与本页共用一个 AudioContext
$('back-home').addEventListener('click', () => showView('home'));
$('side-home').addEventListener('click', () => showView('home'));
$('piece-select').addEventListener('change', refreshConductorHeatmap);
$('conductor-refresh').addEventListener('click', () => { void loadConductorPage(); });
// ── 登录闸门（没有账号体系：填个名字就进）──────────────────────────────────────
/** 登录页也是一个视图：其余视图全收起来，免得背后还在放音频。 */
function showLogin(prefill = ''): void {
  stop();
  releaseProfileAudio();
  for (const v of ['home', 'practice', 'conductor', 'harmony', 'profile']) $(`view-${v}`).hidden = true;
  $('view-login').hidden = false;
  $('tour-btn').hidden = true; // 登录页没有可引导的东西
  $('login-error').hidden = true;
  const input = $<HTMLInputElement>('login-name');
  input.value = prefill;
  endTour(false); // 别指着已经收起来的元素
  window.setTimeout(() => input.focus(), 60);
}

$('login-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $<HTMLInputElement>('login-name').value.trim();
  if (name === '') {
    $('login-error').hidden = false;
    $('login-error').textContent = '请输入名字——它用来归档你的录音与成绩。';
    return;
  }
  setMember(name);
  showView('home');
});

const HASH_VIEWS = ['#conductor', '#practice', '#harmony', '#profile'];
if (currentMember() === '') {
  showLogin(); // 首次访问：先登录，登录完落在首页
} else if (HASH_VIEWS.includes(location.hash)) {
  showView(location.hash.slice(1) as ViewName);
} else {
  // 首屏落在首页：showView 没被调用过，首次访问的引导要在这里起
  window.setTimeout(() => startTour('home'), 320);
}

// ══ 五步向导（跟练 → 练习反馈 → 专项练习 → 无引导复测 → 练习报告）══════════════
// 结构照 base44 版新 UI：每步一个面板，顶部流程条 + 底部固定行动按钮。

/** 本次跟唱留下的成绩（分步面板按需重绘要用） */
interface TakeSummary {
  rhythm: RhythmResult | null;
  within50Pct: number;
  within100Pct: number;
  /** 唱到的参考音占比：命中率只统计发声帧，必须和覆盖率一起看 */
  noteCoverage: number;
  worstMeasure: number | null;
  entriesOk: number;
  entriesTotal: number;
  missed: number;
  guideLevel: GuideLevel;
  deltaPct: number | null;
  passed: boolean;
  transposed: boolean;
  /** 逐小节分：处方结算要拿目标小节的练前/练后分 */
  measures: Record<string, number>;
  /** 处方疗效结算结果（有效/无效/保持住了）；不是处方练习则 null */
  rxOutcome: string | null;
  /** 本遍干扰声部故意唱错的小节（练完才揭晓，练的时候不能提前告诉） */
  interferenceWrongMeasures: number[];
  /** 下一步建议：换哪档引导、隔几天复习 */
  nextStep: string | null;
}
let lastTake: { frames: SessionFrame[]; summary: TakeSummary } | null = null;

const STEP_NAMES: Record<number, string> = {
  1: '跟练', 2: '练习反馈', 3: '专项练习', 4: '无引导复测', 5: '练习报告',
};
const STEP_ACTION: Record<number, string> = {
  1: '开始跟练 ›', 2: '查看专项练习 ›', 3: '开始无引导复测 ›', 4: '开始复测 ↻', 5: '再练一遍 ›',
};
let currentStep = 1;

function showStep(step: number): void {
  currentStep = step;
  for (let i = 1; i <= 5; i++) $(`pane-${i}`).hidden = i !== step;
  if (step === 1) applyPendingScoreRender();
  if (step === 2) renderFeedbackPane();
  if (step === 3) $('rx-empty').hidden = $('prescriptions').childElementCount > 0;
  if (step === 4) renderRetestPane();
  if (step === 5) { renderReportPane(); renderHistoryList(); }
  updateTaskCard();
}

function updateTaskCard(): void {
  const start = $<HTMLButtonElement>('task-start');
  if (!model) {
    $('task-title').textContent = '还没有加载曲目';
    $('task-meta').textContent = '加载《茉莉花》示例，或导入 MusicXML / 扫描纸谱';
    start.textContent = '加载《茉莉花》 ›';
  } else {
    $('task-title').textContent = model.title || '未命名曲目';
    $('task-meta').textContent =
      `${selectedPart} 声部 · 共 ${Math.max(...measureStarts.keys(), 1)} 小节`;
    start.textContent = STEP_ACTION[currentStep];
  }
  $('step-label').textContent = STEP_NAMES[currentStep];
  document.querySelectorAll<HTMLElement>('#stepper .step').forEach((el) => {
    const s = Number(el.dataset.step);
    el.classList.toggle('done', s < currentStep);
    el.classList.toggle('current', s === currentStep);
  });
}

document.querySelectorAll<HTMLButtonElement>('#stepper .step').forEach((el) => {
  el.addEventListener('click', () => showStep(Number(el.dataset.step)));
});

/** 一键开麦 + 播放（引导式主按钮：团员不用自己拼流程）。 */
async function startTake(): Promise<void> {
  if (!mic.running) await toggleMic();
  await play();
}

/**
 * 无引导复测：撤掉自己声部的引导音、回原调、回原速、清掉处方的循环区间。
 *
 * 前三件是"复测"的定义；清循环是必须的——处方练习留下的循环区间会让 tick
 * 永远回跳，复测既不会自己结束，判的还只是那几小节、还在降速档上。
 */
async function startRetest(): Promise<void> {
  const guide = $<HTMLSelectElement>('guide-level');
  guide.value = 'none';
  guide.dispatchEvent(new Event('change')); // change 链里会顺带回原调 + 重设混音
  clearLoop();
  setTempoMultiplier(1);
  // 干扰声部不能带进复测：勾选框一起取消，别让界面和实际状态对不上
  $<HTMLInputElement>('interfere-on').checked = false;
  applyInterferenceToggle();
  activeRaisePart = null;
  applyMixerDefaults();
  engine.seekToBeat(0); // 复测唱整首，不接在处方停下的那一小节
  showStep(1); // 复测也要看着谱子唱
  await startTake();
}

$('task-start').addEventListener('click', () => {
  void (async () => {
    if (!model) {
      $('sample-btn').click();
      return;
    }
    if (currentStep === 1) { await startTake(); return; }
    if (currentStep === 4) { await startRetest(); return; }
    showStep(currentStep === 5 ? 1 : currentStep + 1);
  })();
});

// ── 第 2 步：练习反馈（五维指标卡 + 钢琴卷帘）──────────────────────────────────
function scoreColor(pct: number): string {
  if (pct >= 85) return 'var(--green)';
  if (pct >= 70) return 'var(--brass)';
  if (pct >= 55) return 'var(--warning)';
  return 'var(--vermilion)';
}

/** 分数圆环（照 base44 版 ScoreRing）。 */
function scoreRing(pct: number, size = 100, sub = ''): HTMLElement {
  const NS = 'http://www.w3.org/2000/svg';
  const strokeW = 7;
  const r = (size - strokeW * 2) / 2;
  const circ = 2 * Math.PI * r;
  const wrap = document.createElement('div');
  wrap.className = 'ring';
  wrap.style.width = `${size}px`;
  wrap.style.height = `${size}px`;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  for (const kind of ['ring-track', 'ring-val'] as const) {
    const c = document.createElementNS(NS, 'circle');
    c.setAttribute('cx', String(size / 2));
    c.setAttribute('cy', String(size / 2));
    c.setAttribute('r', String(r));
    c.setAttribute('fill', 'none');
    c.setAttribute('stroke-width', String(strokeW));
    c.setAttribute('class', kind);
    if (kind === 'ring-val') {
      c.setAttribute('stroke-linecap', 'round');
      c.setAttribute('stroke-dasharray', String(circ));
      c.setAttribute('stroke-dashoffset', String(circ - (Math.min(100, Math.max(0, pct)) / 100) * circ));
      c.style.stroke = scoreColor(pct);
    }
    svg.append(c);
  }
  const text = document.createElement('div');
  text.className = 'ring-text';
  const num = document.createElement('span');
  num.className = 'ring-num';
  num.textContent = pct.toFixed(0);
  num.style.color = scoreColor(pct);
  text.append(num);
  if (sub) {
    const s = document.createElement('span');
    s.className = 'ring-sub';
    s.textContent = sub;
    text.append(s);
  }
  wrap.append(svg, text);
  return wrap;
}

function metricCard(label: string, value: string, unit: string, sub: string, color?: string): HTMLElement {
  const card = document.createElement('div');
  card.className = 'metric-card';
  const l = document.createElement('span');
  l.className = 'mc-label';
  l.textContent = label;
  const v = document.createElement('span');
  v.className = 'mc-value';
  v.textContent = value;
  if (color) v.style.color = color;
  if (unit) {
    const u = document.createElement('small');
    u.textContent = unit;
    v.append(u);
  }
  const s = document.createElement('span');
  s.className = 'mc-sub';
  s.textContent = sub;
  card.append(l, v, s);
  // 小 ⓘ：解释这个指标量的是什么。用原生 details，手机点、键盘 Tab 都能开
  const help = METRIC_HELP[label];
  if (help) {
    const box = document.createElement('details');
    box.className = 'mc-help';
    const summary = document.createElement('summary');
    summary.textContent = 'ⓘ';
    summary.title = `${label}是怎么算的`;
    summary.setAttribute('aria-label', `${label}的说明`);
    const text = document.createElement('p');
    text.textContent = help;
    box.append(summary, text);
    card.append(box);
  }
  return card;
}

function renderFeedbackPane(): void {
  const grid = $('metric-grid');
  grid.innerHTML = '';
  $('review-empty').hidden = lastTake !== null;
  if (!lastTake) return;
  const s = lastTake.summary;
  // 画布必须在面板可见时才量得到宽度——每次进入本步重绘一次
  renderReview($<HTMLCanvasElement>('review-canvas'), lastTake.frames, sungNotes());

  const wide = document.createElement('div');
  wide.className = 'metric-card wide';
  wide.append(scoreRing(s.within50Pct, 104, '音准命中'));
  const body = document.createElement('div');
  body.className = 'mc-body';
  const title = document.createElement('div');
  title.className = 'mc-title';
  title.textContent = `${GUIDE_CN[s.guideLevel]}档 · 命中 ${s.within50Pct.toFixed(0)}%`;
  const desc = document.createElement('p');
  desc.textContent = `判定口径 ${SCORING_VERSION}：每帧音高与参考音相差 ≤${SCORING.pitch.greenCents} 音分算命中，`
    + `进入判定窗口 ±${SCORING.entry.toleranceMs}ms，无引导通过线 ${SCORING.retest.passPct}%。`
    + '全部定义统一取自评分字典——实时提示、复盘、处方、复测同一口径。判分与处方由本地规则给出，AI 只负责解释与鼓励。';
  body.append(title, desc);
  // 严/宽两把尺子的差距 → 一句结论（宽口径本身不出数字，见 pitchGapVerdict）
  const gap = pitchGapVerdict(s.within50Pct, s.within100Pct);
  if (gap) {
    const chip = document.createElement('span');
    chip.className = `chip ${gap.tone}`;
    chip.textContent = gap.text;
    body.append(chip);
  }
  if (s.worstMeasure !== null) {
    const chip = document.createElement('span');
    chip.className = 'chip bad';
    chip.textContent = `最薄弱：第 ${s.worstMeasure} 小节`;
    body.append(chip);
  }
  if (s.missed > 0) {
    const chip = document.createElement('span');
    chip.className = 'chip warn';
    chip.textContent = `漏唱 ${s.missed} 处`;
    body.append(chip);
  }
  if (s.deltaPct !== null) {
    const chip = document.createElement('span');
    chip.className = s.deltaPct >= 0 ? 'chip good' : 'chip bad';
    chip.textContent = `较上次 ${s.deltaPct >= 0 ? '+' : ''}${s.deltaPct.toFixed(0)}%`;
    body.append(chip);
  }
  if (s.transposed) {
    const chip = document.createElement('span');
    chip.className = 'chip warn';
    chip.textContent = '移调过渡（不计入历史）';
    body.append(chip);
  }
  // 处方疗效结算 + 下一步（引导渐撤/复习间隔）——练完到底有没有用、接下来怎么练
  if (s.rxOutcome) {
    const p = document.createElement('p');
    p.className = 'rx-effect';
    p.textContent = `📈 ${s.rxOutcome}`;
    body.append(p);
  }
  if (s.nextStep) {
    const p = document.createElement('p');
    p.className = 'rx-next';
    p.textContent = `🎯 ${s.nextStep}`;
    body.append(p);
  }
  wide.append(body);
  grid.append(wide);

  const entryPct = s.entriesTotal > 0 ? (s.entriesOk / s.entriesTotal) * 100 : null;
  grid.append(
    // 命中率只算发声帧，所以脚注挂上覆盖率——少唱几个音不该看起来更准
    metricCard('音准', s.within50Pct.toFixed(0), '%',
      `≤50 音分 · 唱到 ${Math.round(s.noteCoverage * 100)}% 的音`, scoreColor(s.within50Pct)),
    entryPct === null
      ? metricCard('起唱准时率', '—', '', '本次未检测到进入点')
      : metricCard('起唱准时率', entryPct.toFixed(0), '%', `${s.entriesOk}/${s.entriesTotal} 准确`, scoreColor(entryPct)),
    metricCard('漏唱次数', String(s.missed), '', s.missed === 0 ? '没有漏唱' : '窗口内没唱出目标音',
      s.missed === 0 ? 'var(--green)' : 'var(--vermilion)'),
  );

  // 节奏维度（声学起音）：合成帧调试/证据不足时诚实缺席
  const r = s.rhythm;
  if (r && r.rhythmScore !== null) {
    grid.append(
      metricCard('节奏', String(r.rhythmScore), '', `起音均差 ${r.avgAbsOnsetErrorMs}ms · 覆盖 ${Math.round(r.coverage * 100)}%`, scoreColor(r.rhythmScore)),
      metricCard('时值', String(r.durationScore), '', r.durationShortCount > 0 ? `${r.durationShortCount} 个音收得偏早` : '时值保持完整', scoreColor(r.durationScore)),
      metricCard('节奏稳定度', String(r.stabilityScore), '',
        r.issues.some((i) => i.type === 'rushing' || i.type === 'dragging')
          ? '有乐句越唱越赶/拖' : '乐句内不赶不拖',
        scoreColor(r.stabilityScore)),
    );
    if (r.issues.length > 0) {
      const issueCard = document.createElement('div');
      issueCard.className = 'metric-card wide';
      const body = document.createElement('div');
      body.className = 'mc-body';
      const title = document.createElement('div');
      title.className = 'mc-title';
      title.textContent = '节奏细节';
      body.append(title);
      for (const issue of r.issues.slice(0, 3)) {
        const line = document.createElement('p');
        line.textContent = `· ${issue.message}`;
        body.append(line);
      }
      issueCard.append(body);
      grid.append(issueCard);
    }
  } else if (r) {
    grid.append(metricCard('节奏', '—', '', '起音检测不足，本次不评', 'var(--muted-fg)'));
  }
}

// ── 第 4 步：无引导复测 ───────────────────────────────────────────────────────
function checkRow(pass: boolean | null, label: string, value: string, limit: string): HTMLElement {
  const row = document.createElement('div');
  row.className = 'check-row';
  const mark = document.createElement('span');
  mark.className = pass === null ? 'ck' : pass ? 'ck pass' : 'ck fail';
  mark.textContent = pass === null ? '·' : pass ? '✓' : '!';
  const l = document.createElement('span');
  l.className = 'ck-label';
  l.textContent = label;
  const v = document.createElement('span');
  v.className = 'ck-value';
  v.textContent = value;
  const lim = document.createElement('span');
  lim.className = 'ck-limit';
  lim.textContent = limit;
  row.append(mark, l, v, lim);
  return row;
}

function renderRetestPane(): void {
  const box = $('retest-panel');
  box.innerHTML = '';
  const s = lastTake?.summary ?? null;

  const head = document.createElement('div');
  head.className = 'retest-head';
  head.append(scoreRing(s?.within50Pct ?? 0, 96,
    s === null ? '暂无' : s.guideLevel === 'none' ? (s.passed ? '通过' : '未通过') : '待复测'));
  const verdict = document.createElement('div');
  verdict.className = 'retest-verdict';
  const title = document.createElement('b');
  const desc = document.createElement('p');
  if (s === null) {
    title.textContent = '还没有可复测的成绩';
    desc.textContent = '先回到「跟练」唱一遍，系统会按判定结论开出专项练习；练完再来这里撤掉引导音验证。';
  } else if (s.guideLevel === 'none') {
    title.textContent = `无引导复测：${s.passed ? '✅ 通过' : '❌ 未通过'}`;
    desc.textContent = s.passed
      ? '撤掉引导音后仍然唱得住——这一声部可以独立了。'
      : `无引导下命中 ${s.within50Pct.toFixed(0)}%，还没到 ${RETEST_PASS_PCT}% 的通过线。`
        + '回「专项练习」把薄弱小节再刷一遍，然后再测。';
  } else {
    title.textContent = '尚未进行无引导复测';
    desc.textContent = `上一遍是${GUIDE_CN[s.guideLevel]}档、命中 ${s.within50Pct.toFixed(0)}%。`
      + '点下面的按钮会自动切到无引导档并回到原调，再唱一遍验证独立性。';
  }
  verdict.append(title, desc);
  head.append(verdict);
  box.append(head);

  box.append(
    checkRow(s !== null && s.passed, '音准命中率（≤50 音分）',
      s ? `${s.within50Pct.toFixed(0)}%` : '—', `/ ${RETEST_PASS_PCT}%`),
    checkRow(s !== null && s.guideLevel === 'none', '引导档',
      s ? GUIDE_CN[s.guideLevel] : '—', '/ 无引导'),
    checkRow(s !== null && !s.transposed, '调性', s === null ? '—' : s.transposed ? '移调中' : '原调', '/ 原调'),
    checkRow(s !== null && s.missed === 0, '漏唱', s ? `${s.missed} 处` : '—', '/ 0 处'),
  );

  const btn = document.createElement('button');
  btn.className = 'primary full-btn';
  btn.textContent = '开始无引导复测 ↻';
  btn.addEventListener('click', () => { void startRetest(); });
  box.append(btn);
}

// ── 第 5 步：练习报告 ─────────────────────────────────────────────────────────
/** 报告页的统计卡（照 part-mate-flow 的 StatCard：色调标签 + 大数字 + 缺席说明）。 */
function reportStat(label: string, value: number | null, tint: string, absent = '本次未检出'): HTMLElement {
  const card = document.createElement('div');
  card.className = 'rp-stat';
  const head = document.createElement('div');
  head.className = 'rp-stat-label';
  head.style.color = tint;
  head.textContent = label;
  const num = document.createElement('div');
  num.className = 'rp-stat-value';
  num.textContent = value === null ? '—' : `${Math.round(value)}%`;
  if (value !== null) num.style.color = scoreColor(value);
  card.append(head, num);
  if (value === null) {
    const note = document.createElement('p');
    note.className = 'rp-stat-absent';
    note.textContent = absent;
    card.append(note);
  }
  return card;
}

/** 逐小节命中率柱状图（纯 DOM，不引图表库；配色按 70/40 分档，与热力图同口径）。 */
function measureBars(measures: Record<string, number>): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'rp-bars';
  const entries = Object.entries(measures)
    .map(([m, v]) => [Number(m), v] as const)
    .filter(([m, v]) => Number.isFinite(m) && Number.isFinite(v))
    .sort((a, b) => a[0] - b[0]);
  for (const [measure, score] of entries) {
    const col = document.createElement('div');
    col.className = 'rp-bar';
    col.title = `第 ${measure} 小节：${score}%`;
    const fill = document.createElement('i');
    fill.style.height = `${Math.max(2, score)}%`;
    fill.style.background = score >= 70 ? 'var(--green)' : score >= 40 ? 'var(--brass)' : 'var(--vermilion)';
    const tick = document.createElement('span');
    tick.textContent = String(measure);
    col.append(fill, tick);
    wrap.append(col);
  }
  return wrap;
}

function renderReportPane(): void {
  const box = $('report-head');
  box.innerHTML = '';
  const s = lastTake?.summary ?? null;

  // 眉标 + 大标题（他那版的排版：小字号大写眉标压在标题上方）
  const kicker = document.createElement('p');
  kicker.className = 'rp-kicker';
  kicker.textContent = '练习评估报告';
  const h2 = document.createElement('h2');
  h2.className = 'rp-title';
  box.append(kicker, h2);

  if (s === null) {
    h2.textContent = '还没有练习数据';
    const lead = document.createElement('p');
    lead.className = 'rp-lead';
    lead.textContent = '回到「跟练」完整唱一遍，这里会出现本次成绩、逐小节命中率与历史对比。';
    box.append(lead);
    return;
  }

  h2.append(`《${model?.title || '未命名'}》`);
  const sub = document.createElement('span');
  sub.textContent = ` · ${selectedPart} · ${GUIDE_CN[s.guideLevel]}档`;
  h2.append(sub);

  // 三张统计卡：音准 / 起唱准时率 / 节奏（没检出就诚实留白）
  const entryPct = s.entriesTotal > 0 ? (s.entriesOk / s.entriesTotal) * 100 : null;
  const grid = document.createElement('div');
  grid.className = 'rp-stats';
  grid.append(
    reportStat('音准命中', s.within50Pct, 'var(--accent)'),
    reportStat('起唱准时率', entryPct, 'var(--brass-deep)', '本次没有休止后进入点'),
    reportStat('节奏', s.rhythm?.rhythmScore ?? null, 'var(--green)', '起音检测证据不足'),
  );
  box.append(grid);

  // 复测结论 / 与上次的差
  const chips = document.createElement('div');
  chips.className = 'rp-chips';
  if (s.guideLevel === 'none') {
    const v = document.createElement('span');
    v.className = `chip ${s.passed ? 'good' : 'bad'}`;
    v.textContent = s.passed ? '无引导复测已通过' : `无引导复测未通过（通过线 ${RETEST_PASS_PCT}%）`;
    chips.append(v);
  }
  if (s.deltaPct !== null) {
    const d = document.createElement('span');
    d.className = `chip ${s.deltaPct >= 0 ? 'good' : 'bad'}`;
    d.textContent = `较上次 ${s.deltaPct >= 0 ? '+' : ''}${s.deltaPct.toFixed(0)}%`;
    chips.append(d);
  }
  if (s.missed > 0) {
    const m = document.createElement('span');
    m.className = 'chip warn';
    m.textContent = `漏唱 ${s.missed} 处`;
    chips.append(m);
  }
  if (chips.childElementCount > 0) box.append(chips);

  // 逐小节命中率
  const measured = Object.keys(s.measures).length > 0;
  if (measured) {
    const panel = document.createElement('div');
    panel.className = 'rp-panel';
    const h3 = document.createElement('h3');
    h3.textContent = '各小节音准命中率';
    panel.append(h3, measureBars(s.measures));
    const weak = Object.entries(s.measures)
      .filter(([, v]) => v < 70)
      .map(([m]) => Number(m))
      .sort((a, b) => a - b);
    const foot = document.createElement('p');
    foot.className = 'rp-foot';
    foot.textContent = weak.length > 0
      ? `建议重点回练：${weak.map((m) => `第${m}小节`).join('、')}`
      : '这一遍没有明显薄弱的小节。';
    panel.append(foot);
    box.append(panel);
  }

  // 干扰声部揭晓：练的时候不能提前说，练完必须说——否则不知道自己是不是被带跑了
  if (s.interferenceWrongMeasures.length > 0) {
    const panel = document.createElement('div');
    panel.className = 'rp-panel accent';
    const h3 = document.createElement('h3');
    h3.textContent = '⚡ 干扰声部揭晓';
    const p = document.createElement('p');
    p.textContent = `本次干扰声部在 ${s.interferenceWrongMeasures.map((m) => `第${m}小节`).join('、')} 故意唱错了音。`
      + '对照上面的逐小节命中率看看——那几小节你是顶住了，还是跟着它跑了？';
    panel.append(h3, p);
    box.append(panel);
  }

  // 下一步（引导渐撤 + 复习间隔）
  if (s.nextStep) {
    const p = document.createElement('p');
    p.className = 'rp-next';
    p.textContent = `🎯 ${s.nextStep}`;
    box.append(p);
  }
}

showStep(1);

// ── 延迟校准 ──────────────────────────────────────────────────────────────────
function showCalibStatus(): void {
  const ms = loadCalibLatencyMs();
  $('calib-status').textContent = ms > 0 ? `已校准：${ms}ms` : '未校准';
}
showCalibStatus();

$('calib-btn').addEventListener('click', () => {
  const btn = $<HTMLButtonElement>('calib-btn');
  btn.disabled = true;
  stop();
  stopMic();
  $('calib-status').textContent = '校准中…戴耳机，跟着咔哒声拍手（共 8 下）';
  void runClapCalibration(ctx, (text) => { $('calib-status').textContent = text; })
    .then((ms) => { $('calib-status').textContent = `完成！本设备延迟约 ${ms}ms，已保存`; })
    .catch((err: unknown) => { $('calib-status').textContent = `校准失败：${err instanceof Error ? err.message : err}`; })
    .finally(() => { btn.disabled = false; });
});
