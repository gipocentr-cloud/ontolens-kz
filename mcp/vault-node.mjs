/**
 * Хранилище моделей на диске для MCP-сервера (Node): корпуса версий, работа редактора, тексты документов.
 * Тот же формат, что у приложения (ТЗ 3.2, 9.1). Сервер пишет только предложения (work\proposals\)
 * и извлечённый текст документов (…\Источник\<файл>.txt).
 */
import { readFile, writeFile, readdir, stat, mkdir, rename, unlink } from 'node:fs/promises';
import { join, resolve, relative, isAbsolute, extname, basename, dirname } from 'node:path';
import { corpusFromFiles } from '../src/corpus/glossary.js';
import { normalizeState } from '../src/term/state.js';
import { effectiveCorpus, buildIndex } from '../src/term/build.js';
import { findProblems } from '../src/term/problems.js';
import { docxToParagraphs, decodeText, mdToLines } from '../src/term/extract.js';
import { textIndex } from '../src/term/usage.js';
import { parseRunFile, signature, checkItem, pendingDocsOf } from '../src/term/proposals.js';
import { sourceText } from '../src/term/verify.js';
import { parseTask, TASK_DIR } from '../src/term/tasks.js';

export const SOURCE_DIR = 'Источник';
export const WORK_DIR = 'work';
const DIR_PREFIX = 'OntoLensF_';

export function vaultRoot() {
  const v = process.env.ONTOLENS_VAULT;
  if (!v) throw new Error('Не задана папка хранилища (ONTOLENS_VAULT). Укажите её в настройках расширения OntoLens.');
  return resolve(v);
}

/** Путь из аргумента: обратная косая черта Windows → прямая, без лишних пробелов. */
export const normPath = (p) => String(p || '').trim().replace(/\\/g, '/').replace(/\/+/g, '/');

/** Путь внутри хранилища; всё, что выходит за него, — отказ. pathmod — для проверки правил Windows (path.win32). */
export function inside(root, p, pathmod = null) {
  const R = pathmod ? pathmod.resolve : resolve, Rel = pathmod ? pathmod.relative : relative, Abs = pathmod ? pathmod.isAbsolute : isAbsolute;
  const abs = R(root, p);
  const rel = Rel(root, abs);
  if (rel === '') return abs;
  if (rel.startsWith('..') || Abs(rel)) throw new Error(`Путь вне хранилища: ${p}`);
  return abs;
}

const exists = async (p) => { try { await stat(p); return true; } catch (e) { return false; } };
const readText = async (p) => { try { return await readFile(p, 'utf8'); } catch (e) { return null; } };
const isDir = async (p) => { try { return (await stat(p)).isDirectory(); } catch (e) { return false; } };

/** Версии с корпусом: …\OntoLensF_*\<версия>\corpus\*.csv. Новые сверху. */
export async function listCorpora(root) {
  const out = [];
  if (!(await isDir(root))) throw new Error(`Папка хранилища не найдена: ${root}. Проверьте путь в настройках расширения OntoLens.`);
  for (const d of await readdir(root).catch(() => [])) {
    if (!d.startsWith(DIR_PREFIX) || !(await isDir(join(root, d)))) continue;
    const vers = [];
    for (const v of await readdir(join(root, d))) {
      const cp = join(root, d, v, 'corpus');
      if (!(await isDir(cp))) continue;
      const csv = (await readdir(cp)).filter((f) => /\.(csv|tsv)$/i.test(f));
      if (csv.length) vers.push({ direction: d, version: v, ref: `${d}/${v}`, csv });
    }
    vers.sort((a, b) => b.version.localeCompare(a.version, 'ru', { numeric: true }));
    vers.forEach((x, i) => { x.latest = i === 0; out.push(x); });
  }
  return out;
}

