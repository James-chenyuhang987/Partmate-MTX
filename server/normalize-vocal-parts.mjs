const ACCOMPANIMENT_NAME = /\b(piano|keyboard|organ|accomp(?:animent)?|instrumental)\b|钢琴|伴奏|键盘|风琴/i;
const VOCAL_NAME = /\b(voices?|vocals?|soprano|mezzo(?:-soprano)?|contralto|alto|countertenor|tenor|baritone|bass|choir|chorus|singers?)\b|人声|声部|女高|女低|男高|男低|合唱|歌手/i;
const INSTRUMENT_NAME = /\b(violin|viola|cello|violoncello|contrabass|double bass|(?:acoustic|electric|synth) bass|flute|piccolo|oboe|clarinet|bassoon|sax(?:ophone)?|trumpet|cornet|trombone|horn|tuba|guitar|ukulele|mandolin|banjo|sitar|shamisen|koto|kalimba|bagpipe|fiddle|shanai|harp|strings?|orchestra|celesta|glockenspiel|music box|dulcimer|tubular bells|drums?|percussion|timpani|marimba|xylophone|vibraphone|synth(?:esizer)?|accordion|harmonica|recorder|ocarina|whistle)\b|小提琴|中提琴|大提琴|低音提琴|长笛|短笛|双簧管|单簧管|巴松|萨克斯|小号|长号|圆号|大号|吉他|尤克里里|曼陀林|班卓琴|风笛|竖琴|弦乐|管弦乐|鼓|打击乐|定音鼓|木琴|手风琴|口琴|竖笛/i;

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractScorePartMetadata(xml) {
  const metadata = new Map();
  for (const match of xml.matchAll(/<score-part\s+[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/score-part>/g)) {
    const partLabels = [...match[2].matchAll(/<(?:part-name|part-abbreviation)[^>]*>([\s\S]*?)<\/(?:part-name|part-abbreviation)>/g)]
      .map((label) => label[1].replace(/<[^>]+>/g, '').trim())
      .filter(Boolean);
    const instrumentLabels = [...match[2].matchAll(/<(?:instrument-name|midi-name)[^>]*>([\s\S]*?)<\/(?:instrument-name|midi-name)>/g)]
      .map((label) => label[1].replace(/<[^>]+>/g, '').trim())
      .filter(Boolean);
    const explicitVocal = [...partLabels, ...instrumentLabels].some((label) => (
      VOCAL_NAME.test(label) && !INSTRUMENT_NAME.test(label)
    ));
    metadata.set(match[1], {
      name: [...partLabels, ...instrumentLabels].join(' '),
      explicitVocal,
      structuredInstrument: !explicitVocal && instrumentLabels.some((label) => (
        !VOCAL_NAME.test(label) || INSTRUMENT_NAME.test(label)
      )),
    });
  }
  return metadata;
}

function extractParts(xml) {
  return [...xml.matchAll(/<part\s+[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/part>/g)].map((match) => ({
    id: match[1],
    inner: match[2],
  }));
}

function profilePart(part, name, structuredInstrument, explicitVocal) {
  const pitchedNotes = [...part.inner.matchAll(/<note(?:\s[^>]*)?>[\s\S]*?<pitch(?:\s[^>]*)?>[\s\S]*?<\/pitch>[\s\S]*?<\/note>/g)];
  const measures = [...part.inner.matchAll(/<measure(?:\s[^>]*)?>[\s\S]*?<\/measure>/g)];
  const activeMeasures = measures.filter((measure) => /<pitch(?:\s|>)/.test(measure[0])).length;
  const chordNotes = pitchedNotes.filter((note) => /<chord\s*\/?\s*>/.test(note[0])).length;
  const staves = Math.max(1, ...[...part.inner.matchAll(/<staves>(\d+)<\/staves>/g)].map((match) => Number(match[1])));
  const chordRatio = pitchedNotes.length === 0 ? 0 : chordNotes / pitchedNotes.length;
  const instrumentName = !explicitVocal && INSTRUMENT_NAME.test(name);
  const vocalName = explicitVocal || (!instrumentName && VOCAL_NAME.test(name));
  const accompaniment = staves > 1
    || ACCOMPANIMENT_NAME.test(name)
    || instrumentName
    || structuredInstrument
    || (!vocalName && pitchedNotes.length >= 8 && chordRatio > 0.22);
  return {
    ...part,
    name,
    pitched: pitchedNotes.length,
    activeMeasures,
    staves,
    chordRatio,
    accompaniment,
  };
}

function removePart(xml, id) {
  const escaped = escapeRegExp(id);
  return xml
    .replace(new RegExp(`<score-part\\s+[^>]*id="${escaped}"[^>]*>[\\s\\S]*?<\\/score-part>`, 'g'), '')
    .replace(new RegExp(`<part\\s+[^>]*id="${escaped}"[^>]*>[\\s\\S]*?<\\/part>`, 'g'), '');
}

function replacePartInner(xml, id, inner) {
  const escaped = escapeRegExp(id);
  return xml.replace(
    new RegExp(`(<part\\s+[^>]*id="${escaped}"[^>]*>)[\\s\\S]*?(<\\/part>)`),
    `$1${inner}$2`,
  );
}

function measureRecords(inner) {
  let divisions = 1;
  let beats = 4;
  let beatType = 4;
  return [...inner.matchAll(/<measure(?:\s[^>]*)?>[\s\S]*?<\/measure>/g)].map((match) => {
    const xml = match[0];
    const nextDivisions = xml.match(/<divisions>(\d+)<\/divisions>/)?.[1];
    const nextBeats = xml.match(/<beats>(\d+)<\/beats>/)?.[1];
    const nextBeatType = xml.match(/<beat-type>(\d+)<\/beat-type>/)?.[1];
    if (nextDivisions) divisions = Number(nextDivisions);
    if (nextBeats) beats = Number(nextBeats);
    if (nextBeatType) beatType = Number(nextBeatType);
    return { xml, divisions, beats, beatType };
  });
}

function gcd(a, b) {
  let left = a;
  let right = b;
  while (right !== 0) [left, right] = [right, left % right];
  return left;
}

function lcm(values) {
  return values.reduce((result, value) => (result * value) / gcd(result, value), 1);
}

function scaleDurationElements(xml, numerator, denominator) {
  if (numerator === denominator) return xml;
  return xml.replace(/<(duration|offset)>(\d+)<\/\1>/g, (_, tag, raw) => {
    const scaled = (Number(raw) * numerator) / denominator;
    if (!Number.isInteger(scaled)) throw new Error(`无法换算 MusicXML 时值 ${raw} × ${numerator}/${denominator}`);
    return `<${tag}>${scaled}</${tag}>`;
  });
}

function setMeasureDivisions(measure, divisions) {
  if (/<divisions>\d+<\/divisions>/.test(measure)) {
    return measure.replace(/<divisions>\d+<\/divisions>/, `<divisions>${divisions}</divisions>`);
  }
  if (/<attributes(?:\s[^>]*)?>/.test(measure)) {
    return measure.replace(/(<attributes(?:\s[^>]*)?>)/, `$1<divisions>${divisions}</divisions>`);
  }
  return measure.replace(/(<measure(?:\s[^>]*)?>)/, `$1<attributes><divisions>${divisions}</divisions></attributes>`);
}

function musicalSequence(measure) {
  return [...measure.matchAll(/<note(?:\s[^>]*)?>[\s\S]*?<\/note>|<backup(?:\s[^>]*)?>[\s\S]*?<\/backup>|<forward(?:\s[^>]*)?>[\s\S]*?<\/forward>/g)]
    .map((match) => match[0])
    .join('');
}

function cursorAtEnd(sequence) {
  let cursor = 0;
  for (const match of sequence.matchAll(/<note(?:\s[^>]*)?>[\s\S]*?<\/note>|<backup(?:\s[^>]*)?>[\s\S]*?<\/backup>|<forward(?:\s[^>]*)?>[\s\S]*?<\/forward>/g)) {
    const item = match[0];
    const duration = Number(item.match(/<duration>(\d+)<\/duration>/)?.[1] ?? 0);
    if (item.startsWith('<backup')) cursor = Math.max(0, cursor - duration);
    else if (item.startsWith('<forward')) cursor += duration;
    else if (!/<chord\s*\/?\s*>/.test(item) && !/<grace(?:\s|\/|>)/.test(item)) cursor += duration;
  }
  return cursor;
}

function voiceMapForPart(inner, firstVoice) {
  const sourceVoices = [...new Set([...inner.matchAll(/<voice>([^<]+)<\/voice>/g)].map((match) => match[1]))];
  if (sourceVoices.length === 0) sourceVoices.push('1');
  return new Map(sourceVoices.map((voice, index) => [voice, firstVoice + index]));
}

function remapSequence(sequence, voiceMap) {
  const fallback = voiceMap.values().next().value;
  return sequence.replace(/<note(?:\s[^>]*)?>[\s\S]*?<\/note>/g, (note) => {
    let rewritten = note.replace(/<staff>\d+<\/staff>/g, '<staff>1</staff>');
    const voice = rewritten.match(/<voice>([^<]+)<\/voice>/)?.[1];
    if (voice) return rewritten.replace(/<voice>[^<]+<\/voice>/, `<voice>${voiceMap.get(voice) ?? fallback}</voice>`);
    const orderedFollower = rewritten.search(/<(?:type|dot|accidental|time-modification|stem|notehead|notehead-text|staff|beam|notations|lyric|play|listen)(?:\s|>)/);
    if (orderedFollower >= 0) {
      return `${rewritten.slice(0, orderedFollower)}<voice>${fallback}</voice>${rewritten.slice(orderedFollower)}`;
    }
    return rewritten.replace(/<\/note>$/, `<voice>${fallback}</voice></note>`);
  });
}

function insertBeforeBarline(measure, addition) {
  const close = measure.lastIndexOf('</measure>');
  const barline = measure.lastIndexOf('<barline', close);
  const index = barline === -1 ? close : barline;
  return `${measure.slice(0, index)}${addition}${measure.slice(index)}`;
}

function maxVoice(inner) {
  return Math.max(1, ...[...inner.matchAll(/<voice>(\d+)<\/voice>/g)].map((match) => Number(match[1])));
}

function mergePartGroup(parts) {
  const records = parts.map((part) => measureRecords(part.inner));
  let nextVoice = maxVoice(parts[0].inner) + 1;
  const voiceMaps = parts.slice(1).map((part) => {
    const map = voiceMapForPart(part.inner, nextVoice);
    nextVoice += map.size;
    return map;
  });
  const measureCount = Math.max(...records.map((list) => list.length));
  const merged = [];

  for (let index = 0; index < measureCount; index++) {
    const available = records.map((list) => list[index]).filter(Boolean);
    const baseRecord = records[0][index] ?? available[0];
    if (!baseRecord) continue;
    const targetDivisions = lcm(available.map((record) => record.divisions));
    let measure = scaleDurationElements(baseRecord.xml, targetDivisions, baseRecord.divisions);
    measure = setMeasureDivisions(measure, targetDivisions).replace(/<staves>\d+<\/staves>/g, '<staves>1</staves>');
    let previousCursor = cursorAtEnd(musicalSequence(measure));
    let addition = '';

    for (let sourceIndex = 1; sourceIndex < records.length; sourceIndex++) {
      const source = records[sourceIndex][index];
      if (!source || !/<pitch(?:\s|>)/.test(source.xml)) continue;
      let sequence = musicalSequence(source.xml);
      sequence = scaleDurationElements(sequence, targetDivisions, source.divisions);
      sequence = remapSequence(sequence, voiceMaps[sourceIndex - 1]);
      if (previousCursor > 0) addition += `<backup><duration>${previousCursor}</duration></backup>`;
      addition += sequence;
      previousCursor = cursorAtEnd(sequence);
    }
    merged.push(addition === '' ? measure : insertBeforeBarline(measure, addition));
  }
  return merged.join('');
}

export function parseVocalPartsHint(value) {
  if (typeof value !== 'string' || !/^[1-4]$/.test(value)) return null;
  return Number(value);
}

export function normalizeVocalParts(xml, expectedVocalParts) {
  const metadata = extractScorePartMetadata(xml);
  const profiles = extractParts(xml).map((part) => {
    const details = metadata.get(part.id) ?? { name: '', structuredInstrument: false, explicitVocal: false };
    return profilePart(part, details.name, details.structuredInstrument, details.explicitVocal);
  });
  const vocal = profiles.filter((part) => !part.accompaniment);
  const requested = Number.isInteger(expectedVocalParts) && expectedVocalParts >= 1 && expectedVocalParts <= 4
    ? expectedVocalParts
    : null;
  if (requested === null || vocal.length <= requested) {
    return {
      xml,
      changed: false,
      vocalPartsBefore: vocal.length,
      vocalPartsAfter: vocal.length,
      removedPartIds: [],
      mergedPartIds: [],
    };
  }

  const anchors = [...vocal]
    .sort((a, b) => b.pitched - a.pitched || b.activeMeasures - a.activeMeasures)
    .slice(0, requested);
  const anchorIds = new Set(anchors.map((part) => part.id));
  const weakestPitched = Math.min(...anchors.map((part) => part.pitched));
  const weakestActive = Math.min(...anchors.map((part) => part.activeMeasures));
  const pitchedLimit = Math.floor(weakestPitched * 0.12);
  const activeLimit = Math.floor(weakestActive * 0.12);
  const removable = vocal.filter((part) => (
    !anchorIds.has(part.id)
    && part.pitched <= pitchedLimit
    && part.activeMeasures <= activeLimit
  ));

  let normalized = xml;
  for (const part of removable) normalized = removePart(normalized, part.id);
  const removableIds = new Set(removable.map((part) => part.id));
  const meaningful = vocal.filter((part) => !removableIds.has(part.id));
  const mergedPartIds = [];
  if (meaningful.length > requested) {
    const base = Math.floor(meaningful.length / requested);
    const extra = meaningful.length % requested;
    let cursor = 0;
    for (let groupIndex = 0; groupIndex < requested; groupIndex++) {
      const size = base + (groupIndex < extra ? 1 : 0);
      const group = meaningful.slice(cursor, cursor + size);
      cursor += size;
      if (group.length <= 1) continue;
      normalized = replacePartInner(normalized, group[0].id, mergePartGroup(group));
      for (const source of group.slice(1)) {
        normalized = removePart(normalized, source.id);
        mergedPartIds.push(source.id);
      }
    }
  }
  const vocalAfter = meaningful.length - mergedPartIds.length;
  return {
    xml: normalized,
    changed: removable.length > 0 || mergedPartIds.length > 0,
    vocalPartsBefore: vocal.length,
    vocalPartsAfter: vocalAfter,
    removedPartIds: removable.map((part) => part.id),
    mergedPartIds,
  };
}
