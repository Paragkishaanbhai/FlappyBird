"""A big bird's wing-beat: one soft, swelling whoosh of air through feathers.

Nothing in it switches on or off: every part fades in and out along smooth curves.
- Air: soft noise whose brightness sweeps down as the wing sweeps through (bright "fff" to deep "whoo").
- Feathers: a gentle, slightly uneven flutter on the air, as the long flight feathers flex and rustle.
- Push: a low, breathy swell of moved air under it (noise, not a tone, so it doesn't sound like a drum).
- Upstroke: a fainter second whoosh as the wing comes back up.

Usage: python scripts/gen_wing_sound.py assets/sounds/wing.wav
"""

import sys
import wave

import numpy as np

SR = 44100
DUR = 0.45
rng = np.random.default_rng(11)
n = int(SR * DUR)
t = np.arange(n) / SR


def swell(start, peak, end):
    """Smooth 0 -> 1 -> 0 curve: raised-cosine rise from start to peak, then a long eased fall to end."""
    e = np.zeros(n)
    rise = (t >= start) & (t < peak)
    e[rise] = 0.5 - 0.5 * np.cos(np.pi * (t[rise] - start) / (peak - start))
    fall = (t >= peak) & (t < end)
    x = (t[fall] - peak) / (end - peak)
    e[fall] = (1 - x) ** 2.2  # long, natural tail that eases out to silence
    return e


def pink(size):
    """Pink-ish noise (softer and airier than white noise)."""
    spec = np.fft.rfft(rng.standard_normal(size))
    f = np.fft.rfftfreq(size, 1 / SR)
    spec /= np.sqrt(np.maximum(f, 20))
    out = np.fft.irfft(spec, size)
    return out / np.abs(out).max()


def lowpass_sweep(x, cutoff):
    """One-pole low-pass with a cutoff (Hz) that changes over time, run twice for a gentler slope."""
    for _ in range(2):
        y = np.empty_like(x)
        acc = 0.0
        a = 1 - np.exp(-2 * np.pi * cutoff / SR)
        for i in range(len(x)):
            acc += a[i] * (x[i] - acc)
            y[i] = acc
        x = y
    return x


def highpass(x, hz):
    a = np.exp(-2 * np.pi * hz / SR)
    y = np.empty_like(x)
    prev_x = prev_y = 0.0
    for i in range(len(x)):
        prev_y = a * (prev_y + x[i] - prev_x)
        prev_x = x[i]
        y[i] = prev_y
    return y


# Air through the feathers: brightness sweeps from ~3.2kHz down to ~700Hz over the downstroke.
cut = 700 + 2500 * np.exp(-np.maximum(t - 0.02, 0) / 0.09)
air = highpass(lowpass_sweep(pink(n), cut), 120)

# Feather flutter: a soft, wandering 22-34Hz tremble on the air, strongest at the peak of the stroke.
rate = 28 + 6 * np.sin(2 * np.pi * 3.1 * t + 1.3) + rng.normal(0, 1.5, n).cumsum() / np.sqrt(n) * 4
phase = 2 * np.pi * np.cumsum(rate) / SR
flutter = 1 + 0.28 * np.sin(phase) * swell(0.03, 0.1, 0.3)

down = air * flutter * swell(0.0, 0.085, 0.34)
up = air * swell(0.2, 0.27, 0.45) * 0.28  # fainter upstroke, same air, shifted

# Low push of air: deep noise swelling with the downstroke.
push = highpass(lowpass_sweep(pink(n), np.full(n, 220.0)), 40)
push = push / (np.abs(push).max() + 1e-9) * swell(0.01, 0.095, 0.3)

sound = down / (np.abs(down).max() + 1e-9) + up / (np.abs(down).max() + 1e-9) + 0.55 * push
sound = np.tanh(sound * 1.1)  # rounds off peaks softly instead of clipping
sound = sound / np.abs(sound).max() * 0.6  # a wing is soft: well below full volume

out = sys.argv[1] if len(sys.argv) > 1 else "assets/sounds/wing.wav"
with wave.open(out, "wb") as w:
    w.setnchannels(1)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes((sound * 32767).astype(np.int16).tobytes())
print("wrote", out, f"{DUR}s")
