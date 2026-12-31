"""
CampusLine Original Procedural Alpine Railway Audio Synthesizer
Run with:
  blender --background --python frontend/scripts/generate_alpine_audio.py
(Uses Blender's bundled Python 3.12 + NumPy + ffmpeg to produce 100% original,
seamlessly loopable MP3 audio assets in frontend/assets/audio/.)

Assets generated:
  1. train_wheels_rails.mp3      - Rolling bogies, steel wheel resonance, rhythmic rail-joint clickety-clack
  2. carriage_vibration.mp3      - Warm mahogany cabin low-frequency resonance & gentle suspension creak
  3. alpine_wind_snow.mp3        - Exterior mountain wind gusts & crisp high-frequency snowfall shimmer
  4. station_ambience.mp3        - Wayside Japanese alpine station bell chime, snow footsteps & distant crossing chime
  5. mountain_valley_distant.mp3 - Glacial river rush, valley pine breeze & distant winter mountain resonance
  6. passenger_ambience.mp3      - Subtle cozy carriage life: gentle rustle, soft teacup clink & distant warm murmur
"""

import math
import os
import subprocess
import tempfile
import wave
import numpy as np

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
FRONTEND_ROOT = os.path.dirname(SCRIPT_DIR)
AUDIO_DIR = os.path.join(FRONTEND_ROOT, "assets", "audio")
os.makedirs(AUDIO_DIR, exist_ok=True)

SR = 24000  # Clean 24kHz sample rate (12kHz Nyquist, crisp shimmer, compact MP3!)


def fft_bandpass(sig: np.ndarray, lo_hz: float, hi_hz: float, sr: int = SR) -> np.ndarray:
    """Zero-phase periodic FFT bandpass filter (preserves seamless loop wrap!)."""
    freqs = np.fft.rfftfreq(len(sig), 1.0 / sr)
    spec = np.fft.rfft(sig)
    lo_mask = 1.0 / (1.0 + np.power(np.maximum(lo_hz, 1.0) / np.maximum(freqs, 1e-4), 4.0)) if lo_hz > 0 else 1.0
    hi_mask = 1.0 / (1.0 + np.power(freqs / max(hi_hz, 1.0), 4.0)) if hi_hz < sr * 0.49 else 1.0
    return np.fft.irfft(spec * lo_mask * hi_mask, n=len(sig))


def make_seamless_loop(sig: np.ndarray, fade_sec: float = 0.35) -> np.ndarray:
    """Crossfades tail onto head so the buffer loops with zero click."""
    n = len(sig)
    cf = min(int(fade_sec * SR), n // 6)
    if cf <= 1:
        return sig
    w = np.linspace(0.0, 1.0, cf, dtype=np.float64)
    w = 0.5 - 0.5 * np.cos(w * math.pi)  # Raised-cosine equal-power-like smooth ramp
    out = sig.copy()
    out[:cf] = out[:cf] * w + out[-cf:] * (1.0 - w)
    return out[:-cf] if n > cf * 4 else out


def save_mp3(filename: str, samples: np.ndarray, stereo: bool = False):
    """Normalizes safely and encodes to compact high-quality MP3 via ffmpeg."""
    if stereo:
        peak = max(1e-6, float(np.max(np.abs(samples))))
        norm = np.clip(samples / peak * 0.86, -1.0, 1.0)
        pcm = (norm * 32767.0).astype(np.int16)
        channels = 2
        raw_bytes = pcm.tobytes()
    else:
        peak = max(1e-6, float(np.max(np.abs(samples))))
        norm = np.clip(samples / peak * 0.86, -1.0, 1.0)
        pcm = (norm * 32767.0).astype(np.int16)
        channels = 1
        raw_bytes = pcm.tobytes()

    out_path = os.path.join(AUDIO_DIR, filename)
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
        wav_path = tf.name
    try:
        with wave.open(wav_path, "wb") as wf:
            wf.setnchannels(channels)
            wf.setsampwidth(2)
            wf.setframerate(SR)
            wf.writeframes(raw_bytes)
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-loglevel",
                "error",
                "-i",
                wav_path,
                "-codec:a",
                "libmp3lame",
                "-b:a",
                "96k" if stereo else "64k",
                out_path,
            ],
            check=True,
        )
        size_kb = os.path.getsize(out_path) / 1024.0
        print(f"[OK] Synthesized {filename} ({size_kb:.1f} KB)")
    finally:
        if os.path.exists(wav_path):
            os.remove(wav_path)


