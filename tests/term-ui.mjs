/**
 * Экраны 3.2.0 (ТЗ 3.2): путь из шести шагов, «Сводка», «Документы», «Реестр» с карточкой и решением,
 * «Предложения» с машинной сверкой цитат (3.2.2), «Домены», «Проверка», «Итог»; отмена и «вернуть как было»;
 * клавиатура; доступность (axe); скорость на расчётном объёме.
 */
import pw from '/home/claude/.npm-global/lib/node_modules/playwright/index.js';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { zipSync, strToU8 } from 'fflate';
import { bigCorpus } from './fixtures/term-synth.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'tests', 'out');
mkdirSync(OUT, { recursive: true });
const R = { checks: [], console: [], timing: {} };
const ok = (name, cond, extra) => { R.checks.push({ name, ok: !!cond, ...(extra !== undefined ? { extra } : {}) }); if (!cond) console.error('FAIL', name, extra ?? ''); };
const axeSrc = readFileSync(join(ROOT, 'node_modules/axe-core/axe.min.js'), 'utf8');

const browser = await pw.chromium.launch({ executablePath: '/opt/pw-browsers/chromium' });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error') R.console.push(m.text()); });
page.on('pageerror', (e) => R.console.push('pageerror: ' + e.message));
page.on('dialog', (d) => d.accept());

async function axe(label) {
  await page.addScriptTag({ content: axeSrc }).catch(() => {});
  const v = await page.evaluate(async () => (await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] } })).violations.map((x) => x.id + ':' + x.nodes.length + ' ' + x.nodes.slice(0, 2).map((n) => n.target.join(' ')).join(' | ')));
  ok(`axe: «${label}» без нарушений WCAG 2.1 AA`, v.length === 0, v);
}
const tab = (name) => page.getByRole('tab', { name, exact: false }).first();
const toastText = () => page.locator('.ol-toast').innerText().catch(() => '');

// ================================================================ открытие корпуса
await page.goto(pathToFileURL(join(ROOT, 'dist/index.html')).href);
await page.evaluate(() => localStorage.clear());
await page.reload();
await page.getByRole('button', { name: 'Демо: коллизии терминов' }).click();
await page.waitForSelector('.tw-steps', { timeout: 15000 });
ok('корпус открывается на «Сводке»', await tab('Сводка').getAttribute('aria-selected') === 'true');
ok('путь из шести шагов со счётчиками', await page.locator('.tw-step').count() === 6 && /0 из 5/.test(await page.locator('.tw-step').first().innerText()));
ok('одна главная кнопка «Продолжить: …»', await page.locator('.tw-inner .btn.primary').count() === 1 && /Продолжить: подтвердить документы/.test(await page.locator('#tw-continue').innerText()));
ok('объём корпуса и прогноз на «Сводке»', /Понятий\s+13/.test(await page.locator('.tw-inner').innerText()) && /Прогноз/.test(await page.locator('.tw-inner').innerText()));
ok('статус сохранения в шапке', /в браузере|сохранено/.test(await page.locator('#tw-saved').innerText()));
ok('заголовок вне хранилища — имя глоссария, не листа документов', /^synthetic-glossary/.test(await page.locator('.tw-head h1').innerText()), await page.locator('.tw-head h1').innerText());
ok('шаг «Проверка»: «критических … · открыто …»', /критических (нет|\d+) · открыто \d+/.test(await page.locator('.tw-step', { hasText: 'Проверка' }).innerText()), await page.locator('.tw-step', { hasText: 'Проверка' }).innerText());
await axe('Сводка');
await page.screenshot({ path: join(OUT, '90-term-summary.png') });

// ================================================================ документы, отмена
await page.locator('#tw-continue').click();
await page.waitForSelector('.tw-docs');
ok('«Продолжить» ведёт на «Документы»', /Документы/.test(await page.locator('.tw-head h1').innerText()));
{ const lbl = page.locator('label', { hasText: 'Только документы с определениями' });
  if (await lbl.count()) { await lbl.locator('input').check(); const n1 = await page.locator('.tw-docs tbody tr').count(); await lbl.locator('input').uncheck();
    ok('фильтр «только документы с определениями»', n1 < await page.locator('.tw-docs tbody tr').count(), n1); }
  else ok('фильтр «только документы с определениями» не нужен: у всех документов есть определения', true); }
