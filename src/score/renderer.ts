/**
 * ScoreRenderer — OSMD wrapper. Adapted from sing-attune's renderer.ts
 * (Apache-2.0): the backend /score fetch is replaced by the client-side
 * extractScoreModel() walk in parser.ts. OSMD options and the warning
 * suppression are kept verbatim.
 */
import { OpenSheetMusicDisplay } from 'opensheetmusicdisplay';
import type { ScoreModel } from '../vendor/sing-attune/score-model';
import { extractScoreModel } from './parser';

const OSMD_SKY_BOTTOM_LINE_WARNING = 'Not enough lines for SkyBottomLine calculation';

/** OSMD emits this noisy, non-actionable warning for some valid scores. */
export async function withSuppressedOsmdWarnings<T>(fn: () => Promise<T>): Promise<T> {
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]): void => {
    const hasKnownNoise = args.some(
      (arg) => typeof arg === 'string' && arg.includes(OSMD_SKY_BOTTOM_LINE_WARNING),
    );
    if (hasKnownNoise) return;
    originalWarn(...args);
  };
  try {
    return await fn();
  } finally {
    console.warn = originalWarn;
  }
}

export class ScoreRenderer {
  readonly osmd: OpenSheetMusicDisplay;
  private _loaded = false;
  private visualTransposeSemitones = 0;
  public scoreModel: ScoreModel | null = null;

  constructor(container: HTMLElement) {
    this.osmd = new OpenSheetMusicDisplay(container, {
      // autoResize 会在页面 load 后自行重渲染，抹掉我们叠加的声部遮罩；
      // 缩放重渲染改由 main.ts 的 resize 监听统一处理（渲染后补画遮罩）。
      autoResize: false,
      drawTitle: true,
      // followCursor scrolls the *window*, not our score container div;
      // ScoreCursor._scrollToCursor() handles container scroll correctly.
      followCursor: false,
      drawingParameters: 'compacttight',
    });
  }

  /**
   * Load MusicXML (.xml/.musicxml) or compressed .mxl.
   * OSMD accepts a Blob/File directly (JSZip detects ZIP magic bytes) or an
   * XML string / URL string.
   */
  async load(source: File | Blob | string): Promise<ScoreModel> {
    await withSuppressedOsmdWarnings(async () => {
      // OSMD's load() typing omits Blob but handles it at runtime (upstream-verified).
      await this.osmd.load(source as never);
      this.osmd.render();
    });
    const model = extractScoreModel(this.osmd);
    this.scoreModel = model;
    this._loaded = true;
    this.applyVisualTranspose(this.visualTransposeSemitones);
    return model;
  }

  get loaded(): boolean {
    return this._loaded;
  }

  /** Apply visual transposition to score notation and re-render. */
  applyVisualTranspose(semitones: number): void {
    const clamped = Math.max(-24, Math.min(24, Math.round(semitones)));
    this.visualTransposeSemitones = clamped;
    if (!this._loaded || !this.osmd.Sheet) return;
    if (this.osmd.Sheet.Transpose === clamped) return;
    this.osmd.Sheet.Transpose = clamped;
    this.osmd.updateGraphic();
    this.osmd.render();
  }
}
