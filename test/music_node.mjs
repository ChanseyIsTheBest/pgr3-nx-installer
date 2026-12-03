// pgr3-nx-installer (2026-12-03): lib/music.js in Node, on songs of the game folder: wasm/music's decode against a
// native ffmpeg's (the same samples, or the largest difference), the song as Ogg Opus through test/opus_node.mjs's
// libopus and lib/music.js's Ogg writer, then read back by ffmpeg (its length against the song's, and the
// signal-to-distortion of its decode against the song's, at 48 kHz), and every Ogg page's CRC. Also lib/resample.js's
// Resampler, a block at a time, against resample() on the whole input.
//   node test/music_node.mjs GAME_FOLDER [--ref FOLDER] SONG [SONG...]   (SONG: a path in the game folder)
// --ref: pgr3-nx's own NAME.opus set (tools/pgr3_music_opus.py, ffmpeg's libopus at 96 kbit/s: D:/projectgothamracing3/
// media/music_opus96), each song's size, length and signal-to-distortion set beside this page's.
// FFMPEG (env): ffmpeg with libopus (default C:/ffmpeg/ffmpeg.exe). Game data: the Opus files go to the OS's temp folder
// and are deleted.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeOggOpus, opusPacketSamples, __test } from '../lib/music.js';
import { resample, Resampler } from '../lib/resample.js';
import { encodeOpusFfmpeg, FFMPEG } from './opus_node.mjs';

const args = process.argv.slice(2);
const refAt = args.indexOf('--ref');
const refDir = refAt >= 0 ? args.splice(refAt, 2)[1] : null;
const [game, ...songs] = args;
if (!game || !songs.length) {
  console.error('usage: node test/music_node.mjs GAME_FOLDER [--ref FOLDER] SONG [SONG...]');
  process.exit(2);
}
let failed = 0;
const fail = (t) => { console.log(`FAIL ${t}`); failed++; };

// ---- the Resampler -------------------------------------------------------------------------------------------------
{
  const ch = 2, n = 44100 * 3 + 17;
  const x = new Float32Array(n * ch);
  let seed = 1;
  for (let i = 0; i < x.length; ++i) { seed = (seed * 1103515245 + 12345) >>> 0; x[i] = seed / 2 ** 32 - 0.5; }
  const whole = resample(x, ch, 44100, 48000);
  const rs = new Resampler(ch, 44100, 48000);
  const parts = [];
  for (let at = 0, k = 0; at < n; ++k) {
    const len = [1, 7, 4410, 44100, 333, 20000][k % 6];
    parts.push(rs.push(x.subarray(at * ch, Math.min(n, at + len) * ch)));
    at += len;
  }
  parts.push(rs.end());
  const got = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { got.set(p, o); o += p.length; }
  let worst = 0;
  for (let i = 0; i < Math.min(got.length, whole.length); ++i) worst = Math.max(worst, Math.abs(got[i] - whole[i]));
  if (got.length !== whole.length || worst !== 0) fail(`Resampler: ${got.length} samples against ${whole.length}, largest difference ${worst}`);
  else console.log(`Resampler: ${got.length / ch} frames, the same as resample()`);
}

// ---- the songs ----------------------------------------------------------------------------------------------------
const { default: createMusicModule } = await import('../wasm/music.mjs');
const dec = await createMusicModule({ print: () => {}, printErr: () => {} });
const v = dec._music_version();
console.log(`wasm/music: libavcodec ${v >> 16}.${(v >> 8) & 255}.${v & 255}`);
const temp = mkdtempSync(join(tmpdir(), 'music_node_'));

const ff = (args, max = 1 << 30) => {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', ...args], { maxBuffer: max });
  if (r.status !== 0) throw new Error(`ffmpeg: ${r.stderr}`);
  return r;
};
const floats = (buf) => new Float32Array(buf.buffer, buf.byteOffset, buf.length >> 2);

function wasmDecode(bytes) {
  const ptr = dec._music_malloc(bytes.length);
  dec.HEAPU8.set(bytes, ptr);
  if (dec._music_open(ptr, bytes.length) < 0) throw new Error('music_open failed');
  const ch = dec._music_channels(), rate = dec._music_rate(), parts = [];
  for (;;) {
    const n = dec._music_decode(rate);
    if (n < 0) throw new Error(`music_decode ${n}`);
    if (!n) break;
    const p = dec._music_pcm() >> 2;
    parts.push(dec.HEAPF32.slice(p, p + n * ch));
  }
  dec._music_close();
  dec._music_free(ptr);
  const out = new Float32Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return { pcm: out, ch, rate };
}

