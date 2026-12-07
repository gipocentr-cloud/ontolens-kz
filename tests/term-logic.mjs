/**
 * Приёмка логики 3.2.0 (ТЗ 3.2, раздел 13): синтетический корпус с заложенными случаями,
 * проверка предложений, решения, замена схемы доменов, возврат, выгрузки, производительность.
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { corpusFromTables } from '../src/corpus/glossary.js';
import { emptyState, change, revert } from '../src/term/state.js';
import { effectiveCorpus, buildIndex, findConcept } from '../src/term/build.js';
import { findProblems } from '../src/term/problems.js';
import { draftDecision, validateDecision, acceptEdits, ascriptorsOf } from '../src/term/decisions.js';
import { parseRunFile, checkItem, applyEdits, signature, schemeReplaceEdits, sampleIds } from '../src/term/proposals.js';
import { sourceIndex, verifyDefinition } from '../src/term/verify.js';
import { glossaryMarkdown, glossaryCsvRows, glossaryTurtle } from '../src/term/export.js';
import { synthCorpus, bigCorpus } from './fixtures/term-synth.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'tests', 'out');
mkdirSync(OUT, { recursive: true });
const R = { checks: [] };
const ok = (name, cond, extra) => { R.checks.push({ name, ok: !!cond, ...(extra !== undefined ? { extra } : {}) }); if (!cond) console.error('FAIL', name, extra ?? ''); };

// ---------------------------------------------------------------- синтетический корпус
const S = synthCorpus();
const base = corpusFromTables(S.terms, S.docs, { name: 'synth' });
const ctx = { state: emptyState(), journal: [] };
let corpus, idx, probs;
const re = () => { corpus = effectiveCorpus(base, ctx.state); idx = buildIndex(corpus, ctx.state); probs = findProblems(corpus, idx, ctx.state); };
re();
ok('корпус: 6 документов трёх эпох и трёх рангов', corpus.documents.length === 6 && new Set(corpus.documents.map((d) => d.rank)).size >= 3);
ok('корпус: 300 определений', corpus.definitions.length === 300, corpus.definitions.length);

// заложенные случаи: S.expect = {code: [ключевой термин…]}
const missing = [];
for (const [code, terms] of Object.entries(S.expect)) {
  for (const term of terms) {
    const hit = probs.list.some((p) => p.code === code && p.concepts.some((c) => { const e = idx.concepts.get(c); return e && e.terms.some((t) => t.text === term); }));
    if (!hit) missing.push(code + ' ' + term);
  }
}
ok('все заложенные случаи Д1–Д4, Т1–Т5, О1–О3, О5 найдены', !missing.length, missing);
const ctrl = S.control.map((t) => findConcept(idx, t)).filter(Boolean);
const falsePos = ctrl.filter((e) => (probs.byConcept.get(e.id) || []).length).map((e) => e.display + ': ' + probs.byConcept.get(e.id).map((p) => p.code).join(','));
ok('30 контрольных понятий найдены', ctrl.length === 30, ctrl.length);
ok('ложных срабатываний на контрольных понятиях — 0', !falsePos.length, falsePos);
const counts = {};
for (const p of probs.list) counts[p.code] = (counts[p.code] || 0) + 1;
// K1: один термин в двух документах с разными по существу определениями — заложено в случаях Т3 и Т4 (по 3)
const expK1 = probs.list.filter((p) => p.code === 'K1').every((p) => [...S.expect['Т3'], ...S.expect['Т4']].some((t) => p.text.includes('«' + t + '»')));
ok('K1 только там, где заложено расхождение по существу (Т3, Т4)', expK1 && counts.K1 === 6, probs.list.filter((p) => p.code === 'K1').map((p) => p.text));
ok('лишних срабатываний сверх заложенного нет', Object.entries(counts).every(([c, n]) => c === 'K1' || n <= (S.expect[c] || []).length * 2), counts);

// ---------------------------------------------------------------- предложения: 20 заведомо неверных
const schemeCodes = new Set(ctx.state.scheme.items.map((x) => x.code));
const bad = [
  { kind: 'definition', doc: 'Нет такого документа', clause: '1', term_ru: 'термин', def_ru: 'текст определения' },
  { kind: 'definition', doc: S.docs[0].doc_code, clause: '2', term_ru: '', def_ru: 'текст' },
  { kind: 'definition', doc: S.docs[0].doc_code, clause: '3', term_ru: 'опора', def_ru: '' },
  { kind: 'definition', doc: S.docs[0].doc_code, clause: '4', term_ru: 'балка', def_ru: 'балка' },
  { kind: 'definition', doc: S.docs[0].doc_code, clause: '5', term_ru: 'ригель', def_ru: 'горизонтальный элемент каркаса', quote: 'вертикальный' },
  { kind: 'domain', concept: S.control[0], domain: 'D77' },
  { kind: 'domain', concept: 'понятие которого нет', domain: 'D01' },
  { kind: 'domain', concept: S.control[1], domain: 'D01', extra: ['D88'] },
  { kind: 'merge', concepts: [S.control[2]] },
  { kind: 'merge', concepts: [S.control[3], 'нет такого понятия'] },
  { kind: 'split', concept: S.control[4], term: S.control[4] },
  { kind: 'split', concept: S.multiTerm[0].terms[0], term: 'чужой термин' },
  { kind: 'problem', concept: S.control[5], code: 'Я9', quote: '' },
  { kind: 'problem', concept: S.control[6], code: 'О4', quote: 'этой цитаты нет в определении' },
  { kind: 'decision', concept: S.multiTerm[0].terms[0], descriptor: { ru: '' }, others: {} },
  { kind: 'decision', concept: S.multiTerm[0].terms[0], descriptor: { ru: S.control[7] }, others: {} },
  { kind: 'decision', concept: S.multiTerm[1].terms[0], descriptor: { ru: S.multiTerm[1].terms[0] }, others: {} },
  { kind: 'scheme', items: [{ code: 'X1', title: '' }, { code: 'X1', title: 'дубль' }] },
  { kind: 'document', code: S.docs[1].doc_code, title: 'уже есть' },
  { kind: 'unknown_kind' },
];
// дубль определения: тот же документ и термин в другом пункте; тот же текст под другим термином
{
  const d0 = base.definitions.find((d) => d.docCode === S.docs[0].doc_code && d.text.ru);
  const dupTerm = { kind: 'definition', doc: d0.docCode, clause: '99.1', term_ru: d0.label.ru, def_ru: 'другой текст определения для проверки' };
  const dupText = { kind: 'definition', doc: d0.docCode, clause: '99.2', term_ru: 'другой термин проверки', def_ru: d0.text.ru };
  const c0 = { idx, st: ctx.state, decided: new Map(), schemeCodes: new Set(ctx.state.scheme.items.map((x) => x.code)) };
  ok('дубль определения (тот же термин в документе, другой пункт) отсеян', checkItem(dupTerm, c0).some((x) => /уже есть/.test(x)), checkItem(dupTerm, c0));
  ok('дубль определения (тот же текст под другим термином) отсеян', checkItem(dupText, c0).some((x) => /уже есть/.test(x)), checkItem(dupText, c0));
}
// О3 в середине определения («…, не являющийся …»)
{
  const extra = corpusFromTables([...S.terms, { doc_code: S.docs[0].doc_code, clause: '77.1', term_ru: 'проверочный элемент отрицания', def_ru: 'конструктивный элемент, не являющийся несущим' }], S.docs, { name: 'neg' });
  const st2 = emptyState(); const c2 = effectiveCorpus(extra, st2); const i2 = buildIndex(c2, st2); const p2 = findProblems(c2, i2, st2);
  ok('О3: «не являющийся» в середине определения найден', p2.list.some((p) => p.code === 'О3' && /77\.1/.test(p.text)));
}
const good = { kind: 'domain', concept: S.control[8], domain: 'D01' };
const run = parseRunFile(JSON.stringify({ format: 'ontolens-proposals/1', run: { id: 'run-bad' }, items: [...bad, good].map((x, i) => ({ id: 'p' + i, ...x })) }), 'run-bad.json');
const cctx = { idx, st: ctx.state, decided: new Map(), schemeCodes, runId: 'run-bad' };
const caught = run.items.slice(0, 20).filter((it) => checkItem(it, cctx).length > 0);
ok('20 заведомо неверных предложений отсеяны проверкой с причиной', caught.length === 20, run.items.slice(0, 20).filter((it) => !checkItem(it, cctx).length).map((x) => x.kind + ' ' + x.id));
ok('верное предложение проверку проходит', checkItem(run.items[20], cctx).length === 0, checkItem(run.items[20], cctx));
// повтор принятого
cctx.decided.set(signature(good), 'accepted');
ok('повтор уже принятого предложения отсеян', checkItem({ ...good, id: 'z' }, cctx).some((x) => /уже принято/.test(x)));
cctx.decided.clear();
ok('выборка — 10 или 5 % (что больше)', sampleIds([...Array(400).keys()].map(String), 's').length === 20 && sampleIds(['a', 'b'], 's').length === 2 && sampleIds([...Array(50).keys()].map(String), 's').length === 10);

// ---------------------------------------------------------------- 3.2.2: машинная сверка цитаты с текстом пункта
{
  const src = sourceIndex([
    '## 3 Термины и определения',
    '**3.1 Несущие конструкции**: Совокупность конструктивных элементов, воспринимающих',
    '<!-- PDF-стр. 4 -->',
    'нагрузки.',
    '3.2 расчетный срок службы: Период эксплуатации, установленный в задании на проектирование.',
    '3.3 Ограждающие конструкции (enclosing structures) – Конструкции, ограничивающие объём здания.',
    '1.6.3 В настоящем пособии применяются термины:',
    'Демпфирование: Рассеяние энергии колебаний.',
    'Диафрагма: Плоский элемент, передающий горизонтальные силы, см. 2.1.10 настоящего пособия.',
    'Ограждение: Элемент перечня.',
  ]);
  const v = (term_ru, def_ru, clause) => verifyDefinition({ term_ru, def_ru, clause }, src);
  ok('сверка: разметка MD и разрыв страницы не мешают', v('Несущие конструкции', 'Совокупность конструктивных элементов, воспринимающих нагрузки.', '3.1').ok);
  ok('сверка: английский эквивалент и тире между термином и текстом', v('Ограждающие конструкции', 'Конструкции, ограничивающие объем здания.', '3.3').ok);
  ok('сверка: термин из перечня внутри пункта без своих номеров', v('Демпфирование', 'Рассеяние энергии колебаний.', '1.6.3').ok);
  ok('сверка: чужой пункт ловится', v('Несущие конструкции', 'Совокупность конструктивных элементов, воспринимающих нагрузки.', '3.2').code === 'clause');
  ok('сверка: чужой термин ловится', v('Ограждающие конструкции', 'Совокупность конструктивных элементов, воспринимающих нагрузки.', '3.1').code === 'noterm');
  ok('сверка: часть термина («срок службы» внутри «расчетный срок службы») не засчитывается', v('срок службы', 'Период эксплуатации, установленный в задании на проектирование.', '3.2').code === 'noterm');
  ok('сверка: изменённое слово ловится', v('расчетный срок службы', 'Период эксплуатации, указанный в задании на проектирование.', '3.2').code === 'notext');
  ok('сверка: обрезанное на середине ловится', v('расчетный срок службы', 'Период эксплуатации, установленный в задании', '3.2').code === 'cut');
  ok('сверка: без текста документа — «сверить нечем»', verifyDefinition({ term_ru: 'а', def_ru: 'б.', clause: '1' }, null).code === 'nosource');
  ok('сверка: ссылка «см. 2.1.10» в предыдущей статье не принимается за номер пункта', v('Ограждение', 'Элемент перечня.', '1.6.3').ok);
}

// ---------------------------------------------------------------- решения по понятиям с несколькими терминами
for (const m of S.multiTerm) {
  const e = findConcept(idx, m.terms[0]);
  const dec = draftDecision(e);
  const v = validateDecision(dec, e, idx);
  if (v.errors.length) { ok('черновик решения проходит проверку: ' + m.terms[0], false, v.errors); continue; }
  change(ctx, acceptEdits(dec, e, 'тест'), { action: 'decision.accept', obj: e.id });
  re();
}
const multi = S.multiTerm.map((m) => findConcept(idx, m.terms[0]));
ok('после решений по 15 понятиям у каждого ровно один дескриптор', multi.length === 15 && multi.every((e) => e && e.status === 'accepted' && e.descriptor), multi.filter((e) => !e || e.status !== 'accepted').map((e) => e && e.display));
const ascTotal = multi.reduce((s, e) => s + ascriptorsOf(e).length, 0);
ok('аскрипторы — все остальные термины понятий', ascTotal === S.multiTerm.reduce((s, m) => s + m.terms.length - 1, 0), ascTotal);
ok('решение закрыло «Т0» у этих понятий', multi.every((e) => !(probs.byConcept.get(e.id) || []).some((p) => p.code === 'Т0' && p.status === 'open')));
// дескриптор, занятый другим понятием
{
  const e = findConcept(idx, S.control[9]);
  const dec = draftDecision(e);
  dec.descriptor.ru = multi[0].descriptor;
  ok('дескриптор, занятый другим понятием, принять нельзя', validateDecision(dec, e, idx).errors.length > 0);
  const e2 = multi[1];
  const d2 = JSON.parse(JSON.stringify(e2.decision));
  d2.descriptor.ru = e2.terms.find((t) => t.key !== e2.defaultTerm).text;
  d2.basis = '';
  ok('дескриптор не из документа высшего ранга — без основания не принимается', validateDecision(d2, e2, idx).errors.some((x) => /основание/.test(x)));
}

// ---------------------------------------------------------------- выгрузки совпадают с решениями
const md = glossaryMarkdown(idx, ctx.state);
const rows = glossaryCsvRows(idx, ctx.state);
ok('глоссарий: все 15 дескрипторов и их аскрипторы', multi.every((e) => md.includes('**' + e.descriptor + '**') && ascriptorsOf(e).every((t) => md.includes(t.text))));
ok('глоссарий CSV: 15 строк данных', rows.length === 16, rows.length);
const ttl = glossaryTurtle(corpus, idx, ctx.state);
ok('онтология: дескриптор — prefLabel, аскриптор — hiddenLabel', ttl.includes('skos:hiddenLabel') && ttl.includes(`skos:prefLabel "${multi[0].descriptor}"@ru`));
writeFileSync(join(OUT, 'term-glossary.md'), md);

// ---------------------------------------------------------------- домены: раскладка и замена схемы
const snapAssign = () => JSON.stringify(ctx.state.assign);
const four = ['D01', 'D04', 'D05', 'D13'];
const assignEdits = idx.list.map((e, i) => ({ path: ['assign', e.id], now: { main: four[i % 4], extra: [], schemeVersion: 1 } }));
change(ctx, assignEdits, { action: 'domain.assign' });
re();
const decisionsBefore = JSON.stringify(ctx.state.decisions);
const journalLenBefore = ctx.journal.length;
const newScheme = [{ code: 'A', title: 'Архитектура' }, { code: 'K', title: 'Конструкции' }, { code: 'G', title: 'Геотехника' }, { code: 'B1', title: 'ТИМ: модели' }, { code: 'B2', title: 'ТИМ: данные' }];
const rec = change(ctx, schemeReplaceEdits(ctx.state, newScheme, { D01: 'A', D04: 'K', D05: 'G', D13: ['B1', 'B2'] }), { action: 'scheme.replace' });
re();
const moved = idx.list.filter((e) => e.assign && !e.assign.unresolved);
const unres = idx.list.filter((e) => e.assign && e.assign.unresolved);
ok('замена схемы: однозначные переносы сделаны без потерь', moved.length === idx.list.length - Math.ceil((idx.list.length - 3) / 4) || moved.length + unres.length === idx.list.length, { moved: moved.length, unres: unres.length });
ok('замена схемы: неоднозначные (D13 → B1 или B2) — в очередь «Уточнить домен»', unres.length > 0 && unres.every((e) => e.assign.main === 'D13'));
ok('замена схемы: решения не изменились, история дополнилась', JSON.stringify(ctx.state.decisions) === decisionsBefore && ctx.journal.length === journalLenBefore + 1);
ok('замена схемы: версия 2, прежняя — в истории', ctx.state.scheme.version === 2 && ctx.state.schemeHistory.length === 1 && ctx.state.schemeHistory[0].items.length === 15);

// ---------------------------------------------------------------- возврат восстанавливает состояние точно
const before = JSON.stringify(ctx.state);
revert(ctx, rec.id, 'тест');
const afterRevert = JSON.parse(JSON.stringify(ctx.state));
change(ctx, schemeReplaceEdits(ctx.state, newScheme, { D01: 'A' }), { action: 'scheme.replace' });
ok('«вернуть как было» восстанавливает состояние', JSON.stringify(afterRevert.assign) !== before && afterRevert.scheme.version === 1 && JSON.stringify(afterRevert.assign) === JSON.stringify(Object.fromEntries(idx.list.map((e, i) => [e.id, { main: four[i % 4], extra: [], schemeVersion: 1 }]))));
ok('журнал только дополняется: возврат — новая запись', ctx.journal.some((r) => r.revertOf === rec.id));

// объединение понятий из Д3 и возврат
{
  const ctx2 = { state: emptyState(), journal: [] };
  let c2 = effectiveCorpus(base, ctx2.state), i2 = buildIndex(c2, ctx2.state), p2 = findProblems(c2, i2, ctx2.state);
  const d3 = p2.list.find((p) => p.code === 'Д3');
  const snap = JSON.stringify(ctx2.state);
  const it = { kind: 'merge', concepts: d3.concepts };
  const r2 = change(ctx2, applyEdits(it, { idx: i2, st: ctx2.state, runId: 'x' }), { action: 'concept.merge' });
  c2 = effectiveCorpus(base, ctx2.state); i2 = buildIndex(c2, ctx2.state);
  const merged = i2.concepts.get(d3.concepts[0]);
  ok('объединение по Д3: одно понятие с двумя терминами', merged && merged.terms.length >= 2 && !i2.concepts.has(d3.concepts[1]));
  revert(ctx2, r2.id);
  ok('объединение отменяется точно', JSON.stringify(ctx2.state) === snap);
}

// ---------------------------------------------------------------- производительность (расчётный объём ТЗ)
{
  const B = bigCorpus(100, 10000);
  const t0 = performance.now();
  const bb = corpusFromTables(B.terms, B.docs, { name: 'big' });
  const st = emptyState();
  const c = effectiveCorpus(bb, st);
  const t1 = performance.now();
  const ix = buildIndex(c, st);
  const t2 = performance.now();
  const pr = findProblems(c, ix, st);
  const t3 = performance.now();
  const ms = { load: Math.round(t1 - t0), index: Math.round(t2 - t1), problems: Math.round(t3 - t2) };
  R.perf = { documents: c.documents.length, definitions: c.definitions.length, concepts: ix.list.length, ...ms, d3: pr.stats.byCode['Д3'] || 0 };
  ok('объём для проверки: 100 документов, 10 000 определений, ~5 000 понятий', c.documents.length === 100 && c.definitions.length === 10000 && ix.list.length >= 4500, R.perf);
  ok('открытие (разбор + указатель + проблемы) — до 10 с', t3 - t0 < 10000, ms);
  ok('поиск дублей Д3 входит в расчёт проблем — до 30 с', t3 - t2 < 30000, ms);
  const tf = performance.now();
  const q = 'элемент';
  const f = ix.list.filter((e) => e.terms.some((t) => t.text.includes(q)) && !(e.assign && e.assign.main));
  ok('фильтр реестра на 5 000 понятий — до 0,3 с', performance.now() - tf < 300, { ms: Math.round(performance.now() - tf), n: f.length });
}

{ // заголовки и пункты (пилот на Windows, 03.12)
  const { clausesOf, clauseAt, headingsOf } = await import('../src/term/extract.js');
  const L = ['Часть D5 Модели', 'D5D42 Последний пункт части.', 'текст пункта', 'Часть D6 Среда общих данных (CDE)', 'D6O1 Первый пункт.',
    'Приложение 1 (обязательное) Термины и определения', 'Часть цифровой модели (A1G8)', 'Среда общих данных (CDE): рамочная система.', 'Приложение 2 устанавливает соответствие.'];
  const cl = clausesOf(L), hd = headingsOf(L);
  ok('заголовок «Часть D6» закрывает пункт D5D42', clauseAt(L, 3, cl, hd) === 'ч. D6' && clauseAt(L, 2, cl, hd) === 'D5D42');
  ok('определение в приложении относится к «прил. 1», а не к последнему пункту', clauseAt(L, 7, cl, hd) === 'прил. 1', clauseAt(L, 7, cl, hd));
  ok('«Часть цифровой модели…» и предложение с точкой — не заголовки', hd.length === 3, hd.map((h) => h.line));
}

{ // MD: встроенный HTML, ссылки, атрибуты pandoc, экранирование (пилот 06.12: ТКН в MD)
  const { mdToLines, clausesOf } = await import('../src/term/extract.js');
  const L = mdToLines('> [Часть D6 Среда общих данных (CDE) 91](#часть-d6)\n\n<span class="mark">**B1D1** При выборе решения</span>\n\n[**C4D4**]{.mark} Текст пункта.\n\n3\\.1 термин: определение[^1]\\\n\n![схема](img.png)');
  ok('MD: ссылки, HTML-выделение, атрибуты pandoc и сноски сняты', L[0] === 'Часть D6 Среда общих данных (CDE) 91' && L[1] === 'B1D1 При выборе решения' && L[2] === 'C4D4 Текст пункта.' && L[3] === '3.1 термин: определение' && L[4] === '[ИЗОБРАЖЕНИЕ: схема]', L);
  ok('MD: пункты B1D1, C4D4, 3.1 распознаны', clausesOf(L).map((c) => c.clause).join() === 'B1D1,C4D4,3.1', clausesOf(L));
}

writeFileSync(join(OUT, 'term-logic-report.json'), JSON.stringify(R, null, 1));
const failed = R.checks.filter((c) => !c.ok);
console.log(JSON.stringify({ passed: R.checks.length - failed.length, failed: failed.map((c) => c.name), perf: R.perf }, null, 1));
process.exit(failed.length ? 1 : 0);
