import { Platform } from 'react-native';

/**
 * Optional Original Spatial Audio & Mechanical SFX Synthesizer (Off by Default).
 * Uses procedural WebAudio synthesis (zero copyrighted sound files, zero network fetches).
 * Gracefully no-ops when muted (`soundEnabled === false`) or on runtimes without WebAudio.
 */

let audioCtx: any = null;
let enabledGlobal = false;

function getAudioContext(): any | null {
  if (!enabledGlobal || Platform.OS !== 'web' || typeof window === 'undefined') return null;
  try {
    const Ctor = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!Ctor) return null;
    if (!audioCtx) audioCtx = new Ctor();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    return audioCtx;
  } catch {
    return null;
  }
}

export function setSpatialAudioEnabled(enabled: boolean): void {
  enabledGlobal = enabled;
  if (!enabled && audioCtx && typeof audioCtx.suspend === 'function') {
    audioCtx.suspend().catch(() => {});
  }
}

function playTone(freq: number, duration: number, type: 'sine' | 'triangle' | 'square' = 'sine', gainVal = 0.08, endFreq?: number): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, now + duration);
    gain.gain.setValueAtTime(gainVal, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration);
  } catch {}
}

function playNoiseBurst(duration: number, filterFreq: number, gainVal = 0.09): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  try {
    const sr = ctx.sampleRate;
    const buf = ctx.createBuffer(1, Math.max(1, Math.floor(sr * duration)), sr);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp((-i / data.length) * 3.5);
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = filterFreq;
    const gain = ctx.createGain();
    gain.gain.value = gainVal;
    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start();
  } catch {}
}

export const SpatialAudio = {
  setEnabled: setSpatialAudioEnabled,
  /** Soft glass-chime snap when selecting a Ferris wheel capsule */
  playCapsuleSnap: () => playTone(660, 0.075, 'sine', 0.045, 880),
  /** Mechanical split-flap character flip clack */
  playSplitFlapClack: () => playNoiseBurst(0.035, 1900, 0.06),
  /** Fibrous cardstock perforation ticket tear */
  playTicketTear: () => playNoiseBurst(0.24, 2400, 0.085),
  /** Vintage rubber stamp thud */
  playRubberStamp: () => playTone(130, 0.11, 'triangle', 0.12, 54),
  /** Mellow twin-chime vintage British steam whistle */
  playSteamWhistle: () => {
    playTone(587, 0.42, 'triangle', 0.06, 560);
    playTone(740, 0.42, 'sine', 0.045, 710);
  },
  /** Gentle confirmation chime on server-confirmed booking */
  playBookingConfirmed: () => {
    playTone(523, 0.16, 'sine', 0.07, 659);
    setTimeout(() => playTone(784, 0.24, 'sine', 0.07, 1046), 110);
  },
};
