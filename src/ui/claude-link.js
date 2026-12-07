/**
 * Кнопка «Отправить в Claude» с лампочкой связи (3.2.3).
 *
 * Лампочка — связь с расширением OntoLens в Claude Desktop. MCP-сервер расширения, пока Claude Desktop открыт,
 * слушает только 127.0.0.1:47616 и отвечает на /ontolens/hello (версия; есть ли открытый корпус в хранилище).
 * Сервер ничего не принимает от страницы: связь только показывает, готов ли Claude работать с этим корпусом.
 *
 * Нажатие открывает новый чат Claude Desktop по ссылке claude://claude.ai/new?q=… с уже вписанным запросом.
 * Отправляет его сам человек (Enter в окне Claude): Claude Desktop не даёт странице отправлять сообщения без человека.
 * Запрос заодно кладётся в буфер обмена — запасной путь, если ссылка claude:// не открылась.
 */
export const LINK_PORT = 47616;
const HELLO = `http://127.0.0.1:${LINK_PORT}/ontolens/hello`;
export const POLL_MS = 8000;

/** Состояние связи: wait — ещё не проверяли; up — сервер отвечает и видит корпус; nocorpus — отвечает, корпуса нет; down — не отвечает. */
export const LINK = { state: 'wait', version: '', corpus: '', checked: 0 };

export const LAMP_TEXT = {
  wait: 'Проверяю связь с Claude…',
  up: 'Связь с Claude есть: расширение OntoLens в Claude Desktop видит этот корпус.',
  nocorpus: 'Claude Desktop с расширением OntoLens открыт, но не видит этот корпус: в настройках расширения укажите папку хранилища, где лежит корпус.',
  down: 'Нет связи с Claude: Claude Desktop закрыт или расширение OntoLens не установлено (нужна версия 3.2.3 и новее). Кнопка всё равно откроет Claude Desktop.',
};

/** Ссылка на новый чат Claude Desktop с вписанным запросом (не длиннее ~14 000 знаков — так обрезает сам Claude). */
export function claudeLink(prompt) {
  return 'claude://claude.ai/new?q=' + encodeURIComponent(String(prompt || '').slice(0, 14000));
}

/** Разобрать ответ /ontolens/hello в состояние лампочки. */
export function lampState(resp) {
  if (!resp || resp.ok !== true || resp.name !== 'ontolens-mcp') return 'down';
  return resp.corpus === 'missing' ? 'nocorpus' : 'up';
}

let timer = null, idle = 0;
let corpusRef = () => '';

async function probe() {
  const ref = corpusRef();
  let st = 'down', ver = '';
  try {
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const to = setTimeout(() => ctl && ctl.abort(), 1500);
    const r = await fetch(HELLO + (ref ? '?corpus=' + encodeURIComponent(ref) : ''), { cache: 'no-store', signal: ctl ? ctl.signal : undefined });
    clearTimeout(to);
    const j = await r.json();
    st = lampState(j); ver = j.version || '';
  } catch (e) { st = 'down'; }
  LINK.state = st; LINK.version = ver; LINK.corpus = ref; LINK.checked = Date.now();
  paint();
  for (const fn of ticks) { try { await fn(); } catch (e) { /* следующий опрос */ } }
}

const ticks = new Set();
/** Вызывать fn при каждом опросе лампочки (3.2.4: перечитать очередь задач). */
export function onTick(fn) { ticks.add(fn); return () => ticks.delete(fn); }

/** Лампочка отдельно (для строки статуса задачи); подсказку ставит ближайший .cl-ask. */
export function lampEl(h, ref) {
  watch(ref);
  return h('span', { class: 'cl-lamp ' + LINK.state, 'aria-hidden': 'true' });
}

/** Перекрасить все лампочки на странице без перерисовки экрана. */
function paint() {
  if (typeof document === 'undefined') return;
  const lamps = document.querySelectorAll('.cl-lamp');
  if (!lamps.length && timer) { clearInterval(timer); timer = null; return; }   // кнопок больше нет — не опрашиваем
  for (const l of lamps) {
    l.className = 'cl-lamp ' + LINK.state;
    const b = l.closest('.cl-ask');
    if (b) b.setAttribute('data-tip', LAMP_TEXT[LINK.state] + (LINK.version ? ` (сервер ${LINK.version})` : ''));
  }
}

function watch(ref) {
  corpusRef = ref || corpusRef;
  if (!timer && typeof window !== 'undefined' && !window.__clFocus) { window.__clFocus = true; window.addEventListener('focus', () => { if (timer) probe(); }); }   // вернулись из Claude Desktop — проверить сразу
  if (!timer) { timer = setInterval(() => { if (LINK.state !== 'down' || ++idle % 2 === 0) probe(); }, POLL_MS); }   // без связи — реже (раз в 16 с)
  if (Date.now() - LINK.checked > 2000) setTimeout(probe, 0); else setTimeout(paint, 0);
}

/**
 * Кнопка с лампочкой. deps: { h, toast, corpusRef() }.
 * opts.primary — главная кнопка; opts.label — надпись.
 */
export function askClaudeButton(deps, prompt, opts = {}) {
  const { h, toast } = deps;
  watch(deps.corpusRef);
  const send = async () => {
    let copied = false;
    try { await navigator.clipboard.writeText(prompt); copied = true; } catch (e) { /* буфер недоступен — не страшно */ }
    const a = document.createElement('a');
    a.href = claudeLink(prompt); a.rel = 'noopener'; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
    const tail = copied ? ' Если Claude не открылся — вставьте запрос из буфера обмена (Ctrl+V).' : '';
    toast(LINK.state === 'down'
      ? 'Открываю Claude Desktop с запросом. Связи с расширением OntoLens сейчас нет — проверьте, что оно включено. Отправьте запрос клавишей Enter.' + tail
      : 'Запрос открыт в новом чате Claude Desktop — отправьте его клавишей Enter.' + tail);
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(prompt); toast('Запрос скопирован. Вставьте его в чат Claude Desktop.'); }
    catch (e) { toast('Буфер обмена недоступен: выделите текст запроса и нажмите Ctrl+C.'); }
  };
  return h('span.cl-wrap',
    h('button.btn.cl-ask' + (opts.primary ? '.primary' : ''), { onclick: send, 'data-tip': LAMP_TEXT[LINK.state], 'aria-label': (opts.label || 'Отправить в Claude') + '. ' + LAMP_TEXT[LINK.state] },
      h('span', { class: 'cl-lamp ' + LINK.state, 'aria-hidden': 'true' }), ' ', opts.label || 'Отправить в Claude'),
    h('button.linkbtn.cl-copy', { onclick: copy, 'data-tip': 'Запасной путь: скопировать текст запроса и вставить в Claude вручную' }, 'скопировать'));
}
