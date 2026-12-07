"""Regenerates sdk/src/postprocess/blueNoise.generated.ts: a spatiotemporal blue-noise mask, 64 x 64 texels over 8 frames.

python tools/gen-blue-noise.py            write the table and print how blue it is
python tools/gen-blue-noise.py --check    print the measurements of the table already written, write nothing
python tools/gen-blue-noise.py --preview <dir>   also write the frames as PNGs, to look at

A mask of blue noise is a table of thresholds whose every slice has its energy at high frequencies: neighbouring texels hold unlike values,
so an estimate a shader dithers by it has its error where a blur (or the eye) removes it. A spatiotemporal one (Wolfe, Morrical,
Akenine-Moller and Ramamoorthi, "Spatiotemporal Blue Noise Masks", 2022) is that in every frame AND, texel by texel, along time: the
values one texel takes over the frames are spread evenly too, so a temporal pass that averages a few frames converges as a stratified
sequence does and not as white noise does.

Made as the paper makes it, by void and cluster (Ulichney 1993) with an energy that couples two samples only where they share a frame (a
Gaussian of their distance on the torus) or share a texel (a Gaussian of their distance in time, also wrapped): no term couples a texel
of one frame with another texel of another, which is what leaves each axis free to be blue by itself. The seed is fixed, so the table is
the same on every run.
"""
import base64
import os
import sys

import numpy as np

SIZE, FRAMES = 64, 8
SIGMA_SPACE, SIGMA_TIME = 1.9, 1.9
SEED = 20261206
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'sdk', 'src', 'postprocess', 'blueNoise.generated.ts')


def torus(n):
    d = np.arange(n)
    return np.minimum(d, n - d).astype(np.float64)


def make():
    rng = np.random.default_rng(SEED)
    d = torus(SIZE)
    space = np.exp(-(d[:, None] ** 2 + d[None, :] ** 2) / (2 * SIGMA_SPACE ** 2))    # [dy, dx], the sample at the origin
    time = np.exp(-torus(FRAMES) ** 2 / (2 * SIGMA_TIME ** 2))
    energy = np.zeros((FRAMES, SIZE, SIZE))
    ones = np.zeros((FRAMES, SIZE, SIZE), dtype=bool)

    def put(t, y, x, sign):
        energy[t] += sign * np.roll(np.roll(space, y, axis=0), x, axis=1)
        energy[:, y, x] += sign * np.roll(time, t)
        ones[t, y, x] = sign > 0

    def tightest():
        return np.unravel_index(np.argmax(np.where(ones, energy, -np.inf)), energy.shape)

    def emptiest():
        return np.unravel_index(np.argmin(np.where(ones, np.inf, energy)), energy.shape)

    total = FRAMES * SIZE * SIZE
    first = total // 10
    for i in rng.choice(total, first, replace=False):
        put(*np.unravel_index(i, energy.shape), 1)
    # Move the sample of the tightest cluster into the largest void until the void it would go to is the one it left.
    for _ in range(total * 4):
        at = tightest()
        put(*at, -1)
        to = emptiest()
        put(*to, 1)
        if to == at:
            break
    rank = np.zeros((FRAMES, SIZE, SIZE), dtype=np.int64)
    kept_energy, kept_ones = energy.copy(), ones.copy()
    # Down from the starting pattern: the tightest cluster goes first and takes the highest rank left.
    for r in range(first - 1, -1, -1):
        at = tightest()
        put(*at, -1)
        rank[at] = r
    energy[...], ones[...] = kept_energy, kept_ones
    # And up from it: the largest void is filled next. With an energy that adds, the tightest cluster of what is still empty is the same texel.
    for r in range(first, total):
        at = emptiest()
        put(*at, 1)
        rank[at] = r
    return (rank * 256 // total).astype(np.uint8)


def measure(mask):
    """How much of each axis' energy is at its low frequencies, against the share white noise has there (1.0 is white)."""
    v = mask.astype(np.float64) / 255.0 - 0.5
    f = np.fft.fftfreq(SIZE)
    radius = np.sqrt(f[:, None] ** 2 + f[None, :] ** 2)
    low = (radius > 0) & (radius < 0.125)
    power = np.mean([np.abs(np.fft.fft2(v[t])) ** 2 for t in range(FRAMES)], axis=0)
    space = power[low].mean() / power[radius > 0].mean()
    along = np.abs(np.fft.fft(v, axis=0)) ** 2                    # [frequency, y, x]
    time = along[1].mean() / along[1:].mean()                    # the lowest frequency a texel has over the frames
    # What a temporal pass sees: the error of a texel's mean over the frames, against values drawn independently.
    settle = v.mean(axis=0).std() / (np.sqrt(1.0 / 12.0) / np.sqrt(FRAMES))
    flat = np.abs(np.bincount(mask.ravel(), minlength=256) - mask.size / 256).max()
    return space, time, settle, flat


def read_existing():
    text = open(OUT, encoding='utf-8').read()
    data = text.split("BLUE_NOISE_DATA = '")[1].split("'")[0]
    return np.frombuffer(base64.b64decode(data), dtype=np.uint8).reshape(FRAMES, SIZE, SIZE)


def main():
    args = sys.argv[1:]
    mask = read_existing() if '--check' in args else make()
    space, time, settle, flat = measure(mask)
    white = np.random.default_rng(1).integers(0, 256, mask.shape, dtype=np.uint8)
    ws, wt, wsettle, _ = measure(white)
    print('low-frequency energy within a frame: %.3f of the mean (white noise %.2f)' % (space, ws))
    print('lowest-frequency energy of a texel over the frames: %.3f of the mean (white noise %.2f)' % (time, wt))
    print('error of a texel averaged over the %d frames: %.3f of independent values (white noise %.2f)' % (FRAMES, settle, wsettle))
    print('histogram: the fullest or emptiest of the 256 values is %d from the %d each should hold' % (flat, mask.size // 256))
    if '--preview' in args:
        from PIL import Image
        out = args[args.index('--preview') + 1]
        os.makedirs(out, exist_ok=True)
        Image.fromarray(np.concatenate(list(mask), axis=1)).save(os.path.join(out, 'blue_noise_frames.png'))
        Image.fromarray(np.concatenate(list(white), axis=1)).save(os.path.join(out, 'white_noise_frames.png'))
    if '--check' in args:
        return
    data = base64.b64encode(mask.tobytes()).decode('ascii')
    with open(OUT, 'w', encoding='utf-8', newline='\n') as f:
        f.write('// SPDX-License-Identifier: Apache-2.0\n// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team\n')
        f.write('// Generated by tools/gen-blue-noise.py (void and cluster with a spatiotemporal energy, seed %d). Do not edit.\n' % SEED)
        f.write('/** Texels along a side of one frame of the mask, and its frames. */\n')
        f.write('export const BLUE_NOISE_SIZE = %d;\nexport const BLUE_NOISE_FRAMES = %d;\n' % (SIZE, FRAMES))
        f.write('/** The mask as base64 bytes: frame by frame, each row by row, a value in 0..255. */\n')
        f.write("export const BLUE_NOISE_DATA = '%s';\n" % data)
    print('wrote', os.path.normpath(OUT), '(%d bytes of base64)' % len(data))


main()
