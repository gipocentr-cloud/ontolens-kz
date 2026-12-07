/**
 * Выходы 3.2 (ТЗ 3.2, раздел 11; изменение № 2): сводный глоссарий (Markdown, CSV),
 * отчёт о корпусе (Markdown), онтология (Turtle), журнал (CSV).
 */
import { termKey } from '../corpus/normalize.js';
import { idPart } from '../corpus/glossary.js';
import { ascriptorsOf, KK_STATUS, DECISION_STATUS } from './decisions.js';
import { PROBLEM_TITLES, SEVERITY } from './problems.js';
import { ACTION_RU } from './state.js';

const SCHEME_STATUS = { draft: 'предварительная', approved: 'утверждена' };

function domainOrder(st) {
  const items = st.scheme.items;
  const top = items.filter((x) => !x.parent);
  const out = [];
  for (const t of top) { out.push(t); for (const c of items.filter((x) => x.parent === t.code)) out.push(c); }
  return out;
}

/** Принятое определение решения: текст и источник. */
export function acceptedDefinition(e, idx) {
  const d = e.decision && e.decision.definition;
  if (!d) return { text: '', source: '' };
  if (d.mode === 'doc') { const x = idx.defs.get(d.def); return x ? { text: x.text.ru, source: `${x.docCode}${x.clause ? ', п. ' + x.clause : ''}` } : { text: '', source: '' }; }
  if (d.mode === 'new') return { text: d.text, source: 'новая редакция' };
  return { text: '', source: 'см. ' + d.ref };
}

function rowsOf(idx, st) {
  const accepted = idx.list.filter((e) => e.status === 'accepted');
  return accepted.map((e) => {
    const dec = e.decision;
    const def = acceptedDefinition(e, idx);
    return {
      e, domain: e.assign && e.assign.main || '', ru: dec.descriptor.ru, short: dec.descriptor.short || '',
      kk: dec.descriptor.kk && dec.descriptor.kk.term || '', kkStatus: dec.descriptor.kk && dec.descriptor.kk.term ? (dec.descriptor.kk.status || 'proposed') : 'none',
      en: dec.descriptor.en && dec.descriptor.en.term || '', def: def.text, source: def.source,
      asc: ascriptorsOf(e).map((t) => t.text),
    };
  });
}

export function glossaryMarkdown(idx, st, meta = {}) {
  const rows = rowsOf(idx, st);
  const L = [];
  L.push(`# Сводный глоссарий${meta.name ? ': ' + meta.name : ''}`, '');
  L.push(`Дата: ${meta.date || localDate()}. Схема доменов: версия ${st.scheme.version}, ${SCHEME_STATUS[st.scheme.status] || st.scheme.status}.`);
  L.push(`Понятий с принятым решением: ${rows.length} из ${idx.list.length}. Казахские дескрипторы без подтверждения эксперта помечены «[не подтверждён]».`, '');
  const byDom = new Map();
  for (const r of rows) (byDom.get(r.domain) || byDom.set(r.domain, []).get(r.domain)).push(r);
  const sections = [...domainOrder(st).map((d) => [d.code, `${d.code}. ${d.title}`]), ['', 'Вне доменов']];
  for (const [code, title] of sections) {
    const rs = (byDom.get(code) || []).sort((a, b) => a.ru.localeCompare(b.ru, 'ru'));
    if (!rs.length) continue;
    L.push(`## ${title}`, '');
    for (const r of rs) {
      L.push(`**${r.ru}**${r.short ? ' (' + r.short + ')' : ''}`);
      const langs = [r.kk ? `kk: ${r.kk}${r.kkStatus === 'confirmed' ? '' : ' [не подтверждён]'}` : '', r.en ? `en: ${r.en}` : ''].filter(Boolean).join('; ');
      if (langs) L.push(langs);
      L.push(`${r.def || '—'}${r.source ? ' [' + r.source + ']' : ''}`);
      if (r.asc.length) L.push(`Не употреблять: ${r.asc.join('; ')}`);
      L.push('');
    }
  }
  const asc = rows.flatMap((r) => r.asc.map((a) => [a, r.ru])).sort((a, b) => a[0].localeCompare(b[0], 'ru'));
  if (asc.length) {
    L.push('## Указатель аскрипторов', '', '| Аскриптор | см. дескриптор |', '|---|---|');
    for (const [a, d] of asc) L.push(`| ${a} | ${d} |`);
    L.push('');
  }
  const rest = idx.list.filter((e) => e.status !== 'accepted');
  if (rest.length) L.push(`## Без принятого решения`, '', `${rest.length} понятий. Список — в отчёте о корпусе.`, '');
  return L.join('\n');
}

