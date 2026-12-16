"""Generates the parallax background layers in assets/background/ (all @3x).

Needs Pillow and NumPy:  python3 -m pip install pillow numpy
Run from the project root:  python3 scripts/gen_background.py assets/background
Every layer except the sky tiles seamlessly left-to-right, so the game can scroll it forever.
"""
import sys
import numpy as np
from PIL import Image, ImageFilter

out = sys.argv[1]
rng = np.random.default_rng(11)
S = 3


def noise1d(n, cells):
    """Smooth periodic 1D noise, n samples, wraps around."""
    g = rng.random(cells)
    xs = np.linspace(0, cells, n, endpoint=False)
    i0 = np.floor(xs).astype(int)
    f = xs - i0
    f = f * f * (3 - 2 * f)
    return g[i0 % cells] * (1 - f) + g[(i0 + 1) % cells] * f


def fbm1d(n, cells, octaves=6):
    total, amp, norm = np.zeros(n), 1.0, 0.0
    for o in range(octaves):
        total += amp * noise1d(n, cells * 2**o)
        norm += amp
        amp *= 0.5
    return total / norm


def noise2d(h, w, cy, cx):
    """Smooth 2D noise that wraps horizontally."""
    g = rng.random((cy + 1, cx))
    ys = np.linspace(0, cy, h)
    xs = np.linspace(0, cx, w, endpoint=False)
    y0 = np.minimum(np.floor(ys).astype(int), cy - 1)
    x0 = np.floor(xs).astype(int)
    fy = ys - y0
    fx = xs - x0
    fy = fy * fy * (3 - 2 * fy)
    fx = fx * fx * (3 - 2 * fx)
    x1 = (x0 + 1) % cx
    a = g[y0][:, x0]; b = g[y0][:, x1]; c = g[y0 + 1][:, x0]; d = g[y0 + 1][:, x1]
    top = a + (b - a) * fx
    bot = c + (d - c) * fx
    return top + (bot - top) * fy[:, None]


def fbm2d(h, w, cy, cx, octaves=5):
    total, amp, norm = np.zeros((h, w)), 1.0, 0.0
    for o in range(octaves):
        total += amp * noise2d(h, w, cy * 2**o, cx * 2**o)
        norm += amp
        amp *= 0.5
    return total / norm


def lerp(c1, c2, t):
    t = np.clip(t, 0, 1)[..., None]
    return np.array(c1, float) * (1 - t) + np.array(c2, float) * t


def save(rgb, alpha, name):
    rgba = np.dstack([np.clip(rgb, 0, 255), np.clip(alpha, 0, 1) * 255]).astype(np.uint8)
    Image.fromarray(rgba).save(f'{out}/{name}@3x.png', optimize=True)


# 1. Sky: stretched to the screen; smoky night to a red horizon, stars, a hazy moon.
W, H = 140 * S, 300 * S
yy, xx = np.mgrid[0:H, 0:W]
v = yy / (H - 1)
sky = lerp((10, 6, 18), (45, 10, 22), v / 0.55)
sky = np.where((v > 0.55)[..., None], lerp((45, 10, 22), (150, 38, 14), (v - 0.55) / 0.45), sky)
clouds = fbm2d(H, W, 4, 3, 6)
sky = sky * (0.75 + 0.5 * clouds[..., None])
stars = (rng.random((H, W)) > 0.9985) & (v < 0.5)
sky[stars] = [255, 225, 200]
save(sky, np.ones((H, W)), 'sky')

# 1b. Moon: its own sprite, so it stays round however the sky is stretched (portrait or landscape).
M = 100 * S
yy, xx = np.mgrid[0:M, 0:M]
d = np.hypot(xx - M / 2, yy - M / 2)
mr = 11 * S
mist = fbm2d(M, M, 3, 3, 5)
veil = np.clip((mist - 0.45) / 0.25, 0, 1)  # smoke drifting across the moon
disc = np.clip((mr - d) / (1.5 * S), 0, 1) * (0.85 - 0.5 * veil)
halo = np.clip(1 - d / (mr * 4), 0, 1) ** 2 * 0.35
col = lerp((255, 120, 70), lerp((235, 120, 80), (200, 80, 60), mist), disc / np.maximum(disc + halo, 1e-6))
save(col, np.clip(disc + halo * (1 - disc), 0, 1), 'moon')

