// <title> of a project page, before the number. Plain JS so node:test can load
// it; uniqueness (a later twin gets „, проект № NNN“) is in project-seo.mjs.
//
// „<Заглавие>, <град> — АРТСТРОЙ ООД“: the town is added when the title does
// not name it already.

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
 * The title before „ — <company>“, without the number. Two projects can share
 * it; project-seo.mjs numbers the later one.
 * @param {TitleProject} p
 */
export function baseTitle(p) {
  const town = locationShort(p);
  // The place is added only when the title does not name it already.
  const placeInTitle = p.title.toLowerCase().includes(town.replace(/^(гр|с|к\.к|кв)\.\s*/i, '').toLowerCase());
  return `${p.title}${town !== 'България' && !placeInTitle ? `, ${town}` : ''}`;
}
