#!/usr/bin/env node
// One way in for every photo and video on the site: smaller files with no
// visible loss.
//
//   photos (JPEG, PNG, HEIC) → WebP: upright, sRGB (iPhone Display P3 is
//     converted), long side ≤ 2400 px, quality 80, no metadata;
//   videos (MP4, MOV, M4V) → H.264 MP4: CRF 26, preset slow, yuv420p, long
//     side ≤ 1920 px (never enlarged), ≤ 30 fps, +faststart (plays before it
//     is fully downloaded), AAC 96k sound or none (--no-audio, background
//     videos), no metadata (a phone video carries its GPS position), and a
//     WebP poster frame made by the same photo path.
//
// scripts/sync-drive.mjs uses optimizeImage / optimizeVideo for everything it
// brings in from Google Drive; files put into public/ by hand go through the
// command line:
//
//   npm run media -- <file or folder>… [--no-audio] [--out <folder>] [--dry-run]
//
//   a photo  x.jpg  → x.webp next to it (or in --out); the photo stays;
//   a video  x.mov  → x.mp4 + x-poster.webp next to it (or in --out); an .mp4
//                     in place is replaced only when the new file is ready;
//   a folder: every photo and video in it and in its subfolders;
//   --dry-run: makes the files in a temp folder, prints the table, writes
//              nothing next to the inputs.
//   Prints „файл, преди, след, %“ for every file.
//
// A second run touches nothing:
//   - a video carries a marker in its own MP4 metadata (comment tag
//     „artstroi-media v1 …“). The marker travels with the file (git, copies,
//     Drive), needs no side list of hashes and is read by the same probe that
//     gives the size, so a marked file is skipped, whatever its name or path;
//   - a photo is skipped when its .webp is already there (an existing .webp
//     is never overwritten; delete it to make a new one).
// Guard: when the new video is not smaller and the input is already H.264
// MP4 within the limits, the input's streams are kept (copied, only remuxed
// with +faststart and the marker), so a well-made file never grows.
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import heicDecode from 'heic-decode';
import ffmpegPath from 'ffmpeg-static';
import { makeVariants } from '../make-image-variants.mjs';

export const MAX_SIDE = 2400;
export const WEBP_QUALITY = 80;
// capSide / minKbps: the second try of a video over maxBytes (sync: ~90 MB,
// GitHub refuses files over 100 MB): 1280 px, bitrate from the size budget;
// under minKbps the picture would be mush, so the video is refused instead.
export const VIDEO = { crf: 26, preset: 'slow', maxSide: 1920, maxFps: 30, audioBitrate: '96k', capSide: 1280, minKbps: 600 };
// HDR (iPhone: HLG, BT.2020, 10 bit) → SDR BT.709: to linear light, BT.709
// primaries, tone-mapped (mobius keeps the mid tones and rolls off the
// highlights; desat=0 keeps the colours), BT.709 curve, 8 bit. Without it the
// video is only re-labelled and the poster comes out washed out.
const TONEMAP = 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=mobius:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p';
const BT709 = ['-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709'];
/** Thrown when a video cannot be made under maxBytes (err.code). */
export class VideoTooBig extends Error {
  code = 'VIDEO_TOO_BIG';
}
const MARK = 'artstroi-media v1';
export const IMAGE_EXT = { '.heic': 'image/heic', '.heif': 'image/heif', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };
export const VIDEO_EXT = { '.mp4': 'video/mp4', '.m4v': 'video/x-m4v', '.mov': 'video/quicktime' };
export const isVideoMime = (m) => /^video\/(mp4|quicktime|x-m4v)$/.test(m ?? '');

// ─── photos ──────────────────────────────────────────────────────

/**
 * True when a HEIC file says its colours are Display P3 (iPhone photos):
 * an nclx colour box with primaries 11/12, or an ICC profile named P3.
 */
