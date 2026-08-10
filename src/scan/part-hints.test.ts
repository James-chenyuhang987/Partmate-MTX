import { describe, expect, it } from 'vitest';
import { scanHintHeaders } from './part-hints';

describe('scanHintHeaders', () => {
  it('sends an explicit vocal part count to the OMR server', () => {
    expect(scanHintHeaders({ vocalParts: 2 })).toEqual({ 'x-vocal-parts': '2' });
  });

  it('omits invalid and automatic hints', () => {
    expect(scanHintHeaders({ vocalParts: null })).toEqual({});
    expect(scanHintHeaders({ vocalParts: 0 })).toEqual({});
    expect(scanHintHeaders({ vocalParts: 5 })).toEqual({});
    expect(scanHintHeaders()).toEqual({});
  });
});
