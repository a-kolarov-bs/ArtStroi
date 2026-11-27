// Meta description of Drive projects without a text (src/data/meta-description.mjs).
// Their title and place are both the Drive folder name, so any fallback built
// from the name breaks one of the two check-seo rules: it repeats the title,
// or (cut short) it matches a sibling folder. These tests run the same rules
// as scripts/check-seo.mjs over the real folder names and the edge cases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectMetaDescription } from '../src/data/meta-description.mjs';
import { folderTitle } from '../scripts/sync-drive.mjs';

const COMPANY = 'АРТСТРОЙ ООД';
const CATEGORIES = ['Жилищни сгради', 'Хотели и туризъм', 'Обществени сгради', 'Инфраструктура', 'Паркове и детски площадки'];

// The folder names in Drive on 27.11.2026, as they are (spaces, commas).
const REAL = [
  'София, Бояна',
  'София,Овча Купел,Община - Средец строй',
  'София, Младост',
  'Старосел,Хотел 2',
  'София, Малинова Долина',
  'София, ДГ Славия',
  'София, Буземска 10',
  'Смолян Невяста',
  'София,Овча Купел, Маестро Кънев',
  'София,Овча Купел, Бързарица ',
  'София, Овча Купел, Кукуряк',
  'София,Симеоновско Шосе 19,2',
  'София, Овча Купел, Ливада',
  'София, Симеоновско Шосе 21',
  'София, Овча Купел 2 - АБ Кълекшън',
];

// The same rules as scripts/check-seo.mjs (written again here on purpose, so
// a change in the module cannot also change the check).
const words = (s) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
function sharedRun(a, b, n = 4) {
  const wa = words(a);
  const set = new Set();
  for (let i = 0; i + n <= wa.length; i++) set.add(wa.slice(i, i + n).join(' '));
  const wb = words(b);
  for (let i = 0; i + n <= wb.length; i++) {
    const g = wb.slice(i, i + n).join(' ');
    if (set.has(g)) return g;
  }
  return null;
}
const DANGLING = new Set(['на', 'в', 'във', 'и', 'с', 'със', 'от', 'по', 'за', 'до', 'към', 'при', 'а']);

/** A Drive project from a folder without opisanie.txt, as sync-drive.mjs writes it. */
const driveProject = (name, id, category, extra = {}) => {
  const t = folderTitle(name);
  return { id, fromDrive: true, title: t, location: t, description: null, client: null, scope: null, category, ...extra };
};
/** The page <title> of such a project ([slug].astro: the place is in the title already). */
const pageTitle = (p) => `${p.title} — ${COMPANY}`;

/** Every check-seo problem across the pages, as readable lines. */
function seoProblems(projects) {
  const problems = [];
  const seen = new Map();
  for (const p of projects) {
    const title = pageTitle(p);
    const desc = projectMetaDescription(p, title, { company: COMPANY });
    const at = `${p.id} „${p.title}“: ${desc}`;
    if (seen.has(desc)) problems.push(`same description as ${seen.get(desc)} — ${at}`);
    else seen.set(desc, p.id);
    if (desc.length > 160) problems.push(`${desc.length} chars — ${at}`);
    const shared = sharedRun(title, desc);
    if (shared) problems.push(`repeats the title „${shared}“ — ${at}`);
    for (const tok of desc.match(/(\S+)…/g)?.map((m) => m.slice(0, -1)) ?? [])
      if (/^[\p{Ll}.-]{1,4}\.?$/u.test(tok) && (tok.endsWith('.') || DANGLING.has(tok))) problems.push(`cut after „${tok}“ — ${at}`);
    // A name word in the text (not a preposition, not from the category or the client) means the
    // text was built from the folder name: the class that broke the build (0b2a107, 2a28619).
    for (const w of new Set(words(p.title)))
      if (w.length > 2 && !DANGLING.has(w) && words(desc).includes(w) && !words(`${p.category} ${p.client ?? ''} ${COMPANY}`).includes(w))
        problems.push(`takes „${w}“ from the folder name — ${at}`);
  }
  return problems;
}

