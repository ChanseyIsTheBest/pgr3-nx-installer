// blur-nx-installer (2026-11-21, the user: "rencode video and audio to opus and h265", "also Bink videos ZXC compressed
// loading as well like sart"): one of Blur's Bink 1 movies (Ui/movies/*.bik, "BIKi") as NAME.bik.hevc, the movie with
// its pictures as H.265, which lib/install.js then packs as ZXC blocks (NAME.bik.hevc.lz4b). The format is rr6-nx's
// (sdk/include/rex/filesystem/sfd_hevc.h); blur-nx's app/src/cpu/blur_bink_hevc.cpp plays it on the Switch's NVDEC, and
// its tools/bik_hevc_pack.py makes the same file with ffmpeg. rr6-nx-installer's lib/sfdh.js with a Bink reader instead
// of its MPEG-1 one (credit rr6-nx and culdcept-nx):
//   1. each frame's video data found (the bytes after the frame's audio tracks; every other byte is kept as it is);
//   2. each frame decoded (wasm/bink: FFmpeg's Bink decoder; Bink has no reordering) and encoded by the browser's H.265
//      encoder (WebCodecs, the computer's video hardware) at `fraction` of the movie's own video bitrate, a keyframe
//      every `gop` frames, one picture out per picture in, no reordering;
//   3. NAME.bik.hevc written: the .bik's bytes but each frame's video data (a 10-byte tag, then zeros), and the H.265
//      frames, each led by an access unit delimiter.
// Returns { bytes: null, why } (the .bik is packed as it is) when the browser has no H.265 encoder or something does not
// fit.
const MAGIC = 'RXSFDH01';
const TAG_BYTES = 10;
const AUD = new Uint8Array([0, 0, 0, 1, 0x46, 0x01, 0x50]);  // an H.265 access unit delimiter

// rr6-nx-installer's: Main profile, level 4, Annex B (start codes), the video hardware when there is one
export function hevcConfig(width, height, kbps, fps) {
  return {
    codec: 'hvc1.1.6.L120.B0',
    width, height,
    bitrate: Math.round(kbps * 1000),
    bitrateMode: 'variable',
    framerate: fps,
    hardwareAcceleration: 'prefer-hardware',
    latencyMode: 'quality',
    hevc: { format: 'annexb' },
  };
}

export async function canEncodeHevc() {
  if (typeof VideoEncoder === 'undefined') return false;
  try {
    return !!(await VideoEncoder.isConfigSupported(hevcConfig(1280, 720, 2500, 30))).supported;
  } catch {
    return false;
  }
}

// Bink 1's layout (little-endian): 0 "BIK" and the revision, 8 the frame count, 20 width, 24 height, 28 / 32 the frame
// rate's numerator / denominator, 36 the video flags, 40 the audio track count T, then 12 x T bytes of track data, then
// (frames + 1) u32 offsets (bit 0: a keyframe), frame 0 right after them. A frame: for each audio track a u32 size and
// that many bytes, then the video data to the frame's end.
// -> { vids: [[start, end]], width, height, fps, tag, flags, videoBytes }; throws when the file is not one of these.
export function binkVideo(d) {
  if (d.length < 44 || d[0] !== 0x42 || d[1] !== 0x49 || d[2] !== 0x4B) throw new Error('not a Bink file');
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const tag = v.getUint32(0, true);
  const revision = String.fromCharCode(d[3]);
  if (revision < 'c' || revision > 'i') throw new Error(`Bink revision ${revision}, not one this installer reads`);
  const frames = v.getUint32(8, true);
  const width = v.getUint32(20, true), height = v.getUint32(24, true);
  const fpsNum = v.getUint32(28, true), fpsDen = v.getUint32(32, true);
  const flags = v.getUint32(36, true);
  const tracks = v.getUint32(40, true);
  if (!frames || !fpsNum || !fpsDen || width & 1 || height & 1) throw new Error('a Bink header this installer does not read');
  if (flags & 0x00100000) throw new Error('a Bink movie with alpha');  // H.265 has no alpha plane
  const indexAt = 44 + 12 * tracks;
  if (indexAt + 4 * (frames + 1) > d.length) throw new Error('the frame index runs past the file');
  const offset = (i) => v.getUint32(indexAt + 4 * i, true) & ~1;
  if (offset(0) !== indexAt + 4 * (frames + 1) || offset(frames) > d.length) {
    throw new Error('the frame index is not where Bink 1 has it');
  }
  const vids = [];
  let videoBytes = 0;
  for (let i = 0; i < frames; i++) {
    let p = offset(i);
    const end = offset(i + 1);
    if (end < p) throw new Error(`frame ${i} ends before it starts`);
    for (let t = 0; t < tracks; t++) {
      if (p + 4 > end) throw new Error(`frame ${i}: its audio runs past the frame`);
      p += 4 + v.getUint32(p, true);
    }
    if (p > end || end - p < TAG_BYTES) throw new Error(`frame ${i}: ${end - p} bytes of video data, too few for a tag`);
    vids.push([p, end]);
    videoBytes += end - p;
  }
  return { vids, width, height, fps: fpsNum / fpsDen, tag, flags, videoBytes };
}

