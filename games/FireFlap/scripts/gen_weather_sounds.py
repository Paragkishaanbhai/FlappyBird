"""Weather sounds: four seamless loops and a thunder clap.

Loops are built in the frequency domain over their whole length, so the end runs straight into the start
with no click, and every swell repeats a whole number of times per loop.
- rain.wav: hiss of heavy rain with scattered drops (ash storm).
- wind.wav: low rushing air with a faint whistle, swelling and easing (strong wind).
- fire-rain.wav: crackles and sizzle of burning drops landing (fire rain).
- rumble.wav: a deep volcanic rumble (ash fall, smoke fog).
- thunder.wav: a crack and a long rolling rumble (one shot, with each lightning flash).

Needs NumPy:  python3 -m pip install numpy
Usage: python scripts/gen_weather_sounds.py assets/sounds
"""

import os
import sys
import wave

import numpy as np

SR = 22050  # background sounds: mono 22 kHz keeps the files small
rng = np.random.default_rng(23)


def shaped_noise(n, gain):
    """Noise of length n whose spectrum is gain(freq); circular, so it loops seamlessly."""
    spec = np.fft.rfft(rng.standard_normal(n))
    f = np.fft.rfftfreq(n, 1 / SR)
    return np.fft.irfft(spec * gain(f), n)


def band(lo, hi, soft=1.0):
    """Gain curve passing lo..hi Hz with soft edges."""
    return lambda f: 1 / (1 + (lo / np.maximum(f, 1)) ** (4 * soft)) / (1 + (f / hi) ** (4 * soft))


def swell(n, cycles, depth, phase=0.0):
    """A slow loudness swell repeating a whole number of times over n samples."""
    t = np.arange(n) / n
    return 1 - depth * 0.5 * (1 + np.sin(2 * np.pi * cycles * t + phase))


def scatter(n, count, length_s, make):
    """Short sounds placed at random, wrapping around the end so the loop stays seamless."""
    out = np.zeros(n)
    m = int(length_s * SR)
    for _ in range(count):
        start = rng.integers(0, n)
        clip = make(m)
        idx = (start + np.arange(m)) % n
        out[idx] += clip
    return out


def normalize(x, peak):
    return x / np.max(np.abs(x)) * peak


def save(path, x):
    data = (np.clip(x, -1, 1) * 32767).astype(np.int16)
    with wave.open(path, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(data.tobytes())
    print(f'{path}: {len(x) / SR:.1f}s')


def rain():
    n = SR * 4
    hiss = normalize(shaped_noise(n, band(900, 7000)), 0.5) * swell(n, 2, 0.15)
    body = normalize(shaped_noise(n, band(150, 900)), 0.25)

    def drop(m):
        t = np.arange(m) / SR
        tone = np.sin(2 * np.pi * rng.uniform(1800, 4200) * t) * 0.4 + rng.standard_normal(m) * 0.6
        return tone * np.exp(-t * rng.uniform(60, 120)) * rng.uniform(0.1, 0.35)

    return normalize(hiss + body + scatter(n, 260, 0.05, drop), 0.8)


def wind():
    n = SR * 6
    rush = normalize(shaped_noise(n, band(60, 520, 0.7)), 0.7) * swell(n, 3, 0.6)
    whistle = normalize(shaped_noise(n, band(620, 760, 2.5)), 0.18) * swell(n, 2, 0.9, 1.3)
    return normalize(rush + whistle, 0.8)


def fire_rain():
    n = SR * 4
    sizzle = normalize(shaped_noise(n, band(2500, 8000)), 0.22) * swell(n, 3, 0.4)
    roar = normalize(shaped_noise(n, band(70, 400)), 0.3) * swell(n, 2, 0.3)

    def crackle(m):
        t = np.arange(m) / SR
        return rng.standard_normal(m) * np.exp(-t * rng.uniform(150, 400)) * rng.uniform(0.2, 0.9)

    def hit(m):  # a burning drop landing: a soft thud with a hiss
        t = np.arange(m) / SR
        thud = np.sin(2 * np.pi * rng.uniform(90, 160) * t) * np.exp(-t * 30)
        return (thud * 0.5 + rng.standard_normal(m) * 0.15 * np.exp(-t * 12)) * rng.uniform(0.2, 0.5)

    return normalize(sizzle + roar + scatter(n, 160, 0.02, crackle) + scatter(n, 14, 0.25, hit), 0.8)


def rumble():
    n = SR * 6
    low = normalize(shaped_noise(n, lambda f: band(25, 140, 0.8)(f) / np.sqrt(np.maximum(f, 20))), 0.8)
    return normalize(low * swell(n, 2, 0.5), 0.8)


def thunder():
    n = int(SR * 3.2)
    t = np.arange(n) / SR
    crack = shaped_noise(n, band(300, 6000)) * np.exp(-t * 18)
    crack = normalize(crack, 0.9)
    roll_env = np.minimum(1, t / 0.08) * np.exp(-t * 1.2)
    # Uneven bumps: the rumble rolls rather than fading smoothly.
    bumps = 1 + 0.6 * np.sin(2 * np.pi * 2.3 * t) * np.sin(2 * np.pi * 0.9 * t + 1)
    roll = normalize(shaped_noise(n, lambda f: band(30, 300, 0.7)(f) / np.sqrt(np.maximum(f, 20))), 1.0)
    out = crack * 0.6 + roll * roll_env * bumps
    fade = np.minimum(1, (n - np.arange(n)) / (SR * 0.3))  # end at silence
    return normalize(out * fade, 0.9)


if __name__ == '__main__':
    folder = sys.argv[1] if len(sys.argv) > 1 else 'assets/sounds'
    save(os.path.join(folder, 'rain.wav'), rain())
    save(os.path.join(folder, 'wind.wav'), wind())
    save(os.path.join(folder, 'fire-rain.wav'), fire_rain())
    save(os.path.join(folder, 'rumble.wav'), rumble())
    save(os.path.join(folder, 'thunder.wav'), thunder())
