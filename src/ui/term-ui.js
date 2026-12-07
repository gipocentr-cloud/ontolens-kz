/**
 * Терминологическая работа (ТЗ 3.2 ред. 2 с изменениями № 1, 2; 3.2.2 — машинная сверка цитат вместо ручной выборки):
 * путь из шести шагов, «Сводка»,
 * «Документы», «Реестр» с карточкой понятия, «Домены», «Предложения», «Проверка», «Итог».
 *
 * Модуль не знает о DOM-утилитах приложения: их передаёт app.js (makeTermUI(deps)).
 * Работа хранится в папке версии (work\domains.json, decisions.json, journal.jsonl) или,
 * вне хранилища, в браузере.
 */
import { emptyState, normalizeState, change, revert, historyOf, ACTION_RU } from '../term/state.js';
import { effectiveCorpus, buildIndex, volume, needsDecision, findConcept, findDoc } from '../term/build.js';
import { sourceIndex, verifyDefinition, VERIFY_RU } from '../term/verify.js';
import { findProblems, worstOf, PROBLEM_TITLES, SEVERITY, GROUP_RU } from '../term/problems.js';
import { draftDecision, validateDecision, acceptEdits, ascriptorsOf, DECISION_STATUS, TERM_MARK, KK_STATUS } from '../term/decisions.js';
import { parseRunFile, checkItem, applyEdits, signature, sampleIds, schemeReplaceEdits, pendingDocsOf, pendingSchemeOf, KIND_RU, CONF_RU } from '../term/proposals.js';
import { glossaryMarkdown, glossaryCsvRows, reportMarkdown, glossaryTurtle, journalCsvRows, acceptedDefinition } from '../term/export.js';
import { diffWords, termKey, foldText } from '../corpus/normalize.js';
import { STATUSES, parseCSV } from '../corpus/glossary.js';
import { docxToParagraphs } from '../term/extract.js';
import { textIndex, conceptUsage } from '../term/usage.js';
import { askClaudeButton, lampEl, onTick } from './claude-link.js';
import { makeTask, parseTask, openTaskOf, statusLine, TASK_STATUS, HOW_IT_WORKS } from '../term/tasks.js';

export const TERM_VIEWS = ['tsum', 'tdoc', 'treg', 'tdom', 'tprop', 'tchk', 'tfin'];
const ROW_H = 36;
const SEV_ICON = { critical: '▲', major: '●', minor: '○' };
const STATUS_RU = { none: 'нет решения', draft: 'черновик', review: 'у эксперта', accepted: 'принято', ok: '—' };
const SCHEME_STATUS = { draft: 'предварительная', approved: 'утверждена' };

