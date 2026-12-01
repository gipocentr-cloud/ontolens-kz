/**
 * Синтетические корпуса для приёмки 3.2.0 (ТЗ 3.2, раздел 13).
 * synthCorpus(): 6 документов трёх эпох и трёх рангов, 300 определений, заложенные случаи
 *   Д1–Д4, Т1–Т5, О1–О3, О5, 15 понятий с двумя–тремя терминами, 30 контрольных понятий.
 * bigCorpus(): расчётный объём для проверки скорости.
 * Слова-заполнители уникальны и не сокращаются стеммингом друг в друга (оканчиваются на «т»).
 */
const SYL = ['ба', 'ве', 'ги', 'до', 'жу', 'за', 'ки', 'ло', 'му', 'ны', 'по', 'ру', 'са', 'ту', 'фи', 'хо', 'ца', 'че', 'ши', 'эр'];
let n = 0;
function word() {
  let x = n++;
  let w = '';
  for (let i = 0; i < 3; i++) { w += SYL[x % SYL.length]; x = Math.floor(x / SYL.length); }
  return w + 'т';
}
const words = (k) => Array.from({ length: k }, word);
const phrase = (k) => words(k).join(' ');

export function synthCorpus() {
  n = 0;
  const docs = [
    { doc_code: 'Кодекс СК РК', title: 'Кодекс (синтетический)', kind: 'кодекс', status: 'действует', year: '2022', rank: '1', replaces: '' },
    { doc_code: 'ТКН РК 01', title: 'ТКН (синтетический проект)', kind: 'ТКН', status: 'проект', year: '2026', rank: '5', replaces: '' },
    { doc_code: 'СТ РК ISO 1', title: 'Стандарт ISO (синтетический)', kind: 'СТ РК ISO', status: 'действует', year: '2019', rank: '7', replaces: '' },
    { doc_code: 'СН РК 1.01-1998', title: 'Старая норма', kind: 'СН РК', status: 'действует', year: '1998', rank: '5', replaces: '' },
    { doc_code: 'СН РК 1.01-2024', title: 'Новая норма', kind: 'СН РК', status: 'действует', year: '2024', rank: '5', replaces: 'СН РК 1.01-1998' },
    { doc_code: 'СП РК 2.02-2010', title: 'Свод правил', kind: 'СП РК', status: 'действует', year: '2010', rank: '5', replaces: '' },
  ];
  const [K, T, I, O, N, P] = docs.map((d) => d.doc_code);
  const terms = [];
  let cl = 0;
  const row = (doc, term, def, extra = {}) => terms.push({ doc_code: doc, clause: String(++cl), term_ru: term, def_ru: def, ...extra });
  const expect = { 'Д1': [], 'Д2': [], 'Д3': [], 'Д4': [], 'Т0': [], 'Т1': [], 'Т2': [], 'Т3': [], 'Т4': [], 'Т5': [], 'О1': [], 'О2': [], 'О3': [], 'О5': [] };

  for (let i = 0; i < 5; i++) { const t = phrase(2); const d = phrase(7); row(T, t, d); row(P, t, d); expect['Д1'].push(t); }
  for (let i = 0; i < 5; i++) { const t = phrase(2); const w = words(8); row(I, t, w.join(' ')); row(N, t, [...w.slice(0, 7), word()].join(' ')); expect['Д2'].push(t); }
  for (let i = 0; i < 5; i++) { const a = phrase(2), b = phrase(2); const w = words(8); row(K, a, w.join(' ')); row(T, b, [...w.slice(0, 7), word()].join(' ')); expect['Д3'].push(a); }
  for (let i = 0; i < 5; i++) { const t = phrase(2); row(P, t, phrase(6)); row(P, t, phrase(6)); expect['Д4'].push(t); }
  for (let i = 0; i < 3; i++) { const t = phrase(2); row(K, t, phrase(6), { concept: 'omo' + i + 'a' }); row(I, t, phrase(6), { concept: 'omo' + i + 'b' }); expect['Т1'].push(t); }
  for (let i = 0; i < 3; i++) { const a = phrase(2), b = phrase(2); row(K, a, phrase(6), { concept: 'rk' + i }); row(T, b, phrase(6), { concept: 'rk' + i }); expect['Т2'].push(b); expect['Т0'].push(a); }
  for (let i = 0; i < 3; i++) { const t = phrase(2); row(I, t, phrase(6), { term_kk: word() }); row(N, t, phrase(6), { term_kk: word() }); expect['Т3'].push(t); }
  for (let i = 0; i < 3; i++) { const t = 'ЦМК' + 'АБВ'[i]; row(I, t, phrase(6)); row(N, t, phrase(6)); expect['Т4'].push(t); }
  for (let i = 0; i < 3; i++) { const t = phrase(2); row(O, t, phrase(6)); expect['Т5'].push(t); }
  for (let i = 0; i < 3; i++) { const t = phrase(2); row(N, t, ''); expect['О1'].push(t); }
  for (let i = 0; i < 3; i++) { const [a, b] = words(2); row(N, `${a} ${b}`, `${a}а ${b}ом ${phrase(5)}`); expect['О2'].push(`${a} ${b}`); }
  for (let i = 0; i < 3; i++) { const t = phrase(2); row(N, t, 'не ' + phrase(6)); expect['О3'].push(t); }
  for (let i = 0; i < 3; i++) { const t = phrase(2); row(N, t, `${phrase(4)} должен ${phrase(3)}`); expect['О5'].push(t); }
  const multiTerm = [];
  for (let i = 0; i < 15; i++) {
    const k = i < 10 ? 2 : 3;
    const ts = Array.from({ length: k }, () => phrase(2));
    [T, N, P].slice(0, k).forEach((doc, j) => row(doc, ts[j], phrase(6), { concept: 'multi' + i }));
    multiTerm.push({ terms: ts });
    expect['Т0'].push(ts[0]);
  }
  const control = [];
  for (let i = 0; i < 30; i++) { const t = phrase(2); row(K, t, phrase(7)); control.push(t); }
  const fill = [K, T, I, N, P];
  let i = 0;
  while (terms.length < 300) { row(fill[i++ % fill.length], phrase(2), phrase(7)); }
  return { docs, terms, expect, multiTerm, control };
}

