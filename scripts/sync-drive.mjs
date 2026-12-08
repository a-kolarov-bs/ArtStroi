#!/usr/bin/env node
// Brings new projects from the company's Google Drive folder onto the site.
//
// Every subfolder of the Drive folder is one project ("Град, обект"). Its
// photos (HEIC, JPEG, PNG) become WebP under public/projects/drive/<slug>/
// with the smaller srcset copies; an optional description file (.docx made
// from the project template, a Google Doc, or a .txt with "Етикет: стойност"
// lines) fills title, location, client, category and the protocol numbers.
// The records go to src/data/drive-projects.json, which src/data/projects.ts
// adds after the 55 projects of the old site (id 56 and up).
//
// Rules (docs/drive-sync.md):
//   - nothing changed in Drive → no file is written ("нищо ново");
//   - a folder keeps its id and slug for ever; a new photo in it is added to
//     the gallery; a photo already brought in is not downloaded again
//     (Drive file id + md5Checksum);
//   - nothing is ever deleted: a folder or photo that is gone from Drive only
//     gives a warning;
//   - no category in the description → Jev (OpenRouter) picks one from the
//     folder name and the cover; without OPENROUTER_API_KEY → "Жилищни сгради"
//     with a warning. A category once given is kept until the description
//     changes;
//   - a folder with fewer than 2 photos waits (cover + at least one frame).
//
// Usage:
//   node scripts/sync-drive.mjs                    Drive (env GOOGLE_SERVICE_ACCOUNT_JSON)
//   node scripts/sync-drive.mjs --source <dir>     a local folder with the same layout (tests)
//   options: --folder <Drive folder id>  --out <dir> (where src/ and public/ are written; default: the repo)
// Env: GOOGLE_SERVICE_ACCOUNT_JSON (service account key, JSON text),
//      OPENROUTER_API_KEY (optional, for the category), JEV_URL (optional, tests).
// Exit: 0 done (also with warnings), 1 setup error or the Drive folder cannot be read.
import { createHash, sign } from 'node:crypto';
import { copyFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import sharp from 'sharp';
import { optimizeImage, optimizeVideo, IMAGE_EXT, VIDEO_EXT, isVideoMime } from './media/optimize.mjs';
import { VARIANT_WIDTHS, variantPath } from '../src/data/image-variants.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DRIVE_FOLDER_ID = '1pXALH0lKNeaUr8oyx1DFjbLex8E7ZYO1';
export const CATEGORIES = ['Жилищни сгради', 'Хотели и туризъм', 'Обществени сгради', 'Инфраструктура', 'Паркове и детски площадки'];
export const DEFAULT_CATEGORY = 'Жилищни сгради';
const MIN_PHOTOS = 2;
// GitHub refuses a push with a file over 100 MB; the commit holds everything,
// so one such video would keep every new project off the site every day.
const MAX_VIDEO_BYTES = 90 * 1024 * 1024;
const VIDEO_TRIES = 3;

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const GDOC_MIME = 'application/vnd.google-apps.document';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

// ─── small helpers ───────────────────────────────────────────────

const warnings = [];
function warn(msg) {
  warnings.push(msg);
  console.warn(process.env.GITHUB_ACTIONS ? `::warning::${msg}` : `ВНИМАНИЕ: ${msg}`);
}

/** Spaces tidied: NFC, no nbsp, single spaces, trimmed. */
export const clean = (s) => String(s ?? '').normalize('NFC').replace(/[ ​]/g, ' ').replace(/[ \t]+/g, ' ').trim();

// „1. Хотел Пампорово“: the number orders the projects page and is not shown.
// Only digits and a dot ("2.5 км", "3 къщи" stay part of the name).
const ORDER_PREFIX = /^(\d{1,4})\.(?!\d)\s*(?=\S)/;

/** The place of a folder on the projects page („1. …“ → 1), or null. */
export const folderOrder = (name) => {
  const m = clean(name).match(ORDER_PREFIX);
  return m ? Number(m[1]) : null;
};

/** The line under the title on the project page: at most 80 characters, cut at a word. */
export const SUBTITLE_MAX = 80;
export const shortSubtitle = (s) => {
  const t = clean(s);
  if (t.length <= SUBTITLE_MAX) return t;
  const head = t.slice(0, SUBTITLE_MAX - 1);
  const atWord = t[SUBTITLE_MAX - 1] === ' ' ? head : head.replace(/\s+\S*$/, '');
  return `${(atWord || head).replace(/[\s,;:–—-]+$/, '')}…`;
};

/** Folder name as a title: without „1. “, one space after each comma, none before. */
export const folderTitle = (name) => clean(name).replace(ORDER_PREFIX, '').replace(/\s*,\s*/g, ', ').replace(/, $/, ',');

const TRANSLIT = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n',
  о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sht', ъ: 'a',
  ь: 'y', ю: 'yu', я: 'ya',
};
/** Same transliteration as the old projects' slugs (scrape/build_dataset.py). */
export function slugify(text) {
  let out = '';
  for (const ch of clean(text).toLowerCase()) {
    if (TRANSLIT[ch]) out += TRANSLIT[ch];
    else if (/[a-z0-9]/.test(ch)) out += ch;
    else if (' -_/.,'.includes(ch)) out += '-';
  }
  return out.replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 80).replace(/-$/, '');
}

