/**
 * Рабочий корпус и указатель понятий (ТЗ 3.2, разделы 4, 5.1, 7).
 * Корпус из глоссария + принятые предложения + объединения и разделения понятий.
 */
import { termKey, foldText } from '../corpus/normalize.js';

const STATUS_ORDER = { active: 0, unverified: 1, project: 2, replaced: 3, cancelled: 4 };

/** Корпус с учётом состояния работы. Не меняет исходный. */
export function effectiveCorpus(base, st) {
  // реквизиты, поправленные редактором на шаге «Документы»: ранг, статус, год
  const documents = [...base.documents, ...Object.values(st.added.docs || {})].map((d) => {
    const o = st.docs[d.id];
    if (!o) return d;
    const x = { ...d };
    if (o.rank != null && o.rank !== '') { x.rank = Number(o.rank); x.rankFromDefault = false; }
    if (o.status) x.status = o.status;
    if (o.year) x.year = Number(o.year);
    return x;
  });
  const baseC = new Map(base.concepts.map((c) => [c.id, c]));
  const definitions = [...base.definitions, ...Object.values(st.added.defs || {})]
    .map((d) => (st.overrides[d.id] ? { ...d, concept: st.overrides[d.id] } : d));
  const map = new Map();
  for (const d of definitions) {
    let c = map.get(d.concept);
    if (!c) {
      const b = baseC.get(d.concept);
      c = { id: d.concept, key: b ? b.key : termKey(d.label.ru), label_ru: st.conceptNames[d.concept] || (b ? b.label_ru : d.label.ru), labels: new Set() };
      map.set(d.concept, c);
    }
    c.labels.add(d.label.ru);
  }
  const concepts = [...map.values()].map((c) => ({ ...c, labels: [...c.labels] }));
  return { ...base, documents, definitions, concepts };
}

/** Документ — по рангу, статусу, году: лучший первым. */
export function docOrder(a, b) {
  return (a.rank - b.rank) || ((STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9)) || ((b.year || 0) - (a.year || 0));
}

/** Слепок понятия для отметки «решение устарело»: термины и тексты определений. */
export function snapshotOf(entry) {
  const s = entry.defs.map((d) => `${d.id}|${d.label.ru}|${d.text.ru}`).sort().join('\n');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h.toString(36);
}

/**
 * Указатель: понятия с терминами, определениями, документами, доменом и состоянием решения.
 * @returns {{concepts: Map, list: [], byTermKey: Map, docs: Map, defs: Map}}
 */
export function buildIndex(corpus, st) {
  const docs = new Map(corpus.documents.map((d) => [d.id, d]));
  const defs = new Map(corpus.definitions.map((d) => [d.id, d]));
  const byConcept = new Map();
  for (const d of corpus.definitions) (byConcept.get(d.concept) || byConcept.set(d.concept, []).get(d.concept)).push(d);
  const byTermKey = new Map();
  const concepts = new Map();
  for (const c of corpus.concepts) {
    const cdefs = (byConcept.get(c.id) || []).slice().sort((a, b) => docOrder(docs.get(a.doc), docs.get(b.doc)));
    const terms = new Map();
    for (const d of cdefs) {
      const k = termKey(d.label.ru);
      let t = terms.get(k);
      if (!t) { t = { text: d.label.ru, key: k, docs: [], defs: [], kk: new Set(), en: new Set(), bestRank: 99 }; terms.set(k, t); }
      if (!t.docs.includes(d.doc)) t.docs.push(d.doc);
      t.defs.push(d.id);
      if (d.label.kk) t.kk.add(d.label.kk);
      if (d.label.en) t.en.add(d.label.en);
      const doc = docs.get(d.doc);
      if (doc && doc.status !== 'replaced' && doc.status !== 'cancelled') t.bestRank = Math.min(t.bestRank, doc.rank);
    }
    const termList = [...terms.values()].map((t) => ({ ...t, kk: [...t.kk], en: [...t.en] }));
    for (const t of termList) (byTermKey.get(t.key) || byTermKey.set(t.key, new Set()).get(t.key)).add(c.id);
    // термин по умолчанию — из действующего документа высшего ранга (первое определение в порядке документов)
    const firstActive = cdefs.find((d) => { const x = docs.get(d.doc); return x && x.status !== 'replaced' && x.status !== 'cancelled'; }) || cdefs[0];
    const defaultTerm = firstActive ? termKey(firstActive.label.ru) : (termList[0] ? termList[0].key : '');
    const dec = st.decisions[c.id] || null;
    const entry = {
      id: c.id, label: c.label_ru, terms: termList, defs: cdefs, docs: [...new Set(cdefs.map((d) => d.doc))],
      defaultTerm, defaultTermText: (termList.find((t) => t.key === defaultTerm) || termList[0] || { text: c.label_ru }).text,
      assign: st.assign[c.id] || null, decision: dec,
    };
    entry.snapshot = snapshotOf(entry);
    entry.stale = !!(dec && dec.status === 'accepted' && dec.snapshot && dec.snapshot !== entry.snapshot);
    entry.status = !dec ? 'none' : entry.stale ? 'draft' : dec.status;
    entry.descriptor = dec && dec.descriptor && dec.descriptor.ru ? dec.descriptor.ru : null;
    entry.display = entry.descriptor || entry.defaultTermText;
    entry.kkStatus = dec && dec.descriptor && dec.descriptor.kk && dec.descriptor.kk.term ? (dec.descriptor.kk.status || 'proposed') : 'none';
    concepts.set(c.id, entry);
  }
  const list = [...concepts.values()];
  return { concepts, list, byTermKey, docs, defs };
}

/** Понятие по термину (точное совпадение ключа) или id. */
export function findConcept(idx, ref) {
  if (!ref) return null;
  if (idx.concepts.has(ref)) return idx.concepts.get(ref);
  const set = idx.byTermKey.get(termKey(ref));
  if (set && set.size === 1) return idx.concepts.get([...set][0]);
  return null;
}

/** Документ по коду или id. */
export function findDoc(idx, ref) {
  if (!ref) return null;
  if (idx.docs.has(ref)) return idx.docs.get(ref);
  const f = foldText(ref);
  for (const d of idx.docs.values()) if (foldText(d.code) === f) return d;
  return null;
}

/** Нужно ли понятию решение: несколько терминов, открытые проблемы или решение уже начато. */
export const needsDecision = (e, openByConcept) => e.terms.length > 1 || (openByConcept.get(e.id) || 0) > 0 || !!e.decision;

/** Объём корпуса (ТЗ 3.2, 4.1). */
export function volume(corpus, idx, pending) {
  const multiDef = idx.list.filter((e) => e.defs.length > 1).length;
  const multiTerm = idx.list.filter((e) => e.terms.length > 1).length;
  const chars = corpus.definitions.reduce((s, d) => s + (d.text.ru || '').length, 0);
  return {
    documents: corpus.documents.length, definitions: corpus.definitions.length, concepts: idx.list.length,
    multiDef, multiTerm, chars, pendingDefs: pending || 0,
  };
}
