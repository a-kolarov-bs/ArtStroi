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

export function projectMetaDescription(p: MetaProject, title: string, max = META_MAX): string {
  return describe(p, title, { company: company.name, max });
}
