/**
 * Сценарий заказчика: документы разных эпох, авторов и форматов → извлечение определений через MCP →
 * приём редактором → проблемы (дубли, термины, определения) → решения.
 * Корпус: tests/fixtures/make_epochs.py (TXT в cp1251 1987 г., PDF 2013 г., DOCX 2024 г.).
 * Редактор моделируется функциями приложения (checkItem, applyEdits, change) и записью work\ так же, как приложение.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { normalizeState, change } from '../src/term/state.js';
import { applyEdits, parseRunFile, checkItem, signature } from '../src/term/proposals.js';
import { corpusFromFiles } from '../src/corpus/glossary.js';
import { effectiveCorpus, buildIndex, findConcept } from '../src/term/build.js';
import { findProblems } from '../src/term/problems.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'tests', 'out'); mkdirSync(OUT, { recursive: true });
const R = { checks: [] };
const ok = (name, cond, extra) => { R.checks.push({ name, ok: !!cond, ...(extra !== undefined ? { extra } : {}) }); if (!cond) console.error('FAIL', name, extra !== undefined ? JSON.stringify(extra).slice(0, 700) : ''); };

// ---- хранилище: направление с пустым корпусом и тремя файлами в «Источник»
const V = '/tmp/ontolens-epochs';
rmSync(V, { recursive: true, force: true });
const DIR = join(V, 'OntoLensF_KONSTR'), VER = join(DIR, '261203-Konstr-v0.1');
mkdirSync(join(VER, 'corpus'), { recursive: true });
writeFileSync(join(VER, 'corpus', 'documents.csv'), 'doc_code;title;kind;status;year;replaces;rank\n');
execFileSync('python3', [join(ROOT, 'tests/fixtures/make_epochs.py'), join(DIR, 'Источник')]);

const transport = new StdioClientTransport({ command: process.execPath, args: [join(ROOT, 'mcp-dist/server/index.mjs')], env: { ...process.env, ONTOLENS_VAULT: V }, stderr: 'pipe' });
const client = new Client({ name: 'epochs', version: '1' });
await client.connect(transport);
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content && r.content[0] && r.content[0].text;
  let data = text; try { data = JSON.parse(text); } catch (e) { /* текст */ }
  return { err: !!r.isError, data, text };
};
const C = 'KONSTR';

// ---- редактор: принять все прошедшие проверку предложения запуска (как «Принять разом», документы — первыми)
function editor(runId, { only } = {}) {
  const work = join(VER, 'work');
  mkdirSync(work, { recursive: true });
  const read = (n) => existsSync(join(work, n)) ? JSON.parse(readFileSync(join(work, n), 'utf8')).state : {};
  const ctxSt = { state: normalizeState({ ...read('decisions.json'), ...read('domains.json') }), journal: [] };
  const files = readdirSync(join(VER, 'corpus')).filter((f) => /\.csv$/.test(f)).map((f) => ({ name: f, text: readFileSync(join(VER, 'corpus', f), 'utf8') }));
  const base = corpusFromFiles(files, { name: 'v0.1' });
  const run = parseRunFile(readFileSync(join(work, 'proposals', runId + '.json'), 'utf8'), runId + '.json');
  const order = { document: 0, docfile: 1, definition: 2 };
  const items = run.items.filter((it) => !it.check_errors && (!only || only.includes(it.kind))).sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9));
  const res = [];
  for (const it of items) {
    const idx = buildIndex(effectiveCorpus(base, ctxSt.state), ctxSt.state);
    const errs = checkItem(it, { idx, st: ctxSt.state, decided: new Map(), schemeCodes: new Set(ctxSt.state.scheme.items.map((x) => x.code)), runId });
    if (errs.length) { res.push({ id: it.id, kind: it.kind, errs }); continue; }
    const edits = applyEdits(it, { idx, st: ctxSt.state, runId });
    edits.push({ path: ['proposalStatus', runId, it.id], now: { status: 'accepted', ts: new Date().toISOString(), by: 'тест' } });
    change(ctxSt, edits, { action: 'proposal.accept', who: 'тест' });
    res.push({ id: it.id, kind: it.kind, accepted: true });
  }
  const { scheme, schemeHistory, assign, ...rest } = ctxSt.state;
  writeFileSync(join(work, 'domains.json'), JSON.stringify({ format: 'ontolens-term-domains/1', state: { scheme, schemeHistory, assign } }));
  writeFileSync(join(work, 'decisions.json'), JSON.stringify({ format: 'ontolens-term-work/1', state: rest }));
  const corpus = effectiveCorpus(base, ctxSt.state);
  const idx = buildIndex(corpus, ctxSt.state);
  return { res, corpus, idx, probs: findProblems(corpus, idx, ctxSt.state) };
}

