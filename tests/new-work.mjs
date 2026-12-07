/**
 * Вход в терминологическую работу (ТЗ 3.2, путь пользователя с нуля):
 * хранилище → «Новая терминологическая работа» → документы MD в «Источник» → «Сводка» с подсказкой для Claude →
 * Claude через MCP-сервер предлагает документы и определения → «Перечитать папку» → предложения видны и принимаются.
 * Папку пользователя заменяет OPFS (как в tests/vault.mjs); для сервера та же структура зеркалится на диск.
 * Тексты MD синтетические, по мотивам темы «сейсмика», не выдержки из норм.
 */
import pw from '/home/claude/.npm-global/lib/node_modules/playwright/index.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync, mkdirSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import http from 'node:http';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'tests', 'out'); mkdirSync(OUT, { recursive: true });
const SHOTS = join(OUT, 'guide'); mkdirSync(SHOTS, { recursive: true });
const R = { checks: [], console: [] };
const ok = (name, cond, extra) => { R.checks.push({ name, ok: !!cond, ...(extra !== undefined ? { extra } : {}) }); if (!cond) console.error('FAIL', name, extra !== undefined ? JSON.stringify(extra).slice(0, 600) : ''); };

// ---- синтетические MD
const MD = {
  'SNiP-II-7-81-seism.md': `# СНиП-С II-7-81 Строительство в сейсмических районах (синтетический текст)

## 1 Общие положения

1\\.1 Нормы распространяются на проектирование зданий в районах сейсмичностью 7, 8 и 9 баллов.

## 2 Термины

**2.1 сейсмичность площадки:** интенсивность возможных сейсмических воздействий на площадке в баллах.

2\\.2 *антисейсмический шов*: шов, разделяющий здание на отсеки.

2.3 сейсмостойкость: свойство здания сохранять несущую способность при землетрясении.
`,
  'SN-RK-2.03-30-seism.md': `# СН-С 2.03-30-2024 Строительство в сейсмических зонах (синтетический текст)

## 3 Термины и определения

| Пункт | Термин и определение |
|---|---|

3.1 сейсмичность площадки: Интенсивность сейсмических воздействий на площадке строительства, выраженная в баллах шкалы MSK-64(K).

3.2 антисейсмический шов: Шов, разделяющий здание на отсеки по всей высоте и не являющийся температурным.

3.3 сейсмостойкость здания: Способность здания сохранять несущую способность и не обрушаться при расчётном землетрясении.

3.4 категория грунта по сейсмическим свойствам: Классификационная характеристика грунта основания, которая должна учитываться при определении сейсмичности площадки.

## 4 Общие требования

4.1 Антисейсмические швы следует устраивать по всей высоте здания.
`,
};
const DIRNAME = 'OntoLensF_SEISMIC'; // кириллица в именах папок OPFS тестового Chromium не сохраняется — проверяется латиница

// ---- страница
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(req.url.split('?')[0]);
  if (u === '/' || u === '/index.html') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(readFileSync(join(ROOT, 'dist/index.html'))); return; }
  if (u === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  res.writeHead(404); res.end();
});
await new Promise((r) => server.listen(0, r));
const BASE = `http://localhost:${server.address().port}/`;
const browser = await pw.chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await ctx.addInitScript(() => {
  // OPFS тестового Chromium путает не-ASCII имена (кириллическое имя открывает родительскую папку).
  // На диске пользователя этого нет; здесь имена кодируются при записи и раскодируются при чтении.
  const P = FileSystemDirectoryHandle.prototype, enc = (n) => (/[^\x00-\x7f]/.test(n) ? 'U~' + encodeURIComponent(n) : n), dec = (n) => (n.startsWith('U~') ? decodeURIComponent(n.slice(2)) : n);
  for (const m of ['getDirectoryHandle', 'getFileHandle', 'removeEntry']) { const o = P[m]; P[m] = function (n, ...a) { return o.call(this, enc(n), ...a); }; }
  const oe = P.entries;
  P.entries = async function* () { for await (const [n, h] of oe.call(this)) { Object.defineProperty(h, 'name', { value: dec(n) }); yield [dec(n), h]; } };
  window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('OntoLens_Files', { create: true });
});
await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });
const page = await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error') R.console.push(m.text()); });
page.on('pageerror', (e) => R.console.push('pageerror: ' + e.message));
await page.goto(BASE);
await page.evaluate(async () => { const r = await navigator.storage.getDirectory(); try { await r.removeEntry('OntoLens_Files', { recursive: true }); } catch (e) { /* нет */ } });
await page.reload();
const shot = (n) => page.screenshot({ path: join(SHOTS, n + '.png') });