def synth_train_wheels_rails():
    """Rolling steel bogies + subtle flange hum + rhythmic rail-joint clickety-clack."""
    rng = np.random.default_rng(101)
    dur = 10.0  # Exact multiple of 1.25s rail joint cycle (8 full cycles)
    n = int(dur * SR)
    t = np.arange(n, dtype=np.float64) / SR

    white = rng.standard_normal(n)
    # Deep steel wheel rolling rumble (45..260 Hz)
    rumble = fft_bandpass(white, 38.0, 240.0) * 0.72
    # Mid metallic rail-contact hiss/roll (280..1100 Hz)
    roll_mid = fft_bandpass(rng.standard_normal(n), 280.0, 1150.0) * 0.24
    # Subtle continuous rail-flange singing harmonic
    flange = (
        np.sin(2.0 * math.pi * 142.0 * t + 0.4 * np.sin(2.0 * math.pi * 0.8 * t)) * 0.04
        + np.sin(2.0 * math.pi * 284.0 * t) * 0.02
    ) * (0.65 + 0.35 * np.sin(2.0 * math.pi * 0.2 * t))

    # Authentic double-bogie rail-joint clickety-clack (front axle + rear axle pair, then second bogie)
    joints = np.zeros(n, dtype=np.float64)
    cycle = 1.25
    # Offsets inside each 1.25s rail section: front bogie (0.00, 0.14s) + trailing bogie (0.48, 0.62s)
    hit_offsets = [(0.04, 1.0), (0.18, 0.82), (0.54, 0.88), (0.68, 0.72)]
    for ci in range(int(dur / cycle)):
        base_t = ci * cycle
        for off, amp in hit_offsets:
            idx = int((base_t + off) * SR)
            hit_len = int(0.11 * SR)
            if idx + hit_len >= n:
                continue
            ht = np.arange(hit_len, dtype=np.float64) / SR
            # Metallic impact thump (95 Hz) + crisp rail-gap click (680 Hz & 1650 Hz damped modes)
            thump = np.sin(2.0 * math.pi * 92.0 * ht) * np.exp(-ht * 34.0) * 0.65
            clack = (
                np.sin(2.0 * math.pi * 640.0 * ht) * np.exp(-ht * 68.0) * 0.38
                + np.sin(2.0 * math.pi * 1480.0 * ht) * np.exp(-ht * 95.0) * 0.22
                + rng.standard_normal(hit_len) * np.exp(-ht * 80.0) * 0.28
            )
            joints[idx : idx + hit_len] += (thump + clack) * amp * 0.72

    sig = rumble + roll_mid + flange + joints
    save_mp3("train_wheels_rails.mp3", sig, stereo=False)


def synth_carriage_vibration():
    """Cozy luxury timber carriage interior resonance, suspension hum, and subtle wood creaks."""
    rng = np.random.default_rng(202)
    dur = 8.0
    n = int(dur * SR)
    t = np.arange(n, dtype=np.float64) / SR

    # Deep warm cabin body hum (54 Hz, 108 Hz, 162 Hz gentle swaying modulation)
    sway = 0.82 + 0.18 * np.sin(2.0 * math.pi * 0.375 * t)
    hum = (
        np.sin(2.0 * math.pi * 54.0 * t) * 0.32
        + np.sin(2.0 * math.pi * 108.0 * t + 0.7) * 0.14
        + np.sin(2.0 * math.pi * 162.0 * t + 1.4) * 0.05
    ) * sway

    # Warm filtered interior wooden airbed (40..320 Hz)
    airbed = fft_bandpass(rng.standard_normal(n), 32.0, 290.0) * 0.52

    # Gentle sporadic mahogany paneling & leather-strap soft creaks
    creaks = np.zeros(n, dtype=np.float64)
    for ct in (1.3, 3.6, 5.9, 7.1):
        idx = int(ct * SR)
        clen = int(0.32 * SR)
        if idx + clen >= n:
            continue
        ht = np.arange(clen, dtype=np.float64) / SR
        env = np.sin(math.pi * ht / 0.32) ** 2
        freq_sweep = 260.0 + 95.0 * np.sin(ht * 16.0)
        phase = np.cumsum(2.0 * math.pi * freq_sweep / SR)
        creaks[idx : idx + clen] += np.sin(phase) * env * 0.065

    sig = hum + airbed + creaks
    save_mp3("carriage_vibration.mp3", sig, stereo=False)


