// pgr3-nx-installer (2026-12-03, the user: "the installer makes the rencoded audio and rencoded and compressed video
// right?", "check the other ports please they have done it already please add both"): one of PGR3's songs (the radio's
// WMA v2 and the front end's MP3, played through XMP) as NAME.opus, an Ogg Opus file, as pgr3-nx's
// tools/pgr3_music_opus.py makes it with ffmpeg (48 kHz, VBR, 20 ms frames, game.json music "kbps", 96 by default: the
// user's "just go with 96kb its fine"). The port's player (sdk/src/kernel/xam/apps/xmp_app.cpp, PlayActiveSong) opens
// NAME.opus when it is there and plays it with libopus (sdk/src/audio/wma_player.cpp, PlayOggOpus: the Ogg pages, the
// OpusHead's channels and pre-skip); the game names only the songs its playlists list, so the original is left out.
//   1. the song decoded by wasm/music (FFmpeg 4.4's ASF / MP3 demuxers and WMA / MP3 decoders, the port's own), a
//      second at a time;
//   2. resampled to 48 kHz (lib/resample.js's Resampler, a block at a time) and encoded by the browser's Opus encoder
//      (WebCodecs' AudioEncoder, libopus); in Node (tests) tools.encodeOpus (test/opus_node.mjs: ffmpeg's libopus,
//      given the song's own rate);
//   3. written as Ogg Opus (RFC 7845): OpusHead, OpusTags, the packets about a second a page, the last page's granule
//      position the song's length.
// Returns { bytes: null, why } (the song is kept as it is) when it does not decode or its Opus is not smaller.
import { opusConfig } from './audio.js';
import { Resampler } from './resample.js';

const OPUS_RATE = 48000;
const FRAME = 960;  // 20 ms at 48 kHz
const OPUS_LOOKAHEAD = 312;  // libopus's pre-skip at 48 kHz, when the encoder does not say

// ---- Ogg Opus -------------------------------------------------------------------------------------------------------

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; ++i) {
    let r = i << 24;
    for (let k = 0; k < 8; ++k) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0;
  for (let i = 0; i < bytes.length; ++i) c = ((c << 8) ^ CRC[((c >>> 24) ^ bytes[i]) & 0xff]) >>> 0;
  return c;
}

// One Ogg page of whole packets (RFC 3533). flags: 2 the first page, 4 the last.
function oggPage(packets, { serial, seq, granule, flags }) {
  const lacing = [];
  let body = 0;
  for (const p of packets) {
    for (let n = p.length; ; n -= 255) {
      lacing.push(Math.min(n, 255));
      if (n < 255) break;
    }
    body += p.length;
  }
  if (lacing.length > 255) throw new Error('an Ogg page of more than 255 segments');
  const page = new Uint8Array(27 + lacing.length + body);
  const v = new DataView(page.buffer);
  page.set([0x4f, 0x67, 0x67, 0x53]);  // "OggS", version 0
  page[5] = flags;
  v.setBigUint64(6, BigInt(granule), true);
  v.setUint32(14, serial, true);
  v.setUint32(18, seq, true);
  page[26] = lacing.length;
  page.set(lacing, 27);
  let at = 27 + lacing.length;
  for (const p of packets) { page.set(p, at); at += p.length; }
  v.setUint32(22, crc32(page), true);
  return page;
}

// An Opus packet's samples at 48 kHz, from its TOC byte (RFC 6716, 3.1).
export function opusPacketSamples(p) {
  if (!p.length) return 0;
  const config = p[0] >> 3;
  const size = config < 12 ? [480, 960, 1920, 2880][config & 3]
    : config < 16 ? [480, 960][config & 1]
    : [120, 240, 480, 960][config & 3];
  const code = p[0] & 3;
  const count = code === 0 ? 1 : code < 3 ? 2 : p.length > 1 ? p[1] & 0x3f : 0;
  return size * count;
}

