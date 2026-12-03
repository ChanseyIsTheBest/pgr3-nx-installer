<p align=center><img src="icon.png" width=160 alt=""></p>

# pgr3-nx-installer: Project Gotham Racing 3

The web installer for [pgr3-nx](https://github.com/ChanseyIsTheBest/pgr3-nx) (Project Gotham Racing 3 on the Nintendo
Switch, from the ultimate base), made from
[renut_nx_ultimate_installer](https://github.com/ChanseyIsTheBest/renut_nx_ultimate_installer).

**https://chanseyisthebest.github.io/pgr3-nx-installer/**

The player gives the page their Xbox 360 disc of the game (the PAL edition: an `.iso` or the extracted folder), Title
Update #5 (its `LIVE` package or folder; the port runs the update's code, so it is required) and, optionally, the three
DLC car packs. In the browser, with nothing uploaded, the page writes `switch/pgr3-nx/` with:

- **313 shaders**: 305 in `default.xex` (the update's patch applied), 4 in `gw.xex` (Geometry Wars: Retro Evolved; a
  record of the whole executable, decoded as `default.xex` is), and 4 that the game assembles at run time, built into
  the release NRO (`release/pgr3-nx.nro`, `BANJO_RENUT_RELEASE_SHADERS`).
- **The shader variants compiled for the Switch**, at a coverage the player picks: **95 %** (2,806 variants, the
  default) or **99 %** (8,615), from the console's own pipeline lists of all five cities and the port's predictor.
  More coverage: fewer first-time shader compiles in a race, a longer install. About 15 MB or 47 MB on the SD card
  (PGR3's variants measured at 5,460 bytes each, `deko3d_shaders.bin` of a full install; the manifest's `card_bytes`
  corrected on 2026-12-03 from the template's 13,645: `tools/make_release.py --variant-bytes 5460` for the next release).
- **The game's files** as they are or LZ4-packed, the update in `update/`, the DLC packages in `dlc/` (read in place),
  and the folder index (no scan at the first start).
- **The music as Opus** (an option, on by default): the radio's 202 WMA songs and the front end's 7 MP3 songs as Ogg
  Opus at 96 kbit/s, `NAME.wma.opus` / `NAME.mp3.opus` in place of the originals, which the port's XMP player opens
  (`lib/music.js`, `music_worker.js`; `wasm/music`: FFmpeg 4.4's WMA and MP3 decoders, the WMA decoder's start and end as
  later FFmpeg has them). 1,071 MB to 629 MB in 115 s on 8 workers; against the port's own set
  (tools/pgr3_music_opus.py) the same size and the same signal-to-distortion within 0.2 dB.
- **The movies as H.265** (an option, on by default): each Bink movie as `NAME.bik.hevc.lz4b` (blur-nx-installer's
  `lib/biks.js` and `wasm/bink`), its bitrate stepped as the port's own set was made: the H.265 decoded as it is
  encoded and its PSNR taken, up until the mean reaches 40 dB, down while an easy movie stays well over it; a movie
  the encoder cannot bring there, or cannot take (the 1280x64 race result banners), stays Bink. On this PC's encoder:
  588 MB of Bink to 218 MB of H.265 and 25 MB kept Bink, 1.6 dB better than the port's set on average (which is
  167 MB for the same movies: its NVENC encodes are smaller).

What this fork changed from the template (50ee2bc): XDK 2.0.2099's version 0x0E shader containers, the `xex_image`
record coding and `tools/xex_records_node.mjs`, the records file's `nro_shaders`, every title update file left out of
the game's file list, the port's shader round exclusions beside its passes, `wasm/uam` and `wasm/renut_hlsl` rebuilt
from the port (its uam passes), and `game.json`; then (2026-12-03) the movies' and the music's re-encodes above, with
`test/music_node.mjs`, `test/pgr3_media_browser.html` and `test/pgr3_media_check.py` (each against the port's own
re-encodes).

Tested with `test/full_node.mjs` on the disc and the update (309 shaders made in 45 s, 3,060 variants compiled in 78 s on
15 threads, a 6.3 GB zip; the GLSL matches the port's but for DXC's version) and `test/check_release.py` on the commit.

**1.0.0** (2026-12-03, by ChanseyIsTheBest): `release/pgr3-nx.nro` is pgr3-nx 1.0.0 (PGO+LTO trained on all five
cities, the 3D image at 720 lines, docked with 4x MSAA and SMAA). The page's icon is the game's cover art.

Making a release, testing locally and how the page works: see
[renut_nx_ultimate_installer](https://github.com/ChanseyIsTheBest/renut_nx_ultimate_installer)'s README.

## License

GPL-3.0 ([LICENSE](LICENSE)); the libraries and tools it carries are listed in [NOTICES.md](NOTICES.md). Project Gotham
Racing is a trademark of Microsoft. Not affiliated with or endorsed by Bizarre Creations, Microsoft or Nintendo. You
must provide your own legally obtained copy of the game.
