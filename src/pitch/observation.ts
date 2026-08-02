/**
 * 观察层：介于「4000 帧原始数据」与「几个标量结论」之间的中间粒度摘要，
 * 专供 LLM 看「形态」——趋势、反复出现的位置、难以阈值化的模式。
 *
 * 判定仍然全部由规则完成（本文件不产生任何判定）；这里只是把已经算出来的
 * 逐帧偏差压缩成几百 token 的乐句/音符序列，让 LLM 有原料可看。
 *
 * 体量：真实曲目约 20–40 个乐句 → 约 400–800 token，比只发标量多几毛钱。
 */
import type { NoteModel } from '../vendor/sing-attune/score-model';
import type { SessionFrame } from '../vendor/sing-attune/session-recording';
import { segmentPhrases } from '../vendor/sing-attune/phrase-summary';
import { midiToNoteName } from '../vendor/sing-attune/note-name';

const CONF_MIN = 0.55;
const MIN_FRAMES = 3;
/** 逐音符明细只给最差的几个乐句，控制 token */
const DETAIL_PHRASES = 3;

export interface PhraseObservation {
  id: number;
  fromMeasure: number;
  toMeasure: number;
  /** 偏差 ≤50 音分的帧占比 */
  hitPct: number;
  /** 平均偏差音分（正=偏高，负=偏低） */
  meanCents: number;
  /** 后半段 − 前半段（负=乐句内越唱越低） */
  trendCents: number;
  /** 该乐句最高音 */
  peakNote: string;
}

export interface NoteObservation {
  measure: number;
  expected: string;
  meanCents: number;
}

export interface Observation {
  phrases: PhraseObservation[];
  /** 最差乐句的逐音符明细 */
  detail: Array<{ phraseId: number; notes: NoteObservation[] }>;
}

function stats(frames: SessionFrame[]): { n: number; mean: number; hit: number } {
  const usable = frames.filter(
    (f) => f.conf >= CONF_MIN && f.midi !== null && f.expected_midi !== null,
  );
  if (usable.length === 0) return { n: 0, mean: 0, hit: 0 };
  const devs = usable.map((f) => ((f.midi as number) - (f.expected_midi as number)) * 100);
  return {
    n: usable.length,
    mean: devs.reduce((a, b) => a + b, 0) / devs.length,
    hit: devs.filter((d) => Math.abs(d) <= 50).length / devs.length,
  };
}

export function buildObservation(frames: SessionFrame[], ownNotes: NoteModel[]): Observation {
  const phrases: PhraseObservation[] = [];
  const perPhraseNotes = new Map<number, NoteModel[]>();

  for (const phrase of segmentPhrases(ownNotes)) {
    const inPhrase = frames.filter((f) => f.beat >= phrase.startBeat && f.beat < phrase.endBeat);
    const all = stats(inPhrase);
    if (all.n < MIN_FRAMES) continue;

    const mid = (phrase.startBeat + phrase.endBeat) / 2;
    const first = stats(inPhrase.filter((f) => f.beat < mid));
    const second = stats(inPhrase.filter((f) => f.beat >= mid));
    const trend = first.n >= MIN_FRAMES && second.n >= MIN_FRAMES ? second.mean - first.mean : 0;

    phrases.push({
      id: phrase.id,
      fromMeasure: phrase.notes[0].measure,
      toMeasure: phrase.notes[phrase.notes.length - 1].measure,
      hitPct: Math.round(all.hit * 100),
      meanCents: Math.round(all.mean),
      trendCents: Math.round(trend),
      peakNote: midiToNoteName(Math.max(...phrase.notes.map((n) => n.midi))),
    });
    perPhraseNotes.set(phrase.id, phrase.notes);
  }

  // 逐音符明细只给命中率最低的几个乐句
  const detail = [...phrases]
    .sort((a, b) => a.hitPct - b.hitPct)
    .slice(0, DETAIL_PHRASES)
    .filter((p) => p.hitPct < 100)
    .map((p) => ({
      phraseId: p.id,
      notes: (perPhraseNotes.get(p.id) ?? []).map((n) => {
        const s = stats(frames.filter(
          (f) => f.beat >= n.beat_start && f.beat < n.beat_start + n.duration,
        ));
        return {
          measure: n.measure,
          expected: midiToNoteName(n.midi),
          meanCents: s.n >= MIN_FRAMES ? Math.round(s.mean) : Number.NaN,
        };
      }).filter((n) => Number.isFinite(n.meanCents)),
    }))
    .filter((d) => d.notes.length > 0);

  return { phrases, detail };
}