function oggCrcs(ogg) {
  let pages = 0;
  for (let at = 0; at < ogg.length; pages++) {
    const segs = ogg[at + 26];
    let len = 27 + segs;
    for (let i = 0; i < segs; ++i) len += ogg[at + 27 + i];
    const page = ogg.slice(at, at + len);
    const want = new DataView(page.buffer).getUint32(22, true);
    page.fill(0, 22, 26);
    if (__test.crc32(page) !== want) throw new Error(`page ${pages}: bad CRC`);
    at += len;
  }
  return pages;
}

for (const song of songs) {
  const path = join(game, song);
  const bytes = new Uint8Array(readFileSync(path));
  // 1. the decode
  const t0 = performance.now();
  const w = wasmDecode(bytes);
  const ts = (performance.now() - t0) / 1000;
  const ref = floats(ff(['-i', path, '-f', 'f32le', '-c:a', 'pcm_f32le', '-']).stdout);
  // the WMA decoders of FFmpeg 4.4 (the port's) and of a 2025 ffmpeg differ by rounding (about 63 dB SNR on PGR3's
  // songs, peaks about 1e-3; the MP3 decoders by about 124 dB): their SNR, 55 dB at least
  let worst = 0, ps = 0, pe = 0;
  for (let i = 0; i < Math.min(ref.length, w.pcm.length); ++i) {
    const d = ref[i] - w.pcm[i];
    worst = Math.max(worst, Math.abs(d));
    ps += ref[i] * ref[i];
    pe += d * d;
  }
  const snr = pe ? 10 * Math.log10(ps / pe) : Infinity;
  const secs = w.pcm.length / w.ch / w.rate;
  const same = ref.length === w.pcm.length;
  console.log(`${song}: ${w.ch} ch, ${w.rate} Hz, ${secs.toFixed(2)} s; decoded in ${ts.toFixed(2)} s ` +
              `(${(secs / ts).toFixed(0)}x); against ffmpeg: ${same ? 'same length' : `${w.pcm.length} samples against ${ref.length}`}, ` +
              `largest difference ${worst.toExponential(2)}, SNR ${snr.toFixed(1)} dB`);
  if (!same || snr < 55) fail(`${song}: the decode differs from ffmpeg's`);
  // 2. the Ogg Opus
  const t1 = performance.now();
  const r = await makeOggOpus(bytes, dec, { kbps: 96, encodeOpus: encodeOpusFfmpeg });
  if (!r.bytes) { fail(`${song}: not made: ${r.why}`); continue; }
  const pages = oggCrcs(r.bytes);
  const out = join(temp, 'song.opus');
  writeFileSync(out, r.bytes);
  const back = floats(ff(['-i', out, '-f', 'f32le', '-ar', '48000', '-c:a', 'pcm_f32le', '-']).stdout);
  const orig = floats(ff(['-i', path, '-f', 'f32le', '-ar', '48000', '-c:a', 'pcm_f32le', '-']).stdout);
  let sig = 0, err = 0;
  const n = Math.min(back.length, orig.length);
  for (let i = 0; i < n; ++i) { sig += orig[i] * orig[i]; err += (orig[i] - back[i]) ** 2; }
  const frames48 = back.length / w.ch, want48 = orig.length / w.ch;
  const sdr = (x) => {
    let a = 0, b = 0;
    for (let i = 0; i < Math.min(x.length, orig.length); ++i) { a += orig[i] * orig[i]; b += (orig[i] - x[i]) ** 2; }
    return 10 * Math.log10(a / b);
  };
  if (refDir) {
    const refPath = join(refDir, `${song}.opus`);
    const refOgg = readFileSync(refPath);
    const refBack = floats(ff(['-i', refPath, '-f', 'f32le', '-ar', '48000', '-c:a', 'pcm_f32le', '-']).stdout);
    console.log(`  the port's: ${(refOgg.length / 1048576).toFixed(2)} MB (${(refOgg.length / bytes.length * 100).toFixed(1)} %), ` +
                `${refBack.length / w.ch} frames, SDR ${sdr(refBack).toFixed(1)} dB`);
  }
  console.log(`  -> ${(r.bytes.length / 1048576).toFixed(2)} MB Ogg Opus (${(r.bytes.length / bytes.length * 100).toFixed(1)} % of ` +
              `${(bytes.length / 1048576).toFixed(2)} MB), ${pages} pages (CRCs good), ${((performance.now() - t1) / 1000).toFixed(1)} s; ` +
              `ffmpeg reads ${frames48} frames at 48 kHz against the song's ${want48}; SDR ${(10 * Math.log10(sig / err)).toFixed(1)} dB`);
  if (Math.abs(frames48 - want48) > 2) fail(`${song}: ${frames48} frames back against ${want48}`);
}
rmSync(temp, { recursive: true, force: true });
console.log(failed ? `${failed} FAILED` : 'OK');
process.exit(failed ? 1 : 0);
