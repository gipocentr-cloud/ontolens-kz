/**
 * MCP-сервер OntoLens 3.2.1 (ТЗ 3.2, раздел 8): собранный сервер (mcp-dist/server/index.mjs) запускается
 * клиентом MCP по stdio над копией хранилища. Проверяются чтение, запись предложений, проверка,
 * «не отправлять в модель», границы хранилища, тексты DOCX и PDF.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { cpSync, mkdirSync, rmSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'tests', 'out');
const SRC = process.argv[2] || '/home/claude/vault-fixture';
const DOCX = process.argv[3] || '/mnt/user-data/uploads/30051a5f-TKN_RK_TIMSO.docx';
const R = { checks: [] };
const ok = (name, cond, extra) => { R.checks.push({ name, ok: !!cond, ...(extra !== undefined ? { extra } : {}) }); if (!cond) console.error('FAIL', name, extra !== undefined ? JSON.stringify(extra).slice(0, 600) : ''); };

// неверная папка хранилища — понятная ошибка
{
  const t2 = new StdioClientTransport({ command: process.execPath, args: [join(ROOT, 'mcp-dist/server/index.mjs')], env: { ...process.env, ONTOLENS_VAULT: '/tmp/нет-такой-папки' }, stderr: 'pipe' });
  const c2 = new Client({ name: 't2', version: '1' });
  await c2.connect(t2);
  const rr = await c2.callTool({ name: 'list_corpora', arguments: {} });
  ok('неверная папка хранилища: ошибка называет путь', rr.isError && /Папка хранилища не найдена: .*нет-такой-папки/.test(rr.content[0].text), rr.content[0].text);
  await c2.close();
}

// копия хранилища + источники
const V = '/tmp/ontolens-mcp-vault';
rmSync(V, { recursive: true, force: true });
cpSync(SRC, V, { recursive: true });
const VER = join(V, 'OntoLensF_TIMSO', '261116-TimsoOnt-KZ-v0.2.1');
mkdirSync(join(VER, 'Источник'), { recursive: true });
cpSync(DOCX, join(VER, 'Источник', 'TKN_RK_TIMSO.docx'));
execFileSync('python3', ['-c', `
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
import glob
pdfmetrics.registerFont(TTFont('DV', glob.glob('/usr/share/fonts/**/DejaVuSans.ttf', recursive=True)[0]))
c = canvas.Canvas('${join(VER, 'Источник', 'SP_test.pdf')}'); c.setFont('DV', 11); y = 800
for l in ['СП РК 1.02-99 Тестовый свод правил', '3 Термины и определения', '3.1 информационная модель: цифровое представление строительного объекта.', '3.2 заказчик: лицо, заказывающее строительство.', '4 Общие положения', '4.1 Заказчик передаёт информационную модель эксплуатирующей организации.']:
    c.drawString(50, y, l); y -= 18
