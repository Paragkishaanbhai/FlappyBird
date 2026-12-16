"""Chiptune sound effects for Ember Ridge: square and saw sweeps plus filtered noise bursts.

Usage: python3 scripts/gen_sounds.py assets/sounds
Writes shot, laser, jump, hit, boom, die, pow and life .wav files (22 kHz, 16-bit mono).
"""

import os
import sys
import wave

import numpy as np

SR = 22050
rng = np.random.default_rng(5)


def sweep(f0, f1, dur, kind="square", vol=0.35, decay=4.0):
    n = int(SR * dur)
    t = np.arange(n) / SR
    f = f0 * (f1 / f0) ** (t / dur)  # exponential pitch slide
    ph = 2 * np.pi * np.cumsum(f) / SR
    if kind == "square":
        x = np.sign(np.sin(ph))
    elif kind == "saw":
        x = 2 * ((ph / (2 * np.pi)) % 1) - 1
    else:  # triangle
        x = 2 * np.abs(2 * ((ph / (2 * np.pi)) % 1) - 1) - 1
    return x * vol * np.exp(-decay * t / dur)


def noise(dur, smooth=0.08, vol=0.8, decay=3.5):
    """White noise through a one-pole low-pass: a smaller `smooth` gives a deeper rumble."""
    n = int(SR * dur)
    w = rng.uniform(-1, 1, n)
    y = np.zeros(n)
    acc = 0.0
    for i in range(n):
        acc += smooth * (w[i] - acc)
        y[i] = acc
    y /= np.max(np.abs(y)) + 1e-9
    t = np.arange(n) / SR
    return y * vol * np.exp(-decay * t / dur)


def mix(*parts):
    n = max(len(p) for p in parts)
    out = np.zeros(n)
    for p in parts:
        out[: len(p)] += p
    return out


def save(folder, name, x):
    fade = min(len(x), int(SR * 0.005))
    x = x.copy()
    x[-fade:] *= np.linspace(1, 0, fade)
    x = np.clip(x, -1, 1)
    with wave.open(os.path.join(folder, name + ".wav"), "wb") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(SR)
        f.writeframes((x * 32000).astype("<i2").tobytes())


def main(folder):
    os.makedirs(folder, exist_ok=True)
    save(folder, "shot", sweep(900, 380, 0.07, "square", 0.3))
    save(folder, "laser", sweep(1600, 280, 0.15, "saw", 0.28))
    save(folder, "jump", sweep(240, 560, 0.13, "square", 0.25, decay=2))
    save(folder, "hit", sweep(220, 110, 0.05, "square", 0.3))
    save(folder, "boom", noise(0.45, 0.07, 0.9))
    save(folder, "die", mix(noise(0.6, 0.05, 0.7), sweep(440, 55, 0.55, "tri", 0.5, decay=2)))
    save(folder, "pow", np.concatenate([sweep(523, 523, 0.09, "square", 0.28, 1), sweep(784, 784, 0.16, "square", 0.28, 2)]))
    save(folder, "life", np.concatenate([sweep(660, 660, 0.1, "square", 0.28, 1), sweep(990, 990, 0.22, "square", 0.28, 2)]))


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "assets/sounds")