/** Расчётный объём: docsN документов, defsN определений, по два определения на понятие. */
export function bigCorpus(docsN = 100, defsN = 10000) {
  let s = 12345;
  const rnd = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s / 4294967296; };
  n = 0;
  const vocab = words(3000);
  const nouns = ['элемент', 'конструкция', 'узел', 'модель', 'система', 'объект', 'данные', 'проект'];
  const docs = Array.from({ length: docsN }, (_, i) => ({ doc_code: `НД-${String(i + 1).padStart(3, '0')}`, title: `Документ ${i + 1}`, kind: i % 3 ? 'СП РК' : 'СН РК',
    status: i % 17 === 0 ? 'заменён' : 'действует', year: String(1990 + (i % 36)), rank: String(5 + (i % 3)), replaces: '' }));
  const terms = [];
  for (let c = 0; c < defsN / 2; c++) {
    const term = `${nouns[c % nouns.length]} ${vocab[c % 3000]} ${vocab[(Math.floor(c / 3000) * 131 + c * 7) % 3000]}`;
    const text = Array.from({ length: 9 }, () => vocab[Math.floor(rnd() * 3000)]).join(' ');
    for (let k = 0; k < 2; k++) {
      const d = docs[Math.floor(rnd() * docsN)].doc_code;
      const tx = k ? text.split(' ').map((w, j) => (j === 3 ? vocab[Math.floor(rnd() * 3000)] : w)).join(' ') : text;
      terms.push({ doc_code: d, clause: `${c}.${k}`, term_ru: term, def_ru: tx });
    }
  }
  return { docs, terms };
}
