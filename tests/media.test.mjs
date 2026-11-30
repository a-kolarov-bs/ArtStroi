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

// ─── after the audit: HDR, size cap, rotation, CLI names, GPS, <video> ──

/** RGB of a pixel of an image file. */
async function pixel(file, x, y) {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * 3;
  return [data[i], data[i + 1], data[i + 2]];
}
const BARS = [40, 130, 220, 300, 400, 490, 580]; // x of the 7 SMPTE bars at 640 px

test('V9: an iPhone HDR video (HLG, BT.2020, 10 bit) comes out SDR BT.709, the poster not washed out', async () => {
  const d = dir();
  // SDR colour bars turned properly into HLG (as an iPhone records), and the
  // same bars as the SDR reference.
  const hlg = join(d, 'iphone.mov');
  ff('-f', 'lavfi', '-i', 'smptebars=size=640x360:rate=30:duration=2',
    '-vf', 'format=yuv444p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,'
      + 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt2020,zscale=t=arib-std-b67:m=bt2020nc:r=tv,format=yuv420p10le',
    '-c:v', 'libx265', '-x265-params', 'log-level=error:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc',
    '-color_primaries', 'bt2020', '-color_trc', 'arib-std-b67', '-colorspace', 'bt2020nc', '-tag:v', 'hvc1', hlg);
  const ref = join(d, 'ref.png');
  ff('-f', 'lavfi', '-i', 'smptebars=size=640x360:rate=30:duration=2', '-frames:v', '1', ref);
  assert.ok((await probeVideo(hlg)).hdr, 'the fixture is seen as HDR');

  const out = join(d, 'v.mp4');
  const r = await optimizeVideo(hlg, out);
  const i = await probeVideo(out);
  assert.equal(i.pixfmt, 'yuv420p');
  assert.equal(i.hdr, false);
  assert.match(i.color, /bt709/, `tagged BT.709: ${i.color}`);
  assert.doesNotMatch(i.color, /bt2020|arib|smpte2084/, i.color);
  for (const x of BARS) {
    const [want, got] = [await pixel(ref, x, 100), await pixel(r.poster, x, 100)];
    assert.ok(want.every((c, k) => Math.abs(c - got[k]) <= 30), `bar at x=${x}: poster ${got} vs SDR ${want}`);
  }
});

test('V10: SDR input gets no colour conversion (output exactly as before the HDR path)', async () => {
  const i = await probeVideo(BIG);
  assert.equal(i.hdr, false);
  const d = dir();
  await optimizeVideo(BIG, join(d, 'v.mp4'));
  assert.doesNotMatch((await probeVideo(join(d, 'v.mp4'))).color, /bt709|bt2020/, 'no colour tags added to SDR');
});

test('V11: size cap: a video over maxBytes is made again smaller (≤ 1280 px); one that cannot fit is refused, nothing left', async () => {
  const d = dir();
  const free = await optimizeVideo(BIG, join(d, 'free.mp4'));
  const cap = Math.floor(free.bytes * 0.8); // 2 s of a test picture: the frame and the bitrate both have to give
  const r = await optimizeVideo(BIG, join(d, 'v.mp4'), { maxBytes: cap, minKbps: 50 });
  assert.ok(r.bytes <= cap, `${r.bytes} ≤ ${cap}`);
  assert.equal(r.capped, true);
  assert.ok(Math.max(r.width, r.height) <= 1280, `${r.width}×${r.height}`);
  assert.equal(free.capped, false);

  const e = join(d, 'e');
  mkdirSync(e);
  await assert.rejects(optimizeVideo(BIG, join(e, 'v.mp4'), { maxBytes: 20_000 }), { code: 'VIDEO_TOO_BIG' });
  assert.deepEqual(readdirSync(e), [], 'no files left');
  // Over the bitrate floor, but the second try still does not fit: refused too.
  await assert.rejects(optimizeVideo(BIG, join(e, 'v.mp4'), { maxBytes: 35_000, minKbps: 1 }), { code: 'VIDEO_TOO_BIG' });
  assert.deepEqual(readdirSync(e), []);
});

