// Tests for scripts/sync-drive.mjs on a local folder that stands in for Drive
// (tests/fixtures/drive: one folder with the filled-in template and HEIC
// photos, one with JPEGs only). Each test works on its own copy in a temp
// directory and writes src/ and public/ there, never into the repo.
//
//   node --test tests/
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { sync, slugify, folderTitle, matchCategory, localSource, toWebp, heicIsP3, docxItems, parseDescription } from '../scripts/sync-drive.mjs';

const FIXTURE = new URL('./fixtures/drive', import.meta.url).pathname;
const A = 'Смолян, Тестов обект';
const B = 'Тест,Само снимки';
const dirs = [];
const savedKey = process.env.OPENROUTER_API_KEY;

before(() => { delete process.env.OPENROUTER_API_KEY; delete process.env.JEV_URL; });
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  if (savedKey !== undefined) process.env.OPENROUTER_API_KEY = savedKey;
});

/** A fresh copy of the fixture and an empty output folder. */
function setup() {
  const d = mkdtempSync(join(tmpdir(), 'sync-drive-'));
  dirs.push(d);
  cpSync(FIXTURE, join(d, 'drive'), { recursive: true });
  return { src: join(d, 'drive'), out: join(d, 'out'), d };
}
const data = (out) => JSON.parse(readFileSync(join(out, 'src/data/drive-projects.json'), 'utf8'));
const quiet = async (fn) => {
  const [log, warn] = [console.log, console.warn];
  console.log = console.warn = () => {};
  try { return await fn(); } finally { [console.log, console.warn] = [log, warn]; }
};
const run = (src, out) => quiet(() => sync({ source: src, out }));
/** path → md5 of every file under dir */
function snapshot(dir) {
  const out = {};
  const walk = (p) => {
    for (const n of readdirSync(p)) {
      const f = join(p, n);
      if (statSync(f).isDirectory()) walk(f);
      else out[f.slice(dir.length)] = createHash('md5').update(readFileSync(f)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

test('D1: a new folder becomes a project with the fields of the description and WebP photos', async () => {
  const { src, out } = setup();
  const res = await run(src, out);
  assert.equal(res.changed, true);
  const [a, b] = data(out);

  assert.equal(a.id, 56, 'first Drive project comes after the 55 old ones');
  assert.equal(b.id, 57);
  assert.equal(a.slug, 'zhilishtna-sgrada-test-smolyan');
  assert.equal(a.title, 'Жилищна сграда Тест, Смолян');
  assert.equal(a.location, 'гр. Смолян, кв. Нов център');
  assert.equal(a.client, '„Тест Инвест“ ООД');
  assert.equal(a.scope, 'Груб строеж, ВиК, Ел');
  assert.equal(a.category, 'Обществени сгради', 'category in lower case is accepted');
  assert.equal(a.description, 'Тестова четириетажна сграда с подземен паркинг. Изпълнена от груб строеж до Акт 16.');
  assert.equal(a.partner_url, 'https://example.com');
  assert.equal(a.map_embed_url, null, 'the gray sample text of the template is not a value');
  assert.equal(a.featured, false);
  assert.deepEqual(a.protocol, {
    metrics: [
      { value: '2 400', label: 'м² РЗП' },
      { value: '16', label: 'месеца', sublabel: 'срок' },
      { value: '32', label: 'стаи' },
    ],
    records: [
      { label: 'Година на завършване', value: '2025' },
      { label: 'Статус', value: 'завършен' },
      { label: 'Акт 16', value: 'декември 2025' },
    ],
  }, 'only the filled-in numbers; the unfilled rows (Гаранция, Разрешение, 2nd показател) are left out');

  // Cover: the file called cover*; otherwise the first by name.
  assert.equal(a.cover_image_url, '/projects/drive/zhilishtna-sgrada-test-smolyan/01.webp');
  assert.deepEqual(a.gallery_image_urls, ['/projects/drive/zhilishtna-sgrada-test-smolyan/02.webp']);
  assert.equal(b.cover_image_url, '/projects/drive/test-samo-snimki/01.webp');
  assert.deepEqual(b.gallery_image_urls, ['/projects/drive/test-samo-snimki/02.webp']);

  for (const r of [a, b]) {
    for (const p of [r.cover_image_url, ...r.gallery_image_urls]) {
      const file = join(out, 'public', p);
      const m = await sharp(file).metadata();
      assert.equal(m.format, 'webp', p);
      // Every fixture photo is 1800×1200 upright with a red band near the top;
      // two of them are stored sideways with EXIF/HEIC orientation 6.
      assert.deepEqual([m.width, m.height], [1800, 1200], `${p} is upright`);
      assert.equal(m.exif, undefined, `${p} has no metadata`);
      const { data: px } = await sharp(file).extract({ left: 900, top: 200, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
      assert.ok(px[0] > 150 && px[1] < 90, `${p}: the red band is at the top (got ${[...px]})`);
      for (const w of [640, 1024]) {
        const v = await sharp(file.replace(/\.webp$/, `-${w}w.webp`)).metadata();
        assert.equal(v.width, w, `${p} has its ${w}w copy`);
      }
    }
  }
});

test('long side is at most 2400 px', async () => {
  const { src, out } = setup();
  await sharp({ create: { width: 4000, height: 3000, channels: 3, background: '#778899' } }).jpeg().toFile(join(src, B, 'IMG_1003.jpg'));
  await run(src, out);
  const m = await sharp(join(out, 'public/projects/drive/test-samo-snimki/03.webp')).metadata();
  assert.deepEqual([m.width, m.height], [2400, 1800]);
});

test('without a description the title and the location are the folder name', async () => {
  const { src, out } = setup();
  await run(src, out);
  const b = data(out)[1];
  assert.equal(b.title, 'Тест, Само снимки', 'trimmed, one space after the comma');
  assert.equal(b.location, 'Тест, Само снимки');
  assert.equal(b.slug, 'test-samo-snimki');
  assert.equal(b.description, null);
  assert.equal(b.protocol, null);
});

test('a description without a title: the title is the folder name', async () => {
  const { src, out } = setup();
  writeFileSync(join(src, B, 'opisanie.txt'), 'Възложител: Община Тест\nКатегория: Инфраструктура\nОписание: Ремонт на улица.\nВтори ред.\n');
  await run(src, out);
  const b = data(out)[1];
  assert.equal(b.title, 'Тест, Само снимки');
  assert.equal(b.client, 'Община Тест');
  assert.equal(b.category, 'Инфраструктура');
  assert.equal(b.description, 'Ремонт на улица. Втори ред.');
});

test('D2: a second run without changes writes nothing', async () => {
  const { src, out } = setup();
  await run(src, out);
  const first = snapshot(out);
  const res = await run(src, out);
  assert.equal(res.changed, false);
  assert.equal(res.imagesWritten, 0);
  assert.deepEqual(snapshot(out), first);
});

test('D2: a new photo in an old folder is added to the gallery; the old ones are not touched', async () => {
  const { src, out } = setup();
  await run(src, out);
  const first = snapshot(out);
  copyFileSync(join(src, B, 'IMG_1001.jpg'), join(src, B, 'IMG_1003.jpg'));
  const res = await run(src, out);
  assert.equal(res.imagesWritten, 1, 'only the new photo is converted');
  const b = data(out)[1];
  assert.equal(b.id, 57);
  assert.equal(b.slug, 'test-samo-snimki');
  assert.deepEqual(b.gallery_image_urls, ['/projects/drive/test-samo-snimki/02.webp', '/projects/drive/test-samo-snimki/03.webp']);
  const now = snapshot(out);
  for (const [f, h] of Object.entries(first)) if (!f.endsWith('.json')) assert.equal(now[f], h, `${f} unchanged`);
});

test('a folder gone from Drive is not deleted, only warned about', async () => {
  const { src, out } = setup();
  await run(src, out);
  const first = snapshot(out);
  rmSync(join(src, B), { recursive: true });
  rmSync(join(src, A, 'IMG_0002.HEIC'));
  const res = await run(src, out);
  assert.equal(res.changed, false);
  assert.deepEqual(snapshot(out), first, 'no file removed or changed');
  assert.equal(data(out).length, 2);
  assert.ok(res.warnings.some((w) => w.includes(B) && w.includes('няма в Drive')), res.warnings.join('\n'));
  assert.ok(res.warnings.some((w) => w.includes('IMG_0002.HEIC') && w.includes('няма в Drive')), res.warnings.join('\n'));
});

test('a category that is not one of the five falls back to the default, with a warning', async () => {
  const { src, out } = setup();
  writeFileSync(join(src, B, 'opisanie.txt'), 'Заглавие: Склад Тест\nКатегория: Складове\n');
  const res = await run(src, out);
  const b = data(out)[1];
  assert.equal(b.title, 'Склад Тест');
  assert.equal(b.category, 'Жилищни сгради');
  assert.equal(b.category_source, 'по подразбиране');
  assert.ok(res.warnings.some((w) => w.includes('Складове')));
  assert.ok(res.warnings.some((w) => w.includes('няма категория')));
});

test('no category and a Jev key: Jev picks it from the folder name and the cover', async () => {
  const { src, out } = setup();
  let asked = null;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      asked = { auth: req.headers.authorization, body: JSON.parse(body) };
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ answers: { category: { type: 'choice', choice: 'hoteli', confidence: 0.9 } } }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  process.env.OPENROUTER_API_KEY = 'test-key';
  process.env.JEV_URL = `http://127.0.0.1:${server.address().port}/api/alpha/decisions`;
  try {
    await run(src, out);
  } finally {
    delete process.env.OPENROUTER_API_KEY;
    delete process.env.JEV_URL;
    server.close();
  }
  const b = data(out)[1];
  assert.equal(b.category, 'Хотели и туризъм');
  assert.equal(b.category_source, 'jev');
  assert.equal(asked.auth, 'Bearer test-key');
  assert.equal(asked.body.model, '~typesafe/jev-latest');
  assert.equal(asked.body.questions.category.type, 'choice');
  assert.match(asked.body.state[0], /Тест, Само снимки/);
  assert.match(asked.body.state[1].image_url.url, /^data:image\/jpeg;base64,/);
  assert.equal(data(out)[0].category, 'Обществени сгради', 'Jev is not asked when the description has a category');

  // The category stays on the next run (no key now): no change.
  const again = await run(src, out);
  assert.equal(again.changed, false);
  assert.equal(data(out)[1].category, 'Хотели и туризъм');

  // A description without a category is added later: the category given
  // before stays (Jev is not reachable now, the default would be wrong).
  writeFileSync(join(src, B, 'opisanie.txt'), 'Възложител: Тест ЕООД\n');
  await run(src, out);
  assert.equal(data(out)[1].client, 'Тест ЕООД');
  assert.equal(data(out)[1].category, 'Хотели и туризъм');
});

test('a folder with one photo waits', async () => {
  const { src, out } = setup();
  rmSync(join(src, B, 'IMG_1002.jpg'));
  await run(src, out);
  assert.deepEqual(data(out).map((r) => r.id), [56]);
});

test('helpers: folder title, slug, category', () => {
  assert.equal(folderTitle('  Старосел,Хотел 2 '), 'Старосел, Хотел 2');
  assert.equal(folderTitle('София ,  Бояна'), 'София, Бояна');
  assert.equal(slugify('База за отдих Езерата, Смолян'), 'baza-za-otdih-ezerata-smolyan');
  assert.equal(slugify('Жилищна сграда в София, ул. С. Врачански 143'), 'zhilishtna-sgrada-v-sofiya-ul-s-vrachanski-143');
  assert.equal(matchCategory('хотели и туризъм'), 'Хотели и туризъм');
  assert.equal(matchCategory('Паркове и детски площадки'), 'Паркове и детски площадки');
  assert.equal(matchCategory('изберете една: Жилищни сгради / Инфраструктура'), null);
  assert.equal(matchCategory('Складове'), null);
  // Short forms the office writes.
  for (const [v, c] of [
    ['Хотели', 'Хотели и туризъм'], ['хотел', 'Хотели и туризъм'], ['Туризъм', 'Хотели и туризъм'],
    ['Жилищни', 'Жилищни сгради'], ['Жилищна сграда', 'Жилищни сгради'],
    ['Обществени', 'Обществени сгради'], ['обществена сграда', 'Обществени сгради'],
    ['Инфраструктура', 'Инфраструктура'], ['инфраструктурен обект', 'Инфраструктура'],
    ['Паркове', 'Паркове и детски площадки'], ['Детска площадка', 'Паркове и детски площадки'], ['парк', 'Паркове и детски площадки'],
  ]) assert.equal(matchCategory(v), c, v);
  assert.equal(matchCategory('Хотел и жилищна сграда'), null, 'two categories: none');
});

// The template the office fills in (docs/drive-shablon-proekt.docx) and the
// same template filled with sample values, both made by
// scripts/make-project-template-docx.py.
const TEMPLATE = new URL('../docs/drive-shablon-proekt.docx', import.meta.url).pathname;
const FILLED = new URL('./fixtures/shablon-popalnen.docx', import.meta.url).pathname;

test('the empty template gives no values: all its gray sample text is skipped', () => {
  const f = parseDescription(docxItems(readFileSync(TEMPLATE)));
  assert.deepEqual(f, { other: [] });
});

test('the filled-in template: every field comes back, „Категория: Хотели“ is Хотели и туризъм', () => {
  const f = parseDescription(docxItems(readFileSync(FILLED)));
  assert.deepEqual(f, {
    other: ['паркоместа: 14'],
    title: 'Жилищна сграда с подземен паркинг',
    subtitle: 'Четириетажна сграда с 12 апартамента в кв. Устово',
    location: 'гр. Смолян, кв. Устово',
    client: 'Примерна фирма ЕООД',
    scope: 'Груб строеж, фасада, покрив',
    category: 'Хотели',
    year: '2025',
    status: 'завършен',
    rzp: '2 400',
    term: '16',
    act16: 'декември 2025',
    warranty: 'до 2035',
    permit: '№ 45/2023 г.',
    partner: 'https://example.com',
    featured: 'да',
    description: 'Четириетажна сграда с 12 апартамента, изпълнена от груб строеж до Акт 16.',
  });
  assert.equal(matchCategory(f.category), 'Хотели и туризъм');
});

test('the template says what the code does: five categories, no AI, no Maps link, „корица“, 2 photos, HEIC', () => {
  const text = docxItems(readFileSync(TEMPLATE)).map((it) => (it.row ? it.row.join(' ') : it.text)).join('\n');
  for (const c of ['Жилищни сгради', 'Хотели и туризъм', 'Обществени сгради', 'Инфраструктура', 'Паркове и детски площадки'])
    assert.ok(text.includes(c), c);
  assert.doesNotMatch(text, /\bAI\b|изкуствен|Google Maps|cover\.jpg|Минимум 4|JPG или PNG/);
  assert.match(text, /корица/);
  assert.match(text, /Поне 2 снимки/);
  assert.match(text, /HEIC/);
  assert.match(text, /дословно|точно както е написан/);
  assert.match(text, /Подзаглавие/);
  assert.match(text, /до 80 знака/);
  assert.match(text, /„1\. Смолян/, 'the folder number that orders the projects page');
  assert.doesNotMatch(text, /без дати и номера|Видео не се показва/);
});

test('photos in a subfolder are not brought in, only a warning names the subfolder', async () => {
  const { src, out } = setup();
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(src, B, 'снимки'));
  copyFileSync(join(src, B, 'IMG_1001.jpg'), join(src, B, 'снимки', 'IMG_2001.jpg'));
  const res = await run(src, out);
  const b = data(out)[1];
  assert.equal(b.drive_files.length, 2, 'only the two photos at the top');
  assert.deepEqual(res.warnings.filter((w) => w.includes('подпапка')), [`„${B}/снимки“ е подпапка; снимките в нея не се вземат (сложете ги направо в „${B}“)`]);
});

test('a folder with the filled-in template is published with its fields', async () => {
  const { src, out } = setup();
  copyFileSync(FILLED, join(src, B, 'opisanie.docx'));
  const res = await run(src, out);
  const b = data(out)[1];
  assert.equal(b.title, 'Жилищна сграда с подземен паркинг');
  assert.equal(b.category, 'Хотели и туризъм');
  assert.equal(b.category_source, 'описание');
  assert.equal(b.featured, true);
  assert.equal(b.description, 'Четириетажна сграда с 12 апартамента, изпълнена от груб строеж до Акт 16.');
  assert.deepEqual(res.warnings, []);
});

test('a new project never takes an id or slug that is already used', async () => {
  const { src, out } = setup();
  const legacy = JSON.parse(readFileSync(new URL('../src/data/legacy-projects.json', import.meta.url), 'utf8'));
  writeFileSync(join(src, B, 'opisanie.txt'), `Заглавие: ${legacy[0].title}\n`);
  await run(src, out);
  const b = data(out)[1];
  assert.equal(b.slug, `${legacy[0].slug}-2`);
  assert.ok(!legacy.some((r) => r.id === b.id));
  assert.ok(existsSync(join(out, 'public', b.cover_image_url)));
});

test('the cover is the file called cover*/корица*, not the first by name', async () => {
  const { src, out } = setup();
  const { renameSync } = await import('node:fs');
  renameSync(join(src, B, 'IMG_1001.jpg'), join(src, B, 'a.jpg'));
  renameSync(join(src, B, 'IMG_1002.jpg'), join(src, B, 'Cover.jpg'));
  await run(src, out);
  const b = data(out)[1];
  const cover = b.drive_files.find((f) => f.name === 'Cover.jpg').image;
  assert.equal(b.cover_image_url, cover);
  assert.deepEqual(b.gallery_image_urls, [b.drive_files.find((f) => f.name === 'a.jpg').image]);
});

test('a published cover stays when a new photo sorts before it; a new „корица“ file takes over', async () => {
  const { src, out } = setup();
  await run(src, out);
  const first = data(out)[1];
  assert.equal(first.cover_image_url, '/projects/drive/test-samo-snimki/01.webp'); // IMG_1001, first by name
  // Another phone: DSC_ sorts before IMG_.
  copyFileSync(join(src, B, 'IMG_1002.jpg'), join(src, B, 'DSC_0001.jpg'));
  await run(src, out);
  const second = data(out)[1];
  assert.equal(second.cover_image_url, first.cover_image_url, 'the cover did not change');
  // The gallery stays in name order: the new DSC_ photo (03) comes first.
  assert.deepEqual(second.gallery_image_urls, ['/projects/drive/test-samo-snimki/03.webp', '/projects/drive/test-samo-snimki/02.webp']);
  // The office names a photo „корица“: it becomes the cover, the old one goes to the gallery.
  copyFileSync(join(src, B, 'IMG_1002.jpg'), join(src, B, 'корица.jpg'));
  await run(src, out);
  const third = data(out)[1];
  const named = third.drive_files.find((f) => f.name === 'корица.jpg').image;
  assert.equal(third.cover_image_url, named);
  assert.ok(third.gallery_image_urls.includes(first.cover_image_url));
  assert.ok(!third.gallery_image_urls.includes(named));
});

/**
 * Like Drive: the folder keeps its id when it is renamed. ids: folder name →
 * Drive id; file ids are "<folder id>/<file name>".
 */
function driveLike(dir, ids) {
  const local = localSource(dir);
  return {
    folders: async () => (await local.folders()).map((f) => ({ ...f, id: ids[f.name] })),
    files: async (f) => (await local.files(f)).map((x) => ({ ...x, id: `${f.id}/${x.name}` })),
    download: local.download,
  };
}
const runWith = (source, out, opts = {}) => quiet(() => sync({ source, out, ...opts }));

test('a renamed folder keeps its id and address; the title follows the new name', async () => {
  const { src, out } = setup();
  const { renameSync } = await import('node:fs');
  await runWith(driveLike(src, { [A]: 'idA', [B]: 'idB' }), out);
  const first = data(out)[1];
  renameSync(join(src, B), join(src, 'Тест, Ново име'));
  const res = await runWith(driveLike(src, { [A]: 'idA', 'Тест, Ново име': 'idB' }), out);
  const b = data(out)[1];
  assert.equal(b.id, first.id);
  assert.equal(b.slug, first.slug, 'the page address does not change');
  assert.equal(b.title, 'Тест, Ново име');
  assert.equal(res.imagesWritten, 0, 'no photo is downloaded again');
  assert.equal(data(out).length, 2);
});

test('a description with a title added later keeps id and address', async () => {
  const { src, out } = setup();
  const ids = { [A]: 'idA', [B]: 'idB' };
  await runWith(driveLike(src, ids), out);
  const first = data(out)[1];
  writeFileSync(join(src, B, 'opisanie.txt'), 'Заглавие: Съвсем друго заглавие\nКатегория: Инфраструктура\n');
  const res = await runWith(driveLike(src, ids), out);
  const b = data(out)[1];
  assert.equal(b.title, 'Съвсем друго заглавие');
  assert.equal(b.category, 'Инфраструктура');
  assert.equal(b.id, first.id);
  assert.equal(b.slug, first.slug);
  assert.equal(res.imagesWritten, 0);
});

test('a photo replaced in Drive (same file id, new md5) is converted again at the same address', async () => {
  const { src, out } = setup();
  await run(src, out);
  const before = snapshot(out);
  await sharp({ create: { width: 1800, height: 1200, channels: 3, background: '#335577' } }).jpeg().toFile(join(src, B, 'IMG_1002.jpg'));
  const res = await run(src, out);
  assert.equal(res.imagesWritten, 1);
  const b = data(out)[1];
  assert.deepEqual(b.gallery_image_urls, ['/projects/drive/test-samo-snimki/02.webp']);
  const now = snapshot(out);
  const f = '/public/projects/drive/test-samo-snimki/02.webp';
  assert.notEqual(now[f], before[f], 'the new photo replaced the old one');
  assert.notEqual(now[f.replace('.webp', '-640w.webp')], before[f.replace('.webp', '-640w.webp')], 'and its smaller copy');
  assert.equal(now['/public/projects/drive/test-samo-snimki/01.webp'], before['/public/projects/drive/test-samo-snimki/01.webp']);
});

test('a new folder with fewer than 2 readable photos leaves nothing behind', async () => {
  const { src, out } = setup();
  writeFileSync(join(src, B, 'IMG_1002.jpg'), 'not a photo');
  const res = await run(src, out);
  assert.deepEqual(data(out).map((r) => r.id), [56]);
  assert.ok(!existsSync(join(out, 'public/projects/drive/test-samo-snimki')), 'no orphan photos');
  assert.ok(res.warnings.some((w) => w.includes('IMG_1002.jpg')));
});

test('a limit stops cleanly after whole projects; the next run goes on', async () => {
  const { src, out } = setup();
  const r1 = await quiet(() => sync({ source: src, out, maxProjects: 1 }));
  assert.equal(r1.done, false);
  assert.deepEqual(data(out).map((r) => r.id), [56]);
  assert.ok(!existsSync(join(out, 'public/projects/drive/test-samo-snimki')), 'the second project is not started');
  const r2 = await quiet(() => sync({ source: src, out, maxProjects: 1 }));
  assert.equal(r2.done, true);
  assert.deepEqual(data(out).map((r) => r.id), [56, 57]);
  const r3 = await quiet(() => sync({ source: src, out, maxProjects: 1 }));
  assert.equal(r3.changed, false);
  // A time limit already passed: nothing is started.
  const { out: out2 } = setup();
  const r4 = await quiet(() => sync({ source: src, out: out2, maxMinutes: 0 }));
  assert.equal(r4.done, false);
  assert.equal(r4.changed, false);
});

test('a Display P3 HEIC (iPhone) keeps its colour: converted to sRGB', async () => {
  const { d } = setup();
  const color = new URL('./fixtures/color/', import.meta.url).pathname;
  const px = async (name) => {
    const buf = readFileSync(join(color, name));
    await toWebp(buf, 'image/heic', join(d, `${name}.webp`));
    return [...(await sharp(join(d, `${name}.webp`)).raw().toBuffer()).subarray(0, 3)];
  };
  // Both files hold the pixel (40, 200, 60); p3.heic carries a Display P3
  // profile. Reference sRGB value from LittleCMS (PIL ImageCms): (0, 204, 12).
  assert.equal(heicIsP3(readFileSync(join(color, 'p3.heic'))), true);
  assert.equal(heicIsP3(readFileSync(join(color, 'srgb.heic'))), false);
  const p3 = await px('p3.heic');
  const srgb = await px('srgb.heic');
  for (const [got, want] of [[p3, [0, 204, 12]], [srgb, [40, 200, 60]]]) {
    got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) <= 4, `got ${got}, want ${want}`));
  }
});

test('the workflow keeps its daily schedule alive and retries the push', () => {
  const yml = readFileSync(new URL('../.github/workflows/sync-drive.yml', import.meta.url), 'utf8');
  assert.match(yml, /actions: write/);
  assert.match(yml, /gh api -X PUT "?repos\/\$\{\{ github\.repository \}\}\/actions\/workflows\/sync-drive\.yml\/enable"?/);
  // The keepalive may fail (token rights, API down); the sync must still run.
  assert.match(yml, /- name: Графикът остава включен\n\s+continue-on-error: true/);
  assert.match(yml, /git pull --rebase/);
  assert.match(yml, /sync-drive\.mjs --max-minutes \d+/);
  // New commits from main after the rebase: built again before the push.
  assert.match(yml, /git pull --rebase[^\n]*\n[^\n]*rev-parse HEAD\)" != "\$before" \]; then npm run build \|\| exit 1/);
  // A red run opens (or comments on) one issue, so the owner gets an email.
  assert.match(yml, /issues: write/);
  assert.match(yml, /- name: Известие при червен пуск\n\s+if: failure\(\)/);
  assert.match(yml, /gh issue create/);
  // A manual run deploys even when the data is already in main (failed deploy retried).
  assert.match(yml, /- name: Качване във Vercel\n(\s+#[^\n]*\n)*\s+if: steps\.diff\.outputs\.changed == 'true' \|\| github\.event_name == 'workflow_dispatch'/);
});

test('a folder „1. Име“: order 1, the „1. “ is not in the title, location or address', async () => {
  const { src, out } = setup();
  const { renameSync } = await import('node:fs');
  renameSync(join(src, B), join(src, '1. Тест,Само снимки'));
  await run(src, out);
  const b = data(out).find((r) => r.drive_folder_name === '1. Тест,Само снимки');
  assert.equal(b.order, 1);
  assert.equal(b.title, 'Тест, Само снимки');
  assert.equal(b.location, 'Тест, Само снимки');
  assert.equal(b.slug, 'test-samo-snimki');
  assert.equal(data(out).find((r) => r !== b && r.drive_folder_name === A).order, undefined, 'a folder without a number has no order');
});

test('renumbering a folder changes only its order; taking the number off removes it', async () => {
  const { src, out } = setup();
  const { renameSync } = await import('node:fs');
  renameSync(join(src, B), join(src, '3. Тест,Само снимки'));
  await runWith(driveLike(src, { [A]: 'idA', '3. Тест,Само снимки': 'idB' }), out);
  const byB = () => data(out).find((r) => r.drive_folder_id === 'idB');
  const first = byB();
  assert.equal(first.order, 3);
  renameSync(join(src, '3. Тест,Само снимки'), join(src, '12. Тест,Само снимки'));
  let res = await runWith(driveLike(src, { [A]: 'idA', '12. Тест,Само снимки': 'idB' }), out);
  let b = byB();
  assert.equal(b.order, 12);
  assert.equal(b.slug, first.slug, 'the page address does not change');
  assert.equal(b.title, 'Тест, Само снимки');
  assert.equal(res.imagesWritten, 0, 'no photo is downloaded again');
  renameSync(join(src, '12. Тест,Само снимки'), join(src, 'Тест,Само снимки'));
  res = await runWith(driveLike(src, { [A]: 'idA', 'Тест,Само снимки': 'idB' }), out);
  b = byB();
  assert.equal('order' in b, false);
  assert.equal(b.slug, first.slug);
});

test('helpers: only „digits + dot“ at the start is an order number', async () => {
  const { folderOrder } = await import('../scripts/sync-drive.mjs');
  const cases = [
    ['1. Хотел Пампорово', 1, 'Хотел Пампорово'],
    ['  07.Къща, Смолян ', 7, 'Къща, Смолян'],
    ['12.  Училище', 12, 'Училище'],
    ['3 къщи в Устово', null, '3 къщи в Устово'],
    ['2.5 км път', null, '2.5 км път'],
    ['1.', null, '1.'],
    ['Блок 2. етап', null, 'Блок 2. етап'],
  ];
  for (const [name, order, title] of cases) {
    assert.equal(folderOrder(name), order, name);
    assert.equal(folderTitle(name), title, name);
  }
});

test('subtitle: from the description into the record; over 80 characters it is cut at a word, with a warning', async () => {
  const { shortSubtitle, SUBTITLE_MAX } = await import('../scripts/sync-drive.mjs');
  assert.equal(SUBTITLE_MAX, 80);
  assert.equal(shortSubtitle('  Къща с  басейн '), 'Къща с басейн');
  const long = 'Четириетажна жилищна сграда с подземен паркинг, магазини и офиси в самия център на гр. Смолян';
  const cut = shortSubtitle(long);
  assert.ok(cut.length <= 80, cut);
  assert.ok(cut.endsWith('…'));
  assert.ok(long.startsWith(cut.slice(0, -1)), 'cut at a word, nothing changed before it');
  assert.match(cut, /[^\s,]…$/);
  assert.ok(shortSubtitle('А'.repeat(120)).length <= 80, 'one very long word');

  const { src, out } = setup();
  writeFileSync(join(src, B, 'opisanie.txt'), `Заглавие: Къща Тест\nПодзаглавие: ${long}\n`);
  const warned = [];
  const w = console.warn;
  await quiet(async () => {
    console.warn = (m) => warned.push(m);
    try { await sync({ source: src, out }); } finally { console.warn = w; }
  });
  const b = data(out).find((r) => r.title === 'Къща Тест');
  assert.equal(b.subtitle, cut);
  assert.ok(warned.some((m) => /подзаглавието е над 80/.test(m)), 'a warning names the cut');
  assert.equal(data(out).find((r) => r !== b).subtitle, null, 'no subtitle in the description: null');
});