// 1. пустое хранилище
await page.getByRole('button', { name: 'Подключить хранилище' }).click();
await page.waitForSelector('#vnew', { timeout: 15000 });
ok('пустое хранилище: подсказка про «Новая терминологическая работа»', /Новая терминологическая работа/.test(await page.locator('.vault').innerText()));
await shot('01-vault-empty');

// 2. диалог
await page.click('#vnew');
await page.getByLabel('Направление').fill('SEISMIC');
await page.getByLabel('Название работы').fill('Seismic terms');
const mdDir = join(OUT, 'md-src'); rmSync(mdDir, { recursive: true, force: true }); mkdirSync(mdDir, { recursive: true });
for (const [n, t] of Object.entries(MD)) writeFileSync(join(mdDir, n), t);
await page.getByLabel('Документы').setInputFiles(Object.keys(MD).map((n) => join(mdDir, n)));
const prev = await page.locator('.ol-modal').innerText();
ok('диалог: показывает, какие папки будут созданы', /OntoLensF_SEISMIC\\\d{6}-Seismic-terms-v0\.1/.test(prev) && /OntoLensF_SEISMIC\\Источник/.test(prev), prev);
await shot('02-new-dialog');
await page.click('#vnew-go');
try { await page.waitForSelector('.tw-start', { timeout: 20000 }); } catch (e) { await shot('ERR-after-create'); console.log(R.console, (await page.locator('body').innerText()).slice(0, 1500)); throw e; }
const today = await page.evaluate(() => { const d = new Date(); return String(d.getFullYear()).slice(2) + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0'); });
const VER = `${today}-Seismic-terms-v0.1`;

// 3. «Сводка» с блоком «Начало работы»
const start = await page.locator('.tw-start').innerText();
ok('сводка: «Начало работы» — 2 документа в «Источнике»', /документов: 2/.test(start) && /SNiP-II-7-81-seism\.md/.test(start), start);
ok('сводка: готовый запрос для Claude с точной ссылкой на корпус', (await page.locator('.tw-prompt').inputValue()).includes(`${DIRNAME}/${VER}`));
ok('шаг 1 в полосе шагов: «пока нет»; главная кнопка — «Поставить в очередь Claude» с лампочкой (3.2.4)', /1 Документы\s*пока нет/.test(await page.locator('.tw-steps').innerText()) && await page.locator('#tw-continue').count() === 0
  && (await page.locator('.tw-start button.primary').innerText()).trim() === 'Поставить в очередь Claude' && await page.locator('.tw-start button.primary .cl-lamp').count() === 1);
await page.waitForSelector('.cl-lamp:not(.wait)', { timeout: 5000 });
ok('лампочка: сервера нет — серая, подсказка «Нет связи с Claude»', await page.locator('.cl-lamp.down').count() === 1 && /Нет связи с Claude/.test(await page.locator('.cl-ask').getAttribute('data-tip')));
ok('«Как это работает» — свёрнутый блок со словом «работай»', await page.locator('details.tw-how').count() === 1 && !(await page.locator('details.tw-how').getAttribute('open')) && /«работай»/.test(await page.locator('details.tw-how').textContent()));
const askText = await page.locator('.tw-prompt').inputValue();
await page.locator('.tw-start button.cl-ask').click();
await page.waitForSelector('.tw-start .cl-status', { timeout: 5000 });
ok('кнопка: задача в очереди, вместо кнопки — статус «в очереди … напишите «работай»»', /Добавить документы и извлечь определения:\s*в очереди с \d\d:\d\d — напишите «работай»/.test(await page.locator('.tw-start .cl-status').innerText()) && await page.locator('.tw-start button.cl-ask').count() === 0, await page.locator('.tw-start').innerText());
const qfiles = await page.evaluate(async ({ dir }) => {
  const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('OntoLens_Files');
  const out = []; const d = await root.getDirectoryHandle(dir);
  for await (const [vn, vh] of d.entries()) { if (vh.kind !== 'directory' || !/v0\.1$/.test(vn)) continue; const td = await (await vh.getDirectoryHandle('work')).getDirectoryHandle('tasks'); for await (const [n, h] of td.entries()) out.push({ n, t: await (await h.getFile()).text() }); }
  return out;
}, { dir: DIRNAME });
const qt = qfiles.length === 1 ? JSON.parse(qfiles[0].t) : null;
ok('задача записана в work\\tasks папки версии: вид, корпус, инструкция', qt && /^task-\d{6}-\d{6}-documents\.json$/.test(qfiles[0].n) && qt.kind === 'documents' && qt.status === 'queued' && qt.corpus === `${DIRNAME}/${VER}` && qt.instruction === askText, qfiles);
await page.getByRole('button', { name: 'скопировать', exact: true }).click();
ok('запасной путь «скопировать» остался', (await page.evaluate(() => navigator.clipboard.readText())) === askText);
await shot('03-summary-start');

// 4. структура в OPFS → зеркало на диск для сервера
let tree = await page.evaluate(async () => {
  const out = {};
  async function walk(d, p) { for await (const [n, h] of d.entries()) { if (h.kind === 'directory') await walk(h, p + n + '/'); else out[p + n] = Array.from(new Uint8Array(await (await h.getFile()).arrayBuffer())); } }
  await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle('OntoLens_Files'), '');
  return out;
});
ok('на диске: documents.csv с заголовком, два MD в «Источнике» направления и задача в очереди', Object.keys(tree).sort().join('|') === [`${DIRNAME}/${VER}/corpus/documents.csv`, `${DIRNAME}/${VER}/work/tasks/${qfiles[0].n}`, ...Object.keys(MD).map((n) => `${DIRNAME}/Источник/${n}`)].sort().join('|'), Object.keys(tree));
const V = '/tmp/ontolens-newwork'; rmSync(V, { recursive: true, force: true });
for (const [p, b] of Object.entries(tree)) { mkdirSync(dirname(join(V, p)), { recursive: true }); writeFileSync(join(V, p), Buffer.from(b)); }

// 5. Claude через сервер
const transport = new StdioClientTransport({ command: process.execPath, args: [join(ROOT, 'mcp-dist/server/index.mjs')], env: { ...process.env, ONTOLENS_VAULT: V } });
const client = new Client({ name: 'nw', version: '1' }); await client.connect(transport);
// 3.2.3: сервер запущен (как Claude Desktop запускает расширение) — лампочка у кнопки загорается зелёной сама
try { await page.waitForSelector('.cl-lamp.up', { timeout: 20000 }); } catch (e) { /* ниже — провал проверки */ }
ok('лампочка: сервер запущен и видит корпус — зелёная, «Связь с Claude есть»', await page.locator('.cl-lamp.up').count() === 1 && /Связь с Claude есть/.test(await page.locator('.cl-ask').getAttribute('data-tip')), await page.locator('.cl-lamp').getAttribute('class'));
await shot('03b-summary-claude-link');
const call = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); const x = r.content[0].text; let data = x; try { data = JSON.parse(x); } catch (e) { /* текст */ } return { err: !!r.isError, data }; };
let r = await call('list_corpora');
ok('сервер: новая работа видна как корпус', !r.err && r.data.corpora.some((c) => c.ref === `${DIRNAME}/${VER}`), r.data);
// 3.2.4: «работай» — Claude берёт задачу из очереди
r = await call('list_tasks');
ok('«работай»: list_tasks — одна задача «документы» с корпусом и подсказкой порядка', !r.err && r.data.to_do.length === 1 && r.data.to_do[0].kind === 'documents' && r.data.to_do[0].corpus === `${DIRNAME}/${VER}` && /take_task/.test(r.data.how), r.data);
const TASK = r.data.to_do[0].task_id;
r = await call('take_task', { task_id: TASK, model: 'claude-opus-5-5' });
ok('take_task: инструкция редактора и порядок шагов', !r.err && r.data.instruction === askText && /add_document/.test(r.data.steps), r.data);
r = await call('take_task', { task_id: TASK });
ok('второй чат ту же задачу не возьмёт', r.err && /уже выполняет/.test(r.data), r.data);
r = await call('list_tasks');
ok('взятая задача — не в to_do', !r.err && r.data.to_do.length === 0 && r.data.in_progress_elsewhere.length === 1, r.data);
const C = 'SEISMIC';
r = await call('list_documents', { corpus: C });
ok('сервер: оба MD — непривязанные файлы', !r.err && r.data.unbound_source_files.length === 2, r.data);
r = await call('get_document_text', { corpus: C, doc: '../Источник/SNiP-II-7-81-seism.md', from_clause: '2.1', to_clause: '2.3' });
ok('MD: жирный номер, экранированный номер и курсив распознаны как пункты 2.1–2.3', !r.err && /2\.1 сейсмичность площадки:/.test(r.data.text) && /2\.2 антисейсмический шов:/.test(r.data.text) && /2\.3 сейсмостойкость:/.test(r.data.text), r.data.text || r.data);
r = await call('get_document_text', { corpus: C, doc: '../Источник/SN-RK-2.03-30-seism.md', outline: true });
ok('MD: таблица-разделитель и заголовки # не ломают пункты', !r.err && r.data.clauses_found >= 4, r.data);
const run = (await call('start_run', { corpus: C, task: 'документы и определения по сейсмике', model: 'claude-opus-5-5' })).data.run_id;
await call('add_document', { corpus: C, run_id: run, file: '../Источник/SNiP-II-7-81-seism.md', code: 'СНиП-С II-7-81', title: 'Строительство в сейсмических районах', kind_doc: 'СНиП', year: 1981, status: 'заменён', rank: 5, confidence: 'high' });
await call('add_document', { corpus: C, run_id: run, file: '../Источник/SN-RK-2.03-30-seism.md', code: 'СН-С 2.03-30-2024', title: 'Строительство в сейсмических зонах', kind_doc: 'СН РК', year: 2024, status: 'действует', rank: 5, replaces: 'СНиП-С II-7-81', confidence: 'high' });
r = await call('propose_definitions', { corpus: C, run_id: run, doc: 'СНиП-С II-7-81', items: [
  { clause: '2.1', term_ru: 'сейсмичность площадки', def_ru: 'интенсивность возможных сейсмических воздействий на площадке в баллах.' },
  { clause: '2.2', term_ru: 'антисейсмический шов', def_ru: 'шов, разделяющий здание на отсеки.' },
  { clause: '2.3', term_ru: 'сейсмостойкость', def_ru: 'свойство здания сохранять несущую способность при землетрясении.' }] });
