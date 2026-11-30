// Tests for scripts/media/optimize.mjs (photos and videos) and for the videos
// that scripts/sync-drive.mjs brings in from a Drive folder. The test videos
// are made here with ffmpeg-static in a temp folder; nothing big is committed.
//
//   node --test tests/
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import ffmpegPath from 'ffmpeg-static';
import { optimizeVideo, probeVideo, cli } from '../scripts/media/optimize.mjs';
import { sync, localSource } from '../scripts/sync-drive.mjs';

const FIXTURE = new URL('./fixtures/drive', import.meta.url).pathname;
const B = 'Тест,Само снимки';
const root = mkdtempSync(join(tmpdir(), 'media-test-'));
const savedKey = process.env.OPENROUTER_API_KEY;
let BIG; // 2560×1440, 2 s, with a tone, high bitrate
let SMALL; // 640×360 H.264 MP4 already squeezed hard (CRF 45)

const ff = (...args) => {
  const r = spawnSync(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
  if (r.status !== 0) throw new Error(r.stderr.toString());
};
before(() => {
  delete process.env.OPENROUTER_API_KEY;
  BIG = join(root, 'big.mp4');
  ff('-f', 'lavfi', '-i', 'testsrc=size=2560x1440:rate=30:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '12', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', BIG);
  SMALL = join(root, 'small.mp4');
  ff('-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25:duration=2', '-c:v', 'libx264', '-preset', 'veryslow', '-crf', '45', '-pix_fmt', 'yuv420p', SMALL);
});
after(() => {
  rmSync(root, { recursive: true, force: true });
  if (savedKey !== undefined) process.env.OPENROUTER_API_KEY = savedKey;
});

const dir = () => mkdtempSync(join(root, 'case-'));
const md5 = (f) => createHash('md5').update(readFileSync(f)).digest('hex');
/** Top-level MP4 boxes in file order. */
function boxes(file) {
  const b = readFileSync(file);
  const out = [];
  for (let p = 0; p + 8 <= b.length;) {
    let size = b.readUInt32BE(p);
    const type = b.toString('latin1', p + 4, p + 8);
    if (size === 1) size = Number(b.readBigUInt64BE(p + 8));
    if (size === 0) size = b.length - p;
    out.push(type);
    p += size;
  }
  return out;
}
const quiet = async (fn) => {
  const [log, warn] = [console.log, console.warn];
  console.log = console.warn = () => {};
  try { return await fn(); } finally { [console.log, console.warn] = [log, warn]; }
};

test('V1: a video becomes H.264 ≤ 1920 px, +faststart, smaller, with sound, and a WebP poster', async () => {
  const d = dir();
  const out = join(d, 'v.mp4');
  const r = await optimizeVideo(BIG, out);
  const i = await probeVideo(out);
  assert.equal(i.vcodec, 'h264');
  assert.equal(i.pixfmt, 'yuv420p');
  assert.deepEqual([i.width, i.height], [1920, 1080], 'long side 1920, aspect kept');
  assert.deepEqual([r.width, r.height], [1920, 1080]);
  assert.ok(Math.abs(r.duration - 2) < 0.2, `duration ${r.duration}`);
  assert.equal(i.audio, 'aac', 'sound kept (AAC) by default');
  const order = boxes(out);
  assert.ok(order.indexOf('moov') >= 0 && order.indexOf('moov') < order.indexOf('mdat'), `moov before mdat: ${order}`);
  assert.ok(r.bytes < statSync(BIG).size, `${r.bytes} < ${statSync(BIG).size}`);
  assert.equal(r.bytes, statSync(out).size);
  assert.equal(r.result, 'encoded');
  assert.equal(r.poster, join(d, 'v.webp'));
  const m = await sharp(r.poster).metadata();
  assert.equal(m.format, 'webp');
  assert.deepEqual([m.width, m.height], [1920, 1080]);
  assert.deepEqual(readdirSync(d).sort(), ['v.mp4', 'v.webp'], 'no temp files left');
});

test('V2: --no-audio (background video) has no sound', async () => {
  const d = dir();
  await optimizeVideo(BIG, join(d, 'v.mp4'), { audio: false });
  assert.equal((await probeVideo(join(d, 'v.mp4'))).audio, null);
});

test('V3: a second run on a made video touches nothing', async () => {
  const d = dir();
  const out = join(d, 'v.mp4');
  await optimizeVideo(BIG, out);
  const [h, t, ph] = [md5(out), statSync(out).mtimeMs, md5(join(d, 'v.webp'))];
  const r = await optimizeVideo(out, out);
  assert.equal(r.result, 'skipped');
  assert.equal(md5(out), h);
  assert.equal(statSync(out).mtimeMs, t, 'not even rewritten');
  assert.equal(md5(join(d, 'v.webp')), ph);
});

test('V4: guard: an already small H.264 MP4 is kept, not made bigger', async () => {
  const d = dir();
  const out = join(d, 'v.mp4');
  const r = await optimizeVideo(SMALL, out);
  assert.equal(r.result, 'kept');
  assert.ok(r.bytes <= statSync(SMALL).size + 2048, `${r.bytes} vs input ${statSync(SMALL).size}`);
  const order = boxes(out);
  assert.ok(order.indexOf('moov') < order.indexOf('mdat'), 'remuxed with +faststart');
  assert.equal((await optimizeVideo(out, out)).result, 'skipped', 'and marked as done');
});

test('V5: a phone video (portrait by rotation, 60 fps) comes out upright at ≤ 30 fps', async () => {
  const d = dir();
  const raw = join(d, 'raw.mp4');
  const mov = join(d, 'phone.mov');
  ff('-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=60:duration=1', '-c:v', 'libx264', '-preset', 'ultrafast', raw);
  ff('-display_rotation', '90', '-i', raw, '-c', 'copy', mov);
  const r = await optimizeVideo(mov, join(d, 'v.mp4'));
  const i = await probeVideo(join(d, 'v.mp4'));
  assert.deepEqual([r.width, r.height], [720, 1280]);
  assert.ok(i.fps <= 30, `fps ${i.fps}`);
});

test('V6: a stopped video (time limit) leaves nothing behind', async () => {
  const d = dir();
  const out = join(d, 'v.mp4');
  await assert.rejects(optimizeVideo(BIG, out, { signal: AbortSignal.timeout(50) }), { name: 'AbortError' });
  assert.deepEqual(readdirSync(d), []);
});

test('V7: npm run media: photo → .webp, video → .mp4 + poster, a table; --dry-run writes nothing; a rerun skips', async () => {
  const d = dir();
  copyFileSync(join(FIXTURE, B, 'IMG_1001.jpg'), join(d, 'foto.jpg'));
  copyFileSync(BIG, join(d, 'klip.mov'));
  const lines = [];
  const dry = await cli([d, '--dry-run'], (l) => lines.push(l));
  assert.deepEqual(readdirSync(d).sort(), ['foto.jpg', 'klip.mov'], 'dry run: nothing next to the files');
  assert.equal(dry.length, 2);
  assert.match(lines[0], /файл\s+преди\s+след\s+%/);
  assert.ok(lines.some((l) => /klip\.mov .*-\d+%/.test(l)), lines.join('\n'));

  const rows = await cli([d], () => {});
  assert.deepEqual(readdirSync(d).sort(), ['foto.jpg', 'foto.webp', 'klip-poster.webp', 'klip.mov', 'klip.mp4']);
  assert.equal((await sharp(join(d, 'foto.webp')).metadata()).format, 'webp');
  assert.equal((await probeVideo(join(d, 'klip.mp4'))).vcodec, 'h264');
  assert.ok(rows.every((r) => r.after < r.before));

  const state = () => Object.fromEntries(readdirSync(d).map((n) => [n, `${md5(join(d, n))} ${statSync(join(d, n)).mtimeMs}`]));
  const snap = state();
  const again = await cli([d], () => {});
  assert.ok(again.every((r) => r.result === 'skipped'), JSON.stringify(again));
  assert.deepEqual(state(), snap, 'not even rewritten');
});

test('V8: an existing .webp next to a photo is never overwritten (hand-made poster in public/hero)', async () => {
  const d = dir();
  copyFileSync(join(FIXTURE, B, 'IMG_1001.jpg'), join(d, 'poster.jpg'));
  await sharp({ create: { width: 10, height: 10, channels: 3, background: '#000' } }).webp().toFile(join(d, 'poster.webp'));
  const h = md5(join(d, 'poster.webp'));
  const [row] = await cli([d], () => {});
  assert.equal(row.result, 'skipped');
  assert.equal(md5(join(d, 'poster.webp')), h);
});

// ─── sync-drive with videos ──────────────────────────────────────

function setup() {
  const d = dir();
  cpSync(FIXTURE, join(d, 'drive'), { recursive: true });
  return { src: join(d, 'drive'), out: join(d, 'out') };
}
const data = (out) => JSON.parse(readFileSync(join(out, 'src/data/drive-projects.json'), 'utf8'));
function snapshot(d) {
  const out = {};
  const walk = (p) => {
    for (const n of readdirSync(p)) {
      const f = join(p, n);
      if (statSync(f).isDirectory()) walk(f);
      else out[f.slice(d.length)] = md5(f);
    }
  };
  walk(d);
  return out;
}

test('S1: a video in a Drive folder goes to videos[] with its poster; not the cover; a second run writes nothing', async () => {
  const { src, out } = setup();
  copyFileSync(BIG, join(src, B, 'AAA_0001.MOV')); // sorts before the photos: still not the cover
  const res = await quiet(() => sync({ source: src, out }));
  assert.equal(res.videosWritten, 1);
  assert.deepEqual(res.warnings.filter((w) => w.includes('AAA_0001')), [], 'no warning about the video');
  const b = data(out)[1];
  assert.equal(b.cover_image_url, '/projects/drive/test-samo-snimki/01.webp');
  assert.deepEqual(b.gallery_image_urls, ['/projects/drive/test-samo-snimki/02.webp']);
  assert.equal(b.videos.length, 1);
  const v = b.videos[0];
  assert.equal(v.src, '/projects/drive/test-samo-snimki/v01.mp4');
  assert.equal(v.poster, '/projects/drive/test-samo-snimki/v01.webp');
  assert.deepEqual([v.width, v.height], [1920, 1080]);
  assert.ok(Math.abs(v.duration - 2) < 0.2);
  assert.equal(b.drive_videos[0].name, 'AAA_0001.MOV');
  assert.equal((await probeVideo(join(out, 'public', v.src))).vcodec, 'h264');
  assert.equal((await sharp(join(out, 'public', v.poster)).metadata()).format, 'webp');
  assert.equal(data(out)[0].videos, undefined, 'a project without videos keeps its old shape');

  const first = snapshot(out);
  const again = await quiet(() => sync({ source: src, out }));
  assert.equal(again.changed, false);
  assert.equal(again.videosWritten, 0);
  assert.deepEqual(snapshot(out), first);
});

test('S2: a video does not count as a photo: one photo and a video still wait', async () => {
  const { src, out } = setup();
  rmSync(join(src, B, 'IMG_1002.jpg'));
  copyFileSync(BIG, join(src, B, 'klip.mp4'));
  await quiet(() => sync({ source: src, out }));
  assert.deepEqual(data(out).map((r) => r.id), [56]);
  assert.ok(!existsSync(join(out, 'public/projects/drive/test-samo-snimki')));
});

test('S3: a video that does not fit in the time limit waits for the next run', async () => {
  const { src, out } = setup();
  copyFileSync(BIG, join(src, B, 'klip.mp4'));
  rmSync(join(src, 'Смолян, Тестов обект'), { recursive: true }); // B is the first folder, started at once
  // Listing the files of the folder with the video takes 400 ms, so the
  // limit (300 ms) has passed when its video comes up.
  const local = localSource(src);
  const slow = { ...local, files: async (f) => { if (f.name === B) await new Promise((r) => setTimeout(r, 400)); return local.files(f); } };
  const r1 = await quiet(() => sync({ source: slow, out, maxMinutes: 300 / 60_000 }));
  assert.equal(r1.done, false);
  const b1 = data(out).find((r) => r.slug === 'test-samo-snimki');
  assert.ok(b1, 'the photos are published');
  assert.equal(b1.videos, undefined, 'the video is not');
  assert.ok(!existsSync(join(out, 'public/projects/drive/test-samo-snimki/v01.mp4')));
  const r2 = await quiet(() => sync({ source: src, out }));
  assert.equal(r2.videosWritten, 1);
  assert.equal(r2.done, true);
  assert.equal(data(out).find((r) => r.slug === 'test-samo-snimki').videos.length, 1);
});