// ---- the .hevc file (rr6-nx's format) ------------------------------------------------------------------------------

// Segments: the file as it is (kind 0, from the stored bytes) but each frame's video data: its tag (kind 2, picture k)
// and zeros (kind 1). The pictures table maps a tag's index to a frame: here frame k is picture k.
function build(d, vids, frames, width, height, fps) {
  const segs = [], stored = [];
  let storedLen = 0, pos = 0;
  const addStored = (from, to) => {
    segs.push({ off: from, len: to - from, kind: 0, pic: 0, src: storedLen });
    stored.push(d.subarray(from, to));
    storedLen += to - from;
  };
  vids.forEach(([vs, ve], k) => {
    if (vs > pos) addStored(pos, vs);
    segs.push({ off: vs, len: TAG_BYTES, kind: 2, pic: k, src: 0 });
    if (ve > vs + TAG_BYTES) segs.push({ off: vs + TAG_BYTES, len: ve - vs - TAG_BYTES, kind: 1, pic: 0, src: 0 });
    pos = ve;
  });
  if (pos < d.length) addStored(pos, d.length);
  const hdr = 96, segOff = hdr, storedOff = segOff + 32 * segs.length, picOff = storedOff + storedLen;
  const frameTab = picOff + 4 * vids.length, dataOff = frameTab + 16 * frames.length;
  const head = new Uint8Array(storedOff);
  const v = new DataView(head.buffer);
  const u64 = (dv, o, x) => { dv.setUint32(o, x % 0x100000000, true); dv.setUint32(o + 4, Math.floor(x / 0x100000000), true); };
  for (let i = 0; i < 8; i++) head[i] = MAGIC.charCodeAt(i);
  v.setUint32(8, 1, true);
  v.setUint32(12, segs.length, true);
  u64(v, 16, d.length);
  u64(v, 24, segOff);
  u64(v, 32, storedOff);
  u64(v, 40, storedLen);
  v.setUint32(48, vids.length, true);
  u64(v, 56, picOff);
  v.setUint32(64, width, true);
  v.setUint32(68, height, true);
  v.setUint32(72, frames.length, true);
  v.setUint32(76, Math.round(fps * 1000), true);
  u64(v, 80, frameTab);
  segs.forEach((s, i) => {
    const o = segOff + 32 * i;
    u64(v, o, s.off);
    u64(v, o + 8, s.len);
    v.setUint32(o + 16, s.kind, true);
    v.setUint32(o + 20, s.pic, true);
    u64(v, o + 24, s.src);
  });
  const tail = new Uint8Array(4 * vids.length + 16 * frames.length);
  const tv = new DataView(tail.buffer);
  vids.forEach((_, i) => tv.setUint32(4 * i, i, true));
  let at = dataOff;
  frames.forEach((f, i) => {
    const o = 4 * vids.length + 16 * i;
    u64(tv, o, at);
    tv.setUint32(o + 8, f.data.length, true);
    tv.setUint32(o + 12, f.key ? 1 : 0, true);
    at += f.data.length;
  });
  return new Blob([head, ...stored, tail, ...frames.map((f) => f.data)]);
}