// ======================================================== 1. документы
let r = await call('list_documents', { corpus: C });
ok('пустой корпус: три файла в «Источник» видны как непривязанные', !r.err && r.data.unbound_source_files.length === 3, r.data);
const files = r.data.unbound_source_files;
const F = (re) => files.find((f) => re.test(f));

r = await call('get_document_text', { corpus: C, doc: F(/SNiP/), from_clause: '1.2', to_clause: '1.2' });
ok('TXT в кодировке Windows-1251 читается без «кракозябр»', !r.err && /бетонная смесь - рационально/.test(r.data.text || ''), (r.data.text || r.text).slice(0, 200));
r = await call('get_document_text', { corpus: C, doc: F(/SP-T/), from_clause: '3.1', to_clause: '3.5' });
ok('PDF: пункты 3.1…3.5 с определениями', !r.err && /3\.1 бетонная смесь: Готовая/.test(r.data.text) && /3\.5 армирование/.test(r.data.text), (r.data.text || r.text).slice(0, 300));
r = await call('get_document_text', { corpus: C, doc: F(/SN-T/), outline: true });
ok('DOCX: «Приложение А» найдено как заголовок', !r.err && r.data.headings.some((h) => /^Приложение А/.test(h.line)), r.data.headings);

r = await call('start_run', { corpus: C, task: 'документы и определения: СНиП-Т 1987, СП-Т 2013, СН-Т 2024', model: 'claude-opus-5-5' });
const RUN1 = r.data.run_id;
const docs = [
  { file: F(/SNiP/), code: 'СНиП-Т 3.03.01-87', title: 'Несущие и ограждающие конструкции', kind_doc: 'СНиП', year: 1987, status: 'заменён', rank: 5 },
  { file: F(/SP-T/), code: 'СП-Т 5.03-107-2013', title: 'Бетонные и железобетонные конструкции', kind_doc: 'СП РК', year: 2013, status: 'действует', rank: 6 },
  { file: F(/SN-T/), code: 'СН-Т 5.03-07-2024', title: 'Несущие и ограждающие конструкции', kind_doc: 'СН РК', year: 2024, status: 'действует', rank: 5, replaces: 'СНиП-Т 3.03.01-87' },
];
for (const d of docs) {
  r = await call('add_document', { corpus: C, run_id: RUN1, confidence: 'high', ...d });
  ok(`add_document ${d.code}: предложение прошло проверку`, !r.err && r.data.items[0].ok, r.data);
}