export const EMPTY_HINT = 'Скорее всего, в настройках расширения выбрана не та папка. Claude Desktop → Настройки → Extensions → OntoLens → Configure: «Папка хранилища OntoLens» — корневая папка, в которой лежат папки OntoLensF_<направление> (например D:\\Prog\\OntoLens_Files). Сохраните и перезапустите Claude Desktop.';

/** «OntoLensF_TIMSO/261116-…-v0.2.1», имя версии или имя направления (тогда — последняя версия). */
export async function resolveCorpus(root, ref) {
  const all = await listCorpora(root);
  if (!all.length) throw new Error(`В хранилище ${root} нет версий с корпусом: ожидается OntoLensF_<направление>\\<версия>\\corpus\\*.csv. ${EMPTY_HINT}`);
  const r = normPath(ref).replace(/\/+$/, '');
  const hit = all.find((x) => x.ref === r) || all.find((x) => x.version === r) || all.find((x) => x.direction === r && x.latest)
    || all.find((x) => x.direction === DIR_PREFIX + r && x.latest);
  if (!hit) throw new Error(`Корпус «${ref}» не найден. Есть: ${all.map((x) => x.ref).join('; ')}`);
  return { ...hit, dir: join(root, hit.direction, hit.version), dirDirection: join(root, hit.direction) };
}

const cache = new Map();

/** Загрузить корпус версии со всем состоянием работы. Кэш — по времени изменения файлов. */
export async function loadCorpus(root, ref) {
  const c = await resolveCorpus(root, ref);
  const files = [];
  for (const f of c.csv) files.push({ name: f, text: await readFile(join(c.dir, 'corpus', f), 'utf8') });
  const stamps = [];
  for (const f of ['decisions.json', 'domains.json']) { try { stamps.push((await stat(join(c.dir, WORK_DIR, f))).mtimeMs); } catch (e) { stamps.push(0); } }
  const key = c.ref + '|' + files.map((f) => f.text.length).join(',') + '|' + stamps.join(',');
  const prev = cache.get(c.ref);
  if (prev && prev.key === key) { await refreshRuns(prev); return prev; }
  const base = corpusFromFiles(files, { name: c.version });
  let st = {};
  // приложение может писать файл в этот момент — несколько попыток прочитать целый JSON
  const readJson = async (name) => {
    for (let k = 0; k < 3; k++) {
      const t = await readText(join(c.dir, WORK_DIR, name));
      if (t == null) return null;
      try { JSON.parse(t); return t; } catch (e) { await new Promise((r) => setTimeout(r, 150)); }
    }
    return readText(join(c.dir, WORK_DIR, name));
  };
  const dec = await readJson('decisions.json');
  const dom = await readJson('domains.json');
  try { if (dec) st = { ...(JSON.parse(dec).state || {}) }; } catch (e) { throw new Error('work\\decisions.json повреждён: ' + e.message); }
  try { if (dom) Object.assign(st, JSON.parse(dom).state || {}); } catch (e) { throw new Error('work\\domains.json повреждён: ' + e.message); }
  const state = normalizeState(st);
  const corpus = effectiveCorpus(base, state);
  const idx = buildIndex(corpus, state);
  const probs = findProblems(corpus, idx, state);
  const L = { key, c, base, state, corpus, idx, probs, texts: new Map(), textIx: new Map(), runs: [] };
  await refreshRuns(L);
  cache.set(c.ref, L);
  return L;
}

/** Предложения всех запусков и решения по ним. */
export async function refreshRuns(L) {
  const pd = join(L.c.dir, WORK_DIR, 'proposals');
  const runs = [];
  for (const f of (await readdir(pd).catch(() => [])).filter((x) => /\.json$/i.test(x))) {
    try { runs.push(parseRunFile(await readFile(join(pd, f), 'utf8'), f)); } catch (e) { /* повреждённый файл — пропуск */ }
  }
  L.runs = runs;
  const decided = new Map();
  const pending = new Map();
  for (const r of runs) for (const it of r.items) {
    const s = (L.state.proposalStatus[r.run.id] || {})[it.id];
    const sig = signature(it);
    // 3.2.3: не прошедшее проверку не «ждёт решения» — иначе исправленное предложение отсеивалось как повтор, а понятие пропадало из get_queue
    if (s) decided.set(sig, s.status); else if (!it.check_errors) pending.set(sig, { run: r.run.id, it });
  }
  L.decided = decided;
  L.pendingSig = pending;
  L.pendingDocs = pendingDocsOf(runs, L.state);
}

