"""Burning eagle player sprite: a vertical sheet of wing-flap frames, facing right.

Each frame is drawn 4x larger and scaled down for smooth edges. The eagle's body is filled with a
fire texture (white-hot core, orange, red at the wing tips), flames lick off its back and wings, and
an orange glow surrounds it. The flame noise is periodic, so the animation loops without a jump.

Usage: python scripts/gen_eagle.py assets/player
Writes eagle@3x.png (FRAMES frames stacked top to bottom, each W x H pixels).
"""

import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

W, H = 270, 180  # one frame, 3x pixels (90 x 60 points)
FRAMES = 8
SS = 4  # supersampling
FLAME_RISE = 9  # px per frame the flame noise scrolls (loops after FRAMES frames)

rng = np.random.default_rng(7)


def periodic_noise(h, w, scale, seed):
    """Smooth noise that wraps around in both directions (filtered white noise via FFT)."""
    g = np.random.default_rng(seed).standard_normal((h, w))
    fy = np.fft.fftfreq(h)[:, None]
    fx = np.fft.fftfreq(w)[None, :]
    f = np.sqrt(fy**2 + fx**2)
    spectrum = np.fft.fft2(g) * np.exp(-((f * scale) ** 2) * 40)
    n = np.real(np.fft.ifft2(spectrum))
    return (n - n.min()) / (n.max() - n.min())


NOISE_H = FLAME_RISE * FRAMES * 6  # tall enough; scrolled FLAME_RISE*6 per... see below
noise_a = periodic_noise(FRAMES * FLAME_RISE * 2, W, 6.0, 1)  # loops after FRAMES frames at 2x speed
noise_b = periodic_noise(FRAMES * FLAME_RISE, W, 3.0, 2)


def flame_noise(frame):
    """Rising turbulence for this frame, H x W, values 0..1."""
    rows_a = (np.arange(H)[:, None] + frame * FLAME_RISE * 2) % noise_a.shape[0]
    rows_b = (np.arange(H)[:, None] + frame * FLAME_RISE) % noise_b.shape[0]
    cols = np.arange(W)[None, :]
    return 0.6 * noise_a[rows_a, cols] + 0.4 * noise_b[rows_b, cols]


def palette(v):
    """0..1 heat to RGB: deep crimson, red, orange, gold, white-hot."""
    stops = np.array([0.0, 0.25, 0.5, 0.75, 1.0])
    colors = np.array(
        [[70, 6, 0], [190, 30, 0], [255, 100, 10], [255, 190, 40], [255, 248, 200]], dtype=float
    )
    v = np.clip(v, 0, 1)
    out = np.empty(v.shape + (3,))
    for c in range(3):
        out[..., c] = np.interp(v, stops, colors[:, c])
    return out


def wing_polygons(root, length, lift, far):
    """Side view of a wing from the shoulder, as polygons. lift 1 = fully up, -0.7 = fully down.

    Drawn pointing up from the shoulder, then squashed vertically by `lift` (negative flips it
    below the body): a broad inner wing with a scalloped trailing edge, and five long primary
    feathers fanning out at the tip like an eagle's fingers."""
    rx, ry = root
    L = length * (0.85 if far else 1.0)
    inner = [(12, 5), (22, -L * 0.3), (22, -L * 0.56), (4, -L * 0.62), (-14, -L * 0.6)]
    # scalloped trailing edge (secondary feathers) back down to the body
    for k in range(5):
        t = k / 4
        y = -L * (0.58 - 0.5 * t)
        x = -20 - 14 * math.sin(t * math.pi * 0.9)
        inner += [(x - 4, y + L * 0.03), (x + 1, y + L * 0.09)]
    inner += [(-16, 6)]
    polys = [inner]
    for k in range(5):
        t = k / 4
        bx, by = 18 - 30 * t, -L * (0.55 - 0.02 * t)
        tx, ty = 30 - 58 * t, -L * (1.0 - 0.2 * t)
        # perpendicular for width
        dx, dy = tx - bx, ty - by
        n = math.hypot(dx, dy) or 1
        px, py = -dy / n, dx / n
        wb, wt = 5.5, 2.2
        polys.append([
            (bx + px * wb, by + py * wb),
            (tx + px * wt, ty + py * wt),
            (tx + dx / n * 3, ty + dy / n * 3),
            (tx - px * wt, ty - py * wt),
            (bx - px * wb, by - py * wb),
        ])
    return [[(rx + x, ry + y * lift) for x, y in poly] for poly in polys]


