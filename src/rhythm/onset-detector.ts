/**
 * 声学起音检测 + 单调 DP 匹配。移植自 part-mate-flow 的 OnsetDetector V2，
 * 阈值收进评分字典。
 *
 * 三路候选：能量上升（rmsRise）/ 谱通量峰（fluxPeak）/ 音高变化（pitch）。
 * 声学候选刻意不看音高对错——唱错音高但时机对，起音仍然成立（音准归音准管）。
 * 匹配用单调 DP：时间严格递增、一个候选最多用一次、跳过参考音付固定代价，
 * Pareto 剪枝保状态数可控。杜绝贪心匹配的时间回退与重复占用。
 */
import { SCORING } from '../scoring/dictionary';
import type { ReferenceNoteEvent, RhythmScoreModel } from './score-events';

/** 声学特征帧（FeatureExtractor 产出，~23ms 一帧，t 与音高帧同域） */
export interface FeatureFrame {
  t: number;
  rms: number;
  spectralFlux: number;
  spectralFlatness: number;
  zcr: number;
}

/** 起音匹配用的音高帧（由 SessionFrame 降维而来） */
export interface OnsetPitchFrame {
  t: number;
  midi: number;
  voiced: boolean;
}

export interface MatchedNoteEvent {
  ref: ReferenceNoteEvent;
  actualOnsetMs: number | null;
  actualOffsetMs: number | null;
  deltaMs: number | null;
  /** 实际时长 / 期望时长；测不到收音为 null */
  ratio: number | null;
  status: 'matched' | 'missed' | 'unjudgeable';
  matchConfidence?: number;
}

interface Candidate {
  timeMs: number;
  score: number;
}

interface DpState {
  lastTimeMs: number;
  cost: number;
  prev: DpState | null;
  refIdx: number;
  choice: number;
}

const R = SCORING.rhythm;

export function matchOnsets(
  model: RhythmScoreModel,
  frames: FeatureFrame[],
  pitchFrames: OnsetPitchFrame[],
): MatchedNoteEvent[] {
  const refs = model.events.filter((e) => e.confidencePolicy === 'normal');

  const candidatePools = refs.map((ref) => collectCandidates(frames, pitchFrames, ref));

  // 单调 DP（Pareto 剪枝）
  let states: DpState[] = [{ lastTimeMs: -Infinity, cost: 0, prev: null, refIdx: -1, choice: -1 }];
  for (let i = 0; i < refs.length; i++) {
    const pool = candidatePools[i];
    const next: DpState[] = [];
    for (const s of states) {
      next.push({ lastTimeMs: s.lastTimeMs, cost: s.cost + R.missedPenalty, prev: s, refIdx: i, choice: -1 });
    }
    for (let cIdx = 0; cIdx < pool.length; cIdx++) {
      const c = pool[cIdx];
      for (const s of states) {
        if (c.timeMs > s.lastTimeMs) {
          next.push({ lastTimeMs: c.timeMs, cost: s.cost + (1 - c.score) * 100, prev: s, refIdx: i, choice: cIdx });
        }
      }
    }
    states = pruneStates(next);
  }

  let best = states[0];
  for (const s of states) if (s.cost < best.cost) best = s;

  const assignments = new Array<number | null>(refs.length).fill(null);
  for (let cur: DpState | null = best; cur && cur.refIdx >= 0; cur = cur.prev) {
    if (cur.choice >= 0) assignments[cur.refIdx] = cur.choice;
  }

  const results: MatchedNoteEvent[] = [];
  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i];
    const cIdx = assignments[i];
    if (cIdx === null) {
      results.push({ ref, actualOnsetMs: null, actualOffsetMs: null, deltaMs: null, ratio: null, status: 'missed' });
      continue;
    }
    const c = candidatePools[i][cIdx];
    const actualOnsetMs = c.timeMs;
    const startIdx = frames.findIndex((f) => f.t >= actualOnsetMs - 12);
    const offsetIdx = findOffset(frames, startIdx, ref);
    const actualOffsetMs = offsetIdx >= 0 ? frames[offsetIdx].t : null;
    results.push({
      ref,
      actualOnsetMs,
      actualOffsetMs,
      deltaMs: actualOnsetMs - ref.expectedOnsetMs,
      ratio: actualOffsetMs !== null ? (actualOffsetMs - actualOnsetMs) / ref.expectedDurationMs : null,
      status: 'matched',
      matchConfidence: c.score,
    });
  }
  return results;
}

