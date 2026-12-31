import { Platform } from 'react-native';
import { Asset } from 'expo-asset';
import type * as THREE from 'three';

/**
 * CampusLine 3D Spatial Audio & Alpine Railway Soundscape Engine.
 *
 * Implements a genuine Web Audio API 3D spatial graph with:
 * - Camera-attached AudioListener (position + forward/up orientation synced each frame)
 * - 3D HRTF Positional Emitters (`PannerNode`, distance attenuation & stereo imaging)
 * - 6 original synthesized loopable MP3 soundscape layers bundled locally in `assets/audio/`:
 *     1. `train_wheels_rails.mp3`      (under-floor bogie rolling rumble + rhythmic rail joints)
 *     2. `carriage_vibration.mp3`      (mahogany cabin body resonance & gentle suspension creaks)
 *     3. `alpine_wind_snow.mp3`        (exterior mountain wind + crisp snow shimmer outside both windows)
 *     4. `station_ambience.mp3`        (positional Shirakawa-Kita station chimes, snow steps & crossing ping)
 *     5. `mountain_valley_distant.mp3` (left-valley glacial river rush & mountain canyon breeze)
 *     6. `passenger_ambience.mp3`      (subtle seated commuter life inside the carriage)
 * - Instant zero-latency procedural synthesis fallback while MP3 buffers decode (crossfades smoothly)
 * - Working mute toggle, smooth master volume transitions, clean lifecycle & browser autoplay unlock
 * - Real-time `AnalyserNode` RMS telemetry (`window.__CAMPUSLINE_AUDIO_STATE__`) verifying audible PCM output
 */

type AudioLayerKey =
  | 'wheels_rails'
  | 'carriage_vibration'
  | 'wind_snow'
  | 'station_ambience'
  | 'valley_distant'
  | 'passenger_ambience';

const AUDIO_MODULES: Record<AudioLayerKey, number> = {
  wheels_rails: require('../../assets/audio/train_wheels_rails.mp3'),
  carriage_vibration: require('../../assets/audio/carriage_vibration.mp3'),
  wind_snow: require('../../assets/audio/alpine_wind_snow.mp3'),
  station_ambience: require('../../assets/audio/station_ambience.mp3'),
  valley_distant: require('../../assets/audio/mountain_valley_distant.mp3'),
  passenger_ambience: require('../../assets/audio/passenger_ambience.mp3'),
};

export interface TrainAudioTelemetry {
  speedFactor: number;     // 0.3..1.2 (slows into station, cruises in valleys)
  tunnelMix: number;       // 0..1 (inside alpine mountain tunnel)
  stationRelZ: number;     // world Z distance from carriage to Shirakawa-Kita station
  villageRelZ: number;     // world Z distance from carriage to Yukimi-Mura village
  nearWindowSnow: number;  // 0..1 snowfall intensity
}

export interface SpatialAudioDiagnostics {
  enabled: boolean;
  volume: number;
  contextState: string;
  sceneActive: boolean;
  buffersLoaded: number;
  totalBuffers: number;
  activeEmitters: string[];
  usingProceduralBed: boolean;
  rmsLevel: number;
  peakLevel: number;
  lastError: string | null;
}

declare global {
  interface Window {
    __CAMPUSLINE_AUDIO_STATE__?: SpatialAudioDiagnostics;
  }
}

interface EmitterRig {
  id: string;
  panner: any;
  gain: any;
  filter?: any;
  source: any | null;
  baseGain: number;
  layerKey: AudioLayerKey;
}

let audioCtx: any = null;
let masterGain: any = null;
let analyserNode: any = null;
let analyserBuf: Float32Array | null = null;
let enabledGlobal = false;
let masterVolume = 0.75;
let trainSceneActive = false;
let lastAudioError: string | null = null;
let gestureListenerAttached = false;
let visibilityListenerAttached = false;
let pageHidden = false;

// Decoded AudioBuffer cache
const decodedBuffers = new Map<AudioLayerKey, any>();
let loadingBuffersPromise: Promise<void> | null = null;

// Active 3D positional emitters for the Alpine Railway Carriage scene
let emitters: Record<string, EmitterRig> | null = null;

// Zero-latency procedural synthesis fallback bed (active immediately until MP3 buffers crossfade in!)
let procBedNodes: {
  gain: any;
  stop: () => void;
  setTunnelAndSpeed: (speed: number, tunnel: number) => void;
} | null = null;

