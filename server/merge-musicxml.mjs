/**
 * 多段 MusicXML 合并（治 Audiveris 把长谱切成多个"乐章"的坑）。
 *
 * Audiveris 遇到排版上像"新起一段"的地方会把一本书切成 mvt1/mvt2/…
 * 多个导出文件——用户的 100 小节谱子于是只剩第一段。这里按自然序把
 * 各段的小节逐声部拼回去，并全曲重新编号小节。
 *
 * 文本级手术（Audiveris 输出机器生成、结构规整），声部按文档顺序对位；
 * 任何一段的声部数对不上就放弃合并、退回只用第一段（宁可少不可错）。
 */

/** mvt2 排在 mvt10 前面的自然序 */
export function naturalSort(paths) {
  return [...paths].sort((a, b) =>
    a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' }),
  );
}

function extractParts(xml) {
  return [...xml.matchAll(/<part\s+[^>]*>([\s\S]*?)<\/part>/g)].map((m) => ({
    full: m[0],
    inner: m[1],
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

/**
 * @param {string[]} xmlTexts 按乐章顺序的各段 MusicXML 文本
 * @returns {{ xml: string, merged: number }} 合并结果与实际并入的段数
 */
export function mergeMusicXml(xmlTexts) {
  if (xmlTexts.length === 0) throw new Error('没有可合并的内容');
  if (xmlTexts.length === 1) return { xml: xmlTexts[0], merged: 1 };

  const base = xmlTexts[0];
  const baseParts = extractParts(base);
  const partCount = baseParts.length;
  if (partCount === 0) return { xml: base, merged: 1 };

  // 逐声部收集全部小节
  const measuresPerPart = baseParts.map((p) => extractMeasures(p.inner));
  let merged = 1;
  for (const text of xmlTexts.slice(1)) {
    const parts = extractParts(text);
    if (parts.length !== partCount) break; // 声部数对不上：后面的段不可信，就此打住
    parts.forEach((p, i) => measuresPerPart[i].push(...extractMeasures(p.inner)));
    merged++;
  }
  if (merged === 1) return { xml: base, merged: 1 };

  // 用第一段当骨架，替换每个 part 的小节序列（重新编号）
  let out = base;
  baseParts.forEach((p, i) => {
    const openTag = p.full.slice(0, p.full.indexOf('>') + 1);
    out = out.replace(p.full, `${openTag}${renumber(measuresPerPart[i]).join('')}</part>`);
  });
  return { xml: out, merged };
}
