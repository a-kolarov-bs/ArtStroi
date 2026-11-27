// <title> and meta description of project pages (src/data/project-seo.mjs).
// check-seo stops the build when two pages share either one, and Drive
// projects are published without review, so a twin must never reach it.
// Matrix: every field check-seo wants unique (title, description) × every
// way a twin comes in (folder name, .docx, three at once, an old-site
// project copied), plus a generator over many random twins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { projectPageSeo } from '../src/data/project-seo.mjs';
import { folderTitle } from '../scripts/sync-drive.mjs';

const COMPANY = 'АРТСТРОЙ ООД';
const legacy = JSON.parse(readFileSync(new URL('../src/data/legacy-projects.json', import.meta.url), 'utf8'));

/** A Drive project from a folder (title = place = folder name), with an optional copied text. */
const folder = (name, id, extra = {}) => {
  const t = folderTitle(name);
  return { id, fromDrive: true, title: t, location: t, description: null, client: null, scope: null, category: 'Жилищни сгради', ...extra };
};
/** A Drive project whose fields come from the .docx template. */
const docx = (title, location, id, extra = {}) =>
  ({ id, fromDrive: true, title, location, description: null, client: null, scope: null, category: 'Жилищни сгради', ...extra });

const TEXT = 'Груб строеж, фасада и покрив на жилищна сграда с 12 апартамента и подземен гараж. Изпълнено за 14 месеца.';

// The same rules as scripts/check-seo.mjs, written again here on purpose.
const words = (s) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const sharedRun = (a, b, n = 4) => {
  const g = (ws) => new Set(ws.map((_, i) => ws.slice(i, i + n).join(' ')).filter((x) => x.split(' ').length === n));
  const ga = g(words(a));
  return [...g(words(b))].find((x) => ga.has(x)) ?? null;
};
const DANGLING = new Set(['на', 'в', 'във', 'и', 'с', 'със', 'от', 'по', 'за', 'до', 'към', 'при', 'а']);

function seoProblems(projects) {
  const seo = projectPageSeo(projects, COMPANY);
  const problems = [];
  const seenT = new Map();
  const seenD = new Map();
  for (const p of projects) {
    const { title, description: desc } = seo.get(p.id);
    if (seenT.has(title)) problems.push(`same title as ${seenT.get(title)}: ${p.id} ${title}`);
    else seenT.set(title, p.id);
    if (seenD.has(desc)) problems.push(`same description as ${seenD.get(desc)}: ${p.id} ${desc}`);
    else seenD.set(desc, p.id);
    if (!new RegExp(` — ${COMPANY}(, [^—]+)?$`).test(title)) problems.push(`title form: ${title}`);
    if (desc.length > 160) problems.push(`${desc.length} chars: ${p.id} ${desc}`);
    const shared = sharedRun(title, desc);
    if (shared) problems.push(`description repeats the title „${shared}“: ${p.id} ${title} / ${desc}`);
    for (const tok of desc.match(/(\S+)…/g)?.map((m) => m.slice(0, -1)) ?? [])
      if (/^[\p{Ll}.-]{1,4}\.?$/u.test(tok) && (tok.endsWith('.') || DANGLING.has(tok))) problems.push(`cut after „${tok}“: ${p.id} ${desc}`);
  }
  return problems;
}

// The 55 old-site pages as published before round 3 (f6d9be2), hashed.
const legacySeo = projectPageSeo(legacy, COMPANY);

const TWINS = {
  'folder name („София,Бояна“ / „София, Бояна“), text copied from the previous folder': [
    folder('София, Бояна', 56, { description: TEXT }), folder('София,Бояна', 57, { description: TEXT }),
  ],
  '.docx copied: same title, place, text and client': [
    docx('Жилищна сграда', 'София, Лозенец', 56, { description: TEXT, client: 'Частна фирма ЕООД' }),
    docx('Жилищна сграда', 'София, Лозенец', 57, { description: TEXT, client: 'Частна фирма ЕООД' }),
  ],
  'three at once (folder names and one .docx)': [
    folder('Смолян, Невяста', 56, { description: TEXT }), folder('Смолян,Невяста', 57, { description: TEXT }),
    docx('Смолян, Невяста', 'Смолян, Невяста', 58, { description: TEXT }),
  ],
  'an old-site project copied into a Drive folder': (() => {
    const old = legacy.find((p) => p.slug === 'detska-ploshtadka-gr-aytos');
    const rich = legacy.find((p) => p.description && p.client);
    return [
      docx(old.title, old.location, 56, { client: old.client, category: old.category }),
      docx(rich.title, rich.location, 57, { description: rich.description, client: rich.client, scope: rich.scope, category: rich.category }),
    ];
  })(),
};

