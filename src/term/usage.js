/**
 * Употребление терминов в текстах документов (ТЗ 3.2, изменение № 2): справка при выборе дескриптора —
 * в каких документах и сколько раз встречается термин. Поиск по основам слов (падеж, число).
 * Ограничение: основы — грубая морфология, на составных терминах и омонимах возможны ошибки.
 */
import { stem } from '../corpus/normalize.js';
import { clausesOf, clauseAt, headingsOf } from './extract.js';

const WORD = /[0-9a-zа-яёәғқңөұүһі]+/gi;

/** Указатель текста: основы слов по порядку, позиции, номер абзаца. */
export function textIndex(lines) {
  const toks = [];
  lines.forEach((l, li) => {
    for (const m of l.matchAll(WORD)) toks.push({ s: stem(m[0].toLowerCase()), line: li, at: m.index, len: m[0].length });
  });
  const byStem = new Map();
  toks.forEach((t, i) => { (byStem.get(t.s) || byStem.set(t.s, []).get(t.s)).push(i); });
  return { lines, toks, byStem, clauses: clausesOf(lines), heads: headingsOf(lines) };
}

const termStems = (term) => [...String(term).matchAll(WORD)].map((m) => stem(m[0].toLowerCase())).filter(Boolean);

/**
 * Вхождения термина в тексте.
 * @returns {count, hits: [{clause, snippet}]} — не больше maxHits фрагментов
 */
export function findTerm(ix, term, maxHits = 5) {
  const ts = termStems(term);
  if (!ts.length) return { count: 0, hits: [] };
  const starts = ix.byStem.get(ts[0]) || [];
  let count = 0;
  const hits = [];
  for (const i of starts) {
    let ok = true;
    for (let k = 1; k < ts.length; k++) { const t = ix.toks[i + k]; if (!t || t.s !== ts[k] || t.line !== ix.toks[i].line) { ok = false; break; } }
    if (!ok) continue;
    count++;
    if (hits.length < maxHits) {
      const t0 = ix.toks[i], t1 = ix.toks[i + ts.length - 1];
      const line = ix.lines[t0.line];
      const a = Math.max(0, t0.at - 60), b = Math.min(line.length, t1.at + t1.len + 60);
      hits.push({ clause: clauseAt(ix.lines, t0.line, ix.clauses, ix.heads), snippet: (a > 0 ? '…' : '') + line.slice(a, b) + (b < line.length ? '…' : '') });
    }
  }
  return { count, hits };
}

/** Употребление всех терминов понятия по документам с текстом: [{term, docs: [{doc, count, hits}]}]. */
export function conceptUsage(e, indexes, maxHits = 3) {
  return e.terms.map((t) => {
    const docs = [];
    for (const [docId, ix] of indexes) {
      const r = findTerm(ix, t.text, maxHits);
      if (r.count) docs.push({ doc: docId, ...r });
    }
    docs.sort((a, b) => b.count - a.count);
    return { term: t.text, key: t.key, total: docs.reduce((s, d) => s + d.count, 0), docs };
  });
}
