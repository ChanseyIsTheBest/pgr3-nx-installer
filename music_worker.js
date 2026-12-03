// pgr3-nx-installer (2026-12-03): one music worker: a song (WMA or MP3) as Ogg Opus (lib/music.js, wasm/music.mjs and
// the browser's Opus encoder, which workers have too). lib/install.js runs a few of these at once, ahead of the zip's
// order (lib/music.js songQueue): one song took about 2 s in the page's own thread, 209 of them about 7 minutes.
// Answers { id, bytes, kbps } with { id, bytes, why, seconds } (bytes: the Ogg Opus, or null and why the song is kept).
// The decoder holds one song at a time, so a worker's songs go one after another.
import createMusicModule from './wasm/music.mjs';
import { makeOggOpus } from './lib/music.js';

const dec = await createMusicModule({ print: () => {}, printErr: () => {} });
let chain = Promise.resolve();

async function convert({ id, bytes, kbps }) {
  try {
    const r = await makeOggOpus(bytes, dec, { kbps });
    self.postMessage({ id, bytes: r.bytes, why: r.why ?? null, seconds: r.seconds ?? 0 }, r.bytes ? [r.bytes.buffer] : []);
  } catch (e) {
    self.postMessage({ id, bytes: null, why: e.message || String(e), seconds: 0 });
  }
}

self.onmessage = ({ data }) => { chain = chain.then(() => convert(data)); };
self.postMessage({ ready: true, version: dec._music_version() });
