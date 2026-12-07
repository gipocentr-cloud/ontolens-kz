/**
 * Предложения модели (ТЗ 3.2, разделы 5.3, 8.3, 8.4): формат ontolens-proposals/1, проверка, применение.
 *
 * Файл: {format, run: {id, task, model, started, note}, items: [{id, kind, …}]}
 * Виды: document, docfile, definition, domain, scheme, merge, split, problem, decision.
 * Модель только предлагает: применение — правки состояния, которые делает человек.
 */
import { termKey, foldText } from '../corpus/normalize.js';
import { idPart, defaultRank, normStatus } from '../corpus/glossary.js';
import { findConcept, findDoc } from './build.js';
import { PROBLEM_TITLES } from './problems.js';
import { normQuote } from './verify.js';

export const KIND_RU = {
  document: 'Реквизиты документа', docfile: 'Текст документа (файл)', definition: 'Определение из документа', domain: 'Домен понятия', scheme: 'Схема доменов',
  merge: 'Объединить понятия', split: 'Разделить понятие', problem: 'Замечание', decision: 'Решение по понятию',
};
export const CONF_RU = { high: 'высокая', medium: 'средняя', low: 'низкая' };

/** Разобрать файл предложений. Ошибки формата — исключением с понятным текстом. */
export function parseRunFile(text, fileName) {
  let j;
  try { j = JSON.parse(text); } catch (e) { throw new Error(`${fileName}: не JSON (${e.message})`); }
  if (!j || j.format !== 'ontolens-proposals/1') throw new Error(`${fileName}: нет поля format = "ontolens-proposals/1"`);
  if (!Array.isArray(j.items)) throw new Error(`${fileName}: нет списка items`);
  const run = { id: (j.run && j.run.id) || fileName.replace(/\.json$/i, ''), task: '', model: '', started: '', note: '', ...(j.run || {}), file: fileName };
  const items = j.items.map((it, i) => ({ ...it, id: String(it.id || 'i' + (i + 1)), kind: String(it.kind || ''), confidence: it.confidence || 'medium' }));
  const seen = new Set();
  for (const it of items) { if (seen.has(it.id)) throw new Error(`${fileName}: повторяется id предложения «${it.id}»`); seen.add(it.id); }
  return { run, items };
}

/** Подпись содержания — чтобы не принимать и не предлагать повторно то же самое. */
export function signature(it) {
  const p = { ...it };
  for (const k of ['id', 'confidence', 'basis', 'note', 'quote', 'check_errors']) delete p[k];
  const norm = (v) => (typeof v === 'string' ? foldText(v) : Array.isArray(v) ? v.map(norm) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, norm(v[k])])) : v);
  return JSON.stringify(norm(p));
}

const has = (text, quote) => !quote || foldText(text).includes(foldText(quote));

/**
 * Проверка одного предложения (ТЗ 3.2, 8.3). Правила детерминированы.
 * @param ctx {idx, st, decided: Map(signature → status), schemeCodes: Set}
 * @returns [строки ошибок]
 */
