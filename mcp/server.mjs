/**
 * MCP-сервер OntoLens (ТЗ 3.2, раздел 8.2): Claude читает корпус в хранилище и записывает предложения.
 * Сервер не может принять предложение, изменить принятое решение, удалить что-либо или зафиксировать версию —
 * это делает человек в приложении OntoLens.
 *
 * Запуск: node server/index.mjs (stdio). Папка хранилища — переменная ONTOLENS_VAULT.
 */
import { sourceText } from '../src/term/verify.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { join } from 'node:path';
import http from 'node:http';
import { stat } from 'node:fs/promises';
import {
  vaultRoot, inside, fileLines, listCorpora, EMPTY_HINT, loadCorpus, refreshRuns, sourceFiles, docFile, documentLines, extractLines, textIndexOf, docTextMap,
  writeRun, readRun, nextRunId, checkItem, signature, SOURCE_DIR, normPath, writeAtomic, scanTasks,
} from './vault-node.mjs';
import { TASK_STATUS, OPEN, isStale, HOW_IT_WORKS, TASK_ID_RE } from '../src/term/tasks.js';
import { findConcept, findDoc, needsDecision, volume } from '../src/term/build.js';
import { PROBLEM_TITLES, SEVERITY, worstOf } from '../src/term/problems.js';
import { DECISION_STATUS, ascriptorsOf } from '../src/term/decisions.js';
import { KIND_RU, pendingSchemeOf } from '../src/term/proposals.js';
import { textRange, clausesOf, clauseAt, headingsOf } from '../src/term/extract.js';
import { findTerm } from '../src/term/usage.js';
import { foldText } from '../src/corpus/normalize.js';
import { STATUSES } from '../src/corpus/glossary.js';

/** Строка вида «[3.1] термин: определение» или старого вида «термин - определение;» (короткий термин). */
export function isDefinitionLine(l) {
  if (/^(Примечание|Пример|Note)/i.test(l)) return false;
  if (/^[^:]{2,120}\s*(\([^)]*\))?\s*:\s+\S/.test(l)) return true;
  const m = /^(?:\d+(?:\.\d+)*\.?\s+)?([^-–—:]{2,80}?)\s+[-–—]\s+\S.*[.;]$/.exec(l);
  return !!m && m[1].trim().split(/\s+/).length <= 6;
}

export const SERVER_VERSION = '3.2.26120705';
const NO_MODEL = '[текст не передаётся: у документа отметка «не отправлять в модель»]';

