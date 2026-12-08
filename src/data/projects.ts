import legacy from './legacy-projects.json';
import drive from './drive-projects.json';
import { localAsset } from './assets';
import { sortProjects } from './project-order.mjs';
import subtitles from './project-subtitles.json';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// ─── Categories ──────────────────────────────────────────────────
// Every record in legacy-projects.json carries an explicit `category`.
// Nothing is guessed from the title: the filter on /proekti, the chips,
// the per-category counts on /uslugi and the related projects on the
// detail page all read this one field.
export const projectCategories = [
  'Жилищни сгради',
  'Хотели и туризъм',
  'Обществени сгради',
  'Инфраструктура',
  'Паркове и детски площадки',
] as const;

export type ProjectCategory = (typeof projectCategories)[number];

function toCategory(id: number, value: string | undefined): ProjectCategory {
  const found = projectCategories.find((c) => c === value);
  if (!found) {
    throw new Error(`project ${id} has no valid category (got ${JSON.stringify(value)})`);
  }
  return found;
}

export interface Project {
  id: number;
  slug: string;
  title: string;
  /** One line under the title on the project page (≤ 80 characters). */
  subtitle: string | null;
  category: ProjectCategory;
  location: string | null;
  client: string | null;
  scope: string | null;
  description: string | null;
  coverImageUrl: string | null;
  galleryImageUrls: string[];
  /** Videos from the Drive folder (H.264 MP4 + WebP poster), shown after the photos. */
  videos: ProjectVideo[];
  mapEmbedUrl: string | null;
  partnerUrl: string | null;
  partnerLogoUrl: string | null;
  featured?: boolean;
  /** Brought in from Google Drive (scripts/sync-drive.mjs), not one of the 55 old-site pages. */
  fromDrive?: boolean;
  /** Place on the projects page, from a Drive folder named „1. …“ (the number is not shown). */
  order?: number;
}

export interface ProjectVideo {
  src: string;
  poster: string;
  width: number;
  height: number;
  /** Seconds. */
  duration: number;
}

interface LegacyRecord {
  id: number;
  slug: string;
  title: string;
  category?: string;
  location: string | null;
  client: string | null;
  scope: string | null;
  description: string | null;
  cover_image_url: string | null;
  gallery_image_urls: string[];
  map_embed_url?: string | null;
  partner_url?: string | null;
  partner_logo_url?: string | null;
}

const FEATURED_IDS = new Set([1, 7, 5, 3, 8, 14, 41, 53]);

// The legacy record keeps the old-site image URLs as data; every one is
// served from our own copy under public/ (see ./assets).
function fromLegacy(r: LegacyRecord): Project {
  return {
    id: r.id,
    slug: r.slug,
    title: r.title,
    subtitle: subtitleOf(r.id),
    category: toCategory(r.id, r.category),
    location: r.location,
    client: r.client,
    scope: r.scope,
    description: r.description,
    coverImageUrl: r.cover_image_url ? localAsset(r.cover_image_url) : null,
    galleryImageUrls: r.gallery_image_urls.map(localAsset),
    videos: [],
    mapEmbedUrl: r.map_embed_url ?? null,
    partnerUrl: r.partner_url ?? null,
    partnerLogoUrl: r.partner_logo_url ? localAsset(r.partner_logo_url) : null,
    featured: FEATURED_IDS.has(r.id),
  };
}

// Projects brought in from Google Drive by scripts/sync-drive.mjs: same
// fields as the old-site records, but the photos are already our own files
// under public/projects/drive/ (WebP with the srcset copies).
interface DriveRecord extends LegacyRecord {
  featured?: boolean;
  videos?: ProjectVideo[];
  protocol?: ProjectProtocol | null;
  order?: number;
  subtitle?: string | null;
}

// Subtitle: the one written in the Drive description wins; else the one in
// project-subtitles.json (written for the projects already on the site).
const SUBTITLE_MAX = 80;
const subtitleMap = subtitles as Record<string, string>;
function subtitleOf(id: number, fromDescription?: string | null): string | null {
  const s = fromDescription || subtitleMap[String(id)] || null;
  if (s && s.length > SUBTITLE_MAX) throw new Error(`project ${id}: subtitle over ${SUBTITLE_MAX} characters: ${s}`);
  return s;
}

const publicDir = fileURLToPath(new URL('../../public', import.meta.url));
function driveFile(id: number, path: string): string {
  if (!existsSync(publicDir + path)) {
    throw new Error(`drive-projects.json: project ${id}: ${path} is missing from public/; run scripts/sync-drive.mjs`);
  }
  return path;
}

function fromDrive(r: DriveRecord): Project {
  return {
    id: r.id,
    slug: r.slug,
    title: r.title,
    subtitle: subtitleOf(r.id, r.subtitle),
    category: toCategory(r.id, r.category),
    location: r.location,
    client: r.client,
    scope: r.scope,
    description: r.description,
    coverImageUrl: r.cover_image_url ? driveFile(r.id, r.cover_image_url) : null,
    galleryImageUrls: r.gallery_image_urls.map((p) => driveFile(r.id, p)),
    videos: (r.videos ?? []).map((v) => ({ ...v, src: driveFile(r.id, v.src), poster: driveFile(r.id, v.poster) })),
    mapEmbedUrl: r.map_embed_url ?? null,
    partnerUrl: r.partner_url ?? null,
    partnerLogoUrl: null,
    featured: r.featured === true,
    fromDrive: true,
    ...(typeof r.order === 'number' ? { order: r.order } : {}),
  };
}

const driveRecords = drive as unknown as DriveRecord[];

// Numbered Drive folders first, then the other Drive projects (newest first),
// then the 55 of the old site: see project-order.mjs.
export const projects: Project[] = sortProjects([
  ...(legacy as LegacyRecord[]).map(fromLegacy),
  ...driveRecords.map(fromDrive),
]);
if (new Set(projects.map((p) => p.id)).size !== projects.length || new Set(projects.map((p) => p.slug)).size !== projects.length) {
  throw new Error('projects: two projects share an id or a slug');
}
for (const id of Object.keys(subtitleMap)) {
  if (!projects.some((p) => String(p.id) === id)) throw new Error(`project-subtitles.json: no project ${id}`);
}

export const featuredProjects: Project[] = projects.filter((p) => p.featured);

export function getProjectBySlug(slug: string): Project | undefined {
  return projects.find((p) => p.slug === slug);
}


// ─── Project Protocol (technical sheet) ──────────────────────────
// Premium "ПРОТОКОЛ" band shown between hero and gallery on the
// detail page. Metrics are the 3-4 big numerical callouts; records
// are the smaller monospaced document references below. All values
// are strings (already formatted for display).
//
// Only real, client-confirmed data goes here (rechnik §4). A project
// without an entry shows no protocol section, no year in the running
// head and no metrics in its meta description / JSON-LD.

export interface ProtocolMetric {
  value: string;
  label: string;
  sublabel?: string;
}

export interface ProtocolRecord {
  label: string;
  value: string;
}

export interface ProjectProtocol {
  metrics: ProtocolMetric[];
  records: ProtocolRecord[];
}

// Drive projects carry the numbers the client filled in the template.
const PROJECT_PROTOCOLS: Record<number, ProjectProtocol> = Object.fromEntries(
  driveRecords.filter((r) => r.protocol).map((r) => [r.id, r.protocol as ProjectProtocol]),
);

export function getProtocol(project: Project): ProjectProtocol | null {
  return PROJECT_PROTOCOLS[project.id] ?? null;
}