// The H.265 frames as the port takes them: in order, the first a keyframe, each led by an access unit delimiter.
// -> [{ data, key }] or a string saying why not.
export function accessUnits(chunks, count) {
  if (chunks.length !== count) return `${chunks.length} H.265 frames for ${count}`;
  for (let i = 1; i < chunks.length; ++i)
    if (chunks[i].timestamp <= chunks[i - 1].timestamp) return 'the encoder reordered frames';
  if (!chunks[0].key) return 'the first H.265 frame is not a keyframe';
  const startsWithAud = (c) => {
    const i = c[2] === 1 ? 3 : c[3] === 1 ? 4 : -1;
    return c[0] === 0 && c[1] === 0 && i > 0 && ((c[i] >> 1) & 0x3f) === 35;
  };
  return chunks.map((c) => {
    if (startsWithAud(c.data)) return { data: c.data, key: c.key };
    const data = new Uint8Array(AUD.length + c.data.length);
    data.set(AUD);
    data.set(c.data, AUD.length);
    return { data, key: c.key };
  });
}

// pgr3-nx-installer (2026-12-03, the user: "you can check the files that rencoded files that are already good quality on
// the pc right"): a decoded picture's PSNR against the Bink picture (I420), as pgr3-nx's tools/bik_hevc_pack.py takes it:
// the mean squared difference over the whole 4:2:0 picture, Y, U and V together. The decoder's picture is NV12 (the
// video hardware's) or I420.
async function framePsnr(vf, pic, width, height) {
  const buf = new Uint8Array(vf.allocationSize());
  const layout = await vf.copyTo(buf);
  const cw = width >> 1, chh = height >> 1, uAt = width * height, vAt = uAt + cw * chh;
  let se = 0;
  for (let r = 0, o = layout[0].offset; r < height; ++r, o += layout[0].stride) {
    for (let c = 0, b = r * width; c < width; ++c) {
      const d = buf[o + c] - pic[b + c];
      se += d * d;
    }
  }
  if (vf.format === 'NV12') {
    for (let r = 0, o = layout[1].offset; r < chh; ++r, o += layout[1].stride) {
      for (let c = 0; c < cw; ++c) {
        const du = buf[o + 2 * c] - pic[uAt + r * cw + c], dv = buf[o + 2 * c + 1] - pic[vAt + r * cw + c];
        se += du * du + dv * dv;
      }
    }
  } else if (vf.format === 'I420') {
    for (let k = 1; k < 3; ++k) {
      const at = k === 1 ? uAt : vAt;
      for (let r = 0, o = layout[k].offset; r < chh; ++r, o += layout[k].stride) {
        for (let c = 0; c < cw; ++c) {
          const d = buf[o + c] - pic[at + r * cw + c];
          se += d * d;
        }
      }
    }
  } else {
    throw new Error(`a decoded picture in ${vf.format}`);
  }
  return se ? 10 * Math.log10(255 * 255 * (width * height * 3 / 2) / se) : 99;
}

async function canDecodeHevc(codec, width, height) {
  if (typeof VideoDecoder === 'undefined') return false;
  try {
    return !!(await VideoDecoder.isConfigSupported({ codec, codedWidth: width, codedHeight: height })).supported;
  } catch {
    return false;
  }
}