// The Ogg Opus file of `packets`: samples, the song's length at 48 kHz (the last page's granule position less the
// pre-skip); inputRate, the song's own rate (OpusHead's, informative).
export function oggOpus(packets, { channels, preSkip, inputRate, samples, serial = 0x50475233, vendor = 'pgr3-nx-installer' }) {
  if (!packets.length) throw new Error('no Opus packets');
  const head = new Uint8Array(19);
  const hv = new DataView(head.buffer);
  head.set(new TextEncoder().encode('OpusHead'));
  head[8] = 1;
  head[9] = channels;
  hv.setUint16(10, preSkip, true);
  hv.setUint32(12, inputRate, true);
  // 16: output gain 0; 18: channel mapping family 0 (mono or stereo)
  const vend = new TextEncoder().encode(vendor);
  const tags = new Uint8Array(8 + 4 + vend.length + 4);
  tags.set(new TextEncoder().encode('OpusTags'));
  new DataView(tags.buffer).setUint32(8, vend.length, true);
  tags.set(vend, 12);
  const pages = [oggPage([head], { serial, seq: 0, granule: 0, flags: 2 }), oggPage([tags], { serial, seq: 1, granule: 0, flags: 0 })];
  // a page's granule position: the samples of every packet completed so far, the pre-skip's among them (RFC 7845, 4)
  const end = preSkip + samples;
  let granule = 0, seq = 2;
  for (let i = 0; i < packets.length;) {
    const group = [];
    let lacing = 0;
    while (i < packets.length && group.length < 50) {  // about a second a page
      const l = Math.floor(packets[i].length / 255) + 1;
      if (lacing + l > 255) break;
      lacing += l;
      granule += opusPacketSamples(packets[i]);
      group.push(packets[i++]);
    }
    if (!group.length) throw new Error('an Opus packet too large for an Ogg page');
    const last = i === packets.length;
    pages.push(oggPage(group, { serial, seq: seq++, granule: last ? Math.min(granule, end) : granule, flags: last ? 4 : 0 }));
  }
  const out = new Uint8Array(pages.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of pages) { out.set(p, at); at += p.length; }
  return out;
}

// ---- the encoders ---------------------------------------------------------------------------------------------------

const sleep = () => new Promise((r) => setTimeout(r, 1));

// The browser's: push(interleaved floats at `rate`), end() -> { packets, preSkip }. Always given 48 kHz from
// lib/resample.js: Chrome takes 44.1 kHz too, but its own resampler delays the sound by 35 samples (at 48 kHz) that the
// OpusHead's pre-skip does not count (measured 2026-12-03: the song 35 samples late, -2 dB SDR against 18 dB in time).
async function browserEncoder(channels, rate, bitrate) {
  const encRate = OPUS_RATE;
  const rs = rate === OPUS_RATE ? null : new Resampler(channels, rate, OPUS_RATE);
  const packets = [];
  let preSkip = null, failure = null, time = 0;
  const encoder = new AudioEncoder({
    output: (chunk, meta) => {
      const d = new Uint8Array(chunk.byteLength);
      chunk.copyTo(d);
      packets.push(d);
      const desc = meta?.decoderConfig?.description;
      if (preSkip === null && desc) {
        const h = desc instanceof ArrayBuffer ? new Uint8Array(desc) : new Uint8Array(desc.buffer, desc.byteOffset, desc.byteLength);
        if (h.length >= 12 && new TextDecoder().decode(h.subarray(0, 8)) === 'OpusHead') preSkip = h[10] | (h[11] << 8);
      }
    },
    error: (e) => { failure = e; },
  });
  encoder.configure(opusConfig(channels, bitrate, encRate));
  const feed = (part) => {
    const n = part.length / channels;
    if (!n) return;
    const data = new AudioData({ format: 'f32', sampleRate: encRate, numberOfFrames: n, numberOfChannels: channels,
                                 timestamp: Math.round(time * 1e6 / encRate), data: part });
    encoder.encode(data);
    data.close();
    time += n;
  };
  const check = () => { if (failure) throw new Error(`the Opus encoder failed: ${failure.message || failure}`); };
  return {
    async push(pcm) {
      check();
      feed(rs ? rs.push(pcm) : pcm);
      while (encoder.encodeQueueSize > 8 && !failure) await sleep();
    },
    async end() {
      try {
        check();
        if (rs) feed(rs.end());
        feed(new Float32Array(Math.ceil(2 * FRAME * encRate / OPUS_RATE) * channels));  // the encoder's tail covers the last samples
        await encoder.flush();
        check();
      } finally {
        if (encoder.state !== 'closed') encoder.close();
      }
      return { packets, preSkip: preSkip ?? OPUS_LOOKAHEAD };
    },
    close() { if (encoder.state !== 'closed') encoder.close(); },
  };
}

