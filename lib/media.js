// renut_nx_ultimate_installer (2026-11-23, the user: "could you also please work on re-encoding katamari's audio and video
// (ZXC compress the video) and L4Z/ZXC compressing the other files"): the smaller game files of the base's port 259, made
// here as vivapinata-nx-installer makes Viva Pinata's (credit it, sasrt-nx-installer, banjo-nx-installer and
// culdcept-nx-installer; the base's docs/media-compression.md has the method and every port's figures):
//   - game.json "movies" { match, fraction, gop, zxc }: an ASF movie (WMV3) re-encoded to H.265 in the same ASF file
//     (lib/movies.js: wasm/wmv3 decodes, the browser's VideoEncoder encodes at `fraction` of the video's bitrate, a
//     keyframe every `gop` frames), under its own name (the port's movie hook tells H.265 by the first frame), ZXC-packed
//     as NAME.lz4b when `zxc`;
//   - game.json "audio" { match, container, bitrates, rates, near_hz, ids, pack, min_saving }: a file of XMA sounds as
//     NAME.xmop (lib/audio.js, lib/xmop.js: the sounds' frames as Opus, the browser's AudioEncoder; the base's
//     sdk/include/rex/filesystem/xmo.h), packed with `pack` (NAME.xmop.lz4b) when that saves `min_saving` (5 %);
//   - pgr3-nx-installer (2026-12-03, the user: "check the other ports please they have done it already please add
//     both"): game.json "movies" { container: "bink" }: a Bink 1 movie as NAME.hevc (lib/biks.js, blur-nx-installer's:
//     wasm/bink decodes), ZXC-packed as NAME.hevc.lz4b when `zxc`, which the SDK reads as NAME (rex/filesystem/sfd_hevc.h);
//   - pgr3-nx-installer: game.json "music" { match, kbps }: a WMA or MP3 song as NAME.opus, Ogg Opus (lib/music.js:
//     wasm/music decodes), which the port's XMP player opens in place of NAME; the original is left out;
//   - either kept as it is (then packed by game.json's lz4 / zxc lists) when the page's option is off, the browser has no
//     encoder, or the file cannot be re-encoded (the log says why).
import { canEncodeOpus, makeXmop } from './audio.js';
import { reencodeBink } from './biks.js';
import { canEncodeHevc, reencodeMovie } from './movies.js';
import { makeOggOpus } from './music.js';
import { riffXmaSounds } from './riffxma.js';
import { xactXmaSounds } from './xact3.js';  // ilomilo-nx-installer: XACT 3 wave banks
import { makeOpcm } from './opcm.js';  // ilomilo-nx-installer: the PCM bank (banjo-nx-installer's writer)
import { ratesOf } from './xmop.js';
import { pack, SUFFIX } from './lz4b.js';

// The share of a file left after its re-encode or packing, for the zip's size before it is known (Katamari's, measured
// 2026-11-23 on the PC's copy; the others vivapinata-nx-installer's).
// pgr3-nx-installer (2026-12-03): opus, PGR3's songs at 96 kbit/s (1,071 MB to 629 MB, test/pgr3_media_browser.html)
export const KEPT = { lz4: 0.6, lz4s: 0.78, zxc: 0.99, xmop: 0.55, hevc: 0.38, opcm: 0.12, opus: 0.59 };

// game.json's audio "container": the reader of the files' XMA sounds (lib/xmop.js's sound list).
const CONTAINERS = { riff: riffXmaSounds, xact: xactXmaSounds };
export function audioContainer(audio) {
  const parse = CONTAINERS[audio?.container || 'riff'];
  if (!parse) throw new Error(`game.json audio.container "${audio.container}": not one this page reads`);
  return parse;
}

const fits = (m, p) => !!m && new RegExp(`^(?:${m})$`, 'i').test(p);

