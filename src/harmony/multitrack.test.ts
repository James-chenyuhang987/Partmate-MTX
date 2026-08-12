import { describe, expect, it } from 'vitest';
import { resolveGain, type TrackState } from './multitrack';

const track = (over: Partial<TrackState> = {}): TrackState => ({
  id: 'h1', label: 'H1', gain: 0.8, muted: false, soloed: false, ready: true, ...over,
});

describe('resolveGain（mute / solo 的交互最容易写错）', () => {
  it('没人独听时：按自己的音量，静音则为 0', () => {
    expect(resolveGain(track(), false)).toBe(0.8);
    expect(resolveGain(track({ muted: true }), false)).toBe(0);
  });

  it('有人独听时：非独听轨一律静音，不管它自己是什么状态', () => {
    expect(resolveGain(track({ soloed: false }), true)).toBe(0);
    expect(resolveGain(track({ soloed: false, muted: false, gain: 1 }), true)).toBe(0);
  });

  it('独听自己时按自己的音量出声——即使自己还挂着静音（solo 优先于 mute）', () => {
    expect(resolveGain(track({ soloed: true, muted: true }), true)).toBe(0.8);
  });

  it('音量为 0 的轨即使独听也还是 0（不凭空放大）', () => {
    expect(resolveGain(track({ soloed: true, gain: 0 }), true)).toBe(0);
  });
});