def synth_alpine_wind_snow():
    """Stereo sweeping high-altitude winter wind gusts + fine crystalline snowfall whisper."""
    rng = np.random.default_rng(303)
    dur = 10.0
    n = int(dur * SR)
    t = np.arange(n, dtype=np.float64) / SR

    out = np.zeros((n, 2), dtype=np.float64)
    for ch in range(2):
        # Independent noise seeds for wide realistic stereo field!
        w_raw = rng.standard_normal(n)
        # Deep alpine gale body (120..520 Hz) with slow organic gusts
        gust1 = 0.58 + 0.42 * np.sin(2.0 * math.pi * 0.2 * t + ch * 1.4)
        gust2 = 0.72 + 0.28 * np.sin(2.0 * math.pi * 0.5 * t + ch * 2.3 + 0.7)
        wind_low = fft_bandpass(w_raw, 110.0, 480.0) * gust1 * 0.65
        # Whistling window-seal breeze (620..1550 Hz)
        wind_mid = fft_bandpass(rng.standard_normal(n), 580.0, 1650.0) * gust1 * gust2 * 0.34
        # Crisp icy snowfall shimmer brushing against exterior glass (2800..8200 Hz)
        snow_shimmer = fft_bandpass(rng.standard_normal(n), 2800.0, 8200.0) * (0.55 + 0.45 * gust2) * 0.20
        out[:, ch] = wind_low + wind_mid + snow_shimmer

    save_mp3("alpine_wind_snow.mp3", out, stereo=True)


def synth_station_ambience():
    """Original Japanese alpine wayside station soundscape: warm pentatonic chime, snow crunch, distant crossing ping."""
    rng = np.random.default_rng(404)
    dur = 12.0
    n = int(dur * SR)
    t = np.arange(n, dtype=np.float64) / SR

    # Soft cold outdoor station airbed
    air = fft_bandpass(rng.standard_normal(n), 140.0, 1200.0) * 0.14

    # Original gentle Japanese alpine station chime (warm bell-marimba pentatonic phrase: C5-D5-G5-E5-A5)
    chime = np.zeros(n, dtype=np.float64)
    notes = [(1.0, 523.25), (1.42, 587.33), (1.84, 783.99), (2.30, 659.25), (2.78, 880.00)]
    for start_s, freq in notes:
        idx = int(start_s * SR)
        d_len = int(1.8 * SR)
        if idx + d_len >= n:
            continue
        nt = np.arange(d_len, dtype=np.float64) / SR
        env = (1.0 - np.exp(-nt * 95.0)) * np.exp(-nt * 2.6)
        tone = (
            np.sin(2.0 * math.pi * freq * nt) * 0.65
            + np.sin(2.0 * math.pi * freq * 2.0 * nt) * np.exp(-nt * 4.5) * 0.24
            + np.sin(2.0 * math.pi * freq * 3.01 * nt) * np.exp(-nt * 7.5) * 0.10
        )
        chime[idx : idx + d_len] += tone * env * 0.32

    # Distant soft rhythmic railway crossing warning ping (gentle dual-bell 660Hz + 712Hz far away)
    crossing = np.zeros(n, dtype=np.float64)
    for k in range(6):
        start_s = 6.2 + k * 0.68
        idx = int(start_s * SR)
        d_len = int(0.55 * SR)
        if idx + d_len >= n:
            continue
        nt = np.arange(d_len, dtype=np.float64) / SR
        env = (1.0 - np.exp(-nt * 180.0)) * np.exp(-nt * 6.5)
        bell = (np.sin(2.0 * math.pi * 660.0 * nt) + 0.72 * np.sin(2.0 * math.pi * 712.0 * nt)) * 0.5
        crossing[idx : idx + d_len] += bell * env * 0.16

    # Crisp footsteps crunching lightly in fresh snow on platform
    steps = np.zeros(n, dtype=np.float64)
    for st in (0.4, 1.05, 1.72, 2.40, 4.5, 5.15, 5.82, 9.2, 9.88):
        idx = int(st * SR)
        slen = int(0.18 * SR)
        if idx + slen >= n:
            continue
        nt = np.arange(slen, dtype=np.float64) / SR
        env = np.sin(math.pi * nt / 0.18) ** 1.6
        crunch = fft_bandpass(rng.standard_normal(slen), 1400.0, 6200.0) * env
        steps[idx : idx + slen] += crunch * 0.22

    sig = air + chime + crossing + steps
    save_mp3("station_ambience.mp3", sig, stereo=False)