// One encode of the movie: each Bink picture decoded (wasm/bink) and encoded; with `measure`, the H.265 decoded as it
// comes out (the browser's VideoDecoder) and every `every`th picture's PSNR taken against the Bink picture.
// -> { chunks, psnr: { mean, min, n } or null (not measured) } or { why }.
async function encodeOnce(bytes, bink, movie, config, gop, measure, every) {
  const { vids, width, height, fps, tag, flags } = movie;
  if (bink._bink_open(width, height, tag, flags) < 0) return { why: 'the Bink decoder did not open' };
  const frameBytes = width * height * 3 / 2;
  let inputSize = 1 << 20, input = bink._bink_malloc(inputSize);
  const chunks = [], pics = new Map(), psnrs = [], copies = [];
  let failure = null, shown = 0, decoded = 0, unmeasured = null, decoder = null;
  if (measure) {
    decoder = new VideoDecoder({
      output: (vf) => {
        const pic = pics.get(decoded);
        pics.delete(decoded++);
        if (!pic || unmeasured) { vf.close(); return; }
        copies.push(framePsnr(vf, pic, width, height).then((p) => { psnrs.push(p); }, (e) => { unmeasured = e; })
          .finally(() => vf.close()));
      },
      error: (e) => { unmeasured = e; },
    });
    decoder.configure({ codec: config.codec, codedWidth: width, codedHeight: height, hardwareAcceleration: 'prefer-hardware' });
  }
  const encoder = new VideoEncoder({
    output: (chunk) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      chunks.push({ data, key: chunk.type === 'key', timestamp: chunk.timestamp });
      if (decoder && !unmeasured && decoder.state === 'configured') {
        try {
          decoder.decode(new EncodedVideoChunk({ type: chunk.type, timestamp: chunk.timestamp, data }));
        } catch (e) {
          unmeasured = e;
        }
      }
    },
    error: (e) => { failure = e; },
  });
  encoder.configure(config);
  const busy = () => encoder.encodeQueueSize > 8 || (decoder && !unmeasured && decoder.decodeQueueSize > 8);
  try {
    for (let k = 0; k < vids.length && !failure; k++) {
      const [a, b] = vids[k];
      const len = b - a;
      if (len > inputSize) {
        bink._bink_free(input);
        inputSize = len;
        input = bink._bink_malloc(inputSize);
      }
      bink.HEAPU8.set(bytes.subarray(a, b), input);
      if (bink._bink_decode(input, len) !== 1) return { why: `Bink frame ${k} did not decode` };
      const p = bink._bink_picture();
      const pic = bink.HEAPU8.slice(p, p + frameBytes);
      if (decoder && shown % every === 0) pics.set(shown, pic);
      const frame = new VideoFrame(pic, {
        format: 'I420', codedWidth: width, codedHeight: height,
        timestamp: Math.round(shown * 1e6 / fps), duration: Math.round(1e6 / fps),
      });
      encoder.encode(frame, { keyFrame: shown % gop === 0 });
      frame.close();
      shown++;
      while (busy() && !failure) await new Promise((r) => setTimeout(r, 1));
    }
    if (!failure) await encoder.flush();
    if (decoder && !unmeasured) {
      try {
        await decoder.flush();
      } catch (e) {
        unmeasured = e;
      }
    }
    await Promise.all(copies);
  } catch (e) {
    failure = failure || e;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
    if (decoder && decoder.state !== 'closed') decoder.close();
    bink._bink_free(input);
    bink._bink_close();
  }
  if (failure) return { why: `the encoder failed: ${failure.message || failure}` };
  if (shown !== vids.length) return { why: `${shown} frames decoded of ${vids.length}` };
  const measured = measure && !unmeasured && psnrs.length === Math.ceil(vids.length / every);
  return {
    chunks,
    psnr: measured ? { mean: psnrs.reduce((s, x) => s + x, 0) / psnrs.length, min: Math.min(...psnrs), n: psnrs.length } : null,
  };
}