export function checkItem(it, ctx) {
  const { idx, st } = ctx;
  const err = [];
  const sig = signature(it);
  const prev = ctx.decided.get(sig);
  if (prev) err.push(prev === 'rejected' ? 'Такое же предложение уже отклонено.' : 'Такое же предложение уже принято.');
  const concept = (ref, label = 'понятие') => {
    const c = findConcept(idx, ref);
    if (!c) err.push(`Нет ${label === 'понятие' ? 'понятия' : label} «${ref || '—'}» в корпусе (или термин неоднозначен).`);
    return c;
  };
  switch (it.kind) {
    case 'document': {
      if (!(it.code || '').trim()) err.push('Нет обозначения документа.');
      else if (findDoc(idx, it.code)) err.push(`Документ «${it.code}» уже есть в корпусе.`);
      break;
    }
    case 'docfile': {
      const doc = findDoc(idx, it.doc);
      if (!doc) err.push(`Нет документа «${it.doc || '—'}» в корпусе.`);
      if (!(it.file || '').trim()) err.push('Не указан файл.');
      if (ctx.sourceFiles && it.file && !ctx.sourceFiles.has(it.file)) err.push(`Файла «${it.file}» нет в папке «Источник».`);
      break;
    }
    case 'definition': {
      const doc = findDoc(idx, it.doc);
      // документ, предложенный в запуске и ещё не принятый: сервер проверяет по его файлу, приложение просит сначала принять документ
      const pend = !doc && ctx.pendingDocs ? ctx.pendingDocs.get(foldText(it.doc || '')) : null;
      if (!doc && !pend) err.push(`Нет документа «${it.doc || '—'}» в корпусе.`);
      if (pend && !ctx.allowPendingDocs) err.push(`Сначала примите документ «${pend.code}» (предложен в запуске ${pend.run}).`);
      if (pend && ctx.docText && ctx.docText.get('pending:' + foldText(pend.code)) && (it.def_ru || '').trim() && !ctx.docText.get('pending:' + foldText(pend.code)).includes(normQuote(it.def_ru.trim()))) err.push(`Текста определения нет в тексте документа ${pend.code}.`);
      const term = (it.term_ru || '').trim(), def = (it.def_ru || '').trim();
      if (!term) err.push('Пустой термин.');
      if (!def) err.push('Пустое определение.');
      if (term && def && foldText(term) === foldText(def)) err.push('Определение совпадает с термином.');
      if (it.quote && !has(def, it.quote)) err.push('Цитаты нет в тексте определения.');
      // docText — текст, уже приведённый sourceText() (verify.js): без разметки MD и служебных комментариев конвертера
      if (doc && ctx.docText && ctx.docText.get(doc.id) && def && !ctx.docText.get(doc.id).includes(normQuote(def))) err.push(`Текста определения нет в тексте документа ${doc.code}.`);
      if (doc && term) {
        // уже в корпусе: тот же документ и термин (любой пункт) или тот же текст определения
        const fd = foldText(def);
        let same = null;
        for (const e of idx.list) for (const d of e.defs) {
          if (d.doc !== doc.id) continue;
          if (termKey(d.label.ru) === termKey(term) || (fd && foldText(d.text.ru) === fd)) { same = d; break; }
        }
        if (same) err.push(`В ${doc.code} это определение уже есть: «${same.label.ru}»${same.clause ? ', п. ' + same.clause : ''}.`);
      }
      break;
    }
    case 'domain': {
      concept(it.concept);
      // 3.2.3: домен из новой схемы, предложенной в том же или другом запуске, — «ждёт схему», а не ошибка
      const dom = (code, label) => {
        if (ctx.schemeCodes.has(code)) return;
        const ps = ctx.pendingScheme ? ctx.pendingScheme.get(code) : null;
        if (!ps) err.push(`Нет ${label} «${code || '—'}» в схеме.`);
        else if (!ctx.allowPendingScheme) err.push(`Сначала примите схему доменов (запуск ${ps.run}): в ней появляется домен «${code}».`);
      };
      dom(it.domain, 'домена');
      for (const x of it.extra || []) dom(x, 'дополнительного домена');
      break;
    }
    case 'scheme': {
      const items = it.items || [];
      if (!items.length) err.push('Пустая схема.');
      const codes = new Set();
      for (const x of items) {
        if (!x.code || !x.title) err.push('У домена нет кода или названия.');
        if (codes.has(x.code)) err.push(`Код домена «${x.code}» повторяется.`);
        codes.add(x.code);
      }
      for (const x of items) if (x.parent && !codes.has(x.parent)) err.push(`Родитель «${x.parent}» домена «${x.code}» не найден.`);
      for (const x of items) if (x.parent && items.find((y) => y.code === x.parent && y.parent)) err.push(`Домен «${x.code}» глубже двух уровней.`);
      break;
    }
    case 'merge': {
      const cs = (it.concepts || []).map((r) => concept(r));
      if ((it.concepts || []).length < 2) err.push('Для объединения нужно не меньше двух понятий.');
      if (cs.filter(Boolean).length >= 2 && new Set(cs.filter(Boolean).map((c) => c.id)).size < cs.filter(Boolean).length) err.push('Одно и то же понятие указано дважды.');
      break;
    }
    case 'split': {
      const c = concept(it.concept);
      if (c && !c.terms.some((t) => t.key === termKey(it.term || ''))) err.push(`У понятия нет термина «${it.term || '—'}».`);
      if (c && c.terms.length < 2) err.push('У понятия один термин — разделять нечего.');
      break;
    }
    case 'problem': {
      const c = concept(it.concept);
      if (!PROBLEM_TITLES[it.code]) err.push(`Неизвестный код замечания «${it.code || '—'}».`);
      if (c && it.quote) {
        const d = it.def ? c.defs.find((x) => x.id === it.def || (x.docCode + ' ' + x.clause) === it.def) : null;
        const texts = d ? [d.text.ru, d.label.ru] : c.defs.flatMap((x) => [x.text.ru, x.label.ru]);
        if (!texts.some((t) => has(t, it.quote))) err.push('Цитаты нет в определениях понятия.');
      }
      break;
    }
    case 'decision': {
      const c = concept(it.concept);
      const ru = it.descriptor && it.descriptor.ru ? it.descriptor.ru.trim() : '';
      if (!ru) err.push('Нет дескриптора на русском.');
      if (c && ru) {
        const owners = [...(idx.byTermKey.get(termKey(ru)) || [])].filter((id) => id !== c.id);
        if (owners.length) err.push(`«${ru}» — термин другого понятия.`);
        const marks = it.others || {};
        const byText = Object.fromEntries(Object.entries(marks).map(([k, v]) => [termKey(k), v]));
        const sk = it.descriptor.short ? termKey(it.descriptor.short) : '';
        const miss = c.terms.filter((t) => t.key !== termKey(ru) && t.key !== sk && !byText[t.key]);
        if (miss.length) err.push(`Предложение не покрывает термины: ${miss.map((t) => '«' + t.text + '»').join(', ')}.`);
        const alien = Object.keys(marks).filter((x) => !c.terms.some((t) => t.key === termKey(x)));
        if (alien.length) err.push(`Не термины этого понятия: ${alien.map((x) => '«' + x + '»').join(', ')}. Сначала предложите объединение понятий.`);
        if (c.decision && c.decision.status === 'accepted') err.push('По понятию уже принято решение — модель его не меняет.');
      }
      break;
    }
    default: err.push(`Вид «${it.kind || '—'}» не поддерживается.`);
  }
  return err;
}