// Track latest journey state for continuous spatial modulation
let latestTelemetry: TrainAudioTelemetry = {
  speedFactor: 1.0,
  tunnelMix: 0.0,
  stationRelZ: -500,
  villageRelZ: -300,
  nearWindowSnow: 0.85,
};

function setPannerPos(panner: any, x: number, y: number, z: number, now: number): void {
  if (!panner) return;
  try {
    if (panner.positionX && typeof panner.positionX.setTargetAtTime === 'function') {
      panner.positionX.setTargetAtTime(x, now, 0.06);
      panner.positionY.setTargetAtTime(y, now, 0.06);
      panner.positionZ.setTargetAtTime(z, now, 0.06);
    } else if (typeof panner.setPosition === 'function') {
      panner.setPosition(x, y, z);
    }
  } catch {}
}

function createPanner(
  ctx: any,
  pos: [number, number, number],
  refDist = 2.0,
  maxDist = 90.0,
  rolloff = 1.15
): any {
  const p = ctx.createPanner();
  p.panningModel = 'HRTF';
  p.distanceModel = 'inverse';
  p.refDistance = refDist;
  p.maxDistance = maxDist;
  p.rolloffFactor = rolloff;
  setPannerPos(p, pos[0], pos[1], pos[2], ctx.currentTime);
  return p;
}

function ensureAudioContext(): any | null {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
  try {
    const Ctor = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!Ctor) return null;
    if (!audioCtx) {
      audioCtx = new Ctor();
      masterGain = audioCtx.createGain();
      masterGain.gain.value = 0.0001;

      analyserNode = audioCtx.createAnalyser();
      analyserNode.fftSize = 512;
      analyserBuf = new Float32Array(analyserNode.fftSize);

      masterGain.connect(analyserNode);
      analyserNode.connect(audioCtx.destination);
    }
    return audioCtx;
  } catch (err: any) {
    lastAudioError = err?.message || String(err);
    return null;
  }
}

function updateMasterGainRamp(immediate = false): void {
  if (!audioCtx || !masterGain) return;
  const now = audioCtx.currentTime;
  const shouldPlay = enabledGlobal && !pageHidden;
  const target = shouldPlay ? Math.max(0.0001, Math.min(1.0, masterVolume)) : 0.0001;
  try {
    masterGain.gain.cancelScheduledValues(now);
    if (immediate) {
      masterGain.gain.setValueAtTime(target, now);
    } else {
      masterGain.gain.setTargetAtTime(target, now, shouldPlay ? 0.14 : 0.09);
    }
  } catch {}
}

function measureOutputLevels(): { rms: number; peak: number } {
  if (!analyserNode || !analyserBuf || !audioCtx || audioCtx.state !== 'running') {
    return { rms: 0, peak: 0 };
  }
  try {
    analyserNode.getFloatTimeDomainData(analyserBuf);
    let sumSq = 0;
    let peak = 0;
    for (let i = 0; i < analyserBuf.length; i++) {
      const a = Math.abs(analyserBuf[i]);
      if (a > peak) peak = a;
      sumSq += a * a;
    }
    return {
      rms: Number(Math.sqrt(sumSq / analyserBuf.length).toFixed(5)),
      peak: Number(peak.toFixed(5)),
    };
  } catch {
    return { rms: 0, peak: 0 };
  }
}

function publishDiagnostics(): void {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return;
  const { rms, peak } = measureOutputLevels();
  window.__CAMPUSLINE_AUDIO_STATE__ = {
    enabled: enabledGlobal,
    volume: Number(masterVolume.toFixed(2)),
    contextState: audioCtx ? String(audioCtx.state) : 'uninitialized',
    sceneActive: trainSceneActive,
    buffersLoaded: decodedBuffers.size,
    totalBuffers: Object.keys(AUDIO_MODULES).length,
    activeEmitters: emitters ? Object.keys(emitters) : [],
    usingProceduralBed: Boolean(procBedNodes),
    rmsLevel: rms,
    peakLevel: peak,
    lastError: lastAudioError,
  };
}

/**
 * Starts an immediate, warm, subtle procedural alpine railway ambience bed so enabling audio
 * produces genuine audible train rumble + soft snow wind on millisecond 1 (crossfades out cleanly
 * once the full decoded studio MP3 buffers attach!).
 */
