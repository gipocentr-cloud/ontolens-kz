/**
 * Каталог проблем 3.2 (ТЗ 3.2, раздел 6; изменение № 2): дубли Д1–Д4, замечания к термину Т0–Т5,
 * замечания к определению О1–О3, О5 — находит приложение по правилам; остальное (Т6, О4, О6, О7)
 * приходит как отметка модели, принятая человеком (state.flags).
 */
import { foldText, termKey, contentStems, wordDiff, words, stem } from '../corpus/normalize.js';

export const PROBLEM_TITLES = {
  'Д1': 'Повтор определения в нескольких документах',
  'Д2': 'Определения одного термина различаются редакционно',
  'Д3': 'Разные термины, близкие определения — возможно, одно понятие',
  'Д4': 'Понятие определено дважды в одном документе',
  'Т0': 'Несколько терминов — дескриптор не выбран',
  'Т1': 'Один термин у разных понятий',
  'Т2': 'Термин расходится с термином документа высшего ранга',
  'Т3': 'Термины на казахском или английском расходятся',
  'Т4': 'Сокращение без расшифровки или с разной расшифровкой',
  'Т5': 'Термин есть только в заменённых или отменённых документах',
  'Т6': 'Термин построен неудачно (калька, длина, оценочное слово)',
  'О1': 'Определения нет или оно повторяет термин',
  'О2': 'Определение через сам термин (круг)',
  'О3': 'Определение через отрицание',
  'О4': 'Род не назван или слишком широк',
  'О5': 'В определении есть требование',
  'О6': 'Опора на термин, не определённый в корпусе',
  'О7': 'В одном определении два понятия',
  'K1': 'Определения одного термина расходятся по существу',
  'K8': 'Новая редакция документа изменила определение',
};
export const GROUP_RU = { 'Д': 'Дубли', 'Т': 'Термин', 'О': 'Определение', 'K': 'Расхождения' };
export const SEVERITY = { critical: 'критическая', major: 'существенная', minor: 'незначительная' };
export const SEV_ORDER = { critical: 0, major: 1, minor: 2 };
const MAJOR = new Set(['Т1', 'Т2', 'О2']);
/** Проблемы, которые закрывает принятое решение по понятию. */
const CLOSED_BY_DECISION = new Set(['K1', 'K8', 'Д1', 'Д2', 'Д4', 'Т0', 'Т2', 'Т3', 'Т4', 'Т5', 'Т6', 'О1', 'О2', 'О3', 'О4', 'О5', 'О6', 'О7']);

const LIVE = (doc) => doc && doc.status !== 'replaced' && doc.status !== 'cancelled';
const isAbbr = (t) => /^[A-ZА-ЯЁӘҒҚҢӨҰҮҺІ0-9][A-ZА-ЯЁӘҒҚҢӨҰҮҺІ0-9\-]{1,9}$/.test(String(t).trim());
// \b в JS не работает с кириллицей — граница слова через просмотр назад
const NEG = /^\s*(не|ни)\s|(?<![а-яёa-z])не\s+(являющ|относящ)/i;
const REQ = /(^|[^а-яё])(долж(ен|на|но|ны)|не допускается|запрещается|следует|необходимо|обязан[аоы]?)([^а-яё]|$)/i;

/**
 * @param corpus  рабочий корпус
 * @param idx     указатель (build.js)
 * @param st      состояние
 * @param opts    {lexThreshold: 0.35, dupThreshold: 0.6}
 * @returns {list, byConcept: Map(id → [problem]), open, stats}
 */