ok('определения из MD (жирный, курсив, экранирование) прошли проверку текста', !r.err && r.data.failed_check === 0, r.data.items);
r = await call('propose_definitions', { corpus: C, run_id: run, doc: 'СН-С 2.03-30-2024', items: [
  { clause: '3.1', term_ru: 'сейсмичность площадки', def_ru: 'Интенсивность сейсмических воздействий на площадке строительства, выраженная в баллах шкалы MSK-64(K).' },
  { clause: '3.2', term_ru: 'антисейсмический шов', def_ru: 'Шов, разделяющий здание на отсеки по всей высоте и не являющийся температурным.' },
  { clause: '3.3', term_ru: 'сейсмостойкость здания', def_ru: 'Способность здания сохранять несущую способность и не обрушаться при расчётном землетрясении.' },
  { clause: '3.4', term_ru: 'категория грунта по сейсмическим свойствам', def_ru: 'Классификационная характеристика грунта основания, которая должна учитываться при определении сейсмичности площадки.' }] });
ok('определения второго MD прошли проверку', !r.err && r.data.failed_check === 0, r.data.items);
r = await call('finish_run', { corpus: C, run_id: run });
ok('сверка числа определений по MD', !r.err && (r.data.reconciliation || []).length === 2 && r.data.reconciliation.every((x) => !x.note), r.data.reconciliation);
r = await call('complete_task', { task_id: TASK, status: 'done', run_id: run, summary: '2 документа и 7 определений — разберите в «Предложениях».' });
ok('complete_task: выполнено, очередь пуста', !r.err && r.data.status === 'done' && r.data.left_in_queue === 0, r.data);
const taskText = readFileSync(join(V, DIRNAME, VER, 'work', 'tasks', TASK + '.json'), 'utf8');
await page.evaluate(async ({ dir, ver, name, text }) => {
  const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('OntoLens_Files');
  const w = await (await (await (await (await (await root.getDirectoryHandle(dir)).getDirectoryHandle(ver)).getDirectoryHandle('work')).getDirectoryHandle('tasks')).getFileHandle(name)).createWritable();
  await w.write(text); await w.close();
}, { dir: DIRNAME, ver: VER, name: TASK + '.json', text: taskText });