c.save()`]);
writeFileSync(join(V, 'outside-secret.txt'), 'секрет вне хранилища');

const transport = new StdioClientTransport({ command: process.execPath, args: [join(ROOT, 'mcp-dist/server/index.mjs')], env: { ...process.env, ONTOLENS_VAULT: join(V) }, stderr: 'pipe' });
const client = new Client({ name: 'ontolens-test', version: '1' });
await client.connect(transport);
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content && r.content[0] && r.content[0].text;
  let data = text; try { data = JSON.parse(text); } catch (e) { /* текст */ }
  return { err: !!r.isError, data, text };
};
const C = 'OntoLensF_TIMSO/261116-TimsoOnt-KZ-v0.2.1';

const tools = (await client.listTools()).tools.map((t) => t.name);
ok('сервер отдаёт 20 инструментов раздела 8.2', tools.length === 20 && ['corpus_summary', 'get_document_text', 'find_occurrences', 'get_queue', 'list_rejections', 'propose_decision', 'add_document'].every((x) => tools.includes(x)), tools);
const manifestTools = JSON.parse(readFileSync(join(ROOT, 'mcp/manifest.json'), 'utf8')).tools.map((t) => t.name).sort();
ok('список инструментов в manifest.json совпадает с сервером', JSON.stringify(manifestTools) === JSON.stringify(tools.slice().sort()));
ok('инструменты записи — только предложения: нет accept/delete/fix', !tools.some((t) => /accept|delete|remove|fix|commit/.test(t)));

let r = await call('list_corpora');
ok('list_corpora: две версии TIMSO, последняя отмечена', r.data.corpora.length === 2 && r.data.corpora[0].latest && r.data.corpora[0].version === '261116-TimsoOnt-KZ-v0.2.1', r.data);
r = await call('corpus_summary', { corpus: 'TIMSO' });
ok('corpus_summary по имени направления (последняя версия)', !r.err && r.data.corpus === C && r.data.volume.definitions === 77 && /D05/.test(r.data.scheme.domains.join()), r.text.slice(0, 300));
r = await call('list_documents', { corpus: C });
ok('list_documents: реестр и непривязанные файлы «Источник»', !r.err && r.data.documents.length >= 1 && r.data.unbound_source_files.includes('Источник/TKN_RK_TIMSO.docx') && r.data.unbound_source_files.includes('Источник/SP_test.pdf'), r.data.unbound_source_files);
const tkn = r.data.documents.find((d) => /TKN|ТКН/.test(d.code));

// запуск
r = await call('start_run', { corpus: C, task: 'тест сервера', model: 'claude-opus-5-5' });
const RUN = r.data.run_id;
ok('start_run: run-ГГММДД-1, файл создан', /^run-\d{6}-1$/.test(RUN) && existsSync(join(VER, 'work', 'proposals', RUN + '.json')), r.data);

// DOCX: привязка к существующему документу
r = await call('add_document', { corpus: C, run_id: RUN, file: 'Источник/TKN_RK_TIMSO.docx', code: tkn.code });
ok('add_document (DOCX к документу корпуса): предложение «текст документа», текст извлечён с пунктами', !r.err && r.data.items[0].kind === 'docfile' && r.data.items[0].ok && r.data.text.clauses >= 500, r.data);
ok('извлечённый текст сохранён рядом: TKN_RK_TIMSO.docx.txt', existsSync(join(VER, 'Источник', 'TKN_RK_TIMSO.docx.txt')));
r = await call('get_document_text', { corpus: C, doc: 'Источник/TKN_RK_TIMSO.docx', from_clause: 'A3G4', to_clause: 'A3G5' });
ok('get_document_text по файлу: диапазон пунктов A3G4…A3G5', !r.err && /^A3G4 /.test(r.data.text) && /A3G5 /.test(r.data.text) && !/A3G6 /.test(r.data.text), r.text.slice(0, 300));

// редактор принял привязку: то, что делает приложение, — правка decisions.json
const decPath = join(VER, 'work', 'decisions.json');
const setState = (fn) => {
  const j = existsSync(decPath) ? JSON.parse(readFileSync(decPath, 'utf8')) : { format: 'ontolens-term-work/1', state: {} };
  j.state = j.state || {}; fn(j.state); mkdirSync(dirname(decPath), { recursive: true }); writeFileSync(decPath, JSON.stringify(j));
};
const tknId = 'D_' + tkn.code.replace(/[^\p{L}\p{N}]+/gu, '_');
r = await call('list_documents', { corpus: C });
const docIdGuess = null;
setState((s) => { s.docs = s.docs || {}; const id = Object.keys(s.docs).find(() => false); });
// id документа — как в приложении: берём из get_concept (определения ссылаются на документ кодом); пишем по коду через список
const ids = JSON.parse(readFileSync(join(VER, 'corpus', 'documents.csv'), 'utf8').length ? '[]' : '[]');
const { corpusFromFiles } = await import('../src/corpus/glossary.js');
const base = corpusFromFiles(readdirSync(join(VER, 'corpus')).filter((f) => f.endsWith('.csv')).map((f) => ({ name: f, text: readFileSync(join(VER, 'corpus', f), 'utf8') })), { name: 'x' });
const tknDoc = base.documents.find((d) => d.code === tkn.code);
setState((s) => { s.docs = { ...(s.docs || {}), [tknDoc.id]: { file: 'Источник/TKN_RK_TIMSO.docx', confirmed: true } }; s.proposalStatus = { [RUN]: { p1: { status: 'accepted' } } }; });
r = await call('get_document_text', { corpus: C, doc: tkn.code, offset: 0, limit: 2000 });
ok('после привязки: текст документа по обозначению, страницами', !r.err && r.data.chars > 100000 && r.data.next_offset === 2000, r.text.slice(0, 200));

// употребление
r = await call('find_occurrences', { corpus: C, term: 'информационная модель', max_hits: 2 });
ok('find_occurrences: термин найден в тексте ТКН с фрагментами', !r.err && r.data.total > 50 && r.data.documents[0].hits.length === 2, r.text.slice(0, 300));
r = await call('get_concept', { corpus: C, concept: 'Актив' });
ok('get_concept: определения, проблемы, употребление в текстах', !r.err && r.data.definitions.length >= 1 && r.data.usage_in_texts[0].total > 0 && !/не передаётся/.test(r.data.definitions[0].text), r.text.slice(0, 400));

// предложения определений: верное и неверное
const lines = readFileSync(join(VER, 'Источник', 'TKN_RK_TIMSO.docx.txt'), 'utf8').split('\n');
const lineAktiv = lines.find((l) => /^Актив \(asset\):/.test(l));
const defText = lineAktiv.split(': ').slice(1).join(': ');
// текст, который есть в документе, но не в корпусе определений: положение A3G4
const lineFree = lines.find((l) => /^A3G4 /.test(l)).replace(/^A3G4 /, '');
r = await call('propose_definitions', { corpus: C, run_id: RUN, doc: tkn.code, items: [
  { clause: 'тест-1', term_ru: 'актив тестовый', def_ru: lineFree, quote: lineFree.slice(0, 40), confidence: 'high' },
  { clause: 'тест-2', term_ru: 'выдуманный термин', def_ru: 'определение, которого нет в тексте документа', confidence: 'high' },
] });
ok('propose_definitions: текст из документа проходит, выдуманный — отсеян с причиной', !r.err && r.data.items[0].ok && !r.data.items[1].ok && /нет в тексте документа/.test(r.data.items[1].errors.join()), r.data.items);

// доработки 03.12: дубль, путь Windows, оглавление и поиск, определения в очереди
r = await call('propose_definitions', { corpus: C, run_id: RUN, doc: tkn.code, items: [{ clause: '9.9', term_ru: 'Актив', def_ru: defText }] });
ok('дубль: определение, которое уже есть в корпусе (другой пункт), отсеяно', !r.data.items[0].ok && /уже есть/.test(r.data.items[0].errors.join()), r.data.items);
r = await call('get_document_text', { corpus: C, doc: 'Источник\\TKN_RK_TIMSO.docx', limit: 1000 });
ok('путь с обратной косой чертой (Windows) распознаётся', !r.err, r.text.slice(0, 150));
r = await call('get_document_text', { corpus: 'OntoLensF_TIMSO\\261116-TimsoOnt-KZ-v0.2.1', doc: tkn.code, outline: true });
ok('оглавление документа: разделы, части, приложения с offset', !r.err && r.data.headings.some((x) => /^Приложение 1/.test(x.line)) && r.data.headings.every((x) => Number.isInteger(x.offset)), r.text.slice(0, 300));
r = await call('get_document_text', { corpus: C, doc: tkn.code, find: 'Термины и определения' });
ok('поиск в тексте: позиции и пункт', !r.err && r.data.hits >= 2 && Number.isInteger(r.data.items[0].offset), r.text.slice(0, 300));
const off = r.data.items[r.data.items.length - 1].offset;
r = await call('get_document_text', { corpus: C, doc: tkn.code, offset: off, limit: 3000 });
ok('переход к найденному месту по offset', /Термины и определения/.test(r.data.text.slice(0, 200)));
r = await call('get_queue', { corpus: C, kind: 'domains', limit: 2 });
ok('очередь по доменам сразу с текстами определений', r.data.items[0].definition_texts && r.data.items[0].definition_texts[0].text.length > 10, r.data.items[0]);

// домены, очередь, повтор
r = await call('get_queue', { corpus: C, kind: 'domains', limit: 3 });
const q1 = r.data.total;
const first = r.data.items[0];
r = await call('propose_domain', { corpus: C, run_id: RUN, items: [{ concept: first.id, domain: 'D13', confidence: 'high', basis: { doc: tkn.code, quote: '' } }, { concept: first.id, domain: 'D77' }] });
ok('propose_domain: верный проходит, несуществующий домен отсеян', r.data.items[0].ok && !r.data.items[1].ok, r.data.items);
r = await call('get_queue', { corpus: C, kind: 'domains', limit: 3 });
ok('get_queue помнит обработанное: понятие с ожидающим предложением не возвращается', r.data.total === q1 - 1 && r.data.items[0].id !== first.id, { before: q1, after: r.data.total });
r = await call('propose_domain', { corpus: C, run_id: RUN, items: [{ concept: first.id, domain: 'D13' }] });
ok('повтор ожидающего предложения отсеян', !r.data.items[0].ok && /уже ждёт решения/.test(r.data.items[0].errors.join()), r.data.items);

// решение и отметка проблемы
r = await call('propose_decision', { corpus: C, run_id: RUN, concept: 'Актив', descriptor: { ru: 'актив' }, others: {}, definition: { mode: 'doc', def: (await call('get_concept', { corpus: C, concept: 'Актив' })).data.definitions[0].id }, basis_text: 'единственный термин' });
ok('propose_decision: черновик решения проходит проверку', r.data.items[0].ok, r.data.items);
r = await call('flag_problem', { corpus: C, run_id: RUN, items: [{ concept: 'Актив', code: 'О4', quote: 'предмет, вещь или объект', note: 'перечисление вместо рода' }, { concept: 'Актив', code: 'О4', quote: 'этой цитаты нет', note: 'x' }] });
ok('flag_problem: цитата проверяется по определению', r.data.items[0].ok && !r.data.items[1].ok, r.data.items);

// PDF: новый документ
r = await call('add_document', { corpus: C, run_id: RUN, file: 'SP_test.pdf', code: 'СП РК 1.02-99', title: 'Тестовый свод правил', kind_doc: 'СП РК', year: 1999, status: 'действует' });
ok('add_document (PDF с текстовым слоем): предложение документа, текст извлечён', !r.err && r.data.items[0].kind === 'document' && r.data.items[0].ok && r.data.text.clauses >= 4, r.data);
r = await call('get_document_text', { corpus: C, doc: 'Источник/SP_test.pdf', from_clause: '3.1', to_clause: '3.2' });
ok('PDF: пункты 3.1…3.2', !r.err && /3\.1 информационная модель/.test(r.data.text) && /3\.2 заказчик/.test(r.data.text) && !/4\.1/.test(r.data.text), r.text.slice(0, 300));

// «не отправлять в модель»
setState((s) => { s.docs[tknDoc.id] = { ...s.docs[tknDoc.id], noModel: true }; });
r = await call('get_document_text', { corpus: C, doc: tkn.code });
ok('«не отправлять в модель»: текст документа не отдаётся', r.err && /не отправлять в модель/.test(r.text), r.text.slice(0, 200));
r = await call('get_concept', { corpus: C, concept: 'Актив' });
ok('«не отправлять в модель»: тексты определений из документа скрыты', r.data.definitions.filter((d) => d.doc === tkn.code).every((d) => /не передаётся/.test(d.text)));
r = await call('find_occurrences', { corpus: C, term: 'информационная модель' });
ok('«не отправлять в модель»: употребление — только число, без фрагментов', r.data.documents.length && typeof r.data.documents[0].hits === 'string' && r.data.documents[0].count > 0, r.text.slice(0, 200));
r = await call('corpus_summary', { corpus: C });
ok('сводка показывает документы с отметкой', r.data.no_model_documents.includes(tkn.code));
setState((s) => { s.docs[tknDoc.id].noModel = false; });

// границы хранилища
r = await call('get_document_text', { corpus: C, doc: '../../outside-secret.txt' });
ok('файл вне «Источник» не читается', r.err && !/секрет/.test(r.text));
r = await call('add_document', { corpus: C, run_id: RUN, file: '../../../outside-secret.txt', code: 'X' });
ok('add_document вне «Источник» — отказ', r.err && /не найден/.test(r.text));
r = await call('corpus_summary', { corpus: '../../..' });
ok('корпус вне хранилища — отказ', r.err);

// отклонённые
setState((s) => { s.proposalStatus[RUN] = { ...(s.proposalStatus[RUN] || {}), p2: { status: 'rejected', reason: 'не то' } }; });
r = await call('list_rejections', { corpus: C });
ok('list_rejections: отклонённое с причиной', r.data.total === 1 && r.data.items[0].reason === 'не то');

// завершение и формат файла для приложения
r = await call('finish_run', { corpus: C, run_id: RUN, note: 'готово' });
ok('finish_run: сверка числа определений с текстом', !r.err && Array.isArray(r.data.reconciliation), r.data);
const file = JSON.parse(readFileSync(join(VER, 'work', 'proposals', RUN + '.json'), 'utf8'));
ok('файл запуска — формат ontolens-proposals/1, завершён, причины проверок сохранены', file.format === 'ontolens-proposals/1' && file.run.finished && file.items.some((x) => x.check_errors), { items: file.items.length });
const { parseRunFile } = await import('../src/term/proposals.js');
ok('файл читается разбором приложения', parseRunFile(JSON.stringify(file), RUN + '.json').items.length === file.items.length);
r = await call('propose_domain', { corpus: C, run_id: RUN, items: [{ concept: first.id, domain: 'D01' }] });
ok('в завершённый запуск писать нельзя', r.err && /завершён/.test(r.text));

ok('временных файлов записи не осталось', !readdirSync(join(VER, 'work', 'proposals')).some((f) => /\.tmp-/.test(f)) && !readdirSync(join(VER, 'Источник')).some((f) => /\.tmp-/.test(f)));
await client.close();
mkdirSync(OUT, { recursive: true });
cpSync(join(VER, 'work', 'proposals', RUN + '.json'), join(OUT, 'mcp-run.json'));
writeFileSync(join(OUT, 'mcp-report.json'), JSON.stringify(R, null, 1));
const failed = R.checks.filter((c) => !c.ok);
console.log(JSON.stringify({ passed: R.checks.length - failed.length, failed: failed.map((c) => c.name) }, null, 1));
process.exit(failed.length ? 1 : 0);
