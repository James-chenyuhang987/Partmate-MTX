/**
 * MicPitchSource — in-browser pitch detection with pitchy (YIN/McLeod).
 *
 * Replaces sing-attune's Python/CREPE WebSocket backend as the producer of
 * PitchFrame {t, midi, conf}. Everything downstream (StableNoteDetector,
 * PitchInterpreter, PhraseSummaryTracker) consumes the same frame shape.
 *
 * Per the proposal's detection pipeline: echo cancellation, noise suppression
 * and auto gain are explicitly OFF — all three distort the singing signal.
 */
import { PitchDetector } from 'pitchy';
import type { PitchFrame } from '../vendor/sing-attune/pitch-frame';

const FFT_SIZE = 2048;
/** ~46 ms hop at 44.1 kHz — matches the analysis window length. */
const HOP_MS = 46;

export class MicPitchSource {
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  get running(): boolean {
    return this.timer !== null;
  }

  /** 当前麦克风流（录音提交功能要并联 MediaRecorder）；未开麦为 null。 */
  get mediaStream(): MediaStream | null {
    return this.stream;
  }

  /**
   * @param getTimeMs playback-clock timestamp for each frame; return null to
   *                  skip emission (e.g. while paused).
   */
  async start(
    ctx: AudioContext,
    getTimeMs: () => number | null,
    onFrame: (frame: PitchFrame) => void,
    deviceId?: string,
  ): Promise<void> {
    if (this.timer !== null) return;

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      },
    });
    if (ctx.state === 'suspended') void ctx.resume();

    this.source = ctx.createMediaStreamSource(this.stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = FFT_SIZE;
    this.source.connect(analyser);

    const buf = new Float32Array(FFT_SIZE);
    const detector = PitchDetector.forFloat32Array(FFT_SIZE);

    this.timer = setInterval(() => {
      const t = getTimeMs();
      if (t === null) return;
      analyser.getFloatTimeDomainData(buf);
      const [hz, clarity] = detector.findPitch(buf, ctx.sampleRate);
      if (!Number.isFinite(hz) || hz <= 0) {
        onFrame({ t, midi: 0, conf: 0 });
        return;
      }
      onFrame({ t, midi: 69 + 12 * Math.log2(hz / 440), conf: clarity });
    }, HOP_MS);
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.source?.disconnect();
    this.source = null;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
  }
}