export function glossaryCsvRows(idx, st) {
  const out = [['domain', 'descriptor_ru', 'short', 'descriptor_kk', 'kk_status', 'descriptor_en', 'definition_ru', 'source', 'ascriptors', 'concept_id']];
  for (const r of rowsOf(idx, st).sort((a, b) => a.domain.localeCompare(b.domain) || a.ru.localeCompare(b.ru, 'ru'))) {
    out.push([r.domain, r.ru, r.short, r.kk, KK_STATUS[r.kkStatus] || r.kkStatus, r.en, r.def, r.source, r.asc.join('; '), r.e.id]);
  }
  return out;
}

export function reportMarkdown(corpus, idx, st, probs, vol, steps, meta = {}) {
  const L = [];
  L.push(`# Отчёт о корпусе${meta.name ? ': ' + meta.name : ''}`, '', `Дата: ${meta.date || localDate()}.${meta.version ? ' Версия: ' + meta.version + '.' : ''}`, '');
  L.push('## Объём', '', '| Показатель | Значение |', '|---|---|');
  L.push(`| Документов | ${vol.documents} |`, `| Определений | ${vol.definitions} |`, `| Понятий | ${vol.concepts} |`,
    `| Понятий с двумя и более определениями | ${vol.multiDef} |`, `| Понятий с двумя и более терминами | ${vol.multiTerm} |`, `| Знаков в определениях | ${vol.chars} |`, '');
  L.push('## Шаги', '', '| Шаг | Сделано |', '|---|---|');
  for (const s of steps) L.push(`| ${s.n}. ${s.title} | ${s.text} |`);
  L.push('');
  L.push(`## Схема доменов`, '', `Версия ${st.scheme.version}, ${SCHEME_STATUS[st.scheme.status] || st.scheme.status}.`, '', '| Домен | Понятий | Открытых проблем |', '|---|---|---|');
  const cnt = new Map(), pc = new Map();
  for (const e of idx.list) { const k = e.assign && e.assign.main || ''; cnt.set(k, (cnt.get(k) || 0) + 1); pc.set(k, (pc.get(k) || 0) + (probs.openByConcept.get(e.id) || 0)); }
  for (const d of domainOrder(st)) L.push(`| ${d.code}. ${d.title} | ${cnt.get(d.code) || 0} | ${pc.get(d.code) || 0} |`);
  L.push(`| Вне доменов | ${cnt.get('') || 0} | ${pc.get('') || 0} |`, '');
  L.push('## Открытые проблемы по видам', '', '| Код | Вид | Тяжесть | Открыто |', '|---|---|---|---|');
  const sev = {};
  for (const p of probs.open) sev[p.code] = sev[p.code] || p.severity;
  for (const code of Object.keys(probs.stats.byCode).sort()) L.push(`| ${code} | ${PROBLEM_TITLES[code]} | ${SEVERITY[sev[code]]} | ${probs.stats.byCode[code]} |`);
  L.push('', `Закрыто: ${probs.stats.closed}.`, '');
  const rest = idx.list.filter((e) => e.status !== 'accepted' && (e.terms.length > 1 || probs.openByConcept.get(e.id)));
  L.push('## Нерешённое', '', `Понятий, которым нужно решение: ${rest.length}.`, '');
  if (rest.length) {
    L.push('| Понятие | Термины | Домен | Открытых проблем | Решение |', '|---|---|---|---|---|');
    for (const e of rest.slice(0, 2000)) L.push(`| ${e.display} | ${e.terms.map((t) => t.text).join('; ')} | ${e.assign && e.assign.main || '—'} | ${probs.openByConcept.get(e.id) || 0} | ${e.decision ? DECISION_STATUS[e.status] || e.status : 'нет'} |`);
    if (rest.length > 2000) L.push('', `…и ещё ${rest.length - 2000}.`);
  }
  return L.join('\n');
}