function collectCandidates(
  frames: FeatureFrame[],
  pitchFrames: OnsetPitchFrame[],
  ref: ReferenceNoteEvent,
): Candidate[] {
  const winStart = ref.expectedOnsetMs - R.matchWindowMs;
  const winEnd = ref.expectedOnsetMs + R.matchWindowMs;
  const candidates: Candidate[] = [];

  for (let i = 0; i < frames.length - 1; i++) {
    const f = frames[i];
    if (f.t < winStart || f.t > winEnd) continue;
    const prev = frames[i - 1] as FeatureFrame | undefined;
    const prev2 = frames[i - 2] as FeatureFrame | undefined;
    // 曲首边界：预备拍期间不出帧，第一个音没有"之前的静默"可对比——
    // 头两帧只要能量过阈值就算候选（否则曲首起音永远测不到）
    const rmsRise = f.rms > R.minRmsForOnset
      && (prev === undefined || prev.rms < f.rms * 0.6)
      && (prev2 === undefined || prev2.rms < f.rms * 0.7);
    const fluxPeak = prev !== undefined
      && f.spectralFlux > prev.spectralFlux * 1.5 && f.spectralFlux > 0.02;
    if (rmsRise || fluxPeak) {
      candidates.push({ timeMs: f.t, score: candidateScore(f.t, ref.expectedOnsetMs, rmsRise ? 'rms' : 'flux') });
    }
  }

  if (!ref.isRepeatedPitch) {
    for (let i = 1; i < pitchFrames.length; i++) {
      const pf = pitchFrames[i];
      if (pf.t < winStart || pf.t > winEnd) continue;
      const prev = pitchFrames[i - 1];
      if (pf.voiced && Math.abs(pf.midi - ref.midi) <= 1.5
        && (!prev.voiced || Math.abs(prev.midi - ref.midi) > 2)) {
        candidates.push({ timeMs: pf.t, score: candidateScore(pf.t, ref.expectedOnsetMs, 'pitch') });
      }
    }
  }
  return candidates;
}

/** 候选分 ∈ [0,1]：到参考时刻的距离 + 信号可信度加权 */
function candidateScore(timeMs: number, expectedMs: number, signal: 'pitch' | 'rms' | 'flux'): number {
  const distanceScore = Math.max(0, 1 - Math.abs(timeMs - expectedMs) / R.matchWindowMs);
  const signalScore = signal === 'pitch' ? 1.0 : signal === 'rms' ? 0.85 : 0.7;
  return Math.max(0, Math.min(1, 0.6 * distanceScore + 0.4 * signalScore));
}

/** Pareto 剪枝：按 cost 升序，只留 lastTimeMs 严格递减的前沿。 */
function pruneStates(states: DpState[]): DpState[] {
  states.sort((a, b) => a.cost - b.cost || a.lastTimeMs - b.lastTimeMs);
  const pruned: DpState[] = [];
  let minTime = Infinity;
  for (const s of states) {
    if (s.lastTimeMs < minTime) {
      pruned.push(s);
      minTime = s.lastTimeMs;
    }
  }
  return pruned;
}

/** 收音时刻：能量落回底噪，或超出期望时长 200ms。 */
function findOffset(frames: FeatureFrame[], startIdx: number, ref: ReferenceNoteEvent): number {
  if (startIdx < 0) return -1;
  for (let i = startIdx + 1; i < frames.length; i++) {
    if (frames[i].rms < R.minRmsForOnset * 0.4) return i;
    if (frames[i].t > ref.expectedOnsetMs + ref.expectedDurationMs + 200) return i;
  }
  return -1;
}
