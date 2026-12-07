/**
 * Текст документа (ТЗ 3.2, 3.2.1): DOCX → абзацы с автонумерацией Word; разбивка на пункты.
 * PDF разбирается в MCP-сервере (pdf.js), здесь — общий формат результата: строки-абзацы.
 * Работает и в браузере, и в Node (без DOM): XML разбирается регулярными выражениями.
 */
import { unzipSync, strFromU8 } from 'fflate';

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e.toLowerCase()]));
const attr = (xml, tag, name = 'w:val') => { const m = new RegExp(`<${tag}\\b[^>]*\\b${name}="([^"]*)"`).exec(xml); return m ? m[1] : null; };

const RU_LOWER = 'абвгдежзиклмнопрстуфхцчшщэюя';
function fmtNum(n, fmt) {
  switch (fmt) {
    case 'decimal': case 'decimalZero': return fmt === 'decimalZero' && n < 10 ? '0' + n : String(n);
    case 'lowerLetter': return String.fromCharCode(96 + ((n - 1) % 26) + 1);
    case 'upperLetter': return String.fromCharCode(64 + ((n - 1) % 26) + 1);
    case 'russianLower': return RU_LOWER[(n - 1) % RU_LOWER.length];
    case 'russianUpper': return RU_LOWER[(n - 1) % RU_LOWER.length].toUpperCase();
    case 'lowerRoman': return roman(n).toLowerCase();
    case 'upperRoman': return roman(n);
    case 'bullet': return '';
    case 'none': return '';
    default: return String(n);
  }
}
function roman(n) {
  const t = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  let s = '';
  for (const [v, r] of t) while (n >= v) { s += r; n -= v; }
  return s;
}

function parseNumbering(xml) {
  const abs = new Map();
  for (const m of xml.matchAll(/<w:abstractNum\b[^>]*w:abstractNumId="(\d+)"[^>]*>([\s\S]*?)<\/w:abstractNum>/g)) {
    const lv = new Map();
    for (const l of m[2].matchAll(/<w:lvl\b[^>]*w:ilvl="(\d+)"[^>]*>([\s\S]*?)<\/w:lvl>/g)) {
      lv.set(Number(l[1]), { start: Number(attr(l[2], 'w:start') || 1), fmt: attr(l[2], 'w:numFmt') || 'decimal', text: attr(l[2], 'w:lvlText') ?? '' });
    }
    abs.set(m[1], lv);
  }
  const nums = new Map();
  for (const m of xml.matchAll(/<w:num\b[^>]*w:numId="(\d+)"[^>]*>([\s\S]*?)<\/w:num>/g)) {
    const a = attr(m[2], 'w:abstractNumId');
    const over = new Map();
    for (const o of m[2].matchAll(/<w:lvlOverride\b[^>]*w:ilvl="(\d+)"[^>]*>([\s\S]*?)<\/w:lvlOverride>/g)) { const st = attr(o[2], 'w:startOverride'); if (st != null) over.set(Number(o[1]), Number(st)); }
    nums.set(m[1], { abs: a, over });
  }
  return { abs, nums };
}

function parseStyles(xml) {
  const st = new Map();
  for (const m of xml.matchAll(/<w:style\b[^>]*w:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/g)) {
    const numId = attr(m[2], 'w:numId'), ilvl = attr(m[2], 'w:ilvl');
    st.set(m[1], { basedOn: attr(m[2], 'w:basedOn'), numId, ilvl: ilvl != null ? Number(ilvl) : null });
  }
  return st;
}

/**
 * DOCX → массив абзацев (строки). Автонумерация Word выводится, как в документе («3.12», «а)», «1)»).
 * Удалённый текст правок не берётся; поля (instrText) не берутся; содержимое элементов управления — берётся.
 */