/** Файлы-источники: Источник\ версии и Источник\ направления. Пути — относительно папки версии. */
export async function sourceFiles(L) {
  const out = [];
  for (const [base, rel] of [[join(L.c.dir, SOURCE_DIR), SOURCE_DIR], [join(L.c.dirDirection, SOURCE_DIR), '../' + SOURCE_DIR]]) {
    for (const f of await readdir(base).catch(() => [])) {
      if (/\.(docx|pdf|txt|md)$/i.test(f) && !/\.(docx|pdf)\.txt$/i.test(f)) out.push({ file: `${rel}/${f}`, name: f, abs: join(base, f) });
    }
  }
  return out;
}

/** Файл документа: из реквизитов, поправленных редактором, или из принятого документа. */
export function docFile(L, docId) {
  const o = L.state.docs[docId];
  if (o && o.file) return o.file;
  const a = L.state.added.docs[docId];
  return a && a.file ? a.file : null;
}

/** Текст документа строками. Кэш — рядом с файлом: <файл>.txt. */
export async function documentLines(root, L, docId) {
  if (L.texts.has(docId)) return L.texts.get(docId);
  const file = docFile(L, docId);
  if (!file) return null;
  const lines = await fileLines(root, L, file);
  L.texts.set(docId, lines);
  return lines;
}

/** Строки файла-источника по пути относительно папки версии; DOCX и PDF — через кэш <файл>.txt. */
export async function fileLines(root, L, file) {
  const key = 'file:' + file;
  if (L.texts.has(key)) return L.texts.get(key);
  const abs = inside(root, join(L.c.dir, file));
  const ext = extname(abs).toLowerCase();
  let lines;
  if (ext === '.md') lines = mdToLines(decodeText(await readFile(abs)));
  else if (ext === '.txt') lines = decodeText(await readFile(abs)).split(/\r?\n/);
  else {
    const cachePath = abs + '.txt';
    const cached = await readText(cachePath);
    const src = await stat(abs).catch(() => null);
    const cst = await stat(cachePath).catch(() => null);
    if (cached != null && src && cst && cst.mtimeMs >= src.mtimeMs) lines = cached.split(/\r?\n/);
    else {
      lines = await extractLines(abs);
      await writeAtomic(cachePath, lines.join('\n')).catch(() => {});
    }
  }
  lines = lines.filter((x) => x.trim());
  L.texts.set(key, lines);
  return lines;
}

export async function extractLines(abs) {
  const ext = extname(abs).toLowerCase();
  const bytes = await readFile(abs);
  if (ext === '.docx') return docxToParagraphs(new Uint8Array(bytes));
  if (ext === '.pdf') return pdfLines(bytes);
  if (ext === '.md') return mdToLines(decodeText(bytes));
  if (ext === '.txt') return decodeText(bytes).split(/\r?\n/);
  throw new Error(`Формат ${ext} не поддерживается: нужен DOCX, PDF с текстовым слоем или TXT`);
}

/** PDF с текстовым слоем → строки (pdf.js). Скан без текста — ошибка с понятным текстом. */
export async function pdfLines(bytes) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false, useSystemFonts: false, verbosity: 0 }).promise;
  const lines = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const tc = await (await doc.getPage(p)).getTextContent();
    let cur = '';
    for (const it of tc.items) { cur += it.str; if (it.hasEOL) { lines.push(cur.trim()); cur = ''; } }
    if (cur.trim()) lines.push(cur.trim());
  }
  const chars = lines.join('').replace(/\s/g, '').length;
  if (chars < 50 * Math.max(1, doc.numPages) / 10) throw new Error('В PDF почти нет текстового слоя (похоже на скан). Распознавание сканов — вне OntoLens 3.2.');
  return lines.filter(Boolean);
}