def synth_mountain_valley_distant():
    """Glacial alpine river rush + far conifer forest breeze + mountain valley echo."""
    rng = np.random.default_rng(505)
    dur = 10.0
    n = int(dur * SR)
    t = np.arange(n, dtype=np.float64) / SR

    # Flowing glacial stream rushing past ice ledges (300..2600 Hz undulating water bed)
    water_mod = 0.78 + 0.22 * np.sin(2.0 * math.pi * 0.3 * t) + 0.12 * np.cos(2.0 * math.pi * 0.7 * t)
    river = fft_bandpass(rng.standard_normal(n), 260.0, 2400.0) * water_mod * 0.55
    # Deep resonant canyon wind sigh (80..320 Hz)
    canyon = fft_bandpass(rng.standard_normal(n), 75.0, 310.0) * (0.65 + 0.35 * np.sin(2.0 * math.pi * 0.1 * t)) * 0.48
    # Delicate crystal water trickle sparkle (3000..6500 Hz)
    trickle = fft_bandpass(rng.standard_normal(n), 2800.0, 6500.0) * (0.5 + 0.5 * np.sin(2.0 * math.pi * 1.1 * t)) * 0.14

    sig = river + canyon + trickle
    save_mp3("mountain_valley_distant.mp3", sig, stereo=False)


def synth_passenger_ambience():
    """Warm, ultra-subtle carriage life: muffled cabin murmur, page turn, delicate teacup clink."""
    rng = np.random.default_rng(606)
    dur = 10.0
    n = int(dur * SR)
    t = np.arange(n, dtype=np.float64) / SR

    # Ultra-soft warm cabin room tone & distant formant-shaped cozy murmur
    m1 = fft_bandpass(rng.standard_normal(n), 220.0, 560.0) * (0.55 + 0.45 * np.sin(2.0 * math.pi * 0.4 * t))
    m2 = fft_bandpass(rng.standard_normal(n), 720.0, 1450.0) * (0.50 + 0.50 * np.cos(2.0 * math.pi * 0.6 * t + 1.1))
    room = m1 * 0.34 + m2 * 0.12

    # Gentle magazine/book page turn rustle
    extras = np.zeros(n, dtype=np.float64)
    for pt in (2.4, 7.6):
        idx = int(pt * SR)
        plen = int(0.28 * SR)
        if idx + plen >= n:
            continue
        nt = np.arange(plen, dtype=np.float64) / SR
        env = np.sin(math.pi * nt / 0.28) ** 2
        extras[idx : idx + plen] += fft_bandpass(rng.standard_normal(plen), 1800.0, 5200.0) * env * 0.24

    # Soft porcelain teacup clink on wooden table
    for ct in (5.2,):
        idx = int(ct * SR)
        clen = int(0.24 * SR)
        if idx + clen >= n:
            continue
        nt = np.arange(clen, dtype=np.float64) / SR
        env = np.exp(-nt * 22.0)
        clink = (
            np.sin(2.0 * math.pi * 2480.0 * nt) * 0.6
            + np.sin(2.0 * math.pi * 4120.0 * nt) * 0.35
        ) * env
        extras[idx : idx + clen] += clink * 0.22

    sig = room + extras
    save_mp3("passenger_ambience.mp3", sig, stereo=False)


if __name__ == "__main__":
    print("=== Synthesizing CampusLine Original Spatial Alpine Audio Assets ===")
    synth_train_wheels_rails()
    synth_carriage_vibration()
    synth_alpine_wind_snow()
    synth_station_ambience()
    synth_mountain_valley_distant()
    synth_passenger_ambience()
    print("=== All 6 Alpine Spatial Audio MP3 Assets Generated! ===")
