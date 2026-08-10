import { describe, expect, it } from 'vitest';
import { normalizeVocalParts, parseVocalPartsHint } from './normalize-vocal-parts.mjs';

function part(id, name, {
  pitched,
  activeMeasures,
  measures = 100,
  staves = 1,
  step = 'C',
  chorded = false,
  divisions = 4,
  instrumentName = '',
}) {
  return { id, name, pitched, activeMeasures, measures, staves, step, chorded, divisions, instrumentName };
}

function score(parts) {
  const list = parts.map((p) => (
    `<score-part id="${p.id}"><part-name>${p.name}</part-name>`
      + (p.instrumentName
        ? `<score-instrument id="${p.id}-I1"><instrument-name>${p.instrumentName}</instrument-name></score-instrument>`
        : '')
      + '</score-part>'
  )).join('');
  const bodies = parts.map((p) => {
    let remaining = p.pitched;
    const measures = Array.from({ length: p.measures }, (_, index) => {
      const slots = index < p.activeMeasures
        ? Math.ceil(remaining / (p.activeMeasures - index))
        : 0;
      remaining -= slots;
      const attributes = index === 0
        ? `<attributes><divisions>${p.divisions}</divisions><staves>${p.staves}</staves>`
          + '<time><beats>4</beats><beat-type>4</beat-type></time></attributes>'
        : '';
      const notes = Array.from({ length: slots }, (_, noteIndex) => (
        `<note>${p.chorded && noteIndex > 0 ? '<chord/>' : ''}<pitch><step>${p.step}</step>`
        + `<octave>4</octave></pitch><duration>${p.divisions}</duration><voice>1</voice><staff>1</staff></note>`
      )).join('');
      const rest = slots === 0
        ? `<note><rest measure="yes"/><duration>${p.divisions * 4}</duration><voice>1</voice></note>`
        : '';
      return `<measure number="${index + 1}">${attributes}${notes}${rest}</measure>`;
    }).join('');
    return `<part id="${p.id}">${measures}</part>`;
  }).join('');
  return `<?xml version="1.0"?><score-partwise><part-list>${list}</part-list>${bodies}</score-partwise>`;
}

function bodyPartIds(xml) {
  return [...xml.matchAll(/<part\s+id="([^"]+)"/g)].map((match) => match[1]);
}

function bodyPart(xml, id) {
  return xml.match(new RegExp(`<part\\s+id="${id}">[\\s\\S]*?<\\/part>`))?.[0] ?? '';
}

describe('normalizeVocalParts residue selection', () => {
  it('removes surplus near-empty OMR parts before two active vocal parts', () => {
    const xml = score([
      part('P1', 'Voice', { pitched: 7, activeMeasures: 7, step: 'A' }),
      part('P2', 'Voice', { pitched: 4, activeMeasures: 4, step: 'B' }),
      part('P3', 'Voice', { pitched: 184, activeMeasures: 90, step: 'C' }),
      part('P4', 'Voice', { pitched: 164, activeMeasures: 86, step: 'D' }),
      part('P5', 'Piano', { pitched: 300, activeMeasures: 100, staves: 2, step: 'E' }),
    ]);

    const result = normalizeVocalParts(xml, 2);

    expect(result.removedPartIds).toEqual(['P1', 'P2']);
    expect(result.vocalPartsBefore).toBe(4);
    expect(result.vocalPartsAfter).toBe(2);
    expect(bodyPartIds(result.xml)).toEqual(['P3', 'P4', 'P5']);
    expect(result.xml).toContain('<score-part id="P5"><part-name>Piano</part-name></score-part>');
  });

  it('never prunes below the requested count even when one real part is sparse', () => {
    const xml = score([
      part('P1', 'Voice', { pitched: 8, activeMeasures: 6, step: 'A' }),
      part('P2', 'Voice', { pitched: 180, activeMeasures: 90, step: 'C' }),
      part('P3', 'Piano', { pitched: 300, activeMeasures: 100, staves: 2, step: 'E' }),
    ]);

    const result = normalizeVocalParts(xml, 2);

    expect(result.removedPartIds).toEqual([]);
    expect(bodyPartIds(result.xml)).toEqual(['P1', 'P2', 'P3']);
  });

  it('merges rather than deletes a meaningful voice in a short score', () => {
    const xml = score([
      part('P1', 'Voice', { pitched: 9, activeMeasures: 5, measures: 5, step: 'C' }),
      part('P2', 'Voice', { pitched: 8, activeMeasures: 4, measures: 5, step: 'D' }),
    ]);

    const result = normalizeVocalParts(xml, 1);

    expect(result.removedPartIds).toEqual([]);
    expect(result.mergedPartIds).toEqual(['P2']);
    expect(bodyPart(result.xml, 'P1')).toContain('<step>D</step>');
  });
});

