// <title> and meta description of every project page, unique by construction.
// Plain JS so node:test can load it (tests/project-seo.test.mjs); src/data/meta.ts
// adds the types and the company name.
//
// check-seo stops the build when two pages share a title or a description,
// and Drive projects are published daily without review: two folders with
// one name, one title typed in two .docx files, a description copied from
// the previous folder, a Drive project named like an old-site one. So both
// fields go through one rule: the first project with a value keeps it, every
// later one gets its own number, the one its page shows („проект № 072“).
// Projects come old site first (ids 1–55, all different), so those 55 pages
// never change.

import { baseTitle } from './project-title.mjs';
import { projectMetaDescription } from './meta-description.mjs';

/** „проект № 072“ */
export const projectNo = (id) => `проект № ${String(id).padStart(3, '0')}`;

/**
 * The plain value if no earlier page has it, else the numbered one.
 * @param {Set<string>} taken values of the pages before, the result is added
 * @param {string} plain
 * @param {() => string} numbered
 */
export function claim(taken, plain, numbered) {
  const v = taken.has(plain) ? numbered() : plain;
  taken.add(v);
  return v;
}

/**
 * Page <title> and meta description of all projects, by id, in the order of
 * `projects` (old site first, then Drive by id).
 * @param {(import('./project-title.mjs').TitleProject & import('./meta-description.mjs').MetaProject)[]} projects
 * @param {string} company
 * @returns {Map<number, { title: string; description: string }>}
 */
export function projectPageSeo(projects, company) {
  /** @type {Map<number, { title: string; description: string }>} */
  const out = new Map();
  /** @type {Set<string>} */
  const titles = new Set();
  /** @type {Set<string>} */
  const descriptions = new Set();
  for (const p of projects) {
    const base = baseTitle(p);
    const title = `${claim(titles, base, () => `${base}, ${projectNo(p.id)}`)} — ${company}`;
    const description = claim(
      descriptions,
      projectMetaDescription(p, title, { company }),
      () => projectMetaDescription(p, title, { company, number: true }),
    );
    out.set(p.id, { title, description });
  }
  return out;
}
