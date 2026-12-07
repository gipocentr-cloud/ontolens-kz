/**
 * 3.2.3: кнопка «Отправить в Claude» с лампочкой и домены одним запуском.
 * 1) ссылка claude:// и разбор ответа сервера (модуль приложения);
 * 2) собранный MCP-сервер по stdio: лампочка — GET 127.0.0.1:<порт>/ontolens/hello (found / missing), больше ничего не принимает;
 * 3) новый домен в том же запуске: propose_domain_scheme (прежние + новый) → propose_domain с новым кодом проходит,
 *    а в приложении такое предложение «ждёт приёма схемы», пока схема не принята.
 * Хранилище — то, что оставил tests/new-work.mjs (/tmp/ontolens-newwork); запускать после него.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { cpSync, rmSync, readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeLink, lampState, LINK_PORT } from '../src/ui/claude-link.js';
import { checkItem, pendingSchemeOf } from '../src/term/proposals.js';
import { makeTask, parseTask, isStale, openTaskOf, statusLine, TASK_ID_RE } from '../src/term/tasks.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'tests', 'out'); mkdirSync(OUT, { recursive: true });
const R = { checks: [] };
const ok = (name, cond, extra) => { R.checks.push({ name, ok: !!cond, ...(extra !== undefined ? { extra } : {}) }); if (!cond) console.error('FAIL', name, extra !== undefined ? JSON.stringify(extra).slice(0, 600) : ''); };

// ---- 1. модуль приложения
const P = 'Распредели все понятия корпуса OntoLens OntoLensF_X/261207-x-v0.1 по доменам; «кавычки» & ?=#';
const L1 = claudeLink(P);
ok('ссылка: claude://claude.ai/new?q=… и запрос восстанавливается без потерь', L1.startsWith('claude://claude.ai/new?q=') && decodeURIComponent(L1.split('?q=')[1]) === P, L1);
ok('ссылка: запрос обрезается до 14 000 знаков (как у Claude)', decodeURIComponent(claudeLink('я'.repeat(20000)).split('?q=')[1]).length === 14000);
ok('лампочка: чужой ответ — нет связи', lampState({ ok: true, name: 'другое' }) === 'down' && lampState(null) === 'down');
ok('лампочка: наш сервер и корпус есть — up; корпуса нет — nocorpus', lampState({ ok: true, name: 'ontolens-mcp', corpus: 'found' }) === 'up' && lampState({ ok: true, name: 'ontolens-mcp', corpus: 'missing' }) === 'nocorpus');
ok('порт по умолчанию 47616 (FEMcheck — 47615)', LINK_PORT === 47616);

// ---- 1б. очередь задач (3.2.4)
const T0 = makeTask({ corpus: 'OntoLensF_X/261207-x-v0.1', kind: 'domains', instruction: 'Распредели…', now: new Date(2026, 11, 7, 9, 5, 7) });
ok('задача: имя task-ГГММДД-ЧЧММСС-вид, статус queued, исполнитель desktop', T0.id === 'task-261207-090507-domains' && TASK_ID_RE.test(T0.id) && T0.status === 'queued' && T0.runner === 'desktop', T0);
ok('задача: разбор файла; чужой JSON — не задача', parseTask(JSON.stringify(T0)).id === T0.id && parseTask('{"a":1}') === null && parseTask('не json') === null);
ok('задача: неизвестный вид не создаётся', (() => { try { makeTask({ kind: 'всё', corpus: 'x' }); return false; } catch (e) { return true; } })());
const old = { ...T0, status: 'taken', taken: new Date(Date.now() - 3 * 3600e3).toISOString() };
ok('взятая больше 2 ч назад — брошена, повторно не мешает поставить задачу', isStale(old) && openTaskOf([old], 'domains') === null && openTaskOf([T0], 'domains') === T0);
ok('строка статуса: в очереди → «напишите «работай»»', /напишите «работай»/.test(statusLine(T0)) && /выполнено в \d\d:\d\d \(запуск run-1\): итог/.test(statusLine({ ...T0, status: 'done', finished: new Date().toISOString(), run_id: 'run-1', summary: 'итог' })));

// ---- 2–3. сервер
const SRC = '/tmp/ontolens-newwork';
if (!existsSync(SRC)) { console.error('нет ' + SRC + ': сначала node tests/new-work.mjs'); process.exit(1); }
const V = '/tmp/ontolens-claude-link'; rmSync(V, { recursive: true, force: true }); cpSync(SRC, V, { recursive: true });
const DIR = 'OntoLensF_SEISMIC';
const VER = readdirSync(join(V, DIR)).filter((x) => /v0\.1$/.test(x))[0];
const C = `${DIR}/${VER}`;
const PORT = 47690;
const transport = new StdioClientTransport({ command: process.execPath, args: [join(ROOT, 'mcp-dist/server/index.mjs')], env: { ...process.env, ONTOLENS_VAULT: V, ONTOLENS_PORT: String(PORT) } });
const client = new Client({ name: 'cl', version: '1' }); await client.connect(transport);
const call = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); const x = r.content[0].text; let data = x; try { data = JSON.parse(x); } catch (e) { /* текст */ } return { err: !!r.isError, data }; };