const byName = (a, b) => a.name.localeCompare(b.name, 'bg', { numeric: true, sensitivity: 'base' });
const isCover = (name) => /^(корица|cover)/i.test(clean(name).normalize('NFC'));
/**
 * The cover of a project: the file called „корица…/cover…“; else the one
 * chosen on an earlier run (cover_image_url, fixed to its Drive file), so a
 * new photo sorted before it (DSC_ before IMG_, IMG_0001 after IMG_9999)
 * never replaces the cover of a published page; else the first by name.
 */
const coverOf = (rec) =>
  rec.drive_files.find((x) => isCover(x.name))
  ?? rec.drive_files.find((x) => x.image === rec.cover_image_url)
  ?? rec.drive_files[0];
const fileVersion = (f) => f.md5Checksum ?? f.modifiedTime ?? null;
const imageMime = (f) => {
  const ext = extname(f.name).toLowerCase();
  if (IMAGE_EXT[ext]) return IMAGE_EXT[ext];
  return /^image\/(heic|heif|jpeg|png)$/.test(f.mimeType ?? '') ? f.mimeType : null;
};
/** MP4, MOV or M4V (by name, else by Drive's mime type). */
const videoMime = (f) => VIDEO_EXT[extname(f.name).toLowerCase()] ?? (isVideoMime(f.mimeType) ? f.mimeType : null);
const descriptionKind = (f) => {
  const ext = extname(f.name).toLowerCase();
  if (f.mimeType === GDOC_MIME) return 'gdoc';
  if (ext === '.docx' || f.mimeType === DOCX_MIME) return 'docx';
  if (ext === '.txt' || f.mimeType === 'text/plain') return 'txt';
  return null;
};

// ─── description file → fields ───────────────────────────────────

/** Reads one file out of a ZIP archive (a .docx). */
export function unzipEntry(buf, wanted) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a ZIP file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('broken ZIP directory');
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const local = buf.readUInt32LE(p + 42);
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
    if (name !== wanted) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + size);
    if (method === 0) return data;
    if (method === 8) return inflateRawSync(data);
    throw new Error(`ZIP method ${method} not supported`);
  }
  throw new Error(`${wanted} not in the archive`);
}

const xmlText = (xml) =>
  xml
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:br\/>/g, '\n')
    .replace(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<[^>]+>/g, (_, t) => t ?? '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/**
 * The body of a .docx as items in document order:
 * { row: [label, value] } for a table row, { text } for a paragraph.
 */
export function docxItems(buf) {
  const xml = unzipEntry(buf, 'word/document.xml').toString('utf8');
  const body = xml.slice(xml.indexOf('<w:body'));
  const items = [];
  for (const m of body.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>|<w:p\b[^>]*\/>|<w:p\b[\s\S]*?<\/w:p>/g)) {
    if (m[0].startsWith('<w:tbl>')) {
      for (const tr of m[0].matchAll(/<w:tr\b[\s\S]*?<\/w:tr>/g)) {
        const cells = [...tr[0].matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map((tc) =>
          [...tc[0].matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)].map((p) => xmlText(p[0])).join('\n'),
        );
        if (cells.length >= 2) items.push({ row: [cells[0], cells.slice(1).join('\n')] });
        else if (cells.length === 1) items.push({ text: cells[0] });
      }
    } else items.push({ text: xmlText(m[0]) });
  }
  return items;
}

export const txtItems = (text) => text.replace(/^﻿/, '').split(/\r?\n/).map((t) => ({ text: t }));

// Labels of the project template (scripts/make-project-template-docx.py),
// compared after norm(): lower case, no "*", no "(...)", no trailing ":".
const LABELS = {
  title: ['заглавие', 'заглавие на проекта', 'име на проекта'],
  subtitle: ['подзаглавие', 'под заглавие', 'кратко подзаглавие'],
  location: ['локация', 'локация / адрес', 'локация/адрес', 'адрес'],
  client: ['възложител', 'инвеститор'],
  scope: ['част', 'обхват', 'обхват на работата'],
  category: ['категория'],
  year: ['година', 'година на завършване'],
  status: ['статус'],
  description: ['описание'],
  rzp: ['рзп', 'рзп м²', 'рзп м2'],
  term: ['срок', 'срок на изпълнение', 'срок на изпълнение месеци'],
  other: ['друг показател', 'друг показател — име и стойност', 'друг показател - име и стойност', 'друг показател – име и стойност', 'показател'],
  act16: ['акт 16', 'акт 16 месец и година'],
  warranty: ['гаранция', 'гаранция до година'],
  permit: ['разрешение за строеж', 'разрешение за строеж №'],
  maps: ['google maps линк', 'google maps', 'карта', 'линк към картата'],
  partner: ['уебсайт на възложителя', 'уебсайт', 'сайт на възложителя'],
  featured: ['показване на начална страница', 'на началната страница'],
};
const norm = (label) =>
  clean(label).toLowerCase().replace(/\*/g, '').replace(/\([^)]*\)/g, '').replace(/[:：]\s*$/, '').replace(/\s+/g, ' ').trim();
