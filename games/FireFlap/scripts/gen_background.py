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

# 5. Ground: a molten lava sea with dark cooling crust plates drifting on it; tiles horizontally.
#    TOP extra pixels above the 70pt lava hold its rolling, bubbling surface (transparent above it).
W, H, TOP = 300 * S, 70 * S, 24 * S
yy, xx = np.mgrid[0:H, 0:W]
v = yy / (H - 1)
u = xx / W
# churning flow: long horizontal streaks, bent by a slower swirl (integer waves so it still tiles)
swirl = fbm2d(H, W, 3, 6, 4)
flow = fbm2d(H, W, 5, 14, 5)
heat = 0.55 * flow + 0.45 * (0.5 + 0.5 * np.sin(2 * np.pi * (4 * u + 0.35 * v) + swirl * 7))
heat = np.clip((heat - 0.2) / 0.62, 0, 1)
col = lerp((130, 18, 4), (225, 55, 8), heat / 0.45)
col = np.where((heat > 0.45)[..., None], lerp((225, 55, 8), (255, 140, 20), (heat - 0.45) / 0.3), col)
col = np.where((heat > 0.75)[..., None], lerp((255, 140, 20), (255, 235, 140), (heat - 0.75) / 0.25), col)
# crust plates: dark, cracked, with a hot glowing rim where they meet the lava
plates = fbm2d(H, W, 3, 11, 5)
plate = np.clip((plates - 0.68) / 0.04, 0, 1)
rim = np.clip(1 - np.abs(plates - 0.68) / 0.025, 0, 1)
cracks = 1 - np.abs(fbm2d(H, W, 6, 30, 4) - 0.5) * 2
crust = lerp((38, 12, 8), (70, 24, 14), fbm2d(H, W, 8, 40, 3))
crust = lerp(crust, (255, 90, 15), np.clip((cracks - 0.9) / 0.1, 0, 1) * 0.9)
col = lerp(col, crust, plate)
col = lerp(col, (255, 180, 60), rim * 0.9)
col = col * (1 - 0.25 * np.clip((v - 0.5) / 0.5, 0, 1))[..., None]


def lava_edge(seed_phase, waves, bubbles):
    """Top edge of a rolling lava surface (px from the image top, within TOP), with bubble domes; tiles."""
    x = np.arange(W)
    u = x / W
    # sharp, surging crests rather than gentle swells
    surge = (0.5 + 0.5 * np.sin(2 * np.pi * (waves * u + seed_phase))) ** 3
    chop = (0.5 + 0.5 * np.sin(2 * np.pi * ((waves * 3 + 2) * u + seed_phase * 2))) ** 2
    edge = 0.15 + 0.55 * surge + 0.2 * chop + (fbm1d(W, 14, 4) - 0.5) * 0.4
    top = TOP * 0.08 + (1 - np.clip(edge, 0, 1)) * TOP * 0.85
    for _ in range(bubbles):  # domes where bubbles are about to burst
        cx, r = rng.random() * W, (4 + rng.random() * 6) * S
        dx = (x - cx + W / 2) % W - W / 2
        dome = top.mean() + 3 * S - np.sqrt(np.clip(r * r - dx * dx, 0, None))
        top = np.where(np.abs(dx) < r, np.minimum(top, np.maximum(dome, 1.5 * S)), top)
    return top


# put the lava under the surface band, and cut its top along the rolling edge
full = np.zeros((H + TOP, W, 3))
full[TOP:] = col
full[:TOP] = col[:TOP][::-1]  # mirrored, so domes and crests above the line keep the lava's texture
top = lava_edge(0.1, 3, 10)
yy2 = np.mgrid[0:H + TOP, 0:W][0]
d = yy2 - top[None, :]  # px below the surface
surface = np.clip(1 - d / (8 * S), 0, 1) * (d >= 0)
full = lerp(full, (255, 200, 90), surface)
full = lerp(full, (255, 245, 190), np.clip(surface * 2 - 1, 0, 1))
save(full, np.clip(d / (1.2 * S) + 0.5, 0, 1), 'ground')

# 5b. Back wave: a darker rolling crest behind the surface, scrolled the other way so the lava churns.
top = lava_edge(0.6, 4, 6) - 4 * S
wave = lerp((200, 50, 10), (255, 120, 30), np.clip(1 - (yy2 - top[None, :]) / (10 * S), 0, 1))
save(wave, np.clip((yy2 - top[None, :]) / (1.2 * S) + 0.5, 0, 1) * (yy2 < TOP + 6 * S), 'lava-wave')


# 6. Lava glow: bright molten streaks drawn over the ground, scrolled at another speed and pulsed,
#    so the lava looks like it's flowing; tiles horizontally.
streaks = 1 - np.abs(fbm2d(H, W, 6, 8, 5) - 0.5) * 2
glow = np.clip((streaks - 0.7) / 0.3, 0, 1) ** 2
# soften into wide molten ribbons; blur a 3-wide copy so the edges still tile
wide = Image.fromarray((np.tile(glow, 3) * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(5 * S))
glow = np.asarray(wide, float)[:, W:2 * W] / 255
glow = np.clip(glow / max(glow.max(), 1e-6), 0, 1)
fade = np.clip(np.mgrid[0:H, 0:W][0] / (12 * S), 0, 1)  # no hard edge where it starts under the surface
save(lerp((255, 150, 30), (255, 240, 170), glow), glow * 0.85 * fade, 'lava-glow')
print('background done')
