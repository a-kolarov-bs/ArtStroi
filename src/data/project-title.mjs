// <title> of a project page. Plain JS so node:test can load it
// (tests/project-title.test.mjs); src/data/meta.ts adds the types.
//
// „<Заглавие>, <град> — АРТСТРОЙ ООД“: the town is added when the title does
// not name it already. Two projects can end up with the same title (two Drive
// folders with one name, „София,Бояна“ and „София, Бояна“, the same title
// typed in two .docx files, a Drive project named like an old-site one), and
// check-seo stops the build on a shared <title>. So every project after the
// first with a given title gets its number, the one its page shows:
// „София, Бояна, проект № 072 — АРТСТРОЙ ООД“. The first one, and so all
// 55 old-site pages (they come first and differ), keep their title.

/**
 * @typedef {object} TitleProject
 * @property {number} id
 * @property {string} title
 * @property {string | null} location
 */

/**
 * The town of a project: the first part of its place, „България“ without one.
 * @param {{ location: string | null }} p
 */
export const locationShort = (p) => (p.location ?? '').split(',')[0]?.trim() || 'България';

/**
 * The title before „ — <company>“, without the number.
 * @param {TitleProject} p
 */
function baseTitle(p) {
  const town = locationShort(p);
  // The place is added only when the title does not name it already.
  const placeInTitle = p.title.toLowerCase().includes(town.replace(/^(гр|с|к\.к|кв)\.\s*/i, '').toLowerCase());
  return `${p.title}${town !== 'България' && !placeInTitle ? `, ${town}` : ''}`;
}

/**
 * Page titles of all projects, by id, in the order of `projects` (old site first, then Drive).
 * @param {TitleProject[]} projects
 * @param {string} company
 * @returns {Map<number, string>}
 */
export function projectPageTitles(projects, company) {
  /** @type {Map<number, string>} */
  const out = new Map();
  const taken = new Set();
  for (const p of projects) {
    const base = baseTitle(p);
    const title = taken.has(base) ? `${base}, проект № ${String(p.id).padStart(3, '0')}` : base;
    taken.add(base);
    out.set(p.id, `${title} — ${company}`);
  }
  return out;
}
