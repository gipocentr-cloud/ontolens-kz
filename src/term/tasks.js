/**
 * Очередь задач для Claude (3.2.4).
 *
 * Как это работает:
 *  1. Кнопка в OntoLens пишет файл задачи в папку версии: work\tasks\task-ГГММДД-ЧЧММСС-<вид>.json (статус queued).
 *  2. В Claude Desktop (расширение OntoLens) человек пишет «работай». Claude вызывает list_tasks, затем по каждой задаче
 *     take_task (статус taken) → делает работу инструментами OntoLens → complete_task (done / failed, запуск, итог).
 *  3. Приложение перечитывает папку и показывает статус; предложения Claude разбирает редактор, как и раньше.
 * Очередь — обычные файлы в хранилище: её видит и приложение, и сервер, она переживает перезапуски. Сетевого канала
 * для постановки задач нет — поставить задачу может только тот, кто может писать в папку хранилища.
 * Задел: поле runner («desktop») — для будущего исполнителя без человека (например, Claude Code по расписанию).
 */
export const TASK_FORMAT = 'ontolens-task/1';
export const TASK_DIR = 'tasks';               // внутри work\
export const TASK_KINDS = {
  documents: 'Добавить документы и извлечь определения',
  merge: 'Разобрать синонимы и сокращения',
  domains: 'Распределить понятия по доменам',
  decisions: 'Предложить решения по понятиям',
  kk: 'Предложить казахские дескрипторы',
};
export const TASK_STATUS = { queued: 'в очереди', taken: 'Claude выполняет', done: 'выполнено', failed: 'не выполнено' };
export const OPEN = new Set(['queued', 'taken']);
/** Взятая, но не завершённая задача считается брошенной (чат закрыли) через столько часов — её можно взять снова. */
export const STALE_HOURS = 2;

const pad = (n) => String(n).padStart(2, '0');
export const TASK_ID_RE = /^task-\d{6}-\d{6}-[a-z]+(-\d+)?$/;

/** Новая задача. now — Date (для тестов). */
export function makeTask({ corpus, kind, instruction, by = 'редактор', now = new Date() }) {
  if (!TASK_KINDS[kind]) throw new Error('неизвестный вид задачи: ' + kind);
  const d = now;
  const id = `task-${String(d.getFullYear()).slice(2)}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${kind}`;
  return { format: TASK_FORMAT, id, corpus, kind, title: TASK_KINDS[kind], instruction, by, runner: 'desktop', status: 'queued', created: d.toISOString() };
}

/** Разобрать файл задачи; null — не задача. */
export function parseTask(text) {
  try {
    const t = JSON.parse(text);
    if (!t || t.format !== TASK_FORMAT || !TASK_ID_RE.test(t.id || '') || !TASK_KINDS[t.kind]) return null;
    if (!TASK_STATUS[t.status]) t.status = 'queued';
    return t;
  } catch (e) { return null; }
}

/** Брошена ли взятая задача (взята больше STALE_HOURS назад и не завершена). */
export function isStale(t, now = Date.now()) {
  return t.status === 'taken' && t.taken && now - Date.parse(t.taken) > STALE_HOURS * 3600e3;
}

/** Открытая задача того же вида для корпуса — чтобы не ставить дважды. */
export function openTaskOf(tasks, kind) {
  return tasks.filter((t) => t.kind === kind && OPEN.has(t.status) && !isStale(t)).sort((a, b) => a.created.localeCompare(b.created))[0] || null;
}

/** Строка статуса для человека. */
export function statusLine(t) {
  const hm = (iso) => { if (!iso) return ''; const d = new Date(iso); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  if (t.status === 'queued') return `в очереди с ${hm(t.created)} — напишите «работай» в Claude Desktop`;
  if (t.status === 'taken') return isStale(t) ? `взята в ${hm(t.taken)} и не завершена — скажите Claude «работай» ещё раз` : `Claude выполняет с ${hm(t.taken)}`;
  if (t.status === 'done') return `выполнено в ${hm(t.finished)}${t.run_id ? ` (запуск ${t.run_id})` : ''}${t.summary ? ': ' + t.summary : ''}`;
  return `не выполнено${t.summary ? ': ' + t.summary : ''}`;
}

/** Короткая инструкция «Как это работает» — одна на приложение, сервер и файл-инструкцию. */
export const HOW_IT_WORKS = [
  'Кнопка «Поставить в очередь Claude» записывает задачу в папку версии (work\\tasks). Приложение и Claude видят одну и ту же очередь.',
  'В Claude Desktop с расширением OntoLens напишите одно слово: «работай». Claude возьмёт все задачи из очереди, выполнит по порядку и отчитается.',
  'Лампочка: зелёная — Claude Desktop с расширением открыт и видит корпус; жёлтая — не видит корпус (не та папка в настройках расширения); серая — Claude Desktop закрыт.',
  'Когда задача «выполнено», откройте «Предложения»: всё, что сделал Claude, — предложения, принимаете вы.',
];
