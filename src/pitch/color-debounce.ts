import type { DotColor } from '../vendor/sing-attune/accuracy';

/**
 * 圆点颜色去抖：新颜色需连续 CONSECUTIVE_FRAMES 帧一致才生效，
 * 消除逐帧（~46ms）判定造成的红绿闪跳。
 */
const CONSECUTIVE_FRAMES = 3;

export class ColorDebouncer {
  private current: DotColor = 'grey';
  private candidate: DotColor | null = null;
  private candidateCount = 0;

  reset(): void {
    this.current = 'grey';
    this.candidate = null;
    this.candidateCount = 0;
  }

  push(color: DotColor): DotColor {
    if (color === this.current) {
      this.candidate = null;
      this.candidateCount = 0;
      return this.current;
    }
    if (color === this.candidate) {
      this.candidateCount += 1;
    } else {
      this.candidate = color;
      this.candidateCount = 1;
    }
    if (this.candidateCount >= CONSECUTIVE_FRAMES) {
      this.current = color;
      this.candidate = null;
      this.candidateCount = 0;
    }
    return this.current;
  }
}
