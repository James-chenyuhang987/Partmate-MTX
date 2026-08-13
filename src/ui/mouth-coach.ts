/**
 * 摄像头口型教练（画面）——移植 part-mate-flow 的 CameraCoach。
 *
 * 做法：取摄像头画面口部区域，按亮度算"暗像素占比"当张口度，跟当前该唱的音高
 * 推出的目标区间比，给一句提示。
 *
 * **刻意不当成评分维度**，原因写在这里免得以后有人拿它算分：
 *   亮度启发式受光照、肤色、镜头角度、胡须、口红影响极大，而"目标张口度随音高
 *   线性上升"是个拍出来的映射，没有教学文献支撑。它能当镜子用（唱高音时看见
 *   自己没打开），但它测不出"口腔共鸣"。所以：只出提示、不进历史、不喂 LLM、
 *   不参与任何分数。
 *
 * 隐私：画面只在浏览器里逐帧算，从不上传、不留档；必须用户显式开启。
 */

const HOP_MS = 120;
/** 口部感兴趣区域（画面中下部，配合取景框） */
const ROI = { x: 0.35, y: 0.58, w: 0.3, h: 0.24 };

export type MouthLevel = 'ok' | 'low' | 'high' | 'idle';

export interface MouthState {
  text: string;
  level: MouthLevel;
  /** 0–1 */
  openness: number;
  /** 0–1，当前音高推出的目标 */
  target: number;
}

/** 目标张口度：音区越高开得越大（0.3–0.85 之间线性）。这是启发式，不是测量。 */
export function targetOpenness(midi: number, lo: number, hi: number): number {
  if (!(hi > lo)) return 0.35;
  const t = Math.max(0, Math.min(1, (midi - lo) / (hi - lo)));
  return 0.3 + 0.55 * t;
}

/** 张口度与目标的差 → 提示。阈值照原型（-0.18 / +0.22）。 */
export function judgeOpenness(openness: number, target: number): { text: string; level: MouthLevel } {
  const diff = openness - target;
  if (diff < -0.18) return { text: '再张开一些，把口腔打开', level: 'low' };
  if (diff > 0.22) return { text: '口型偏大，放松下颌', level: 'high' };
  return { text: '口型合适，保持住', level: 'ok' };
}

export class MouthCoach {
  private stream: MediaStream | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly canvas = document.createElement('canvas');
  private readonly ctx2d: CanvasRenderingContext2D | null;

  constructor(
    private readonly video: HTMLVideoElement,
    /** 当前该唱的音（null=休止/未播放） */
    private readonly getExpectedMidi: () => number | null,
    /** 本声部音域，用来推目标张口度 */
    private readonly getRange: () => { lo: number; hi: number },
    private readonly onState: (s: MouthState) => void,
  ) {
    this.canvas.width = 160;
    this.canvas.height = 120;
    this.ctx2d = this.canvas.getContext('2d', { willReadFrequently: true });
  }

  get running(): boolean {
    return this.timer !== null;
  }

  async start(): Promise<void> {
    if (this.timer !== null) return;
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { width: 320, height: 240, facingMode: 'user' },
    });
    this.video.srcObject = this.stream;
    await this.video.play();
    this.timer = setInterval(() => this.tick(), HOP_MS);
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }

  private tick(): void {
    const ctx = this.ctx2d;
    if (!ctx || this.video.videoWidth === 0) return;
    ctx.drawImage(this.video, 0, 0, this.canvas.width, this.canvas.height);
    const openness = this.measureOpenness(ctx);

    const midi = this.getExpectedMidi();
    if (midi === null) {
      this.onState({ text: '休止中，准备下一句', level: 'idle', openness, target: 0.35 });
      return;
    }
    const { lo, hi } = this.getRange();
    const target = targetOpenness(midi, lo, hi);
    this.onState({ ...judgeOpenness(openness, target), openness, target });
  }

  /** 口部区域里"比均值暗"的像素占比 → 张口度（嘴张开时口腔是暗的）。 */
  private measureOpenness(ctx: CanvasRenderingContext2D): number {
    const { width: w, height: h } = this.canvas;
    const rx = Math.floor(w * ROI.x);
    const ry = Math.floor(h * ROI.y);
    const rw = Math.floor(w * ROI.w);
    const rh = Math.floor(h * ROI.h);
    const data = ctx.getImageData(rx, ry, rw, rh).data;
    const lum = new Float32Array(data.length / 4);
    let sum = 0;
    for (let i = 0; i < data.length; i += 4) {
      const l = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      lum[i / 4] = l;
      sum += l;
    }
    const mean = sum / lum.length;
    let dark = 0;
    for (const l of lum) if (l < mean * 0.62) dark++;
    return Math.max(0, Math.min(1, (dark / lum.length - 0.04) / 0.3));
  }
}