def draw_eagle(frame):
    """Silhouette masks (far wing, body, near wing) for one frame, at supersampled size."""
    phase = frame / FRAMES * 2 * math.pi
    lift = 0.15 + 0.85 * math.cos(phase)  # 1 up ... -0.7 down
    far_lift = 0.15 + 0.85 * math.cos(phase - 0.35)

    s = SS
    size = (W * s, H * s)
    far = Image.new("L", size, 0)
    body = Image.new("L", size, 0)
    near = Image.new("L", size, 0)

    def P(pts):
        return [(x * s, y * s) for x, y in pts]

    bob = -4 * math.cos(phase)  # body rises a little on the downstroke
    cx, cy = 150, 112 + bob

    df = ImageDraw.Draw(far)
    for poly in wing_polygons((cx + 6, cy - 12), 70, far_lift, True):
        df.polygon(P(poly), fill=255)

    db = ImageDraw.Draw(body)
    # body
    db.ellipse(P([(cx - 40, cy - 18), (cx + 34, cy + 18)]), fill=255)
    # neck and head
    db.polygon(P([(cx + 18, cy - 14), (cx + 44, cy - 24), (cx + 50, cy - 6), (cx + 24, cy + 10)]), fill=255)
    db.ellipse(P([(cx + 34, cy - 34), (cx + 62, cy - 8)]), fill=255)
    # hooked beak
    db.polygon(P([(cx + 58, cy - 26), (cx + 78, cy - 20), (cx + 80, cy - 12), (cx + 72, cy - 14), (cx + 58, cy - 13)]), fill=255)
    # fanned tail
    db.polygon(P([(cx - 34, cy - 8), (cx - 78, cy - 22), (cx - 84, cy - 4), (cx - 80, cy + 14), (cx - 34, cy + 10)]), fill=255)
    # talons tucked under
    db.polygon(P([(cx - 4, cy + 14), (cx + 8, cy + 26), (cx + 2, cy + 28), (cx - 10, cy + 16)]), fill=255)

    dn = ImageDraw.Draw(near)
    for poly in wing_polygons((cx - 2, cy - 6), 80, lift, False):
        dn.polygon(P(poly), fill=255)

    down = lambda im: np.asarray(im.resize((W, H), Image.LANCZOS), dtype=float) / 255
    return down(far), down(body), down(near), (cx, cy)


def render(frame):
    far, body, near, (cx, cy) = draw_eagle(frame)
    shape = np.maximum.reduce([far, body, near])
    yy, xx = np.mgrid[0:H, 0:W]
    noise = flame_noise(frame)

    # Heat inside the eagle: hottest at the chest, cooling toward the wing tips and tail.
    d = np.sqrt(((xx - (cx + 10)) / 70) ** 2 + ((yy - cy) / 55) ** 2)
    heat = np.clip(1.05 - 0.75 * d, 0, 1) * 0.75 + noise * 0.35
    # the far wing is behind the body: cooler (redder) rather than darker, so it doesn't go muddy
    heat -= 0.3 * np.clip(far - body - near, 0, 1)
    rgb = palette(heat)
    # bright eye
    eye = np.exp(-(((xx - (cx + 54)) ** 2 + (yy - (cy - 23)) ** 2) / 5.0))
    rgb = rgb * (1 - eye[..., None]) + np.array([255, 255, 235]) * eye[..., None]

    # Flames: the eagle's shape, blurred, pushed back and up, broken up by rising noise.
    mask_img = Image.fromarray((shape * 255).astype(np.uint8))
    spread = np.asarray(mask_img.filter(ImageFilter.GaussianBlur(9)), dtype=float) / 255
    spread = np.maximum(
        np.roll(np.roll(spread, -6, axis=0), -14, axis=1),  # streaming back
        np.roll(spread, -12, axis=0) * 0.8,  # licking up
    )
    flames = np.clip(spread * 2.2 - (1 - noise) * 1.1, 0, 1)
    flames *= np.clip((xx - 20) / 60, 0, 1)  # fade out at the far left edge
    flame_rgb = palette(0.25 + flames * 0.75)
    flame_a = np.clip(flames * 1.4, 0, 1)

    # Soft orange glow around everything.
    glow = np.asarray(mask_img.filter(ImageFilter.GaussianBlur(14)), dtype=float) / 255
    glow_a = np.clip(glow * 0.55, 0, 0.55)
    glow_rgb = np.broadcast_to(np.array([255, 110, 20], dtype=float), (H, W, 3))

    # Composite: glow, then flames, then the eagle on top.
    out_rgb = glow_rgb * glow_a[..., None]
    out_a = glow_a.copy()
    for layer_rgb, layer_a in ((flame_rgb, flame_a), (rgb, shape)):
        out_rgb = layer_rgb * layer_a[..., None] + out_rgb * (1 - layer_a[..., None])
        out_a = layer_a + out_a * (1 - layer_a)
    # out_rgb is premultiplied; convert back
    safe = np.where(out_a > 1e-4, out_a, 1)
    color = np.clip(out_rgb / safe[..., None], 0, 255)
    rgba = np.dstack([color, out_a * 255]).astype(np.uint8)
    return Image.fromarray(rgba)


def main():
    out_dir = Path(sys.argv[1] if len(sys.argv) > 1 else "assets/player")
    out_dir.mkdir(parents=True, exist_ok=True)
    sheet = Image.new("RGBA", (W, H * FRAMES), (0, 0, 0, 0))
    for f in range(FRAMES):
        sheet.paste(render(f), (0, f * H))
    sheet.save(out_dir / "eagle@3x.png", optimize=True)
    print("wrote", out_dir / "eagle@3x.png", sheet.size)


if __name__ == "__main__":
    main()