test('the 15 real folders, all in one category: every check-seo rule holds', () => {
  for (const category of CATEGORIES) {
    const ps = REAL.map((name, i) => driveProject(name, 56 + i, category));
    assert.deepEqual(seoProblems(ps), [], category);
  }
});

test('the 15 real folders in mixed categories, ids 56–70', () => {
  const ps = REAL.map((name, i) => driveProject(name, 56 + i, CATEGORIES[i % CATEGORIES.length]));
  assert.deepEqual(seoProblems(ps), []);
});

test('the text names the category and the number the page shows (Проект № 058)', () => {
  const p = driveProject('София, Бояна', 58, 'Жилищни сгради');
  assert.equal(
    projectMetaDescription(p, pageTitle(p), { company: COMPANY }),
    'Жилищни сгради, проект № 058. Снимки от обекта и от хода на строителството. Изпълнител: АРТСТРОЙ ООД.',
  );
});

test('two folders with the same name in different categories (and in the same one)', () => {
  const ps = [
    driveProject('София, Овча Купел', 60, 'Жилищни сгради'),
    driveProject('София, Овча Купел', 61, 'Обществени сгради'),
    driveProject('София,Овча Купел', 62, 'Обществени сгради'),
  ];
  assert.deepEqual(seoProblems(ps), []);
});

test('a one-word name, a very long name, and a name that is a category plus the same words', () => {
  const ps = [
    driveProject('Смолян', 63, 'Инфраструктура'),
    driveProject(
      'София, Овча Купел, жилищна сграда с подземен паркинг, магазини и офиси на партера, ул. Монтевидео 21, бл. 5, вх. А и Б, етап втори, разширение и благоустройство на прилежащия терен',
      64,
      'Жилищни сгради',
    ),
    driveProject('Жилищни сгради, проект 065', 65, 'Жилищни сгради'),
    driveProject('Жилищни сгради, проект № 066, снимки от обекта и от хода', 66, 'Жилищни сгради'),
  ];
  // The last two names copy the fallback words on purpose; only the
  // title rule and uniqueness apply to them, not „no words from the name“.
  assert.deepEqual(seoProblems(ps.slice(0, 2)), []);
  for (const p of ps.slice(2)) {
    const title = pageTitle(p);
    const desc = projectMetaDescription(p, title, { company: COMPANY });
    assert.equal(sharedRun(title, desc), null, desc);
  }
});

test('a Drive project with a client: the number still tells it apart from one with the same client', () => {
  const ps = [
    driveProject('Смолян, Детска площадка 1', 67, 'Паркове и детски площадки', { client: 'Община Смолян' }),
    driveProject('Смолян, Детска площадка 2', 68, 'Паркове и детски площадки', { client: 'Община Смолян' }),
  ];
  assert.deepEqual(seoProblems(ps), []);
});

test('a Drive project with a text or a scope keeps them; an old-site page keeps its bare category', () => {
  const withText = driveProject('Смолян, Невяста', 69, 'Жилищни сгради', { description: 'Груб строеж и фасада на жилищна сграда с 12 апартамента.' });
  assert.match(projectMetaDescription(withText, pageTitle(withText), { company: COMPANY }), /^Груб строеж и фасада/);
  const withScope = driveProject('Смолян, Невяста', 70, 'Жилищни сгради', { scope: 'груб строеж, покрив' });
  assert.match(projectMetaDescription(withScope, pageTitle(withScope), { company: COMPANY }), /^Дейности: груб строеж, покрив\./);
  // detska-ploshtadka-gr-aytos as published (old site, no text, no scope).
  const legacy = { id: 41, title: 'Детска площадка, гр. Айтос', location: 'гр. Айтос', description: null, client: 'Община Айтос', scope: null, category: 'Паркове и детски площадки' };
  assert.equal(
    projectMetaDescription(legacy, `${legacy.title} — ${COMPANY}`, { company: COMPANY }),
    'Паркове и детски площадки. Възложител: Община Айтос. Изпълнител: АРТСТРОЙ ООД.',
  );
});