export function heicIsP3(buf) {
  const head = buf.subarray(0, Math.min(buf.length, 1 << 20));
  for (let i = head.indexOf('colr'); i >= 0; i = head.indexOf('colr', i + 4)) {
    const type = head.toString('latin1', i + 4, i + 8);
    if (type === 'nclx') return [11, 12].includes(head.readUInt16BE(i + 8));
    if (type === 'prof' || type === 'rICC') {
      const icc = head.subarray(i + 8, i + 8 + Math.max(0, head.readUInt32BE(i - 4) - 16));
      return icc.includes('P3', 0, 'latin1') || icc.includes(Buffer.from('\0P\x003', 'latin1'));
    }
  }
  return false;
}

// Display P3 → sRGB: both use the sRGB curve; the primaries differ (linear
// 3×3 matrix). Out-of-gamut values are clipped. libheif gives raw pixels
// without the profile, so the conversion is done here.
const toLinear = Float32Array.from({ length: 256 }, (_, v) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
});
const ENC_STEPS = 4096;
const fromLinear = Uint8Array.from({ length: ENC_STEPS + 1 }, (_, i) => {
  const c = i / ENC_STEPS;
  return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055));
});
const enc = (x) => fromLinear[Math.round(Math.min(1, Math.max(0, x)) * ENC_STEPS)];
/** In place, on RGBA bytes. */
export function p3ToSrgb(px) {
  for (let i = 0; i < px.length; i += 4) {
    const r = toLinear[px[i]], g = toLinear[px[i + 1]], b = toLinear[px[i + 2]];
    px[i] = enc(1.2249401 * r - 0.2249404 * g);
    px[i + 1] = enc(-0.0420569 * r + 1.0420571 * g);
    px[i + 2] = enc(-0.0196376 * r - 0.0786361 * g + 1.0982735 * b);
  }
  return px;
}

/**
 * Any photo → WebP, upright, sRGB, long side ≤ 2400 px, no metadata.
 * input: a Buffer or a file path; mime: image/heic|heif|jpeg|png (null → from
 * the file extension). opts.variants (default true): also the -640w/-1024w
 * srcset copies (scripts/make-image-variants.mjs).
 */
export async function optimizeImage(input, mime, outFile, { variants = true } = {}) {
  const buf = Buffer.isBuffer(input) ? input : readFileSync(input);
  mime ??= typeof input === 'string' ? IMAGE_EXT[extname(input).toLowerCase()] : null;
  let img;
  if (mime === 'image/heic' || mime === 'image/heif') {
    // libheif applies the HEIC rotation (irot/imir) while decoding; the
    // pixels come out upright and carry no EXIF, so nothing turns them twice.
    const { width, height, data } = await heicDecode({ buffer: buf });
    const px = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    if (heicIsP3(buf)) p3ToSrgb(px);
    img = sharp(px, { raw: { width, height, channels: 4 } }).removeAlpha();
  } else {
    img = sharp(buf).rotate(); // EXIF orientation
  }
  mkdirSync(dirname(outFile), { recursive: true });
  await img
    .flatten({ background: '#ffffff' })
    .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: WEBP_QUALITY })
    .toFile(outFile);
  if (variants) await makeVariants(outFile);
}

// ─── videos ──────────────────────────────────────────────────────

