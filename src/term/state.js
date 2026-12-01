/**
 * Состояние терминологической работы (ТЗ 3.2, разделы 7, 9) и журнал.
 *
 * Все изменения проходят через change(): набор правок вида {path, was, now} записывается
 * в журнал одной записью; «вернуть как было» — новая запись с обратными правками.
 * Журнал только дополняется.
 */

/** Начальная схема доменов: приложение А ТЗ 3.2 (ред. 2) с изменением № 1 (D05). */
export const DEFAULT_SCHEME = [
  ['D01', 'Архитектура зданий и сооружений'],
  ['D02', 'Строительные материалы и изделия'],
  ['D03', 'Строительная механика и расчёт конструкций'],
  ['D04', 'Строительные конструкции (железобетонные, металлические, деревянные, каменные)'],
  ['D05', 'Инженерная геология, геотехника'],
  ['D06', 'Инженерная геодезия'],
  ['D07', 'Сейсмостойкое строительство'],
  ['D08', 'Технология строительного производства'],
  ['D09', 'Организация и управление строительством'],
  ['D10', 'Инженерные системы зданий (отопление, вентиляция, водоснабжение, электроснабжение)'],
  ['D11', 'Экономика строительства и сметное дело'],
  ['D12', 'Безопасность и охрана труда в строительстве'],
  ['D13', 'Информационное моделирование в строительстве'],
  ['D14', 'Градостроительство и планировка территорий'],
  ['D99', 'Общие и правовые понятия (участники, документы, процедуры)'],
].map(([code, title]) => ({ code, title, parent: '' }));

export function emptyState() {
  return {
    format: 'ontolens-term-work/1',
    scheme: { version: 1, status: 'draft', items: DEFAULT_SCHEME.map((x) => ({ ...x })) },
    schemeHistory: [],
    assign: {},          // conceptId → {main, extra:[], schemeVersion}
    docs: {},            // docId → {confirmed, noModel}
    decisions: {},       // conceptId → решение
    overrides: {},       // defId → conceptId (объединение и разделение понятий)
    conceptNames: {},    // conceptId → название понятия, созданного разделением
    added: { defs: {}, docs: {} },   // определения и документы, принятые из предложений
    flags: {},           // проблемы, отмеченные моделью и принятые человеком: id → {code, concept, def, quote, note}
    proposalStatus: {},  // runId → {itemId → {status: accepted|rejected, reason, ts, by}}
    samples: {},         // runId|docCode → {ids, marks:{id: ok|err}}
    problemsClosed: {},  // problemId → {note, by, ts}
    savedFilters: [],
  };
}

/** Привести загруженное состояние к текущей схеме (новые поля — по умолчанию). */
export function normalizeState(s) {
  const e = emptyState();
  if (!s || typeof s !== 'object') return e;
  const out = { ...e, ...s };
  out.scheme = s.scheme && Array.isArray(s.scheme.items) ? s.scheme : e.scheme;
  out.added = { defs: {}, docs: {}, ...(s.added || {}) };
  for (const k of ['assign', 'docs', 'decisions', 'overrides', 'conceptNames', 'flags', 'proposalStatus', 'samples', 'problemsClosed']) out[k] = s[k] || {};
  out.schemeHistory = s.schemeHistory || [];
  out.savedFilters = s.savedFilters || [];
  return out;
}

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

export function getPath(obj, path) {
  let cur = obj;
  for (const p of path) { if (cur == null) return undefined; cur = cur[p]; }
  return cur;
}

export function setPath(obj, path, value) {
  let cur = obj;
  for (const p of path.slice(0, -1)) { if (cur[p] == null || typeof cur[p] !== 'object') cur[p] = {}; cur = cur[p]; }
  const last = path[path.length - 1];
  if (value === undefined) delete cur[last]; else cur[last] = clone(value);
}

let seq = 0;
const newId = () => Date.now().toString(36) + '-' + (++seq).toString(36);

/**
 * Применить набор правок и записать его в журнал.
 * @param ctx {state, journal}
 * @param edits [{path, now}] — was берётся из текущего состояния
 * @param meta {action, obj, label, basis, who, revertOf}
 */
export function change(ctx, edits, meta) {
  const changes = [];
  for (const e of edits) {
    const was = clone(getPath(ctx.state, e.path));
    const now = clone(e.now);
    if (JSON.stringify(was) === JSON.stringify(now)) continue;
    setPath(ctx.state, e.path, now);
    changes.push({ path: e.path, was, now });
  }
  if (!changes.length) return null;
  const rec = { id: newId(), ts: new Date().toISOString(), who: meta.who || '', action: meta.action || 'edit',
    obj: meta.obj || '', label: meta.label || '', basis: meta.basis || '', changes };
  if (meta.revertOf) rec.revertOf = meta.revertOf;
  ctx.journal.push(rec);
  return rec;
}

/** «Вернуть как было»: обратные правки записи журнала — новой записью. */
export function revert(ctx, recId, who) {
  const rec = ctx.journal.find((r) => r.id === recId);
  if (!rec) return null;
  const edits = rec.changes.slice().reverse().map((c) => ({ path: c.path, now: c.was }));
  return change(ctx, edits, { action: 'revert', obj: rec.obj, label: 'Возврат: ' + (rec.label || rec.action), who, revertOf: rec.id });
}

/** Записи журнала, касающиеся объекта (понятия, домена, документа). */
export function historyOf(journal, obj) {
  return journal.filter((r) => r.obj === obj || (Array.isArray(r.objs) && r.objs.includes(obj))).slice().reverse();
}

export const ACTION_RU = {
  'doc.confirm': 'документ подтверждён', 'doc.edit': 'реквизиты документа', 'doc.noModel': 'отметка «не отправлять в модель»',
  'domain.assign': 'домен понятия', 'scheme.edit': 'схема доменов', 'scheme.replace': 'замена схемы доменов',
  'concept.merge': 'объединение понятий', 'concept.split': 'разделение понятия',
  'decision.edit': 'решение (черновик)', 'decision.status': 'статус решения', 'decision.accept': 'решение принято',
  'proposal.accept': 'предложение принято', 'proposal.reject': 'предложение отклонено', 'sample.mark': 'выборочная проверка',
  'problem.close': 'проблема закрыта', 'version.fix': 'версия зафиксирована', 'problem.reopen': 'проблема открыта снова', revert: 'возврат', edit: 'правка',
};
