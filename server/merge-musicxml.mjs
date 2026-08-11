/**
 * 多段 MusicXML 合并（治 Audiveris 把长谱切成多个"乐章"的坑）。
 *
 * Audiveris 遇到排版上像"新起一段"的地方会把一本书切成 mvt1/mvt2/…
 * 多个导出文件——用户的 100 小节谱子于是只剩第一段。这里把各段的
 * 小节逐声部拼回去，并全曲重新编号小节。
 *
 * 各段的声部数经常不一致（钢琴前奏段只有 Piano、某段多认出一条谱表），
 * 按文档位置硬对齐必错。改为按声部"特征"跨段配对——(声部名, 谱表数,
 * 首个谱号序列)——配不上的位置用整小节休止符垫齐，保证所有声部的
 * 小节数相同、时间轴对齐。新出现的声部特征追加为新声部（前缀垫休止）。
 *
 * 文本级手术（Audiveris 输出机器生成、结构规整）。反正 OMR 结果必须
 * 人工校对，宁可多垫休止，不可错拼声部或丢小节。
 */

/**
 * Audiveris 在较空的页上会输出 <duration>0</duration> 的整小节休止——
 * OSMD 解析零时值直接从 VexFlow 抛 "duration is not valid: u"，整谱加载失败。
 * 逐声部跟踪 divisions/拍号，把零时值改写成满小节时值。
 */
export function fixZeroDurationRests(xml) {
  return xml.replace(/<part\s+[^>]*>[\s\S]*?<\/part>/g, (part) => {
    let div = 1;
    let beats = 4;
    let beatType = 4;
    return part.replace(/<measure[^>]*>[\s\S]*?<\/measure>/g, (measure) => {
      const d = measure.match(/<divisions>(\d+)<\/divisions>/);
      if (d) div = Number(d[1]);
      const b = measure.match(/<beats>(\d+)<\/beats>/);
      if (b) beats = Number(b[1]);
      const bt = measure.match(/<beat-type>(\d+)<\/beat-type>/);
      if (bt) beatType = Number(bt[1]);
      if (!measure.includes('<duration>0</duration>')) return measure;
      const full = Math.max(1, Math.round((div * beats * 4) / beatType));
      return measure.replace(/(<note>[\s\S]*?<rest[^>]*>[\s\S]*?)<duration>0<\/duration>/g, `$1<duration>${full}</duration>`);
    });
  });
}

/**
 * 各页起始小节号（从首个声部的 <print new-page> 标记读）。
 * 印刷小节号进不了 XML（OCR 当噪声丢了），页边界是仅存的对谱锚点：
 * 用户拿纸质谱对每页页首的印刷号，30 秒定位小节错位发生在哪一页。
 */
export function pageStartMeasures(xml) {
  const part = xml.match(/<part\s+[^>]*>[\s\S]*?<\/part>/)?.[0];
  if (!part) return [];
  const starts = [];
  let current = '';
  let firstSeen = false;
  for (const m of part.matchAll(/<measure[^>]*number="([^"]+)"|<print[^>]*new-page="yes"[^>]*\/?>/g)) {
    if (m[1] !== undefined) {
      current = m[1];
      if (!firstSeen) {
        starts.push(current); // 第 1 页 = 第一个小节
        firstSeen = true;
      }
    } else if (firstSeen) {
      starts.push(current); // new-page 出现在页首小节开头，此时 current 即该页首小节
    }
  }
  return starts;
}

/** mvt2 排在 mvt10 前面的自然序 */
export function naturalSort(paths) {
  return [...paths].sort((a, b) =>
    a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' }),
  );
}