for (const [name, drive] of Object.entries(TWINS)) {
  test(`twin, ${name}: titles and descriptions unique, check-seo rules hold, old pages unchanged`, () => {
    const ps = [...legacy, ...drive];
    assert.deepEqual(seoProblems(ps), []);
    const seo = projectPageSeo(ps, COMPANY);
    for (const p of legacy) assert.deepEqual(seo.get(p.id), legacySeo.get(p.id), `old page ${p.id} changed`);
    // The first Drive project keeps its plain values, later twins carry their number.
    for (const p of drive.slice(1)) {
      const { title, description } = seo.get(p.id);
      const no = String(p.id).padStart(3, '0');
      assert.ok(title.includes(`проект № ${no}`) || description.includes(`№ ${no}`), `${p.id}: ${title} / ${description}`);
    }
  });
}

test('the copied text: the later page ends with its number, the text stays', () => {
  const ps = [...legacy, folder('Смолян, Блок 7', 56, { description: TEXT }), folder('Смолян, Блок 8', 57, { description: TEXT })];
  const seo = projectPageSeo(ps, COMPANY);
  assert.equal(seo.get(56).description, `${TEXT} Изпълнител: АРТСТРОЙ ООД.`);
  assert.equal(seo.get(57).description, `${TEXT} Изпълнител: АРТСТРОЙ ООД. Проект № 057.`);
  assert.equal(seo.get(57).title, 'Смолян, Блок 8 — АРТСТРОЙ ООД');
});

test('a title twin from the folder name: the later one gets its number in the title', () => {
  const ps = [...legacy, folder('София, Бояна', 56), folder('София,Бояна', 72)];
  const seo = projectPageSeo(ps, COMPANY);
  assert.equal(seo.get(56).title, 'София, Бояна — АРТСТРОЙ ООД');
  assert.equal(seo.get(72).title, 'София, Бояна, проект № 072 — АРТСТРОЙ ООД');
  assert.deepEqual(seoProblems(ps), []);
});

test('a Drive project named like an old-site one: the old page keeps its title', () => {
  const old = legacy.find((p) => p.slug === 'detska-ploshtadka-gr-aytos');
  const seo = projectPageSeo([...legacy, docx(old.title, old.location, 56, { category: old.category })], COMPANY);
  assert.equal(seo.get(old.id).title, 'Детска площадка, гр. Айтос — АРТСТРОЙ ООД');
  assert.equal(seo.get(56).title, 'Детска площадка, гр. Айтос, проект № 056 — АРТСТРОЙ ООД');
});

test('text that would break another check-seo rule falls back to the number', () => {
  const ps = [
    ...legacy,
    // a client name too long for the 155 characters
    docx('Жилищна сграда', 'Смолян', 56, { client: 'Сдружение на собствениците '.repeat(8).trim() }),
    // the text before the title words ends on „гр.“ („… на гр.…“ is a check-seo error)
    docx('Детска площадка Родопи Смолян', 'Смолян', 57, { description: 'Ремонт и обновяване в центъра на гр. Детска площадка Родопи Смолян е готова.' }),
  ];
  assert.deepEqual(seoProblems(ps), []);
  const seo = projectPageSeo(ps, COMPANY);
  assert.equal(seo.get(56).description, 'Проект № 056. Изпълнител: АРТСТРОЙ ООД.');
  assert.equal(seo.get(57).description, 'Проект № 057. Изпълнител: АРТСТРОЙ ООД.');
});

test('generator: 300 Drive projects drawn from a few names, texts and clients', () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed % n; };
  const NAMES = ['София, Бояна', 'София,Бояна', 'Смолян', 'Детска площадка, гр. Айтос', 'Жилищна сграда', 'Смолян, Невяста', 'Хотел Родопи'];
  const PLACES = [null, 'Смолян', 'София, Лозенец', 'гр. Айтос'];
  const TEXTS = [null, TEXT, 'Ремонт на покрив.', legacy.find((p) => p.description).description];
  const CLIENTS = [null, 'Община Смолян', 'Частно лице', legacy[0].client];
  const SCOPES = [null, 'груб строеж, покрив'];
  const CATS = ['Жилищни сгради', 'Хотели и туризъм', 'Обществени сгради', 'Инфраструктура', 'Паркове и детски площадки'];
  const drive = Array.from({ length: 300 }, (_, i) => {
    const title = NAMES[rnd(NAMES.length)];
    return docx(title, PLACES[rnd(PLACES.length)] ?? folderTitle(title), 56 + i, {
      description: TEXTS[rnd(TEXTS.length)], client: CLIENTS[rnd(CLIENTS.length)], scope: SCOPES[rnd(SCOPES.length)], category: CATS[rnd(CATS.length)],
    });
  });
  const ps = [...legacy, ...drive];
  assert.deepEqual(seoProblems(ps), []);
  const seo = projectPageSeo(ps, COMPANY);
  for (const p of legacy) assert.deepEqual(seo.get(p.id), legacySeo.get(p.id));
});

test('no old-site page gets a number', () => {
  assert.equal(legacySeo.size, 55);
  for (const { title, description } of legacySeo.values()) {
    assert.doesNotMatch(title, /проект № \d{3}/);
    assert.doesNotMatch(description, /Проект № \d{3}\./);
  }
});