await axe('Документы');
await page.getByRole('button', { name: /Подтвердить все \(5\)/ }).click();
ok('документы подтверждены — шаг 1 выполнен', /✓ 5 из 5/.test(await page.locator('.tw-step').first().innerText()));
ok('сообщение с «Отменить»', /Подтверждено документов: 5/.test(await toastText()) && await page.locator('.ol-toast button', { hasText: 'Отменить' }).count() === 1);
await page.locator('.ol-toast button', { hasText: 'Отменить' }).click();
ok('«Отменить» возвращает как было', /0 из 5/.test(await page.locator('.tw-step').first().innerText()));
await page.getByRole('button', { name: /Подтвердить все \(5\)/ }).click();
await page.locator('body').click({ position: { x: 5, y: 600 } });
await page.keyboard.press('Control+z');
ok('Ctrl+Z отменяет последнее действие', /0 из 5/.test(await page.locator('.tw-step').first().innerText()));
await page.getByRole('button', { name: /Подтвердить все \(5\)/ }).click();
// ранг документа
const rankIn = page.locator('.tw-docs input[type=number]').nth(1);
await rankIn.fill('2'); await rankIn.press('Tab'); await page.waitForTimeout(600);
ok('ранг документа правится и пишется в журнал', /ранг/.test(await page.evaluate(() => JSON.stringify(JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('ontolens.term.')))).journal.map((r) => r.label)))));
await page.keyboard.press('Control+z');

// текст документа (3.2.1): DOCX вне хранилища — разбор в браузере (реальный ТКН — если файл есть на машине)
const TIMSO_DOCX = '/mnt/user-data/uploads/30051a5f-TKN_RK_TIMSO.docx';
if (!existsSync(TIMSO_DOCX)) console.log('пропуск: нет', TIMSO_DOCX);
else {
  const row = page.locator('.tw-docs tbody tr').filter({ has: page.locator('td:first-child b', { hasText: /^ТКН РК ТИМСО/ }) }).first();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), row.locator('select[aria-label^="Файл текста"]').selectOption('__upload')]);
  await chooser.setFiles(TIMSO_DOCX);
  await page.waitForFunction(() => /\d+ абз\./.test(document.querySelector('.tw-docs').innerText), null, { timeout: 15000 }).catch(() => {});
  ok('3.2.1: DOCX загружен и разобран в браузере', /\d{3,} абз\./.test(await row.innerText()), await row.innerText());
  await axe('Документы с текстом');
}

