/**
 * Машинная сверка извлечённого определения с текстом источника (3.2.2).
 * Заменяет ручную выборочную проверку: то, что эксперт сверял глазами, проверяется по тексту.
 *
 * Сверено, если все четыре условия выполнены:
 *  1) текст определения дословно есть в тексте документа (с точностью до регистра, ё/е, кавычек, пробелов,
 *     разметки Markdown и служебных комментариев <!-- … --> конвертера);
 *  2) термин стоит перед этим текстом, не дальше 250 знаков (между ними — английский эквивалент, тире, двоеточие),
 *     и начинает статью: перед ним номер пункта, конец предыдущей фразы или маркер списка
 *     (так «срок службы» не засчитается внутри «расчётный срок службы»);
 *  3) ближайший номер пункта перед термином — тот, что указан в предложении; номер пункта — в начале строки
 *     или после конца фразы, ссылки вида «см. 2.1.10» не считаются
 *     (для перечня терминов внутри пункта без своих номеров — номер этого пункта);
 *  4) определение кончается концом фразы (. ; ) ! ? …) — не обрезано на середине.
 * Не проверяется: верно ли выбраны границы определения, если модель сознательно взяла первую фразу пункта
 * (такие случаи модель отмечает в note), и смысл — это не задача сверки цитаты.
 */
import { foldText } from '../corpus/normalize.js';

/** Фрагмент (определение, термин) → та же нормализация, что у текста источника. */
export const normQuote = (s) => foldText(String(s || '').replace(/<!--[\s\S]*?-->/g, ' ').replace(/[*#_|>\\]/g, ' '));
const norm = normQuote;

/**
 * Строки источника → {text, starts}: нормализованный текст для сверки и позиции начал строк
 * (номер пункта в начале строки — заголовок статьи, а не ссылка «см. 2.1.10» внутри текста).
 */
export function sourceIndex(lines) {
  const raw = (Array.isArray(lines) ? lines.join('\n') : String(lines || '')).replace(/<!--[\s\S]*?-->/g, ' ');
  const parts = [], starts = new Set();
  let pos = 0;
  for (const l of raw.split(/\r?\n/)) {
    const n = norm(l);
    if (!n) continue;
    starts.add(pos);
    parts.push(n);
    pos += n.length + 1;
  }
  return { text: parts.join(' '), starts };
}
/** Строки источника → нормализованный текст (для проверки «текст определения есть в документе»). */
export const sourceText = (lines) => sourceIndex(lines).text;

const TERM_GAP = 250;
const BACK = 20000;

export const VERIFY_RU = {
  nosource: 'нет текста документа — сверить нечем',
  empty: 'пустой термин или определение',
  notext: 'текста определения нет в документе',
  noterm: 'термин не стоит перед текстом определения',
  clause: 'номер пункта не совпал',
  cut: 'определение обрезано (нет конца фразы)',
};

/**
 * @param it   предложение вида definition: {term_ru, def_ru, clause}
 * @param src  результат sourceIndex() (лучше) или sourceText(), или null
 * @returns {ok: boolean, code: ''|ключ VERIFY_RU, found?: номер пункта, найденный перед термином}
 */
export function verifyDefinition(it, src) {
  if (!src) return { ok: false, code: 'nosource' };
  const text = typeof src === 'string' ? src : src.text;
  const starts = typeof src === 'string' ? null : src.starts;
  if (!text) return { ok: false, code: 'nosource' };
  // начало статьи: начало строки или конец предыдущей фразы (но не «см. 2.1.10», «п. 3.4», «табл. 5»)
  const headAt = (i) => {
    if (i <= 0 || (starts && starts.has(i))) return true;
    const pre = text.slice(Math.max(0, i - 12), i).replace(/\s+$/, '');
    return /[.;:]$/.test(pre) && !/(?:^|[^a-zа-я])(?:см|п|пп|рис|табл|разд|прил|ф|ч|ст|т|н)\.$/.test(pre);
  };
  const def = norm(it.def_ru), term = norm(it.term_ru), clause = norm(it.clause).replace(/\.$/, '');
  if (!def || !term) return { ok: false, code: 'empty' };
  const pos = [];
  for (let i = text.indexOf(def); i >= 0; i = text.indexOf(def, i + 1)) pos.push(i);
  if (!pos.length) return { ok: false, code: 'notext' };
  let res = { ok: false, code: 'noterm' };
  for (const p of pos) {
    const from = Math.max(0, p - TERM_GAP - term.length);
    const tp = text.lastIndexOf(term, p - 1);
    if (tp < from) continue;
    // термин начинает статью: перед ним номер пункта, конец предыдущей фразы, маркер списка или начало текста
    const lead = text.slice(Math.max(0, tp - 12), tp).replace(/[\s\-–—•·]+$/, '');
    if (lead && !/[\d.;:]$/.test(lead) && !(starts && starts.has(tp))) { res = { ok: false, code: 'noterm' }; continue; }
    if (!clause) { res = { ok: true, code: '' }; break; }
    const dotted = clause.includes('.');
    const re = dotted ? /(^|[^\d.])(\d+(?:\.\d+)+)\.?(?=\s+[a-zа-я]|\s*$)/g : /(^|[^\d.a-zа-я])([a-zа-я]{0,2}\d+(?:[a-zа-я]{1,2}\d+)*)\.?(?=\s|$)/gi;
    const off = dotted ? Math.max(0, tp - BACK) : Math.max(0, tp - 80);
    const win = text.slice(off, tp);
    let last = '';
    for (const m of win.matchAll(re)) { const at = off + m.index + m[1].length; if (dotted ? headAt(at) : true) last = m[2]; }
    if (last === clause) { res = { ok: true, code: '' }; break; }
    res = { ok: false, code: 'clause', found: last };
  }
  if (res.ok && !/[.;)!?…]$/.test(String(it.def_ru).trim())) return { ok: false, code: 'cut' };
  return res;
}
