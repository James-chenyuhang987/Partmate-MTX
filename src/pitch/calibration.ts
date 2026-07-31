/**
 * 拍手延迟校准（提案检测管线第 2 步）。
 *
 * 播 8 声节拍器咔哒，用户跟着拍手；对每次拍手取"检测时刻 − 最近咔哒的
 * 调度时刻"，去掉前两下热身后取中位数 = 本设备音频环路延迟（输出+输入）。
 *
 * 补偿方向：判定侧回拨（mic 帧时间减去该值再查参考音），不平移播放——
 * vendored engine 会把 partmate.preflight.latencyMs 加到播放调度上，
 * 所以这里用独立的 key，两边互不干扰。
 */

const CALIB_KEY = 'partmate.calib.latencyMs';
export const CLICK_COUNT = 8;
export const CLICK_INTERVAL_S = 0.6;
/** 前几下算热身，不计入统计 */
const WARMUP_CLAPS = 2;
const MIN_VALID_CLAPS = 4;
/** 单次偏移的合理窗口（ms）：负太多=抢拍误检，正太多=错过一拍 */
const OFFSET_MIN_MS = -100;
const OFFSET_MAX_MS = 450;

export function loadCalibLatencyMs(): number {
  const raw = localStorage.getItem(CALIB_KEY);
  const parsed = raw === null ? Number.NaN : Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return 0;
  return Math.min(400, Math.max(0, parsed));
}

export function persistCalibLatencyMs(value: number): void {
  localStorage.setItem(CALIB_KEY, String(Math.round(Math.min(400, Math.max(0, value)))));
}

/** 节拍器咔哒（与预备拍同款短促方波）。 */
export function clickTone(ctx: AudioContext, at: number, accent: boolean): void {
  const osc = ctx.createOscillator();
  osc.type = 'square';
  osc.frequency.value = accent ? 1568 : 1046;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.25, at);
  gain.gain.exponentialRampToValueAtTime(0.001, at + 0.08);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(at);
  osc.stop(at + 0.09);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * 拍手时刻 × 咔哒时刻 → 延迟中位数（纯函数，可单测）。
 * @returns 延迟 ms；样本不足返回 null
 */
export function estimateLatencyMs(clickTimesS: number[], clapTimesS: number[]): number | null {
  const offsets: number[] = [];
  for (const clap of clapTimesS) {
    let best = Number.POSITIVE_INFINITY;
    for (const click of clickTimesS) {
      const offset = (clap - click) * 1000;
      if (Math.abs(offset) < Math.abs(best)) best = offset;
    }
    if (best >= OFFSET_MIN_MS && best <= OFFSET_MAX_MS) offsets.push(best);
  }
  const usable = offsets.slice(WARMUP_CLAPS);
  if (usable.length < MIN_VALID_CLAPS) return null;
  return Math.max(0, median(usable));
}

/**
 * 跑一轮校准：播咔哒 + 检测拍手（RMS 突跳）+ 估计延迟并保存。
 * @param onProgress 进度文案回调（显示给用户）
 */
export async function runClapCalibration(
  ctx: AudioContext,
  onProgress: (text: string) => void,
): Promise<number> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  if (ctx.state === 'suspended') await ctx.resume();

  const source = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  source.connect(analyser);
  const buf = new Float32Array(analyser.fftSize);

  const t0 = ctx.currentTime + 0.5;
  const clickTimes: number[] = [];
  for (let i = 0; i < CLICK_COUNT; i++) {
    const at = t0 + i * CLICK_INTERVAL_S;
    clickTimes.push(at);
    clickTone(ctx, at, i === 0);
  }
  const endAt = t0 + CLICK_COUNT * CLICK_INTERVAL_S + 0.5;

  const clapTimes: number[] = [];
  let noiseFloor = 0.005;
  let refractoryUntil = 0;

  try {
    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        const now = ctx.currentTime;
        if (now >= endAt) {
          clearInterval(timer);
          resolve();
          return;
        }
        analyser.getFloatTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        const rms = Math.sqrt(sum / buf.length);

        if (now < t0) {
          // 咔哒开始前测噪声底
          noiseFloor = Math.max(noiseFloor, rms);
          return;
        }
        const threshold = Math.max(0.06, noiseFloor * 4);
        if (rms >= threshold && now >= refractoryUntil) {
          clapTimes.push(now);
          refractoryUntil = now + 0.3;
          onProgress(`校准中…已检测到 ${clapTimes.length} 次拍手`);
        }
      }, 10);
    });
  } finally {
    source.disconnect();
    stream.getTracks().forEach((track) => track.stop());
  }

  const latency = estimateLatencyMs(clickTimes, clapTimes);
  if (latency === null) {
    throw new Error(`有效拍手不足（检测到 ${clapTimes.length} 次），请在安静环境跟紧咔哒声重试`);
  }
  persistCalibLatencyMs(latency);
  return Math.round(latency);
}
