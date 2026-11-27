// Meta description for a project page. The rules and the logic live in
// meta-description.mjs (plain JS, so tests/meta-description.test.mjs can run
// it under node:test); this file adds the types and the company name.
import { company } from './company';
import {
  META_MAX,
  words,
  repeatsTitle,
  cut,
  projectMetaDescription as describe,
} from './meta-description.mjs';
import { projectPageTitles, locationShort as town } from './project-title.mjs';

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

/** <title> of every project page by id; a repeated title gets „, проект № NNN“ (rules in project-title.mjs). */
export function pageTitles(projects: { id: number; title: string; location: string | null }[]): Map<number, string> {
  return projectPageTitles(projects, company.name);
}

export function projectMetaDescription(p: MetaProject, title: string, max = META_MAX): string {
  return describe(p, title, { company: company.name, max });
}
