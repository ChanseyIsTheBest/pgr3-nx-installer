// pgr3-nx-installer (2026-12-03, the user: "the installer makes the rencoded audio and rencoded and compressed video
// right?", "check the other ports please they have done it already please add both"): FFmpeg's WMA and MP3 decoders in
// WebAssembly (wasm/music.mjs, built by wasm/src/music/build.sh from FFmpeg 4.4 with the ASF and MP3 demuxers and the
// WMA v1 / v2 and float MP3 decoders only), for the radio's songs as Ogg Opus (lib/music.js). The same decoders as the
// port's own player (pgr3-nx's sdk/src/audio/wma_player.cpp) and as ffmpeg in its tools/pgr3_music_opus.py. Modeled on
// blur-nx-installer's wasm/src/bink (credit blur-nx-installer, rr6-nx-installer and culdcept-nx-installer).
//
//   music_open(data, size) -> 0 / < 0      the whole file, in this module's memory (music_malloc) until music_close
//   music_channels(), music_rate()          the song's, after music_open
//   music_decode(want) -> frames / 0 / < 0  at least `want` frames decoded (fewer only at the song's end) into
//                                           music_pcm(): interleaved floats; 0 at the end; < 0 when a packet did not
//                                           decode (the caller then keeps the file as it is)
//   music_close(); music_malloc(n); music_free(p); music_version()
#include <emscripten/emscripten.h>
#include <stdlib.h>
#include <string.h>

#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/frame.h>
#include <libavutil/mem.h>

static const uint8_t *src;
static int64_t src_len, src_pos;
static AVIOContext *io;
static AVFormatContext *fmt;
static AVCodecContext *dec;
static AVPacket *pkt;
static AVFrame *frame;
static int stream = -1, channels, rate, flushed, ended;
static float *pcm;
static int pcm_cap, pcm_frames;

static int read_cb(void *opaque, uint8_t *buf, int n) {
  (void)opaque;
  const int64_t left = src_len - src_pos;
  if (left <= 0) return AVERROR_EOF;
  if (n > left) n = (int)left;
  memcpy(buf, src + src_pos, n);
  src_pos += n;
  return n;
}

static int64_t seek_cb(void *opaque, int64_t off, int whence) {
  (void)opaque;
  if (whence & AVSEEK_SIZE) return src_len;
  whence &= ~AVSEEK_FORCE;
  const int64_t p = whence == SEEK_SET ? off : whence == SEEK_CUR ? src_pos + off : whence == SEEK_END ? src_len + off : -1;
  if (p < 0 || p > src_len) return AVERROR(EINVAL);
  src_pos = p;
  return p;
}

EMSCRIPTEN_KEEPALIVE void music_close(void) {
  if (dec) avcodec_free_context(&dec);
  if (fmt) avformat_close_input(&fmt);
  if (io) {
    av_freep(&io->buffer);
    avio_context_free(&io);
  }
  if (pkt) av_packet_free(&pkt);
  if (frame) av_frame_free(&frame);
  free(pcm);
  pcm = NULL;
  pcm_cap = pcm_frames = 0;
  stream = -1;
  channels = rate = flushed = ended = 0;
  src = NULL;
  src_len = src_pos = 0;
}