describe('normalizeVocalParts logical staff merging', () => {
  it('merges four meaningful adjacent vocal parts into two staves without losing pitches', () => {
    const xml = score([
      part('P1', 'Voice', { pitched: 12, activeMeasures: 12, measures: 12, step: 'C' }),
      part('P2', 'Voice', { pitched: 12, activeMeasures: 12, measures: 12, step: 'D' }),
      part('P3', 'Voice', { pitched: 12, activeMeasures: 12, measures: 12, step: 'E' }),
      part('P4', 'Voice', { pitched: 12, activeMeasures: 12, measures: 12, step: 'F' }),
      part('P5', 'Piano', { pitched: 36, activeMeasures: 12, measures: 12, staves: 2, step: 'G' }),
    ]);
    const originalPiano = bodyPart(xml, 'P5');

    const result = normalizeVocalParts(xml, 2);

    expect(result.removedPartIds).toEqual([]);
    expect(result.mergedPartIds).toEqual(['P2', 'P4']);
    expect(result.vocalPartsAfter).toBe(2);
    expect(bodyPartIds(result.xml)).toEqual(['P1', 'P3', 'P5']);
    expect(bodyPart(result.xml, 'P1')).toMatch(/<step>C<\/step>[\s\S]*<step>D<\/step>/);
    expect(bodyPart(result.xml, 'P3')).toMatch(/<step>E<\/step>[\s\S]*<step>F<\/step>/);
    expect(bodyPart(result.xml, 'P1')).toContain('<voice>2</voice>');
    expect(bodyPart(result.xml, 'P5')).toBe(originalPiano);
  });

  it('scales durations when merged source parts use different divisions', () => {
    const xml = score([
      part('P1', 'Voice', { pitched: 10, activeMeasures: 10, measures: 10, step: 'C', divisions: 4 }),
      part('P2', 'Voice', { pitched: 10, activeMeasures: 10, measures: 10, step: 'D', divisions: 8 }),
    ]);

    const result = normalizeVocalParts(xml, 1);
    const merged = bodyPart(result.xml, 'P1');

    expect(merged).toContain('<divisions>8</divisions>');
    expect(merged).toMatch(/<step>C<\/step>[\s\S]*?<duration>8<\/duration>/);
    expect(merged).toMatch(/<step>D<\/step>[\s\S]*?<duration>8<\/duration>/);
  });

  it('remaps non-numeric MusicXML voice names without duplicating voice elements', () => {
    const generated = score([
      part('P1', 'Voice', { pitched: 10, activeMeasures: 10, measures: 10, step: 'C' }),
      part('P2', 'Voice', { pitched: 10, activeMeasures: 10, measures: 10, step: 'D' }),
    ]);
    const xml = generated.replace(
      /(<part id="P2">)([\s\S]*?)(<\/part>)/,
      (_, open, inner, close) => `${open}${inner.replaceAll('<voice>1</voice>', '<voice>upper</voice>')}${close}`,
    );

    const result = normalizeVocalParts(xml, 1);
    const merged = bodyPart(result.xml, 'P1');

    expect(merged).not.toContain('<voice>upper</voice>');
    expect(merged).not.toMatch(/<note>[\s\S]*?<voice>upper<\/voice>[\s\S]*?<voice>\d+<\/voice>[\s\S]*?<\/note>/);
    expect(merged).toContain('<voice>2</voice>');
  });

  it('inserts a missing voice before ordered note-detail elements', () => {
    const generated = score([
      part('P1', 'Voice', { pitched: 2, activeMeasures: 2, measures: 2, step: 'C' }),
      part('P2', 'Voice', { pitched: 2, activeMeasures: 2, measures: 2, step: 'D' }),
    ]);
    const xml = generated.replace(
      /(<part id="P2">)([\s\S]*?)(<\/part>)/,
      (_, open, inner, close) => `${open}${inner.replaceAll(
        '<voice>1</voice><staff>1</staff>',
        '<type>quarter</type><staff>1</staff><notations><tenuto/></notations><lyric><text>la</text></lyric>',
      )}${close}`,
    );

    const result = normalizeVocalParts(xml, 1);
    const merged = bodyPart(result.xml, 'P1');

    expect(merged).toMatch(
      /<step>D<\/step>[\s\S]*?<duration>4<\/duration><voice>2<\/voice><type>quarter<\/type><staff>1<\/staff><notations>[\s\S]*?<\/notations><lyric>[\s\S]*?<\/lyric>/,
    );
  });
});

