// <title> of project pages (src/data/project-title.mjs): check-seo stops the
// build when two pages share one. Twins come from Drive folder names, from
// .docx titles and from old-site titles; the later project gets its number.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { projectPageTitles } from '../src/data/project-title.mjs';
import { projectMetaDescription } from '../src/data/meta-description.mjs';
import { folderTitle } from '../scripts/sync-drive.mjs';

const COMPANY = 'АРТСТРОЙ ООД';
const legacy = JSON.parse(readFileSync(new URL('../src/data/legacy-projects.json', import.meta.url), 'utf8'));

/** A Drive project from a folder without opisanie.txt (title = place = folder name). */
const folder = (name, id, category = 'Жилищни сгради') => {
  const t = folderTitle(name);
  return { id, fromDrive: true, title: t, location: t, description: null, client: null, scope: null, category };
};
/** A Drive project whose title and place come from the .docx template. */
const docx = (title, location, id, category = 'Жилищни сгради') =>
  ({ id, fromDrive: true, title, location, description: null, client: null, scope: null, category });

const words = (s) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const sharedRun = (a, b, n = 4) => {
  const g = (ws) => new Set(ws.map((_, i) => ws.slice(i, i + n).join(' ')).filter((x) => x.split(' ').length === n));
  const ga = g(words(a));
  return [...g(words(b))].find((x) => ga.has(x)) ?? null;
};

/** check-seo over the project pages: titles and descriptions unique, title form, no repeat. */
function seoProblems(projects) {
  const titles = projectPageTitles(projects, COMPANY);
  const problems = [];
  const seenT = new Map();
  const seenD = new Map();
  for (const p of projects) {
    const title = titles.get(p.id);
    const desc = projectMetaDescription(p, title, { company: COMPANY });
    if (seenT.has(title)) problems.push(`same title as ${seenT.get(title)}: ${p.id} ${title}`);
    else seenT.set(title, p.id);
    if (seenD.has(desc)) problems.push(`same description as ${seenD.get(desc)}: ${p.id} ${desc}`);
    else seenD.set(desc, p.id);
    if (!new RegExp(` — ${COMPANY}(, [^—]+)?$`).test(title)) problems.push(`title form: ${title}`);
    const shared = sharedRun(title, desc);
    if (shared) problems.push(`description repeats the title „${shared}“: ${p.id} ${title} / ${desc}`);
  }
  return problems;
}

test('a twin from the folder name („София,Бояна“ and „София, Бояна“): the later one gets its number', () => {
  const ps = [...legacy, folder('София, Бояна', 56), folder('София,Бояна', 72)];
  const t = projectPageTitles(ps, COMPANY);
  assert.equal(t.get(56), 'София, Бояна — АРТСТРОЙ ООД');
  assert.equal(t.get(72), 'София, Бояна, проект № 072 — АРТСТРОЙ ООД');
  assert.deepEqual(seoProblems(ps), []);
});

test('a twin from the .docx title: „Жилищна сграда“ on two sites in София', () => {
  const ps = [...legacy, docx('Жилищна сграда', 'София, Лозенец', 56), docx('Жилищна сграда', 'София, Младост', 57)];
  const t = projectPageTitles(ps, COMPANY);
  assert.equal(t.get(56), 'Жилищна сграда, София — АРТСТРОЙ ООД');
  assert.equal(t.get(57), 'Жилищна сграда, София, проект № 057 — АРТСТРОЙ ООД');
  assert.deepEqual(seoProblems(ps), []);
});

test('a triple twin, and titles made of a category name', () => {
  const ps = [
    ...legacy,
    folder('Смолян, Невяста', 60), folder('Смолян,Невяста', 61), folder(' Смолян , Невяста ', 62),
    docx('Жилищни сгради', 'Смолян', 63), docx('Жилищни сгради', 'Смолян', 64), docx('Жилищни сгради', 'Смолян', 65),
  ];
  const t = projectPageTitles(ps, COMPANY);
  assert.deepEqual([60, 61, 62].map((id) => t.get(id)), [
    'Смолян, Невяста — АРТСТРОЙ ООД',
    'Смолян, Невяста, проект № 061 — АРТСТРОЙ ООД',
    'Смолян, Невяста, проект № 062 — АРТСТРОЙ ООД',
  ]);
  assert.deepEqual(seoProblems(ps), []);
});

test('a Drive project named like an old-site one: the old page keeps its title', () => {
  const old = legacy.find((p) => p.slug === 'detska-ploshtadka-gr-aytos');
  const ps = [...legacy, docx(old.title, old.location, 56, old.category)];
  const t = projectPageTitles(ps, COMPANY);
  assert.equal(t.get(old.id), 'Детска площадка, гр. Айтос — АРТСТРОЙ ООД');
  assert.equal(t.get(56), 'Детска площадка, гр. Айтос, проект № 056 — АРТСТРОЙ ООД');
  assert.deepEqual(seoProblems(ps).filter((x) => x.startsWith('same title')), []);
});

test('no old-site title gets a number', () => {
  const t = projectPageTitles(legacy, COMPANY);
  assert.equal(t.size, 55);
  for (const title of t.values()) assert.doesNotMatch(title, /проект № \d{3}/);
});