// What this run re-encodes: { movies, audio, music, kind(path), wmv3, bink, xma, musicDec } from game.json, the page's
// options and this browser's encoders. tools.loadWmv3() / loadBink() / loadXma() / loadMusic(): the WebAssembly modules;
// tools.encodeOpus (Node tests): an Opus encoder in place of the browser's.
export async function mediaSetup(game, options = {}, tools = {}, log = () => {}) {
  const movies = !!game.movies && options.movies !== false && (await canEncodeHevc());
  const audio = !!game.audio && options.audio !== false && (!!tools.encodeOpus || (await canEncodeOpus()));
  if (game.movies && options.movies === false) log('H.265 unticked: the movies are kept as they are (packed losslessly).');
  else if (game.movies && !movies) log('This browser has no H.265 encoder: the movies are kept as they are (packed losslessly).');
  if (game.audio && options.audio === false) log('Opus unticked: the sounds are kept as they are (packed losslessly).');
  else if (game.audio && !audio) log('This browser has no Opus encoder: the sounds are kept as they are (packed losslessly).');
  const bink = game.movies?.container === 'bink';
  const setup = {
    movies, audio,
    wmv3: movies && !bink ? await tools.loadWmv3() : null,
    bink: movies && bink ? await tools.loadBink() : null,
    xma: audio ? await tools.loadXma() : null,
    parse: audio ? audioContainer(game.audio) : null,
    rates: ratesOf(game.audio),
  };
  // ilomilo-nx-installer (2026-11-25): game.json "opcm" { match, bitrate }: a file of 16-bit PCM (an all-PCM XACT bank)
  // as NAME.opcm (lib/opcm.js, the base's sdk/include/rex/filesystem/opus_pcm.h), looked at before "audio".
  setup.opcm = !!game.opcm && options.audio !== false && (!!tools.encodeOpus || (await canEncodeOpus()));
  // pgr3-nx-installer: the songs, under the page's sound option
  setup.music = !!game.music && options.audio !== false && (!!tools.encodeOpus || (await canEncodeOpus()));
  if (game.music && options.audio === false) log('Opus unticked: the music is kept as it is (packed losslessly).');
  else if (game.music && !setup.music) log('This browser has no Opus encoder: the music is kept as it is (packed losslessly).');
  setup.musicDec = setup.music ? await tools.loadMusic() : null;
  setup.kind = (path) => (setup.opcm && fits(game.opcm.match, path) ? 'opcm'
    : setup.audio && fits(game.audio.match, path) ? 'xmop'
    : setup.music && fits(game.music.match, path) ? 'opus'
    : setup.movies && fits(game.movies.match, path) ? 'hevc' : null);
  return setup;
}

async function* blobChunks(blob, size = 8 << 20) {
  for (let at = 0; at < blob.size; at += size)
    yield new Uint8Array(await blob.slice(at, Math.min(blob.size, at + size)).arrayBuffer());
}

const asFile = (blob) => ({ size: blob.size, read: async (o, n) => new Uint8Array(await blob.slice(o, o + n).arrayBuffer()) });