export function makeTermUI(d) {
  const { h, S, render, toast, download, csv, dateSlug, modal } = d;
  const T = () => S.tw;
  const canEdit = () => !S.srv;
  const who = () => (d.who ? d.who() : 'редактор');

  // ================================================================ состояние
  async function attach(baseCorpus, hash) {
    const store = d.makeStore(hash);
    let loaded = null, loadError = null;
    try { loaded = await store.load(); } catch (e) { loadError = String(e && e.message || e); }
    S.tw = {
      base: baseCorpus, hash, store, loadError,
      ctx: { state: normalizeState(loaded && loaded.state), journal: (loaded && loaded.journal) || [] },
      runs: [], saving: 'saved', savedAt: null, saveError: null,
      ui: {
        reg: { f: { domain: '', doc: '', problem: '', status: '', kk: '', q: '' }, sort: { key: 'prob', dir: 1 }, sel: null, multi: new Set(), tab: 'defs', scrollTop: 0, draft: null },
        prop: { run: null, sample: null, showAll: false },
        dom: { sel: null },
        chk: { sel: null, code: '', sev: '', status: 'open', doc: '', domain: '' },
      },
    };
    await loadRuns();
    await loadTexts();
    recompute(true);
  }

  // ---------------------------------------------------------------- тексты документов (3.2.1)
  const docFileOf = (st, id) => (st.docs[id] && st.docs[id].file) || (st.added.docs[id] && st.added.docs[id].file) || '';
  async function loadTexts() {
    const t = T();
    t.sources = d.listSourceFiles ? await d.listSourceFiles().catch(() => []) : [];
    t.texts = t.texts || new Map();
    t.textErr = new Map();
    t.textIx = new Map();
    t.mem = t.mem || new Map();
    const st = t.ctx.state;
    const docs = [...t.base.documents, ...Object.values(st.added.docs || {})];
    for (const doc of docs) {
      const f = docFileOf(st, doc.id);
      if (!f) { t.texts.delete(doc.id); continue; }
      try {
        const lines = t.mem.has(f) ? t.mem.get(f) : d.readSourceLines ? await d.readSourceLines(f) : null;
        if (lines) t.texts.set(doc.id, lines); else t.textErr.set(doc.id, 'текст недоступен вне хранилища');
      } catch (e) { t.texts.delete(doc.id); t.textErr.set(doc.id, String(e && e.message || e)); }
    }
    t.fileSig = JSON.stringify(docs.map((x) => docFileOf(st, x.id)));
  }
  function textIx(docId) {
    const t = T();
    if (!t.texts.has(docId)) return null;
    if (!t.textIx.has(docId)) t.textIx.set(docId, textIndex(t.texts.get(docId)));
    return t.textIx.get(docId);
  }

  async function loadRuns() {
    const t = T();
    const files = d.readProposalFiles ? await d.readProposalFiles() : [];
    const runs = [];
    for (const f of files) {
      try { runs.push(parseRunFile(f.text, f.name)); } catch (e) { runs.push({ run: { id: f.name, file: f.name }, items: [], error: String(e.message || e) }); }
    }
    // предложения, загруженные вручную (вне хранилища), хранятся в браузере вместе с работой
    for (const r of t.ctx.state.localRuns || []) if (!runs.some((x) => x.run.id === r.run.id)) runs.push(r);
    t.runs = runs;
    await loadTasks();
  }

  // ================================================================ очередь задач для Claude (3.2.4)
  async function loadTasks() {
    const t = T();
    const files = d.readTasks ? await d.readTasks().catch(() => []) : [];
    t.tasks = files.map((f) => parseTask(f.text)).filter(Boolean).sort((a, b) => a.created.localeCompare(b.created));
    return t.tasks;
  }
  const taskSig = (list) => (list || []).map((x) => x.id + ':' + x.status).join('|');
  // при каждом опросе лампочки — перечитать очередь; задача выполнена → перечитать предложения
  onTick(async () => {
    const t = T();
    if (!t || !d.canQueue || !d.canQueue()) return;
    const before = new Map((t.tasks || []).map((x) => [x.id, x.status]));
    const sig = taskSig(t.tasks);
    await loadTasks();
    if (taskSig(t.tasks) === sig) return;
    if (t.tasks.some((x) => x.status === 'done' && before.get(x.id) !== 'done')) { await loadRuns(); await loadTexts(); recompute(); }
    render();
  });

  /** Действие «попросить Claude»: в хранилище — очередь задач; вне хранилища — открыть чат с запросом. */
  function claudeAction(kind, prompt, primary) {
    const t = T();
    if (!(d.canQueue && d.canQueue())) return askClaudeButton(d, prompt, { primary });
    const open = openTaskOf(t.tasks || [], kind);
    const copy = h('button.linkbtn.cl-copy', { onclick: async () => { try { await navigator.clipboard.writeText(prompt); toast('Запрос скопирован.'); } catch (e) { toast('Буфер обмена недоступен.'); } },
      'data-tip': 'Запасной путь: скопировать текст задачи и вставить в любой чат Claude' }, 'скопировать');
    if (open) {
      const cancel = open.status === 'queued' ? h('button.linkbtn', { onclick: async () => {
        await d.writeTask(open.id + '.json', JSON.stringify({ ...open, status: 'failed', finished: new Date().toISOString(), summary: 'снята редактором' }, null, 1));
        await loadTasks(); render();
      } }, 'убрать из очереди') : null;
      return h('span.cl-wrap', h('span.cl-ask.cl-status', { role: 'status' }, lampEl(h, d.corpusRef), ' ', h('b', open.title + ': '), statusLine(open)), cancel, copy);
    }
    const put = async () => {
      const task = makeTask({ corpus: d.corpusRef(), kind, instruction: prompt, by: who() });
      try { await d.writeTask(task.id + '.json', JSON.stringify(task, null, 1)); }
      catch (e) { toast('Задача не записана: ' + (e.message || e), null, null, true); return; }
      await loadTasks(); render();
      toast('Задача в очереди. В Claude Desktop напишите: работай');
    };
    return h('span.cl-wrap',
      h('button.btn.cl-ask' + (primary ? '.primary' : ''), { onclick: put, 'aria-label': 'Поставить в очередь Claude' }, lampEl(h, d.corpusRef), ' Поставить в очередь Claude'),
      copy);
  }

  /** «Очередь Claude» и «Как это работает» — под блоком «что попросить». */
  function queueBlock() {
    const t = T();
    if (!(d.canQueue && d.canQueue())) return null;
    const last = (t.tasks || []).slice(-5).reverse();
    return h('section.tw-queue', { 'aria-label': 'Очередь Claude' },
      last.length ? h('div', h('b', 'Очередь Claude'), h('ul.tw-qlist', ...last.map((x) => h('li', { class: 'q-' + x.status }, h('span.q-st', TASK_STATUS[x.status]), ' ', x.title, ' — ', h('span.sub', statusLine(x))))))
        : null,
      h('details.tw-how', h('summary', 'Как это работает'), h('ol', ...HOW_IT_WORKS.map((x) => h('li', x)))));
  }

  let lastCorpusSig = null;
  function recompute(first) {
    const t = T();
    const st = t.ctx.state;
    t.corpus = effectiveCorpus(t.base, st);
    t.idx = buildIndex(t.corpus, st);
    t.probs = findProblems(t.corpus, t.idx, st);
    // предложения: статус и проверка
    const decided = new Map();
    for (const r of t.runs) for (const it of r.items) {
      const s = (st.proposalStatus[r.run.id] || {})[it.id];
      if (s) decided.set(signature(it), s.status);
    }
    const schemeCodes = new Set(st.scheme.items.map((x) => x.code));
    t.normCache = t.normCache || new WeakMap();
    t.docSrc = new Map([...(t.texts || new Map())].map(([k, v]) => { if (!t.normCache.has(v)) t.normCache.set(v, sourceIndex(v)); return [k, t.normCache.get(v)]; }));
    t.docText = new Map([...t.docSrc].map(([k, v]) => [k, v.text]));
    t.sourceSet = t.sources && t.sources.length ? new Set(t.sources.map((x) => x.file)) : null;
    const fsig = JSON.stringify([...t.base.documents, ...Object.values(st.added.docs || {})].map((x) => docFileOf(st, x.id)));
    if (!first && t.fileSig && fsig !== t.fileSig) { t.fileSig = fsig; loadTexts().then(() => { recompute(); render(); }); }
    t.pendingDocs = pendingDocsOf(t.runs, st);
    t.pendingScheme = pendingSchemeOf(t.runs, st);
    t.pending = 0; t.pendingDefs = 0;
    t.byConceptProps = new Map();
    for (const r of t.runs) for (const it of r.items) {
      const s = (st.proposalStatus[r.run.id] || {})[it.id];
      it._status = s ? s.status : 'pending';
      it._reason = s ? s.reason : '';
      if (it._status === 'pending') {
        const sig = signature(it);
        const own = decided.get(sig);
        decided.delete(sig);
        it._errors = checkItem(it, { idx: t.idx, st, decided, schemeCodes, runId: r.run.id, docText: t.docText, sourceFiles: t.sourceSet, pendingDocs: t.pendingDocs, pendingScheme: t.pendingScheme });
        if (own) decided.set(sig, own);
        // 3.2.2: машинная сверка цитаты с текстом пункта вместо ручной выборки
        if (it.kind === 'definition' && !it._errors.length) {
          const doc = findDoc(t.idx, it.doc);
          it._verify = verifyDefinition(it, doc ? t.docSrc.get(doc.id) : null);
          it._auto = it._verify.ok && it.confidence !== 'low';
        } else { it._verify = null; it._auto = false; }
        if (!it._errors.length) { t.pending++; if (it.kind === 'definition') t.pendingDefs++; }
        const c = it.concept ? findConcept(t.idx, it.concept) : null;
        if (c) (t.byConceptProps.get(c.id) || t.byConceptProps.set(c.id, []).get(c.id)).push({ run: r, it });
      } else it._errors = [];
    }
    // корпус для «Коллизий» и графа — тот же рабочий корпус
    const sig = JSON.stringify([Object.keys(st.added.defs).length, Object.keys(st.added.docs).length, st.overrides, st.docs]);
    if (S.cx && (first || sig !== lastCorpusSig)) {
      S.cx.corpus = t.corpus;
      if (d.onCorpusChanged) d.onCorpusChanged();
    }
    lastCorpusSig = sig;
  }

  let saveTimer = null;
  function save() {
    const t = T();
    t.saving = 'saving';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try { await t.store.save(t.ctx.state, t.ctx.journal); t.saving = 'saved'; t.savedAt = new Date(); t.saveError = null; }
      catch (e) { t.saving = 'error'; t.saveError = String(e && e.message || e); }
      const el = document.getElementById('tw-saved');
      if (el) el.replaceWith(savedChip());
    }, 300);
  }
  async function flush() { if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; const t = T(); if (t) { try { await t.store.save(t.ctx.state, t.ctx.journal); t.saving = 'saved'; } catch (e) { /* покажет chip */ } } } }

  /** Единая точка изменения: правки → журнал → пересчёт → сохранение → сообщение с «Отменить». */
  function act(edits, meta, msg) {
    if (!canEdit()) { toast('Менять терминологическую работу может только редактор в хранилище.', null, null, true); return null; }
    const t = T();
    const rec = change(t.ctx, edits, { ...meta, who: who() });
    if (!rec) { if (msg) toast('Без изменений.'); return null; }
    recompute();
    save();
    render();
    if (msg !== false) toast(msg || 'Сохранено.', 'Отменить', () => undo(rec.id));
    return rec;
  }
  function undo(id) {
    const t = T();
    const rec = revert(t.ctx, id, who());
    if (!rec) return;
    recompute(); save(); render();
    toast('Возвращено как было.');
  }
  function undoLast() {
    const t = T();
    const reverted = new Set(t.ctx.journal.filter((r) => r.revertOf).map((r) => r.revertOf));
    const last = t.ctx.journal.slice().reverse().find((r) => !r.revertOf && !reverted.has(r.id));
    if (last) undo(last.id); else toast('Отменять нечего.');
  }

  // ================================================================ путь
  function steps() {
    const t = T();
    const st = t.ctx.state, idx = t.idx, P = t.probs;
    const docs = t.corpus.documents;
    const conf = docs.filter((x) => st.docs[x.id] && st.docs[x.id].confirmed).length;
    const assigned = idx.list.filter((e) => e.assign && e.assign.main && !e.assign.unresolved).length;
    const need = idx.list.filter((e) => needsDecision(e, P.openByConcept));
    const acc = need.filter((e) => e.status === 'accepted').length;
    const samplesBad = Object.values(st.samples).some((s) => s.failed);
    const crit = P.stats.critical + (S.cx && S.cx.res ? S.cx.res.stats.critical || 0 : 0);
    return [
      docs.length
        ? { n: 1, key: 'docs', title: 'Документы', view: 'tdoc', text: `${conf} из ${docs.length}`, done: conf === docs.length, next: 'подтвердить документы' }
        : { n: 1, key: 'docs', title: 'Документы', view: t.pending ? 'tprop' : 'tsum', text: t.pending ? `предложений Claude: ${t.pending}` : 'пока нет', done: false,
          next: t.pending ? 'разобрать предложения Claude' : 'добавить документы через Claude' },
      { n: 2, key: 'terms', title: 'Термины', view: 'tprop', text: t.pendingDefs ? `${t.corpus.definitions.length}, ждут ${t.pendingDefs}` : `${t.corpus.definitions.length} определений`, done: t.corpus.definitions.length > 0 && !t.pendingDefs && !samplesBad, next: 'подтвердить цитаты определений (сверенные машиной — одной кнопкой)' },
      { n: 3, key: 'domains', title: 'Домены', view: 'tdom', text: `${assigned} из ${idx.list.length}`, done: idx.list.length > 0 && (idx.list.length - assigned) / idx.list.length < 0.05, next: 'разложить понятия по доменам' },
      { n: 4, key: 'check', title: 'Проверка', view: 'tchk', text: crit ? `критических ${crit} · открыто ${P.stats.open}` : `критических нет · открыто ${P.stats.open}`, done: idx.list.length > 0 && crit === 0, next: 'разобрать критические проблемы' },
      { n: 5, key: 'decide', title: 'Решения', view: 'treg', preset: 'need', text: `${acc} из ${need.length}`, done: need.length > 0 && acc === need.length, next: 'принять решения по понятиям' },
      { n: 6, key: 'final', title: 'Итог', view: 'tfin', text: d.versionName ? d.versionName() : 'вне хранилища', done: false, next: 'зафиксировать версию и выгрузить глоссарий' },
    ];
  }
  function go(s) {
    if (s.preset === 'need') applyPreset('need');
    S.view = s.view;
    render();
  }

  function stepsBar() {
    const st = steps();
    const cur = currentStep();
    return h('nav.tw-steps', { 'aria-label': 'Путь работы' },
      ...st.map((s) => h('button.tw-step', { class: (s.done ? 'done ' : '') + (cur === s.n ? 'cur' : ''), 'aria-current': cur === s.n ? 'step' : null,
        'data-tip': s.done ? 'Шаг выполнен' : 'Дальше: ' + s.next, onclick: () => go(s) },
        h('b', `${s.n} ${s.title}`), h('span', (s.done ? '✓ ' : '') + s.text))),
      h('div.spacer'), savedChip());
  }
  function currentStep() {
    const map = { tsum: 0, tdoc: 1, tprop: 2, tdom: 3, tchk: 4, conflicts: 4, formal: 4, axioms: 4, treg: 5, tfin: 6 };
    return map[S.view] || 0;
  }
  function savedChip() {
    const t = T();
    const txt = t.saving === 'saving' ? 'сохраняется…' : t.saving === 'error' ? 'не сохранено: ' + t.saveError
      : t.savedAt ? 'сохранено ' + t.savedAt.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : (t.store.kind === 'vault' ? 'в папке версии' : 'в браузере');
    return h('span#tw-saved.tw-saved', { class: t.saving === 'error' ? 'bad' : '', role: 'status', 'data-tip': t.store.kind === 'vault' ? 'Работа пишется в work\\ версии: domains.json, decisions.json, journal.jsonl' : 'Работа хранится в этом браузере. Откройте версию из хранилища, чтобы работа сохранялась в папке.' }, txt);
  }

  function tabs() {
    const t = T();
    if (!t) return [];
    const tab = (v, label, tip, count, also = []) => h('button', { role: 'tab', 'aria-selected': String(S.view === v || also.includes(S.view)), 'data-tip': tip,
      onclick: () => { S.view = v; render(); } }, label, count ? h('span.tabcount', String(count)) : null);
    return [
      tab('tsum', 'Сводка', 'Где работа и что дальше'),
      tab('treg', 'Реестр', 'Все понятия: термины, домены, проблемы, решения'),
      tab('tprop', 'Предложения', 'Предложения модели, которые ждут вашего решения', t.pending),
      tab('tdom', 'Домены', 'Схема доменов и раскладка понятий'),
      tab('tchk', 'Проверка', 'Проблемы, коллизии, разбор определений', t.probs.stats.open, ['conflicts', 'formal', 'axioms']),
      tab('tfin', 'Итог', 'Версии и выгрузки'),
    ];
  }

  // ================================================================ общие элементы
  const page = (...kids) => h('div.tw-page', h('div.tw-inner', ...kids));
  const sevBadge = (sev, n) => sev ? h('span.tw-sev', { class: 'sev-' + sev, 'data-tip': 'Худшая открытая проблема: ' + SEVERITY[sev] }, SEV_ICON[sev] + ' ' + (n != null ? n : SEVERITY[sev])) : null;
  const docLabel = (id) => { const x = T().idx.docs.get(id); return x ? x.code : id; };
  const domTitle = (code) => { const x = T().ctx.state.scheme.items.find((y) => y.code === code); return x ? `${x.code}. ${x.title}` : code; };
  const fmtTs = (s) => { try { return new Date(s).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); } catch (e) { return s; } };
  function journalLine(r) {
    const t = T();
    const c = t.idx.concepts.get(r.obj);
    return h('li', h('span.tw-ts', fmtTs(r.ts)), ' ', h('b', r.label || ACTION_RU[r.action] || r.action), c ? ' — ' + c.display : r.obj ? ' — ' + r.obj : '', r.who ? h('span.tw-who', ' · ' + r.who) : null);
  }
  function emptyNote(title, text, btn) {
    return h('div.tw-empty', h('h2', title), h('p', text), btn || null);
  }

  // ================================================================ СВОДКА
  function summary() {
    const t = T();
    const st = steps();
    const next = st.find((s) => !s.done && s.n < 6) || st[5];
    const vol = volume(t.corpus, t.idx, t.pendingDefs);
    const need = t.idx.list.filter((e) => needsDecision(e, t.probs.openByConcept)).length;
    const parse = t.idx.list.filter((e) => e.defs.length > 1 && new Set(e.defs.map((x) => foldText(x.text.ru))).size > 1).length;
    const last = t.ctx.journal.slice(-5).reverse();
    return page(
      h('div.tw-head', h('div', h('h1', d.title ? d.title() : t.corpus.name), h('p.sub', `Схема доменов: версия ${t.ctx.state.scheme.version}, ${SCHEME_STATUS[t.ctx.state.scheme.status]}.`)),
        // пустой корпус без предложений: действие — в блоке «Начало работы», кнопка «Продолжить» вела бы на этот же экран
        t.corpus.documents.length || t.pending ? h('button.btn.primary.big#tw-continue', { onclick: () => go(next) }, `Продолжить: ${next.next}`) : null),
      t.loadError ? h('div.tw-warn', { role: 'alert' }, 'Работа не прочитана из папки: ' + t.loadError + '. Начата заново; прежние файлы не перезаписаны, пока вы ничего не меняете.') : null,
      t.corpus.documents.length ? nextAskBlock() : startBlock(),
      queueBlock(),
      h('div.tw-cards', ...st.map((s) => h('button.tw-card', { class: s.done ? 'done' : '', onclick: () => go(s) },
        h('span.n', String(s.n)), h('b', s.title), h('span', (s.done ? '✓ ' : '') + s.text)))),
      h('div.tw-cols',
        h('section', h('h2', 'Объём корпуса'),
          h('table.tbl', h('tbody',
            ...[['Документов', vol.documents], ['Определений', vol.definitions], ['Понятий', vol.concepts], ['Понятий с двумя и более определениями', vol.multiDef],
              ['Понятий с двумя и более терминами', vol.multiTerm], ['Знаков в определениях', vol.chars.toLocaleString('ru-RU')]]
              .map(([k, v]) => h('tr', h('td', k), h('td.num', String(v)))))),
          h('p.sub', `Прогноз: решение понадобится примерно ${need} понятиям, разбор определений — ${parse}. Уточняется после приёма определений.`)),
        h('section', h('h2', 'Последние изменения'),
          last.length ? h('ul.tw-journal', ...last.map(journalLine)) : h('p.sub', 'Изменений ещё не было.'),
          t.pending ? h('p', h('button.linkbtn', { onclick: () => { S.view = 'tprop'; render(); } }, `Предложений модели ждут решения: ${t.pending}`)) : null)));
  }

  /** Что попросить у Claude дальше — по состоянию работы. Пусто, если просить нечего. */
  function nextAsk() {
    const t = T(), st = t.ctx.state, idx = t.idx, ref = d.corpusRef ? d.corpusRef() : '<направление>/<версия>';
    const open = (c) => t.probs.list.some((p) => p.code === c && p.status !== 'closed');
    if (t.pending) return { what: `Сначала разберите ${t.pending} предложений Claude на шаге «Предложения».`, view: 'tprop' };
    const noText = t.corpus.documents.filter((x) => !(st.docs[x.id] && st.docs[x.id].file) && !x.file && !t.corpus.definitions.some((y) => y.doc === x.id));
    if (noText.length && (t.sources || []).length > t.corpus.documents.length)
      return { kind: 'documents', what: 'В «Источнике» есть документы, которых ещё нет в корпусе.', prompt: `Добавь в корпус OntoLens ${ref} документы из папки «Источник», которых в нём ещё нет, и извлеки из них определения терминов с номерами пунктов.` };
    // объединение нужно только для Д3 и для сокращения, определённого отдельным понятием (Т4 «краткая форма»); Т0 закрывается решением
    if (open('Д3') || t.probs.list.some((p) => p.code === 'Т4' && /:short$/.test(p.id) && p.status !== 'closed'))
      return { kind: 'merge', what: 'Есть возможные синонимы и сокращения: одно понятие под разными терминами.', prompt: `В корпусе OntoLens ${ref} разбери проблемы Д3 и Т4 (краткая форма). Где это одно понятие — предложи объединение (propose_merge) с основанием. Где разные понятия — отметь это. Домены и решения пока не предлагай.` };
    const noDom = idx.list.filter((e) => !st.assign[e.id]).length;
    if (noDom) return { kind: 'domains', what: `Понятий без домена: ${noDom}.`, prompt: `Распредели все понятия корпуса OntoLens ${ref} по доменам текущей схемы, одним запуском предложений (очередь domains в get_queue, propose_domain пакетами); для каждого — основание. Если понятие не ложится в схему — предложи в этом же запуске новую схему доменов (propose_domain_scheme: прежние домены и новые) и отнеси понятие к новому домену; не подбирай домен наугад.` };
    const needDec = idx.list.filter((e) => needsDecision(e, t.probs.openByConcept) && !(e.decision && e.decision.status === 'accepted')).length;
    if (needDec) return { kind: 'decisions', what: `Понятий, которым нужно решение: ${needDec}.`, prompt: `В корпусе OntoLens ${ref} предложи решения по понятиям из очереди decisions: дескриптор, какие термины заменить, какое определение принять и почему. Определение бери из действующего документа высшего ранга; если такого нет — предложи новую редакцию и скажи об этом.` };
    const noKk = idx.list.filter((e) => e.decision && e.decision.status === 'accepted' && !(e.decision.descriptor.kk && e.decision.descriptor.kk.term)).length;
    if (noKk) return { kind: 'kk', what: `Принятых решений без казахского дескриптора: ${noKk}. Это можно сделать позже, вместе с экспертом.`, prompt: `В корпусе OntoLens ${ref} предложи казахские дескрипторы для понятий из очереди kk — только если они есть в документах; иначе отметь, что нужен эксперт.` };
    return null;
  }
  function nextAskBlock() {
    const a = nextAsk();
    if (!a) return null;
    const ta = a.prompt ? h('textarea.tw-prompt', { readonly: true, rows: '3', 'aria-label': 'Текст запроса для Claude' }, a.prompt) : null;
    return h('section.tw-start.tw-next', { 'aria-label': 'Что дальше' },
      h('h2', 'Что попросить у Claude дальше'),
      h('p', a.what),
      ta, a.prompt ? h('div.tw-acts', claudeAction(a.kind, a.prompt, false), d.canQueue && d.canQueue() ? null : h('span.sub', ' Когда Claude закончит — «Предложения» → «Перечитать папку».'))
        : h('button.btn.primary', { onclick: () => { S.view = a.view; render(); } }, 'Открыть предложения'));
  }

  /** Пустой корпус: что лежит в «Источнике» и что попросить у Claude. */
  function startBlock() {
    const t = T();
    const files = (t.sources || []).map((x) => x.name);
    const ref = d.corpusRef ? d.corpusRef() : '';
    const prompt = `Добавь в корпус OntoLens ${ref || '<направление>/<версия>'} документы из папки «Источник»: определи обозначение, название, вид, год, статус, ранг и что каким документом заменено. Затем извлеки из каждого документа определения терминов с номерами пунктов. Всё — в одном запуске предложений.`;
    const ta = h('textarea.tw-prompt', { readonly: true, rows: '4', 'aria-label': 'Текст запроса для Claude' }, prompt);
    return h('section.tw-start', { 'aria-label': 'Начало работы' },
      h('h2', 'Начало работы'),
      h('ol',
        h('li', h('b', files.length ? `В «Источнике» документов: ${files.length}. ` : 'В «Источнике» пока нет документов. '),
          files.length ? h('span.sub', files.slice(0, 12).join(' · ') + (files.length > 12 ? ` · и ещё ${files.length - 12}` : ''))
            : h('span.sub', 'Положите MD, DOCX, PDF или TXT в папку «Источник» направления и нажмите «Перечитать папку» на шаге «Предложения».')),
        h('li', h('b', 'Попросите Claude разобрать документы. '), h('span.sub', d.canQueue && d.canQueue() ? 'Поставьте задачу в очередь, затем в Claude Desktop с расширением OntoLens напишите «работай».' : 'Кнопка откроет новый чат Claude Desktop (с расширением OntoLens) с этим запросом — останется нажать Enter.'),
          ta, h('div.tw-acts', claudeAction('documents', prompt, !t.pending))),
        h('li', h('b', 'Когда Claude закончит — разберите предложения. '),
          h('span.sub', 'Сначала примите документы, затем определения. Дальше приложение само найдёт дубли и расхождения.'), ' ',
          h('button.btn' + (t.pending ? '.primary' : ''), { onclick: () => { S.view = 'tprop'; render(); } }, t.pending ? `Предложения (${t.pending})` : 'Открыть предложения'))));
  }

  // ================================================================ ДОКУМЕНТЫ
  function documents() {
    const t = T();
    const st = t.ctx.state;
    const ui = t.ui.docs || (t.ui.docs = { onlyDefs: false });
    const nDefs = new Map();
    for (const y of t.corpus.definitions) nDefs.set(y.doc, (nDefs.get(y.doc) || 0) + 1);
    const all = t.corpus.documents.slice().sort((a, b) => a.rank - b.rank || (a.year || 0) - (b.year || 0));
    const useful = (x) => nDefs.get(x.id) || docFileOf(st, x.id);
    const docs = ui.onlyDefs ? all.filter(useful) : all;
    const unconf = docs.filter((x) => !(st.docs[x.id] && st.docs[x.id].confirmed));
    const setDoc = (doc, patch, label, msg) => act([{ path: ['docs', doc.id], now: { ...(st.docs[doc.id] || {}), ...patch } }], { action: patch.confirmed != null ? 'doc.confirm' : patch.noModel != null ? 'doc.noModel' : 'doc.edit', obj: doc.id, label }, msg);
    return page(
      h('div.tw-head', h('div', h('h1', 'Документы'), h('p.sub', 'Проверьте вид, год, статус и юридический ранг. Ранг решает, чей термин и чьё определение предлагаются по умолчанию.')),
        h('button.btn.primary.big', { disabled: !unconf.length || !canEdit() ? true : null,
          onclick: () => act(unconf.map((x) => ({ path: ['docs', x.id], now: { ...(st.docs[x.id] || {}), confirmed: true } })), { action: 'doc.confirm', obj: '', label: `подтверждены документы: ${unconf.length}` }, `Подтверждено документов: ${unconf.length}.`) },
          unconf.length ? `Подтвердить ${ui.onlyDefs ? 'показанные' : 'все'} (${unconf.length})` : (ui.onlyDefs ? 'Показанные подтверждены' : 'Все документы подтверждены'))),
      all.some((x) => !useful(x)) ? h('label.tw-f.row', h('input', { type: 'checkbox', checked: ui.onlyDefs ? true : null, onchange: (ev) => { ui.onlyDefs = ev.target.checked; render(); } }),
        `Только документы с определениями или текстом (${all.filter(useful).length} из ${all.length}); остальные — ссылочные`) : null,
      h('div.tblwrap', h('table.tbl.tw-docs',
        h('thead', h('tr', h('th', 'Документ'), h('th', 'Вид'), h('th', 'Год'), h('th', 'Статус'), h('th', 'Ранг'), h('th', 'Опр.'), h('th', { 'data-tip': 'Файл в папке «Источник»: DOCX, PDF с текстовым слоем (через Claude), TXT' }, 'Текст'), h('th', { 'data-tip': 'Текст документа не отдаётся модели' }, 'Не отправлять в модель'), h('th', 'Подтверждён'))),
        h('tbody', ...docs.map((x) => {
          const o = st.docs[x.id] || {};
          const n = nDefs.get(x.id) || 0;
          const status = h('select', { 'aria-label': 'Статус ' + x.code, disabled: canEdit() ? null : true, onchange: (ev) => setDoc(x, { status: ev.target.value }, 'статус ' + x.code) },
            ...Object.entries(STATUSES).map(([k, v]) => h('option', { value: k, selected: x.status === k ? true : null }, v)));
          const rank = h('input', { type: 'number', min: '1', max: '9', value: String(x.rank), 'aria-label': 'Ранг ' + x.code, style: { width: '56px' }, disabled: canEdit() ? null : true,
            onchange: (ev) => setDoc(x, { rank: Number(ev.target.value) }, 'ранг ' + x.code) });
          return h('tr', { class: o.confirmed ? '' : 'pending' },
            h('td', h('b', x.code), h('div.sub', x.title !== x.code ? x.title : ''), x.rankFromDefault ? h('div.sub', 'ранг по виду документа — проверьте') : null),
            h('td', x.kind), h('td', x.year ? String(x.year) : '—'), h('td', status), h('td', rank), h('td.num', String(n)), h('td', textCell(x)),
            h('td', h('input', { type: 'checkbox', 'aria-label': 'Не отправлять в модель: ' + x.code, checked: o.noModel ? true : null, disabled: canEdit() ? null : true,
              onchange: (ev) => setDoc(x, { noModel: ev.target.checked }, 'не отправлять в модель: ' + x.code) })),
            h('td', h('input', { type: 'checkbox', 'aria-label': 'Подтверждён: ' + x.code, checked: o.confirmed ? true : null, disabled: canEdit() ? null : true,
              onchange: (ev) => setDoc(x, { confirmed: ev.target.checked }, (ev.target.checked ? 'подтверждён ' : 'снято подтверждение ') + x.code) })));
        })))));
  }

  function textCell(x) {
    const t = T();
    const st = t.ctx.state;
    const f = docFileOf(st, x.id);
    const lines = t.texts.get(x.id);
    const err = t.textErr.get(x.id);
    const files = (t.sources || []).map((y) => y.file);
    const bind = canEdit() ? h('select', { 'aria-label': 'Файл текста: ' + x.code, onchange: async (ev) => {
      const v = ev.target.value;
      if (v === '__upload') { ev.target.value = f; uploadSource(x); return; }
      act([{ path: ['docs', x.id], now: { ...(st.docs[x.id] || {}), file: v || undefined } }], { action: 'doc.edit', obj: x.id, label: (v ? 'текст: ' + v : 'текст отвязан') + ' — ' + x.code }, v ? 'Файл привязан. Текст читается…' : 'Файл отвязан.');
    } }, h('option', { value: '' }, f ? '— отвязать —' : '— файл не привязан —'), ...files.map((y) => h('option', { value: y, selected: y === f ? true : null }, y.replace(/^(\.\.\/)?Источник\//, ''))),
      h('option', { value: '__upload' }, 'Загрузить DOCX…')) : null;
    return h('div.tw-textcell',
      lines ? h('span.pill.ok', { 'data-tip': f }, `${lines.length} абз.`) : err ? h('span.tw-warnx', { 'data-tip': err }, 'нет текста') : null,
      bind || (f ? h('span.sub', f) : h('span.sub', '—')));
  }

  function uploadSource(x) {
    const inp = h('input', { type: 'file', accept: '.docx,.txt', class: 'sr', 'aria-label': 'Файл текста документа ' + x.code });
    inp.addEventListener('change', async () => {
      inp.remove();
      const file = inp.files[0];
      if (!file) return;
      const t = T();
      const bytes = new Uint8Array(await file.arrayBuffer());
      let lines;
      try { lines = /\.docx$/i.test(file.name) ? docxToParagraphs(bytes) : new TextDecoder().decode(bytes).split(/\r?\n/).filter((l) => l.trim()); }
      catch (e) { toast('Файл не прочитан: ' + (e.message || e), null, null, true); return; }
      let path;
      if (d.writeSourceFile) path = await d.writeSourceFile(file.name, bytes);
      else { path = 'Источник/' + file.name; t.mem.set(path, lines); }
      act([{ path: ['docs', x.id], now: { ...(t.ctx.state.docs[x.id] || {}), file: path } }], { action: 'doc.edit', obj: x.id, label: 'текст: ' + path + ' — ' + x.code },
        d.writeSourceFile ? `Файл положен в «Источник» и привязан к ${x.code}: ${lines.length} абзацев.` : `Текст ${x.code} загружен (${lines.length} абзацев). Вне хранилища он живёт до перезагрузки страницы.`);
    });
    document.body.appendChild(inp);
    inp.click();
    setTimeout(() => inp.remove(), 60000);
    inp.addEventListener('cancel', () => inp.remove());
  }

  // ================================================================ РЕЕСТР
  const PRESETS = {
    need: { label: 'Моя очередь', tip: 'Понятия, которым нужно решение и оно ещё не принято', f: { status: 'need' } },
    nodom: { label: 'Без домена', tip: 'Понятия без домена и с доменом «уточнить»', f: { domain: '__none' } },
    crit: { label: 'Критические', tip: 'Понятия с критическими открытыми проблемами', f: { problem: '__critical' } },
  };
  function applyPreset(k) {
    const r = T().ui.reg;
    r.f = { domain: '', doc: '', problem: '', status: '', kk: '', q: '', ...(PRESETS[k] ? PRESETS[k].f : (T().ctx.state.savedFilters.find((x) => x.name === k) || {}).f || {}) };
    r.scrollTop = 0; r.preset = k;
  }

  function regRows() {
    const t = T();
    const { f, sort } = t.ui.reg;
    const P = t.probs;
    const q = foldText(f.q);
    let list = t.idx.list.filter((e) => {
      if (f.domain === '__none') { if (e.assign && e.assign.main && !e.assign.unresolved) return false; }
      else if (f.domain && !(e.assign && (e.assign.main === f.domain || (e.assign.extra || []).includes(f.domain)))) return false;
      if (f.doc && !e.docs.includes(f.doc)) return false;
      const ps = (P.byConcept.get(e.id) || []).filter((p) => p.status === 'open');
      if (f.problem === '__any' && !ps.length) return false;
      if (f.problem === '__none' && ps.length) return false;
      if (f.problem === '__critical' && !ps.some((p) => p.severity === 'critical')) return false;
      if (f.problem && !f.problem.startsWith('__') && !ps.some((p) => p.code === f.problem)) return false;
      if (f.status === 'need' && !(needsDecision(e, P.openByConcept) && e.status !== 'accepted')) return false;
      if (f.status === 'stale' && !e.stale) return false;
      if (f.status && !['need', 'stale'].includes(f.status) && e.status !== f.status) return false;
      if (f.kk && e.kkStatus !== f.kk) return false;
      if (q && !e.terms.some((x) => foldText(x.text).includes(q)) && !foldText(e.display).includes(q)) return false;
      return true;
    });
    const sev = (e) => { const w = worstOf(P.byConcept.get(e.id)); return w === 'critical' ? 0 : w === 'major' ? 1 : w === 'minor' ? 2 : 3; };
    const key = {
      name: (e) => e.display.toLowerCase(), terms: (e) => e.terms.length, domain: (e) => (e.assign && e.assign.main) || 'яя',
      docs: (e) => e.docs.length, defs: (e) => e.defs.length, prob: (e) => sev(e) * 1e6 - (P.openByConcept.get(e.id) || 0) * 10 + ((e.assign && e.assign.main) ? 0 : 1),
      status: (e) => ({ none: 0, draft: 1, review: 2, accepted: 3 }[e.status]),
    }[sort.key] || ((e) => e.display);
    list.sort((a, b) => { const x = key(a), y = key(b); return (x < y ? -1 : x > y ? 1 : a.display.localeCompare(b.display, 'ru')) * sort.dir; });
    return list;
  }

  function registry() {
    const t = T();
    const r = t.ui.reg;
    const rows = regRows();
    // выбранное понятие — из найденных; если оно вне фильтра, выбирается первое найденное
    if (r.sel && !rows.some((x) => x.id === r.sel)) { r.sel = null; r.draft = null; }
    if (!r.sel && rows.length) r.sel = rows[0].id;
    r.rows = rows;
    const st = t.ctx.state;
    const sel = (name, key, opts, label) => h('label.tw-f', label, h('select', { 'aria-label': label, onchange: (ev) => { r.f[key] = ev.target.value; r.scrollTop = 0; r.preset = null; render(); } },
      ...opts.map(([v, txt]) => h('option', { value: v, selected: r.f[key] === v ? true : null }, txt))));
    const q = h('input', { type: 'search', placeholder: 'термин или дескриптор', 'aria-label': 'Поиск понятия', value: r.f.q,
      oninput: (ev) => { r.f.q = ev.target.value; r.scrollTop = 0; clearTimeout(r.qt); r.qt = setTimeout(() => { render(); const el = document.querySelector('.tw-filters input[type=search]'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, 200); } });
    const codes = Object.keys(t.probs.stats.byCode).sort();
    const filters = h('div.tw-filters',
      sel('d', 'domain', [['', 'все домены'], ['__none', 'без домена или «уточнить»'], ...st.scheme.items.map((x) => [x.code, `${x.code}. ${x.title}`])], 'Домен'),
      sel('doc', 'doc', [['', 'все документы'], ...t.corpus.documents.map((x) => [x.id, x.code])], 'Документ'),
      sel('p', 'problem', [['', 'любые'], ['__any', 'есть открытые'], ['__critical', 'критические'], ['__none', 'нет открытых'], ...codes.map((c) => [c, `${c} ${PROBLEM_TITLES[c]}`])], 'Проблема'),
      sel('s', 'status', [['', 'любое'], ['need', 'нужно решение'], ['none', 'нет решения'], ['draft', 'черновик'], ['review', 'у эксперта'], ['accepted', 'принято'], ['stale', 'устарело после правок']], 'Решение'),
      sel('k', 'kk', [['', 'любой'], ['none', 'не назначен'], ['proposed', 'предложен'], ['confirmed', 'подтверждён']], 'Дескриптор kk'),
      h('label.tw-f.grow', 'Поиск', q));
    const presets = h('div.tw-presets', h('span.sub', 'Наборы:'),
      ...Object.entries(PRESETS).map(([k, p]) => h('button.chipbtn', { 'aria-pressed': String(r.preset === k), 'data-tip': p.tip, onclick: () => { applyPreset(k); render(); } }, p.label)),
      ...st.savedFilters.map((x) => h('button.chipbtn', { 'aria-pressed': String(r.preset === x.name), onclick: () => { applyPreset(x.name); render(); } }, x.name)),
      h('button.linkbtn', { onclick: saveFilterSet, disabled: canEdit() ? null : true }, 'Сохранить набор'),
      h('button.linkbtn', { onclick: () => { applyPreset(''); render(); } }, 'Сбросить'),
      h('span.sub.tw-count', `${rows.length} из ${t.idx.list.length}`));

    const cols = [['', ''], ['name', 'Понятие (дескриптор)'], ['terms', 'Термины'], ['domain', 'Домен'], ['docs', 'Док.'], ['defs', 'Опр.'], ['prob', 'Проблемы'], ['status', 'Решение']];
    const head = h('div.tw-row.head', { role: 'row' }, ...cols.map(([k, l]) => k ? h('span', { role: 'columnheader', 'aria-sort': r.sort.key === k ? (r.sort.dir > 0 ? 'ascending' : 'descending') : 'none' }, h('button.tw-th', {
      onclick: () => { r.sort = { key: k, dir: r.sort.key === k ? -r.sort.dir : 1 }; render(); } }, l, r.sort.key === k ? (r.sort.dir > 0 ? ' ↑' : ' ↓') : '')) : h('span', { role: 'columnheader' },
      h('input', { type: 'checkbox', 'aria-label': 'Выделить все найденные', checked: rows.length && rows.every((e) => r.multi.has(e.id)) ? true : null,
        onchange: (ev) => { if (ev.target.checked) rows.forEach((e) => r.multi.add(e.id)); else r.multi.clear(); render(); } }))));
    const body = h('div.tw-vbody', { role: 'rowgroup', style: { height: rows.length * ROW_H + 'px' } });
    const scroller = h('div.tw-scroll', { onscroll: () => { r.scrollTop = scroller.scrollTop; paint(); } }, body);
    const paint = () => {
      const top = scroller.scrollTop, hgt = scroller.clientHeight || 600;
      const from = Math.max(0, Math.floor(top / ROW_H) - 10), to = Math.min(rows.length, Math.ceil((top + hgt) / ROW_H) + 10);
      while (body.firstChild) body.removeChild(body.firstChild);
      for (let i = from; i < to; i++) body.appendChild(regRow(rows[i], i));
    };
    requestAnimationFrame(() => { scroller.scrollTop = r.scrollTop; paint(); });
    paint();

    const batch = r.multi.size ? batchBar() : null;
    const table = h('div.tw-regtable', { role: 'grid', 'aria-label': 'Реестр понятий', 'aria-rowcount': String(rows.length) }, head, scroller);
    const card = r.sel ? conceptCard(t.idx.concepts.get(r.sel)) : h('div.tw-cardpane', emptyNote('Понятий не найдено', 'Измените фильтры или сбросьте их.'));
    return h('div.tw-reg', h('div.tw-regleft', filters, presets, batch, rows.length ? table : emptyNote('Понятий не найдено', 'Под фильтры ничего не подходит.', h('button.btn', { onclick: () => { applyPreset(''); render(); } }, 'Сбросить фильтры'))), card);
  }

  function regRow(e, i) {
    const t = T();
    const r = t.ui.reg;
    const P = t.probs.byConcept.get(e.id) || [];
    const open = P.filter((p) => p.status === 'open');
    const nprops = (t.byConceptProps.get(e.id) || []).filter((x) => !x.it._errors.length).length;
    const asc = e.decision && e.status === 'accepted' ? ascriptorsOf(e).length : e.terms.length - 1;
    const dom = e.assign && e.assign.main;
    return h('div.tw-row', { role: 'row', 'aria-selected': String(r.sel === e.id), class: r.sel === e.id ? 'sel' : '', style: { top: i * ROW_H + 'px' }, 'data-cid': e.id,
      onclick: (ev) => { if (ev.target.tagName === 'INPUT') return; r.sel = e.id; r.draft = null; render(); } },
      h('span', { role: 'gridcell' }, h('input', { type: 'checkbox', 'aria-label': 'Выделить ' + e.display, checked: r.multi.has(e.id) ? true : null, onchange: (ev) => { if (ev.target.checked) r.multi.add(e.id); else r.multi.delete(e.id); render(); } })),
      h('span.nm', { role: 'gridcell' }, e.display, !e.descriptor && e.terms.length > 1 ? h('em.sub', ' дескриптор не выбран') : null, nprops ? h('span.tw-prop', { 'data-tip': 'Предложений модели: ' + nprops }, '✦' + nprops) : null),
      h('span', { role: 'gridcell' }, asc > 0 ? String(e.terms.length) + (e.status === 'accepted' ? ` (аскр. ${asc})` : '') : '1'),
      h('span', { role: 'gridcell', class: dom ? '' : 'sub', 'data-tip': dom ? domTitle(dom) : 'Домен не назначен' }, dom ? dom + (e.assign.unresolved ? ' ?' : '') : '—'),
      h('span.num', { role: 'gridcell' }, String(e.docs.length)), h('span.num', { role: 'gridcell' }, String(e.defs.length)),
      h('span', { role: 'gridcell' }, open.length ? sevBadge(worstOf(open), open.length) : h('span.sub', '—')),
      h('span', { role: 'gridcell', class: 'st-' + e.status }, e.stale ? 'устарело' : (e.status === 'none' ? (e.terms.length > 1 || open.length ? 'нет решения' : '—') : STATUS_RU[e.status])));
  }

  function batchBar() {
    const t = T();
    const r = t.ui.reg;
    const ids = [...r.multi].filter((id) => t.idx.concepts.has(id));
    const st = t.ctx.state;
    const dsel = h('select', { 'aria-label': 'Домен для выделенных' }, ...st.scheme.items.map((x) => h('option', { value: x.code }, `${x.code}. ${x.title}`)));
    return h('div.tw-batch', { role: 'region', 'aria-label': 'Действия с выделенными' },
      h('b', `Выделено: ${ids.length}`),
      h('label', 'Домен ', dsel),
      h('button.btn', { disabled: canEdit() ? null : true, onclick: () => {
        act(ids.map((id) => ({ path: ['assign', id], now: { main: dsel.value, extra: (st.assign[id] && st.assign[id].extra) || [], schemeVersion: st.scheme.version } })),
          { action: 'domain.assign', obj: '', objs: ids, label: `домен ${dsel.value} для ${ids.length} понятий` }, `Домен ${dsel.value} назначен ${ids.length} понятиям.`);
      } }, 'Назначить'),
      ids.length >= 2 ? h('button.btn', { disabled: canEdit() ? null : true, 'data-tip': 'Сделать одним понятием: все термины станут терминами первого выделенного', onclick: () => mergeConcepts(ids) }, 'Объединить в одно понятие') : null,
      h('button.linkbtn', { onclick: () => { r.multi.clear(); render(); } }, 'Снять выделение'));
  }

  function mergeConcepts(ids) {
    const t = T();
    const cs = ids.map((id) => t.idx.concepts.get(id)).filter(Boolean);
    if (cs.length < 2) return;
    const target = cs[0];
    const edits = [];
    for (const c of cs.slice(1)) for (const x of c.defs) edits.push({ path: ['overrides', x.id], now: target.id });
    const rec = act(edits, { action: 'concept.merge', obj: target.id, objs: cs.map((c) => c.id), label: `объединены: ${cs.map((c) => '«' + c.display + '»').join(', ')}` },
      `Объединено в «${target.display}». Теперь у понятия ${cs.reduce((s, c) => s + c.terms.length, 0)} термина — выберите дескриптор.`);
    if (rec) { t.ui.reg.multi.clear(); t.ui.reg.sel = target.id; t.ui.reg.tab = 'decision'; S.view = 'treg'; render(); }
  }

  function saveFilterSet() {
    const t = T();
    const inp = h('input', { type: 'text', 'aria-label': 'Название набора', placeholder: 'например: D13 без решения' });
    const close = modal('Сохранить набор фильтров', [h('label.tw-f', 'Название', inp)], [h('span'),
      h('button.btn.primary', { onclick: () => {
        const name = inp.value.trim();
        if (!name) { inp.focus(); return; }
        const list = t.ctx.state.savedFilters.filter((x) => x.name !== name).concat([{ name, f: { ...t.ui.reg.f } }]);
        close();
        act([{ path: ['savedFilters'], now: list }], { action: 'edit', obj: '', label: 'набор фильтров «' + name + '»' }, `Набор «${name}» сохранён.`);
        t.ui.reg.preset = name;
      } }, 'Сохранить')]);
  }

  // ---------------------------------------------------------------- карточка понятия
  function conceptCard(e) {
    const t = T();
    const r = t.ui.reg;
    const st = t.ctx.state;
    const probs = t.probs.byConcept.get(e.id) || [];
    const open = probs.filter((p) => p.status === 'open');
    const props = (t.byConceptProps.get(e.id) || []);
    const hist = historyOf(t.ctx.journal, e.id);
    const tab = (k, l, n) => h('button', { role: 'tab', 'aria-selected': String(r.tab === k), onclick: () => { r.tab = k; render(); } }, l, n ? h('span.tabcount', String(n)) : null);
    const dsel = h('select', { 'aria-label': 'Домен понятия', disabled: canEdit() ? null : true, onchange: (ev) => {
      const v = ev.target.value;
      act([{ path: ['assign', e.id], now: v ? { main: v, extra: (e.assign && e.assign.extra) || [], schemeVersion: st.scheme.version } : undefined }],
        { action: 'domain.assign', obj: e.id, label: 'домен ' + (v || 'снят') }, v ? `Домен: ${domTitle(v)}.` : 'Домен снят.');
    } }, h('option', { value: '' }, '— без домена —'), ...st.scheme.items.map((x) => h('option', { value: x.code, selected: e.assign && e.assign.main === x.code ? true : null }, `${x.code}. ${x.title}`)));
    let body;
    if (r.tab === 'probs') body = problemsList(probs);
    else if (r.tab === 'decision') body = decisionForm(e);
    else if (r.tab === 'hist') body = historyList(hist);
    else if (r.tab === 'usage') body = usageList(e);
    else body = definitionsList(e);
    const idxPos = (r.rows || []).findIndex((x) => x.id === e.id);
    return h('section.tw-cardpane', { 'aria-label': 'Понятие ' + e.display },
      h('div.tw-cardhead',
        h('div', h('h2', e.display), h('p.sub', `${e.terms.length > 1 ? 'Термины: ' + e.terms.map((x) => x.text).join(', ') + ' · ' : ''}${e.docs.length} док. · ${e.defs.length} опр.`)),
        h('div.tw-nav', h('button.iconbtn', { 'aria-label': 'Предыдущее понятие', 'data-tip': 'K', disabled: idxPos > 0 ? null : true, onclick: () => move(-1) }, '‹'),
          h('button.iconbtn', { 'aria-label': 'Следующее понятие', 'data-tip': 'J', disabled: idxPos >= 0 && idxPos < (r.rows || []).length - 1 ? null : true, onclick: () => move(1) }, '›'))),
      h('label.tw-f.row', 'Домен', dsel, e.assign && e.assign.unresolved ? h('span.tw-warnx', ' нужно уточнить после замены схемы') : null),
      props.length ? proposalsForConcept(props) : null,
      h('div.tw-cardtabs', h('div.tabs', { role: 'tablist' }, tab('defs', 'Определения', e.defs.length), tab('probs', 'Проблемы', open.length), tab('decision', 'Решение'), t.texts.size ? tab('usage', 'Употребление') : null, tab('hist', 'История', hist.length)),
        d.openGraph ? h('button.linkbtn', { onclick: () => d.openGraph(e.id), 'data-tip': 'Окрестность понятия на графе' }, 'Связи ↗') : null),
      h('div.tw-cardbody', body));
  }

  function move(dir) {
    const r = T().ui.reg;
    const rows = r.rows || [];
    const i = rows.findIndex((x) => x.id === r.sel);
    const j = Math.max(0, Math.min(rows.length - 1, i + dir));
    if (rows[j]) { r.sel = rows[j].id; r.draft = null; if (r.scrollTop > j * ROW_H || (j + 1) * ROW_H > r.scrollTop + 500) r.scrollTop = Math.max(0, j * ROW_H - 200); render(); }
  }

  function definitionsList(e) {
    const t = T();
    const prof = new Map(t.ctx.state.scheme.items.filter((x) => x.profileDoc).map((x) => [x.profileDoc, x.code]));
    const dom = e.assign && e.assign.main;
    const first = e.defs[0];
    return h('div.tw-defs', ...e.defs.map((x) => {
      const doc = t.idx.docs.get(x.doc);
      const parts = x !== first && first ? diffWords(x.text.ru, first.text.ru) : null;
      return h('article.cx-def',
        h('div.cx-src', h('span', h('b', x.docCode), x.clause ? ', п. ' + x.clause : ''), h('span', `· ${doc.year || 'год не указан'} · ранг ${doc.rank} · ${STATUSES[doc.status] || doc.status}`),
          prof.get(x.doc) && prof.get(x.doc) === dom ? h('span.pill', { 'data-tip': 'Профильный документ домена. Приоритета не даёт — подсказка для выбора.' }, 'профильный для домена') : null),
        h('div', h('b', x.label.ru), x.label.kk ? h('span.sub', ' · kk: ' + x.label.kk) : null, x.label.en ? h('span.sub', ' · en: ' + x.label.en) : null),
        h('div.cx-text', ...(parts ? parts.map((p) => (p.same ? p.w : h('mark', p.w))) : [x.text.ru || h('em.sub', 'определения нет')])),
        x.note ? h('div.sub', 'Примечание: ' + x.note) : null);
    }), e.defs.length > 1 ? h('p.sub', 'Подсвечены слова, которых нет в первом определении (документ высшего ранга).') : null);
  }

  function usageList(e) {
    const t = T();
    const ixs = new Map();
    for (const id of t.texts.keys()) { const ix = textIx(id); if (ix) ixs.set(id, ix); }
    const u = conceptUsage(e, ixs, 3);
    const noText = t.corpus.documents.filter((x) => !t.texts.has(x.id)).length;
    return h('div.tw-usage',
      h('p.sub', `Справка для выбора дескриптора: сколько раз термин встречается в текстах документов (с учётом падежа и числа). Документов с текстом: ${t.texts.size}, без текста: ${noText}. Возможны ложные совпадения в составных терминах.`),
      ...u.map((x) => h('section',
        h('h3', `«${x.term}» — ${x.total}`, e.descriptor && termKey(e.descriptor) === x.key ? h('span.pill.ok', ' дескриптор') : null),
        x.docs.length ? h('table.tbl', h('tbody', ...x.docs.map((y) => h('tr',
          h('td', h('b', docLabel(y.doc))), h('td.num', String(y.count)),
          h('td', ...y.hits.map((hh) => h('div.sub', (hh.clause ? hh.clause + ': ' : '') + hh.snippet))))))) : h('p.sub', 'В текстах не встречается.'))));
  }

  function problemsList(probs) {
    if (!probs.length) return h('p.sub', 'Проблем нет.');
    return h('div.tw-plist', ...probs.map((p) => problemItem(p)));
  }

  function problemItem(p, full) {
    const t = T();
    const st = t.ctx.state;
    const closeBtn = p.status === 'open'
      ? h('button.btn', { disabled: canEdit() ? null : true, onclick: () => closeProblem(p) }, p.code === 'Д3' ? 'Это разные понятия' : 'Не проблема')
      : (p.closedBy === 'manual' ? h('button.linkbtn', { disabled: canEdit() ? null : true, onclick: () => act([{ path: ['problemsClosed', p.id], now: undefined }], { action: 'problem.reopen', obj: p.concepts[0], label: `${p.code} открыта снова` }, 'Проблема снова открыта.') }, 'Открыть снова') : null);
    return h('article.tw-prob', { class: 'sev-' + p.severity + (p.status === 'open' ? '' : ' closed') },
      h('div.tw-probhead', h('span.tw-sev', { class: 'sev-' + p.severity }, SEV_ICON[p.severity] + ' ' + SEVERITY[p.severity]), h('b', `${p.code} · ${p.title}`),
        p.byModel ? h('span.pill', 'отметка модели') : null, p.status !== 'open' ? h('span.pill', p.closedBy === 'decision' ? 'закрыта решением' : 'закрыта: ' + (p.closedNote || 'не проблема')) : null),
      h('p', p.text),
      full && p.concepts.length ? h('div.tw-plinks', ...p.concepts.map((c) => { const e = t.idx.concepts.get(c); return e ? h('button.linkbtn', { onclick: () => openConcept(c) }, '«' + e.display + '»') : null; })) : null,
      // для Д3 оба исхода равноправны: сходство текстов — только повод сравнить
      h('div.tw-acts', p.code === 'Д3' && p.status === 'open' ? h('button.btn', { disabled: canEdit() ? null : true, onclick: () => mergeConcepts(p.concepts) }, 'Это одно понятие — объединить') : null, closeBtn));
  }

  function closeProblem(p) {
    const inp = h('input', { type: 'text', 'aria-label': 'Почему это не проблема', placeholder: 'например: разная область применения' });
    const close = modal(p.code === 'Д3' ? 'Это разные понятия' : 'Закрыть проблему', [h('p', p.text), h('label.tw-f', 'Основание (одной строкой)', inp)], [h('span'),
      h('button.btn.primary', { onclick: () => { close(); act([{ path: ['problemsClosed', p.id], now: { note: inp.value.trim() || 'не проблема', by: who(), ts: new Date().toISOString() } }], { action: 'problem.close', obj: p.concepts[0], objs: p.concepts, label: `${p.code} закрыта`, basis: inp.value.trim() }, 'Проблема закрыта.'); } }, 'Закрыть проблему')]);
  }

  function openConcept(id, tab) {
    const r = T().ui.reg;
    r.sel = id; r.draft = null; r.tab = tab || 'defs';
    const i = regRows().findIndex((x) => x.id === id);
    if (i < 0) { applyPreset(''); }
    const j = regRows().findIndex((x) => x.id === id);
    r.scrollTop = Math.max(0, j * ROW_H - 200);
    S.view = 'treg';
    render();
  }

  function historyList(hist) {
    if (!hist.length) return h('p.sub', 'Изменений по понятию ещё не было.');
    const t = T();
    const reverted = new Set(t.ctx.journal.filter((r) => r.revertOf).map((r) => r.revertOf));
    return h('ol.tw-hist', ...hist.map((r) => h('li',
      h('div', h('span.tw-ts', fmtTs(r.ts)), ' ', h('b', r.label || ACTION_RU[r.action] || r.action), r.who ? h('span.tw-who', ' · ' + r.who) : null),
      r.basis ? h('div.sub', 'Основание: ' + r.basis) : null,
      h('div.sub', r.changes.map((c) => c.path.join('/')).slice(0, 4).join('; ') + (r.changes.length > 4 ? ` и ещё ${r.changes.length - 4}` : '')),
      reverted.has(r.id) ? h('span.pill', 'возвращено') : h('button.linkbtn', { disabled: canEdit() ? null : true, onclick: () => undo(r.id) }, 'Вернуть как было'))));
  }

  // ---------------------------------------------------------------- решение
  function decisionForm(e) {
    const t = T();
    const r = t.ui.reg;
    const saved = e.decision;
    if (!r.draft || r.draft.cid !== e.id) {
      const base = saved ? JSON.parse(JSON.stringify(saved)) : draftDecision(e);
      for (const x of e.terms) if (base.descriptor && termKey(base.descriptor.ru) !== x.key && !base.others[x.key]) base.others[x.key] = 'ascriptor';
      r.draft = { cid: e.id, dec: base, prevDescriptor: saved && saved.status === 'accepted' ? saved.descriptor.ru : null, dirty: false };
    }
    const dr = r.draft;
    const dec = dr.dec;
    const ro = !canEdit();
    const accepted = saved && saved.status === 'accepted' && !e.stale && !dr.editing;
    const markDirty = () => { dr.dirty = true; };

    if (accepted) {
      const def = acceptedDefinition(e, t.idx);
      return h('div.tw-dec.done',
        h('p', h('span.pill.ok', '✓ решение принято'), ' ', h('span.sub', `${saved.acceptedBy || ''} · ${fmtTs(saved.acceptedAt)}`)),
        h('dl.tw-dl', h('dt', 'Дескриптор'), h('dd', h('b', saved.descriptor.ru), saved.descriptor.short ? ` (${saved.descriptor.short})` : ''),
          h('dt', 'kk'), h('dd', saved.descriptor.kk && saved.descriptor.kk.term ? `${saved.descriptor.kk.term} — ${KK_STATUS[saved.descriptor.kk.status || 'proposed']}` : KK_STATUS.none),
          h('dt', 'en'), h('dd', saved.descriptor.en && saved.descriptor.en.term || '—'),
          h('dt', 'Аскрипторы'), h('dd', ascriptorsOf(e).map((x) => x.text).join(', ') || '—'),
          h('dt', 'Определение'), h('dd', def.text || '—', def.source ? h('span.sub', ` [${def.source}]`) : null),
          saved.basis ? [h('dt', 'Основание'), h('dd', saved.basis)] : null),
        h('button.btn', { disabled: ro ? true : null, onclick: () => { dr.editing = true; render(); } }, 'Изменить решение'));
    }

    // 1. дескриптор
    const termOpts = e.terms.map((x) => x.text);
    const custom = !termOpts.some((x) => termKey(x) === termKey(dec.descriptor.ru));
    const dIn = h('input', { type: 'text', 'aria-label': 'Свой дескриптор', value: custom ? dec.descriptor.ru : '', placeholder: 'свой вариант',
      oninput: (ev) => { dec.descriptor.ru = ev.target.value; markDirty(); } , onchange: () => rerenderMarks() });
    const radios = h('div.tw-radios', { role: 'radiogroup', 'aria-label': 'Дескриптор' },
      ...e.terms.map((x) => h('label', h('input', { type: 'radio', name: 'tw-desc', value: x.text, checked: termKey(dec.descriptor.ru) === x.key ? true : null, disabled: ro ? true : null,
        onchange: () => { dec.descriptor.ru = x.text; delete dec.others[x.key]; for (const y of e.terms) if (y.key !== x.key && !dec.others[y.key]) dec.others[y.key] = 'ascriptor'; markDirty(); render(); } }),
        ' ', h('b', x.text), h('span.sub', ` — ${x.docs.map(docLabel).join(', ')}${x.key === e.defaultTerm ? ' · документ высшего ранга' : ''}`))),
      h('label', h('input', { type: 'radio', name: 'tw-desc', value: '', checked: custom ? true : null, disabled: ro ? true : null, onchange: () => { dec.descriptor.ru = dIn.value; for (const y of e.terms) if (!dec.others[y.key]) dec.others[y.key] = 'ascriptor'; markDirty(); render(); } }), ' свой вариант: ', dIn));
    const shortIn = h('input', { type: 'text', 'aria-label': 'Краткая форма', value: dec.descriptor.short || '', placeholder: 'например: ТИМ', disabled: ro ? true : null, oninput: (ev) => { dec.descriptor.short = ev.target.value; markDirty(); rerenderMarks(); } });
    const kkIn = h('input', { type: 'text', 'aria-label': 'Дескриптор на казахском', value: dec.descriptor.kk.term || '', disabled: ro ? true : null,
      oninput: (ev) => { dec.descriptor.kk = { term: ev.target.value, status: ev.target.value ? (dec.descriptor.kk.status === 'confirmed' && ev.target.value === dec.descriptor.kk.term ? 'confirmed' : 'proposed') : 'none' }; markDirty(); } });
    const kkOptions = [...new Set(e.terms.flatMap((x) => x.kk))];
    const enIn = h('input', { type: 'text', 'aria-label': 'Дескриптор на английском', value: dec.descriptor.en.term || '', disabled: ro ? true : null, oninput: (ev) => { dec.descriptor.en = { term: ev.target.value, status: ev.target.value ? 'proposed' : 'none' }; markDirty(); } });

    // 2. остальные термины
    const marksBox = h('div.tw-marks');
    function rerenderMarks() {
      while (marksBox.firstChild) marksBox.removeChild(marksBox.firstChild);
      const k = termKey(dec.descriptor.ru);
      const rest = e.terms.filter((x) => x.key !== k);
      if (!rest.length) { marksBox.appendChild(h('p.sub', 'Других терминов нет.')); return; }
      const sk = dec.descriptor.short ? termKey(dec.descriptor.short) : '';
      for (const x of rest) {
        if (x.key === sk) { delete dec.others[x.key]; marksBox.appendChild(h('div.tw-mark', h('b', x.text), h('span.sub', ' — краткая форма дескриптора, замене не подлежит'))); continue; }
        if (!dec.others[x.key]) dec.others[x.key] = 'ascriptor';
        marksBox.appendChild(h('div.tw-mark', h('b', x.text), h('span.sub', ` ${x.docs.length} док.: ${x.docs.map(docLabel).join(', ')}`),
          h('div.seg.light', { role: 'radiogroup', 'aria-label': 'Отметка термина ' + x.text }, ...Object.entries(TERM_MARK).map(([mk, ml]) =>
            h('button', { role: 'radio', 'aria-checked': String(dec.others[x.key] === mk), disabled: ro ? true : null, onclick: () => { dec.others[x.key] = mk; markDirty(); rerenderMarks(); } }, ml)))));
      }
    }
    rerenderMarks();

    // 3. определение
    const def = dec.definition || (dec.definition = { mode: 'doc', def: e.defs[0] && e.defs[0].id });
    const defBox = h('div.tw-radios', { role: 'radiogroup', 'aria-label': 'Принятое определение' },
      ...e.defs.map((x) => h('label', h('input', { type: 'radio', name: 'tw-def', checked: def.mode === 'doc' && def.def === x.id ? true : null, disabled: ro ? true : null,
        onchange: () => { dec.definition = { mode: 'doc', def: x.id }; markDirty(); render(); } }), ' ', h('b', `${x.docCode}${x.clause ? ', п. ' + x.clause : ''}: `), x.text.ru || h('em.sub', 'нет текста'))),
      h('label', h('input', { type: 'radio', name: 'tw-def', checked: def.mode === 'new' ? true : null, disabled: ro ? true : null, onchange: () => { dec.definition = { mode: 'new', text: def.text || '' }; markDirty(); render(); } }), ' новая редакция'),
      def.mode === 'new' ? h('textarea', { rows: '3', 'aria-label': 'Новая редакция определения', disabled: ro ? true : null, oninput: (ev) => { def.text = ev.target.value; markDirty(); } }, def.text || '') : null,
      h('label', h('input', { type: 'radio', name: 'tw-def', checked: def.mode === 'ref' ? true : null, disabled: ro ? true : null, onchange: () => { dec.definition = { mode: 'ref', ref: def.ref || '' }; markDirty(); render(); } }), ' определение не требуется, ссылка на…'),
      def.mode === 'ref' ? h('input', { type: 'text', 'aria-label': 'Ссылка вместо определения', value: def.ref || '', disabled: ro ? true : null, oninput: (ev) => { def.ref = ev.target.value; markDirty(); } }) : null);
    const basis = h('textarea', { rows: '2', 'aria-label': 'Основание решения', placeholder: 'обязательно, если дескриптор — не термин документа высшего ранга', disabled: ro ? true : null, oninput: (ev) => { dec.basis = ev.target.value; markDirty(); } }, dec.basis || '');

    const errBox = h('div.tw-errs', { role: 'alert' });
    const saveDraft = (status, label) => {
      const now = { ...dec, status };
      delete now.snapshot;
      const rec = act([{ path: ['decisions', e.id], now }], { action: status === 'review' ? 'decision.status' : 'decision.edit', obj: e.id, label }, status === 'review' ? 'Решение отправлено эксперту.' : 'Черновик сохранён.');
      if (rec) { r.draft = null; render(); }
    };
    const accept = () => {
      const v = validateDecision(dec, e, t.idx);
      if (dr.prevDescriptor && termKey(dr.prevDescriptor) !== termKey(dec.descriptor.ru) && !(dec.basis || '').trim()) v.errors.push(`Дескриптор меняется с «${dr.prevDescriptor}» — укажите основание.`);
      while (errBox.firstChild) errBox.removeChild(errBox.firstChild);
      if (v.errors.length) { errBox.appendChild(h('b', 'Решение не принято:')); errBox.appendChild(h('ul', ...v.errors.map((x) => h('li', x)))); errBox.scrollIntoView({ block: 'nearest' }); return; }
      const rec = act(acceptEdits(dec, e, who()), { action: 'decision.accept', obj: e.id, label: `решение принято: «${dec.descriptor.ru}»`, basis: dec.basis || '' },
        `Решение принято: «${dec.descriptor.ru}».${ascriptorsOf({ ...e, decision: dec }).length ? ' Аскрипторы: ' + ascriptorsOf({ ...e, decision: dec }).map((x) => x.text).join(', ') + '.' : ''}`);
      if (rec) { r.draft = null; render(); }
    };

    return h('div.tw-dec',
      e.stale ? h('div.tw-warn', 'После принятия решения изменились термины или определения понятия. Проверьте и примите решение снова.') : null,
      saved && saved.status === 'review' ? h('p', h('span.pill', 'на оценке у эксперта')) : null,
      saved && saved.fromRun ? h('p.sub', 'Черновик предложен моделью (запуск ' + saved.fromRun + ').') : null,
      h('section', h('h3', '1. Дескриптор'), radios,
        h('div.tw-grid2', h('label.tw-f', 'Краткая форма', shortIn), h('label.tw-f', 'en', enIn),
          h('label.tw-f', h('span', 'kk ', h('span.sub', '— ' + KK_STATUS[dec.descriptor.kk.status || 'none'])), kkIn,
            kkOptions.length ? h('span.sub', 'в документах: ' + kkOptions.join(' / ')) : null))),
      h('section', h('h3', '2. Остальные термины'), marksBox),
      h('section', h('h3', '3. Определение'), defBox),
      h('section', h('h3', 'Основание'), basis),
      errBox,
      ro ? h('p.sub', 'Решение принимает редактор.') : h('div.tw-acts',
        h('button.btn.primary', { onclick: accept }, 'Принять решение'),
        h('button.btn', { onclick: () => saveDraft('draft', 'черновик решения') }, 'Сохранить черновик'),
        h('button.btn', { onclick: () => saveDraft('review', 'отправлено эксперту'), 'data-tip': 'Статус «на оценке у эксперта». Оценка на платформе — в этапе 3.2.2.' }, 'Отправить эксперту'),
        dr.editing ? h('button.linkbtn', { onclick: () => { r.draft = null; render(); } }, 'Отменить правку') : null));
  }

  // ---------------------------------------------------------------- предложения у понятия
  function proposalsForConcept(list) {
    const ok = list.filter((x) => !x.it._errors.length);
    if (!ok.length) return null;
    return h('div.tw-cprops', h('b', `Предложения модели: ${ok.length}`), ...ok.slice(0, 5).map(({ run, it }) => parts.proposalRow(run, it, true)));
  }

  const parts = { /* заполняется во второй части */ };
  Object.assign(parts, makeRest());

  // ================================================================ клавиатура
  function hotkey(ev) {
    if (!T() || !TERM_VIEWS.includes(S.view)) return false;
    const tag = (ev.target && ev.target.tagName) || '';
    const typing = /INPUT|TEXTAREA|SELECT/.test(tag) && !(ev.target.type === 'checkbox' || ev.target.type === 'radio');
    if ((ev.ctrlKey || ev.metaKey) && (ev.key === 'z' || ev.key === 'я') && !typing) { ev.preventDefault(); undoLast(); return true; }
    if (typing || ev.ctrlKey || ev.metaKey || ev.altKey) return false;
    if (S.view === 'treg') {
      const r = T().ui.reg;
      const k = ev.key.toLowerCase();
      if (k === 'j' || k === 'о' || ev.key === 'ArrowDown') { ev.preventDefault(); move(1); return true; }
      if (k === 'k' || k === 'л' || ev.key === 'ArrowUp') { ev.preventDefault(); move(-1); return true; }
      if (ev.key === 'Enter') { r.tab = 'decision'; render(); return true; }
      const props = (T().byConceptProps.get(r.sel) || []).filter((x) => !x.it._errors.length);
      if ((k === 'a' || k === 'ф') && props.length) { parts.acceptOne(props[0].run, props[0].it); return true; }
      if ((k === 'r' || k === 'к') && props.length) { parts.rejectOne(props[0].run, props[0].it); return true; }
      if (k === 'e' || k === 'у') { r.tab = 'decision'; render(); const f = document.querySelector('.tw-dec input[type=radio]:checked, .tw-dec input'); if (f) f.focus(); return true; }
    }
    return false;
  }

  function panes() {
    if (!T()) return null;
    if (S.view === 'tsum') return [summary()];
    if (S.view === 'tdoc') return [documents()];
    if (S.view === 'treg') return [registry()];
    if (S.view === 'tprop') return [parts.proposals()];
    if (S.view === 'tdom') return [parts.domains()];
    if (S.view === 'tchk') return [parts.check()];
    if (S.view === 'tfin') return [parts.final()];
    return null;
  }

  /** Полоса подразделов «Проверки» над экранами коллизий. */
  function checkSubnav() {
    if (!T() || !['tchk', 'conflicts', 'formal', 'axioms'].includes(S.view)) return null;
    const st = S.cx && S.cx.res ? S.cx.res.stats : { proved: 0 };
    const b = (v, l, n, tip) => h('button', { role: 'tab', 'aria-selected': String(S.view === v), 'data-tip': tip, onclick: () => { S.view = v; render(); } }, l, n ? h('span.tabcount', String(n)) : null);
    return h('div.tw-subnav', { role: 'tablist', 'aria-label': 'Проверка' },
      b('tchk', 'Проблемы', T().probs.stats.open, 'Дубли, замечания к терминам и определениям. Для обычной работы достаточно этой вкладки'),
      h('span.tw-subnav-sep', { 'data-tip': 'Углублённый разбор: доказательство противоречий через род и признаки определений. Необязателен для глоссария' }, 'углублённо, необязательно:'),
      b('conflicts', 'Коллизии', st.proved, 'Необязательно. Противоречия в определениях с доказательством'),
      b('formal', 'Разбор определений', 0, 'Необязательно. Род и видовые отличия определения'),
      b('axioms', 'Правила несовместимости', 0, 'Необязательно. Что не может быть одним и тем же — с основанием'));
  }

  return { attach, tabs, panes, stepsBar, checkSubnav, hotkey, flush, openConcept, isView: (v) => TERM_VIEWS.includes(v), state: () => T() };

  // ================================================================ вторая часть: предложения, домены, проверка, итог
  function makeRest() {
    return { proposals, domains, check, final, acceptOne, rejectOne, proposalRow };

    // ---------------------------------------------------------------- ПРЕДЛОЖЕНИЯ
    function itemSummary(it) {
      const t = T();
      const cname = (ref) => { const c = ref ? findConcept(t.idx, ref) : null; return c ? c.display : ref || '—'; };
      switch (it.kind) {
        case 'definition': return [h('b', it.term_ru || '—'), ` — ${it.def_ru || ''}`, h('span.sub', ` [${it.doc}${it.clause ? ', п. ' + it.clause : ''}]`)];
        case 'domain': { const c = findConcept(t.idx, it.concept); return [h('b', c ? c.display : it.concept), ' → ', domTitle(it.domain)]; }
        case 'merge': return ['Объединить: ', (it.concepts || []).map((x) => '«' + cname(x) + '»').join(' + ')];
        case 'split': return [`Разделить «${cname(it.concept)}»: выделить «${it.term}»`];
        case 'problem': return [h('b', `${it.code} ${PROBLEM_TITLES[it.code] || ''}`), ` — «${cname(it.concept)}»`, it.quote ? `: «${it.quote}»` : '', it.note ? h('span.sub', ' ' + it.note) : null];
        case 'decision': {
          // всё, что решается: дескриптор, аскрипторы, определение — чтобы принять решение прямо здесь
          const c = findConcept(t.idx, it.concept);
          const asc = Object.entries(it.others || {}).filter(([, v]) => v !== 'other').map(([k]) => k);
          const oth = Object.entries(it.others || {}).filter(([, v]) => v === 'other').map(([k]) => k);
          const df = it.definition || {};
          let defLine = 'определение: —';
          if (df.mode === 'doc' && c) { const d = c.defs.find((x) => x.id === df.def || (x.docCode + ' ' + x.clause) === df.def || (x.docCode === df.doc && x.clause === String(df.clause || ''))); defLine = d ? `определение из ${d.docCode}${d.clause ? ', п. ' + d.clause : ''}: «${d.text.ru}»` : 'определение из документа: не найдено'; }
          else if (df.mode === 'new') defLine = `новая редакция определения: «${df.text || ''}»`;
          else if (df.mode === 'ref') defLine = `определение не требуется, ссылка на ${df.ref || '—'}`;
          return [`«${c ? c.display : it.concept}»: дескриптор `, h('b', it.descriptor && it.descriptor.ru || '—'),
            it.descriptor && it.descriptor.short ? ` (краткая форма ${it.descriptor.short})` : '',
            asc.length ? ` · заменить: ${asc.map((x) => '«' + x + '»').join(', ')}` : '',
            oth.length ? ` · другое понятие: ${oth.map((x) => '«' + x + '»').join(', ')}` : '',
            it.descriptor && it.descriptor.kk ? h('span.sub', ' · kk: ' + it.descriptor.kk) : null,
            h('div.sub', defLine), it.basis_text ? h('div.sub', 'Обоснование: ' + it.basis_text) : null];
        }
        case 'document': return [h('b', it.code), ` — ${it.title || ''} (${it.status || 'статус?'}, ${it.year || 'год?'})`, it.file ? h('span.sub', ' · файл ' + it.file) : null];
        case 'docfile': return [h('b', it.doc), ' ← ', it.file];
        case 'scheme': return [`Схема доменов: ${(it.items || []).length} доменов`];
        default: return [JSON.stringify(it).slice(0, 120)];
      }
    }

    function proposalRow(run, it, compact) {
      const bad = it._errors.length;
      const done = it._status !== 'pending';
      const isDef = it.kind === 'definition';
      const st = isDef && done ? (T().ctx.state.proposalStatus[run.run.id] || {})[it.id] : null;
      return h('div.tw-prow', { class: (bad ? 'bad ' : '') + (done ? 'done' : '') },
        h('div.tw-psum', h('span.pill', KIND_RU[it.kind] || it.kind), ' ', ...itemSummary(it),
          isDef && !done && it._verify ? (it._verify.ok
            ? h('div.sub', it.confidence === 'low' ? '✓ Текст, термин и пункт совпали с документом, но модель не уверена в границах определения — взгляните.' : '✓ Сверено машиной: текст, термин и пункт совпали с документом.')
            : h('div.tw-warnx', '⚠ ' + VERIFY_RU[it._verify.code] + (it._verify.code === 'clause' && it._verify.found ? ` (перед термином — п. ${it._verify.found})` : '') + '.')) : null,
          isDef && it.note ? h('div.sub', 'Заметка модели: ' + it.note) : null,
          it.basis && (it.basis.quote || typeof it.basis === 'string') ? h('div.sub', 'Основание: ', typeof it.basis === 'string' ? it.basis : `«${it.basis.quote}»${it.basis.doc ? ' — ' + it.basis.doc + (it.basis.clause ? ', п. ' + it.basis.clause : '') : ''}`) : null,
          compact ? null : h('span.sub', ` · уверенность: ${CONF_RU[it.confidence] || it.confidence}`),
          bad ? h('ul.tw-errs', ...it._errors.map((x) => h('li', x))) : null,
          done ? h('span.sub', it._status === 'accepted' ? (isDef ? (st && st.verified === 'machine' ? ' · цитата подтверждена машинной сверкой' : ' · цитата подтверждена') : ' · принято') : ` · отклонено${it._reason ? ': ' + it._reason : ''}`) : null),
        done || !canEdit() ? null : h('div.tw-acts',
          it.kind === 'decision'
            ? h('button.btn', { disabled: bad ? true : null, 'data-tip': bad ? 'Не прошло проверку — сначала поправьте' : 'Принять решение как есть: дескриптор, замены, определение', onclick: () => acceptDecision(run, it) }, 'Принять решение')
            : h('button.btn', { disabled: bad ? true : null, 'data-tip': bad ? 'Не прошло проверку — сначала поправьте' : isDef ? 'Текст совпадает с пунктом документа — перенести в корпус (A). Это не оценка определения.' : 'A', onclick: () => acceptOne(run, it) }, isDef ? 'Цитата верна' : 'Принять'),
          it.kind === 'decision'
            ? h('button.btn', { disabled: bad ? true : null, 'data-tip': 'Перенести в карточку понятия черновиком и поправить там', onclick: () => { const c = findConcept(T().idx, it.concept); if (acceptOne(run, it) && c) openConcept(c.id, 'decision'); } }, 'Править в карточке')
            : h('button.btn', { onclick: () => editOne(run, it) }, isDef ? 'Исправить цитату' : 'Править'),
          h('button.btn', { 'data-tip': isDef ? 'Не брать в корпус: это не определение или текст взят неверно (R)' : 'R', onclick: () => rejectOne(run, it) }, isDef ? 'Не брать' : 'Отклонить')));
    }

    function acceptOne(run, it, silent) {
      const t = T();
      const ctx = { idx: t.idx, st: t.ctx.state, runId: run.run.id };
      const edits = applyEdits(it, ctx);
      edits.push({ path: ['proposalStatus', run.run.id, it.id], now: { status: 'accepted', ts: new Date().toISOString(), by: who() } });
      const c = it.concept ? findConcept(t.idx, it.concept) : null;
      const isDef = it.kind === 'definition';
      const rec = act(edits, { action: 'proposal.accept', obj: c ? c.id : '', label: isDef ? `цитата подтверждена: «${it.term_ru}» (${it.doc}, п. ${it.clause || '—'})` : `принято: ${KIND_RU[it.kind] || it.kind}` },
        silent ? false : isDef ? 'Цитата подтверждена, определение в корпусе.' : `Принято: ${KIND_RU[it.kind] || it.kind}.${it.kind === 'decision' ? ' Решение — черновик; примите его в карточке понятия.' : ''}`);
      return rec;
    }
    /** Решение из предложения — сразу принятое, если проходит те же проверки, что в карточке; иначе черновик и карточка. */
    function acceptDecision(run, it) {
      const t = T();
      const edits = applyEdits(it, { idx: t.idx, st: t.ctx.state, runId: run.run.id });
      const e = findConcept(t.idx, it.concept);
      const draft = edits.find((x) => x.path[0] === 'decisions');
      const v = draft && e ? validateDecision(draft.now, e, t.idx) : { errors: ['Понятие не найдено.'] };
      if (v.errors.length) {
        if (acceptOne(run, it, true) && e) { toast('Решение не принято: ' + v.errors.join(' ') + ' Черновик открыт в карточке.', null, null, true); openConcept(e.id, 'decision'); }
        return null;
      }
      const all = [...acceptEdits(draft.now, e, who()), { path: ['proposalStatus', run.run.id, it.id], now: { status: 'accepted', ts: new Date().toISOString(), by: who() } }];
      const asc = ascriptorsOf({ ...e, decision: draft.now });
      return act(all, { action: 'decision.accept', obj: e.id, label: `решение принято: «${draft.now.descriptor.ru}» (предложение ${run.run.id})`, basis: draft.now.basis || '' },
        `Решение принято: «${draft.now.descriptor.ru}».${asc.length ? ' Заменить: ' + asc.map((x) => x.text).join(', ') + '.' : ''}`);
    }
    function rejectOne(run, it) {
      const inp = h('input', { type: 'text', 'aria-label': 'Причина', placeholder: 'необязательно' });
      const close = modal('Отклонить предложение', [h('p', ...itemSummary(it)), h('label.tw-f', 'Причина (одной строкой)', inp)], [h('span'),
        h('button.btn.primary', { onclick: () => {
          close();
          const c = it.concept ? findConcept(T().idx, it.concept) : null;
          act([{ path: ['proposalStatus', run.run.id, it.id], now: { status: 'rejected', reason: inp.value.trim(), ts: new Date().toISOString(), by: who() } }],
            { action: 'proposal.reject', obj: c ? c.id : '', label: `отклонено: ${KIND_RU[it.kind] || it.kind}`, basis: inp.value.trim() }, 'Предложение отклонено.');
        } }, 'Отклонить')]);
      setTimeout(() => inp.focus(), 0);
    }
    function editOne(run, it) {
      const fields = {
        definition: ['doc', 'clause', 'term_ru', 'def_ru', 'term_kk', 'term_en'], domain: ['concept', 'domain'], document: ['code', 'title', 'status', 'year', 'rank'],
        problem: ['concept', 'code', 'quote', 'note'], split: ['concept', 'term'],
      }[it.kind];
      const draft = JSON.parse(JSON.stringify(it));
      for (const k of Object.keys(draft)) if (k.startsWith('_')) delete draft[k];
      let body, read;
      if (fields) {
        const inputs = fields.map((k) => {
          const el = k === 'def_ru' ? h('textarea', { rows: '4', 'aria-label': k }, draft[k] || '') : k === 'domain'
            ? h('select', { 'aria-label': k }, ...T().ctx.state.scheme.items.map((x) => h('option', { value: x.code, selected: draft[k] === x.code ? true : null }, `${x.code}. ${x.title}`)))
            : h('input', { type: 'text', 'aria-label': k, value: draft[k] == null ? '' : String(draft[k]) });
          return [k, el];
        });
        body = inputs.map(([k, el]) => h('label.tw-f', k, el));
        read = () => { for (const [k, el] of inputs) draft[k] = el.value; return draft; };
      } else {
        const ta = h('textarea', { rows: '14', 'aria-label': 'Предложение (JSON)', style: { fontFamily: 'var(--mono)', fontSize: '12px', width: '100%' } }, JSON.stringify(draft, null, 1));
        body = [h('p.sub', 'Правьте поля предложения; формат — ontolens-proposals/1.'), ta];
        read = () => JSON.parse(ta.value);
      }
      const err = h('div.tw-errs', { role: 'alert' });
      const close = modal('Править и принять: ' + (KIND_RU[it.kind] || it.kind), [...body, err], [h('span'),
        h('button.btn.primary', { onclick: () => {
          let nx;
          try { nx = read(); } catch (e) { err.textContent = 'Не JSON: ' + e.message; return; }
          const t = T();
          const schemeCodes = new Set(t.ctx.state.scheme.items.map((x) => x.code));
          const errs = checkItem({ ...nx, kind: it.kind }, { idx: t.idx, st: t.ctx.state, decided: new Map(), schemeCodes, runId: run.run.id });
          if (errs.length) { err.textContent = errs.join(' '); return; }
          close();
          const edited = { ...nx, kind: it.kind, id: it.id };
          const edits = applyEdits(edited, { idx: t.idx, st: t.ctx.state, runId: run.run.id });
          edits.push({ path: ['proposalStatus', run.run.id, it.id], now: { status: 'accepted', edited: true, ts: new Date().toISOString(), by: who() } });
          const c = edited.concept ? findConcept(t.idx, edited.concept) : null;
          act(edits, { action: 'proposal.accept', obj: c ? c.id : '', label: `принято с правкой: ${KIND_RU[it.kind] || it.kind}` }, 'Принято с правкой.');
        } }, 'Принять с правкой')]);
    }

    // выборочная проверка определений: по запуску и документу
    function sampleKey(run, doc) { return run.run.id + '|' + foldText(doc); }
    function sampleOk(run, it) {
      const s = T().ctx.state.samples[sampleKey(run, it.doc)];
      return !!(s && s.done && !s.machine);
    }
    function sampleStatus(run, doc) {
      const s = T().ctx.state.samples[sampleKey(run, doc)];
      if (!s || s.machine) return 'none'; // протокол машинной сверки — не ручная выборка
      if (s.failed) return 'failed';
      return s.done ? 'ok' : 'progress';
    }

    function proposals() {
      const t = T();
      const p = t.ui.prop;
      const fileIn = h('input', { type: 'file', accept: '.json', multiple: true, class: 'sr', 'aria-label': 'Загрузить файл предложений', onchange: (ev) => loadProposalFiles(ev.target.files) });
      if (!t.runs.length) {
        return page(h('div.tw-head', h('div', h('h1', 'Предложения модели')), h('button.btn.primary.big', { onclick: () => fileIn.click(), disabled: canEdit() ? null : true }, 'Загрузить файл предложений')), fileIn,
          d.inVault && d.inVault() ? h('button.btn', { onclick: rereadRuns }, 'Перечитать папку') : null,
          emptyNote('Предложений пока нет', d.inVault && d.inVault()
            ? 'Claude кладёт предложения в папку версии: work\\proposals\\run-ГГММДД-N.json (формат ontolens-proposals/1). Положите файл туда и откройте версию заново или загрузите его кнопкой.'
            : 'Загрузите файл предложений (формат ontolens-proposals/1). В хранилище предложения читаются из work\\proposals\\ автоматически.'));
      }
      if (!p.run || !t.runs.some((r) => r.run.id === p.run)) p.run = t.runs[0].run.id;
      const run = t.runs.find((r) => r.run.id === p.run);
      const cnt = (r) => { const c = { pending: 0, invalid: 0, accepted: 0, rejected: 0 }; for (const it of r.items) { if (it._status !== 'pending') c[it._status]++; else if (it._errors.length && !waitsDoc(it)) c.invalid++; else c.pending++; } return c; };
      const left = h('div.tw-runs', h('h2', 'Запуски'),
        ...t.runs.map((r) => { const c = cnt(r); return h('button.tw-run', { 'aria-pressed': String(r.run.id === p.run), onclick: () => { p.run = r.run.id; p.sample = null; render(); } },
          h('b', r.run.id), h('span.sub', [r.run.task, r.run.model, r.run.started && r.run.started.slice(0, 16).replace('T', ' ')].filter(Boolean).join(' · ')),
          r.error ? h('span.tw-warnx', r.error) : h('span', `ждут ${c.pending} · принято ${c.accepted} · отклонено ${c.rejected}${c.invalid ? ' · не прошли проверку ' + c.invalid : ''}`)); }),
        h('button.btn', { onclick: () => fileIn.click(), disabled: canEdit() ? null : true }, 'Загрузить файл'), fileIn,
        d.readProposalFiles && d.inVault && d.inVault() ? h('button.btn', { 'data-tip': 'Прочитать work\\proposals\\ заново — после работы Claude', onclick: rereadRuns }, 'Перечитать папку') : null);
      let center;
      if (run.error) center = emptyNote('Файл не прочитан', run.error);
      else if (p.sample) center = samplePanel(run, p.sample);
      else center = runView(run);
      return h('div.tw-split', left, h('div.tw-runview', center));
    }

    function waitsDoc(it) { return it._errors.length > 0 && it._errors.every((e) => e.startsWith('Сначала примите документ') || e.startsWith('Сначала примите схему доменов')); }

    function runView(run) {
      const t = T();
      const p = t.ui.prop;
      const pend = run.items.filter((it) => it._status === 'pending' && !it._errors.length);
      const bad = run.items.filter((it) => it._status === 'pending' && it._errors.length && !waitsDoc(it));
      const wait = run.items.filter((it) => it._status === 'pending' && waitsDoc(it));
      const done = run.items.filter((it) => it._status !== 'pending');
      const groups = new Map();
      for (const it of pend) {
        const k = it.kind === 'definition' ? 'definition|' + it.doc : it.kind + '|' + it.confidence;
        (groups.get(k) || groups.set(k, []).get(k)).push(it);
      }
      const blocks = [];
      for (const [k, items] of [...groups].sort()) {
        const [kind, sub] = k.split('|');
        let head, mass = null;
        if (kind === 'definition') {
          // 3.2.2: сверенные машиной — свёрнуты и подтверждаются одной кнопкой; человеку — только то, что сверка не подтвердила
          const auto = items.filter((it) => it._auto);
          const look = items.filter((it) => !it._auto);
          const noText = look.filter((it) => it._verify && it._verify.code === 'nosource');
          const ss = sampleStatus(run, sub);
          head = `Определения: ${sub} — ${items.length}`;
          const all = run.items.filter((it) => it.kind === 'definition' && foldText(it.doc) === foldText(sub));
          mass = h('div.tw-acts',
            auto.length ? h('button.btn.primary', { disabled: canEdit() ? null : true, 'data-tip': 'Текст, термин и номер пункта совпали с документом. Подтверждается цитата, а не содержание.', onclick: () => confirmQuotes(run, auto) }, `Подтвердить сверенные цитаты (${auto.length})`) : null,
            // текста документа нет — машине сверять нечем: остаётся ручная выборка (ТЗ 3.2 ред. 2)
            noText.length && ss === 'ok' ? h('button.btn.primary', { disabled: canEdit() ? null : true, onclick: () => massAccept(run, noText) }, `Подтвердить по выборке (${noText.length})`) : null,
            noText.length && ss === 'failed' ? h('span.tw-warnx', 'В выборке найдена ошибка — подтверждайте эти цитаты по одной.') : null,
            noText.length && ss !== 'ok' ? h('button.btn', { onclick: () => { p.sample = sub; render(); } }, ss === 'failed' ? 'Открыть выборку' : `Нет текста документа — сверить выборку вручную (${sampleIds(all.map((x) => x.id), run.run.id + sub).length})`) : null);
          const shownLook = p.showAll ? look : look.slice(0, 50);
          blocks.push(h('section.tw-pgroup', h('div.tw-pghead', h('h3', head), mass),
            h('p.sub', auto.length ? `Сверено машиной: ${auto.length}. Ваш взгляд нужен: ${look.length}.` : `Ваш взгляд нужен: ${look.length}.`),
            ...shownLook.map((it) => proposalRow(run, it)),
            look.length > shownLook.length ? h('button.linkbtn', { onclick: () => { p.showAll = true; render(); } }, `Показать все (${look.length})`) : null,
            auto.length ? h('details.tw-auto', h('summary', `Сверены машиной — ${auto.length} (открыть, если хотите посмотреть)`), ...auto.slice(0, 200).map((it) => proposalRow(run, it, true))) : null));
          continue;
        } else {
          head = `${KIND_RU[kind] || kind} · уверенность ${CONF_RU[sub] || sub} — ${items.length}`;
          mass = kind === 'decision' ? h('span.sub', 'Решения принимаются по одному: дескриптор меняет термины понятия.')
            : items.length > 1 ? h('button.btn.primary', { disabled: canEdit() ? null : true, onclick: () => massAccept(run, items) }, `Принять все (${items.length})`) : null;
        }
        const shown = p.showAll ? items : items.slice(0, 50);
        blocks.push(h('section.tw-pgroup', h('div.tw-pghead', h('h3', head), mass), ...shown.map((it) => proposalRow(run, it)),
          items.length > shown.length ? h('button.linkbtn', { onclick: () => { p.showAll = true; render(); } }, `Показать все (${items.length})`) : null));
      }
      const autoAll = pend.filter((it) => it._auto);
      const hasDefs = run.items.some((it) => it.kind === 'definition');
      return h('div',
        h('div.tw-head', h('div', h('h1', run.run.id), h('p.sub', [run.run.task, run.run.model, run.run.note].filter(Boolean).join(' · ') || 'без описания'))),
        hasDefs ? h('p.tw-stage', 'Этот шаг — перенос определений из документов в корпус, не их оценка. Приложение само сверяет каждую цитату с текстом пункта; вам — только то, что сверка не подтвердила. Подсказки по смыслу и коллизии — на шагах «Домены» и «Проверка».') : null,
        autoAll.length ? h('div.tw-acts.tw-autoall', h('button.btn.primary.big', { disabled: canEdit() ? null : true, onclick: () => confirmQuotes(run, autoAll, true) }, `Подтвердить все сверенные цитаты (${autoAll.length}) и перейти к доменам`),
          h('span.sub', `Останется на ваш взгляд: ${pend.filter((it) => it.kind === 'definition' && !it._auto).length}.`)) : null,
        pend.length ? null : emptyNote('Всё разобрано', 'В этом запуске нет предложений, которые ждут решения.'),
        ...blocks,
        wait.length ? h('section.tw-pgroup', h('div.tw-pghead', h('h3', `Ждут приёма ${wait.every((it) => it.kind === 'domain') ? 'схемы доменов' : wait.some((it) => it.kind === 'domain') ? 'документа или схемы доменов' : 'документа'} — ${wait.length}`), h('span.sub', 'Это не ошибка: сначала примите документы или новую схему доменов, затем эти предложения пройдут проверку.')),
          ...wait.slice(0, p.showAll ? wait.length : 50).map((it) => proposalRow(run, it))) : null,
        bad.length ? h('section.tw-pgroup.bad', h('div.tw-pghead', h('h3', `Не прошли проверку — ${bad.length}`), h('span.sub', 'Принять можно только после правки.')), ...bad.slice(0, p.showAll ? bad.length : 50).map((it) => proposalRow(run, it))) : null,
        done.length ? h('details.tw-pgroup', h('summary', `Разобрано — ${done.length}`), ...done.slice(0, 200).map((it) => proposalRow(run, it))) : null);
    }

    function massAccept(run, items) {
      const t = T();
      const ctx = { idx: t.idx, st: t.ctx.state, runId: run.run.id };
      const ok = items.filter((it) => !it._errors.length && it._status === 'pending' && it.kind !== 'decision' && (it.kind !== 'definition' || it._auto || sampleOk(run, it)));
      if (!ok.length) return;
      const edits = [];
      const merges = ok.filter((it) => it.kind === 'merge' || it.kind === 'split' || it.kind === 'scheme');
      if (merges.length && merges.length !== ok.length) { toast('Объединения, разделения и схемы принимаются отдельно от остального.', null, null, true); return; }
      if (merges.length > 1) { for (const it of merges) acceptOne(run, it, true); toast(`Принято: ${merges.length}.`); return; }
      for (const it of ok) {
        edits.push(...applyEdits(it, ctx));
        edits.push({ path: ['proposalStatus', run.run.id, it.id], now: { status: 'accepted', ts: new Date().toISOString(), by: who(), mass: true } });
      }
      act(edits, { action: 'proposal.accept', obj: '', label: `принято разом: ${ok.length} (${KIND_RU[ok[0].kind]})` }, `Принято: ${ok.length}.`);
    }

    /**
     * 3.2.2: подтвердить цитаты, сверенные машиной. В журнал — одна запись с протоколом сверки:
     * сколько сверено, сколько ушло на ручной разбор и почему (это и есть доля ошибок пилота).
     */
    function confirmQuotes(run, items, goNext) {
      const t = T();
      const ok = items.filter((it) => it._auto && !it._errors.length && it._status === 'pending');
      if (!ok.length) return;
      const ctx = { idx: t.idx, st: t.ctx.state, runId: run.run.id };
      const ts = new Date().toISOString();
      const edits = [];
      const docs = new Set(ok.map((it) => it.doc));
      for (const doc of docs) {
        const all = run.items.filter((it) => it.kind === 'definition' && it._status === 'pending' && foldText(it.doc) === foldText(doc));
        const why = {};
        for (const it of all) if (!it._auto) { const k = it._errors.length ? 'invalid' : it._verify && !it._verify.ok ? it._verify.code : 'low'; why[k] = (why[k] || 0) + 1; }
        edits.push({ path: ['samples', sampleKey(run, doc)], now: { machine: 'verify/1', ts, total: all.length, ok: all.filter((it) => it._auto).length, manual: all.length - all.filter((it) => it._auto).length, why, done: true, failed: false } });
      }
      for (const it of ok) {
        edits.push(...applyEdits(it, ctx));
        edits.push({ path: ['proposalStatus', run.run.id, it.id], now: { status: 'accepted', ts, by: who(), mass: true, verified: 'machine' } });
      }
      const left = run.items.filter((it) => it.kind === 'definition' && it._status === 'pending' && !it._auto).length;
      act(edits, { action: 'proposal.accept', obj: '', label: `цитаты подтверждены машинной сверкой: ${ok.length} (${[...docs].join('; ')}); на ручной разбор: ${left}`,
        basis: 'машинная сверка (3.2.2): текст определения дословно в документе, термин перед ним, номер пункта совпал, фраза не обрезана' },
      `Подтверждено цитат: ${ok.length}. На ваш взгляд осталось: ${left}.`);
      if (goNext) { S.view = 'tdom'; render(); }
    }

    function samplePanel(run, doc) {
      const t = T();
      const p = t.ui.prop;
      const key = sampleKey(run, doc);
      const all = run.items.filter((it) => it.kind === 'definition' && foldText(it.doc) === foldText(doc));
      const st = t.ctx.state;
      const s = st.samples[key] || { ids: sampleIds(all.map((x) => x.id), run.run.id + doc), marks: {} };
      const items = s.ids.map((id) => all.find((x) => x.id === id)).filter(Boolean);
      const mark = (it, v) => {
        const marks = { ...s.marks, [it.id]: v };
        const done = items.every((x) => marks[x.id]);
        const failed = Object.values(marks).includes('err');
        act([{ path: ['samples', key], now: { ids: s.ids, marks, done: done && !failed, failed } }], { action: 'sample.mark', obj: '', label: `выборка ${doc}: ${v === 'ok' ? 'верно' : 'ошибка'}` }, false);
      };
      const nDone = items.filter((x) => s.marks[x.id]).length;
      return h('div',
        h('div.tw-head', h('div', h('h1', 'Ручная сверка выборки: ' + doc), h('p.sub', `Текста документа в приложении нет, поэтому машина сверить не может. Откройте документ и проверьте у ${items.length} случайных определений из ${all.length} только одно: такой термин и такой текст действительно стоят в этом пункте. Смысл не оценивается. Если все ${items.length} верны — остальные подтверждаются разом. Проще — привяжите файл текста на шаге «Документы», и сверку сделает машина.`)),
          h('button.btn', { onclick: () => { p.sample = null; render(); } }, '← к запуску')),
        h('p', `Проверено ${nDone} из ${items.length}.`, s.failed ? h('span.tw-warnx', ' Найдена ошибка.') : s.done ? h('span.pill.ok', ' Выборка пройдена') : null),
        ...items.map((it) => h('div.tw-prow', { class: s.marks[it.id] === 'err' ? 'bad' : s.marks[it.id] === 'ok' ? 'done' : '' },
          h('div.tw-psum', h('b', it.term_ru), ` — ${it.def_ru}`, h('div.sub', `${it.doc}${it.clause ? ', п. ' + it.clause : ''}`), it.quote ? h('div.sub', 'Цитата: «' + it.quote + '»') : null),
          h('div.tw-acts', h('button.btn', { 'aria-pressed': String(s.marks[it.id] === 'ok'), disabled: canEdit() ? null : true, onclick: () => mark(it, 'ok') }, 'Верно'),
            h('button.btn', { 'aria-pressed': String(s.marks[it.id] === 'err'), disabled: canEdit() ? null : true, onclick: () => mark(it, 'err') }, 'Ошибка')))),
        s.done ? h('button.btn.primary', { onclick: () => { p.sample = null; render(); } }, 'Готово — к принятию') : null);
    }

    async function rereadRuns() {
      const before = T().runs.reduce((n, r) => n + r.items.length, 0);
      await loadRuns(); await loadTexts(); recompute(); render();
      const after = T().runs.reduce((n, r) => n + r.items.length, 0);
      toast(after > before ? `Новых предложений: ${after - before}.` : 'Новых предложений нет.');
    }

    async function loadProposalFiles(fileList) {
      const t = T();
      const added = [];
      for (const f of [...fileList]) {
        const text = await f.text();
        try {
          const r = parseRunFile(text, f.name);
          if (d.saveProposalFile && await d.saveProposalFile(f.name, text)) { /* записан в work\proposals\ */ }
          else added.push(r);
          if (!t.runs.some((x) => x.run.id === r.run.id)) t.runs.push(r);
          t.ui.prop.run = r.run.id;
        } catch (e) { toast(String(e.message || e), null, null, true); }
      }
      if (added.length) {
        const local = (t.ctx.state.localRuns || []).concat(added.map((r) => ({ run: r.run, items: r.items.map((it) => { const x = { ...it }; for (const k of Object.keys(x)) if (k.startsWith('_')) delete x[k]; return x; }) })));
        t.ctx.state.localRuns = local;
        save();
      }
      recompute(); render();
    }

    // ---------------------------------------------------------------- ДОМЕНЫ
    function domains() {
      const t = T();
      const st = t.ctx.state;
      const ui = t.ui.dom;
      const items = st.scheme.items;
      const cnt = new Map(), unres = [];
      for (const e of t.idx.list) {
        const k = e.assign && e.assign.main || '';
        if (e.assign && e.assign.unresolved) unres.push(e);
        cnt.set(k, (cnt.get(k) || 0) + 1);
      }
      const probs = new Map();
      for (const e of t.idx.list) { const k = e.assign && e.assign.main || ''; probs.set(k, (probs.get(k) || 0) + (t.probs.openByConcept.get(e.id) ? 1 : 0)); }
      if (ui.sel == null) ui.sel = items[0] ? items[0].code : '';
      const node = (x, depth) => h('button.tw-dnode', { 'aria-pressed': String(ui.sel === x.code), style: { paddingLeft: 8 + depth * 16 + 'px' }, onclick: () => { ui.sel = x.code; render(); } },
        h('span', `${x.code}. ${x.title}`), h('span.sub', String(cnt.get(x.code) || 0)));
      const tree = [];
      for (const x of items.filter((y) => !y.parent)) { tree.push(node(x, 0)); for (const c of items.filter((y) => y.parent === x.code)) tree.push(node(c, 1)); }
      const left = h('div.tw-dtree',
        h('div.tw-dmeta', h('b', `Схема, версия ${st.scheme.version}`), h('span.pill', { class: st.scheme.status === 'approved' ? 'ok' : '' }, SCHEME_STATUS[st.scheme.status])),
        ...tree,
        h('button.tw-dnode', { 'aria-pressed': String(ui.sel === ''), onclick: () => { ui.sel = ''; render(); } }, h('span', 'Вне доменов'), h('span.sub', String(cnt.get('') || 0))),
        unres.length ? h('button.tw-dnode.warn', { 'aria-pressed': String(ui.sel === '__unres'), onclick: () => { ui.sel = '__unres'; render(); } }, h('span', 'Уточнить домен'), h('span.sub', String(unres.length))) : null,
        canEdit() ? h('div.tw-acts.col',
          h('button.btn', { onclick: addDomain }, '+ Домен'),
          h('button.btn', { onclick: () => act([{ path: ['scheme', 'status'], now: st.scheme.status === 'approved' ? 'draft' : 'approved' }], { action: 'scheme.edit', obj: 'scheme', label: st.scheme.status === 'approved' ? 'схема снова предварительная' : 'схема утверждена' }, st.scheme.status === 'approved' ? 'Схема снова предварительная.' : 'Схема утверждена.') },
            st.scheme.status === 'approved' ? 'Снять утверждение' : 'Утвердить схему'),
          h('button.btn', { onclick: replaceSchemeDialog, 'data-tip': 'Новая схема из таблицы и таблица соответствия старых доменов новым' }, 'Заменить схему…'),
          h('button.btn', { onclick: () => download(csv([['code', 'title', 'parent'], ...items.map((x) => [x.code, x.title, x.parent || ''])]), `${dateSlug()}-domain-scheme-v${st.scheme.version}.csv`, 'text/csv') }, 'Выгрузить схему (CSV)')) : null);

      let center;
      if (ui.sel === '__unres') center = domainConcepts('Уточнить домен', unres, 'После замены схемы домен этих понятий не определился однозначно.');
      else {
        const x = items.find((y) => y.code === ui.sel);
        const list = t.idx.list.filter((e) => (ui.sel === '' ? !(e.assign && e.assign.main) : e.assign && (e.assign.main === ui.sel || (e.assign.extra || []).includes(ui.sel))));
        center = h('div', x ? domainHead(x) : h('div.tw-head', h('div', h('h1', 'Вне доменов'), h('p.sub', 'Понятия без домена.')),
          h('button.btn.primary.big', { onclick: () => { applyPreset('nodom'); S.view = 'treg'; render(); } }, 'Разложить в реестре')),
          domainConcepts(null, list));
      }
      return h('div.tw-split', left, h('div.tw-runview', center, matrix(cnt, probs)));
    }

    function domainHead(x) {
      const t = T();
      const st = t.ctx.state;
      const i = st.scheme.items.indexOf(x);
      const docSel = h('select', { 'aria-label': 'Профильный документ домена', disabled: canEdit() ? null : true, onchange: (ev) => act([{ path: ['scheme', 'items', String(i), 'profileDoc'], now: ev.target.value || undefined }], { action: 'scheme.edit', obj: 'dom:' + x.code, label: `профильный документ ${x.code}` }, 'Профильный документ сохранён.') },
        h('option', { value: '' }, '— не указан —'), ...t.corpus.documents.map((y) => h('option', { value: y.id, selected: x.profileDoc === y.id ? true : null }, y.code)));
      return h('div',
        h('div.tw-head', h('div', h('h1', `${x.code}. ${x.title}`), h('p.sub', x.parent ? 'Входит в ' + domTitle(x.parent) : 'Домен верхнего уровня')),
          canEdit() ? h('div.tw-acts', h('button.btn', { onclick: () => renameDomain(x, i) }, 'Переименовать'), h('button.btn', { onclick: () => mergeDomain(x) }, 'Объединить с…'), h('button.btn', { onclick: () => removeDomain(x, i) }, 'Удалить')) : null),
        h('label.tw-f.row', 'Профильный документ', docSel, h('span.sub', ' подсказка при выборе дескриптора, приоритета не даёт')));
    }

    function domainConcepts(title, list, note) {
      const t = T();
      const st = t.ctx.state;
      const shown = list.slice(0, 300);
      return h('section', title ? h('div.tw-head', h('div', h('h1', title), note ? h('p.sub', note) : null)) : h('h2', `Понятия: ${list.length}`),
        list.length ? h('table.tbl', h('tbody', ...shown.map((e) => h('tr',
          h('td', h('button.linkbtn', { onclick: () => openConcept(e.id) }, e.display)),
          h('td.sub', e.assign && e.assign.unresolved ? 'было: ' + e.assign.main + (e.assign.candidates && e.assign.candidates.length ? ' → ' + e.assign.candidates.join(' или ') : '') : (e.assign && (e.assign.extra || []).length ? 'доп.: ' + e.assign.extra.join(', ') : '')),
          h('td', h('select', { 'aria-label': 'Домен для ' + e.display, disabled: canEdit() ? null : true, onchange: (ev) => act([{ path: ['assign', e.id], now: ev.target.value ? { main: ev.target.value, extra: (e.assign && e.assign.extra) || [], schemeVersion: st.scheme.version } : undefined }], { action: 'domain.assign', obj: e.id, label: 'домен ' + (ev.target.value || 'снят') }, 'Домен изменён.') },
            h('option', { value: '' }, '— без домена —'), ...st.scheme.items.map((y) => h('option', { value: y.code, selected: e.assign && e.assign.main === y.code && !e.assign.unresolved ? true : null }, `${y.code}. ${y.title}`)))))))) : h('p.sub', 'Понятий нет.'),
        list.length > shown.length ? h('p.sub', `Показаны первые ${shown.length}. Остальные — в реестре с фильтром по домену.`) : null);
    }

    function matrix(cnt, probs) {
      const t = T();
      const st = t.ctx.state;
      const docs = t.corpus.documents.slice().sort((a, b) => a.rank - b.rank);
      if (docs.length > 40) return h('p.sub', 'Таблица «домен × документ» показывается при числе документов до 40.');
      const m = new Map();
      for (const e of t.idx.list) { const k = e.assign && e.assign.main || ''; for (const dd of e.docs) m.set(k + '|' + dd, (m.get(k + '|' + dd) || 0) + 1); }
      const rows = [...st.scheme.items.map((x) => [x.code, x.code]), ['', 'вне']];
      return h('section.tw-matrix', h('h2', 'Домен × документ'), h('p.sub', 'Сколько понятий домена определено в документе. Показывает, какой документ заходит в чужую область.'),
        h('div.tblwrap', h('table.tbl', h('thead', h('tr', h('th', 'Домен'), h('th', 'Понятий'), h('th', 'С проблемами'), ...docs.map((x) => h('th', { 'data-tip': x.title }, x.code)))),
          h('tbody', ...rows.map(([k, l]) => h('tr', h('th', l), h('td.num', String(cnt.get(k) || 0)), h('td.num', String(probs.get(k) || 0)), ...docs.map((x) => { const v = m.get(k + '|' + x.id) || 0; return h('td.num', { class: v ? 'hit' : '' }, v ? String(v) : ''); })))))));
    }

    function addDomain() {
      const t = T();
      const st = t.ctx.state;
      const code = h('input', { type: 'text', 'aria-label': 'Код', placeholder: 'D15' });
      const title = h('input', { type: 'text', 'aria-label': 'Название' });
      const parent = h('select', { 'aria-label': 'Родитель' }, h('option', { value: '' }, '— верхний уровень —'), ...st.scheme.items.filter((x) => !x.parent).map((x) => h('option', { value: x.code }, `${x.code}. ${x.title}`)));
      const err = h('div.tw-errs', { role: 'alert' });
      const close = modal('Новый домен', [h('label.tw-f', 'Код', code), h('label.tw-f', 'Название', title), h('label.tw-f', 'Входит в', parent), err], [h('span'),
        h('button.btn.primary', { onclick: () => {
          const c = code.value.trim(), ti = title.value.trim();
          if (!c || !ti) { err.textContent = 'Нужны код и название.'; return; }
          if (st.scheme.items.some((x) => x.code === c)) { err.textContent = 'Такой код уже есть.'; return; }
          close();
          act([{ path: ['scheme', 'items'], now: [...st.scheme.items, { code: c, title: ti, parent: parent.value }] }], { action: 'scheme.edit', obj: 'dom:' + c, label: `добавлен домен ${c}` }, `Домен ${c} добавлен.`);
          t.ui.dom.sel = c;
        } }, 'Добавить')]);
    }
    function renameDomain(x, i) {
      const inp = h('input', { type: 'text', 'aria-label': 'Название', value: x.title });
      const close = modal('Переименовать домен ' + x.code, [h('label.tw-f', 'Название', inp)], [h('span'), h('button.btn.primary', { onclick: () => {
        if (!inp.value.trim()) return;
        close(); act([{ path: ['scheme', 'items', String(i), 'title'], now: inp.value.trim() }], { action: 'scheme.edit', obj: 'dom:' + x.code, label: `${x.code} переименован` }, 'Переименовано.');
      } }, 'Сохранить')]);
    }
    function mergeDomain(x) {
      const t = T();
      const st = t.ctx.state;
      const sel = h('select', { 'aria-label': 'С каким доменом объединить' }, ...st.scheme.items.filter((y) => y.code !== x.code).map((y) => h('option', { value: y.code }, `${y.code}. ${y.title}`)));
      const close = modal(`Объединить ${x.code} с другим доменом`, [h('p', `Понятия домена ${x.code} перейдут в выбранный домен, ${x.code} будет удалён из схемы.`), h('label.tw-f', 'Перенести в', sel)], [h('span'), h('button.btn.primary', { onclick: () => {
        close();
        const to = sel.value;
        const edits = [];
        for (const [cid, a] of Object.entries(st.assign)) {
          if (!a) continue;
          if (a.main === x.code || (a.extra || []).includes(x.code)) edits.push({ path: ['assign', cid], now: { ...a, main: a.main === x.code ? to : a.main, extra: (a.extra || []).map((y) => (y === x.code ? to : y)).filter((y, k, arr) => y !== (a.main === x.code ? to : a.main) && arr.indexOf(y) === k) } });
        }
        edits.push({ path: ['scheme', 'items'], now: st.scheme.items.filter((y) => y.code !== x.code).map((y) => (y.parent === x.code ? { ...y, parent: to } : y)) });
        act(edits, { action: 'scheme.edit', obj: 'dom:' + to, label: `${x.code} объединён с ${to}` }, `${x.code} объединён с ${to}.`);
        t.ui.dom.sel = to;
      } }, 'Объединить')]);
    }
    function removeDomain(x) {
      const t = T();
      const st = t.ctx.state;
      const n = t.idx.list.filter((e) => e.assign && e.assign.main === x.code).length;
      const close = modal('Удалить домен ' + x.code, [h('p', n ? `${n} понятий перейдут во «Вне доменов». Удаление можно отменить.` : 'В домене нет понятий.')], [h('span'), h('button.btn.primary', { onclick: () => {
        close();
        const edits = [];
        for (const [cid, a] of Object.entries(st.assign)) if (a && a.main === x.code) edits.push({ path: ['assign', cid], now: undefined });
        edits.push({ path: ['scheme', 'items'], now: st.scheme.items.filter((y) => y.code !== x.code).map((y) => (y.parent === x.code ? { ...y, parent: '' } : y)) });
        act(edits, { action: 'scheme.edit', obj: 'dom:' + x.code, label: `удалён домен ${x.code}` }, `Домен ${x.code} удалён.`);
        t.ui.dom.sel = null;
      } }, 'Удалить')]);
    }
    function replaceSchemeDialog() {
      const t = T();
      const st = t.ctx.state;
      const schemeIn = h('input', { type: 'file', accept: '.csv,.tsv', 'aria-label': 'Новая схема (CSV: code; title; parent)' });
      const mapIn = h('input', { type: 'file', accept: '.csv,.tsv', 'aria-label': 'Соответствие (CSV: old; new)' });
      const err = h('div.tw-errs', { role: 'alert' });
      const close = modal('Заменить схему доменов', [
        h('p', `Текущая схема — версия ${st.scheme.version}. Новая станет версией ${st.scheme.version + 1}; прежняя сохранится в истории. Понятия переносятся по таблице соответствия; где перенос неоднозначен — попадут в «Уточнить домен». Решения и история не меняются.`),
        h('label.tw-f', 'Новая схема (CSV: code; title; parent)', schemeIn), h('label.tw-f', 'Соответствие (CSV: old; new; несколько новых — через запятую). Необязательно: совпадающие коды переносятся сами.', mapIn), err],
      [h('span'), h('button.btn.primary', { onclick: async () => {
        if (!schemeIn.files[0]) { err.textContent = 'Выберите файл новой схемы.'; return; }
        const rows = parseCSV(await schemeIn.files[0].text());
        const items = rows.map((r) => ({ code: (r.code || r['код'] || '').trim(), title: (r.title || r['название'] || '').trim(), parent: (r.parent || r['родитель'] || '').trim() })).filter((x) => x.code);
        const errs = checkItem({ kind: 'scheme', items }, { idx: t.idx, st, decided: new Map(), schemeCodes: new Set() });
        if (errs.length) { err.textContent = errs.join(' '); return; }
        const mapping = {};
        if (mapIn.files[0]) for (const r of parseCSV(await mapIn.files[0].text())) { const o = (r.old || r['было'] || '').trim(); const n = (r.new || r['стало'] || '').split(/[,\s]+/).filter(Boolean); if (o) mapping[o] = n.length === 1 ? n[0] : n; }
        close();
        const edits = schemeReplaceEdits(st, items, mapping);
        act(edits, { action: 'scheme.replace', obj: 'scheme', label: `схема заменена: версия ${st.scheme.version + 1}` }, 'Схема заменена.');
        const un = T().idx.list.filter((e) => e.assign && e.assign.unresolved).length;
        if (un) { T().ui.dom.sel = '__unres'; render(); toast(`Схема заменена. Уточнить домен: ${un} понятий.`); }
      } }, 'Заменить')]);
    }

    // ---------------------------------------------------------------- ПРОВЕРКА
    function check() {
      const t = T();
      const c = t.ui.chk;
      let list = t.probs.list.filter((p) => (c.status === 'all' || p.status === c.status) && (!c.code || p.code === c.code) && (!c.sev || p.severity === c.sev)
        && (!c.doc || p.docs.includes(c.doc)) && (!c.domain || p.concepts.some((id) => { const e = t.idx.concepts.get(id); return e && e.assign && e.assign.main === c.domain; })));
      if (!list.some((p) => p.id === c.sel)) c.sel = list[0] ? list[0].id : null;
      const cur = list.find((p) => p.id === c.sel);
      const i = list.indexOf(cur);
      const sel = (key, opts, label) => h('label.tw-f', label, h('select', { 'aria-label': label, onchange: (ev) => { c[key] = ev.target.value; render(); } }, ...opts.map(([v, l]) => h('option', { value: v, selected: c[key] === v ? true : null }, l))));
      const codes = [...new Set(t.probs.list.map((p) => p.code))].sort();
      const parseNeed = t.idx.list.filter((e) => e.defs.length > 1 && new Set(e.defs.map((x) => foldText(x.text.ru))).size > 1);
      const formal = S.cx && S.cx.work ? S.cx.work.formal : {};
      const parsed = parseNeed.filter((e) => e.defs.every((x) => formal[x.id] && formal[x.id].status === 'confirmed')).length;
      const left = h('div.tw-runs',
        h('div.tw-passes', h('div', h('b', 'Быстрый проход: '), '100 % — правила применены ко всем определениям'),
          h('div', h('b', 'Доказательный: '), `${parsed} из ${parseNeed.length} понятий разобраны`, h('button.linkbtn', { onclick: () => { S.view = 'formal'; render(); } }, ' к разбору'))),
        sel('status', [['open', 'открытые'], ['closed', 'закрытые'], ['all', 'все']], 'Статус'),
        sel('sev', [['', 'любая'], ['critical', 'критическая'], ['major', 'существенная'], ['minor', 'незначительная']], 'Тяжесть'),
        sel('code', [['', 'все виды'], ...codes.map((k) => [k, `${k} ${PROBLEM_TITLES[k]}`])], 'Вид'),
        sel('domain', [['', 'все домены'], ...t.ctx.state.scheme.items.map((x) => [x.code, `${x.code}. ${x.title}`])], 'Домен'),
        sel('doc', [['', 'все документы'], ...t.corpus.documents.map((x) => [x.id, x.code])], 'Документ'),
        h('p.sub', `Найдено: ${list.length}`),
        h('div.tw-plistmini', ...list.slice(0, 400).map((p) => h('button.tw-pmini', { 'aria-pressed': String(p.id === c.sel), onclick: () => { c.sel = p.id; render(); } },
          h('span.tw-sev', { class: 'sev-' + p.severity }, SEV_ICON[p.severity]), h('b', p.code), ' ', p.text.slice(0, 70)))),
        list.length > 400 ? h('p.sub', 'Показаны первые 400; уточните фильтр.') : null);
      const center = cur ? h('div',
        h('div.tw-head', h('div', h('h1', `${cur.code} · ${cur.title}`), h('p.sub', `${i + 1} из ${list.length} · ${GROUP_RU[cur.group]}`)),
          h('button.btn.primary.big', { disabled: i < list.length - 1 ? null : true, onclick: () => { c.sel = list[i + 1].id; render(); } }, 'Следующая →')),
        problemItem(cur, true),
        h('div.cx-pair', ...cur.defs.slice(0, 6).map((id) => { const x = t.idx.defs.get(id); if (!x) return null; const doc = t.idx.docs.get(x.doc);
          // различающиеся слова подсвечены относительно соседнего определения пары
          const other = cur.defs.length === 2 ? t.idx.defs.get(cur.defs[cur.defs[0] === id ? 1 : 0]) : null;
          const parts = other && other.text.ru && x.text.ru ? diffWords(x.text.ru, other.text.ru) : null;
          return h('article.cx-def', h('div.cx-src', h('span', h('b', x.docCode), x.clause ? ', п. ' + x.clause : ''), h('span', `· ранг ${doc.rank} · ${STATUSES[doc.status]}`)), h('div', h('b', x.label.ru)),
            h('div.cx-text', ...(parts ? parts.map((pp) => (pp.same ? pp.w : h('mark', pp.w))) : [x.text.ru || h('em.sub', 'нет текста')]))); })),
        cur.defs.length === 2 && ['Д2', 'Д3'].includes(cur.code) ? (() => {
          const [a, b] = cur.defs.map((id) => t.idx.defs.get(id));
          const same = a && b && foldText(a.text.ru) === foldText(b.text.ru);
          return h('p.sub', same ? 'Тексты определений совпадают дословно.' : 'Подсвечены слова, которых нет в другом определении пары.');
        })() : null,
        h('div.tw-acts', ...cur.concepts.map((id) => { const e = t.idx.concepts.get(id); return e ? h('button.btn', { onclick: () => openConcept(id) }, `Открыть «${e.display}»`) : null; })))
        : emptyNote(c.status === 'open' ? 'Открытых проблем нет' : 'Ничего не найдено', c.status === 'open' ? 'Под фильтр не попала ни одна открытая проблема. Коллизии с доказательством — на вкладке «Коллизии».' : 'Измените фильтры.');
      return h('div.tw-split', left, h('div.tw-runview', center));
    }

    // ---------------------------------------------------------------- ИТОГ
    function final() {
      const t = T();
      const meta = { name: d.title ? d.title() : t.corpus.name, version: d.versionName ? d.versionName() : '' };
      const base = `${dateSlug()}-${String(meta.version || t.corpus.name || 'corpus').replace(/^\d{6}-/, '').replace(/[^\w.-]+/g, '_')}`;
      const vol = volume(t.corpus, t.idx, t.pendingDefs);
      const accepted = t.idx.list.filter((e) => e.status === 'accepted').length;
      const inVault = d.inVault && d.inVault();
      const exp = (label, tip, fn) => h('button.btn', { 'data-tip': tip, onclick: fn }, label);
      return page(
        h('div.tw-head', h('div', h('h1', 'Итог'), h('p.sub', inVault ? `Версия ${meta.version}. Работа пишется в её папку work\\.` : 'Корпус открыт вне хранилища: работа хранится в браузере, версии не фиксируются.')),
          inVault ? h('button.btn.primary.big', { disabled: canEdit() ? null : true, onclick: fixVersion }, 'Зафиксировать версию') : h('button.btn.primary.big', { onclick: () => download(glossaryMarkdown(t.idx, t.ctx.state, meta), `${base}-glossary.md`, 'text/markdown') }, 'Выгрузить глоссарий')),
        h('p', `Принятых решений: ${accepted} из ${t.idx.list.length} понятий. Открытых проблем: ${t.probs.stats.open}.`),
        h('section', h('h2', 'Выгрузки'), h('div.tw-acts.wrap',
          exp('Глоссарий (Markdown)', 'По доменам: дескриптор, краткая форма, kk, en, принятое определение, аскрипторы', () => download(glossaryMarkdown(t.idx, t.ctx.state, meta), `${base}-glossary.md`, 'text/markdown')),
          exp('Глоссарий (CSV)', 'Та же таблица для Excel', () => download(csv(glossaryCsvRows(t.idx, t.ctx.state)), `${base}-glossary.csv`, 'text/csv')),
          exp('Отчёт о корпусе', 'Объём, шаги, домены, проблемы, нерешённое', () => download(reportMarkdown(t.corpus, t.idx, t.ctx.state, t.probs, vol, steps(), meta), `${base}-corpus-report.md`, 'text/markdown')),
          exp('Онтология (Turtle)', 'SKOS: дескриптор — prefLabel, аскрипторы — hiddenLabel, домены — коллекции', () => download(glossaryTurtle(t.corpus, t.idx, t.ctx.state), `${base}-glossary.ttl`, 'text/turtle')),
          exp('Журнал (CSV)', 'Все изменения: кто, когда, было, стало', () => download(csv(journalCsvRows(t.ctx.journal)), `${base}-journal.csv`, 'text/csv')),
          inVault ? null : exp('Работа (JSON)', 'Состояние и журнал — чтобы перенести работу в хранилище', () => download(JSON.stringify({ format: 'ontolens-term-export/1', state: t.ctx.state, journal: t.ctx.journal }, null, 1), `${base}-term-work.json`, 'application/json')))),
        h('section', h('h2', 'Журнал'), h('p.sub', `Записей: ${t.ctx.journal.length}. Журнал только дополняется; «вернуть как было» создаёт новую запись.`),
          t.ctx.journal.length ? h('ul.tw-journal', ...t.ctx.journal.slice(-30).reverse().map((r) => journalLine(r))) : null));
    }

    function fixVersion() {
      const inp = h('input', { type: 'text', 'aria-label': 'Что сделано', placeholder: 'например: домены разложены, решения по D13' });
      const err = h('div.tw-errs', { role: 'alert' });
      const close = modal('Зафиксировать версию', [h('p', 'Папка текущей версии будет скопирована в новую версию рядом; работа продолжится в новой, прежняя больше не меняется.'), h('label.tw-f', 'Что сделано (одной строкой, обязательно)', inp), err], [h('span'),
        h('button.btn.primary', { onclick: async () => {
          const note = inp.value.trim();
          if (!note) { err.textContent = 'Нужна заметка: что сделано.'; inp.focus(); return; }
          change(T().ctx, [{ path: ['lastFix'], now: { note, ts: new Date().toISOString(), from: d.versionName ? d.versionName() : '' } }], { action: 'version.fix', obj: 'version', label: 'версия зафиксирована: ' + note, who: who(), basis: note });
          await flush();
          await (async () => { try { await T().store.save(T().ctx.state, T().ctx.journal); } catch (e) { /* ниже покажет ошибку копирования */ } })();
          close();
          try { const name = await d.fixVersion(note); toast(`Версия зафиксирована: ${name}. Работа продолжается в ней.`); }
          catch (e) { toast('Версия не зафиксирована: ' + (e && e.message || e), null, null, true); }
        } }, 'Зафиксировать')]);
      setTimeout(() => inp.focus(), 0);
    }
  }
}