test('V12: a rotated phone H.264 that is kept as it is reports its upright size', async () => {
  const d = dir();
  const raw = join(d, 'raw.mp4');
  ff('-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=25:duration=2', '-c:v', 'libx264', '-preset', 'veryslow', '-crf', '45', '-pix_fmt', 'yuv420p', raw);
  const rot = join(d, 'rot.mp4');
  ff('-display_rotation', '90', '-i', raw, '-c', 'copy', rot);
  const r = await optimizeVideo(rot, join(d, 'v.mp4'));
  assert.equal(r.result, 'kept');
  assert.deepEqual([r.width, r.height], [360, 640]);
});

test('V13: --out into a new folder with an already made video (copied, no ENOENT)', async () => {
  const d = dir();
  await optimizeVideo(SMALL, join(d, 'made.mp4'));
  const out = join(d, 'new', 'deeper');
  const [row] = await cli([join(d, 'made.mp4'), '--out', out], () => {});
  assert.equal(row.result, 'skipped');
  assert.ok(existsSync(join(out, 'made.mp4')));
});

test('V14: x.mov and x.mp4 side by side: neither output overwrites the other or the original x.mp4', async () => {
  const d = dir();
  const src = join(d, 'src');
  mkdirSync(src);
  copyFileSync(BIG, join(src, 'x.mov'));
  copyFileSync(SMALL, join(src, 'x.mp4'));
  const out = join(d, 'out');
  await cli([src, '--out', out], () => {});
  const sizes = await Promise.all(readdirSync(out).filter((n) => n.endsWith('.mp4')).sort().map(async (n) => [n, (await probeVideo(join(out, n))).width]));
  assert.deepEqual(sizes, [['x-mov.mp4', 1920], ['x.mp4', 640]]);

  await cli([src], () => {}); // in place: the .mov must not land on the original x.mp4
  assert.ok(existsSync(join(src, 'x-mov.mp4')));
  assert.equal((await probeVideo(join(src, 'x-mov.mp4'))).width, 1920);
  assert.equal((await probeVideo(join(src, 'x.mp4'))).width, 640);
});

test('V15: the GPS position of a phone video is not in the output', async () => {
  const d = dir();
  const mov = join(d, 'gps.mov');
  ff('-i', SMALL, '-c', 'copy', '-metadata', 'location=+41.5765+024.7011/', '-metadata', 'com.apple.quicktime.location.ISO6709=+41.5765+024.7011+1000.000/',
    '-movflags', 'use_metadata_tags', mov);
  const meta = (f) => spawnSync(ffmpegPath, ['-hide_banner', '-i', f]).stderr.toString();
  assert.match(meta(mov), /41\.5765/, 'the fixture has a position');
  await optimizeVideo(mov, join(d, 'v.mp4'));
  assert.doesNotMatch(meta(join(d, 'v.mp4')), /41\.5765|location/i);
});