// File `f` re-encoded (`kind` 'hevc', 'xmop', 'opcm' or 'opus') into the zip under `dir`: { name, size, held } (name: the entry's, in the
// game folder; held: for a stand-in (NAME.lz4b, NAME.xmop...), the size of the file it stands for, for lib/vfs_index.js;
// null for a plain file) or { why } when it is kept as it is. compress(bytes, codec): the packing workers; cores: for in-flight blocks.
export async function reencodeInto(zip, dir, f, kind, { game, setup, compress, cores, audioFiles, tools = {} }) {
  // pgr3-nx-installer: a song setup.songs (lib/music.js songQueue, music_worker.js) has made already is not read here
  const queued = kind === 'opus' && setup.songs ? setup.songs.take(f) : null;
  const bytes = queued ? null : await f.read(0, f.size);
  if (kind === 'opcm') {
    // tools.encodeOpus (Node): (pcm, channels, rate, bitrate) -> { packets, preSkip48 }; lib/opcm.js takes 48 kHz samples
    const encode = tools.encodeOpus
      ? async (pcm48, channels, bitrate) => {
        const r = await tools.encodeOpus(pcm48, channels, 48000, bitrate);
        return { packets: r.packets, preSkip: r.preSkip48 ?? r.preSkip };
      }
      : undefined;
    const r = await makeOpcm(bytes, game.opcm.bitrate ?? 128000, () => {}, encode);
    if (!r.opcm) return { why: r.why };
    const name = `${f.path}.opcm`;
    await zip.addFile(`${dir}/${name}`, r.opcm.size, blobChunks(r.opcm));
    return { name, size: r.opcm.size, held: f.size };
  }
  if (kind === 'opus') {
    const r = queued ? await queued
      : await makeOggOpus(bytes, setup.musicDec, { kbps: game.music.kbps ?? 96, encodeOpus: tools.encodeOpus || null });
    if (!r.bytes) return { why: r.why };
    const name = `${f.path}.opus`;  // a plain file: the player opens it in place of NAME
    await zip.addBytes(`${dir}/${name}`, r.bytes);
    return { name, size: r.bytes.length, held: null };
  }
  if (kind === 'hevc' && setup.bink) {
    // NAME.hevc stands for the .bik (its header holds the .bik's size: held)
    // game.json movies "mean_psnr", "min_psnr", "keep_above", "min_kbps": lib/biks.js's quality aim (pgr3-nx's own)
    const m = game.movies;
    const r = await reencodeBink(bytes, setup.bink, { fraction: m.fraction ?? 0.22, gop: m.gop ?? 120,
                                                      minKbps: m.min_kbps ?? 300, meanPsnr: m.mean_psnr ?? null,
                                                      minPsnr: m.min_psnr ?? null,
                                                      keepAbove: m.keep_above ?? null });
    if (!r.bytes) return { why: r.why };
    const name = `${f.path}.hevc`;
    const note = `${r.kbps} kbit/s` +
                 (r.psnr ? `, PSNR ${r.psnr.mean.toFixed(1)} dB (lowest ${r.psnr.min.toFixed(1)}), ${r.tries} encodes` : '');
    if (m.zxc) {
      const size = await zip.addStream(`${dir}/${name}${SUFFIX}`, pack(asFile(r.bytes), compress, { codec: 'zxc', inFlight: cores * 4 }));
      return { name: name + SUFFIX, size, held: f.size, kbps: r.kbps, note };
    }
    await zip.addFile(`${dir}/${name}`, r.bytes.size, blobChunks(r.bytes));
    return { name, size: r.bytes.size, held: f.size, kbps: r.kbps, note };
  }
  if (kind === 'hevc') {
    const r = await reencodeMovie(bytes, setup.wmv3, { fraction: game.movies.fraction ?? 0.35, gop: game.movies.gop ?? 120 });
    if (!r.bytes) return { why: r.why };
    const blob = new Blob([r.bytes]);
    if (game.movies.zxc) {
      const size = await zip.addStream(`${dir}/${f.path}${SUFFIX}`, pack(asFile(blob), compress, { codec: 'zxc', inFlight: cores * 4 }));
      return { name: f.path + SUFFIX, size, held: blob.size };
    }
    await zip.addFile(`${dir}/${f.path}`, blob.size, blobChunks(blob));
    return { name: f.path, size: blob.size, held: null };
  }
  const a = game.audio;
  const r = await makeXmop(bytes, setup.xma, {
    path: f.path, pack: audioFiles.indexOf(f.path), rules: a.bitrates, jobs: Math.max(1, Math.min(4, cores)),
    parse: setup.parse, rates: setup.rates, ids: a.ids, ...(tools.encodeOpus ? { encodeOpus: tools.encodeOpus } : {}),
  });
  if (!r.parts) return { why: r.why };
  const blob = new Blob(r.parts);
  const name = `${f.path}.xmop`;
  if (a.pack) {
    // packed only when that saves enough (the Opus does not compress; a file's stored bytes may): packed once, kept in
    // memory (a sound file is at most a few tens of MB), and written packed or as it is
    const parts = [];
    let packed = 0;
    for await (const c of pack(asFile(blob), compress, { codec: a.pack, inFlight: cores * 4 })) { parts.push(c); packed += c.length; }
    if (1 - packed / blob.size >= (a.min_saving ?? 0.05)) {
      const size = await zip.addStream(`${dir}/${name}${SUFFIX}`, (async function* () { yield* parts; })());
      return { name: name + SUFFIX, size, held: f.size, made: r.made, candidates: r.candidates, kept: r.kept };
    }
  }
  await zip.addFile(`${dir}/${name}`, blob.size, blobChunks(blob));
  return { name, size: blob.size, held: f.size, made: r.made, candidates: r.candidates, kept: r.kept };
}
