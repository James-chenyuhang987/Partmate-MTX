/**
 * DemoTrack — 范唱音频轨：加载、DTW 对齐到谱面、按 beat 播放/定位。
 *
 * 播放用 <audio> 元素（playbackRate 变速不变调、currentTime 可随意 seek），
 * 对齐用 decodeAudioData 拿到样本后离线计算（chroma + DTW）。
 * offsetS 为手动微调：正值 = 音频整体比对齐结果晚。
 */
import type { NoteModel, ScoreModel } from '../vendor/sing-attune/score-model';
import { audioChroma, scoreChroma, CHROMA_HOP_S } from './chroma';
import { dtwPath, buildBeatTimeMap, beatAtTime, timeAtBeat, type BeatTimeMap } from './dtw';

export class DemoTrack {
  readonly audio = new Audio();
  private map: BeatTimeMap | null = null;
  /** 手动微调（秒），加在对齐结果之上 */
  offsetS = 0;

  get aligned(): boolean {
    return this.map !== null;
  }

  async load(file: File): Promise<void> {
    this.map = null;
    this.audio.src = URL.createObjectURL(file);
    this.audio.preservesPitch = true;
  }

  /** 对齐（主线程重计算，1 分钟音频约 1–3 秒）。 */
  async align(file: File, model: ScoreModel, notes: NoteModel[], ctx: AudioContext): Promise<void> {
    const buf = await ctx.decodeAudioData(await file.arrayBuffer());
    const mono = buf.getChannelData(0);
    const aFrames = audioChroma(mono, buf.sampleRate);
    const s = scoreChroma(notes, model.tempo_marks, model.total_beats);
    const path = dtwPath(aFrames, s.frames);
    this.map = buildBeatTimeMap(path, s.beatOfFrame, CHROMA_HOP_S);
    if (this.map.timesS.length < 4) {
      this.map = null;
      throw new Error('对齐失败：音频与谱面差异过大（确认是同一首曲子？）');
    }
  }

  timeAtBeat(beat: number): number {
    return (this.map ? timeAtBeat(this.map, beat) : 0) + this.offsetS;
  }

  beatAtTime(timeS: number): number {
    return this.map ? beatAtTime(this.map, timeS - this.offsetS) : 0;
  }

  get currentBeat(): number {
    return this.beatAtTime(this.audio.currentTime);
  }

  get playing(): boolean {
    return !this.audio.paused && !this.audio.ended;
  }

  play(fromBeat: number, rate: number): void {
    this.audio.currentTime = Math.max(0, this.timeAtBeat(fromBeat));
    this.audio.playbackRate = rate;
    void this.audio.play();
  }

  seekToBeat(beat: number): void {
    this.audio.currentTime = Math.max(0, this.timeAtBeat(beat));
  }

  pause(): void {
    this.audio.pause();
  }

  stop(): void {
    this.audio.pause();
    this.audio.currentTime = 0;
  }
}