function startProceduralFallbackBed(ctx: any): void {
  if (procBedNodes || !masterGain) return;
  try {
    const sr = ctx.sampleRate || 44100;
    const len = sr * 3;
    const noiseBuf = ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const data = noiseBuf.getChannelData(ch);
      let b0 = 0;
      let b1 = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        b0 = 0.992 * b0 + w * 0.04;
        b1 = 0.92 * b1 + w * 0.08;
        data[i] = b0 * 0.72 + b1 * 0.28;
      }
    }

    const bedGain = ctx.createGain();
    bedGain.gain.setValueAtTime(0.001, ctx.currentTime);
    bedGain.gain.linearRampToValueAtTime(0.32, ctx.currentTime + 0.35);
    bedGain.connect(masterGain);

    // 1. Low carriage rolling rumble
    const rumbleSrc = ctx.createBufferSource();
    rumbleSrc.buffer = noiseBuf;
    rumbleSrc.loop = true;
    const rumbleLp = ctx.createBiquadFilter();
    rumbleLp.type = 'lowpass';
    rumbleLp.frequency.value = 210;
    const rumbleGain = ctx.createGain();
    rumbleGain.gain.value = 0.72;
    rumbleSrc.connect(rumbleLp);
    rumbleLp.connect(rumbleGain);
    rumbleGain.connect(bedGain);

    // 2. Exterior mountain wind + snow shimmer (stereo panned)
    const windSrc = ctx.createBufferSource();
    windSrc.buffer = noiseBuf;
    windSrc.loop = true;
    const windBp = ctx.createBiquadFilter();
    windBp.type = 'bandpass';
    windBp.frequency.value = 680;
    windBp.Q.value = 0.75;
    const windGain = ctx.createGain();
    windGain.gain.value = 0.34;
    windSrc.connect(windBp);
    windBp.connect(windGain);
    windGain.connect(bedGain);

    // 3. Soft warm cabin 58Hz harmonic hum
    const humOsc = ctx.createOscillator();
    humOsc.type = 'sine';
    humOsc.frequency.value = 58;
    const humGain = ctx.createGain();
    humGain.gain.value = 0.08;
    humOsc.connect(humGain);
    humGain.connect(bedGain);

    rumbleSrc.start();
    windSrc.start();
    humOsc.start();

    procBedNodes = {
      gain: bedGain,
      setTunnelAndSpeed: (speed, tunnel) => {
        const now = ctx.currentTime;
        rumbleLp.frequency.setTargetAtTime(175 + speed * 85 + tunnel * 90, now, 0.12);
        windGain.gain.setTargetAtTime(0.34 * (1 - tunnel * 0.72), now, 0.12);
        humGain.gain.setTargetAtTime(0.08 + tunnel * 0.06, now, 0.12);
      },
      stop: () => {
        try {
          rumbleSrc.stop();
          windSrc.stop();
          humOsc.stop();
          bedGain.disconnect();
        } catch {}
      },
    };
  } catch (err: any) {
    lastAudioError = err?.message || String(err);
  }
}

function fadeOutAndStopProceduralBed(): void {
  if (!procBedNodes || !audioCtx) return;
  const target = procBedNodes;
  procBedNodes = null;
  try {
    const now = audioCtx.currentTime;
    target.gain.gain.setTargetAtTime(0.0001, now, 0.18);
    setTimeout(() => target.stop(), 650);
  } catch {
    target.stop();
  }
}

async function loadAllAlpineAudioBuffers(ctx: any): Promise<void> {
  if (decodedBuffers.size === Object.keys(AUDIO_MODULES).length) return;
  if (loadingBuffersPromise) return loadingBuffersPromise;

  loadingBuffersPromise = (async () => {
    const entries = Object.entries(AUDIO_MODULES) as Array<[AudioLayerKey, number]>;
    await Promise.all(
      entries.map(async ([key, modRef]) => {
        if (decodedBuffers.has(key)) return;
        try {
          const asset = Asset.fromModule(modRef);
          const uri = typeof asset?.uri === 'string' ? asset.uri : '';
          if (!uri) return;
          const res = await fetch(uri);
          if (!res.ok) throw new Error(`HTTP ${res.status} loading audio '${key}'`);
          const ab = await res.arrayBuffer();
          const decoded = await ctx.decodeAudioData(ab.slice(0));
          decodedBuffers.set(key, decoded);
        } catch (err: any) {
          lastAudioError = `decode(${key}): ${err?.message || String(err)}`;
        }
      })
    );
  })().finally(() => {
    loadingBuffersPromise = null;
  });

  return loadingBuffersPromise;
}