// ======================================================== 2. определения в том же запуске (документы ещё не приняты)
const DEFS = {
  'СНиП-Т 3.03.01-87': [
    { clause: '1.2', term_ru: 'бетонная смесь', def_ru: 'рационально подобранная смесь вяжущего, заполнителей и воды до её уплотнения' },
    { clause: '1.2', term_ru: 'опалубка', def_ru: 'временная форма для укладки бетонной смеси' },
    { clause: '1.2', term_ru: 'защитный слой', def_ru: 'слой бетона от грани элемента до ближайшей поверхности арматуры' },
  ],
  'СП-Т 5.03-107-2013': [
    { clause: '3.1', term_ru: 'бетонная смесь', def_ru: 'Готовая к применению смесь вяжущего, заполнителей, воды и добавок до начала схватывания.' },
    { clause: '3.2', term_ru: 'опалубка', def_ru: 'Конструкция, обеспечивающая проектные форму и размеры монолитной конструкции.' },
    { clause: '3.3', term_ru: 'защитный слой бетона', def_ru: 'Толщина слоя бетона от грани элемента до ближайшей поверхности арматурного стержня.' },
    { clause: '3.4', term_ru: 'ЗСБ', def_ru: 'Защитный слой бетона.' },
    { clause: '3.5', term_ru: 'армирование', def_ru: 'Армирование конструкции арматурой.' },
  ],
  'СН-Т 5.03-07-2024': [
    { clause: '3.1', term_ru: 'бетонная смесь', def_ru: 'Смесь вяжущего, заполнителей, воды и добавок, готовая к укладке.' },
    { clause: '3.2', term_ru: 'опалубочная система', def_ru: 'Конструкция, обеспечивающая проектные форму и размеры монолитной конструкции.' },
    { clause: '3.3', term_ru: 'защитный слой бетона', def_ru: 'Толщина слоя бетона от грани элемента до ближайшей поверхности арматурного стержня.' },
    { clause: '3.4', term_ru: 'монолитная конструкция', def_ru: 'Конструкция, бетонируемая на месте строительства, которая должна иметь проектную прочность.' },
    { clause: '3.5', term_ru: 'несъёмная опалубка', def_ru: 'Опалубка, остающаяся в конструкции и не являющаяся извлекаемой после бетонирования.' },
  ],
};
for (const [doc, items] of Object.entries(DEFS)) {
  r = await call('propose_definitions', { corpus: C, run_id: RUN1, doc, items });
  ok(`определения ${doc} в одном запуске с документом проходят проверку`, !r.err && r.data.failed_check === 0, r.data.items && r.data.items.filter((x) => !x.ok));
}
r = await call('propose_definitions', { corpus: C, run_id: RUN1, doc: 'СП-Т 5.03-107-2013', items: [{ clause: '3.9', term_ru: 'арматура', def_ru: 'Стальные стержни, воспринимающие растяжение.' }] });
ok('выдуманное определение (нет в тексте нового документа) отсеяно', !r.err && r.data.failed_check === 1 && /нет в тексте/.test(r.data.items[0].errors.join()), r.data.items);

r = await call('finish_run', { corpus: C, run_id: RUN1 });
const rec = Object.fromEntries((r.data.reconciliation || []).map((x) => [x.doc, x]));
ok('сверка числа определений — и для документов, ещё не принятых редактором', Object.keys(rec).length === 3, r.data.reconciliation);
ok('сверка понимает старый стиль «термин - определение» (СНиП 1987)', rec['СНиП-Т 3.03.01-87'] && rec['СНиП-Т 3.03.01-87'].lines_term_definition === 3 && !rec['СНиП-Т 3.03.01-87'].note, rec['СНиП-Т 3.03.01-87']);
ok('сверка: сокращение в приложении не считается определением раздела 3', rec['СН-Т 5.03-07-2024'] && !rec['СН-Т 5.03-07-2024'].note, rec['СН-Т 5.03-07-2024']);

