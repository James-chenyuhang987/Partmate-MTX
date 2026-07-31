// Vendored from sing-attune (https://github.com/leonarduk/sing-attune), Apache-2.0.
// Modifications: PitchFrame extracted from socket.ts; the WebSocket transport was
// dropped — frames come from the in-browser pitchy detector (src/pitch/mic-source.ts).

export interface PitchFrame {
  /** ms since playback started (playback-clock domain, tempo-multiplier-normalized) */
  t: number;
  /** detected pitch as fractional MIDI note number */
  midi: number;
  /** detector confidence 0..1 */
  conf: number;
}
