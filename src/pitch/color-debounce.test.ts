import { describe, expect, it } from 'vitest';
import { ColorDebouncer } from './color-debounce';

describe('ColorDebouncer', () => {
  it('holds current color until 3 consecutive frames of the new color', () => {
    const d = new ColorDebouncer();
    expect(d.push('green')).toBe('grey');
    expect(d.push('green')).toBe('grey');
    expect(d.push('green')).toBe('green');
  });

  it('single-frame flickers never change the color', () => {
    const d = new ColorDebouncer();
    d.push('green');
    d.push('green');
    d.push('green'); // now green
    expect(d.push('red')).toBe('green');
    expect(d.push('green')).toBe('green');
    expect(d.push('red')).toBe('green');
    expect(d.push('amber')).toBe('green'); // candidate resets on each switch
    expect(d.push('red')).toBe('green');
  });

  it('reset returns to grey', () => {
    const d = new ColorDebouncer();
    d.push('red');
    d.push('red');
    d.push('red');
    d.reset();
    expect(d.push('red')).toBe('grey');
  });
});
