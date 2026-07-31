/**
 * DTW 对齐：音频 chroma × 谱面 chroma → 单调时间映射（audioSec ↔ beat）。
 * Sakoe-Chiba 带约束（默认 ±20%）防路径跑飞、控内存。
 */

export interface BeatTimeMap {
  /** 单调递增的 (audioSec, beat) 锚点序列 */
  timesS: number[];
  beats: number[];
}

/** 帧间代价：1 − 余弦相似（帧已 L2 归一，点积即余弦）。 */
function cost(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  for (let i = 0; i < 12; i++) dot += a[i] * b[i];
  return 1 - dot;
}

/** 返回对齐路径 [(音频帧 i, 谱面帧 j), …]，起点到终点。 */
export function dtwPath(a: Float32Array[], b: Float32Array[], band = 0.2): Array<[number, number]> {
  const na = a.length;
  const nb = b.length;
  if (na === 0 || nb === 0) return [];
  const INF = Number.POSITIVE_INFINITY;
  const D = new Float64Array(na * nb).fill(INF);
  const bandW = Math.max(Math.ceil(band * Math.max(na, nb)), 16);

  const inBand = (i: number, j: number): boolean =>
    Math.abs(i * (nb / na) - j) <= bandW;

  for (let i = 0; i < na; i++) {
    for (let j = 0; j < nb; j++) {
      if (!inBand(i, j)) continue;
      const c = cost(a[i], b[j]);
      if (i === 0 && j === 0) {
        D[0] = c;
        continue;
      }
      const up = i > 0 ? D[(i - 1) * nb + j] : INF;
      const left = j > 0 ? D[i * nb + (j - 1)] : INF;
      const diag = i > 0 && j > 0 ? D[(i - 1) * nb + (j - 1)] : INF;
      D[i * nb + j] = c + Math.min(up, left, diag);
    }
  }

  // 回溯
  const path: Array<[number, number]> = [];
  let i = na - 1;
  let j = nb - 1;
  while (i > 0 || j > 0) {
    path.push([i, j]);
    const up = i > 0 ? D[(i - 1) * nb + j] : INF;
    const left = j > 0 ? D[i * nb + (j - 1)] : INF;
    const diag = i > 0 && j > 0 ? D[(i - 1) * nb + (j - 1)] : INF;
    if (diag <= up && diag <= left) {
      i--;
      j--;
    } else if (up <= left) {
      i--;
    } else {
      j--;
    }
  }
  path.push([0, 0]);
  path.reverse();
  return path;
}

/** 路径 → 稀疏单调锚点映射（每个音频帧只保留一个谱面位置）。 */
export function buildBeatTimeMap(
  path: Array<[number, number]>,
  beatOfFrame: number[],
  hopS: number,
): BeatTimeMap {
  const timesS: number[] = [];
  const beats: number[] = [];
  let lastI = -1;
  for (const [i, j] of path) {
    if (i === lastI) continue; // 同一音频帧对多个谱面帧：取首个
    const beat = beatOfFrame[j];
    if (beats.length > 0 && beat <= beats[beats.length - 1]) continue; // 保单调
    timesS.push(i * hopS);
    beats.push(beat);
    lastI = i;
  }
  return { timesS, beats };
}

function lerpLookup(xs: number[], ys: number[], x: number): number {
  if (xs.length === 0) return 0;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[xs.length - 1]) return ys[ys.length - 1];
  let lo = 0;
  let hi = xs.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) lo = mid;
    else hi = mid;
  }
  const t = (x - xs[lo]) / (xs[hi] - xs[lo] || 1);
  return ys[lo] + t * (ys[hi] - ys[lo]);
}

export function beatAtTime(map: BeatTimeMap, timeS: number): number {
  return lerpLookup(map.timesS, map.beats, timeS);
}

export function timeAtBeat(map: BeatTimeMap, beat: number): number {
  return lerpLookup(map.beats, map.timesS, beat);
}