export async function textIndexOf(root, L, docId) {
  if (L.textIx.has(docId)) return L.textIx.get(docId);
  const lines = await documentLines(root, L, docId);
  const ix = lines ? textIndex(lines) : null;
  L.textIx.set(docId, ix);
  return ix;
}

/** Все тексты документов, которым разрешено уходить в модель (для проверки цитат), в нормализации verify.js. */
export async function docTextMap(root, L) {
  const m = new Map();
  for (const d of L.corpus.documents) {
    try { const lines = await documentLines(root, L, d.id); if (lines) m.set(d.id, sourceText(lines)); } catch (e) { /* нет текста */ }
  }
  return m;
}

/** Запись через временный файл и переименование: приложение не увидит недописанный файл. */
export async function writeAtomic(path, text) {
  const tmp = path + '.tmp-' + process.pid;
  await writeFile(tmp, text, 'utf8');
  // Windows: файл может быть на мгновение занят (приложение OntoLens, антивирус, индексатор) — повтор
  for (let k = 0; ; k++) {
    try { await rename(tmp, path); return; } catch (e) {
      if (k >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) { await unlink(tmp).catch(() => {}); throw e; }
      await new Promise((r) => setTimeout(r, 60 * (k + 1)));
    }
  }
}

/** Файл запуска: work\proposals\<id>.json. */
export async function writeRun(L, run, items) {
  const pd = join(L.c.dir, WORK_DIR, 'proposals');
  await mkdir(pd, { recursive: true });
  const clean = items.map((it) => { const x = { ...it }; for (const k of Object.keys(x)) if (k.startsWith('_')) delete x[k]; return x; });
  await writeAtomic(join(pd, run.id + '.json'), JSON.stringify({ format: 'ontolens-proposals/1', run, items: clean }, null, 1));
}

export async function readRun(L, runId) {
  const t = await readText(join(L.c.dir, WORK_DIR, 'proposals', runId + '.json'));
  if (t == null) throw new Error(`Запуск «${runId}» не найден в work\\proposals\\. Начните его через start_run.`);
  return parseRunFile(t, runId + '.json');
}

export async function nextRunId(L, today) {
  const pd = join(L.c.dir, WORK_DIR, 'proposals');
  const names = (await readdir(pd).catch(() => [])).map((f) => f.replace(/\.json$/i, ''));
  let n = 1;
  while (names.includes(`run-${today}-${n}`)) n++;
  return `run-${today}-${n}`;
}

export { checkItem, signature, basename, dirname, exists };

/** Очередь задач (3.2.4): все work\tasks\task-*.json во всех версиях хранилища. → [{ task, file, ref }] */
export async function scanTasks(root) {
  const out = [];
  if (!(await isDir(root))) throw new Error(`Папка хранилища не найдена: ${root}. ${EMPTY_HINT}`);
  for (const d of await readdir(root).catch(() => [])) {
    if (!d.startsWith(DIR_PREFIX)) continue;
    for (const v of await readdir(join(root, d)).catch(() => [])) {
      const td = join(root, d, v, WORK_DIR, TASK_DIR);
      for (const f of await readdir(td).catch(() => [])) {
        if (!/^task-.*\.json$/i.test(f)) continue;
        const t = parseTask(await readFile(join(td, f), 'utf8').catch(() => ''));
        if (t) out.push({ task: t, file: join(td, f), ref: `${d}/${v}` });
      }
    }
  }
  out.sort((a, b) => a.task.created.localeCompare(b.task.created));
  return out;
}
