/**
 * LLM 输出的防幻觉闸门（与服务器分开，便于单测）。
 *
 * 思路：模型可以自由组织语言，但它提到的每一个小节号都必须真的出现在诊断数据里。
 * 引用不存在的小节 = 它在编，整条输出作废——这比在提示词里写"不要编造"可靠得多。
 */

/** 诊断数据里出现过的全部小节号。 */
export function allowedMeasures(d) {
  const set = new Set();
  const add = (v) => {
    const n = Number(v);
    if (Number.isFinite(n)) set.add(n);
  };
  const addRange = (from, to) => {
    const a = Number(from);
    const b = Number(to);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return;
    for (let m = Math.min(a, b); m <= Math.max(a, b); m++) set.add(m);
  };

  if (d?.worstMeasure != null) add(d.worstMeasure);
  for (const e of d?.entryIssues ?? []) add(e?.measure);
  for (const b of d?.biasSpans ?? []) addRange(b?.fromMeasure, b?.toMeasure);
  for (const f of d?.fatigueSpans ?? []) addRange(f?.fromMeasure, f?.toMeasure);
  for (const p of d?.observation?.phrases ?? []) addRange(p?.fromMeasure, p?.toMeasure);
  for (const g of d?.observation?.detail ?? []) {
    for (const n of g?.notes ?? []) add(n?.measure);
  }
  for (const r of d?.recurring ?? []) add(r?.measure);
  return set;
}

/** 解析模型返回的 JSON；容忍 ```json 围栏和前后废话。 */
export function parseModelJson(raw) {
  if (typeof raw !== 'string') return null;
  const text = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try {
    return JSON.parse(text);
  } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try { return JSON.parse(m[0]); } catch { return null; }
  }
}

/**
 * 校验模型输出。
 * @returns {{ok: true, note, pattern, cites} | {ok: false, reason, bogus?}}
 */
export function validateModelOutput(parsed, allowed) {
  if (!parsed || typeof parsed.note !== 'string' || parsed.note.trim() === '') {
    return { ok: false, reason: 'format' };
  }
  const cites = Array.isArray(parsed.cites)
    ? parsed.cites.map(Number).filter(Number.isFinite)
    : [];
  const bogus = cites.filter((m) => !allowed.has(m));
  if (bogus.length > 0) return { ok: false, reason: 'hallucinated-measures', bogus };

  return {
    ok: true,
    note: parsed.note.trim(),
    pattern: typeof parsed.pattern === 'string' && parsed.pattern.trim() !== ''
      ? parsed.pattern.trim()
      : null,
    cites,
  };
}
