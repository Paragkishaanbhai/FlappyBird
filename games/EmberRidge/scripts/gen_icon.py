"""Ember Ridge app icon: a 64x64 pixel-art canyon at dusk with the scout, scaled up 16x.

Usage: python3 scripts/gen_icon.py assets
Writes icon.png (full scene) and adaptive-icon.png (the scene inset for Android's adaptive mask).
Needs only numpy: the PNG is written by hand with zlib.
"""

import os
import struct
import sys
import zlib

import numpy as np

N = 64


def hexc(h):
    return np.array([int(h[i : i + 2], 16) for i in (1, 3, 5)], dtype=np.uint8)


def scene():
    img = np.zeros((N, N, 3), dtype=np.uint8)
    top, mid, low = hexc("#2a1145"), hexc("#9c3a6a"), hexc("#ff9a4a")
    for y in range(N):  # banded dusk sky
        k = (y // 4 * 4) / (N - 1)
        c = top + (mid.astype(float) - top) * (k / 0.5) if k < 0.5 else mid + (low.astype(float) - mid) * ((k - 0.5) / 0.4)
        img[y] = np.clip(c, 0, 255)
    yy, xx = np.mgrid[0:N, 0:N]
    img[(xx - 44) ** 2 + (yy - 30) ** 2 <= 11**2] = hexc("#ffc070")  # sun
    rows = [(14, 40, 0, 22, "#7a2f5e"), (34, 38, 30, 64, "#7a2f5e"), (44, 30, 4, 18, "#521d48"), (46, 34, 40, 60, "#521d48")]
    for ytop, _, x0, x1, col in rows:  # mesas: flat tops with stepped sides
        for y in range(ytop, N):
            pad = max(0, 3 - (y - ytop) // 2)
            img[y, x0 + pad : x1 - pad] = hexc(col)
    img[52:, :] = hexc("#4a2230")  # ground
    img[52, :] = hexc("#e07a45")
    img[53, :] = hexc("#9a3f3a")

    def r(x, y, w, h, col):
        img[y : y + h, x : x + w] = hexc(col)

    # the scout, feet on the ground at y=52, facing right with the blaster raised
    r(27, 44, 2, 8, "#3a2a4a")
    r(31, 44, 2, 8, "#3a2a4a")
    r(26, 34, 8, 10, "#e8dcc4")
    r(26, 41, 8, 2, "#7a4a3a")
    r(22, 35, 4, 2, "#ff5a4e")
    r(27, 26, 7, 8, "#3ee6c8")
    r(31, 28, 3, 2, "#0f2a2a")
    r(32, 36, 12, 3, "#2a2433")
    r(44, 36, 2, 2, "#fff6c8")
    return img


def write_png(path, rgb, alpha=None):
    h, w, _ = rgb.shape
    if alpha is None:
        data, ctype = rgb, 2
    else:
        data, ctype = np.dstack([rgb, alpha]), 6
    raw = b"".join(b"\x00" + data[y].tobytes() for y in range(h))

    def chunk(tag, body):
        return struct.pack(">I", len(body)) + tag + body + struct.pack(">I", zlib.crc32(tag + body) & 0xFFFFFFFF)

    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n")
        f.write(chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, ctype, 0, 0, 0)))
        f.write(chunk(b"IDAT", zlib.compress(raw, 9)))
        f.write(chunk(b"IEND", b""))


def main(folder):
    img = scene()
    big = img.repeat(16, 0).repeat(16, 1)
    write_png(os.path.join(folder, "icon.png"), big)
    # Adaptive icon: the scene at 2/3 size in the middle of a transparent 1024 square.
    small = img.repeat(10, 0).repeat(10, 1)  # 640px
    canvas = np.zeros((1024, 1024, 3), dtype=np.uint8)
    alpha = np.zeros((1024, 1024), dtype=np.uint8)
    o = (1024 - 640) // 2
    canvas[o : o + 640, o : o + 640] = small
    alpha[o : o + 640, o : o + 640] = 255
    write_png(os.path.join(folder, "adaptive-icon.png"), canvas, alpha)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "assets")
