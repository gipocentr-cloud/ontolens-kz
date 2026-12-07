/**
 * Решение по понятию (ТЗ 3.2, раздел 7; изменения № 1 и 2): дескриптор, остальные термины, определение.
 * Дескриптор — единственно верный термин понятия, один на язык; остальные термины — аскрипторы
 * (подлежат замене) или «другое понятие» (выделяются при принятии решения).
 */
import { termKey } from '../corpus/normalize.js';
import { idPart } from '../corpus/glossary.js';

export const DECISION_STATUS = { draft: 'черновик', review: 'на оценке у эксперта', accepted: 'принято' };
export const TERM_MARK = { ascriptor: 'аскриптор — заменить на дескриптор', other: 'это другое понятие' };
export const KK_STATUS = { none: 'не назначен', proposed: 'предложен', confirmed: 'подтверждён экспертом' };

/** Черновик решения по умолчанию: дескриптор — термин действующего документа высшего ранга. */
export function draftDecision(e) {
  const others = {};
  for (const t of e.terms) if (t.key !== e.defaultTerm) others[t.key] = 'ascriptor';
  const first = e.defs[0];
  const kk = (e.terms.find((t) => t.key === e.defaultTerm) || {}).kk || [];
  return {
    descriptor: { ru: e.defaultTermText, short: '', kk: { term: kk.length === 1 ? kk[0] : '', status: kk.length === 1 ? 'proposed' : 'none' }, en: { term: '', status: 'none' } },
    others, definition: first ? { mode: 'doc', def: first.id } : { mode: 'new', text: '' }, basis: '', status: 'draft',
  };
}

/**
 * Проверка решения перед принятием.
 * @returns {errors: [], warnings: []}
 */
export function validateDecision(dec, e, idx) {
  const errors = [], warnings = [];
  const d = dec || {};
  const ru = d.descriptor && d.descriptor.ru ? d.descriptor.ru.trim() : '';
  if (!ru) errors.push('Не выбран дескриптор на русском.');
  const k = termKey(ru);
  if (ru) {
    const owners = [...(idx.byTermKey.get(k) || [])].filter((id) => id !== e.id);
    if (owners.length) errors.push(`«${ru}» — термин другого понятия (${owners.map((id) => '«' + idx.concepts.get(id).display + '»').join(', ')}). Сначала разберите проблему «один термин у разных понятий».`);
    for (const o of idx.list) {
      if (o.id === e.id || !o.decision || o.decision.status !== 'accepted') continue;
      if (termKey(o.decision.descriptor.ru) === k) errors.push(`«${ru}» уже дескриптор понятия «${o.display}».`);
    }
  }
  const sk = d.descriptor && d.descriptor.short ? termKey(d.descriptor.short) : '';
  const unmarked = e.terms.filter((t) => t.key !== k && t.key !== sk && !(d.others && d.others[t.key]));
  if (unmarked.length) errors.push(`Не отмечены термины: ${unmarked.map((t) => '«' + t.text + '»').join(', ')}.`);
  const def = d.definition || {};
  if (def.mode === 'doc' && !e.defs.some((x) => x.id === def.def)) errors.push('Не выбрано принятое определение.');
  if (def.mode === 'new' && !(def.text || '').trim()) errors.push('Не введена новая редакция определения.');
  if (def.mode === 'ref' && !(def.ref || '').trim()) errors.push('Не указано, на что ссылаться вместо определения.');
  if (!def.mode) errors.push('Не выбрано определение.');
  if (ru && k !== e.defaultTerm && !(d.basis || '').trim()) errors.push(`Дескриптор отличается от термина документа высшего ранга («${e.defaultTermText}») — укажите основание.`);
  if (d.descriptor && d.descriptor.short && termKey(d.descriptor.short) === k) warnings.push('Краткая форма совпадает с дескриптором.');
  const others = e.terms.filter((t) => d.others && d.others[t.key] === 'other');
  if (others.length && others.length === e.terms.filter((t) => t.key !== k).length && def.mode === 'doc') {
    const chosen = e.defs.find((x) => x.id === def.def);
    if (chosen && termKey(chosen.label.ru) !== k && d.others[termKey(chosen.label.ru)] === 'other') errors.push('Принятое определение относится к термину, который отмечен как «другое понятие».');
  }
  return { errors, warnings };
}

/**
 * Правки состояния для принятия решения: статус, слепок, выделение «других понятий».
 * @returns [{path, now}]
 */
export function acceptEdits(dec, e, who) {
  const edits = [];
  const k = termKey(dec.descriptor.ru);
  for (const t of e.terms) {
    if (t.key === k || dec.others[t.key] !== 'other') continue;
    const nid = 'C_split_' + idPart(t.text, 32) + '_' + e.id.slice(-6);
    for (const id of t.defs) edits.push({ path: ['overrides', id], now: nid });
    edits.push({ path: ['conceptNames', nid], now: t.text });
  }
  // слепок считается по составу понятия после выделения
  const keep = e.defs.filter((x) => !(dec.others[termKey(x.label.ru)] === 'other' && termKey(x.label.ru) !== k));
  const others = { ...dec.others };
  for (const t of e.terms) if (others[t.key] === 'other') delete others[t.key];
  const snap = snapOf(keep);
  edits.push({ path: ['decisions', e.id], now: { ...dec, others, status: 'accepted', snapshot: snap, acceptedBy: who, acceptedAt: new Date().toISOString() } });
  return edits;
}

function snapOf(defs) {
  const s = defs.map((d) => `${d.id}|${d.label.ru}|${d.text.ru}`).sort().join('\n');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h.toString(36);
}

/** Аскрипторы понятия по решению. */
export function ascriptorsOf(e) {
  const d = e.decision;
  if (!d || !d.descriptor) return [];
  const k = termKey(d.descriptor.ru);
  return e.terms.filter((t) => t.key !== k && (d.others || {})[t.key] !== 'other');
}
