// Meta description for a project page. Plain JS so node:test can load it
// (tests/meta-description.test.mjs); src/data/meta.ts adds the types and the
// company name.
//
// Rule (checked on every page by scripts/check-seo.mjs): the description
// never repeats a run of 4+ words from the page title and no two pages share
// one. Google already shows the title above it, so the description spends its
// ~155 characters on what the title does not say: what was done, for whom, by whom.
//
// Formula: „<project text without the title words>. Възложител: X. Изпълнител: АРТСТРОЙ ООД.“
// When the project text has nothing new, the scope of works takes its place.
// With neither, an old-site page keeps the category it was published with;
// a Drive project gets the category and the project number: nothing from the
// folder name, which is the title.

export const META_MAX = 155;

/**
 * Lowercase words, punctuation and quotes dropped.
 * @param {string} s
 * @returns {string[]}
 */
export function words(s) {
  return s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** @param {string[]} ws */
function grams(ws, n = 4) {
  /** @type {Set<string>} */
  const out = new Set();
  for (let i = 0; i + n <= ws.length; i++) out.add(ws.slice(i, i + n).join(' '));
  return out;
}

/**
 * True when `text` contains a run of `n` words that also appears in `title`.
 * @param {string} text
 * @param {string} title
 */
export function repeatsTitle(text, title, n = 4) {
  const t = grams(words(title), n);
  for (const g of grams(words(text), n)) if (t.has(g)) return true;
  return false;
}

// Short lowercase tokens ending in a dot are abbreviations („гр.“, „с.“, „кв.“, „м.“, „ж.к.“).
/** @param {string} tok */
const isAbbr = (tok) => /^[\p{Ll}.-]{1,4}\.$/u.test(tok) || /^(№|бл\.|ап\.)$/u.test(tok);
const DANGLING = new Set(['на', 'в', 'във', 'и', 'с', 'със', 'от', 'по', 'за', 'до', 'към', 'при', 'а', '–', '-', '№']);

/**
 * Splits into sentences on „. “ unless the dot ends an abbreviation.
 * @param {string} text
 */
function sentences(text) {
  const toks = text.replace(/\s+/g, ' ').trim().split(' ');
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  let cur = [];
  toks.forEach((tok, i) => {
    cur.push(tok);
    const next = toks[i + 1];
    if (/[.!?]$/.test(tok) && !isAbbr(tok) && next && /^[\p{Lu}„"(]/u.test(next)) {
      out.push(cur.join(' '));
      cur = [];
    }
  });
  if (cur.length) out.push(cur.join(' '));
  return out;
}

/** @param {string} s */
const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);
/** @param {string} s */
const endSentence = (s) => s.replace(/[\s,;:–-]+$/, '').replace(/([^.!?…])$/, '$1.');

/** @param {string} s */
const startsDangling = (s) => DANGLING.has(words(s)[0] ?? '');

/**
 * Drops the title words (4+) from the start of a sentence; null if what is left
 * is too short or starts with a preposition („На един етаж.“).
 * @param {string} sentence
 * @param {string} title
 * @returns {string | null}
 */
function withoutTitlePrefix(sentence, title) {
  const tw = words(title);
  const toks = sentence.split(' ');
  let matched = 0;
  let cut = 0;
  for (let i = 0; i < toks.length && matched < tw.length; i++) {
    const tokWords = words(toks[i]);
    if (tokWords.length === 0) { cut = i + 1; continue; }
    if (tokWords.every((w, k) => tw[matched + k] === w)) {
      matched += tokWords.length;
      cut = i + 1;
    } else break;
  }
  if (matched < 4) return sentence;
  const rest = toks.slice(cut).join(' ').replace(/^[\s,;:–-]+/, '');
  return words(rest).length >= 3 && !startsDangling(rest) ? capitalize(rest) : null;
}

/**
 * Keeps the part of a sentence before the first 4-word run shared with the
 * title („… видеонаблюдение на Спортен комплекс Горна Малина“ → „… видеонаблюдение…“);
 * null when fewer than 4 words come before it.
 * @param {string} sentence
 * @param {string} title
 * @returns {string | null}
 */
function beforeTitleRun(sentence, title) {
  const t = grams(words(title));
  const toks = sentence.split(' ');
  /** @type {{ w: string; tok: number }[]} */
  const flat = [];
  toks.forEach((tok, i) => words(tok).forEach((w) => flat.push({ w, tok: i })));
  for (let i = 0; i + 4 <= flat.length; i++) {
    if (!t.has(flat.slice(i, i + 4).map((x) => x.w).join(' '))) continue;
    const keep = toks.slice(0, flat[i].tok);
    while (keep.length && DANGLING.has(words(keep[keep.length - 1]).join(' '))) keep.pop();
    const text = keep.join(' ').replace(/[\s,;:–-]+$/, '');
    return words(text).length >= 4 ? `${text}…` : null;
  }
  return sentence;
}

/**
 * Cuts to `max` characters at a sentence end, else at a word, never after an abbreviation or a preposition.
 * @param {string} text
 * @param {number} max
 */
export function cut(text, max) {
  if (text.length <= max) return text;
  const s = sentences(text);
  let acc = '';
  for (const x of s) {
    const next = acc ? `${acc} ${x}` : x;
    if (next.length > max) break;
    acc = next;
  }
  if (acc.length >= max * 0.6) return acc;
  const toks = text.slice(0, max - 1).split(' ');
  toks.pop(); // the last token may be cut mid-word
  while (toks.length) {
    const last = toks[toks.length - 1].replace(/[,;:]+$/, '');
    if (isAbbr(last) || DANGLING.has(last.toLowerCase()) || last === '') toks.pop();
    else break;
  }
  return toks.join(' ').replace(/[\s,;:.–-]+$/, '') + '…';
}

/**
 * Last resort for a Drive project with neither a text nor a scope of works
 * (a folder with photos only). Its title and place are the folder name,
 * so any wording built from the name either repeats the title or, cut
 * short, matches a sibling folder („София, Овча Купел, …“). Nothing here
 * comes from the name: the project number makes it unique, the category
 * says what kind of work it is. The number is the one the page shows
 * („Проект № 058“). Should a folder name itself hold these words, a shorter
 * wording takes over; check-seo still guards the build.
 * @param {{ id: number; category: string }} p
 * @param {string} title
 */
export function numberedFallback(p, title) {
  const no = `проект № ${String(p.id).padStart(3, '0')}`;
  const photos = 'Снимки от обекта и от хода на строителството.';
  const options = [`${p.category}, ${no}. ${photos}`, `${capitalize(no)}. ${photos}`, `${p.category}, ${no}.`, `${capitalize(no)}.`];
  return options.find((text) => !repeatsTitle(text, title)) ?? options[options.length - 1];
}

/**
 * @typedef {object} MetaProject
 * @property {number} id
 * @property {boolean} [fromDrive]
 * @property {string | null} description
 * @property {string | null} client
 * @property {string | null} scope
 * @property {string | null} location
 * @property {string} category
 */

/**
 * The check-seo rules for one description (scripts/check-seo.mjs has its own
 * copy on purpose): fits `max`, no 4-word run from the title, a cut („…“) not
 * right after an abbreviation or a preposition.
 * @param {string} text
 * @param {string} title
 * @param {number} max
 */
export function descriptionOk(text, title, max) {
  if (text.length > max || repeatsTitle(text, title)) return false;
  for (const m of text.match(/(\S+)…/g) ?? []) {
    const tok = m.slice(0, -1);
    if (/^[\p{Ll}.-]{1,4}\.?$/u.test(tok) && (tok.endsWith('.') || DANGLING.has(tok))) return false;
  }
  return true;
}

/**
 * number: adds „Проект № NNN.“ at the end, for a page whose plain
 * description an earlier page already has (project-seo.mjs).
 * A description that would still break a check-seo rule (a client name too
 * long to fit, a cut after „гр.“) falls back to the number and the company,
 * so text from Drive can never stop the build.
 * @param {MetaProject} p
 * @param {string} title the page <title>
 * @param {{ company: string; max?: number; number?: boolean }} opts
 */
export function projectMetaDescription(p, title, { company, max = META_MAX, number = false }) {
  const no = `Проект № ${String(p.id).padStart(3, '0')}.`;
  const text = describe(p, title, company, max, number ? ` ${no}` : '');
  return descriptionOk(text, title, max) ? text : `${no} Изпълнител: ${company}.`;
}

/**
 * @param {MetaProject} p
 * @param {string} title
 * @param {string} company
 * @param {number} max
 * @param {string} suffix goes after the company
 */
function describe(p, title, company, max, suffix) {
  /** @type {string[]} */
  const tail = [];
  const client = p.client?.trim();
  // The client is left out when the title already names it („Рентгенов кабинет МБАЛ …“).
  if (client && !/^частно лице$/i.test(client) && !repeatsTitle(client, title, 3))
    tail.push(`Възложител: ${client}.`);
  tail.push(`Изпълнител: ${company}.${suffix}`);
  let tailText = tail.join(' ');

  /** @type {string[]} */
  const kept = [];
  for (const s of sentences(p.description ?? '')) {
    let x = withoutTitlePrefix(s, title);
    if (x && repeatsTitle(x, title)) x = beforeTitleRun(x, title);
    if (x && !repeatsTitle(x, title)) kept.push(endSentence(x));
    if (x?.endsWith('…')) break; // the rest of the text follows a cut
  }
  // Fallbacks when the project text only repeats the title.
  const scope = p.scope ? `Дейности: ${p.scope.replace(/[\s,]+$/, '')}.` : '';
  // The 55 old-site pages keep the bare category they were published with
  // (their client or place tells them apart; the set never changes). A Drive
  // page is told apart by its number, since the build runs on new folders daily.
  const lead = kept.join(' ')
    || (scope && !repeatsTitle(scope, title) ? scope : '')
    || (p.fromDrive ? numberedFallback(p, title) : `${p.category}.`);

  // The place goes in when it says more than the title and still fits whole.
  const place = p.location?.trim();
  if (place && words(place).some((w) => !words(title).includes(w))) {
    const withPlace = `Място: ${endSentence(place)} ${tailText}`;
    if (lead.length + 1 + withPlace.length <= max && !repeatsTitle(withPlace, title)) tailText = withPlace;
  }
  return `${cut(lead, max - tailText.length - 1)} ${tailText}`;
}