export function docxToParagraphs(bytes) {
  const files = unzipSync(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  const get = (n) => (files[n] ? strFromU8(files[n]) : '');
  const doc = get('word/document.xml');
  if (!doc) throw new Error('В файле нет word/document.xml — это не DOCX');
  const num = parseNumbering(get('word/numbering.xml'));
  const styles = parseStyles(get('word/styles.xml'));
  const counters = new Map();
  const styleNum = (id) => { let s = styles.get(id), k = 0; while (s && k++ < 10) { if (s.numId) return s; s = styles.get(s.basedOn); } return null; };
  const out = [];
  const body = doc.replace(/<w:p\b[^>]*\/>/g, '<w:p></w:p>');
  for (const m of body.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)) {
    const p = m[1];
    const pPr = (/<w:pPr>([\s\S]*?)<\/w:pPr>/.exec(p) || [])[1] || '';
    let numId = attr(pPr, 'w:numId'), ilvl = attr(pPr, 'w:ilvl');
    const sid = attr(pPr, 'w:pStyle');
    if (numId == null && sid) { const sn = styleNum(sid); if (sn) { numId = sn.numId; ilvl = sn.ilvl ?? 0; } }
    let prefix = '';
    if (numId && numId !== '0' && num.nums.has(numId)) {
      const n = num.nums.get(numId);
      const lv = num.abs.get(n.abs);
      const L = Number(ilvl || 0);
      if (lv && lv.has(L)) {
        const key = n.abs;
        const c = counters.get(key) || [];
        for (let i = 0; i <= L; i++) if (c[i] == null) c[i] = (n.over.get(i) ?? (lv.get(i) || { start: 1 }).start) - (i === L ? 1 : 0);
        c[L] += 1;
        c.length = L + 1;
        counters.set(key, c);
        prefix = lv.get(L).text.replace(/%(\d)/g, (mm, d) => { const i = Number(d) - 1; const li = lv.get(i) || { fmt: 'decimal' }; return fmtNum(c[i] ?? 1, li.fmt); });
        if (lv.get(L).fmt === 'bullet') prefix = '–';
      }
    }
    let text = '';
    for (const t of p.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:(tab|br|cr)\b[^>]*\/>/g)) text += t[1] != null ? decode(t[1]) : t[2] === 'tab' ? '\t' : '\n';
    // разрыв строки внутри абзаца — отдельная строка (так в нормативах часто идут подряд термины)
    const parts = text.split('\n').map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
    if (!parts.length && !prefix) continue;
    if (!parts.length) parts.push('');
    parts.forEach((x, k) => out.push(k === 0 && prefix ? `${prefix} ${x}`.trim() : x));
  }
  return out;
}

// «3.12 …», «3.12. …», а также коды положений вида «A3G4», «B1P1» (нормы, основанные на результатах)
const CLAUSE = /^(\d+(?:\.\d+)*|[A-ZА-Я]{1,2}\d+(?:[A-ZА-Я]{1,2}\d+)+)(?:\.|\))?(?:\s+\S|$)/;
const SUB = /^([а-яa-z]|\d+)\)\s+\S/i;

/**
 * Абзацы → пункты: {clause, start, end} по номеру в начале абзаца («3.12 …», «3.12. …»).
 * Подпункты «а)», «1)» относятся к текущему пункту.
 */
export function clausesOf(lines) {
  const out = [];
  let cur = null;
  lines.forEach((l, i) => {
    const m = CLAUSE.exec(l);
    if (m && !SUB.test(l)) { if (cur) cur.end = i; cur = { clause: m[1], start: i, end: lines.length }; out.push(cur); }
    else if (cur && isHeading(l)) { cur.end = i; cur = null; } // заголовок раздела, части, приложения закрывает пункт
  });
  return out;
}

// Заголовки: «Раздел A», «Часть D6», «Приложение 1 (обязательное)…», «Глава 3». После слова — номер или буква.
// «Часть цифровой модели…» (термин в глоссарии) заголовком не считается. Предложение с точкой в конце — тоже.
const HEADING = /^(Раздел|Часть|Глава|Приложение|РАЗДЕЛ|ЧАСТЬ|ГЛАВА|ПРИЛОЖЕНИЕ|Section|Part|Annex|Schedule|SECTION|PART|ANNEX|SCHEDULE)\s+([A-ZА-ЯЁ]{0,2}\d+(?:\.\d+)*|[A-ZА-ЯЁ])(?=[\s.:)]|$)/;
const HEAD_ABBR = { раздел: 'разд.', часть: 'ч.', глава: 'гл.', приложение: 'прил.', section: 'sec.', part: 'part', annex: 'annex', schedule: 'sched.' };

export function isHeading(l) { return l.length < 200 && !/[.;]$/.test(l) && HEADING.test(l); }

/** Заголовки: {start, label} — label краткий: «прил. 1», «ч. D6». */
export function headingsOf(lines) {
  const out = [];
  lines.forEach((l, i) => { if (isHeading(l)) { const m = HEADING.exec(l); out.push({ start: i, label: `${HEAD_ABBR[m[1].toLowerCase()]} ${m[2]}`, line: l }); } });
  return out;
}