function attachBuffersToEmitters(ctx: any): void {
  if (!emitters) return;
  let attachedCount = 0;
  for (const rig of Object.values(emitters)) {
    if (rig.source) {
      attachedCount++;
      continue;
    }
    const buf = decodedBuffers.get(rig.layerKey);
    if (!buf) continue;
    try {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      // Offset duplicate window emitters slightly so left & right wind never phase-cancel!
      const startOffset = rig.id === 'wind_right' ? 4.3 : rig.id === 'passenger_right' ? 3.8 : 0.0;
      if (rig.filter) {
        src.connect(rig.filter);
      } else {
        src.connect(rig.gain);
      }
      src.start(0, startOffset % Math.max(0.5, buf.duration - 0.1));
      rig.source = src;
      attachedCount++;
    } catch (err: any) {
      lastAudioError = err?.message || String(err);
    }
  }
  if (attachedCount >= 3) {
    // Smoothly crossfade out procedural startup bed once real synthesized MP3 layers are playing!
    fadeOutAndStopProceduralBed();
  }
  applyTelemetryToEmitters();
  publishDiagnostics();
}

function ensureTrainEmitters(ctx: any): void {
  if (emitters || !masterGain) return;

  const specs: Array<{
    id: string;
    layerKey: AudioLayerKey;
    pos: [number, number, number];
    baseGain: number;
    refDist: number;
    maxDist: number;
    rolloff: number;
    lowpassHz?: number;
  }> = [
    // Under-floor steel bogies & rhythmic rail joints
    { id: 'wheels_rails', layerKey: 'wheels_rails', pos: [0, -0.9, -1.2], baseGain: 0.44, refDist: 2.5, maxDist: 40, rolloff: 0.8, lowpassHz: 1800 },
    // Cozy mahogany carriage interior resonance & suspension
    { id: 'carriage_vibration', layerKey: 'carriage_vibration', pos: [0, 0.9, -1.8], baseGain: 0.34, refDist: 3.0, maxDist: 30, rolloff: 0.6 },
    // Left panoramic window exterior alpine wind & crystalline snowfall
    { id: 'wind_left', layerKey: 'wind_snow', pos: [-2.1, 1.65, -1.5], baseGain: 0.30, refDist: 1.8, maxDist: 28, rolloff: 1.1, lowpassHz: 5200 },
    // Right panoramic window exterior alpine wind & snowfall
    { id: 'wind_right', layerKey: 'wind_snow', pos: [2.1, 1.65, -1.5], baseGain: 0.24, refDist: 1.8, maxDist: 28, rolloff: 1.1, lowpassHz: 4800 },
    // World-anchored Shirakawa-Kita Station soundscape (attenuates naturally with distance!)
    { id: 'station_ambience', layerKey: 'station_ambience', pos: [-6.5, 1.5, -50], baseGain: 0.52, refDist: 14.0, maxDist: 150, rolloff: 1.25 },
    // Left alpine valley glacial river & distant mountain breeze
    { id: 'valley_distant', layerKey: 'valley_distant', pos: [-14.0, -1.2, -5.0], baseGain: 0.26, refDist: 12.0, maxDist: 110, rolloff: 0.95 },
    // Subtle seated passengers inside carriage (left & right seats)
    { id: 'passenger_left', layerKey: 'passenger_ambience', pos: [-1.04, 1.25, -5.45], baseGain: 0.12, refDist: 2.5, maxDist: 18, rolloff: 1.1 },
    { id: 'passenger_right', layerKey: 'passenger_ambience', pos: [1.04, 1.25, -3.28], baseGain: 0.10, refDist: 2.5, maxDist: 18, rolloff: 1.1 },
  ];

  emitters = {};
  for (const s of specs) {
    const panner = createPanner(ctx, s.pos, s.refDist, s.maxDist, s.rolloff);
    const gain = ctx.createGain();
    gain.gain.value = 0.0001;
    let filter: any = undefined;
    if (s.lowpassHz) {
      filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = s.lowpassHz;
      filter.connect(gain);
    }
    gain.connect(panner);
    panner.connect(masterGain);
    emitters[s.id] = {
      id: s.id,
      panner,
      gain,
      filter,
      source: null,
      baseGain: s.baseGain,
      layerKey: s.layerKey,
    };
  }
}