/** Runs ffmpeg; resolves with { code, stdout (Buffer), stderr (text) }. */
function ffmpeg(args, { signal } = {}) {
  if (!ffmpegPath || !existsSync(ffmpegPath)) throw new Error('ffmpeg-static has no binary (npm ci with install scripts)');
  return new Promise((res, rej) => {
    const p = spawn(ffmpegPath, ['-hide_banner', '-nostdin', ...args], { signal, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [];
    let err = '';
    p.stdout.on('data', (c) => out.push(c));
    p.stderr.on('data', (c) => { err = (err + c).slice(-200_000); });
    p.on('error', rej);
    p.on('close', (code) => res({ code, stdout: Buffer.concat(out), stderr: err }));
  });
}

/**
 * What ffmpeg says about a file (`ffmpeg -i`, no ffprobe needed):
 * { format, duration, width, height (as shown: a phone video's 90° rotation
 *   is applied), fps, vcodec, pixfmt, color (e.g. „tv, bt709“, '' when not
 *   tagged), hdr (HLG/PQ curve or BT.2020 primaries), audio (codec or null),
 *   comment }.
 */
export async function probeVideo(file) {
  const { stderr } = await ffmpeg(['-i', file]);
  const v = stderr.match(/Stream #0:\d+[^\n]*?: Video: (\w+)([^\n]*)/);
  if (!v) throw new Error(`no video stream in ${basename(file)}`);
  const dims = v[2].match(/\b(\d{2,5})x(\d{2,5})\b/);
  let [width, height] = dims ? [Number(dims[1]), Number(dims[2])] : [0, 0];
  // The side data of the video stream follows its line, before the next stream.
  const side = stderr.slice(v.index).split(/\n\s*Stream #/)[0];
  const rot = Number(side.match(/displaymatrix: rotation of (-?[\d.]+) degrees/)?.[1] ?? 0);
  if (Math.abs(Math.abs(rot) % 180 - 90) < 1) [width, height] = [height, width];
  const color = v[2].match(/^[^,]*,\s*[a-z0-9_]+\(([^)]*)\)/)?.[1].replace(/,\s*progressive$|^progressive$/, '') ?? '';
  const d = stderr.match(/Duration: (\d+):(\d+):([\d.]+)/);
  const a = stderr.match(/Stream #0:\d+[^\n]*?: Audio: (\w+)/);
  return {
    format: stderr.match(/Input #0, ([^ ]+?), from/)?.[1] ?? '',
    duration: d ? Math.round((Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3])) * 100) / 100 : 0,
    width, height,
    fps: Number(v[2].match(/([\d.]+) fps/)?.[1] ?? v[2].match(/([\d.]+) tbr/)?.[1] ?? 0),
    vcodec: v[1],
    pixfmt: v[2].match(/,\s*([a-z0-9_]+)[(,]/)?.[1] ?? '',
    color,
    hdr: /arib-std-b67|smpte2084|bt2020/.test(color),
    audio: a ? a[1] : null,
    comment: stderr.match(/^\s+comment\s+: (.*)$/m)?.[1]?.trim() ?? '',
  };
}

const marker = (audio) => `${MARK} crf${VIDEO.crf} ${audio ? 'aac' : 'mute'}`;
/** Made by optimizeVideo already, in the same sound mode (or without sound). */
const isDone = (info, audio) => info.comment.startsWith(MARK) && (info.comment.endsWith(audio ? 'aac' : 'mute') || !info.audio);
const withinLimits = (i) =>
  i.vcodec === 'h264' && /mp4/.test(i.format) && i.pixfmt === 'yuv420p' && !i.hdr
  && Math.max(i.width, i.height) <= VIDEO.maxSide && i.fps <= VIDEO.maxFps + 0.01;

/**
 * Video → H.264 MP4 at outPath plus a WebP poster (opts.poster, default
 * outPath with .webp). inPath may equal outPath (replaced when ready).
 * opts: audio (default true), signal (AbortSignal: kills ffmpeg, nothing is
 * left behind), maxBytes (the file must not be bigger: a second, smaller try,
 * else VideoTooBig and nothing is written), minKbps (floor of that try).
 * Returns { width, height, duration, bytes, before, poster, result, capped },
 * capped: the second try was needed; result
 * 'encoded' | 'kept' (input streams were smaller, remuxed) | 'skipped'
 * (already made by this function; nothing written unless the poster was
 * missing).
 */
export async function optimizeVideo(inPath, outPath, {
  audio = true, poster = outPath.replace(/\.[^.]+$/, '.webp'), signal, maxBytes = Infinity, minKbps = VIDEO.minKbps,
} = {}) {
  const before = statSync(inPath).size;
  const info = await probeVideo(inPath);
  let capped = false;
  const done = (result, file) => ({ width: file.width, height: file.height, duration: file.duration, bytes: statSync(outPath).size, before, poster, result, capped });

  if (isDone(info, audio) && before <= maxBytes) {
    mkdirSync(dirname(outPath), { recursive: true });
    if (resolve(inPath) !== resolve(outPath)) copyFileSync(inPath, outPath);
    if (!existsSync(poster)) await makePoster(outPath, info.duration, poster, signal);
    return done('skipped', info);
  }

  mkdirSync(dirname(outPath), { recursive: true });
  const tmp = `${outPath}.part-${process.pid}.mp4`;
  const tmpPoster = `${poster}.part-${process.pid}.webp`;
  try {
    const filters = (L) => [
      ...(info.hdr ? [TONEMAP] : []),
      `scale=w='if(gte(iw,ih),trunc(min(${L},iw)/2)*2,-2)':h='if(gte(iw,ih),-2,trunc(min(${L},ih)/2)*2)'`,
      ...(info.fps > VIDEO.maxFps + 0.01 ? [`fps=${VIDEO.maxFps}`] : []),
    ].join(',');
    const sound = audio && info.audio ? ['-map', '0:a:0', '-c:a', 'aac', '-b:a', VIDEO.audioBitrate] : ['-an'];
    const tail = ['-map_metadata', '-1', '-metadata', `comment=${marker(audio)}`, '-movflags', '+faststart', '-f', 'mp4', tmp];
    const encode = async (L, rate = []) => {
      const r = await ffmpeg(['-y', '-i', inPath, '-map', '0:v:0', ...sound, '-vf', filters(L),
        '-c:v', 'libx264', '-preset', VIDEO.preset, '-crf', String(VIDEO.crf), ...rate, '-pix_fmt', 'yuv420p',
        ...(info.hdr ? BT709 : []), ...tail], { signal });
      if (r.code !== 0) throw new Error(`ffmpeg: ${r.stderr.trim().split('\n').slice(-2).join(' ')}`);
    };
    await encode(VIDEO.maxSide);
    let r;
    let result = 'encoded';
    if (statSync(tmp).size >= before && withinLimits(info)) {
      // The input is already a good web video and smaller: keep its streams.
      const keepSound = audio && info.audio ? ['-map', '0:a:0', '-c:a', 'copy'] : ['-an'];
      r = await ffmpeg(['-y', '-i', inPath, '-map', '0:v:0', ...keepSound, '-c:v', 'copy', ...tail], { signal });
      if (r.code !== 0) throw new Error(`ffmpeg (copy): ${r.stderr.trim().split('\n').slice(-2).join(' ')}`);
      result = 'kept';
    }
    if (statSync(tmp).size > maxBytes) {
      // Second try: smaller frame and a bitrate ceiling from the size budget
      // (90 % of it, the rest is room for the container and rate swings).
      const audioBps = audio && info.audio ? parseInt(VIDEO.audioBitrate, 10) * 1000 : 0;
      const kbps = Math.floor(((maxBytes * 8 * 0.9) / Math.max(info.duration, 1) - audioBps) / 1000);
      const tooBig = () => new VideoTooBig(`${(statSync(tmp).size / 1048576).toFixed(1)} MB after compression, the limit is ${(maxBytes / 1048576).toFixed(1)} MB (${info.duration} s)`);
      if (kbps < minKbps) throw tooBig();
      await encode(VIDEO.capSide, ['-maxrate', `${kbps}k`, '-bufsize', `${kbps * 2}k`]);
      if (statSync(tmp).size > maxBytes) throw tooBig();
      result = 'encoded';
      capped = true;
    }
    const made = await probeVideo(tmp);
    await makePoster(tmp, made.duration, tmpPoster, signal);
    renameSync(tmp, outPath);
    renameSync(tmpPoster, poster);
    return done(result, made);
  } finally {
    rmSync(tmp, { force: true });
    rmSync(tmpPoster, { force: true });
  }
}

/** One frame (at ~10 % of the video, at least 1 s, at most the middle) → WebP poster. */
async function makePoster(video, duration, poster, signal) {
  const t = Math.min(Math.max(1, duration * 0.1), duration / 2);
  const r = await ffmpeg(['-ss', t.toFixed(2), '-i', video, '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'png', '-'], { signal });
  if (r.code !== 0 || !r.stdout.length) throw new Error(`poster: ${r.stderr.trim().split('\n').pop()}`);
  await optimizeImage(r.stdout, 'image/png', poster, { variants: false });
}

// ─── command line ────────────────────────────────────────────────

const kb = (n) => (n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`);

function* walk(p) {
  if (statSync(p).isDirectory()) {
    for (const n of readdirSync(p).sort()) if (!n.startsWith('.')) yield* walk(join(p, n));
  } else yield p;
}

/** The CLI, as a function (tests). Returns the table rows. */
export async function cli(argv, log = console.log) {
  const audio = !argv.includes('--no-audio');
  const dry = argv.includes('--dry-run');
  const oi = argv.indexOf('--out');
  const outDir = oi >= 0 ? argv[oi + 1] : null;
  const inputs = argv.filter((a, i) => !a.startsWith('--') && !(oi >= 0 && i === oi + 1));
  if (!inputs.length) throw new Error('usage: npm run media -- <file or folder>… [--no-audio] [--out <folder>] [--dry-run]');
  const scratch = dry ? mkdtempSync(join(tmpdir(), 'media-')) : null;
  const rows = [];
  try {
    for (const input of inputs) {
      if (!existsSync(input)) throw new Error(`${input} does not exist`);
      for (const file of walk(input)) {
        const ext = extname(file).toLowerCase();
        const kind = IMAGE_EXT[ext] ? 'photo' : VIDEO_EXT[ext] ? 'video' : null;
        if (!kind) continue;
        const name = basename(file, extname(file));
        const dir = scratch ?? outDir ?? dirname(file);
        const before = statSync(file).size;
        let row;
        if (kind === 'photo') {
          const target = join(outDir ?? dirname(file), `${name}.webp`);
          // An existing x.webp is never overwritten: it may be a hand-made
          // one the site already uses (public/hero/hero-poster.webp).
          if (existsSync(target)) row = { after: statSync(target).size, result: 'skipped' };
          else {
            const out = join(dir, `${name}.webp`);
            await optimizeImage(file, null, out, { variants: false });
            row = { after: statSync(out).size, result: 'encoded' };
          }
        } else {
          // x.mov → x.mp4: the .mov stays, so a made x.mp4 (marked, not
          // older) next to it means the .mov is done. An x.mp4 of the
          // owner's own (not made here) next to x.mov keeps its name: the
          // .mov then goes to x-mov.mp4, in place and in --out alike.
          const sibling = join(dirname(file), `${name}.mp4`);
          const own = ext !== '.mp4' && existsSync(sibling) && !(await probeVideo(sibling)).comment.startsWith(MARK);
          const stem = own ? `${name}-${ext.slice(1)}` : name;
          const target = join(outDir ?? dirname(file), `${stem}.mp4`);
          const made = resolve(target) !== resolve(file) && existsSync(target) && statSync(target).mtimeMs >= statSync(file).mtimeMs
            ? await probeVideo(target) : null;
          if (made && isDone(made, audio) && !dry) {
            row = { after: statSync(target).size, result: 'skipped', size: `${made.width}×${made.height}, ${made.duration} s` };
          } else {
            const out = join(dir, `${stem}.mp4`);
            const r = await optimizeVideo(file, out, { audio, poster: join(dir, `${stem}-poster.webp`) });
            row = { after: r.bytes, result: made && isDone(made, audio) ? 'skipped' : r.result, size: `${r.width}×${r.height}, ${r.duration} s` };
          }
        }
        rows.push({ file: relative(process.cwd(), file) || file, before, ...row });
      }
    }
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
  const label = { encoded: dry ? 'би станал' : 'направен', kept: 'оставен (входът е по-малък)', skipped: 'вече обработен (пропуснат)' };
  const w = Math.max(4, ...rows.map((r) => r.file.length));
  log(`${'файл'.padEnd(w)}  ${'преди'.padStart(9)}  ${'след'.padStart(9)}  ${'%'.padStart(5)}  резултат`);
  for (const r of rows) {
    const pct = `${Math.round((100 * (r.after - r.before)) / r.before)}%`;
    log(`${r.file.padEnd(w)}  ${kb(r.before).padStart(9)}  ${kb(r.after).padStart(9)}  ${pct.padStart(5)}  ${label[r.result]}${r.size ? ` (${r.size})` : ''}`);
  }
  if (dry) log('--dry-run: нищо не е записано до файловете');
  return rows;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await cli(process.argv.slice(2));
  } catch (e) {
    console.error(`media: ${e.message}`);
    process.exit(1);
  }
}