test('V16: the project page <video>: controls, playsinline, preload="none", poster, no autoplay', () => {
  const page = readFileSync(new URL('../src/pages/proekti/[slug].astro', import.meta.url), 'utf8');
  const tags = [...page.matchAll(/<video\b([^>]*)>/g)].map((m) => m[1]);
  assert.equal(tags.length, 1, 'one <video> on the page (the gallery)');
  const t = tags[0];
  for (const a of [/\bcontrols\b/, /\bplaysinline\b/, /\bpreload="none"/, /\bposter=\{/]) assert.match(t, a);
  assert.doesNotMatch(t, /autoplay/);
});

const A = 'Смолян, Тестов обект'; // the first folder by name
/** localSource with a count of video downloads and, optionally, videos whose download never ends (stopped only by the time limit). */
function counted(src, hang = []) {
  const local = localSource(src);
  const s = { ...local, pulls: [] };
  s.downloadTo = (f, p, signal) => {
    s.pulls.push(f.name);
    if (!hang.includes(f.name)) return local.downloadTo(f, p, signal);
    return new Promise((_, rej) => signal.addEventListener('abort', () => rej(signal.reason), { once: true }));
  };
  return s;
}

test('S4: a video over the size cap is skipped with one warning, remembered, and tried again only when the file in Drive changes', async () => {
  const { src, out } = setup();
  copyFileSync(BIG, join(src, A, 'tura.mp4'));
  const cap = 40_000; // stands for ~90 MB (GitHub refuses files over 100 MB); BIG makes ~68 KB
  const s1 = counted(src);
  const r1 = await quiet(() => sync({ source: s1, out, maxVideoBytes: cap }));
  assert.equal(r1.videosWritten, 0);
  const w = r1.warnings.filter((x) => x.includes('tura.mp4'));
  assert.equal(w.length, 1, r1.warnings.join('\n'));
  assert.match(w[0], /голям/);
  const a = data(out).find((r) => r.drive_folder_name === A);
  assert.equal(a.videos, undefined, 'not on the page');
  assert.equal(a.drive_videos[0].failed.reason, 'size');
  assert.ok(!readdirSync(join(out, 'public/projects/drive', a.slug)).some((n) => n.startsWith('v')), 'no video file');
  assert.equal(data(out).length, 2, 'the other folder is published');

  const s2 = counted(src);
  const r2 = await quiet(() => sync({ source: s2, out, maxVideoBytes: cap }));
  assert.deepEqual(s2.pulls, [], 'not downloaded again');
  assert.deepEqual(r2.warnings.filter((x) => x.includes('tura.mp4')), [], 'no daily warning');
  assert.equal(r2.changed, false);
  assert.equal(r2.done, true);

  copyFileSync(SMALL, join(src, A, 'tura.mp4')); // the owner uploads a shorter one
  const r3 = await quiet(() => sync({ source: src, out, maxVideoBytes: cap }));
  assert.equal(r3.videosWritten, 1);
  const a3 = data(out).find((r) => r.drive_folder_name === A);
  assert.equal(a3.videos.length, 1);
  assert.equal(a3.drive_videos[0].failed, undefined);
  assert.ok(statSync(join(out, 'public', a3.videos[0].src)).size <= cap);
});

test('S5: videos come after the photos of all folders; a video that never fits the time limit does not block the others and is given up after 3 runs', async () => {
  const { src, out } = setup();
  copyFileSync(BIG, join(src, A, 'dalga.mp4')); // first folder, bigger: its download never ends
  copyFileSync(SMALL, join(src, B, 'kas.mp4'));
  const limit = 2500 / 60_000;
  const run = async () => { const s = counted(src, ['dalga.mp4']); return { s, r: await quiet(() => sync({ source: s, out, maxMinutes: limit })) }; };

  const { s: s1, r: r1 } = await run();
  assert.deepEqual(data(out).map((r) => r.drive_folder_name).sort(), [A, B].sort(), 'both projects published');
  assert.deepEqual(s1.pulls, ['kas.mp4', 'dalga.mp4'], 'the smaller video first');
  const b = data(out).find((r) => r.drive_folder_name === B);
  assert.equal(b.videos.length, 1, 'the short video is out');
  assert.equal(r1.done, false);
  const failed = () => data(out).find((r) => r.drive_folder_name === A).drive_videos[0].failed;
  assert.deepEqual(failed(), { version: failed().version, reason: 'time', tries: 1 });

  const { r: r2 } = await run();
  assert.equal(failed().tries, 2);
  assert.deepEqual(r2.warnings, []);
  const { r: r3 } = await run();
  assert.equal(failed().tries, 3);
  const w = r3.warnings.filter((x) => x.includes('dalga.mp4'));
  assert.equal(w.length, 1, r3.warnings.join('\n'));
  assert.equal(r3.done, true);

  const { s: s4, r: r4 } = await run();
  assert.deepEqual(s4.pulls, [], 'given up: not downloaded any more');
  assert.equal(r4.changed, false);
  assert.equal(r4.done, true);
  assert.equal(data(out).find((r) => r.drive_folder_name === A).videos, undefined);
});

test('V17: a small H.264 tagged HLG is not "kept" as it is: it is tone-mapped like any HDR video', async () => {
  const d = dir();
  const hlg = join(d, 'hlg.mp4');
  ff('-i', SMALL, '-c', 'copy', '-bsf:v', 'h264_metadata=colour_primaries=9:transfer_characteristics=18:matrix_coefficients=9', hlg);
  assert.ok((await probeVideo(hlg)).hdr, 'the fixture is seen as HDR');
  const r = await optimizeVideo(hlg, join(d, 'v.mp4'));
  assert.equal(r.result, 'encoded');
  assert.equal((await probeVideo(join(d, 'v.mp4'))).hdr, false);
});