function stopTrainEmitters(): void {
  fadeOutAndStopProceduralBed();
  if (!emitters) return;
  for (const rig of Object.values(emitters)) {
    try {
      rig.source?.stop();
    } catch {}
    try {
      rig.gain.disconnect();
      rig.panner.disconnect();
      rig.filter?.disconnect();
    } catch {}
  }
  emitters = null;
  publishDiagnostics();
}

function applyTelemetryToEmitters(): void {
  if (!audioCtx) return;
  const now = audioCtx.currentTime;
  const { speedFactor, tunnelMix, stationRelZ, nearWindowSnow } = latestTelemetry;
  const sceneScale = trainSceneActive ? 1.0 : 0.42; // Soft background continuity when viewing Profile toggle!

  procBedNodes?.setTunnelAndSpeed(speedFactor, tunnelMix);

  if (!emitters) return;

  // 1. Wheels & Rail Joints: playback rate & intensity follow train speed; resonate deeper inside tunnels!
  const wr = emitters.wheels_rails;
  if (wr) {
    const targetG = wr.baseGain * (0.45 + 0.65 * speedFactor) * (1 + tunnelMix * 0.42) * sceneScale;
    wr.gain.gain.setTargetAtTime(targetG, now, 0.14);
    if (wr.source?.playbackRate) {
      wr.source.playbackRate.setTargetAtTime(0.62 + 0.42 * speedFactor, now, 0.18);
    }
    if (wr.filter) {
      wr.filter.frequency.setTargetAtTime(1650 - tunnelMix * 650, now, 0.14);
    }
  }

  // 2. Carriage vibration warms up inside enclosed stone tunnel
  const cv = emitters.carriage_vibration;
  if (cv) {
    cv.gain.gain.setTargetAtTime(cv.baseGain * (0.78 + 0.35 * speedFactor + tunnelMix * 0.45) * sceneScale, now, 0.14);
  }

  // 3. Exterior left & right window wind + snowfall attenuate & muffle smoothly inside mountain tunnel!
  const outdoorOpen = 1.0 - tunnelMix * 0.86;
  for (const key of ['wind_left', 'wind_right'] as const) {
    const w = emitters[key];
    if (!w) continue;
    w.gain.gain.setTargetAtTime(w.baseGain * outdoorOpen * (0.55 + 0.45 * nearWindowSnow) * sceneScale, now, 0.15);
    if (w.filter) {
      w.filter.frequency.setTargetAtTime(4800 * outdoorOpen + 360, now, 0.15);
    }
  }

  // 4. Shirakawa-Kita Operating Station positional emitter moves in 3D space with the station!
  const st = emitters.station_ambience;
  if (st) {
    const clampedZ = Math.max(-140, Math.min(140, stationRelZ));
    setPannerPos(st.panner, -6.5, 1.5, clampedZ, now);
    const prox = Math.exp(-Math.pow(stationRelZ / 82, 2));
    st.gain.gain.setTargetAtTime(st.baseGain * (0.04 + prox * 0.96) * outdoorOpen * sceneScale, now, 0.15);
  }

  // 5. Glacial Alpine River & Mountain Valley distant ambience (positioned in left valley!)
  const vd = emitters.valley_distant;
  if (vd) {
    vd.gain.gain.setTargetAtTime(vd.baseGain * outdoorOpen * sceneScale, now, 0.15);
  }

  // 6. Subtle interior seated passengers
  for (const key of ['passenger_left', 'passenger_right'] as const) {
    const p = emitters[key];
    if (p) p.gain.gain.setTargetAtTime(p.baseGain * sceneScale, now, 0.18);
  }
}

function activateAudioGraph(): void {
  if (!enabledGlobal || Platform.OS !== 'web') return;
  const ctx = ensureAudioContext();
  if (!ctx) return;

  if (ctx.state === 'suspended') {
    ctx.resume().catch(() => {});
  }
  updateMasterGainRamp(false);

  // Start immediate procedural ambience bed if MP3 buffers aren't decoded yet
  if (decodedBuffers.size < 3) {
    startProceduralFallbackBed(ctx);
  }
  ensureTrainEmitters(ctx);
  attachBuffersToEmitters(ctx);

  // Asynchronously load & decode all 6 original MP3 soundscape layers and crossfade in!
  loadAllAlpineAudioBuffers(ctx)
    .then(() => {
      if (enabledGlobal && audioCtx) {
        attachBuffersToEmitters(audioCtx);
      }
    })
    .catch(() => {});

  publishDiagnostics();
}