# 2. Far volcano range: tiles horizontally.
W, H = 600 * S, 240 * S
x = np.arange(W)
ridge = fbm1d(W, 5, 7)
cone_x = W * 0.38
cone = np.clip(1 - np.abs(x - cone_x) / (W * 0.16), 0, 1) ** 1.3
height = 0.25 + ridge * 0.35 + cone * 0.5
height = np.minimum(height, 0.82)  # flat crater top
top = (1 - height) * H
yy, xx = np.mgrid[0:H, 0:W]
inside = yy >= top[None, :]
depth = (yy - top[None, :]) / H
rock = fbm2d(H, W, 6, 30, 5)
col = lerp((26, 10, 14), (52, 18, 20), rock * 0.9 + depth * 0.5)
# lava streams running down from the crater
streams = 1 - np.abs(fbm2d(H, W, 2, 60, 3) - 0.5) * 2  # tall thin cells: streaks running downhill
near_cone = np.clip(1 - np.abs(xx - cone_x) / (W * 0.1), 0, 1) ** 1.5
fade_down = np.clip(depth * 8, 0, 1) * np.clip(1 - depth * 2.2, 0, 1)  # starts at the crater, cools lower down
lava = np.clip((streams - 0.93) / 0.07, 0, 1) * near_cone * fade_down
col = lerp(col, (255, 110, 20), lava)
col = lerp(col, (255, 210, 90), np.clip(lava * 2 - 1, 0, 1))
alpha = inside.astype(float)
# glow over the crater lighting the smoke
gd = np.hypot((xx - cone_x) / (W * 0.08), (yy - top.min()) / (H * 0.25))
glow = np.clip(1 - gd, 0, 1) ** 2 * (~inside)
col = np.where(inside[..., None], col, lerp((255, 90, 20), (255, 160, 60), glow))
alpha = np.where(inside, alpha, glow * 0.55)
save(col, alpha, 'mountains')

# 3. Smoke haze: soft, semi-transparent, tiles horizontally.
W, H = 500 * S, 180 * S
smoke = fbm2d(H, W, 3, 10, 6)
yy = np.mgrid[0:H, 0:W][0] / (H - 1)
band = np.sin(np.pi * yy) ** 1.5
a = np.clip((smoke - 0.42) / 0.4, 0, 1) * band * 0.5
save(lerp((60, 25, 28), (120, 50, 40), smoke), a, 'smoke')

# 4. Near rocks: dark jagged silhouettes with a red rim light; tiles horizontally.
W, H = 420 * S, 170 * S
x = np.arange(W)
prof = fbm1d(W, 6, 7)
crags = np.clip(fbm1d(W, 23, 4) - 0.5, 0, 1) * 0.9  # occasional jagged outcrops
height = 0.12 + prof * 0.5 + crags
top = (1 - np.clip(height, 0, 0.95)) * H
yy, xx = np.mgrid[0:H, 0:W]
inside = yy >= top[None, :]
rim = np.clip(1 - (yy - top[None, :]) / (4 * S), 0, 1) * inside
tex = fbm2d(H, W, 8, 40, 4)
col = lerp((12, 5, 6), (30, 12, 12), tex)
col = lerp(col, (255, 90, 30), rim * 0.85)
save(col, inside.astype(float), 'rocks')

# 5. Ground: crusted rock over a lava sea; tiles horizontally.
W, H = 300 * S, 70 * S
yy, xx = np.mgrid[0:H, 0:W]
v = yy / (H - 1)
cells = fbm2d(H, W, 5, 24, 5)
veins = 1 - np.abs(fbm2d(H, W, 4, 18, 5) - 0.5) * 2
crust = lerp((40, 14, 10), (75, 30, 18), cells)
hot = np.clip((veins - 0.82) / 0.18, 0, 1)
col = lerp(crust, (255, 100, 20), hot)
col = lerp(col, (255, 220, 120), np.clip(hot * 2 - 1, 0, 1))
surface = np.clip(1 - v / 0.12, 0, 1)  # glowing lava surface along the top edge
col = lerp(col, (255, 150, 40), surface)
col = lerp(col, (255, 235, 160), np.clip(surface * 2 - 1, 0, 1))
save(col, np.ones((H, W)), 'ground')
print('background done')