// bytes: the .bik; bink: an instance of wasm/bink.mjs. -> { bytes: Blob, frames, kbps, psnr, tries } or
// { bytes: null, why }.
// pgr3-nx-installer (2026-12-03): with `meanPsnr`, pgr3-nx's tools/bik_hevc_pack.py's aim (its NVENC constant quality
// stepped until the mean PSNR reaches 40 dB; the movie kept Bink when its H.265 would be `keepAbove` of the Bink video
// or more) on the browser's encoder: the H.265 decoded as it is made (VideoDecoder) and every `every`th picture's PSNR
// taken, and the bitrate (first `fraction` of the movie's own video bitrate) raised until the mean reaches `meanPsnr`, or
// lowered while the mean and the lowest are well over `meanPsnr` and `minPsnr` (an easy movie: its hardest pictures not
// starved; the port's set has no movie's lowest under 34.3 dB), at most `maxTries` encodes. (Raising the bitrate for the
// lowest too, tried: intro.bik 144 MB against the port's 61.) A movie whose mean does not reach it stays Bink. An easy movie gets a low bitrate, a hard one what it
// needs. (The encoder's constant quantizer mode, tried first, needed twice the port's bytes for the same PSNR on a hard
// movie: its rate control spends them better.) Without a decoder for the H.265, one encode at `fraction`
// (blur-nx-installer's). kbps: the H.265's; psnr: { mean, min, n } of the encode kept, when measured.
export async function reencodeBink(bytes, bink, { fraction = 0.22, gop = 120, minKbps = 300, meanPsnr = null, minPsnr = null,
                                                  every = 10, keepAbove = null, maxTries = 6 } = {}) {
  let movie;
  try {
    movie = binkVideo(bytes);
  } catch (e) {
    return { bytes: null, why: e.message || String(e) };
  }
  const { vids, width, height, fps, videoBytes } = movie;
  const binkKbps = videoBytes * 8 / (vids.length / fps) / 1000;
  const configAt = (f) => hevcConfig(width, height, Math.max(minKbps, binkKbps * f), Math.round(fps));
  if (!(await VideoEncoder.isConfigSupported(configAt(fraction))).supported) {
    // PGR3's 1280x64 race results banners: under the video hardware's smallest picture
    return { bytes: null, why: `this browser's H.265 encoder does not take ${width}x${height} at ${fps.toFixed(2)} fps` };
  }
  const measure = meanPsnr !== null && (await canDecodeHevc(configAt(fraction).codec, width, height));
  // PSNR against the bitrate: about 5 dB a doubling; up by the mean's gap, down by the smaller of the two margins
  const floorMin = minPsnr ?? -Infinity;
  const step = (gap, lo, hi) => Math.min(hi, Math.max(lo, 2 ** (gap / 5)));
  const upBy = (p) => step(meanPsnr + 0.3 - p.mean, 1.15, 2);
  const downBy = (p) => step(Math.max(meanPsnr + 0.3 - p.mean, floorMin + 0.3 - p.min), 0.5, 0.87);
  const roomBelow = (p) => p.mean >= meanPsnr + 1.5 && p.min >= floorMin + 1.5;
  let f = fraction, met = null, last = null, tries = 0;  // met: the last encode that reached meanPsnr
  for (;;) {
    const r = await encodeOnce(bytes, bink, movie, configAt(f), gop, measure, every);
    tries++;
    if (r.why) return { bytes: null, why: r.why };
    last = r;
    if (!r.psnr) {  // not measured: this encode
      met = r;
      break;
    }
    if (r.psnr.mean >= meanPsnr) {
      if (met && r.psnr.min < floorMin) break;  // a lower bitrate that starves the hardest pictures: the one before
      met = r;
      if (!roomBelow(r.psnr) || tries >= maxTries || binkKbps * f <= minKbps) break;
      f *= downBy(r.psnr);  // well over: a lower bitrate tried (not under minKbps)
    } else {
      if (met) break;  // a lower bitrate fell short: the one that reached it
      if (tries >= maxTries || f >= 1.5) break;
      f *= upBy(r.psnr);
    }
  }
  if (!met) {
    // as the port's tool: a movie that does not reach the aim stays Bink (PGR3's RankUp_06: 36 dB at twice its rate)
    return { bytes: null, why: `its H.265 reached PSNR ${last.psnr.mean.toFixed(1)} dB (lowest ${last.psnr.min.toFixed(1)}) ` +
                               `at most, under ${meanPsnr} (${minPsnr ?? '-'})` };
  }
  const kept = met;
  const frames = accessUnits(kept.chunks, vids.length);
  if (typeof frames === 'string') return { bytes: null, why: frames };
  const coded = frames.reduce((n, x) => n + x.data.length, 0);
  if (keepAbove !== null && coded >= keepAbove * videoBytes) {
    return { bytes: null, why: `its H.265 would be ${Math.round(coded / videoBytes * 100)} % of its Bink video` };
  }
  return { bytes: build(bytes, vids, frames, width, height, fps), frames: frames.length, psnr: kept.psnr, tries,
           kbps: Math.round(coded * 8 / (frames.length / fps) / 1000), why: null };
}

// For test/biks_node.mjs: the parts that need no browser.
export const __test = { build };