function installGlobalBrowserLifecycle(): void {
  if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof document === 'undefined') return;
  if (!visibilityListenerAttached) {
    visibilityListenerAttached = true;
    document.addEventListener('visibilitychange', () => {
      pageHidden = document.hidden;
      updateMasterGainRamp(false);
      publishDiagnostics();
    });
  }
  if (!gestureListenerAttached) {
    gestureListenerAttached = true;
    const onGesture = () => {
      if (enabledGlobal) {
        activateAudioGraph();
      }
    };
    window.addEventListener('pointerdown', onGesture, { passive: true });
    window.addEventListener('keydown', onGesture, { passive: true });
  }
}

// =============================================================================
// PUBLIC API
// =============================================================================

export function setSpatialAudioEnabled(enabled: boolean): void {
  enabledGlobal = enabled;
  installGlobalBrowserLifecycle();

  if (enabled) {
    activateAudioGraph();
  } else {
    updateMasterGainRamp(false);
    if (audioCtx && typeof audioCtx.suspend === 'function') {
      // Allow brief smooth fade-out before suspending audio hardware
      setTimeout(() => {
        if (!enabledGlobal && audioCtx && audioCtx.state === 'running') {
          audioCtx.suspend().catch(() => {});
          publishDiagnostics();
        }
      }, 240);
    }
    publishDiagnostics();
  }
}

export function setSpatialAudioVolume(volume: number): void {
  masterVolume = Math.max(0, Math.min(1, volume));
  updateMasterGainRamp(false);
  publishDiagnostics();
}

export function getSpatialAudioVolume(): number {
  return masterVolume;
}

/**
 * Call synchronously inside any user click/tap handler (Toggle switch, Volume slider,
 * Audio Pill) so Chromium/Safari/Firefox autoplay policy immediately unlocks AudioContext!
 */
export function unlockSpatialAudioFromGesture(forceEnable?: boolean): void {
  if (typeof forceEnable === 'boolean') {
    enabledGlobal = forceEnable;
  }
  installGlobalBrowserLifecycle();
  if (enabledGlobal) {
    activateAudioGraph();
  } else {
    updateMasterGainRamp(false);
    publishDiagnostics();
  }
}

/** Marks the Alpine Railway Carriage scene as mounted/unmounted so soundscape balances cleanly. */
export function setTrainAmbienceActive(active: boolean): void {
  trainSceneActive = active;
  if (active && enabledGlobal) {
    activateAudioGraph();
  } else if (audioCtx) {
    applyTelemetryToEmitters();
    publishDiagnostics();
  }
}

// Reusable scratch vectors for zero-GC camera listener syncing
const _camPos = { x: 0, y: 1.54, z: 2.25 };
const _camFwd = { x: 0, y: 0, z: -1 };
const _camUp = { x: 0, y: 1, z: 0 };

/**
 * Attaches and updates the Web Audio API 3D `AudioListener` directly to the Three.js Camera!
 * Syncs world position, forward look direction, and up vector every frame for authentic 3D HRTF imaging.
 */
export function syncCameraListenerAndTrainAudio(
  camera: THREE.Camera,
  telemetry: TrainAudioTelemetry
): void {
  latestTelemetry = telemetry;
  if (!enabledGlobal || Platform.OS !== 'web') return;
  if (!audioCtx || audioCtx.state !== 'running') {
    publishDiagnostics();
    return;
  }

  // Extract camera world position, forward (-Z col), and up (+Y col) directly from matrixWorld
  const e = camera.matrixWorld.elements;
  _camPos.x = e[12];
  _camPos.y = e[13];
  _camPos.z = e[14];
  _camFwd.x = -e[8];
  _camFwd.y = -e[9];
  _camFwd.z = -e[10];
  _camUp.x = e[4];
  _camUp.y = e[5];
  _camUp.z = e[6];

  const listener = audioCtx.listener;
  const now = audioCtx.currentTime;
  try {
    if (listener?.positionX) {
      listener.positionX.setTargetAtTime(_camPos.x, now, 0.04);
      listener.positionY.setTargetAtTime(_camPos.y, now, 0.04);
      listener.positionZ.setTargetAtTime(_camPos.z, now, 0.04);
      listener.forwardX.setTargetAtTime(_camFwd.x, now, 0.04);
      listener.forwardY.setTargetAtTime(_camFwd.y, now, 0.04);
      listener.forwardZ.setTargetAtTime(_camFwd.z, now, 0.04);
      listener.upX.setTargetAtTime(_camUp.x, now, 0.04);
      listener.upY.setTargetAtTime(_camUp.y, now, 0.04);
      listener.upZ.setTargetAtTime(_camUp.z, now, 0.04);
    } else if (typeof listener?.setPosition === 'function') {
      listener.setPosition(_camPos.x, _camPos.y, _camPos.z);
      listener.setOrientation(_camFwd.x, _camFwd.y, _camFwd.z, _camUp.x, _camUp.y, _camUp.z);
    }
  } catch {}

  applyTelemetryToEmitters();
  publishDiagnostics();
}