const fieldOf = (label) => {
  const n = norm(label);
  return Object.keys(LABELS).find((k) => LABELS[k].includes(n)) ?? null;
};

// The gray sample text of the template counts as empty.
const HINT = /^(напр\.|изберете една|по желание, напр|линк към локацията|„завършен“ или|„да“ — само|пример:|свободен текст,|попълнете |показват се като|големите числа)/i;
const value = (v) => {
  const s = clean(String(v ?? '').replace(/\s*\n\s*/g, ' '));
  return !s || HINT.test(s) ? '' : s;
};
const isHeading = (t) => /^\d+\.\s+\S/.test(t) && t === t.toUpperCase();

/** Fields from description items (docx table rows, paragraphs, txt lines). */
export function parseDescription(items) {
  const f = { other: [] };
  const story = [];
  let inStory = false;
  const put = (key, v) => {
    if (!v) return;
    if (key === 'other') f.other.push(v);
    else if (key === 'description') story.push(v);
    else if (!f[key]) f[key] = v;
  };
  for (const it of items) {
    if (it.row) {
      const key = fieldOf(it.row[0]);
      inStory = false;
      if (key) put(key, value(it.row[1]));
      continue;
    }
    const t = clean(it.text);
    if (!t) continue;
    if (isHeading(t)) { inStory = /ОПИСАНИЕ/.test(t); continue; }
    const m = t.match(/^([^:]{1,60}):\s*(.*)$/);
    const key = m && fieldOf(m[1]);
    if (key) {
      inStory = key === 'description';
      put(key, value(m[2]));
      continue;
    }
    if (inStory && value(t)) story.push(value(t));
  }
  if (story.length) f.description = story.join(' ');
  return f;
}

// Short forms the office writes („Хотели“, „Жилищна сграда“, „Детска площадка“):
// a word starting with one of these stems names the category.
const CATEGORY_STEMS = [['жилищ'], ['хотел', 'туриз'], ['обществен'], ['инфраструкт'], ['парк', 'детск', 'площадк']];

/** One of CATEGORIES for a value from the description, or null. */
export function matchCategory(v) {
  const s = clean(v).toLowerCase();
  if (!s) return null;
  const exact = CATEGORIES.find((c) => c.toLowerCase() === s);
  if (exact) return exact;
  const inside = CATEGORIES.filter((c) => s.includes(c.toLowerCase()));
  if (inside.length === 1) return inside[0];
  const ws = s.split(/[^\p{L}]+/u).filter(Boolean);
  const byStem = CATEGORIES.filter((_, i) => CATEGORY_STEMS[i].some((st) => ws.some((w) => w.startsWith(st))));
  return byStem.length === 1 ? byStem[0] : null;
}

/** Protocol (detail page "ПРОТОКОЛ") from the filled-in numbers, or null. */
export function protocolFrom(f) {
  const metrics = [];
  if (f.rzp) metrics.push({ value: f.rzp.replace(/\s*(м²|м2|кв\.?\s*м)\s*$/i, ''), label: 'м² РЗП' });
  if (f.term) metrics.push({ value: f.term.replace(/\s*(месеца|месец|мес\.?)\s*$/i, ''), label: 'месеца', sublabel: 'срок' });
  for (const o of f.other) {
    const m = o.match(/^(.+?)\s*[:：]\s*(.+)$/) ?? o.match(/^()([\d\s.,]+\S*)$/);
    if (m) metrics.push({ value: clean(m[2]), label: clean(m[1]) });
    else {
      const n = o.match(/^([\d\s.,]+)\s+(.+)$/);
      if (n) metrics.push({ value: clean(n[1]), label: clean(n[2]) });
      else warn(`показател „${o}“ не е във вид „име: стойност“; пропуснат`);
    }
  }
  const records = [];
  if (f.year) records.push({ label: 'Година на завършване', value: f.year });
  if (f.status) records.push({ label: 'Статус', value: f.status });
  if (f.act16) records.push({ label: 'Акт 16', value: f.act16 });
  if (f.warranty) records.push({ label: 'Гаранция', value: f.warranty });
  if (f.permit) records.push({ label: 'Разрешение за строеж', value: f.permit });
  if (!metrics.length && !records.length) return null;
  return { metrics: metrics.slice(0, 4), records };
}

