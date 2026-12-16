"""Generates the pillar textures in assets/obstacles/ for each fire colour:
rock body and cap (rename to @3x), plus the animated flame sheets (written as @3x directly).

Needs Pillow and NumPy:  python3 -m pip install pillow numpy
Run from the project root:  python3 scripts/gen_textures.py assets/obstacles
Files are written as e.g. fire-body.png; rename to fire-body@3x.png (as the app expects).
The soft glow sprites (fire-glow@3x.png etc.) were made separately and are not regenerated here.
"""
import sys, numpy as np
from PIL import Image, ImageFilter
out_dir = sys.argv[1]
rng = np.random.default_rng(7)
S = 3  # @3x for sharp phones

def noise(h, w, cy, cx, wrap_y=True):
    """Smooth value noise; tiles vertically when wrap_y."""
    g = rng.random((cy + (0 if wrap_y else 1), cx + 1))
    ys = np.linspace(0, cy, h, endpoint=False) if wrap_y else np.linspace(0, cy, h)
    xs = np.linspace(0, cx, w)
    y0 = np.floor(ys).astype(int); x0 = np.minimum(np.floor(xs).astype(int), cx - 1)
    fy = ys - y0; fx = xs - x0
    fy = fy * fy * (3 - 2 * fy); fx = fx * fx * (3 - 2 * fx)
    y1 = (y0 + 1) % cy if wrap_y else np.minimum(y0 + 1, cy)
    y0 = y0 % cy if wrap_y else y0
    a = g[y0][:, x0]; b = g[y0][:, x0 + 1]; c = g[y1][:, x0]; d = g[y1][:, x0 + 1]
    top = a + (b - a) * fx; bot = c + (d - c) * fx
    return top + (bot - top) * fy[:, None]

def fbm(h, w, base_y, base_x, octaves=5, wrap_y=True):
    total = np.zeros((h, w)); amp = 1; norm = 0
    for o in range(octaves):
        total += amp * noise(h, w, base_y * 2**o, base_x * 2**o, wrap_y); norm += amp; amp *= 0.5
    return total / norm

def lerp(c1, c2, t):
    t = np.clip(t, 0, 1)[..., None]
    return np.array(c1) * (1 - t) + np.array(c2) * t

def rock_with_lava(h, w, rock, rock_hi, glow, glow_hot, wrap_y=True, seed_scale=1.0):
    n = fbm(h, w, int(10 * seed_scale), 4, 7, wrap_y)
    fine = fbm(h, w, int(40 * seed_scale), 14, 3, wrap_y)
    ridge = 1 - np.abs(fbm(h, w, int(4 * seed_scale), 2, 6, wrap_y) - 0.5) * 2  # 1 on crack lines
    crack = np.clip((ridge - 0.94) / 0.06, 0, 1) ** 1.2
    glow_halo = np.clip((ridge - 0.84) / 0.16, 0, 1) ** 3
    # rock: blotchy layers + fine grain + a few darker pits
    rockv = (n - 0.5) * 2.2 + (fine - 0.5) * 1.2 + 0.45
    col = lerp(rock, rock_hi, rockv)
    col = col + rng.normal(0, 5, (h, w, 1))
    # cylindrical shading: lit left-of-centre, dark edges
    x = np.linspace(-1, 1, w)
    shade = 0.35 + 0.85 * np.clip(np.cos((x + 0.25) * 1.35), 0, 1) ** 0.8
    col = col * shade[None, :, None]
    col = col + np.array(glow) * glow_halo[..., None] * 0.35
    col = lerp(col, glow, np.clip(crack * 1.6, 0, 1))
    col = lerp(col, glow_hot, np.clip(crack * 2 - 1, 0, 1))
    return col

def save(arr, name, alpha=None):
    arr = np.clip(arr, 0, 255).astype(np.uint8)
    img = Image.fromarray(arr, 'RGB')
    if alpha is not None:
        img.putalpha(Image.fromarray(np.clip(alpha * 255, 0, 255).astype(np.uint8), 'L'))
    img.save(f'{out_dir}/{name}', optimize=True)