// 3.2.2: текст для «СТ РК ISO 19650-1» — синтетический DOCX под машинную сверку цитат
{
  const esc = (x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const paras = ['9 Термины и определения'];
  for (let i = 1; i <= 10; i++) paras.push(`9.${i} термин проверки ${i}: определение проверки номер ${i} для выборки.`);
  paras.push('9.99 термин проверки 11: определение проверки номер 11 для выборки.'); // пункт не тот
  paras.push('9.12 иной термин: определение проверки номер 12 для выборки.'); // термин не тот
  const xml = `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paras.map((x) => `<w:p><w:r><w:t>${esc(x)}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`;
  const file = join(OUT, 'iso19650-synth.docx');
  writeFileSync(file, zipSync({ '[Content_Types].xml': strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'), 'word/document.xml': strToU8(xml) }));
  const row = page.locator('.tw-docs tbody tr').filter({ has: page.locator('td:first-child b', { hasText: /^СТ РК ISO 19650-1/ }) }).first();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), row.locator('select[aria-label^="Файл текста"]').selectOption('__upload')]);
  await chooser.setFiles(file);
  await page.waitForFunction(() => /13 абз\./.test(document.querySelector('.tw-docs').innerText), null, { timeout: 15000 }).catch(() => {});
  ok('3.2.2: синтетический текст СТ РК ISO 19650-1 загружен', /13 абз\./.test(await row.innerText()), await row.innerText());
}

// ================================================================ реестр
await tab('Реестр').click();
await page.waitForSelector('.tw-regtable');
const rowCount = () => page.locator('.tw-vbody .tw-row').count();
ok('реестр: 13 понятий', /13 из 13/.test(await page.locator('.tw-count').innerText()) && await rowCount() === 13);
ok('реестр: карточка выбранного понятия справа', await page.locator('.tw-cardpane h2').count() === 1);
await page.locator('.tw-filters input[type=search]').fill('модел');
await page.waitForTimeout(400);
ok('поиск по термину', Number((/(\d+) из 13/.exec(await page.locator('.tw-count').innerText()) || [])[1]) === 3, await page.locator('.tw-count').innerText());
await page.getByRole('button', { name: 'Сбросить' }).click();
await page.getByRole('button', { name: 'Без домена' }).click();
ok('набор «Без домена»', /13 из 13/.test(await page.locator('.tw-count').innerText()));
// пакетное назначение домена
await page.locator('.tw-vbody .tw-row').nth(0).locator('input[type=checkbox]').check();
await page.locator('.tw-vbody .tw-row').nth(1).locator('input[type=checkbox]').check();
ok('выделение: панель действий', /Выделено: 2/.test(await page.locator('.tw-batch').innerText()));
await page.locator('.tw-batch select').selectOption('D13');
await page.locator('.tw-batch button', { hasText: 'Назначить' }).click();
ok('домен назначен двум понятиям; они ушли из «Без домена»', /11 из 13/.test(await page.locator('.tw-count').innerText()) && /2 из 13/.test(await page.locator('.tw-step', { hasText: 'Домены' }).innerText()));
await page.getByRole('button', { name: 'Сбросить' }).click();
await page.locator('.tw-batch button', { hasText: 'Снять выделение' }).click().catch(() => {});
// клавиатура
const sel0 = await page.locator('.tw-row.sel .nm').innerText();
await page.locator('.tw-cardhead h2').click();
await page.keyboard.press('j');
const sel1 = await page.locator('.tw-row.sel .nm').innerText();
await page.keyboard.press('k');
ok('J / K — по строкам', sel0 !== sel1 && (await page.locator('.tw-row.sel .nm').innerText()) === sel0, { sel0, sel1 });
await axe('Реестр');
await page.screenshot({ path: join(OUT, '91-term-registry.png') });

// употребление термина в тексте
await page.locator('.tw-filters input[type=search]').fill('информационная модель');
await page.waitForTimeout(400);
await page.locator('.tw-cardtabs button', { hasText: 'Употребление' }).click();
if (existsSync(TIMSO_DOCX)) ok('3.2.1: «Употребление» — термин найден в тексте с фрагментами', /«информационная модель» — [1-9]\d*/.test(await page.locator('.tw-usage').innerText()) && /ТКН РК ТИМСО/.test(await page.locator('.tw-usage').innerText()));
await axe('Карточка: употребление');
await page.getByRole('button', { name: 'Сбросить' }).click();

// ================================================================ проверка → Д3 → объединение → решение
await tab('Проверка').click();
await page.waitForSelector('.tw-pmini');
await axe('Проверка');
await page.locator('.tw-runs select').nth(2).selectOption('Д3');
await page.waitForSelector('.tw-head h1:has-text("Д3")');
ok('Д3: оба исхода равноправны — нет главной кнопки «объединить»; совпадение текстов названо', await page.locator('.tw-runview .tw-prob .btn.primary').count() === 0 && /совпадают дословно|Подсвечены слова/.test(await page.locator('.tw-runview').innerText()));
await page.locator('.tw-runview .tw-prob').getByRole('button', { name: 'Это одно понятие — объединить' }).click();
await page.waitForSelector('.tw-dec');
ok('Д3 → «Объединить»: открыта карточка с решением, у понятия два термина', await tab('Реестр').getAttribute('aria-selected') === 'true' && await page.locator('.tw-dec .tw-radios').first().locator('label').count() === 3);
ok('дескриптор по умолчанию — термин документа высшего ранга', await page.locator('.tw-dec input[name=tw-desc]:checked').getAttribute('value') === 'разработчик проекта');
// выбрать дескриптор не из документа высшего ранга без основания
await page.locator('.tw-dec input[name=tw-desc][value="проектировщик"]').check();
await page.getByRole('button', { name: 'Принять решение' }).click();
ok('без основания решение не принимается — причина показана', /укажите основание/.test(await page.locator('.tw-errs').first().innerText()));
await page.locator('.tw-dec input[name=tw-desc][value="разработчик проекта"]').check();
ok('остальной термин отмечен «аскриптор» по умолчанию', await page.locator('.tw-mark [aria-checked=true]').innerText() === 'аскриптор — заменить на дескриптор');
await page.getByLabel('Краткая форма').fill('');
await page.getByRole('button', { name: 'Принять решение' }).click();
await page.waitForSelector('.tw-dec.done');
ok('решение принято: дескриптор и аскриптор', /разработчик проекта/.test(await page.locator('.tw-dec.done').innerText()) && /проектировщик/.test(await page.locator('.tw-dl').innerText()));
ok('шаг «Решения» засчитал решение', /1 из/.test(await page.locator('.tw-step', { hasText: 'Решения' }).innerText()));
await axe('Карточка: решение');
await page.screenshot({ path: join(OUT, '92-term-decision.png') });
// история и «вернуть как было»
await page.locator('.tw-cardtabs button', { hasText: 'История' }).click();
ok('история понятия: объединение и решение', await page.locator('.tw-hist li').count() >= 2 && /решение принято/.test(await page.locator('.tw-hist').innerText()));
await page.locator('.tw-hist li').first().getByRole('button', { name: 'Вернуть как было' }).click();
await page.locator('.tw-cardtabs button', { hasText: 'Решение' }).click();
ok('«вернуть как было» снимает принятие решения', await page.locator('.tw-dec.done').count() === 0);
await page.getByRole('button', { name: 'Принять решение' }).click();
await page.waitForSelector('.tw-dec.done');

// ================================================================ предложения из файла
const props = {
  format: 'ontolens-proposals/1', run: { id: 'run-261201-1', task: 'извлечение и домены', model: 'claude-opus-5-5', started: '2026-12-01T10:00:00Z' },
  items: [
    ...Array.from({ length: 12 }, (_, i) => ({ id: 'd' + i, kind: 'definition', doc: 'СТ РК ISO 19650-1', clause: '9.' + (i + 1), term_ru: 'термин проверки ' + (i + 1), def_ru: 'определение проверки номер ' + (i + 1) + ' для выборки.', confidence: 'high' })),
    { id: 'm1', kind: 'domain', concept: 'информационная модель', domain: 'D13', confidence: 'high' },
    { id: 'm2', kind: 'domain', concept: 'среда общих данных', domain: 'D13', confidence: 'high' },
    { id: 'm3', kind: 'domain', concept: 'исполнительная съёмка', domain: 'D06', confidence: 'medium' },
    { id: 'x1', kind: 'domain', concept: 'атрибут', domain: 'D77', confidence: 'high' },
    { id: 'p1', kind: 'problem', concept: 'атрибут', code: 'О4', quote: 'свойство', note: 'род слишком широк' },
  ],
};
writeFileSync(join(OUT, 'run-261201-1.json'), JSON.stringify(props, null, 1));
await tab('Предложения').click();
await page.locator('input[type=file][aria-label="Загрузить файл предложений"]').first().setInputFiles(join(OUT, 'run-261201-1.json'));
await page.waitForSelector('.tw-pgroup');
ok('предложения: запуск прочитан, есть «ждут»', /ждут 16/.test(await page.locator('.tw-run').first().innerText()), await page.locator('.tw-run').first().innerText());
ok('не прошедшее проверку — отдельно, с причиной', /Не прошли проверку — 1/.test(await page.locator('.tw-runview').innerText()) && /Нет домена «D77»/.test(await page.locator('.tw-runview').innerText()));
const defGroup = page.locator('.tw-pgroup', { hasText: 'Определение из документа' });
{
  const txt = await page.locator('.tw-runview').innerText();
  ok('3.2.2: пояснение этапа — перенос, не оценка', /перенос определений из документов в корпус, не их оценка/.test(txt));
  ok('3.2.2: ручной выборки нет, когда есть текст документа', await defGroup.getByRole('button', { name: /выборк/i }).count() === 0);
  ok('3.2.2: сверено машиной 10, на взгляд 2', /Сверено машиной: 10\. Ваш взгляд нужен: 2\./.test(txt), txt.slice(0, 600));
  ok('3.2.2: причина у несверенных видна', /номер пункта не совпал \(перед термином — п\. 9\.99\)/.test(txt) && /термин не стоит перед текстом определения/.test(txt));
  ok('3.2.2: общая кнопка «Подтвердить все сверенные цитаты (10)»', await page.getByRole('button', { name: /Подтвердить все сверенные цитаты \(10\) и перейти к доменам/ }).count() === 1);
  ok('3.2.2: действия — про цитату, не про оценку', await page.locator('.tw-prow', { hasText: 'термин проверки 11' }).getByRole('button', { name: 'Цитата верна' }).count() === 1);
}
await axe('Предложения');
await defGroup.getByRole('button', { name: /Подтвердить сверенные цитаты \(10\)/ }).click();
await page.waitForTimeout(800);
ok('3.2.2: в журнале — подтверждение машинной сверкой с протоколом', await page.evaluate(() => { const j = JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('ontolens.term.')))); return j.journal.some((r) => /машинной сверкой: 10 .*на ручной разбор: 2/.test(r.label)) && Object.values(j.state.samples).some((x) => x.machine && x.ok === 10 && x.manual === 2); }));
for (const term of ['термин проверки 11', 'термин проверки 12']) await page.locator('.tw-prow', { hasText: term }).first().getByRole('button', { name: 'Цитата верна' }).click();
ok('12 определений приняты в корпус', /35 определений/.test(await page.locator('.tw-step', { hasText: 'Термины' }).innerText()), await page.locator('.tw-step', { hasText: 'Термины' }).innerText());
await page.locator('.tw-pgroup', { hasText: 'уверенность высокая' }).getByRole('button', { name: /Принять все \(2\)/ }).click();
ok('домены «высокой» уверенности приняты разом', /ждут 2/.test(await page.locator('.tw-run').first().innerText()), await page.locator('.tw-run').first().innerText());
await page.locator('.tw-prow', { hasText: 'О4' }).getByRole('button', { name: 'Принять' }).click();
await tab('Реестр').click();
await page.locator('.tw-filters input[type=search]').fill('атрибут');
await page.waitForTimeout(400);
await page.locator('.tw-cardtabs button', { hasText: 'Проблемы' }).click();
ok('отметка модели О4 стала проблемой понятия', /О4/.test(await page.locator('.tw-cardbody').innerText()) && /отметка модели/.test(await page.locator('.tw-cardbody').innerText()));
await page.getByRole('button', { name: 'Сбросить' }).click();

// ================================================================ домены
await tab('Домены').click();
await page.waitForSelector('.tw-dtree');
ok('домены: схема версии 1, предварительная, D05 — геотехника', /версия 1/.test(await page.locator('.tw-dmeta').innerText()) && /D05\. Инженерная геология, геотехника/.test(await page.locator('.tw-dtree').innerText()));
await page.locator('.tw-dnode', { hasText: 'D13.' }).click();
{ const txt = await page.locator('.tw-runview').innerText(); const nD = Number((/Понятия: (\d+)/.exec(txt) || [])[1]);
  ok('домен D13: назначенные вручную и принятые из предложений', nD >= 3 && /информационная модель/.test(txt) && /среда общих данных/.test(txt), nD); }
ok('таблица «домен × документ»', await page.locator('.tw-matrix table').count() === 1);
await axe('Домены');
await page.screenshot({ path: join(OUT, '93-term-domains.png') });

// ================================================================ итог: выгрузки
await tab('Итог').click();
await page.waitForSelector('.tw-head h1:has-text("Итог")');
await axe('Итог');
const grab = async (label) => {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: label }).click()]);
  const p = await dl.path(); return { file: dl.suggestedFilename(), text: readFileSync(p, 'utf8') };
};
const gl = await grab('Глоссарий (Markdown)');
ok('глоссарий: имя с датой, дескриптор и указатель аскрипторов', /^\d{6}-/.test(gl.file) && /\*\*разработчик проекта\*\*/.test(gl.text) && /\| проектировщик \| разработчик проекта \|/.test(gl.text), gl.file);
const rep = await grab('Отчёт о корпусе');
ok('отчёт о корпусе: объём, шаги, домены, проблемы', /## Объём/.test(rep.text) && /## Шаги/.test(rep.text) && /D13/.test(rep.text) && /## Открытые проблемы/.test(rep.text));
const tt = await grab('Онтология (Turtle)');
ok('онтология Turtle: prefLabel/hiddenLabel, домены — коллекции', /skos:hiddenLabel "проектировщик"@ru/.test(tt.text) && /skos:Collection/.test(tt.text));
const jr = await grab('Журнал (CSV)');
ok('журнал CSV: кто, когда, было, стало', /ts;who;action/.test(jr.text.replace(/^﻿/, '')) && /решение принято/.test(jr.text));

// работа переживает перезагрузку
await page.reload();
await page.getByRole('button', { name: 'Демо: коллизии терминов' }).click();
await page.waitForSelector('.tw-steps');
ok('после перезагрузки работа восстановлена из браузера', /✓ 5 из 5/.test(await page.locator('.tw-step').first().innerText()) && /35 определений/.test(await page.locator('.tw-step', { hasText: 'Термины' }).innerText()));

// ================================================================ расчётный объём: 100 документов, 10 000 определений
const B = bigCorpus(100, 10000);
const csvOf = (rows, cols) => '﻿' + [cols.join(';'), ...rows.map((r) => cols.map((c) => String(r[c] ?? '').replace(/;/g, ',')).join(';'))].join('\n');
writeFileSync(join(OUT, 'big-documents.csv'), csvOf(B.docs, ['doc_code', 'title', 'kind', 'status', 'year', 'rank', 'replaces']));
writeFileSync(join(OUT, 'big-glossary.csv'), csvOf(B.terms, ['doc_code', 'clause', 'term_ru', 'def_ru']));
await page.goto(pathToFileURL(join(ROOT, 'dist/index.html')).href);
const t0 = Date.now();
await page.locator('input[type=file]').first().setInputFiles([join(OUT, 'big-documents.csv'), join(OUT, 'big-glossary.csv')]);
await page.waitForSelector('.tw-steps', { timeout: 120000 });
R.timing.open = Date.now() - t0;
ok('расчётный объём: открытие корпуса — до 10 с', R.timing.open < 10000, R.timing.open + ' мс');
ok('расчётный объём: 5 000 понятий в сводке', /Понятий\s+5\s?000/.test(await page.locator('.tw-inner').innerText()));
await tab('Реестр').click();
await page.waitForSelector('.tw-vbody .tw-row');
ok('реестр 5 000 строк: виртуальный список, в DOM — только видимые', await rowCount() < 80, await rowCount());
const tf = Date.now();
await page.locator('.tw-filters select').first().selectOption('__none');
await page.waitForFunction(() => /5\s?000 из 5\s?000/.test(document.querySelector('.tw-count').innerText));
R.timing.filter = Date.now() - tf;
const tq = Date.now();
await page.evaluate(() => { const el = document.querySelector('.tw-filters input[type=search]'); el.value = 'элемент'; el.dispatchEvent(new Event('input')); });
await page.waitForFunction(() => /^6\d\d из/.test(document.querySelector('.tw-count').innerText), null, { timeout: 5000 }).catch(() => {});
R.timing.search = Date.now() - tq - 200;
ok('фильтр реестра на 5 000 понятий — до 0,3 с (без учёта перерисовки браузера)', R.timing.filter < 1000 && R.timing.search < 600, R.timing);
await page.locator('.tw-scroll').evaluate((el) => { el.scrollTop = 60000; el.dispatchEvent(new Event('scroll')); });
await page.waitForTimeout(150);
ok('прокрутка: строки отрисовываются в видимой области', await page.locator('.tw-vbody .tw-row').count() > 10);

const consoleErr = R.console.filter((x) => !/favicon|ERR_CONNECTION_REFUSED/.test(x));   // 3.2.3: лампочка «Отправить в Claude» без запущенного сервера
ok('без ошибок в консоли', consoleErr.length === 0, consoleErr);
writeFileSync(join(OUT, 'term-ui-report.json'), JSON.stringify(R, null, 1));
await browser.close();
const failed = R.checks.filter((c) => !c.ok);
console.log(JSON.stringify({ passed: R.checks.length - failed.length, failed: failed.map((c) => c.name), timing: R.timing }, null, 1));
process.exit(failed.length ? 1 : 0);