// ─── sources: Drive and a local folder ───────────────────────────

async function driveSource(rootId) {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is not set (or use --source <dir>)');
  let key;
  try { key = JSON.parse(raw); } catch { throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON'); }
  if (!key.client_email || !key.private_key) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON has no client_email / private_key');
  const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
  const tokenUri = key.token_uri ?? 'https://oauth2.googleapis.com/token';
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
    iss: key.client_email, scope: 'https://www.googleapis.com/auth/drive.readonly', aud: tokenUri, iat: now, exp: now + 3600,
  })}`;
  const jwt = `${unsigned}.${sign('RSA-SHA256', Buffer.from(unsigned), key.private_key).toString('base64url')}`;
  const tr = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }),
  });
  if (!tr.ok) throw new Error(`Google token: HTTP ${tr.status}`);
  const { access_token: token } = await tr.json();
  const api = 'https://www.googleapis.com/drive/v3/files';
  const get = async (url, signal = AbortSignal.timeout(120_000)) => {
    for (let attempt = 1; ; attempt++) {
      const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal });
      if (r.ok) return r;
      if (attempt >= 3 || (r.status < 500 && r.status !== 429)) throw new Error(`Drive: HTTP ${r.status} for ${url.replace(/\?.*/, '')}`);
      await new Promise((res) => setTimeout(res, 2000 * attempt));
    }
  };
  const list = async (parent) => {
    const out = [];
    let pageToken = '';
    do {
      const q = new URLSearchParams({
        q: `'${parent}' in parents and trashed = false`,
        fields: 'nextPageToken, files(id, name, mimeType, md5Checksum, modifiedTime, size)',
        pageSize: '1000', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
        ...(pageToken && { pageToken }),
      });
      const j = await (await get(`${api}?${q}`)).json();
      out.push(...j.files);
      pageToken = j.nextPageToken ?? '';
    } while (pageToken);
    return out;
  };
  return {
    async folders() {
      return (await list(rootId)).filter((f) => f.mimeType === FOLDER_MIME).map((f) => ({ id: f.id, name: f.name }));
    },
    files: (folder) => list(folder.id),
    async download(file) {
      const url = file.mimeType === GDOC_MIME
        ? `${api}/${file.id}/export?mimeType=${encodeURIComponent(DOCX_MIME)}` // keeps the template tables
        : `${api}/${file.id}?alt=media&supportsAllDrives=true`;
      return Buffer.from(await (await get(url)).arrayBuffer());
    },
    /** A video (200 MB–1 GB from a phone) goes to a file as it comes, not into memory. */
    async downloadTo(file, path, signal) {
      const r = await get(`${api}/${file.id}?alt=media&supportsAllDrives=true`, signal);
      await pipeline(Readable.fromWeb(r.body), createWriteStream(path));
    },
  };
}

export function localSource(dir) {
  if (!existsSync(dir)) throw new Error(`--source ${dir} does not exist`);
  return {
    async folders() {
      return readdirSync(dir).filter((n) => statSync(join(dir, n)).isDirectory()).map((n) => ({ id: `local:${n}`, name: n, path: join(dir, n) }));
    },
    async files(folder) {
      const names = readdirSync(folder.path);
      // Subfolders are listed like Drive lists them, so sync can warn about them.
      const subfolders = names.filter((n) => statSync(join(folder.path, n)).isDirectory())
        .map((n) => ({ id: `local:${folder.name}/${n}`, name: n, mimeType: FOLDER_MIME }));
      return [...subfolders, ...names.filter((n) => statSync(join(folder.path, n)).isFile()).map((n) => {
        const buf = readFileSync(join(folder.path, n));
        const ext = extname(n).toLowerCase();
        return { id: `local:${folder.name}/${n}`, name: n, mimeType: IMAGE_EXT[ext] ?? VIDEO_EXT[ext] ?? null, md5Checksum: createHash('md5').update(buf).digest('hex'), size: String(buf.length), path: join(folder.path, n) };
      })];
    },
    async download(file) { return readFileSync(file.path); },
    async downloadTo(file, path) { copyFileSync(file.path, path); },
  };
}

// ─── photos and videos: scripts/media/optimize.mjs ──────────────

export { optimizeImage as toWebp, heicIsP3, p3ToSrgb } from './media/optimize.mjs';

// ─── category by Jev ─────────────────────────────────────────────

const JEV_KEYS = { zhilishtni: CATEGORIES[0], hoteli: CATEGORIES[1], obshtestveni: CATEGORIES[2], infrastruktura: CATEGORIES[3], parkove: CATEGORIES[4] };

/** Category from Jev (OpenRouter) by folder name and cover, or null. */
export async function jevCategory(name, coverFile) {
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) return null;
  const url = process.env.JEV_URL ?? 'https://openrouter.ai/api/alpha/decisions';
  const u = new URL(url);
  if (!(u.protocol === 'https:' && u.hostname === 'openrouter.ai') && !['127.0.0.1', 'localhost'].includes(u.hostname)) {
    throw new Error('JEV_URL may only be openrouter.ai or a local address');
  }
  const state = [`Строителен обект на фирма АРТСТРОЙ (Смолян). Име на папката със снимки: „${name}“.`];
  if (coverFile) {
    const jpeg = await sharp(readFileSync(coverFile)).resize({ width: 512, height: 512, fit: 'inside' }).jpeg({ quality: 70 }).toBuffer();
    state.push({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpeg.toString('base64')}` } });
  }
  const body = {
    model: '~typesafe/jev-latest',
    state,
    questions: {
      category: {
        type: 'choice',
        instructions: 'Към коя категория от сайта на строителната фирма спада обектът?',
        criteria: {
          zhilishtni: 'Жилищни сгради: жилищни блокове, кооперации, къщи, вили',
          hoteli: 'Хотели и туризъм: хотели, къщи за гости, бази за отдих, СПА',
          obshtestveni: 'Обществени сгради: училища, детски градини, болници, читалища, административни сгради, ремонт или саниране на такива',
          infrastruktura: 'Инфраструктура: улици, пътища, тротоари, мостове, ВиК, речни корита, площади',
          parkove: 'Паркове и детски площадки: паркове, зони за отдих, детски и спортни площадки',
        },
      },
    },
  };
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(90_000),
    });
    if (!r.ok) { warn(`Jev: HTTP ${r.status}`); return null; }
    const a = (await r.json()).answers?.category;
    return JEV_KEYS[a?.choice] ?? null;
  } catch (e) {
    warn(`Jev не отговори (${e.name})`);
    return null;
  }
}