describe('vocal-part normalization protocol', () => {
  it('accepts only integer request hints from 1 through 4', () => {
    expect(parseVocalPartsHint('1')).toBe(1);
    expect(parseVocalPartsHint('4')).toBe(4);
    expect(parseVocalPartsHint('0')).toBeNull();
    expect(parseVocalPartsHint('5')).toBeNull();
    expect(parseVocalPartsHint('2.0')).toBeNull();
    expect(parseVocalPartsHint('auto')).toBeNull();
    expect(parseVocalPartsHint(undefined)).toBeNull();
  });

  it('leaves XML byte-identical in automatic mode', () => {
    const xml = score([
      part('P1', 'Voice', { pitched: 12, activeMeasures: 12, measures: 12 }),
      part('P2', 'Voice', { pitched: 12, activeMeasures: 12, measures: 12 }),
    ]);

    expect(normalizeVocalParts(xml, null).xml).toBe(xml);
  });

  it('preserves chord-dense single-staff accompaniment', () => {
    const xml = score([
      part('P1', 'Voice', { pitched: 12, activeMeasures: 12, measures: 12, step: 'C' }),
      part('P2', 'Voice', { pitched: 12, activeMeasures: 12, measures: 12, step: 'D' }),
      part('P3', 'Strings', { pitched: 36, activeMeasures: 12, measures: 12, step: 'E', chorded: true }),
    ]);

    const result = normalizeVocalParts(xml, 2);

    expect(result.vocalPartsBefore).toBe(2);
    expect(result.changed).toBe(false);
    expect(bodyPartIds(result.xml)).toEqual(['P1', 'P2', 'P3']);
  });

  it('preserves named single-line instruments instead of counting them as vocals', () => {
    const xml = score([
      part('P1', 'Soprano', { pitched: 12, activeMeasures: 12, measures: 12, step: 'C' }),
      part('P2', 'Alto', { pitched: 12, activeMeasures: 12, measures: 12, step: 'D' }),
      part('P3', 'Electric Bass', { pitched: 12, activeMeasures: 12, measures: 12, step: 'E' }),
      part('P4', 'Banjo', { pitched: 12, activeMeasures: 12, measures: 12, step: 'F' }),
      part('P5', 'Bagpipe', { pitched: 12, activeMeasures: 12, measures: 12, step: 'G' }),
      part('P6', 'Part 6', {
        pitched: 12,
        activeMeasures: 12,
        measures: 12,
        step: 'A',
        instrumentName: 'Custom Monophonic Instrument',
      }),
    ]);

    const result = normalizeVocalParts(xml, 2);

    expect(result.vocalPartsBefore).toBe(2);
    expect(result.changed).toBe(false);
    expect(bodyPartIds(result.xml)).toEqual(['P1', 'P2', 'P3', 'P4', 'P5', 'P6']);
  });

  it('lets explicit vocal labels override ambiguous structured instrument names', () => {
    const xml = score([
      part('P1', 'Soprano', {
        pitched: 8, activeMeasures: 8, measures: 8, instrumentName: 'Soloist',
      }),
      part('P2', 'Part 2', {
        pitched: 8, activeMeasures: 8, measures: 8, instrumentName: 'Countertenor',
      }),
      part('P3', 'Part 3', {
        pitched: 8, activeMeasures: 8, measures: 8, instrumentName: 'Mezzo-soprano',
      }),
      part('P4', 'Part 4', {
        pitched: 8, activeMeasures: 8, measures: 8, instrumentName: 'Vocals',
      }),
    ]);

    const result = normalizeVocalParts(xml, 4);

    expect(result.vocalPartsBefore).toBe(4);
    expect(result.changed).toBe(false);
  });

  it('treats an explicitly named Voice as vocal even when divisi creates many chord tags', () => {
    const xml = score([
      part('P1', 'Voice', { pitched: 36, activeMeasures: 12, measures: 12, step: 'C', chorded: true }),
      part('P2', 'Voice', { pitched: 12, activeMeasures: 12, measures: 12, step: 'D' }),
      part('P3', 'Piano', { pitched: 36, activeMeasures: 12, measures: 12, staves: 2, step: 'E' }),
    ]);

    const result = normalizeVocalParts(xml, 2);

    expect(result.vocalPartsBefore).toBe(2);
    expect(result.changed).toBe(false);
    expect(bodyPartIds(result.xml)).toEqual(['P1', 'P2', 'P3']);
  });
});