const ok = (data) => ({ content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 1) }] });
const fail = (e) => ({ isError: true, content: [{ type: 'text', text: String(e && e.message || e) }] });
const wrap = (fn) => async (args) => { try { return ok(await fn(args)); } catch (e) { return fail(e); } };
const today = () => { const d = new Date(); return String(d.getFullYear()).slice(2) + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0'); };

const noModel = (L, docId) => !!(L.state.docs[docId] && L.state.docs[docId].noModel);
const defView = (L, d) => ({ id: d.id, doc: d.docCode, clause: d.clause, term: d.label.ru, term_kk: d.label.kk || undefined, term_en: d.label.en || undefined,
  text: noModel(L, d.doc) ? NO_MODEL : d.text.ru, note: d.note || undefined });
const docView = (L, d) => ({ code: d.code, title: d.title, kind: d.kind, year: d.year, status: STATUSES[d.status] || d.status, rank: d.rank,
  confirmed: !!(L.state.docs[d.id] && L.state.docs[d.id].confirmed), no_model: noModel(L, d.id), file: docFile(L, d.id) || null,
  definitions: L.corpus.definitions.filter((x) => x.doc === d.id).length });
function conceptRow(L, e, withDefs) {
  const open = (L.probs.byConcept.get(e.id) || []).filter((p) => p.status === 'open');
  const defs = withDefs ? e.defs.slice(0, 3).map((d) => ({ doc: d.docCode, clause: d.clause || undefined, text: noModel(L, d.doc) ? NO_MODEL : (d.text.ru.length > 400 ? d.text.ru.slice(0, 400) + '…' : d.text.ru) })) : undefined;
  return { id: e.id, name: e.display, terms: e.terms.map((t) => t.text), domain: e.assign && e.assign.main || null, domain_unresolved: !!(e.assign && e.assign.unresolved),
    documents: e.docs.map((x) => L.idx.docs.get(x).code), definitions: e.defs.length, open_problems: open.map((p) => p.code), worst: worstOf(open) ? SEVERITY[worstOf(open)] : null,
    decision: e.decision ? (e.stale ? 'устарело' : DECISION_STATUS[e.status] || e.status) : 'нет', descriptor: e.descriptor || null, definition_texts: defs };
}
const page = (arr, offset = 0, limit = 50) => ({ total: arr.length, offset, limit, items: arr.slice(offset, offset + limit) });

export function makeServer() {
  const root = vaultRoot();
  const server = new McpServer({ name: 'ontolens', version: SERVER_VERSION }, {
    instructions: [
      'OntoLens — терминологическая работа по нормативным документам в хранилище моделей.',
      'Модель только предлагает: всё, что вы записываете, попадает в очередь «Предложения» приложения OntoLens, где редактор принимает или отклоняет.',
      'Порядок: list_corpora → corpus_summary → get_queue → чтение (get_document_text, get_concept, find_occurrences) → start_run → propose_* / flag_problem → finish_run.',
      'Дескриптор — единственно верный термин понятия; аскриптор — другой термин того же понятия, подлежащий замене. Принятое сокращение — краткая форма дескриптора.',
      'Каждое предложение снабжайте основанием: цитатой из текста с документом и пунктом. Цитата проверяется по тексту.',
      'Перед предложением вызовите list_rejections: не предлагайте то, что редактор уже отклонил.',
      'Длинный документ: get_document_text с outline=true (оглавление с offset) или find="…" (поиск), затем страница с нужного offset. Пути можно писать с \\ или /.',
      'КОМАНДА «РАБОТАЙ». Если пользователь пишет «работай» (или «за работу», «выполни задачи OntoLens», «что в очереди») — это просьба выполнить очередь задач OntoLens, пояснений не нужно: list_tasks → для каждой задачи по порядку take_task → выполнить её инструкцию инструментами OntoLens (свой start_run … finish_run на задачу) → complete_task (done с run_id и итогом в 1–2 предложения, или failed с причиной). В конце — короткий отчёт: что сделано по каждой задаче и что редактору разобрать в «Предложениях». Очередь пуста — так и скажите и предложите поставить задачу кнопкой в OntoLens.',
      'Очередь get_queue сразу даёт тексты определений: отдельный get_concept на каждое понятие не нужен.',
      'Домены одним запуском: corpus_summary (схема) → get_queue kind=domains → start_run → propose_domain пачками; понятие, которое не ложится в схему, — propose_domain_scheme (прежние домены и новый) в том же запуске и propose_domain с новым кодом → finish_run.',
    ].join('\n'),
  });
  const corpusArg = z.string().describe('Корпус: «OntoLensF_<направление>/<версия>» из list_corpora, имя версии или направления (тогда последняя версия)');
  const runArg = z.string().describe('id запуска из start_run');
  const conf = z.enum(['high', 'medium', 'low']).optional().describe('Уверенность; по умолчанию medium');
  const basis = z.object({ doc: z.string().optional(), clause: z.string().optional(), quote: z.string().optional() }).optional().describe('Основание: документ, пункт, цитата');

  // ======================================================== чтение
  server.registerTool('list_corpora', { title: 'Корпуса в хранилище', description: 'Версии с корпусом (corpus\\*.csv) в хранилище. Новые версии направления — первыми.', inputSchema: {},
    annotations: { readOnlyHint: true } }, wrap(async () => { const corpora = await listCorpora(root); return corpora.length ? { server_version: SERVER_VERSION, vault: root, corpora } : { server_version: SERVER_VERSION, vault: root, corpora, hint: EMPTY_HINT }; }));

  server.registerTool('corpus_summary', { title: 'Сводка корпуса', description: 'Шаги работы и счётчики, объём, схема доменов, документы с отметкой «не отправлять в модель», запуски предложений.',
    inputSchema: { corpus: corpusArg }, annotations: { readOnlyHint: true } }, wrap(async ({ corpus }) => {
    const L = await loadCorpus(root, corpus);
    const st = L.state, idx = L.idx, P = L.probs;
    const need = idx.list.filter((e) => needsDecision(e, P.openByConcept));
    const pend = L.runs.flatMap((r) => r.items.filter((it) => !(st.proposalStatus[r.run.id] || {})[it.id]));
    return {
      corpus: L.c.ref, volume: volume(L.corpus, idx, 0),
      steps: {
        documents: `${L.corpus.documents.filter((d) => st.docs[d.id] && st.docs[d.id].confirmed).length} из ${L.corpus.documents.length} подтверждены`,
        definitions: `${L.corpus.definitions.length} принято; предложений определений ждут ${pend.filter((x) => x.kind === 'definition').length}`,
        domains: `${idx.list.filter((e) => e.assign && e.assign.main && !e.assign.unresolved).length} из ${idx.list.length} понятий с доменом`,
        check: `${P.stats.open} открытых проблем, критических ${P.stats.critical}`,
        decisions: `${need.filter((e) => e.status === 'accepted').length} из ${need.length} понятий, которым нужно решение`,
      },
      scheme: { version: st.scheme.version, status: st.scheme.status === 'approved' ? 'утверждена' : 'предварительная', domains: st.scheme.items.map((x) => `${x.code}${x.parent ? ' (в ' + x.parent + ')' : ''}. ${x.title}`) },
      no_model_documents: L.corpus.documents.filter((d) => noModel(L, d.id)).map((d) => d.code),
      problems_by_code: Object.fromEntries(Object.entries(P.stats.byCode).map(([k, v]) => [`${k} ${PROBLEM_TITLES[k]}`, v])),
      runs: L.runs.map((r) => ({ id: r.run.id, task: r.run.task, items: r.items.length, waiting: r.items.filter((it) => !(st.proposalStatus[r.run.id] || {})[it.id]).length, finished: !!r.run.finished })),
    };
  }));

  server.registerTool('list_documents', { title: 'Документы корпуса', description: 'Реестр документов: ранг, статус, год, подтверждение, отметка «не отправлять в модель», файл текста. Плюс файлы в папках «Источник», ещё не привязанные к документам.',
    inputSchema: { corpus: corpusArg }, annotations: { readOnlyHint: true } }, wrap(async ({ corpus }) => {
    const L = await loadCorpus(root, corpus);
    const bound = new Set(L.corpus.documents.map((d) => docFile(L, d.id)).filter(Boolean));
    const files = (await sourceFiles(L)).filter((f) => !bound.has(f.file)).map((f) => f.file);
    return { documents: L.corpus.documents.slice().sort((a, b) => a.rank - b.rank).map((d) => docView(L, d)), unbound_source_files: files };
  }));

  server.registerTool('get_document_text', { title: 'Текст документа', description: 'Текст документа строками-абзацами; можно диапазон пунктов (from_clause…to_clause) и страницу по знакам. Для документа с отметкой «не отправлять в модель» — отказ.',
    inputSchema: { corpus: corpusArg, doc: z.string().describe('Обозначение документа или путь файла из unbound_source_files'), from_clause: z.string().optional(), to_clause: z.string().optional(),
      outline: z.boolean().optional().describe('Только оглавление: разделы, части, приложения с позицией (offset) в тексте'),
      find: z.string().optional().describe('Найти строку в тексте: позиции (offset), пункт и фрагменты, без текста целиком'),
      offset: z.number().int().min(0).optional(), limit: z.number().int().min(1000).max(60000).optional().describe('Знаков на страницу, по умолчанию 20000') }, annotations: { readOnlyHint: true } },
  wrap(async ({ corpus, doc, from_clause, to_clause, outline = false, find, offset = 0, limit = 20000 }) => {
    doc = normPath(doc);
    const L = await loadCorpus(root, corpus);
    let lines, label;
    const d = findDoc(L.idx, doc);
    if (d) {
      if (noModel(L, d.id)) throw new Error(`Документ ${d.code} отмечен «не отправлять в модель». Текст не передаётся; определения из него вводит редактор.`);
      lines = await documentLines(root, L, d.id);
      if (!lines) throw new Error(`У документа ${d.code} нет файла текста. Положите DOCX или PDF в папку «${SOURCE_DIR}» и привяжите на экране «Документы» или через add_document.`);
      label = d.code;
    } else {
      const f = (await sourceFiles(L)).find((x) => x.file === doc || x.name === doc);
      if (!f) throw new Error(`Нет документа или файла «${doc}». См. list_documents.`);
      lines = await extractLines(inside(root, f.abs));
      label = f.file;
    }
    if (outline || find) {
      const pos = [];
      let at = 0;
      for (const l of lines) { pos.push(at); at += l.length + 1; }
      const cl = clausesOf(lines);
      const clStart = new Set(cl.map((c) => c.start));
      const hd = headingsOf(lines);
      const clauseAtLine = (i) => clauseAt(lines, i, cl, hd);
      if (outline) {
        const heads = hd.filter((h) => !clStart.has(h.start)).map((h) => ({ offset: pos[h.start], line: h.line }));
        return { document: label, chars: at, clauses_found: cl.length, headings: heads.slice(0, 300), clauses_first: cl.slice(0, 30).map((c) => c.clause),
          note: 'Текст раздела: get_document_text с offset заголовка или from_clause/to_clause. Оглавление в начале документа тоже попадает в заголовки — берите вторые вхождения.' };
      }
      const q = foldText(find);
      const hits = [];
      lines.forEach((l, i) => { if (hits.length < 50 && foldText(l).includes(q)) hits.push({ offset: pos[i], clause: clauseAtLine(i), line: l.length > 240 ? l.slice(0, 240) + '…' : l }); });
      return { document: label, find, hits: hits.length, items: hits };
    }
    const text = textRange(lines, from_clause, to_clause);
    if (text == null) throw new Error(`Пункт «${from_clause || to_clause}» не найден. Пункты распознаются по номеру в начале абзаца («3.12», «A3G4»).`);
    const chunk = text.slice(offset, offset + limit);
    return { document: label, clauses_found: clausesOf(lines).length, chars: text.length, offset, next_offset: offset + limit < text.length ? offset + limit : null, text: chunk };
  }));

  server.registerTool('list_concepts', { title: 'Понятия', description: 'Понятия корпуса с фильтрами: домен (код, «none» — без домена), статус решения (none, draft, review, accepted, need), код проблемы, поиск по терминам.',
    inputSchema: { corpus: corpusArg, domain: z.string().optional(), status: z.string().optional(), problem: z.string().optional(), query: z.string().optional(), with_definitions: z.boolean().optional().describe('Добавить тексты определений (до трёх, до 400 знаков)'), offset: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(500).optional() },
    annotations: { readOnlyHint: true } }, wrap(async ({ corpus, domain, status, problem, query, with_definitions = false, offset = 0, limit = 100 }) => {
    const L = await loadCorpus(root, corpus);
    const q = foldText(query || '');
    const list = L.idx.list.filter((e) => {
      if (domain === 'none' && e.assign && e.assign.main && !e.assign.unresolved) return false;
      if (domain && domain !== 'none' && !(e.assign && e.assign.main === domain)) return false;
      if (status === 'need' && !(needsDecision(e, L.probs.openByConcept) && e.status !== 'accepted')) return false;
      if (status && status !== 'need' && e.status !== status) return false;
      if (problem && !(L.probs.byConcept.get(e.id) || []).some((p) => p.status === 'open' && p.code === problem)) return false;
      if (q && !e.terms.some((t) => foldText(t.text).includes(q))) return false;
      return true;
    });
    return page(list.map((e) => conceptRow(L, e, with_definitions)), offset, limit);
  }));

  server.registerTool('get_concept', { title: 'Понятие', description: 'Понятие полностью: термины по документам, определения (тексты из документов с отметкой «не отправлять в модель» скрыты), домен, проблемы, решение, употребление терминов в текстах.',
    inputSchema: { corpus: corpusArg, concept: z.string().describe('Термин или id понятия') }, annotations: { readOnlyHint: true } }, wrap(async ({ corpus, concept }) => {
    const L = await loadCorpus(root, corpus);
    const e = findConcept(L.idx, concept);
    if (!e) throw new Error(`Понятие «${concept}» не найдено или термин неоднозначен (тогда укажите id из list_concepts).`);
    const usage = [];
    for (const t of e.terms) {
      const docs = [];
      for (const d of L.corpus.documents) {
        const ix = await textIndexOf(root, L, d.id).catch(() => null);
        if (!ix) continue;
        const r = findTerm(ix, t.text, 0);
        if (r.count) docs.push({ doc: d.code, count: r.count });
      }
      usage.push({ term: t.text, total: docs.reduce((s, x) => s + x.count, 0), documents: docs });
    }
    const dec = e.decision;
    return {
      ...conceptRow(L, e),
      term_details: e.terms.map((t) => ({ term: t.text, documents: t.docs.map((x) => L.idx.docs.get(x).code), kk: t.kk, en: t.en, is_default: t.key === e.defaultTerm })),
      default_descriptor: e.defaultTermText,
      definitions: e.defs.map((d) => ({ ...defView(L, d), doc_rank: L.idx.docs.get(d.doc).rank, doc_status: STATUSES[L.idx.docs.get(d.doc).status], doc_year: L.idx.docs.get(d.doc).year })),
      problems: (L.probs.byConcept.get(e.id) || []).map((p) => ({ code: p.code, title: p.title, severity: SEVERITY[p.severity], status: p.status === 'open' ? 'открыта' : 'закрыта', text: p.text })),
      decision: dec ? { status: e.stale ? 'устарело' : DECISION_STATUS[e.status], descriptor: dec.descriptor, ascriptors: ascriptorsOf(e).map((t) => t.text), definition: dec.definition, basis: dec.basis } : null,
      usage_in_texts: usage,
    };
  }));

  server.registerTool('find_occurrences', { title: 'Употребление термина', description: 'Где в текстах документов встречается термин (с учётом падежа и числа): документ, число, фрагменты с пунктом. Для документов «не отправлять в модель» — только число.',
    inputSchema: { corpus: corpusArg, term: z.string(), doc: z.string().optional(), max_hits: z.number().int().min(0).max(50).optional() }, annotations: { readOnlyHint: true } },
  wrap(async ({ corpus, term, doc, max_hits = 5 }) => {
    const L = await loadCorpus(root, corpus);
    const docs = doc ? [findDoc(L.idx, doc)].filter(Boolean) : L.corpus.documents;
    if (doc && !docs.length) throw new Error(`Нет документа «${doc}».`);
    const out = [], noText = [];
    for (const d of docs) {
      const ix = await textIndexOf(root, L, d.id).catch(() => null);
      if (!ix) { noText.push(d.code); continue; }
      const r = findTerm(ix, term, noModel(L, d.id) ? 0 : max_hits);
      if (r.count) out.push({ doc: d.code, count: r.count, hits: noModel(L, d.id) ? NO_MODEL : r.hits });
    }
    return { term, total: out.reduce((s, x) => s + x.count, 0), documents: out.sort((a, b) => b.count - a.count), documents_without_text: noText,
      note: 'Поиск по основам слов: возможны ложные совпадения в составных терминах и омонимах.' };
  }));

  server.registerTool('list_problems', { title: 'Проблемы', description: 'Найденные проблемы: дубли (Д), замечания к терминам (Т) и определениям (О). Фильтры: код, тяжесть (critical, major, minor), домен, статус (open, closed, all).',
    inputSchema: { corpus: corpusArg, code: z.string().optional(), severity: z.enum(['critical', 'major', 'minor']).optional(), domain: z.string().optional(), status: z.enum(['open', 'closed', 'all']).optional(), offset: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(500).optional() },
    annotations: { readOnlyHint: true } }, wrap(async ({ corpus, code, severity, domain, status = 'open', offset = 0, limit = 100 }) => {
    const L = await loadCorpus(root, corpus);
    const list = L.probs.list.filter((p) => (status === 'all' || p.status === status) && (!code || p.code === code) && (!severity || p.severity === severity)
      && (!domain || p.concepts.some((c) => { const e = L.idx.concepts.get(c); return e && e.assign && e.assign.main === domain; })));
    return page(list.map((p) => ({ code: p.code, title: p.title, severity: SEVERITY[p.severity], status: p.status, concepts: p.concepts.map((c) => (L.idx.concepts.get(c) || { display: c }).display), text: p.text })), offset, limit);
  }));

  server.registerTool('get_queue', { title: 'Очередь работы', description: 'Что ждёт предложений. kind: definitions — документы с текстом, но без определений в корпусе; domains — понятия без домена; decisions — понятия, которым нужно решение; kk — принятые решения без казахского дескриптора. Понятия, по которым уже есть ожидающее предложение того же вида, не возвращаются — работу можно прервать и продолжить.',
    inputSchema: { corpus: corpusArg, kind: z.enum(['definitions', 'domains', 'decisions', 'kk']), domain: z.string().optional(), with_definitions: z.boolean().optional().describe('Тексты определений в каждой строке; по умолчанию да'), limit: z.number().int().min(1).max(500).optional() },
    annotations: { readOnlyHint: true } }, wrap(async ({ corpus, kind, domain, with_definitions = true, limit = 50 }) => {
    const L = await loadCorpus(root, corpus);
    const pendingFor = (k) => new Set([...L.pendingSig.values()].filter((x) => x.it.kind === k).map((x) => { const c = x.it.concept ? findConcept(L.idx, x.it.concept) : null; return c ? c.id : null; }).filter(Boolean));
    if (kind === 'definitions') {
      const pend = new Set([...L.pendingSig.values()].filter((x) => x.it.kind === 'definition').map((x) => foldText(x.it.doc)));
      const out = [];
      for (const d of L.corpus.documents) {
        if (noModel(L, d.id) || !docFile(L, d.id)) continue;
        const n = L.corpus.definitions.filter((x) => x.doc === d.id).length;
        if (n === 0 && !pend.has(foldText(d.code))) out.push({ doc: d.code, file: docFile(L, d.id) });
      }
      return { kind, items: out.slice(0, limit), total: out.length };
    }
    const dom = (e) => !domain || (e.assign && e.assign.main === domain);
    let list;
    if (kind === 'domains') { const p = pendingFor('domain'); list = L.idx.list.filter((e) => !(e.assign && e.assign.main && !e.assign.unresolved) && !p.has(e.id)); }
    else if (kind === 'decisions') { const p = pendingFor('decision'); list = L.idx.list.filter((e) => dom(e) && needsDecision(e, L.probs.openByConcept) && !e.decision && !p.has(e.id)); }
    else { list = L.idx.list.filter((e) => dom(e) && e.status === 'accepted' && e.kkStatus === 'none'); }
    return { kind, total: list.length, items: list.slice(0, limit).map((e) => conceptRow(L, e, with_definitions)) };
  }));

  server.registerTool('list_rejections', { title: 'Отклонённые предложения', description: 'Предложения, которые редактор отклонил, с причинами. Читайте перед новыми предложениями, чтобы не повторять.',
    inputSchema: { corpus: corpusArg, kind: z.string().optional(), limit: z.number().int().min(1).max(500).optional() }, annotations: { readOnlyHint: true } },
  wrap(async ({ corpus, kind, limit = 100 }) => {
    const L = await loadCorpus(root, corpus);
    const out = [];
    for (const r of L.runs) for (const it of r.items) {
      const s = (L.state.proposalStatus[r.run.id] || {})[it.id];
      if (s && s.status === 'rejected' && (!kind || it.kind === kind)) { const x = { ...it }; delete x.id; out.push({ run: r.run.id, reason: s.reason || '', proposal: x }); }
    }
    return { total: out.length, items: out.slice(-limit) };
  }));

  // ======================================================== запись предложений
  async function addItems(corpus, runId, items) {
    const L = await loadCorpus(root, corpus);
    const R = await readRun(L, runId);
    if (R.run.finished) throw new Error(`Запуск ${runId} уже завершён. Начните новый через start_run.`);
    const docText = await docTextMap(root, L);
    const schemeCodes = new Set(L.state.scheme.items.map((x) => x.code));
    for (const [k, pd] of L.pendingDocs) if (pd.file) { try { docText.set('pending:' + k, sourceText(await fileLines(root, L, pd.file))); } catch (e) { /* нет файла */ } }
    const ctx = { idx: L.idx, st: L.state, decided: new Map(L.decided), schemeCodes, runId, docText, pendingDocs: L.pendingDocs, allowPendingDocs: true,
      pendingScheme: pendingSchemeOf(L.runs, L.state), allowPendingScheme: true };
    const seen = new Set(R.items.map((x) => x.id));
    const res = [];
    let n = R.items.length;
    for (const raw of items) {
      const it = { ...raw, id: raw.id && !seen.has(raw.id) ? raw.id : 'p' + (++n) };
      seen.add(it.id);
      const errors = checkItem(it, ctx);
      const sig = signature(it);
      const dupPending = L.pendingSig.get(sig);
      if (dupPending && !errors.length) errors.push(`Такое же предложение уже ждёт решения (запуск ${dupPending.run}).`);
      if (errors.length) it.check_errors = errors;
      R.items.push(it);
      res.push({ id: it.id, kind: it.kind, ok: !errors.length, errors: errors.length ? errors : undefined });
    }
    await writeRun(L, R.run, R.items);
    await refreshRuns(L);
    const bad = res.filter((x) => !x.ok).length;
    return { run_id: runId, written: res.length, passed_check: res.length - bad, failed_check: bad, items: res,
      note: bad ? 'Не прошедшие проверку сохранены с причиной; редактор увидит их отдельно. Лучше исправить и предложить снова.' : 'Записано. Редактор разберёт на экране «Предложения».' };
  }

  server.registerTool('start_run', { title: 'Начать запуск', description: 'Начать запуск предложений: создаёт work\\proposals\\run-ГГММДД-N.json. Укажите задачу и свою модель.',
    inputSchema: { corpus: corpusArg, task: z.string().describe('Что делается: «извлечение определений из СП РК …», «домены D13»'), model: z.string().describe('Модель и версия, например claude-opus-5-5'), note: z.string().optional() } },
  wrap(async ({ corpus, task, model, note }) => {
    const L = await loadCorpus(root, corpus);
    const id = await nextRunId(L, today());
    await writeRun(L, { id, task, model, note: note || '', started: new Date().toISOString() }, []);
    await refreshRuns(L);
    return { run_id: id, file: `${L.c.ref}/work/proposals/${id}.json` };
  }));

  server.registerTool('finish_run', { title: 'Завершить запуск', description: 'Завершить запуск. Для извлечённых определений сверяет их число со строками вида «термин: определение» и «термин – определение» в тексте документа (в том числе документа, ещё не принятого редактором).',
    inputSchema: { corpus: corpusArg, run_id: runArg, note: z.string().optional() } }, wrap(async ({ corpus, run_id, note }) => {
    const L = await loadCorpus(root, corpus);
    const R = await readRun(L, run_id);
    R.run.finished = new Date().toISOString();
    if (note) R.run.note = [R.run.note, note].filter(Boolean).join(' · ');
    await writeRun(L, R.run, R.items);
    await refreshRuns(L);
    const byDoc = {};
    for (const it of R.items.filter((x) => x.kind === 'definition')) byDoc[it.doc] = (byDoc[it.doc] || 0) + 1;
    const recon = [];
    for (const [code, n] of Object.entries(byDoc)) {
      const d = findDoc(L.idx, code);
      const pd = d ? null : L.pendingDocs.get(foldText(code));
      const lines = d ? await documentLines(root, L, d.id).catch(() => null) : pd && pd.file ? await fileLines(root, L, pd.file).catch(() => null) : null;
      if (!lines) continue;
      const cand = lines.filter(isDefinitionLine).length;
      recon.push({ doc: code, proposed: n, lines_term_definition: cand, note: cand && Math.abs(cand - n) > Math.max(2, cand * 0.1) ? 'Число заметно расходится — проверьте пропуски или лишнее.' : undefined });
    }
    return { run_id, items: R.items.length, failed_check: R.items.filter((x) => x.check_errors).length, by_kind: R.items.reduce((m, x) => ({ ...m, [KIND_RU[x.kind] || x.kind]: (m[KIND_RU[x.kind] || x.kind] || 0) + 1 }), {}), reconciliation: recon };
  }));

  server.registerTool('add_document', { title: 'Добавить документ', description: `Предложить документ из файла в папке «${SOURCE_DIR}» (DOCX, PDF с текстовым слоем, TXT): реквизиты нового документа или привязка файла к документу, который уже есть в корпусе (тогда укажите его обозначение в code). Извлекает текст и сохраняет его рядом (<файл>.txt).`,
    inputSchema: { corpus: corpusArg, run_id: runArg, file: z.string().describe('Путь из list_documents.unbound_source_files или имя файла'), code: z.string().describe('Обозначение документа'),
      title: z.string().optional(), kind_doc: z.string().optional().describe('Вид: СН РК, СП РК, ТКН, закон…'), year: z.number().int().optional(), status: z.string().optional().describe('действует, проект, заменён, отменён'),
      rank: z.number().int().min(1).max(9).optional(), replaces: z.string().optional(), confidence: conf, basis } },
  wrap(async (a) => {
    const L = await loadCorpus(root, a.corpus);
    const want = normPath(a.file);
    const f = (await sourceFiles(L)).find((x) => x.file === want || x.name === want);
    if (!f) throw new Error(`Файл «${a.file}» не найден в папках «${SOURCE_DIR}» версии и направления.`);
    const lines = await extractLines(inside(root, f.abs));
    if (!/\.(txt|md)$/i.test(f.abs)) await writeAtomic(f.abs + '.txt', lines.join('\n')).catch(() => {});
    const existing = findDoc(L.idx, a.code);
    const item = existing
      ? { kind: 'docfile', doc: existing.code, file: f.file, confidence: a.confidence, basis: a.basis }
      : { kind: 'document', code: a.code, title: a.title, kind_doc: a.kind_doc, year: a.year, status: a.status, rank: a.rank, replaces: a.replaces, file: f.file, confidence: a.confidence, basis: a.basis };
    const r = await addItems(a.corpus, a.run_id, [item]);
    return { ...r, text: { paragraphs: lines.length, clauses: clausesOf(lines).length, chars: lines.join('\n').length } };
  }));

  const defItem = z.object({ clause: z.string().optional(), term_ru: z.string(), def_ru: z.string(), term_kk: z.string().optional(), def_kk: z.string().optional(), term_en: z.string().optional(), def_en: z.string().optional(),
    quote: z.string().optional(), note: z.string().optional(), confidence: conf });
  server.registerTool('propose_definitions', { title: 'Предложить определения', description: 'Термины и определения из документа — как в тексте, с номером пункта. def_ru — точный текст определения из документа (проверяется по тексту).',
    inputSchema: { corpus: corpusArg, run_id: runArg, doc: z.string(), items: z.array(defItem).min(1).max(500) } },
  wrap(async ({ corpus, run_id, doc, items }) => addItems(corpus, run_id, items.map((x) => ({ kind: 'definition', doc, ...x })))));

  server.registerTool('propose_domain_scheme', { title: 'Предложить схему доменов', description: 'Новая схема доменов (не глубже двух уровней) и соответствие старых кодов новым. Заменяет схему только после принятия редактором. Чтобы добавить домен, передайте всю схему: прежние домены и новый. После этого в том же запуске propose_domain может ссылаться на новые коды — такие предложения ждут приёма схемы.',
    inputSchema: { corpus: corpusArg, run_id: runArg, items: z.array(z.object({ code: z.string(), title: z.string(), parent: z.string().optional() })).min(1), mapping: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional(), basis_text: z.string().optional() } },
  wrap(async ({ corpus, run_id, items, mapping, basis_text }) => addItems(corpus, run_id, [{ kind: 'scheme', items, mapping, note: basis_text }])));

  server.registerTool('propose_domain', { title: 'Предложить домены', description: 'Домен понятия (код из схемы или из схемы, предложенной через propose_domain_scheme и ещё не разобранной) и, при необходимости, дополнительные. Пакетом до 500; все понятия корпуса можно распределить одним запуском: get_queue kind=domains (limit до 500) → propose_domain пачками → finish_run.',
    inputSchema: { corpus: corpusArg, run_id: runArg, items: z.array(z.object({ concept: z.string(), domain: z.string(), extra: z.array(z.string()).optional(), confidence: conf, basis })).min(1).max(500) } },
  wrap(async ({ corpus, run_id, items }) => addItems(corpus, run_id, items.map((x) => ({ kind: 'domain', ...x })))));

  server.registerTool('propose_merge', { title: 'Предложить объединение', description: 'Это одно понятие: термины разных понятий станут терминами первого.',
    inputSchema: { corpus: corpusArg, run_id: runArg, concepts: z.array(z.string()).min(2), confidence: conf, basis } },
  wrap(async ({ corpus, run_id, concepts, confidence, basis: b }) => addItems(corpus, run_id, [{ kind: 'merge', concepts, confidence, basis: b }])));

  server.registerTool('propose_split', { title: 'Предложить разделение', description: 'Термин понятия обозначает другое понятие: выделить его с определениями.',
    inputSchema: { corpus: corpusArg, run_id: runArg, concept: z.string(), term: z.string(), confidence: conf, basis } },
  wrap(async ({ corpus, run_id, concept, term, confidence, basis: b }) => addItems(corpus, run_id, [{ kind: 'split', concept, term, confidence, basis: b }])));

  server.registerTool('flag_problem', { title: 'Отметить проблему', description: `Замечание к термину или определению. Коды: ${Object.entries(PROBLEM_TITLES).map(([k, v]) => k + ' — ' + v).join('; ')}. Особенно Т6, О4, О6, О7 — их приложение само не находит. quote — цитата из определения.`,
    inputSchema: { corpus: corpusArg, run_id: runArg, items: z.array(z.object({ concept: z.string(), code: z.string(), def: z.string().optional().describe('id определения или «документ пункт»'), quote: z.string().optional(), note: z.string(), confidence: conf })).min(1).max(300) } },
  wrap(async ({ corpus, run_id, items }) => addItems(corpus, run_id, items.map((x) => ({ kind: 'problem', ...x })))));

  server.registerTool('propose_decision', { title: 'Предложить решение', description: 'Черновик решения по понятию: дескриптор (единственно верный термин; ru обязательно), краткая форма, kk/en; отметка каждого другого термина: ascriptor (заменить на дескриптор) или other (другое понятие); определение: из документа (def — id или «документ пункт»), новая редакция или ссылка; основание. Редактор принимает решение сам.',
    inputSchema: { corpus: corpusArg, run_id: runArg, concept: z.string(),
      descriptor: z.object({ ru: z.string(), short: z.string().optional(), kk: z.string().optional(), en: z.string().optional() }),
      others: z.record(z.string(), z.enum(['ascriptor', 'other'])),
      definition: z.object({ mode: z.enum(['doc', 'new', 'ref']), def: z.string().optional(), text: z.string().optional(), ref: z.string().optional() }),
      basis_text: z.string().describe('Почему этот дескриптор и это определение'), confidence: conf } },
  wrap(async (a) => addItems(a.corpus, a.run_id, [{ kind: 'decision', concept: a.concept, descriptor: a.descriptor, others: a.others, definition: a.definition, basis_text: a.basis_text, confidence: a.confidence }])));

  // ======================================================== очередь задач (3.2.4): кнопка в OntoLens → «работай» в Claude Desktop
  const PLAYBOOK = {
    documents: 'list_documents (файлы в «Источнике» без документа) → start_run → add_document на каждый файл → get_document_text → propose_definitions по каждому документу → finish_run.',
    merge: 'list_problems code=Д3 и code=Т4 → get_concept по спорным → start_run → propose_merge (одно понятие) с основанием; разные понятия не объединять → finish_run.',
    domains: 'corpus_summary (схема) → list_rejections kind=domain → get_queue kind=domains limit=500 → start_run → propose_domain пачками; не ложится в схему — propose_domain_scheme (прежние домены и новый) и propose_domain с новым кодом → finish_run.',
    decisions: 'get_queue kind=decisions → list_rejections kind=decision → start_run → propose_decision по каждому понятию (дескриптор, аскрипторы, определение, основание) → finish_run.',
    kk: 'get_queue kind=kk → find_occurrences / get_concept → start_run → propose_decision с descriptor.kk только по тексту документов; нет в документах — flag_problem с пометкой «нужен эксперт» → finish_run.',
  };
  const taskView = (x) => ({ task_id: x.task.id, corpus: x.ref, kind: x.task.kind, title: x.task.title, status: x.task.status, status_ru: TASK_STATUS[x.task.status],
    stale: isStale(x.task) || undefined, created: x.task.created, taken: x.task.taken, finished: x.task.finished, run_id: x.task.run_id, summary: x.task.summary });
  async function findTask(id) {
    if (!TASK_ID_RE.test(id || '')) throw new Error('Неверный task_id: ожидается вида task-ГГММДД-ЧЧММСС-<вид> из list_tasks.');
    const x = (await scanTasks(root)).find((y) => y.task.id === id);
    if (!x) throw new Error(`Задача ${id} не найдена в очереди (work\\tasks). Вызовите list_tasks.`);
    return x;
  }
  const saveTask = (x) => writeAtomic(x.file, JSON.stringify(x.task, null, 1));

  server.registerTool('list_tasks', { title: 'Очередь задач', description: 'Задачи, которые редактор поставил кнопкой «Поставить в очередь Claude» в приложении OntoLens. Вызывайте первым, когда пользователь пишет «работай». По умолчанию — только ждущие (в очереди и брошенные взятые); all=true — все, с выполненными.',
    inputSchema: { all: z.boolean().optional(), corpus: z.string().optional().describe('Только задачи этого корпуса') }, annotations: { readOnlyHint: true } },
  wrap(async ({ all = false, corpus }) => {
    let list = await scanTasks(root);
    if (corpus) { const c = normPath(corpus).toLowerCase(); list = list.filter((x) => x.ref.toLowerCase() === c || x.ref.toLowerCase().endsWith('/' + c) || x.ref.toLowerCase().startsWith(c + '/')); }
    const open = list.filter((x) => x.task.status === 'queued' || isStale(x.task));
    const busy = list.filter((x) => x.task.status === 'taken' && !isStale(x.task));
    return { to_do: open.map(taskView), in_progress_elsewhere: busy.map(taskView), done: all ? list.filter((x) => !OPEN.has(x.task.status)).map(taskView) : undefined,
      how: open.length ? 'По порядку: take_task → выполнить → complete_task. После всех — короткий отчёт пользователю.' : 'Очередь пуста. Скажите пользователю: задачу ставят кнопкой «Поставить в очередь Claude» в OntoLens (Сводка → «Что попросить у Claude дальше»).',
      about: HOW_IT_WORKS };
  }));

  server.registerTool('take_task', { title: 'Взять задачу', description: 'Взять задачу из очереди (статус «Claude выполняет»): возвращает корпус, инструкцию редактора и порядок работы. Затем сделайте работу и вызовите complete_task.',
    inputSchema: { task_id: z.string(), model: z.string().optional().describe('Ваша модель, например claude-opus-5-5') } },
  wrap(async ({ task_id, model }) => {
    const x = await findTask(task_id);
    if (x.task.status === 'done') throw new Error(`Задача ${task_id} уже выполнена (${x.task.finished}).`);
    if (x.task.status === 'taken' && !isStale(x.task)) throw new Error(`Задачу ${task_id} уже выполняет другой чат (с ${x.task.taken}). Возьмите следующую.`);
    Object.assign(x.task, { status: 'taken', taken: new Date().toISOString(), model: model || x.task.model });
    await saveTask(x);
    return { task_id, corpus: x.ref, kind: x.task.kind, title: x.task.title, instruction: x.task.instruction, steps: PLAYBOOK[x.task.kind],
      then: `start_run: corpus «${x.ref}», task «${x.task.title} (${task_id})». В конце — finish_run, затем complete_task с run_id.` };
  }));

  server.registerTool('complete_task', { title: 'Завершить задачу', description: 'Отметить задачу выполненной (done) или невыполненной (failed). summary — итог для редактора в 1–2 предложения: сколько предложений и что разобрать; для failed — причина.',
    inputSchema: { task_id: z.string(), status: z.enum(['done', 'failed']), run_id: z.string().optional(), summary: z.string().max(600) } },
  wrap(async ({ task_id, status, run_id, summary }) => {
    const x = await findTask(task_id);
    Object.assign(x.task, { status, finished: new Date().toISOString(), run_id: run_id || x.task.run_id, summary });
    await saveTask(x);
    const left = (await scanTasks(root)).filter((y) => y.task.status === 'queued' || isStale(y.task)).length;
    return { task_id, status, left_in_queue: left, next: left ? 'Возьмите следующую: list_tasks → take_task.' : 'Очередь пуста — отчитайтесь пользователю.' };
  }));

  server.registerPrompt('work', { title: 'Работай — выполнить очередь OntoLens', description: 'Взять все задачи, поставленные в приложении OntoLens, выполнить по порядку и отчитаться.' },
    () => ({ messages: [{ role: 'user', content: { type: 'text', text: 'работай' } }] }));

  return server;
}

/* ======================= связь с приложением (3.2.3): лампочка у кнопки «Отправить в Claude» =======================
   Пока Claude Desktop держит сервер запущенным, он слушает только 127.0.0.1:ONTOLENS_PORT (47616) и отвечает на
   GET /ontolens/hello: имя, версия и — если передан ?corpus= — есть ли такой корпус в хранилище («found» | «missing»).
   Ничего не принимает и не пишет; путь хранилища и содержимое корпусов наружу не отдаёт. ONTOLENS_LINK=off — выключить. */
export const LINK_PORT = +(process.env.ONTOLENS_PORT || 47616);
export function startLink(root, port = LINK_PORT) {
  const send = (res, code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Private-Network': 'true', 'Cache-Control': 'no-store' });
    res.end(obj == null ? '' : JSON.stringify(obj));
  };
  const srv = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') return send(res, 204, null);
    const u = new URL(req.url, 'http://127.0.0.1');
    if (req.method !== 'GET' || u.pathname !== '/ontolens/hello') return send(res, 404, { ok: false });
    const out = { ok: true, name: 'ontolens-mcp', version: SERVER_VERSION };
    const ref = (u.searchParams.get('corpus') || '').slice(0, 300);
    if (ref) {
      try {
        const want = normPath(ref).toLowerCase();
        const list = await listCorpora(root);
        let hit = list.some((c) => [c.ref, c.version, c.direction].filter(Boolean).some((x) => normPath(String(x)).toLowerCase() === want));
        // новая версия без корпуса (шаг «Начало работы») — есть папка версии: Claude её увидит через add_document
        if (!hit && !want.includes('..')) hit = await stat(join(root, ...normPath(ref).split('/'))).then((x) => x.isDirectory(), () => false);
        out.corpus = hit ? 'found' : 'missing';
      } catch (e) { out.corpus = 'missing'; }
    }
    send(res, 200, out);
  });
  srv.on('error', () => { /* порт занят (второй экземпляр) — без лампочки, инструменты работают */ });
  srv.listen(port, '127.0.0.1');
  return srv;
}

// запуск как процесс (stdio)
const isMain = process.argv[1] && /(server|index)\.m?js$/.test(process.argv[1]) && !process.env.ONTOLENS_MCP_NO_MAIN;
if (isMain) {
  const server = makeServer();
  await server.connect(new StdioServerTransport());
  if (process.env.ONTOLENS_LINK !== 'off') { try { startLink(vaultRoot()).unref(); } catch (e) { /* без лампочки */ } }
}