export function disposeSpatialAudio(): void {
  stopTrainEmitters();
  if (audioCtx && typeof audioCtx.close === 'function') {
    audioCtx.close().catch(() => {});
  }
  audioCtx = null;
  masterGain = null;
  analyserNode = null;
  analyserBuf = null;
  decodedBuffers.clear();
  publishDiagnostics();
}

// =============================================================================
// ONE-SHOT MECHANICAL & INTERACTION SFX (Preserved & routed through Master Gain!)
// =============================================================================

function getSfxTarget(): { ctx: any; dest: any } | null {
  if (!enabledGlobal || Platform.OS !== 'web' || typeof window === 'undefined') return null;
  const ctx = ensureAudioContext();
  if (!ctx || !masterGain) return null;
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return { ctx, dest: masterGain };
}

function playTone(
  freq: number,
  duration: number,
  type: 'sine' | 'triangle' | 'square' = 'sine',
  gainVal = 0.14,
  endFreq?: number
): void {
  const target = getSfxTarget();
  if (!target) return;
  try {
    const { ctx, dest } = target;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, now + duration);
    gain.gain.setValueAtTime(gainVal, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(now);
    osc.stop(now + duration);
  } catch {}
}

function playNoiseBurst(duration: number, filterFreq: number, gainVal = 0.14): void {
  const target = getSfxTarget();
  if (!target) return;
  try {
    const { ctx, dest } = target;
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
    gain.connect(dest);
    src.start();
  } catch {}
}

export const SpatialAudio = {
  setEnabled: setSpatialAudioEnabled,
  setVolume: setSpatialAudioVolume,
  getVolume: getSpatialAudioVolume,
  unlockFromGesture: unlockSpatialAudioFromGesture,
  setTrainAmbienceActive,
  syncCameraListenerAndTrainAudio,
  dispose: disposeSpatialAudio,
  getDiagnostics: (): SpatialAudioDiagnostics => {
    publishDiagnostics();
    return (
      (typeof window !== 'undefined' && window.__CAMPUSLINE_AUDIO_STATE__) || {
        enabled: enabledGlobal,
        volume: masterVolume,
        contextState: 'uninitialized',
        sceneActive: trainSceneActive,
        buffersLoaded: decodedBuffers.size,
        totalBuffers: Object.keys(AUDIO_MODULES).length,
        activeEmitters: [],
        usingProceduralBed: false,
        rmsLevel: 0,
        peakLevel: 0,
        lastError: lastAudioError,
      }
    );
  },
  /** Soft glass-chime snap when selecting a Ferris wheel capsule */
  playCapsuleSnap: () => playTone(660, 0.08, 'sine', 0.09, 880),
  /** Mechanical split-flap character flip clack */
  playSplitFlapClack: () => playNoiseBurst(0.038, 1900, 0.11),
  /** Fibrous cardstock perforation ticket tear */
  playTicketTear: () => playNoiseBurst(0.24, 2400, 0.15),
  /** Vintage rubber stamp thud */
  playRubberStamp: () => playTone(130, 0.12, 'triangle', 0.18, 54),
  /** Mellow twin-chime vintage alpine express whistle */
  playSteamWhistle: () => {
    playTone(587, 0.45, 'triangle', 0.10, 560);
    playTone(740, 0.45, 'sine', 0.08, 710);
  },
  /** Gentle confirmation chime on server-confirmed booking or audio activation test */
  playBookingConfirmed: () => {
    playTone(523.25, 0.18, 'sine', 0.12, 659.25);
    setTimeout(() => playTone(783.99, 0.28, 'sine', 0.12, 1046.5), 115);
  },
};