// tools.encodeOpus (Node): (pcm, channels, rate, bitrate) -> { packets, preSkip48 }, given the whole song.
function wholeEncoder(encodeOpus, channels, rate, bitrate) {
  const parts = [];
  let n = 0;
  return {
    async push(pcm) { parts.push(pcm); n += pcm.length; },
    async end() {
      const pcm = new Float32Array(n);
      let at = 0;
      for (const p of parts) { pcm.set(p, at); at += p.length; }
      const r = await encodeOpus(pcm, channels, rate, bitrate);
      return { packets: r.packets, preSkip: r.preSkip48 ?? r.preSkip };
    },
    close() {},
  };
}

// bytes: the song (a .wma or .mp3); dec: an instance of wasm/music.mjs. -> { bytes: Uint8Array, seconds } or
// { bytes: null, why }.
export async function makeOggOpus(bytes, dec, { kbps = 96, encodeOpus = null } = {}) {
  const ptr = dec._music_malloc(bytes.length);
  if (!ptr) return { bytes: null, why: 'out of memory' };
  let enc = null, frames = 0, channels = 0, rate = 0, r;
  try {
    dec.HEAPU8.set(bytes, ptr);
    const opened = dec._music_open(ptr, bytes.length);
    if (opened < 0) return { bytes: null, why: `not a song this page decodes (${opened})` };
    channels = dec._music_channels();
    rate = dec._music_rate();
    if (channels > 2) return { bytes: null, why: `${channels} channels` };
    const bitrate = kbps * 1000;
    enc = encodeOpus ? wholeEncoder(encodeOpus, channels, rate, bitrate) : await browserEncoder(channels, rate, bitrate);
    for (;;) {
      const n = dec._music_decode(rate);  // a second
      if (n < 0) return { bytes: null, why: `a packet did not decode (${n})` };
      if (n === 0) break;
      const p = dec._music_pcm() >> 2;
      await enc.push(dec.HEAPF32.slice(p, p + n * channels));
      frames += n;
    }
    if (!frames) return { bytes: null, why: 'no samples' };
    r = await enc.end();
    enc = null;
  } finally {
    if (enc) enc.close();
    dec._music_close();
    dec._music_free(ptr);
  }
  const samples = Math.round(frames * OPUS_RATE / rate);
  if (r.packets.reduce((n, p) => n + opusPacketSamples(p), 0) < r.preSkip + samples) {
    return { bytes: null, why: 'the Opus is shorter than the song' };
  }
  const ogg = oggOpus(r.packets, { channels, preSkip: r.preSkip, inputRate: rate, samples });
  if (ogg.length >= bytes.length) return { bytes: null, why: 'its Opus is not smaller' };
  return { bytes: ogg, seconds: frames / rate };
}

// pgr3-nx-installer (2026-12-03): the songs converted `limit` at a time (music_worker.js), ahead of the order the zip
// takes them in, at most 2 x limit made and not yet taken (a song's Opus is a few MB). files: the songs in that order;
// convert(file) -> { bytes, why }. take(file) -> its conversion (a promise), or null for a file not in the list (the
// caller then converts it itself). stop(): no more started.
export function songQueue(files, convert, limit) {
  const jobs = new Map();
  let next = 0, taken = 0, running = 0, stopped = false;
  const fill = () => {
    while (!stopped && next < files.length && running < limit && next - taken < 2 * limit) {
      const f = files[next++];
      running++;
      jobs.set(f.path, Promise.resolve().then(() => convert(f))
        .catch((e) => ({ bytes: null, why: e.message || String(e) }))
        .finally(() => { running--; fill(); }));
    }
  };
  return {
    take(f) {
      fill();
      const job = jobs.get(f.path);
      if (!job) return null;
      jobs.delete(f.path);
      taken++;
      fill();
      return job;
    },
    stop() { stopped = true; },
  };
}

// For tests: the parts that need no browser.
export const __test = { oggPage, crc32 };