// ======================================================== 3. редактор принимает
let E = editor(RUN1);
ok('редактор принял 3 документа и 13 определений (документы — первыми)', E.res.filter((x) => x.accepted).length === 16, E.res.filter((x) => !x.accepted));
ok('в корпусе 3 документа, 13 определений', E.corpus.documents.length === 3 && E.idx.list.reduce((n, e) => n + e.defs.length, 0) === 13, { docs: E.corpus.documents.length });
const codes = (code) => E.probs.list.filter((p) => p.code === code);
const about = (code, re) => codes(code).some((p) => re.test(JSON.stringify(p)));
const summary = Object.fromEntries([...new Set(E.probs.list.map((p) => p.code))].map((c) => [c, codes(c).length]));
ok('Д1: «защитный слой бетона» дословно в СП 2013 и СН 2024', about('Д1', /защитный слой бетона/i), summary);
ok('K1: «бетонная смесь» в СП 2013 и СН 2024 расходится по существу — существенная', codes('K1').some((p) => /бетонная смесь/i.test(p.text) && /2013/.test(p.text) && /2024/.test(p.text) && p.severity === 'major'), codes('K1'));
ok('K8: СН 2024 заменяет СНиП 1987 и изменила определение «бетонной смеси»', about('K8', /бетонная смесь/i), codes('K8'));
ok('Д3: «опалубка» (СП) и «опалубочная система» (СН) — одинаковые определения', codes('Д3').some((p) => /опалубочная система/.test(p.text) && /опалубка/.test(p.text)), codes('Д3'));
ok('Д3: «защитный слой» (1987) и «защитный слой бетона» — близкие определения («слой/слоя»)', about('Д3', /защитный слой/i), summary);
ok('Т5: «защитный слой» — только в заменённом СНиП 1987', about('Т5', /защитный слой/i), summary);
ok('Т4: «ЗСБ» определено отдельно — это краткая форма «защитный слой бетона»', codes('Т4').some((p) => /краткая форма/.test(p.text) && /защитный слой бетона/.test(p.text)), codes('Т4'));
ok('О2: «армирование: Армирование…» — круг', about('О2', /армирование/i), summary);
ok('О3: «не являющаяся» в середине определения (СН, п. 3.5)', about('О3', /п\. 3\.5/), codes('О3'));
ok('О5: «должна» в определении (СН, п. 3.4)', about('О5', /п\. 3\.4/), codes('О5'));

// ======================================================== 4. MCP видит принятое, употребление, очереди
r = await call('corpus_summary', { corpus: C });
ok('сервер видит принятое: 3 документа, 13 определений', !r.err && r.data.volume.documents === 3 && r.data.volume.definitions === 13, r.data.volume);
r = await call('find_occurrences', { corpus: C, term: 'защитный слой бетона' });
ok('употребление «защитный слой бетона» по текстам документов с пунктами', !r.err && r.data.total >= 3 && r.data.documents.length >= 2 && r.data.documents.every((d) => d.hits.every((h) => h.clause)), r.data);
r = await call('find_occurrences', { corpus: C, term: 'опалубка' });
const snip = (r.data.documents || []).find((d) => /СНиП/.test(d.doc));
ok('употребление в TXT 1987 г.: «Опалубку снимают…» (падеж) с пунктом 2.2', snip && snip.hits.some((h) => h.clause === '2.2'), r.data);
r = await call('list_problems', { corpus: C, code: 'K1' });
ok('list_problems: расхождения (K) видны модели', !r.err && r.data.items.some((p) => /бетонная смесь/i.test(JSON.stringify(p))), r.data);
r = await call('get_queue', { corpus: C, kind: 'decisions' });
ok('очередь решений: «бетонная смесь» и «опалубка» ждут решения', !r.err && r.data.items.some((x) => /бетонная смесь/i.test(x.name)) && r.data.items.some((x) => /опалубк/i.test(x.name)), r.data.items && r.data.items.map((x) => x.name));