const pr = await client.listPrompts();
ok('сервер: подсказка «work» (Работай) для меню «+» в Claude Desktop', pr.prompts.some((x) => x.name === 'work'), pr.prompts.map((x) => x.name));
const inst = client.getInstructions() || '';
ok('сервер: в инструкциях сказано, что делать со словом «работай»', /«работай»/.test(inst) && /list_tasks/.test(inst) && /complete_task/.test(inst));
let rt = await call('list_tasks');
ok('list_tasks: пустая очередь — подсказка, где ставить задачу', !rt.err && rt.data.to_do.length === 0 && /Поставить в очередь Claude/.test(rt.data.how), rt.data);
rt = await call('take_task', { task_id: '../../secret' });
ok('take_task: неверный id отклонён (без выхода из хранилища)', rt.err && /Неверный task_id/.test(rt.data), rt.data);
const base = `http://127.0.0.1:${PORT}/ontolens/hello`;
let h = null;
for (let i = 0; i < 30 && !h; i++) { try { h = await (await fetch(base)).json(); } catch (e) { await new Promise((r) => setTimeout(r, 100)); } }
ok('сервер отвечает на /ontolens/hello: имя и версия, без пути хранилища', h && h.ok && h.name === 'ontolens-mcp' && /^3\.2\.\d+$/.test(h.version) && !JSON.stringify(h).includes(V), h);
h = await (await fetch(base + '?corpus=' + encodeURIComponent(C))).json();
ok('корпус есть → found', h.corpus === 'found', h);
h = await (await fetch(base + '?corpus=' + encodeURIComponent(C.replace('/', '\\')))).json();
ok('путь с \\ (как в Windows) → found', h.corpus === 'found', h);
h = await (await fetch(base + '?corpus=' + encodeURIComponent('OntoLensF_NOPE/261207-x'))).json();
ok('чужой корпус → missing', h.corpus === 'missing', h);
h = await (await fetch(base + '?corpus=' + encodeURIComponent('../../etc'))).json();
ok('выход за хранилище → missing', h.corpus === 'missing', h);
let r = await fetch(base, { method: 'POST', body: '{}' });
ok('POST не принимается (404)', r.status === 404);
r = await fetch(`http://127.0.0.1:${PORT}/ontolens/task`);
ok('других адресов нет (404)', r.status === 404);
r = await fetch(base, { method: 'OPTIONS', headers: { 'Access-Control-Request-Private-Network': 'true', Origin: 'https://onto.buildingsmart.kz' } });
ok('предзапрос браузера: разрешены CORS и доступ к локальной сети', r.status === 204 && r.headers.get('access-control-allow-origin') === '*' && r.headers.get('access-control-allow-private-network') === 'true');