def flame(glow, glow_hot, name):
    w, h = 70 * S, 110 * S
    yy, xx = np.mgrid[0:h, 0:w]
    u = (xx - w / 2) / (w / 2); v = yy / h  # v=0 tip, v=1 base
    turb = fbm(h, w, 6, 4, 4, wrap_y=False) - 0.5
    width = 0.95 * np.clip(v, 0, 1) ** 0.55 * (1 - np.clip((v - 0.85) / 0.15, 0, 1) ** 2) + 0.02
    d = np.abs(u + turb * 0.6 * (1 - v) ** 1.5) / np.maximum(width, 1e-3)
    body = np.clip(1 - d, 0, 1)
    alpha = np.clip(body * 1.8, 0, 1) * np.clip(v * 3, 0, 1)
    core = np.clip(1 - d * 1.6, 0, 1) * np.clip((v - 0.35) * 2, 0, 1)
    col = lerp(np.array(glow) * 0.75, glow, body) 
    col = lerp(col, glow_hot, core * 1.2)
    col = lerp(col, (255, 255, 235), np.clip(core * 1.6 - 0.8, 0, 1))
    img_alpha = Image.fromarray((alpha * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(2))
    save(col, name, np.asarray(img_alpha) / 255)

KINDS = {
    'fire':  dict(rock=(34, 20, 16), rock_hi=(92, 58, 44), glow=(255, 110, 20), glow_hot=(255, 225, 120)),
    'blue':  dict(rock=(14, 18, 32), rock_hi=(52, 62, 96), glow=(40, 130, 255), glow_hot=(190, 235, 255)),
    'green': dict(rock=(14, 26, 16), rock_hi=(50, 86, 52), glow=(50, 210, 70), glow_hot=(205, 255, 150)),
}
W = 74 * S
for k, c in KINDS.items():
    # Body: tiles vertically, repeat it down the column.
    body = rock_with_lava(256 * S, W, c['rock'], c['rock_hi'], c['glow'], c['glow_hot'])
    # thin dark outline on the sides
    body[:, :2] *= 0.3; body[:, -2:] *= 0.3
    save(body, f'{k}-body.png')
    # Cap: wider block at the gap end, molten lip along its bottom edge.
    CW, CH = 88 * S, 34 * S
    cap = rock_with_lava(CH, CW, c['rock'], c['rock_hi'], c['glow'], c['glow_hot'], wrap_y=False, seed_scale=0.4)
    yy = np.linspace(0, 1, CH)[:, None]
    lip = np.clip((yy - 0.62) / 0.38, 0, 1) ** 1.6
    cap = lerp(cap, c['glow'], lip * 0.85)
    cap = lerp(cap, c['glow_hot'], np.clip(lip * 1.4 - 0.6, 0, 1))
    cap *= (0.55 + 0.45 * np.clip(yy * 4, 0, 1))[..., None] if False else 1
    cap[:3] *= 0.4; cap[:, :3] *= 0.35; cap[:, -3:] *= 0.35
    # rounded corners via alpha
    a = np.ones((CH, CW)); r = 6 * S
    for (cy, cx) in [(0, 0), (0, CW - 1), (CH - 1, 0), (CH - 1, CW - 1)]:
        yy2, xx2 = np.mgrid[0:CH, 0:CW]
        near = (np.abs(yy2 - cy) < r) & (np.abs(xx2 - cx) < r)
        dist = np.hypot(yy2 - (r if cy == 0 else CH - 1 - r), xx2 - (r if cx == 0 else CW - 1 - r))
        a[near & (dist > r)] = 0
    save(cap, f'{k}-cap.png', a)
print('done')


# ---------------------------------------------------------------------------
# Animated flame sheets: FRAMES frames stacked vertically in one image, looping.
# Written straight to <out_dir>/<kind>-flames@3x.png (base of the fire at the bottom).
FRAMES = 12
FW, FH = 88 * S, 64 * S

def flame_ramp(stops, i):
    """Map intensity 0..1 to colour through (position, rgb) stops."""
    out = np.zeros(i.shape + (3,))
    for (p0, c0), (p1, c1) in zip(stops, stops[1:]):
        t = np.clip((i - p0) / (p1 - p0), 0, 1)
        seg = (i >= p0) & (i <= p1)
        out[seg] = (np.array(c0) * (1 - t[..., None]) + np.array(c1) * t[..., None])[seg]
    out[i > stops[-1][0]] = stops[-1][1]
    return out

RAMPS = {
    'fire':  [(0, (90, 10, 0)), (0.3, (200, 40, 5)), (0.55, (255, 130, 20)), (0.78, (255, 215, 80)), (1, (255, 250, 220))],
    'blue':  [(0, (5, 15, 90)), (0.3, (20, 60, 210)), (0.55, (50, 150, 255)), (0.78, (150, 220, 255)), (1, (240, 250, 255))],
    'green': [(0, (5, 60, 10)), (0.3, (20, 150, 30)), (0.55, (70, 220, 60)), (0.78, (180, 255, 120)), (1, (240, 255, 220))],
}

def flame_sheet(kind):
    # Noise that wraps vertically over one frame height, so scrolling it loops cleanly.
    big = fbm(FH, FW, 2, 9, 5)       # tall, narrow cells: tongue shapes
    fine = fbm(FH, FW, 6, 20, 3)     # flicker detail
    sway = fbm(FH, FW, 2, 3, 2)      # sideways wobble
    yy, xx = np.mgrid[0:FH, 0:FW]
    v = 1 - yy / (FH - 1)            # 0 at the base (bottom), 1 at the top
    u = xx / (FW - 1)
    edge = np.clip(np.sin(np.pi * u), 0, 1) ** 0.6   # thinner at the cap's corners
    frames = []
    for k in range(FRAMES):
        shift = int(k * FH / FRAMES)
        b = np.roll(big, -shift, axis=0)                 # rises one period per loop
        f = np.roll(fine, -2 * shift, axis=0)            # detail rises twice as fast
        s = np.roll(sway, -shift, axis=0)
        xs = np.clip((xx + (s - 0.5) * 30).astype(int), 0, FW - 1)
        b = b[yy, xs]
        # Hot at the base, tongues (noise) carve it up more strongly with height.
        intensity = (1 - v) ** 1.6 * 1.35 + (b - 0.5) * 2.4 * (0.2 + v) + (f - 0.5) * 0.35 - v * 0.35
        top_fade = np.clip((1 - v) / 0.3, 0, 1) ** 1.5  # tips burn out before the frame edge
        intensity = np.clip(intensity * edge * top_fade, 0, 1)
        col = flame_ramp(RAMPS[kind], intensity)
        alpha = np.clip((intensity - 0.1) / 0.16, 0, 1)  # crisp flame edge
        rgba = np.dstack([np.clip(col, 0, 255), alpha * 255]).astype(np.uint8)
        frame = np.array(Image.fromarray(rgba).filter(ImageFilter.GaussianBlur(0.9)))  # per frame: no bleed
        # Transparent rows at both ends: Android rounds the frame offset, and would show a sliver of the neighbour.
        frame[:4, :, 3] = 0
        frame[-4:, :, 3] = 0
        frames.append(frame)
    Image.fromarray(np.vstack(frames)).save(f'{out_dir}/{kind}-flames@3x.png', optimize=True)

for k in RAMPS:
    flame_sheet(k)
print('flame sheets done')