// ─── sync ────────────────────────────────────────────────────────

/**
 * source: a local folder (string), an object like localSource(), or none
 * for Drive. maxProjects / maxMinutes: stop cleanly after that many changed
 * projects or before starting a folder after that time; every finished
 * project is already written, the next run goes on with the rest.
 * maxVideoBytes: no video file over it (GitHub refuses a push with a file
 * over 100 MB); videoTries: runs a video may be stopped by the time limit
 * before it is given up (until the file in Drive changes).
 */
export async function sync({
  source, out = REPO, folderId = DRIVE_FOLDER_ID, maxProjects = Infinity, maxMinutes = Infinity,
  maxVideoBytes = MAX_VIDEO_BYTES, videoTries = VIDEO_TRIES,
} = {}) {
  const pendingVideos = [];
  warnings.length = 0;
  const started = Date.now();
  const src = typeof source === 'string' ? localSource(source) : source ?? await driveSource(folderId);
  const dataFile = join(out, 'src/data/drive-projects.json');
  const publicDir = join(out, 'public');
  const before = existsSync(dataFile) ? readFileSync(dataFile, 'utf8') : null;
  const records = before ? JSON.parse(before) : [];
  const legacy = JSON.parse(readFileSync(join(REPO, 'src/data/legacy-projects.json'), 'utf8'));
  let imagesWritten = 0;
  let videosWritten = 0;
  let videosLeft = 0;
  // Past this time no folder and no video is started; a video under way is stopped.
  const deadline = started + maxMinutes * 60_000;

  const folders = (await src.folders()).sort(byName);
  // An unshared folder lists as empty, not as an error.
  if (!folders.length) warn('в Drive папката няма подпапки (празна или не е споделена със service account-а)');
  const seen = new Set(folders.map((f) => f.id));
  for (const r of records) {
    if (!seen.has(r.drive_folder_id)) warn(`папката „${r.drive_folder_name}“ (проект ${r.id}) я няма в Drive; проектът остава на сайта`);
  }

  // Written after every project, so a run that stops keeps what is done.
  let lastText = before;
  const save = () => {
    const text = dataText();
    if (text === lastText) return;
    mkdirSync(dirname(dataFile), { recursive: true });
    writeFileSync(dataFile, text);
    lastText = text;
  };
  let projectsChanged = 0;
  let stoppedAt = -1;
  for (const [i, folder] of folders.entries()) {
    if (projectsChanged >= maxProjects || Date.now() - started >= maxMinutes * 60_000) {
      stoppedAt = i;
      break;
    }
    const was = JSON.stringify(records.find((r) => r.drive_folder_id === folder.id) ?? null);
    try {
      imagesWritten += await syncFolder(folder);
    } catch (e) {
      warn(`папка „${folder.name}“: ${e.message}; пропусната, ще се опита пак`);
    }
    if (JSON.stringify(records.find((r) => r.drive_folder_id === folder.id) ?? null) !== was) projectsChanged++;
    save();
  }
  if (stoppedAt >= 0) console.log(`sync-drive: спрях на лимита; ${folders.length - stoppedAt} папки остават за следващия пуск`);

  // Videos only now, after the photos of every folder (a long video never
  // keeps the photos of the next folders off the site), the smallest first
  // (one that does not fit keeps no shorter one waiting).
  const live = pendingVideos.filter((j) => records.includes(j.rec));
  for (const j of live) noteMissingVideos(j);
  const videoJobs = live
    .flatMap((j) => j.videos.map((f) => ({ ...j, f })))
    .sort((a, b) => (Number(a.f.size) || Infinity) - (Number(b.f.size) || Infinity) || byName(a.f, b.f));
  for (const job of videoJobs) {
    await fillVideo(job);
    save();
  }

  async function syncFolder(folder) {
    const entries = (await src.files(folder)).filter((f) => !f.name.startsWith('.')).sort(byName);
    // Photos in a subfolder are not brought in (one folder = one project, flat).
    for (const f of entries) {
      if (f.mimeType === FOLDER_MIME) warn(`„${folder.name}/${f.name}“ е подпапка; снимките в нея не се вземат (сложете ги направо в „${folder.name}“)`);
    }
    const files = entries.filter((f) => f.mimeType !== FOLDER_MIME);
    let rec = records.find((r) => r.drive_folder_id === folder.id);
    const photos = files.filter(imageMime);
    const descFiles = files.filter(descriptionKind);
    const videos = files.filter(videoMime);
    for (const f of files) if (!imageMime(f) && !descriptionKind(f) && !videoMime(f)) warn(`„${folder.name}/${f.name}“ не е снимка, видео или описание; пропуснат`);
    if (descFiles.length > 1) warn(`„${folder.name}“: ${descFiles.length} файла с описание; ползва се „${descFiles[0].name}“`);
    if (!rec && photos.length < MIN_PHOTOS) {
      console.log(`„${folder.name}“: ${photos.length} снимка(и), чака поне ${MIN_PHOTOS}`);
      return 0;
    }
    const isNew = !rec;
    if (isNew) {
      const ids = [...legacy, ...records].map((r) => r.id);
      rec = { id: Math.max(0, ...ids) + 1, drive_folder_id: folder.id, drive_files: [] };
      // A new project is all or nothing: if it is not recorded, the photos
      // made for it go too (only this run's own files, the slug is unused).
      try {
        const written = await fillFolder(folder, rec, true, photos, descFiles, videos);
        if (rec.slug && !records.includes(rec)) rmSync(join(publicDir, 'projects/drive', rec.slug), { recursive: true, force: true });
        return written;
      } catch (e) {
        if (rec.slug) rmSync(join(publicDir, 'projects/drive', rec.slug), { recursive: true, force: true });
        throw e;
      }
    }
    return fillFolder(folder, rec, false, photos, descFiles, videos);
  }

  async function fillFolder(folder, rec, isNew, photos, descFiles, videos) {

    // Fields come from the folder name and the description; they are read
    // again only when one of the two changed.
    const desc = descFiles[0] ?? null;
    const descVersion = desc ? `${desc.id}:${fileVersion(desc)}` : null;
    let fields = null;
    if (isNew || folder.name !== rec.drive_folder_name || descVersion !== rec.drive_description) {
      fields = { other: [] };
      if (desc) {
        const buf = await src.download(desc);
        fields = parseDescription(descriptionKind(desc) === 'txt' ? txtItems(buf.toString('utf8')) : docxItems(buf));
      }
      fields.title ||= folderTitle(folder.name);
    }
    if (isNew) {
      const taken = new Set([...legacy, ...records].map((r) => r.slug));
      const base = slugify(fields.title) || `proekt-${rec.id}`;
      let slug = base;
      for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
      rec.slug = slug; // never changes afterwards: the page address stays
    }

    // Photos: only new or changed files are downloaded; nothing is deleted.
    let written = 0;
    const known = new Map(rec.drive_files.map((f) => [f.id, f]));
    const listed = new Set(photos.map((f) => f.id));
    for (const f of rec.drive_files) {
      if (!listed.has(f.id)) warn(`„${folder.name}/${f.name}“ я няма в Drive; снимката остава на сайта`);
    }
    let next = Math.max(0, ...rec.drive_files.map((f) => Number(f.image.match(/(\d+)\.webp$/)[1]))) + 1;
    for (const f of photos) {
      const old = known.get(f.id);
      const version = fileVersion(f);
      const image = old?.image ?? `/projects/drive/${rec.slug}/${String(next).padStart(2, '0')}.webp`;
      const abs = join(publicDir, image);
      if (old && old.version === version && existsSync(abs)) {
        old.name = f.name;
        continue;
      }
      if (old) for (const w of VARIANT_WIDTHS) rmSync(variantPath(abs, w), { force: true }); // our own stale copies
      try {
        await optimizeImage(await src.download(f), imageMime(f), abs);
      } catch (e) {
        warn(`„${folder.name}/${f.name}“ не се чете като снимка (${e.message}); пропусната`);
        continue;
      }
      written++;
      if (old) Object.assign(old, { name: f.name, version });
      else {
        rec.drive_files.push({ id: f.id, name: f.name, version, image });
        next++;
      }
      console.log(`  ${folder.name}/${f.name} → ${image}`);
    }
    rec.drive_files.sort(byName);
    if (isNew && rec.drive_files.length < MIN_PHOTOS) {
      warn(`„${folder.name}“: под ${MIN_PHOTOS} четими снимки; проектът чака`);
      return 0;
    }
    pendingVideos.push({ folder, rec, videos });

    if (fields) {
      const f = fields;
      let category = matchCategory(f.category);
      let categorySource = 'описание';
      if (f.category && !category) warn(`„${folder.name}“: категория „${f.category}“ не е от ${CATEGORIES.join(' / ')}`);
      if (!category && rec.category) ({ category, category_source: categorySource } = rec); // keep the one given before
      if (!category) {
        category = await jevCategory(folderTitle(folder.name), join(publicDir, coverOf(rec).image));
        categorySource = 'jev';
        if (!category) {
          category = DEFAULT_CATEGORY;
          categorySource = 'по подразбиране';
          warn(`„${folder.name}“: няма категория; сложена е „${DEFAULT_CATEGORY}“ (поправя се в описанието)`);
        }
      }
      let map = null;
      if (f.maps) {
        if (/^https:\/\/www\.google\.com\/maps\/embed\?/.test(f.maps)) map = f.maps;
        else warn(`„${folder.name}“: Google Maps линкът не е за вграждане (https://www.google.com/maps/embed?…); картата е по локацията`);
      }
      const subtitle = f.subtitle ? shortSubtitle(f.subtitle) : null;
      if (subtitle && subtitle !== clean(f.subtitle)) warn(`„${folder.name}“: подзаглавието е над ${SUBTITLE_MAX} знака; на сайта е „${subtitle}“`);
      Object.assign(rec, {
        title: f.title,
        subtitle,
        category,
        category_source: categorySource,
        location: f.location || folderTitle(folder.name),
        client: f.client || null,
        scope: f.scope || null,
        description: f.description || null,
        map_embed_url: map,
        partner_url: /^https?:\/\//.test(f.partner ?? '') ? f.partner : null,
        // Not \b: in JS it only knows Latin letters, so „да“ never matched.
        featured: /^да(?!\p{L})/iu.test(f.featured ?? ''),
        protocol: protocolFrom(f),
      });
    }
    const order = folderOrder(folder.name);
    if (order === null) delete rec.order;
    else rec.order = order;
    rec.drive_folder_name = folder.name;
    rec.drive_description = descVersion;
    const cover = coverOf(rec);
    rec.cover_image_url = cover.image;
    rec.gallery_image_urls = rec.drive_files.filter((x) => x !== cover).map((x) => x.image);
    if (isNew) {
      records.push(rec);
      console.log(`нов проект ${rec.id} „${rec.title}“ (${rec.category}, ${rec.drive_files.length} снимки)`);
    }
    return written;
  }

  /**
   * Videos: after the photos of all folders, never the cover, not counted
   * for MIN_PHOTOS. Same rules as the photos (new or changed only, nothing
   * deleted). A video is downloaded to a temp file as it comes; one that does
   * not fit in the time left is not started (or is stopped) and waits for the
   * next run. A video that cannot be made under maxVideoBytes, or was stopped
   * by the time limit in videoTries runs, is given up with one warning and
   * remembered in drive_videos (failed: { version, reason, tries }), so it is
   * not tried again every day; a new file in Drive (new version) is.
   */
  function noteMissingVideos({ folder, rec, videos }) {
    const listed = new Set(videos.map((f) => f.id));
    for (const v of rec.drive_videos ?? []) {
      if (!listed.has(v.id) && v.video) warn(`„${folder.name}/${v.name}“ я няма в Drive; видеото остава на сайта`);
    }
  }
  async function fillVideo({ folder, rec, f }) {
    const had = (rec.drive_videos ??= []);
    const old = had.find((v) => v.id === f.id);
    const version = fileVersion(f);
    if (old?.video && old.version === version && existsSync(join(publicDir, old.video))) {
      old.name = f.name;
      return;
    }
    if (old?.failed?.version === version && (old.failed.reason === 'size' || old.failed.tries >= videoTries)) {
      console.log(`  ${folder.name}/${f.name}: пропуснато (${old.failed.reason === 'size' ? 'твърде голямо' : 'не се побира в лимита на времето'}), докато файлът в Drive не се смени`);
      return;
    }
    const left = deadline - Date.now();
    if (left <= 0) {
      videosLeft++;
      console.log(`  ${folder.name}/${f.name}: видеото остава за следващия пуск (лимит на времето)`);
      return;
    }
    // Remembered as failed; warns once: when it is given up.
    const fail = (reason, message) => {
      const tries = reason === 'time' && old?.failed?.reason === 'time' && old.failed.version === version ? old.failed.tries + 1 : 1;
      const failed = { version, reason, ...(reason === 'time' && { tries }) };
      if (old) Object.assign(old, { name: f.name, failed });
      else had.push({ id: f.id, name: f.name, failed });
      if (reason === 'size' || tries >= videoTries) warn(message(tries));
      else videosLeft++;
      publishVideos(rec);
    };
    const signal = Number.isFinite(left) ? AbortSignal.timeout(left) : undefined;
    const tmp = mkdtempSync(join(tmpdir(), 'sync-video-'));
    const n = Math.max(0, ...had.filter((v) => v.video).map((v) => Number(v.video.match(/v(\d+)\.mp4$/)[1]))) + 1;
    const video = old?.video ?? `/projects/drive/${rec.slug}/v${String(n).padStart(2, '0')}.mp4`;
    let made;
    try {
      const raw = join(tmp, `in${extname(f.name).toLowerCase() || '.mp4'}`);
      if (src.downloadTo) await src.downloadTo(f, raw, signal);
      else writeFileSync(raw, await src.download(f));
      made = await optimizeVideo(raw, join(publicDir, video), { audio: true, signal, maxBytes: maxVideoBytes });
    } catch (e) {
      if (e.code === 'VIDEO_TOO_BIG') {
        fail('size', () => `„${folder.name}/${f.name}“: видеото е твърде голямо за сайта (${e.message}); пропуснато, докато файлът в Drive не се смени. Качете по-кратко видео (до ~10 мин) или го разделете`);
      } else if (signal?.aborted) {
        console.log(`  ${folder.name}/${f.name}: видеото не стигна до лимита на времето; остава за следващия пуск`);
        fail('time', (tries) => `„${folder.name}/${f.name}“: видеото не се побира в лимита на времето (${tries} пуска); пропуснато, докато файлът в Drive не се смени. Качете по-кратко видео`);
      } else warn(`„${folder.name}/${f.name}“ не се чете като видео (${e.message}); пропуснато`);
      return;
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
    videosWritten++;
    const entry = { name: f.name, version, video, poster: video.replace(/\.mp4$/, '.webp'), width: made.width, height: made.height, duration: made.duration };
    if (old) {
      Object.assign(old, entry);
      delete old.failed;
    } else had.push({ id: f.id, ...entry });
    publishVideos(rec);
    console.log(`  ${folder.name}/${f.name} → ${video} (${(made.before / 1048576).toFixed(1)} → ${(made.bytes / 1048576).toFixed(1)} MB)`);
  }
  /** rec.videos (the page) from the made ones; no key while there are none. */
  function publishVideos(rec) {
    rec.drive_videos.sort(byName);
    const made = rec.drive_videos.filter((v) => v.video);
    if (made.length) rec.videos = made.map((v) => ({ src: v.video, poster: v.poster, width: v.width, height: v.height, duration: v.duration }));
    else delete rec.videos;
  }

  // Stable key order, so the same data always gives the same text.
  function dataText() {
    const ORDER = ['id', 'slug', 'title', 'subtitle', 'category', 'category_source', 'location', 'client', 'scope', 'description',
      'cover_image_url', 'gallery_image_urls', 'videos', 'map_embed_url', 'partner_url', 'featured', 'order', 'protocol',
      'drive_folder_id', 'drive_folder_name', 'drive_description', 'drive_files', 'drive_videos'];
    return `${JSON.stringify(
      [...records].sort((a, b) => a.id - b.id).map((r) => Object.fromEntries(ORDER.filter((k) => k in r).map((k) => [k, r[k]]))),
      null, 2,
    )}\n`;
  }
  const dataChanged = lastText !== before;
  const changed = dataChanged || imagesWritten > 0 || videosWritten > 0;
  console.log(changed
    ? `sync-drive: ${records.length} проекта от Drive, ${imagesWritten} нови снимки, ${videosWritten} нови видеа${dataChanged ? ', данните са обновени' : ''}`
    : 'sync-drive: нищо ново');
  if (warnings.length) console.log(`sync-drive: ${warnings.length} предупреждения`);
  if (videosLeft) console.log(`sync-drive: ${videosLeft} видеа остават за следващия пуск`);
  return { changed, records, warnings: [...warnings], imagesWritten, videosWritten, done: stoppedAt < 0 && videosLeft === 0 };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  try {
    await sync({
      source: opt('--source'),
      out: opt('--out') ?? REPO,
      folderId: opt('--folder') ?? DRIVE_FOLDER_ID,
      maxProjects: Number(opt('--max-projects') ?? Infinity),
      maxMinutes: Number(opt('--max-minutes') ?? Infinity),
    });
  } catch (e) {
    console.error(`sync-drive: ${e.message}`);
    process.exit(1);
  }
}
