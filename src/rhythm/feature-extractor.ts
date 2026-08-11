/**
 * 声学特征提取（RMS / 谱通量 / 谱平坦度 / 过零率，~23ms 一帧）。
 * 移植自 part-mate-flow 的 AudioFeatureExtractor V3；他们的 SessionClock
 * 换成我们现有的 getTimeMs 回调——同一个播放时钟（含延迟补偿与倍速归一），
 * 特征帧与音高帧/参考谱天然同域，预备拍期间回调给 null 自动不出帧。
 *
 * 这是继 pitchy 之后的第二个证据源：起音检测靠它抓"能量起来了"，
 * 不依赖音高对错（战略文档 evidence_agreement 的物质基础）。
 */
import type { FeatureFrame } from './onset-detector';

const HOP_MS = 23;

export class FeatureExtractor {
  private timer: ReturnType<typeof setInterval> | null = null;
  private prevMag: Float32Array;
  private readonly freqData: Float32Array;
  private readonly timeData: Float32Array;

  constructor(
    private readonly analyser: AnalyserNode,
    private readonly getTimeMs: () => number | null,
  ) {
    this.freqData = new Float32Array(analyser.frequencyBinCount);
    this.timeData = new Float32Array(analyser.fftSize);
    this.prevMag = new Float32Array(analyser.frequencyBinCount);
  }

  start(onFrame: (frame: FeatureFrame) => void): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => {
      const t = this.getTimeMs();
      if (t === null) return; // 未播放/预备拍：不出帧
      onFrame(this.extractFrame(t));
    }, HOP_MS);
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private extractFrame(t: number): FeatureFrame {
    this.analyser.getFloatTimeDomainData(this.timeData);
    this.analyser.getFloatFrequencyData(this.freqData);

    let sumSq = 0;
    for (let i = 0; i < this.timeData.length; i++) sumSq += this.timeData[i] * this.timeData[i];
    const rms = Math.sqrt(sumSq / this.timeData.length);

    let flux = 0;
    let magSum = 0;
    let geometricSum = 0;
    let nonZeroCount = 0;
    for (let i = 0; i < this.freqData.length; i++) {
      const db = this.freqData[i];
      const mag = db <= -100 ? 0 : 10 ** (db / 20);
      const diff = mag - this.prevMag[i];
      if (diff > 0) flux += diff;
      magSum += mag;
      if (mag > 1e-7) {
        geometricSum += Math.log(mag);
        nonZeroCount++;
      }
      this.prevMag[i] = mag;
    }
    const flatness = nonZeroCount > 0 && magSum > 1e-7
      ? Math.exp(geometricSum / nonZeroCount) / (magSum / nonZeroCount)
      : 0;

    let zcr = 0;
    for (let i = 1; i < this.timeData.length; i++) {
      if ((this.timeData[i - 1] >= 0) !== (this.timeData[i] >= 0)) zcr++;
    }

    return {
      t,
      rms,
      spectralFlux: flux,
      spectralFlatness: Math.min(1, flatness),
      zcr: zcr / this.timeData.length,
    };
  }
}