function extractParts(xml) {
  return [...xml.matchAll(/<part\s+[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/part>/g)].map((m) => ({
    id: m[1],
    inner: m[2],
  }));
}

function extractMeasures(partInner) {
  return [...partInner.matchAll(/<measure[^>]*>[\s\S]*?<\/measure>/g)].map((m) => m[0]);
}

/** 小节重新编号为 1..N（保持各声部对齐；implicit 弱起属性原样保留）。 */
function renumber(measures) {
  return measures.map((m, i) =>
    m.replace(/(<measure[^>]*?number=")[^"]*(")/, `$1${i + 1}$2`),
  );
}

/** part-list 里的 <score-part>，按 id 建索引（配声部名用）。 */
function extractScoreParts(xml) {
  const map = new Map();
  for (const m of xml.matchAll(/<score-part\s+[^>]*id="([^"]+)"[^>]*>[\s\S]*?<\/score-part>/g)) {
    map.set(m[1], m[0]);
  }
  return map;
}

/** 跨段合并会撞 id（每个文件都从 P1 编起）——乐器引用一并剥掉，单乐器声部无损。 */
function stripInstrumentRefs(xml) {
  return xml
    .replace(/<score-instrument[\s\S]*?<\/score-instrument>/g, '')
    .replace(/<midi-device[^>]*\/>|<midi-device[\s\S]*?<\/midi-device>/g, '')
    .replace(/<midi-instrument[\s\S]*?<\/midi-instrument>/g, '')
    .replace(/<instrument\s+[^>]*\/>/g, '');
}

/** 声部特征：跨段认"同一个声部"的依据。 */
function partSignature(scorePartXml, partInner) {
  const name = (scorePartXml?.match(/<part-name[^>]*>([\s\S]*?)<\/part-name>/)?.[1] ?? '')
    .trim().toLowerCase();
  const staves = partInner.match(/<staves>(\d+)<\/staves>/)?.[1] ?? '1';
  const firstMeasure = partInner.match(/<measure[^>]*>[\s\S]*?<\/measure>/)?.[0] ?? '';
  const clefs = [...firstMeasure.matchAll(/<sign>([A-Za-z]+)<\/sign>/g)].map((m) => m[1]).join('+');
  return `${name}|${staves}|${clefs}`;
}

/** 整小节休止（自带 divisions=1，不污染后续段自己声明的 divisions）。 */
function restMeasure(time) {
  const quarters = Math.max(1, Math.round((time.beats * 4) / time.beatType));
  return '<measure number="0"><attributes><divisions>1</divisions></attributes>'
    + `<note><rest measure="yes"/><duration>${quarters}</duration><voice>1</voice></note></measure>`;
}

/**
 * @param {string[]} xmlTexts 按乐章顺序的各段 MusicXML 文本
 * @returns {{ xml: string, merged: number, padded: number }}
 *   合并结果、实际并入的段数、垫入的休止小节总数
 */
export function mergeMusicXml(xmlTexts) {
  if (xmlTexts.length === 0) throw new Error('没有可合并的内容');
  if (xmlTexts.length === 1) return { xml: xmlTexts[0], merged: 1, padded: 0 };

  /** @type {Array<{ sig: string, scorePart: string, measures: string[] }>} */
  const slots = [];
  let total = 0; // 目前每个声部应有的小节数
  let merged = 0;
  let padded = 0;
  let time = { beats: 4, beatType: 4 }; // 垫休止用的拍号，逐段随谱更新

  for (const text of xmlTexts) {
    const scoreParts = extractScoreParts(text);
    const parts = extractParts(text);
    if (parts.length === 0) continue; // 空段（识别失败页）跳过

    const t = text.match(/<beats>(\d+)<\/beats>[\s\S]*?<beat-type>(\d+)<\/beat-type>/);
    if (t) time = { beats: Number(t[1]), beatType: Number(t[2]) };
    // ponytail: 拍号取段首、段内变拍不跟——垫的休止本就是占位，校对兜底

    // 配对策略：声部数与现有槽相同 → 按位置对齐（同一本书各页排版稳定，
    // 而 OMR 对谱号/声部名的识别每页都有噪声——按特征对会把噪声当新声部，
    // 一本 3 声部的谱拼出 8 个"声部"）；数量不等才退回特征匹配
    // （钢琴独奏页、声部中途加入等真实差异靠特征识别）。
    const taken = new Set();
    const assign = new Map(); // slotIndex → measures
    const positional = slots.length > 0 && parts.length === slots.length;
    parts.forEach((p, pi) => {
      let idx;
      if (positional) {
        idx = pi;
      } else {
        const sig = partSignature(scoreParts.get(p.id), p.inner);
        idx = slots.findIndex((s, i) => !taken.has(i) && s.sig === sig);
        if (idx === -1) {
          idx = slots.length;
          // 新声部：前面各段的位置垫整小节休止
          const prefix = Array.from({ length: total }, () => restMeasure(time));
          padded += total;
          slots.push({
            sig,
            scorePart: stripInstrumentRefs(scoreParts.get(p.id) ?? `<score-part id="X"><part-name></part-name></score-part>`),
            measures: prefix,
          });
        }
      }
      taken.add(idx);
      assign.set(idx, extractMeasures(stripInstrumentRefs(p.inner)));
    });

    const segCount = Math.max(...[...assign.values()].map((m) => m.length));
    slots.forEach((slot, i) => {
      const real = assign.get(i) ?? [];
      slot.measures.push(...real);
      const short = segCount - real.length; // 本段没这个声部（或小节偏少）→ 垫齐
      if (short > 0) {
        slot.measures.push(...Array.from({ length: short }, () => restMeasure(time)));
        padded += short;
      }
    });
    total += segCount;
    merged++;
  }

  if (merged <= 1 || slots.length === 0) return { xml: xmlTexts[0], merged: Math.max(1, merged), padded: 0 };

  // 以第一段的文档头当骨架，part-list 与各 part 全部重建（id 统一为 S1..Sn）
  const base = xmlTexts[0];
  const head = base.slice(0, base.search(/<part-list[\s>]/));
  const partList = '<part-list>'
    + slots.map((s, i) => s.scorePart.replace(/(<score-part\s+[^>]*id=")[^"]*(")/, `$1S${i + 1}$2`)).join('')
    + '</part-list>';
  const bodies = slots
    .map((s, i) => `<part id="S${i + 1}">${renumber(s.measures).join('')}</part>`)
    .join('');
  return { xml: `${head}${partList}${bodies}</score-partwise>`, merged, padded };
}