export function findProblems(corpus, idx, st, opts = {}) {
  const lex = opts.lexThreshold ?? 0.35;
  const dup = opts.dupThreshold ?? 0.6;
  const out = [];
  const add = (code, p) => {
    const sev = p.severity || (MAJOR.has(code) ? 'major' : 'minor');
    out.push({ code, title: PROBLEM_TITLES[code], severity: sev, group: code[0], concepts: [], defs: [], docs: [], ...p });
  };
  const docOf = (id) => idx.docs.get(id);

  for (const e of idx.list) {
    const defs = e.defs;
    // ---------------- Д1, Д2, Д4
    const byTerm = new Map();
    for (const d of defs) (byTerm.get(termKey(d.label.ru)) || byTerm.set(termKey(d.label.ru), []).get(termKey(d.label.ru))).push(d);
    for (const [k, ds] of byTerm) {
      if (ds.length < 2) continue;
      const seen = new Set();
      for (let i = 0; i < ds.length; i++) for (let j = i + 1; j < ds.length; j++) {
        const a = ds[i], b = ds[j];
        if (a.doc === b.doc) continue;
        const fa = foldText(a.text.ru), fb = foldText(b.text.ru);
        if (!fa || !fb) continue;
        if (fa === fb) {
          const id = `Д1:${e.id}:${k}`;
          if (!seen.has(id)) { seen.add(id); add('Д1', { id, concepts: [e.id], defs: ds.filter((x) => foldText(x.text.ru) === fa).map((x) => x.id), docs: [...new Set(ds.map((x) => x.doc))], text: `«${a.label.ru}»: одинаковый текст в ${ds.filter((x) => foldText(x.text.ru) === fa).length} документах. Повтор можно заменить ссылкой.` }); }
        } else {
          const w = wordDiff(a.text.ru, b.text.ru);
          if (w < lex) add('Д2', { id: `Д2:${a.id}:${b.id}`, concepts: [e.id], defs: [a.id, b.id], docs: [a.doc, b.doc], text: `«${a.label.ru}»: тексты в ${a.docCode} и ${b.docCode} различаются на ${Math.round(w * 100)} % значимых слов — редакционно.` });
          else {
            // по существу (выше порога K1-lex ТЗ 3.1): новая редакция (K8) или расхождение (K1)
            const da = docOf(a.doc), db = docOf(b.doc);
            const repl = (x, y) => x && y && x.replaces && foldText(x.replaces) === foldText(y.code);
            const [nw, old] = repl(da, db) ? [a, b] : repl(db, da) ? [b, a] : [null, null];
            if (nw) add('K8', { id: `K8:${a.id}:${b.id}`, concepts: [e.id], defs: [old.id, nw.id], docs: [old.doc, nw.doc],
              text: `«${a.label.ru}»: ${nw.docCode} заменяет ${old.docCode} и определяет термин иначе (различие ${Math.round(w * 100)} % значимых слов). Проверьте, что изменение намеренное.` });
            else {
              const live = LIVE(da) && LIVE(db);
              const top = live && Math.min(da.rank, db.rank) <= 4;
              add('K1', { id: `K1:${a.id}:${b.id}`, concepts: [e.id], defs: [a.id, b.id], docs: [a.doc, b.doc], severity: top ? 'critical' : live ? 'major' : 'minor',
                text: `«${a.label.ru}»: определения в ${a.docCode}${da && da.year ? ' (' + da.year + ')' : ''} и ${b.docCode}${db && db.year ? ' (' + db.year + ')' : ''} различаются на ${Math.round(w * 100)} % значимых слов — по существу.${live ? '' : ' Один из документов заменён или отменён.'} Нужно решение: какое определение принять.` });
            }
          }
        }
      }
    }
    const byDoc = new Map();
    for (const d of defs) (byDoc.get(d.doc) || byDoc.set(d.doc, []).get(d.doc)).push(d);
    for (const [doc, ds] of byDoc) if (ds.length > 1) add('Д4', { id: `Д4:${e.id}:${doc}`, concepts: [e.id], defs: ds.map((x) => x.id), docs: [doc], text: `В ${ds[0].docCode} понятие определено ${ds.length} раза: ${ds.map((x) => 'п. ' + (x.clause || '—') + ' «' + x.label.ru + '»').join(', ')}.` });

    // ---------------- Т0, Т2, Т5
    if (e.terms.length > 1) {
      add('Т0', { id: `Т0:${e.id}`, concepts: [e.id], defs: defs.map((d) => d.id), docs: e.docs, text: `Термины: ${e.terms.map((t) => '«' + t.text + '»').join(', ')}. Нужно выбрать дескриптор.` });
      const best = Math.min(...e.terms.map((t) => t.bestRank));
      const top = e.terms.find((t) => t.bestRank === best);
      if (best < 99) for (const t of e.terms) {
        if (t === top || t.bestRank <= best) continue;
        const topDoc = top.docs.map(docOf).filter(LIVE).sort((a, b) => a.rank - b.rank)[0];
        add('Т2', { id: `Т2:${e.id}:${t.key}`, concepts: [e.id], defs: t.defs, docs: t.docs, severity: topDoc && topDoc.rank <= 4 ? 'critical' : 'major',
          text: `«${t.text}» (${t.docs.map((x) => docOf(x).code).join(', ')}) расходится с «${top.text}» в ${topDoc ? topDoc.code + ', ранг ' + topDoc.rank : 'документе высшего ранга'}.` });
      }
    }
    for (const t of e.terms) {
      if (t.docs.every((x) => !LIVE(docOf(x)))) add('Т5', { id: `Т5:${e.id}:${t.key}`, concepts: [e.id], defs: t.defs, docs: t.docs, text: `«${t.text}» встречается только в заменённых или отменённых документах: ${t.docs.map((x) => docOf(x).code).join(', ')}.` });
    }
    // ---------------- Т3
    const kk = new Set(defs.map((d) => foldText(d.label.kk)).filter(Boolean));
    const en = new Set(defs.map((d) => foldText(d.label.en)).filter(Boolean));
    if (kk.size > 1 || en.size > 1) add('Т3', { id: `Т3:${e.id}`, concepts: [e.id], defs: defs.map((d) => d.id), docs: e.docs,
      text: [kk.size > 1 ? `казахский: ${[...new Set(defs.map((d) => d.label.kk).filter(Boolean))].join(' / ')}` : '', en.size > 1 ? `английский: ${[...new Set(defs.map((d) => d.label.en).filter(Boolean))].join(' / ')}` : ''].filter(Boolean).join('; ') });
    // ---------------- Т4
    for (const t of e.terms) {
      if (!isAbbr(t.text)) continue;
      const ds = t.defs.map((id) => idx.defs.get(id));
      const empty = ds.filter((d) => !foldText(d.text.ru));
      let differ = false;
      for (let i = 1; i < ds.length; i++) if (ds[i].text.ru && ds[0].text.ru && wordDiff(ds[0].text.ru, ds[i].text.ru) >= lex) differ = true;
      const expand = ds.map((d) => termKey(String(d.text.ru || '').replace(/[.;]\s*$/, ''))).find((k) => k && idx.byTermKey.has(k) && !idx.byTermKey.get(k).has(e.id));
      if (expand && !empty.length && !differ) {
        const other = idx.concepts.get([...idx.byTermKey.get(expand)][0]);
        add('Т4', { id: `Т4:${e.id}:${t.key}:short`, concepts: [e.id, other.id], defs: t.defs, docs: t.docs,
          text: `«${t.text}» определено как отдельное понятие, а это краткая форма термина «${other.display}». Объедините понятия; сокращение укажите как краткую форму дескриптора.` });
      }
      if (empty.length || differ) add('Т4', { id: `Т4:${e.id}:${t.key}`, concepts: [e.id], defs: t.defs, docs: t.docs, text: empty.length ? `«${t.text}»: расшифровки нет в ${empty.map((d) => d.docCode).join(', ')}.` : `«${t.text}» расшифровано по-разному в ${ds.map((d) => d.docCode).join(', ')}.` });
    }
    // ---------------- О1, О2, О3, О5
    for (const d of defs) {
      const ft = foldText(d.text.ru);
      if (!ft || ft === foldText(d.label.ru)) { add('О1', { id: `О1:${d.id}`, concepts: [e.id], defs: [d.id], docs: [d.doc], text: `${d.docCode}${d.clause ? ', п. ' + d.clause : ''}: ${ft ? 'определение повторяет термин' : 'определения нет'}.` }); continue; }
      const ts = words(d.label.ru).map(stem).filter(Boolean);
      const xs = words(d.text.ru).map(stem);
      if (ts.length) {
        let hit = false;
        for (let i = 0; i + ts.length <= xs.length && !hit; i++) if (ts.every((s, k) => xs[i + k] === s)) hit = true;
        if (hit) add('О2', { id: `О2:${d.id}`, concepts: [e.id], defs: [d.id], docs: [d.doc], text: `${d.docCode}${d.clause ? ', п. ' + d.clause : ''}: в определении «${d.label.ru}» употреблён сам термин.` });
      }
      if (NEG.test(d.text.ru)) add('О3', { id: `О3:${d.id}`, concepts: [e.id], defs: [d.id], docs: [d.doc], text: `${d.docCode}${d.clause ? ', п. ' + d.clause : ''}: определение построено через отрицание.` });
      const m = REQ.exec(d.text.ru);
      if (m) add('О5', { id: `О5:${d.id}`, concepts: [e.id], defs: [d.id], docs: [d.doc], text: `${d.docCode}${d.clause ? ', п. ' + d.clause : ''}: в определении требование («${m[2]}»).` });
    }
  }

  // ---------------- Т1: один термин у разных понятий
  for (const [k, set] of idx.byTermKey) {
    if (set.size < 2) continue;
    const ids = [...set];
    const any = idx.concepts.get(ids[0]).terms.find((t) => t.key === k);
    add('Т1', { id: `Т1:${k}`, concepts: ids, defs: ids.flatMap((id) => idx.concepts.get(id).terms.filter((t) => t.key === k).flatMap((t) => t.defs)), docs: [],
      text: `«${any ? any.text : k}» обозначает ${ids.length} понятия: ${ids.map((id) => '«' + idx.concepts.get(id).display + '»').join(', ')}.` });
  }

  // ---------------- Д3: разные понятия, близкие определения (поиск по индексу основ)
  const stemsOf = new Map();
  const inv = new Map();
  for (const d of corpus.definitions) {
    const s = [...new Set(contentStems(d.text.ru).filter((x) => x.length > 2))];
    if (s.length < 4) continue;
    stemsOf.set(d.id, s);
    for (const x of s) (inv.get(x) || inv.set(x, []).get(x)).push(d.id);
  }
  const limit = Math.max(30, Math.round(corpus.definitions.length * 0.05));
  const pairs = new Map();
  for (const [id, s] of stemsOf) {
    const cnt = new Map();
    for (const x of s) { const lst = inv.get(x); if (lst.length > limit) continue; for (const o of lst) if (o > id) cnt.set(o, (cnt.get(o) || 0) + 1); }
    const a = idx.defs.get(id);
    for (const [o, n] of cnt) {
      const so = stemsOf.get(o);
      const sim = n / (s.length + so.length - n);
      if (sim < dup) continue;
      const b = idx.defs.get(o);
      if (a.concept === b.concept) continue;
      const key = [a.concept, b.concept].sort().join('|');
      const prev = pairs.get(key);
      if (!prev || prev.sim < sim) pairs.set(key, { sim, a, b });
    }
  }
  for (const [key, { sim, a, b }] of pairs) {
    const [c1, c2] = key.split('|');
    add('Д3', { id: `Д3:${key}`, concepts: [c1, c2], defs: [a.id, b.id], docs: [a.doc, b.doc], sim,
      text: `«${a.label.ru}» (${a.docCode}) и «${b.label.ru}» (${b.docCode}): совпадает ${Math.round(sim * 100)} % значимых слов определений. Сравните различающиеся слова: одно это понятие или разные.` });
  }

  // ---------------- отметки модели, принятые человеком
  for (const [id, f] of Object.entries(st.flags || {})) {
    if (!PROBLEM_TITLES[f.code]) continue;
    const c = idx.concepts.get(f.concept);
    if (!c) continue;
    add(f.code, { id: 'M:' + id, concepts: [c.id], defs: f.def ? [f.def] : [], docs: f.def && idx.defs.get(f.def) ? [idx.defs.get(f.def).doc] : [],
      text: (f.quote ? `«${f.quote}». ` : '') + (f.note || ''), byModel: true });
  }

  // ---------------- статус: закрыта решением или вручную
  for (const p of out) {
    const man = st.problemsClosed[p.id];
    if (man) { p.status = 'closed'; p.closedBy = 'manual'; p.closedNote = man.note; continue; }
    if (p.concepts.length === 1 && CLOSED_BY_DECISION.has(p.code)) {
      const e = idx.concepts.get(p.concepts[0]);
      if (e && e.status === 'accepted') { p.status = 'closed'; p.closedBy = 'decision'; continue; }
    }
    p.status = 'open';
  }
  out.sort((a, b) => (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1) || SEV_ORDER[a.severity] - SEV_ORDER[b.severity] || a.code.localeCompare(b.code) || a.id.localeCompare(b.id));

  const byConcept = new Map();
  for (const p of out) for (const c of p.concepts) (byConcept.get(c) || byConcept.set(c, []).get(c)).push(p);
  const open = out.filter((p) => p.status === 'open');
  const openByConcept = new Map();
  for (const p of open) for (const c of p.concepts) openByConcept.set(c, (openByConcept.get(c) || 0) + 1);
  const byCode = {};
  for (const p of open) byCode[p.code] = (byCode[p.code] || 0) + 1;
  return { list: out, byConcept, open, openByConcept, stats: { open: open.length, critical: open.filter((p) => p.severity === 'critical').length, byCode, closed: out.length - open.length } };
}

/** Худшая открытая проблема понятия — для значка в реестре. */
export function worstOf(problems) {
  const o = (problems || []).filter((p) => p.status === 'open');
  if (!o.length) return null;
  return o.slice().sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity])[0].severity;
}