/** Правки состояния для принятия предложения. ctx как в checkItem; who — кто принимает. */
export function applyEdits(it, ctx) {
  const { idx, st } = ctx;
  const edits = [];
  switch (it.kind) {
    case 'document': {
      const dr = defaultRank(it.kind_doc || it.title || it.code);
      const rank = Number(it.rank) || dr.rank;
      const id = 'D_' + idPart(it.code, 40);
      edits.push({ path: ['added', 'docs', id], now: { id, code: it.code, title: it.title || it.code, kind: it.kind_doc || dr.kind, status: normStatus(it.status),
        year: Number(it.year) || null, replaces: it.replaces || '', rank, rankFromDefault: !Number(it.rank), force: rank <= 5 ? 'обязательный' : 'добровольный', fromRun: ctx.runId, file: it.file || '' } });
      // редактор принял реквизиты документа — это и есть подтверждение (шаг 1)
      edits.push({ path: ['docs', id], now: { ...((ctx.st && ctx.st.docs[id]) || {}), confirmed: true } });
      break;
    }
    case 'docfile': {
      const doc = findDoc(idx, it.doc);
      edits.push({ path: ['docs', doc.id], now: { ...(st.docs[doc.id] || {}), file: it.file } });
      break;
    }
    case 'definition': {
      const doc = findDoc(idx, it.doc);
      const term = it.term_ru.trim();
      const c = findConcept(idx, term);
      const conceptId = c ? c.id : 'C_' + idPart(term);
      const id = `${doc.id}__${idPart(String(it.clause || it.id), 16)}__${idPart(term, 32)}`;
      edits.push({ path: ['added', 'defs', id], now: { id, concept: conceptId, doc: doc.id, docCode: doc.code, clause: String(it.clause || ''),
        label: { ru: term, kk: it.term_kk || '', en: it.term_en || '' }, text: { ru: it.def_ru.trim(), kk: it.def_kk || '', en: it.def_en || '' },
        note: it.note || '', alignment: 'auto', row: 0, fromRun: ctx.runId } });
      break;
    }
    case 'domain': {
      const c = findConcept(idx, it.concept);
      edits.push({ path: ['assign', c.id], now: { main: it.domain, extra: it.extra || [], schemeVersion: st.scheme.version } });
      break;
    }
    case 'scheme': {
      edits.push(...schemeReplaceEdits(st, it.items, it.mapping || {}));
      break;
    }
    case 'merge': {
      const cs = it.concepts.map((r) => findConcept(idx, r));
      const target = cs[0];
      for (const c of cs.slice(1)) for (const d of c.defs) edits.push({ path: ['overrides', d.id], now: target.id });
      break;
    }
    case 'split': {
      const c = findConcept(idx, it.concept);
      const t = c.terms.find((x) => x.key === termKey(it.term));
      const nid = 'C_split_' + idPart(t.text, 32) + '_' + c.id.slice(-6);
      for (const id of t.defs) edits.push({ path: ['overrides', id], now: nid });
      edits.push({ path: ['conceptNames', nid], now: t.text });
      break;
    }
    case 'problem': {
      const c = findConcept(idx, it.concept);
      const d = it.def ? c.defs.find((x) => x.id === it.def || (x.docCode + ' ' + x.clause) === it.def) : null;
      edits.push({ path: ['flags', ctx.runId + '/' + it.id], now: { code: it.code, concept: c.id, def: d ? d.id : '', quote: it.quote || '', note: it.note || '' } });
      break;
    }
    case 'decision': {
      const c = findConcept(idx, it.concept);
      const others = {};
      for (const [k, v] of Object.entries(it.others || {})) others[termKey(k)] = v === 'other' ? 'other' : 'ascriptor';
      let definition = { mode: 'new', text: '' };
      const def = it.definition || {};
      if (def.mode === 'doc') {
        const d = c.defs.find((x) => x.id === def.def || (x.docCode + ' ' + x.clause) === def.def || x.docCode === def.doc && x.clause === String(def.clause || ''));
        definition = d ? { mode: 'doc', def: d.id } : { mode: 'doc', def: '' };
      } else if (def.mode === 'new') definition = { mode: 'new', text: def.text || '' };
      else if (def.mode === 'ref') definition = { mode: 'ref', ref: def.ref || '' };
      const ds = it.descriptor || {};
      edits.push({ path: ['decisions', c.id], now: {
        descriptor: { ru: ds.ru, short: ds.short || '', kk: { term: ds.kk || '', status: ds.kk ? 'proposed' : 'none' }, en: { term: ds.en || '', status: ds.en ? 'proposed' : 'none' } },
        others, definition, basis: it.basis_text || (typeof it.basis === 'string' ? it.basis : '') || '', status: 'draft', fromRun: ctx.runId } });
      break;
    }
    default: break;
  }
  return edits;
}

