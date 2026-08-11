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

// ── Claims 级硬审核（Hard Supervisor）────────────────────────────────────────
// 战略文档 §6：能用代码判的用代码。小节白名单挡"编造位置"，这里再挡三类
// "位置对但说错了"：进入方向说反、无证据断言"被带跑"、越界因果推断。
// 按句检查（句 = 一个 Claim 的近似）：只审"提到具体小节/具体断言"的句子，
// 不限制一般性表述的语言自由。

const EARLY_WORDS = /抢拍|提前|唱早|偏早|早了|来早/;
const LATE_WORDS = /滞后|唱晚|偏晚|拖后|晚了|来晚|迟了/;
/**
 * 禁越界因果（文档 §7"禁止越界"列）：这些是不可观测的生理/技术原因推断，
 * 系统只有音高帧，凭它断言这些 = 专业越界。只能陈述现象或建议教师确认。
 */
const FORBIDDEN_CAUSE = /气息(不足|不稳|没跟上|支撑|太浅)|横膈膜|声带|肺活量|喉[头位咙]|软腭|共鸣(位置|腔)|发声(方法|位置)错/;

/**
 * 检查文本里的关键断言与诊断数据是否一致。
 * @returns {string[]} 违规清单（空 = 通过）；每条是给 LLM 重写用的中文说明
 */
export function claimViolations(text, d) {
  const violations = [];
  if (typeof text !== 'string' || text === '') return violations;

  // 进入判定索引：小节 → 该小节的判定词集合（抢拍/滞后/漏进，main.ts 已译中文）
  const entryByMeasure = new Map();
  for (const e of d?.entryIssues ?? []) {
    const m = Number(e?.measure);
    if (!Number.isFinite(m)) continue;
    if (!entryByMeasure.has(m)) entryByMeasure.set(m, new Set());
    entryByMeasure.get(m).add(String(e?.verdict ?? ''));
  }
  const hasBias = (d?.biasSpans ?? []).length > 0;

  for (const sentence of text.split(/[。；;！!？?\n]/)) {
    if (sentence.trim() === '') continue;
    const measures = [...sentence.matchAll(/第\s*(\d+)\s*小节/g)].map((m) => Number(m[1]));

    // ① 进入方向：诊断说滞后，不能写成抢拍（反之亦然）
    for (const m of measures) {
      const verdicts = entryByMeasure.get(m);
      if (!verdicts) continue;
      if (EARLY_WORDS.test(sentence) && !verdicts.has('抢拍')) {
        violations.push(`第${m}小节的进入判定是「${[...verdicts].join('/')}」，不能描述为抢拍/提前`);
      }
      if (LATE_WORDS.test(sentence) && !verdicts.has('滞后')) {
        violations.push(`第${m}小节的进入判定是「${[...verdicts].join('/')}」，不能描述为滞后/偏晚`);
      }
    }

    // ② 偏向声部：诊断没有 biasSpans 就不能断言"被带跑"
    if (/带跑/.test(sentence) && !hasBias) {
      violations.push('诊断数据里没有偏向声部证据，不能断言"被带跑"');
    }

    // ③ 越界因果：只有音高帧，不能推断气息/声带等生理原因
    const cause = sentence.match(FORBIDDEN_CAUSE);
    if (cause) {
      violations.push(`「${cause[0]}」是不可观测的原因推断——只能陈述现象（如音高渐低），原因请建议教师当面确认`);
    }
  }
  return violations;
}

/**
 * 校验模型输出。
 * @returns {{ok: true, note, pattern, cites} | {ok: false, reason, bogus?, violations?}}
 */
export function validateModelOutput(parsed, allowed, diagnosis) {
  if (!parsed || typeof parsed.note !== 'string' || parsed.note.trim() === '') {
    return { ok: false, reason: 'format' };
  }
  const cites = Array.isArray(parsed.cites)
    ? parsed.cites.map(Number).filter(Number.isFinite)
    : [];
  const bogus = cites.filter((m) => !allowed.has(m));
  if (bogus.length > 0) {
    return {
      ok: false,
      reason: 'hallucinated-measures',
      bogus,
      violations: [`引用了诊断数据里不存在的小节：${bogus.join('、')}`],
    };
  }

  const note = parsed.note.trim();
  const pattern = typeof parsed.pattern === 'string' && parsed.pattern.trim() !== ''
    ? parsed.pattern.trim()
    : null;

  // Claims 级硬审核（传了诊断数据才启用；老调用方不传则跳过，保持兼容）
  if (diagnosis !== undefined) {
    const violations = claimViolations(`${note}\n${pattern ?? ''}`, diagnosis);
    if (violations.length > 0) return { ok: false, reason: 'claim-violations', violations };
  }

  return { ok: true, note, pattern, cites };
}