// домены: схема с новым доменом и понятие к нему — в одном запуске
const st = JSON.parse(readFileSync(join(V, DIR, VER, 'work', 'domains.json'), 'utf8')).state;
const scheme = st.scheme.items.map((x) => ({ code: x.code, title: x.title, ...(x.parent ? { parent: x.parent } : {}) }));
const used = new Set(scheme.map((x) => x.code));
const NEW = ['D50', 'D51', 'D52', 'D60'].find((x) => !used.has(x)), BAD = ['D58', 'D59', 'D61'].find((x) => !used.has(x) && x !== NEW);
const lc = (await call('list_concepts', { corpus: C, limit: 3 })).data;
const concept = (lc.items || [])[0];
ok('есть понятие для проверки', !!concept, lc);
const run = (await call('start_run', { corpus: C, task: 'домены одним запуском', model: 'claude-opus-5-5' })).data.run_id;
r = await call('propose_domain', { corpus: C, run_id: run, items: [{ concept: concept.id, domain: NEW }] });
ok('новый код без схемы — отсеян («Нет домена»)', !r.err && r.data.failed_check === 1 && JSON.stringify(r.data.items).includes(`Нет домена «${NEW}»`), r.data);
r = await call('propose_domain_scheme', { corpus: C, run_id: run, items: [...scheme, { code: NEW, title: 'Сейсмоизоляция (новый)' }], basis_text: 'понятие не ложится в прежнюю схему' });
ok('схема с новым доменом записана', !r.err && r.data.failed_check === 0, r.data);
r = await call('propose_domain', { corpus: C, run_id: run, items: [{ concept: concept.id, domain: NEW, confidence: 'medium' }, { concept: concept.id, domain: BAD }] });
ok('в том же запуске домен из предложенной схемы проходит, выдуманный — нет', !r.err && r.data.items[0].ok && !r.data.items[1].ok, r.data.items);
await call('finish_run', { corpus: C, run_id: run });
await client.close();

// приложение: то же предложение «ждёт приёма схемы», а после приёма схемы — проходит
const runFile = JSON.parse(readFileSync(join(V, DIR, VER, 'work', 'proposals', run + '.json'), 'utf8'));
const runs = [{ run: runFile.run || runFile, items: runFile.items }];
const pend = pendingSchemeOf(runs, { proposalStatus: {} });
ok('приложение: коды из ожидающей схемы видны', pend.has(NEW) && pend.get(NEW).run === run, [...pend.keys()]);
const domIt = runFile.items.find((x) => x.kind === 'domain' && x.domain === NEW && !x.check_errors);
const fakeIdx = { list: [], concepts: new Map(), byTermKey: new Map() };
const ctx = (codes, ps) => ({ idx: fakeIdx, st: { scheme: { items: [] } }, decided: new Map(), schemeCodes: new Set(codes), pendingScheme: ps });
const e1 = checkItem(domIt, ctx(scheme.map((x) => x.code), pend)).filter((x) => /домен/.test(x));
ok('приложение: до приёма схемы — «Сначала примите схему доменов»', e1.length === 1 && e1[0].startsWith('Сначала примите схему доменов'), e1);
const e2 = checkItem(domIt, ctx([...scheme.map((x) => x.code), NEW], new Map())).filter((x) => /домен/.test(x));
ok('приложение: после приёма схемы — без замечаний о домене', e2.length === 0, e2);

const failed = R.checks.filter((c) => !c.ok).map((c) => c.name);
writeFileSync(join(OUT, 'claude-link.json'), JSON.stringify(R, null, 1));
console.log(JSON.stringify({ passed: R.checks.length - failed.length, failed }, null, 1));
process.exit(failed.length ? 1 : 0);