const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n');
const lit = (s, lang) => `"${esc(s)}"${lang ? '@' + lang : ''}`;

/** Онтология глоссария: SKOS, домены — коллекции; аскрипторы — altLabel с пометкой «подлежит замене». */
export function glossaryTurtle(corpus, idx, st) {
  const NS = `http://ontogeo.kz/glossary/${idPart(corpus.name || 'corpus', 40)}#`;
  const L = [`@prefix : <${NS}> .`, '@prefix skos: <http://www.w3.org/2004/02/skos/core#> .', '@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .',
    '@prefix owl: <http://www.w3.org/2002/07/owl#> .', '@prefix dcterms: <http://purl.org/dc/terms/> .', '',
    `: a owl:Ontology ; rdfs:label ${lit('Глоссарий ' + (corpus.name || ''), 'ru')} .`, '',
    ':ascriptorNote a owl:AnnotationProperty ; rdfs:label "аскриптор: подлежит замене на дескриптор"@ru .',
    ':decisionStatus a owl:AnnotationProperty ; rdfs:label "статус решения"@ru .', ''];
  for (const d of st.scheme.items) {
    const mem = idx.list.filter((e) => e.assign && e.assign.main === d.code).map((e) => ':' + idPart(e.id, 60));
    L.push(`:dom_${idPart(d.code)} a skos:Collection ; skos:prefLabel ${lit(d.code + '. ' + d.title, 'ru')}${mem.length ? ' ;\n    skos:member ' + mem.join(' , ') : ''} .`);
  }
  L.push('');
  for (const e of idx.list) {
    const id = ':' + idPart(e.id, 60);
    const P = [`${id} a skos:Concept , owl:Class`];
    const dec = e.status === 'accepted' ? e.decision : null;
    if (dec) {
      P.push(`skos:prefLabel ${lit(dec.descriptor.ru, 'ru')}`);
      if (dec.descriptor.short) P.push(`skos:altLabel ${lit(dec.descriptor.short, 'ru')}`);
      if (dec.descriptor.kk && dec.descriptor.kk.term && dec.descriptor.kk.status === 'confirmed') P.push(`skos:prefLabel ${lit(dec.descriptor.kk.term, 'kk')}`);
      if (dec.descriptor.en && dec.descriptor.en.term) P.push(`skos:prefLabel ${lit(dec.descriptor.en.term, 'en')}`);
      for (const t of ascriptorsOf(e)) P.push(`skos:hiddenLabel ${lit(t.text, 'ru')}`, `:ascriptorNote ${lit(t.text, 'ru')}`);
      const def = acceptedDefinition(e, idx);
      if (def.text) P.push(`skos:definition ${lit(def.text, 'ru')}`);
      if (def.source) P.push(`dcterms:source ${lit(def.source)}`);
    } else {
      P.push(`skos:prefLabel ${lit(e.display, 'ru')}`);
      for (const t of e.terms) if (t.key !== termKey(e.display)) P.push(`skos:altLabel ${lit(t.text, 'ru')}`);
      if (e.defs[0] && e.defs[0].text.ru) P.push(`skos:definition ${lit(e.defs[0].text.ru, 'ru')}`);
    }
    P.push(`:decisionStatus ${lit(dec ? 'принято' : (e.decision ? DECISION_STATUS[e.status] || e.status : 'нет решения'), 'ru')}`);
    L.push(P.join(' ;\n    ') + ' .');
  }
  return L.join('\n') + '\n';
}

export function journalCsvRows(journal) {
  const out = [['ts', 'who', 'action', 'object', 'label', 'basis', 'path', 'was', 'now', 'revert_of']];
  for (const r of journal) for (const c of r.changes) out.push([r.ts, r.who, ACTION_RU[r.action] || r.action, r.obj, r.label, r.basis, c.path.join('/'), JSON.stringify(c.was ?? null), JSON.stringify(c.now ?? null), r.revertOf || '']);
  return out;
}

/** Дата по местному времени (ГГГГ-ММ-ДД): toISOString даёт UTC и после полуночи по Алматы показывает вчерашний день. */
export function localDate(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