// ======================================================== 5. решения: объединение, дескриптор по рангу и году
r = await call('start_run', { corpus: C, task: 'решения: бетонная смесь, опалубка', model: 'claude-opus-5-5' });
const RUN2 = r.data.run_id;
r = await call('propose_merge', { corpus: C, run_id: RUN2, concepts: ['защитный слой бетона', 'ЗСБ', 'защитный слой'], confidence: 'high', basis: { doc: 'СП-Т 5.03-107-2013', clause: '3.4', quote: 'Защитный слой бетона' } });
ok('propose_merge «защитный слой бетона» + «ЗСБ» + «защитный слой» проходит', !r.err && r.data.items[0].ok, r.data.items);
E = editor(RUN2, { only: ['merge'] });
ok('после объединения одно понятие с тремя терминами', (() => { const c = findConcept(E.idx, 'защитный слой бетона'); return c && c.terms.length === 3; })(), E.res);
const zs = (await call('get_concept', { corpus: C, concept: 'защитный слой бетона' })).data;
r = await call('propose_decision', { corpus: C, run_id: RUN2, concept: 'защитный слой бетона', descriptor: { ru: 'защитный слой бетона', short: 'ЗСБ' }, others: { 'защитный слой': 'ascriptor' },
  definition: { mode: 'doc', def: (zs.definitions.find((d) => /2024/.test(d.doc)) || {}).id }, basis_text: 'термин СН-Т 2024; ЗСБ — краткая форма; «защитный слой» из заменённого СНиП' });
ok('решение: дескриптор с краткой формой «ЗСБ», «защитный слой» — аскриптор', !r.err && r.data.items[0].ok, r.data.items);
const bs = (await call('get_concept', { corpus: C, concept: 'бетонная смесь' })).data;
const def2024 = bs.definitions.find((d) => /2024/.test(d.doc));
r = await call('propose_decision', { corpus: C, run_id: RUN2, concept: 'бетонная смесь', descriptor: { ru: 'бетонная смесь' }, others: {},
  definition: { mode: 'doc', def: def2024 && def2024.id }, basis_text: 'СН-Т 2024 заменяет СНиП-Т 1987 и выше по рангу СП-Т 2013' });
ok('решение по «бетонной смеси»: определение из документа 2024 г.', !r.err && r.data.items[0].ok, r.data.items);
r = await call('propose_decision', { corpus: C, run_id: RUN2, concept: 'опалубочная система', descriptor: { ru: 'опалубочная система' }, others: { 'опалубка': 'ascriptor' },
  definition: { mode: 'new', text: 'x' }, basis_text: 'до объединения' });
ok('решение с термином чужого понятия отсеяно: «сначала объединение»', !r.err && !r.data.items[0].ok && /объединение/.test(r.data.items[0].errors.join()), r.data.items);
r = await call('propose_merge', { corpus: C, run_id: RUN2, concepts: ['опалубочная система', 'опалубка'], confidence: 'high', basis: { doc: 'СН-Т 5.03-07-2024', clause: '3.2', quote: 'обеспечивающая проектные форму и размеры' } });
E = editor(RUN2, { only: ['merge'] });
ok('«опалубка» и «опалубочная система» объединены', (() => { const c = findConcept(E.idx, 'опалубка'); return c && c.terms.length === 2; })(), E.res);
const op = (await call('get_concept', { corpus: C, concept: 'опалубочная система' })).data;
r = await call('propose_decision', { corpus: C, run_id: RUN2, concept: 'опалубочная система', descriptor: { ru: 'опалубочная система' }, others: { 'опалубка': 'ascriptor' },
  definition: { mode: 'doc', def: (op.definitions.find((d) => /2024/.test(d.doc)) || {}).id }, basis_text: 'термин документа высшего ранга и более поздний' });
ok('решение «опалубочная система», «опалубка» — аскриптор', !r.err && r.data.items[0].ok, r.data.items);
r = await call('finish_run', { corpus: C, run_id: RUN2 });
ok('второй запуск завершён: одна отсеянная проверка (решение до объединения)', !r.err && r.data.failed_check === 1, r.data);

await client.close();
writeFileSync(join(OUT, 'epochs-report.json'), JSON.stringify(R, null, 1));
const failed = R.checks.filter((c) => !c.ok);
console.log(JSON.stringify({ passed: R.checks.length - failed.length, failed: failed.map((c) => c.name) }, null, 1));
process.exit(failed.length ? 1 : 0);