/** Текст пунктов from…to включительно (по номерам). Без границ — весь текст. */
export function textRange(lines, from, to) {
  if (!from && !to) return lines.join('\n');
  const cl = clausesOf(lines);
  const i = from ? cl.findIndex((c) => c.clause === String(from)) : 0;
  if (i < 0) return null;
  let j = to ? cl.findIndex((c) => c.clause === String(to)) : i;
  if (j < 0) return null;
  if (j < i) j = i;
  const start = from ? cl[i].start : 0;
  const end = cl[j] ? cl[j].end : lines.length;
  return lines.slice(start, end).join('\n');
}

/** Номер пункта, к которому относится абзац с индексом i. */
export function clauseAt(lines, i, cl = clausesOf(lines), hd = null) {
  let c = null;
  for (const x of cl) { if (x.start <= i) c = x; else break; }
  if (c && i < c.end) return c.clause;
  // вне пунктов (заголовок, глоссарий приложения) — ближайший заголовок
  let h = null;
  for (const x of hd || headingsOf(lines)) { if (x.start <= i) h = x; else break; }
  return h ? h.label : '';
}

// ------------------------------------------------------------------ TXT: кодировка
// Старые тексты часто в Windows-1251. UTF-8 (с BOM или без) — как есть; невалидный UTF-8 — Windows-1251.
const CP1251 = 'ЂЃ‚ѓ„…†‡€‰Љ‹ЊЌЋЏђ‘’“”•–—\ufffd™љ›њќћџ\u00a0ЎўЈ¤Ґ¦§Ё©Є«¬\u00ad®Ї°±Ііґµ¶·ё№є»јЅѕї';
export function decodeText(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const start = b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? 3 : 0;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b.subarray(start)); } catch (e) { /* не UTF-8 */ }
  let out = '';
  for (const c of b) out += c < 0x80 ? String.fromCharCode(c) : c < 0xc0 ? CP1251[c - 0x80] : String.fromCharCode(0x410 + c - 0xc0);
  return out;
}

// ------------------------------------------------------------------ Markdown
/**
 * Строки Markdown → строки-абзацы текста: без разметки заголовков (#), жирного и курсива, экранирования (3\.1),
 * маркеров цитаты; строки таблиц — ячейки через « | »; разделители таблиц и блоков кода опускаются.
 * Номера пунктов («3.1», «1)») остаются в начале строки, поэтому пункты распознаются как в DOCX.
 */
export function mdToLines(text) {
  const out = [];
  for (let l of String(text).split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(l)) continue;
    if (/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(l)) continue; // |---|---|
    if (/^\s*([-*_]\s*){3,}$/.test(l)) continue; // ---
    l = l.replace(/^\s{0,3}>\s?/, '').replace(/^\s{0,3}#{1,6}\s+/, '').replace(/\s+#+\s*$/, '');
    if (/^\s*\|.*\|\s*$/.test(l)) l = l.trim().replace(/^\||\|$/g, '').split('|').map((x) => x.trim()).filter(Boolean).join(' | ');
    l = l.replace(/<\/?(span|mark|u|sup|sub|font|a|ins|del|em|strong|b|i|small)\b[^>]*>/gi, '') // встроенный HTML: выделение цветом, подчёркивание
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, (m, a) => (a ? `[ИЗОБРАЖЕНИЕ: ${a}]` : '')) // картинки
      .replace(/\[([^\]]+)\]\([^)\s]*(?:\s+"[^"]*")?\)/g, '$1') // ссылки [текст](адрес)
      .replace(/\[([^\]]+)\]\{[^}]*\}/g, '$1') // pandoc: [текст]{.mark}
      .replace(/\[\^[^\]]+\]/g, '') // сноски [^1]
      .replace(/\\$/, '') // pandoc: жёсткий перенос
      .replace(/\\([\\`*_{}\[\]()#+\-.!|>~<])/g, '$1')
      .replace(/(\*\*|__)(.+?)\1/g, '$2').replace(/(^|[\s(«])[*_]([^*_\s][^*_]*?)[*_](?=[\s.,;:)»]|$)/g, '$1$2')
      .replace(/<br\s*\/?>/gi, ' ').replace(/\s+/g, ' ').trim();
    if (l) out.push(l);
  }
  return out;
}