/**
 * Замена схемы доменов (ТЗ 3.2, 5.4): новая версия; понятия переносятся, где соответствие однозначно,
 * остальные остаются с прежним кодом и попадают в очередь «Уточнить домен».
 * mapping: {старый код → новый код | [новые коды]}
 */
export function schemeReplaceEdits(st, items, mapping = {}) {
  const edits = [];
  const v = st.scheme.version + 1;
  const codes = new Set(items.map((x) => x.code));
  edits.push({ path: ['schemeHistory', String(st.schemeHistory.length)], now: { version: st.scheme.version, status: st.scheme.status, items: st.scheme.items, replaced: new Date().toISOString() } });
  edits.push({ path: ['scheme'], now: { version: v, status: 'draft', items: items.map((x) => ({ code: x.code, title: x.title, parent: x.parent || '' })) } });
  for (const [cid, a] of Object.entries(st.assign)) {
    if (!a || !a.main) continue;
    let target = mapping[a.main];
    if (target == null && codes.has(a.main)) target = a.main;
    const one = Array.isArray(target) ? (target.length === 1 ? target[0] : null) : target;
    const extra = (a.extra || []).map((x) => (Array.isArray(mapping[x]) ? (mapping[x].length === 1 ? mapping[x][0] : null) : (mapping[x] ?? (codes.has(x) ? x : null)))).filter(Boolean);
    if (one && codes.has(one)) edits.push({ path: ['assign', cid], now: { main: one, extra, schemeVersion: v } });
    else edits.push({ path: ['assign', cid], now: { ...a, extra, unresolved: true, candidates: Array.isArray(target) ? target : [] } });
  }
  return edits;
}

/**
 * Выборка для ручной проверки извлечённых определений: 10 или 5 % — что больше (детерминированно по запуску).
 * С 3.2.2 — только для документов без текста: где текст есть, сверку делает verifyDefinition (verify.js).
 */
export function sampleIds(ids, seed) {
  const n = Math.min(ids.length, Math.max(10, Math.ceil(ids.length * 0.05)));
  let x = 0;
  for (const c of String(seed)) x = (Math.imul(x, 31) + c.charCodeAt(0)) >>> 0;
  const rnd = () => { x = (Math.imul(x ^ (x >>> 15), 2246822507) + 0x9e3779b9) >>> 0; return x / 4294967296; };
  const a = ids.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, n);
}

/** Коды доменов из схем, предложенных в запусках и ещё не разобранных редактором: код → {run, item}. */
export function pendingSchemeOf(runs, st) {
  const m = new Map();
  for (const r of runs) for (const it of r.items) {
    if (it.kind !== 'scheme' || it.check_errors || (st.proposalStatus[r.run.id] || {})[it.id]) continue;
    for (const x of it.items || []) if (x && x.code) m.set(x.code, { run: r.run.id, item: it.id });
  }
  return m;
}

/** Документы, предложенные в запусках и ещё не разобранные редактором: обозначение (свёрнутое) → {code, run, file}. */
export function pendingDocsOf(runs, st) {
  const m = new Map();
  for (const r of runs) for (const it of r.items) {
    if (it.kind !== 'document' || it.check_errors || (st.proposalStatus[r.run.id] || {})[it.id]) continue;
    m.set(foldText(it.code || ''), { code: it.code, run: r.run.id, file: it.file || '' });
  }
  return m;
}