// 6. файл запуска → обратно в OPFS, «Перечитать папку»
const runText = readFileSync(join(V, DIRNAME, VER, 'work', 'proposals', run + '.json'), 'utf8');
await page.evaluate(async ({ dir, ver, name, text }) => {
  const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('OntoLens_Files');
  const w = await (await (await (await (await (await root.getDirectoryHandle(dir)).getDirectoryHandle(ver)).getDirectoryHandle('work', { create: true })).getDirectoryHandle('proposals', { create: true })).getFileHandle(name, { create: true })).createWritable();
  await w.write(text); await w.close();
}, { dir: DIRNAME, ver: VER, name: run + '.json', text: runText });
try { await page.waitForSelector('.tw-qlist .q-done', { timeout: 20000 }); } catch (e) { /* ниже — провал */ }
const qtxt = await page.locator('.tw-queue').innerText().catch(() => '');
ok('приложение само видит «выполнено» с итогом Claude и подтягивает предложения', /выполнено\s+Добавить документы.*выполнено в \d\d:\d\d \(запуск run-/.test(qtxt.replace(/\n/g, ' ')) && /Предложений модели ждут решения|Сначала разберите/.test(await page.locator('body').innerText()), qtxt);
await shot('03c-summary-task-done');
await page.getByRole('button', { name: /Открыть предложения|Предложения \(/ }).first().click();
await page.getByRole('button', { name: 'Перечитать папку' }).click();
await page.waitForTimeout(800);
await shot('04-proposals');
let prop = await page.locator('.tw-runview').innerText({ timeout: 5000 });
ok('предложения: 2 документа видны, 7 определений — «ждут приёма документа», а не «ошибка»', /СНиП-С II-7-81/.test(prop) && /Ждут приёма документа — 7/.test(prop) && !/Не прошли проверку/.test(prop), prop.slice(0, 900));
const head = await page.locator('header.topbar').innerText();
ok('шапка терминологии: без «Диагностики», «Замечаний», счётчика ошибок модели и «Эксперт/Автор»', !/Диагностика|Замечания|ошибк|Эксперт/.test(head), head);
await page.getByRole('button', { name: 'Принять все (2)' }).click();
await page.waitForTimeout(500);
prop = await page.locator('.tw-runview').innerText();
ok('после приёма документов определения доступны: сверены машиной, ручной выборки нет (3.2.2)', !/Ждут приёма документа/.test(prop) && !/выборк/i.test(prop) && /Подтвердить все сверенные цитаты \(7\)/.test(prop), prop.slice(0, 1500));
await shot('05-proposals-docs-accepted');
const bar = await page.locator('.tw-steps, .tw-stepsbar, nav[aria-label*="Шаги"]').first().innerText().catch(() => '');
ok('шаг «Термины» не отмечен выполненным, пока определений нет', !/✓ 0 определений/.test(bar), bar);
writeFileSync(join(OUT, 'new-work-proposals.txt'), prop);

// ===================================================================== дальше по шагам
const dumpToDisk = async () => {
  const t = await page.evaluate(async () => {
    const out = {};
    async function walk(d, p) { for await (const [n, h] of d.entries()) { if (h.kind === 'directory') await walk(h, p + n + '/'); else if (/\/work\//.test('/' + p) || /^[^/]+\/[^/]+\/$/.test(p)) out[p + n] = await (await h.getFile()).text(); } }
    await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle('OntoLens_Files'), '');
    return out;
  });
  for (const [p, txt] of Object.entries(t)) if (/\/work\//.test(p)) { mkdirSync(dirname(join(V, p)), { recursive: true }); writeFileSync(join(V, p), txt); }
  return t;
};
const pushRun = async (id) => {
  const text = readFileSync(join(V, DIRNAME, VER, 'work', 'proposals', id + '.json'), 'utf8');
  await page.evaluate(async ({ dir, ver, name, text }) => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('OntoLens_Files');
    const w = await (await (await (await (await (await root.getDirectoryHandle(dir)).getDirectoryHandle(ver)).getDirectoryHandle('work', { create: true })).getDirectoryHandle('proposals', { create: true })).getFileHandle(name, { create: true })).createWritable();
    await w.write(text); await w.close();
  }, { dir: DIRNAME, ver: VER, name: id + '.json', text });
  await page.locator('nav.navtabs').getByRole('tab', { name: /Предложения/ }).click();
  await page.getByRole('button', { name: 'Перечитать папку' }).click();
  await page.waitForTimeout(600);
  await page.locator('.tw-run', { hasText: id }).click();
  await page.waitForTimeout(300);
};

// 6. приём определений: машинная сверка цитат (3.2.2) — одной кнопкой
await page.getByRole('button', { name: /Подтвердить все сверенные цитаты \(7\) и перейти к доменам/ }).click();
await page.waitForTimeout(300);
ok('3.2.2: после подтверждения открыт шаг «Домены»', await page.locator('.tw-dtree').count() === 1);
await shot('07-definitions-accepted');
let steps = await page.locator('.tw-steps').innerText();
ok('шаг 2 «Термины» выполнен: 7 определений', /2 Термины\s*✓ 7/.test(steps), steps);

// 7. сводка после определений: блок «Начало работы» исчез, есть «Продолжить»
await page.locator('nav.navtabs').getByRole('tab', { name: 'Сводка' }).click();
ok('сводка: «Начало работы» скрыт, кнопка «Продолжить» есть', await page.locator('.tw-start:not(.tw-next)').count() === 0 && await page.locator('#tw-continue').count() === 1, await page.locator('#tw-continue').innerText().catch(() => ''));
const nextTxt = await page.locator('.tw-next').innerText().catch(() => '');
ok('сводка: «Что попросить у Claude дальше» — объединение синонимов (Д3) с точной ссылкой на корпус', /синоним/.test(nextTxt) && (await page.locator('.tw-next textarea').inputValue()).includes(`${DIRNAME}/${VER}`) && /propose_merge/.test(await page.locator('.tw-next textarea').inputValue()), nextTxt);
await shot('08-summary-after-terms');
tree = await dumpToDisk();
ok('работа сохранена в папку версии (work\\decisions.json, journal.jsonl)', Object.keys(tree).some((p) => p.endsWith('work/decisions.json')) && Object.keys(tree).some((p) => p.endsWith('work/journal.jsonl')), Object.keys(tree).filter((p) => /work/.test(p)));

// 8. Claude: проблемы, объединение
r = await call('list_problems', { corpus: C });
const pcodes = (r.data.items || []).map((p) => p.code);
ok('сервер видит проблемы: Д3 (сейсмостойкость), О3, О5, и K8 или Д2 (новая редакция)', ['Д3', 'О3', 'О5'].every((c) => pcodes.includes(c)) && (pcodes.includes('K8') || pcodes.includes('Д2')), pcodes);
const run2 = (await call('start_run', { corpus: C, task: 'объединение синонимов', model: 'claude-opus-5-5' })).data.run_id;
r = await call('propose_merge', { corpus: C, run_id: run2, concepts: ['сейсмостойкость здания', 'сейсмостойкость'], confidence: 'high', basis: { doc: 'СН-С 2.03-30-2024', clause: '3.3', quote: 'сохранять несущую способность' } });
ok('объединение прошло проверку', !r.err && r.data.items[0].ok, r.data.items);
await call('finish_run', { corpus: C, run_id: run2 });
await pushRun(run2);
await page.getByRole('button', { name: 'Принять', exact: true }).first().click();
await page.waitForTimeout(300);

await page.locator('nav.navtabs').getByRole('tab', { name: 'Сводка' }).click();
ok('после объединения сводка просит домены', /без домена: 4/.test(await page.locator('.tw-next').innerText().catch(() => '')), await page.locator('.tw-next').innerText().catch(() => ''));
await shot('08b-summary-next-domains');
// 9. домены и решения
tree = await dumpToDisk();
r = await call('get_queue', { corpus: C, kind: 'domains' });
const dq = r.data.items || [];
ok('очередь доменов: 4 понятия (после объединения)', dq.length === 4, dq.map((x) => x.name));
const run3 = (await call('start_run', { corpus: C, task: 'домены и решения', model: 'claude-opus-5-5' })).data.run_id;
const DOM = { 'категория грунта по сейсмическим свойствам': 'D05' };
r = await call('propose_domain', { corpus: C, run_id: run3, items: dq.map((x) => ({ concept: x.id, domain: DOM[x.name.toLowerCase()] || 'D07', confidence: 'high' })) });
ok('домены прошли проверку', !r.err && r.data.failed_check === 0, r.data.items);
r = await call('get_queue', { corpus: C, kind: 'decisions' });
const decq = r.data.items || [];
ok('очередь решений не пуста', decq.length >= 2, decq.map((x) => x.name));
for (const q of decq) {
  const c = (await call('get_concept', { corpus: C, concept: q.id })).data;
  const newest = c.definitions.find((d) => /2024/.test(d.doc)) || c.definitions[0];
  const desc = c.terms.find((t) => /здания|площадки|шов|грунта/.test(t.text || t)) || c.terms[0];
  const dtext = typeof desc === 'string' ? desc : desc.text;
  const others = Object.fromEntries(c.terms.map((t) => (typeof t === 'string' ? t : t.text)).filter((t) => t !== dtext).map((t) => [t, 'ascriptor']));
  r = await call('propose_decision', { corpus: C, run_id: run3, concept: q.id, descriptor: { ru: dtext }, others, definition: { mode: 'doc', def: newest.id }, basis_text: 'определение действующего СН-С 2024, заменяющего СНиП-С 1981' });
  ok('решение «' + q.name + '» прошло проверку', !r.err && r.data.items[0].ok, r.data.items);
}
await call('finish_run', { corpus: C, run_id: run3 });
await pushRun(run3);
await shot('09-proposals-domains-decisions');
const p9 = await page.locator('.tw-runview').innerText();
ok('строки предложений: названия понятий, без внутренних кодов C_…', !/C_[a-z]/.test(p9), p9.match(/C_[a-z_]+/g));
ok('строка решения показывает определение с документом и пунктом', /определение из СН-С 2\.03-30-2024, п\. 3\.\d/.test(p9), p9.slice(0, 1200));
const domGroup = page.locator('.tw-pgroup', { hasText: 'Домен' });
if (await domGroup.getByRole('button', { name: /Принять все/ }).count()) await domGroup.getByRole('button', { name: /Принять все/ }).click();
else await domGroup.getByRole('button', { name: 'Принять', exact: true }).first().click();
await page.waitForTimeout(300);
await page.locator('nav.navtabs').getByRole('tab', { name: 'Проверка' }).click(); await page.waitForTimeout(200);
await shot('11-check');
const chk = await page.locator('.tw-split, main').first().innerText().catch(() => '');
writeFileSync(join(OUT, 'new-work-check.txt'), chk);
ok('проверка до решений: открытые проблемы видны (Д3 или О3/О5)', /О3|О5|Д3|Д2|K8|K1/.test(chk), chk.slice(0, 600));
await page.locator('nav.navtabs').getByRole('tab', { name: /Предложения/ }).click(); await page.waitForTimeout(200);
for (let k = 0; k < 6; k++) {
  const b = page.getByRole('button', { name: 'Принять решение', exact: true }).first();
  if (!(await b.count()) || await b.isDisabled()) break;
  await b.click(); await page.waitForTimeout(300);
}
await shot('09b-decisions-accepted');
await page.locator('nav.navtabs').getByRole('tab', { name: 'Сводка' }).click();
ok('после решений сводка предлагает казахские дескрипторы (можно позже)', /казахского дескриптора: 4/.test(await page.locator('.tw-next').innerText().catch(() => '')), await page.locator('.tw-next').innerText().catch(() => ''));
await shot('09c-summary-done');
steps = await page.locator('.tw-steps').innerText();
ok('шаг 1 «Документы» — 2 из 2 (принятие реквизитов = подтверждение)', /1 Документы\s*✓ 2 из 2/.test(steps), steps);
ok('шаг 3 «Домены» — 4 из 4', /3 Домены\s*✓ 4 из 4/.test(steps), steps);
ok('шаг 5 «Решения» — все приняты', /5 Решения\s*✓/.test(steps), steps);

// 10. домены, проверка
await page.locator('nav.navtabs').getByRole('tab', { name: 'Домены' }).click(); await page.waitForTimeout(200);
await shot('10-domains');

// 11. итог: выгрузка глоссария, фиксация версии
await page.locator('nav.navtabs').getByRole('tab', { name: 'Итог' }).click(); await page.waitForTimeout(200);
await shot('12-final');
await page.getByRole('button', { name: /Глоссарий \(Markdown\)/ }).click();
await page.waitForTimeout(500);
const toastText = await page.locator('.toast, [role=status]').last().innerText().catch(() => '');
tree = await dumpToDisk();
const glPath = Object.keys(tree).find((p) => p.includes(VER + '/work/') && /glossary\.md$/.test(p));
ok('глоссарий записан в папку work версии; сообщение называет путь', !!glPath && /Сохранено: .*work.*glossary\.md/.test(toastText), { glPath, toastText });
const gl = glPath ? tree[glPath] : '';
writeFileSync(join(OUT, 'new-work-glossary.md'), gl);
ok('глоссарий: дата по местному времени', gl.includes('Дата: ' + (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })()), gl.slice(0, 200));
ok('глоссарий: дескриптор «сейсмостойкость здания», аскриптор «сейсмостойкость», определение СН-С 2024', /\*\*сейсмостойкость здания\*\*/.test(gl) && /Не употреблять: сейсмостойкость$/m.test(gl) && /СН-С 2\.03-30-2024, п\. 3\.3/.test(gl), gl.slice(0, 1500));
ok('имя файла выгрузки — латиницей', glPath && /^[\w.-]+$/.test(glPath.split('/').pop()), glPath);
await page.getByRole('button', { name: 'Зафиксировать версию' }).click();
await page.getByLabel('Что сделано').fill('Пилот: 2 документа, 7 определений, домены, решения');
await page.getByRole('button', { name: 'Зафиксировать', exact: true }).click();
await page.waitForTimeout(1500);
tree = await dumpToDisk();
const vers = [...new Set(Object.keys(tree).map((p) => p.split('/')[1]).filter(Boolean))];
ok('фиксация: рядом появилась версия v0.2, работа продолжается в ней', vers.some((v) => /-v0\.2$/.test(v)) && /v0\.2/.test(await page.locator('header.topbar').innerText()), { vers, head: await page.locator('header.topbar').innerText() });
await shot('13-version-fixed');
await client.close();

await browser.close(); server.close();
// 3.2.3: пока Claude Desktop закрыт, проверка лампочки (fetch к 127.0.0.1:47616) даёт в консоли браузера «ERR_CONNECTION_REFUSED» — это ожидаемо
const consoleErr = R.console.filter((x) => !/ERR_CONNECTION_REFUSED/.test(x));
ok('нет ошибок в консоли (кроме отказа соединения лампочки, пока сервера нет)', consoleErr.length === 0, consoleErr);
writeFileSync(join(OUT, 'new-work-report.json'), JSON.stringify(R, null, 1));
const failed = R.checks.filter((c) => !c.ok);
console.log(JSON.stringify({ passed: R.checks.length - failed.length, failed: failed.map((c) => c.name), shots: readdirSync(SHOTS) }, null, 1));
process.exit(failed.length ? 1 : 0);