EMSCRIPTEN_KEEPALIVE int music_open(const uint8_t *data, int size) {
  music_close();
  src = data;
  src_len = size;
  uint8_t *buf = av_malloc(65536);
  if (!buf) return -1;
  io = avio_alloc_context(buf, 65536, 0, NULL, read_cb, NULL, seek_cb);
  if (!io) {
    av_free(buf);
    return -1;
  }
  fmt = avformat_alloc_context();
  if (!fmt) return -1;
  fmt->pb = io;
  fmt->flags |= AVFMT_FLAG_CUSTOM_IO;
  if (avformat_open_input(&fmt, NULL, NULL, NULL) < 0) return -2;  // frees fmt (not io) when it fails
  if (avformat_find_stream_info(fmt, NULL) < 0) return -3;
  AVCodec *codec = NULL;
  stream = av_find_best_stream(fmt, AVMEDIA_TYPE_AUDIO, -1, -1, &codec, 0);
  if (stream < 0 || !codec) return -4;
  dec = avcodec_alloc_context3(codec);
  if (!dec || avcodec_parameters_to_context(dec, fmt->streams[stream]->codecpar) < 0) return -5;
  dec->thread_count = 1;
  if (avcodec_open2(dec, codec, NULL) < 0) return -6;
  channels = dec->channels;
  rate = dec->sample_rate;
  pkt = av_packet_alloc();
  frame = av_frame_alloc();
  if (!pkt || !frame) return -1;
  return channels > 0 && channels <= 8 && rate > 0 ? 0 : -7;
}

// The frame's samples after pcm's, as interleaved floats.
static int append(void) {
  const int n = frame->nb_samples, ch = channels;
  if (frame->channels != ch) return -1;
  if (pcm_frames + n > pcm_cap) {
    const int cap = (pcm_frames + n) * 2;
    float *p = realloc(pcm, (size_t)cap * ch * sizeof(float));
    if (!p) return -1;
    pcm = p;
    pcm_cap = cap;
  }
  float *out = pcm + (size_t)pcm_frames * ch;
  switch (frame->format) {
    case AV_SAMPLE_FMT_FLTP:
      for (int c = 0; c < ch; ++c) {
        const float *s = (const float *)frame->extended_data[c];
        for (int i = 0; i < n; ++i) out[i * ch + c] = s[i];
      }
      break;
    case AV_SAMPLE_FMT_FLT:
      memcpy(out, frame->extended_data[0], (size_t)n * ch * sizeof(float));
      break;
    case AV_SAMPLE_FMT_S16P:
      for (int c = 0; c < ch; ++c) {
        const int16_t *s = (const int16_t *)frame->extended_data[c];
        for (int i = 0; i < n; ++i) out[i * ch + c] = s[i] / 32768.0f;
      }
      break;
    case AV_SAMPLE_FMT_S16: {
      const int16_t *s = (const int16_t *)frame->extended_data[0];
      for (int i = 0; i < n * ch; ++i) out[i] = s[i] / 32768.0f;
      break;
    }
    default:
      return -1;
  }
  pcm_frames += n;
  return 0;
}

EMSCRIPTEN_KEEPALIVE int music_decode(int want) {
  if (!dec) return -1;
  pcm_frames = 0;
  while (pcm_frames < want && !ended) {
    int r = avcodec_receive_frame(dec, frame);
    if (r >= 0) {
      if (append() < 0) return -2;
      continue;
    }
    if (r == AVERROR_EOF) {
      ended = 1;
      break;
    }
    if (r != AVERROR(EAGAIN)) return -3;
    if (flushed) return -4;  // the decoder asks for more after the flush: not expected
    r = av_read_frame(fmt, pkt);
    if (r < 0) {
      flushed = 1;
      if (avcodec_send_packet(dec, NULL) < 0) return -5;
      continue;
    }
    if (pkt->stream_index == stream) r = avcodec_send_packet(dec, pkt);
    else r = 0;
    av_packet_unref(pkt);
    if (r < 0 && r != AVERROR(EAGAIN)) return -6;  // a packet that does not decode
  }
  return pcm_frames;
}

EMSCRIPTEN_KEEPALIVE int music_channels(void) { return channels; }
EMSCRIPTEN_KEEPALIVE int music_rate(void) { return rate; }
EMSCRIPTEN_KEEPALIVE float *music_pcm(void) { return pcm; }
EMSCRIPTEN_KEEPALIVE void *music_malloc(int n) { return malloc(n); }
EMSCRIPTEN_KEEPALIVE void music_free(void *p) { free(p); }
EMSCRIPTEN_KEEPALIVE int music_version(void) { return LIBAVCODEC_VERSION_INT; }
