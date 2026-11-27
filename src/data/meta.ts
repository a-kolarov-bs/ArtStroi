// Meta description for a project page. The rules and the logic live in
// meta-description.mjs (plain JS, so tests/meta-description.test.mjs can run
// it under node:test); this file adds the types and the company name.
import { company } from './company';
import { META_MAX, words, repeatsTitle, cut } from './meta-description.mjs';
import { locationShort as town } from './project-title.mjs';
import { projectPageSeo } from './project-seo.mjs';

export { META_MAX, words, repeatsTitle, cut };

export interface MetaProject {
  id: number;
  /** Drive projects without a text get a numbered description instead of the bare category. */
  fromDrive?: boolean;
  description: string | null;
  client: string | null;
  scope: string | null;
  location: string | null;
  category: string;
}

/** The town of a project („България“ without a place). */
export const locationShort = (p: { location: string | null }): string => town(p);

/**
 * <title> and meta description of every project page by id, unique by
 * construction: a value an earlier page has gets „проект № NNN“ (project-seo.mjs).
 */
export function projectSeo(
  projects: (MetaProject & { title: string })[],
): Map<number, { title: string; description: string }> {
  return projectPageSeo(projects, company.name);
}
