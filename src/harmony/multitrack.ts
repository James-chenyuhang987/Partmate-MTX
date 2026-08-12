/**
 * 多轨同步播放器（和声工坊用）。
 *
 * harmony pipeline 产出的是同长度的多条音轨（主唱 / H1 / H2 / H3 / BGV 总线 / MIX），
 * 听和声必须能逐轨开关、逐轨调音量，而且**多轨之间不能有可听的漂移**——
 * 三度叠上去差 20ms 就糊成一片。
 *
 * 所以不用多个 <audio> 元素各自 play()（那种做法起播时刻各不相同、暂停恢复还会
 * 越走越偏），而是同一个 AudioContext 下、所有 BufferSource 用同一个
 * `startAt` 时刻调 start()——采样级对齐，暂停恢复也重新按同一时刻起。
 */

export interface TrackSpec {
  id: string;
  label: string;
  url: string;
  /** 初始音量 0–1 */
  gain?: number;
}

export interface TrackState {
  id: string;
  label: string;
  gain: number;
  muted: boolean;
  soloed: boolean;
  /** 解码完成才可播 */
  ready: boolean;
}

/**
 * 实际生效的增益：有任何轨在独听时，非独听轨一律静音。
 *
 * 抽成纯函数是因为 mute/solo 的交互最容易写错（独听时还去看别人的 mute，
 * 或者独听自己却被自己的 mute 挡住）。这里的口径：solo 优先于 mute。
 */
export function resolveGain(track: TrackState, anySoloed: boolean): number {
  if (anySoloed) return track.soloed ? track.gain : 0;
  return track.muted ? 0 : track.gain;
}

export class MultiTrackPlayer {
  private readonly buffers = new Map<string, AudioBuffer>();
  private readonly gains = new Map<string, GainNode>();
  private sources: AudioBufferSourceNode[] = [];
  private tracks: TrackState[] = [];
  private startedAt = 0;      // ctx.currentTime，本次起播时刻
  private offset = 0;         // 起播时的曲内位置（秒）
  private playing = false;

  constructor(
    private readonly ctx: AudioContext,
    private readonly onChange: () => void,
  ) {}

  get list(): TrackState[] {
    return this.tracks;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  /** 全部音轨的最长时长（秒）；未加载为 0 */
  get duration(): number {
    let max = 0;
    for (const b of this.buffers.values()) max = Math.max(max, b.duration);
    return max;
  }

  /** 当前播放位置（秒） */
  get position(): number {
    if (!this.playing) return this.offset;
    return Math.min(this.duration, this.offset + (this.ctx.currentTime - this.startedAt));
  }

  /**
   * 下载并解码所有音轨。逐条上报进度，失败的轨标记不可用但不拖垮其他轨
   * （某一条渲染失败时，剩下的仍然能听）。
   */
  async load(specs: TrackSpec[], onProgress?: (done: number, total: number) => void): Promise<void> {
    this.stop();
    this.buffers.clear();
    this.gains.clear();
    this.tracks = specs.map((s) => ({
      id: s.id,
      label: s.label,
      gain: s.gain ?? 0.8,
      muted: false,
      soloed: false,
      ready: false,
    }));
    let done = 0;
    for (const spec of specs) {
      try {
        const res = await fetch(spec.url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = await this.ctx.decodeAudioData(await res.arrayBuffer());
        this.buffers.set(spec.id, buf);
        const t = this.tracks.find((x) => x.id === spec.id);
        if (t) t.ready = true;
      } catch (err) {
        console.warn(`[multitrack] ${spec.id} 加载失败`, err);
      }
      done += 1;
      onProgress?.(done, specs.length);
      this.onChange();
    }
  }

  setGain(id: string, gain: number): void {
    const t = this.tracks.find((x) => x.id === id);
    if (!t) return;
    t.gain = Math.max(0, Math.min(1, gain));
    this.applyGains();
    this.onChange();
  }

  toggleMute(id: string): void {
    const t = this.tracks.find((x) => x.id === id);
    if (!t) return;
    t.muted = !t.muted;
    this.applyGains();
    this.onChange();
  }

  toggleSolo(id: string): void {
    const t = this.tracks.find((x) => x.id === id);
    if (!t) return;
    t.soloed = !t.soloed;
    this.applyGains();
    this.onChange();
  }

  private applyGains(): void {
    const anySoloed = this.tracks.some((t) => t.soloed);
    for (const t of this.tracks) {
      const node = this.gains.get(t.id);
      if (node) node.gain.value = resolveGain(t, anySoloed);
    }
  }

  /** 从 position 处起播；所有轨共用同一个起播时刻。 */
  play(): void {
    if (this.playing || this.buffers.size === 0) return;
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    const startAt = this.ctx.currentTime + 0.08; // 留一点调度余量，避免第一条抢跑
    const from = this.offset >= this.duration ? 0 : this.offset;
    this.sources = [];
    for (const t of this.tracks) {
      const buf = this.buffers.get(t.id);
      if (!buf) continue;
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      const g = this.ctx.createGain();
      this.gains.set(t.id, g);
      src.connect(g);
      g.connect(this.ctx.destination);
      src.start(startAt, from);
      this.sources.push(src);
    }
    this.applyGains();
    this.startedAt = startAt;
    this.offset = from;
    this.playing = true;
    this.onChange();
  }

  pause(): void {
    if (!this.playing) return;
    const at = this.position;
    this.stopSources();
    this.offset = at;
    this.playing = false;
    this.onChange();
  }

  seek(seconds: number): void {
    const wasPlaying = this.playing;
    this.stopSources();
    this.offset = Math.max(0, Math.min(this.duration, seconds));
    this.playing = false;
    if (wasPlaying) this.play();
    else this.onChange();
  }

  stop(): void {
    this.stopSources();
    this.offset = 0;
    this.playing = false;
    this.onChange();
  }

  private stopSources(): void {
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {
        /* 已经停了 */
      }
    }
    this.sources = [];
  }
}
