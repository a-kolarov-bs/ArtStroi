// Smaller copies of the project photos for `srcset`.
//
// For every public/projects/**/<name>.webp that is wide enough, writes
// <name>-640w.webp and <name>-1024w.webp next to it (WebP quality 78, via
// sharp). src/data/assets.ts (responsiveImage) picks up whichever copies
// exist. Existing copies are kept, so the script is safe to re-run after new
// photos are added. scripts/sync-drive.mjs calls makeVariants() for each
// photo it brings in from Google Drive.
//
// Usage: node scripts/make-image-variants.mjs [--check]
//   --check  only list missing copies; exit 1 when any are missing.
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { webpSize, VARIANT_WIDTHS, variantPath, isVariant } from '../src/data/image-variants.mjs';

/**
 * Copies of `file` (absolute path to a .webp) that are missing.
 * @param {string} file
 * @returns {string[]} absolute paths
 */
export function missingVariants(file) {
  const size = webpSize(file);
  if (!size) return [];
  return VARIANT_WIDTHS
    .filter((w) => size.width >= w * 1.15) // too close to the original to be worth a copy
    .map((w) => variantPath(file, w))
    .filter((out) => !existsSync(out));
}

/**
 * Writes the missing smaller copies of `file`.
 * @param {string} file absolute path to a .webp
 * @returns {Promise<string[]>} the files written
 */
export async function makeVariants(file) {
  const written = [];
  for (const out of missingVariants(file)) {
    const w = Number(out.match(/-(\d+)w\.webp$/)[1]);
    // From a buffer: sharp caches files by name, and a photo replaced at the
    // same path would otherwise give copies of the old one.
    await sharp(readFileSync(file)).resize({ width: w }).webp({ quality: 78, effort: 6 }).toFile(out);
    written.push(out);
  }
  return written;
}

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (p.endsWith('.webp') && !isVariant(p)) yield p;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../public', import.meta.url));
  const checkOnly = process.argv.includes('--check');
  let made = 0;
  let missing = 0;
  for (const file of walk(join(root, 'projects'))) {
    const todo = missingVariants(file);
    missing += todo.length;
    if (checkOnly) todo.forEach((out) => console.log(`missing ${out.slice(root.length)}`));
    else made += (await makeVariants(file)).length;
  }
  console.log(checkOnly ? `make-image-variants: ${missing} missing` : `make-image-variants: ${made} written`);
  if (checkOnly && missing) process.exit(1);
}
