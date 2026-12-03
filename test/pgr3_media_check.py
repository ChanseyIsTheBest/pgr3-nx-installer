#!/usr/bin/env python3
"""pgr3-nx-installer (2026-12-03, the user: "you can check the files that rencoded files that are already good quality
on the pc right"): test/pgr3_media_browser.html's zip against the originals and against pgr3-nx's own re-encodes (the
set the console plays: tools/pgr3_music_opus.py's media/music_opus96, tools/pgr3_movies_hevc.py's media/movies_hevc).

  - each song (game_root/NAME.opus): its size, its length and its signal-to-distortion against the original, both
    decoded by ffmpeg at 48 kHz, beside the port's NAME.opus;
  - each movie (plain/NAME.bik.hevc): pgr3-nx's tools/bik_hevc_pack.py --check (every byte outside the video data, the
    tags, the H.265 frames and their PSNR against ffmpeg's Bink decode), beside the same check of the port's .hevc; and
    the packed game_root/NAME.bik.hevc.lz4b through the base's block reader test against the plain one.

  python -P test/pgr3_media_check.py ZIP GAME_FOLDER PORT_MEDIA_FOLDER [--port-tree D:/projectgothamracing3/pgr3-nx]
      [--songs-every N]   (every Nth song compared; every one is counted)

FFMPEG (env, default C:/ffmpeg/ffmpeg.exe); LZ4B_TEST (env) as test/check_zip.py. Game data: temporary files only.
"""
import argparse
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

import numpy as np

FFMPEG = os.environ.get('FFMPEG', 'C:/ffmpeg/ffmpeg.exe')
READER_TEST = os.environ.get('LZ4B_TEST', 'D:/ridge racer 6/rr6-nx/out/test_lz4_blocks.exe')


def pcm48(path):
    r = subprocess.run([FFMPEG, '-hide_banner', '-loglevel', 'error', '-i', path, '-f', 'f32le', '-ar', '48000',
                        '-ac', '2', '-c:a', 'pcm_f32le', '-'], capture_output=True, check=True)
    return np.frombuffer(r.stdout, dtype=np.float32).astype(np.float64)


def sdr(ref, x):
    n = min(len(ref), len(x))
    e = ref[:n] - x[:n]
    return 10 * np.log10(np.sum(ref[:n] ** 2) / np.sum(e ** 2))


def movie_check(tree, bik, hevc):
    r = subprocess.run([sys.executable, '-P', os.path.join(tree, 'tools', 'bik_hevc_pack.py'), '--check', bik, hevc,
                        '--psnr-every', '30'], capture_output=True, text=True)
    text = (r.stdout + r.stderr).strip()
    psnr = re.search(r'PSNR every \d+th frame: mean ([\d.]+) dB, min ([\d.]+) dB', text)
    outside = re.search(r'bytes outside the video data that differ: (\d+)', text)
    return r.returncode, psnr, outside, text


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('zip')
    ap.add_argument('game')
    ap.add_argument('port_media')
    ap.add_argument('--port-tree', default='D:/projectgothamracing3/pgr3-nx')
    ap.add_argument('--songs-every', type=int, default=1)
    a = ap.parse_args()
    failed = 0
    temp = tempfile.mkdtemp(prefix='pgr3_media_check_')
    try:
        with zipfile.ZipFile(a.zip) as z:
            names = z.namelist()
            opus = sorted(n for n in names if n.startswith('game_root/') and n.endswith('.opus'))
            if opus:
                mine_mb = sum(z.getinfo(n).file_size for n in opus) / 1048576
                port_mb = sum(os.path.getsize(os.path.join(a.port_media, 'music_opus96', n[len('game_root/'):]))
                              for n in opus) / 1048576
                print(f'{len(opus)} songs: this page {mine_mb:.1f} MB, the port {port_mb:.1f} MB')
            for name in opus[::a.songs_every]:
                rel = name[len('game_root/'):-len('.opus')]
                mine = z.extract(name, temp)
                orig = os.path.join(a.game, rel)
                port = os.path.join(a.port_media, 'music_opus96', rel + '.opus')
                o, m, p = pcm48(orig), pcm48(mine), pcm48(port)
                print(f'{rel}: {os.path.getsize(orig) / 1048576:.2f} MB')
                print(f'  this page: {os.path.getsize(mine) / 1048576:.2f} MB, {len(m) // 2} frames, SDR {sdr(o, m):.1f} dB')
                print(f'  the port:  {os.path.getsize(port) / 1048576:.2f} MB, {len(p) // 2} frames, SDR {sdr(o, p):.1f} dB'
                      f' (the song: {len(o) // 2} frames)')
                if abs(len(m) - len(o)) > 4 or sdr(o, m) < sdr(o, p) - 1.5:
                    print('  FAIL: shorter, longer or worse than the port\'s')
                    failed += 1
            for name in sorted(n for n in names if n.startswith('plain/') and n.endswith('.bik.hevc')):
                rel = name[len('plain/'):-len('.hevc')]
                mine = z.extract(name, temp)
                orig = os.path.join(a.game, rel)
                port = os.path.join(a.port_media, 'movies_hevc', rel + '.hevc')
                code, psnr, outside, text = movie_check(a.port_tree, orig, mine)
                print(f'{rel}: {os.path.getsize(orig) / 1048576:.2f} MB')
                if code or not psnr or not outside or outside.group(1) != '0':
                    print(f'  FAIL: the check: {text[-400:]}')
                    failed += 1
                    continue
                print(f'  this page: {os.path.getsize(mine) / 1048576:.2f} MB, PSNR mean {psnr.group(1)} dB, '
                      f'min {psnr.group(2)} dB')
                if os.path.exists(port):
                    pcode, ppsnr, _, ptext = movie_check(a.port_tree, orig, port)
                    print(f'  the port:  {os.path.getsize(port) / 1048576:.2f} MB, ' +
                          (f'PSNR mean {ppsnr.group(1)} dB, min {ppsnr.group(2)} dB' if ppsnr else ptext[-200:]))
                packed = 'game_root/' + rel + '.hevc.lz4b'
                if packed in names:
                    lz = z.extract(packed, temp)
                    env = dict(os.environ)
                    clang64 = r'C:/devkitPro/msys2/clang64/bin'  # the reader test's DLLs, as test/check_zip.py
                    if os.path.isdir(clang64):
                        env['PATH'] = clang64 + os.pathsep + env.get('PATH', '')
                    r = subprocess.run([READER_TEST, lz, mine, '2000'], capture_output=True, text=True, env=env)
                    same = r.returncode == 0 and r.stdout.startswith('OK')
                    print(f'  packed: {os.path.getsize(lz) / 1048576:.2f} MB, ' +
                          ('reads as the plain .hevc' if same else
                           f'differs from this run\'s plain .hevc ({(r.stdout + r.stderr).strip()[-120:]})'))
    finally:
        shutil.rmtree(temp, ignore_errors=True)
    print(f'{failed} FAILED' if failed else 'OK')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
