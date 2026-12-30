import * as THREE from 'three';
import type { GraphicsProfileConfig } from '../context/GraphicsSettingsContext';
import { getCachedPmremSync, loadPrecomputedPmrem } from './assetLoader';
import { createBloomHaloSprite } from './shaders';
import type { LightingMood } from './types';

export interface DayNightLightRig {
  hemi: THREE.HemisphereLight;
  sun: THREE.DirectionalLight;
  fill: THREE.DirectionalLight;
  skyMesh: THREE.Mesh;
  starsPoints: THREE.Points;
  sunHalo: THREE.Sprite;
  godRays: THREE.Group;
  /** Current smoothly interpolated 0 (Day/Morning) .. 1 (Night) blend factor */
  getNightMix: () => number;
  /** Current active 4-mood LUT lighting mood */
  getMood: () => LightingMood;
  /** Optional Time-Travel Sun Arc override (hour 0..24, or null to follow Day/Night theme) */
  setTimeOfDay: (hour: number | null, renderer: THREE.WebGLRenderer) => void;
  /** Apply HIGH vs ULTRA shadow resolution & independent PCF softness live */
  applyGraphicsConfig: (cfg: GraphicsProfileConfig, renderer: THREE.WebGLRenderer) => void;
  /** Advances smooth Day/Night & Time-of-Day atmospheric interpolation each frame */
  tick: (dt: number, renderer: THREE.WebGLRenderer) => number;
  updateTheme: (isDark: boolean, renderer: THREE.WebGLRenderer) => void;
  dispose: () => void;
}

// Instant fallback CubeUV pixel cache while async offline maxMip=6 .cub PMREM warms (<10ms)
let cachedDayCubeUvBytes: Uint8Array | null = null;
let cachedNightCubeUvBytes: Uint8Array | null = null;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function sampleFallbackSkyRadiance(
  dx: number,
  dy: number,
  dz: number,
  blur: number,
  isDark: boolean
): [number, number, number] {
  const sx = isDark ? 0.42 : 0.62;
  const sy = isDark ? 0.54 : 0.30;
  const sz = isDark ? 0.58 : 0.72;
  const invSLen = 1 / Math.sqrt(sx * sx + sy * sy + sz * sz);
  const sunDot = Math.max(0, dx * sx * invSLen + dy * sy * invSLen + dz * sz * invSLen);

  const gx = -0.45;
  const gy = 0.08;
  const gz = -0.68;
  const invGLen = 1 / Math.sqrt(gx * gx + gy * gy + gz * gz);
  const goldLobe = Math.max(0, dx * gx * invGLen + dy * gy * invGLen + dz * gz * invGLen);

  const effY = lerp(dy, dy * 0.42 + 0.10, blur * 0.70);

  let r: number;
  let g: number;
  let b: number;

  if (isDark) {
    if (effY >= 0) {
      const midT = smoothstep(0.0, 0.34, effY);
      const topT = smoothstep(0.24, 0.85, effY);
      r = lerp(lerp(0.84, 0.11, midT), 0.025, topT);
      g = lerp(lerp(0.54, 0.12, midT), 0.045, topT);
      b = lerp(lerp(0.24, 0.28, midT), 0.17, topT);
    } else {
      const groundT = smoothstep(0.0, -0.52, effY);
      r = lerp(0.76, 0.14, groundT);
      g = lerp(0.48, 0.09, groundT);
      b = lerp(0.18, 0.12, groundT);
    }
    const keySpec = Math.pow(sunDot, lerp(34, 2.8, blur)) * lerp(1.05, 0.42, blur);
    const cityGlow = Math.pow(goldLobe, lerp(8, 2.0, blur)) * lerp(0.78, 0.36, blur);
    const horizonGold =
      Math.exp(-Math.pow((dy + 0.02) / lerp(0.18, 0.48, blur), 2)) * lerp(0.72, 0.34, blur);
    r += keySpec * 1.0 + cityGlow * 0.96 + horizonGold * 0.98;
    g += keySpec * 0.78 + cityGlow * 0.66 + horizonGold * 0.64;
    b += keySpec * 0.38 + cityGlow * 0.24 + horizonGold * 0.20;
  } else {
    // Crisp London Morning sky: deep cerulean top, clear azure mid, warm peach horizon (NOT washed-out white!)
    if (effY >= 0) {
      const midT = smoothstep(0.0, 0.26, effY);
      const topT = smoothstep(0.20, 0.88, effY);
      r = lerp(lerp(0.96, 0.38, midT), 0.12, topT);
      g = lerp(lerp(0.78, 0.68, midT), 0.38, topT);
      b = lerp(lerp(0.62, 0.94, midT), 0.84, topT);
    } else {
      const groundT = smoothstep(0.0, -0.52, effY);
      r = lerp(0.64, 0.18, groundT);
      g = lerp(0.66, 0.28, groundT);
      b = lerp(0.68, 0.42, groundT);
    }
    const sunSpec = Math.pow(sunDot, lerp(64, 3.0, blur)) * lerp(1.1, 0.32, blur);
    r += sunSpec * 1.0;
    g += sunSpec * 0.90;
    b += sunSpec * 0.72;
  }

  return [clamp01(r), clamp01(g), clamp01(b)];
}

function buildFallbackCubeUvBuffer(isDark: boolean): Uint8Array {
  if (isDark && cachedNightCubeUvBytes) return cachedNightCubeUvBytes;
  if (!isDark && cachedDayCubeUvBytes) return cachedDayCubeUvBytes;

  const FACE_SIZE = 16;
  const WIDTH = 3 * 7 * FACE_SIZE;
  const HEIGHT = 4 * FACE_SIZE;
  const data = new Uint8Array(WIDTH * HEIGHT * 4);

  const [ambR, ambG, ambB] = sampleFallbackSkyRadiance(0, 0.18, 0, 1.0, isDark);
  const ambR8 = Math.round(ambR * 255);
  const ambG8 = Math.round(ambG * 255);
  const ambB8 = Math.round(ambB * 255);
  for (let i = 0; i < WIDTH * HEIGHT; i++) {
    const o = i * 4;
    data[o] = ambR8;
    data[o + 1] = ambG8;
    data[o + 2] = ambB8;
    data[o + 3] = 255;
  }

  for (let filterInt = 0; filterInt < 7; filterInt++) {
    const blur = filterInt / 6;
    const colBaseX = filterInt * 3 * FACE_SIZE;
    for (let face = 0; face < 6; face++) {
      const faceCol = face % 3;
      const faceRow = face > 2 ? 1 : 0;
      const x0 = colBaseX + faceCol * FACE_SIZE;
      const y0 = faceRow * FACE_SIZE;
      for (let ly = 0; ly < FACE_SIZE; ly++) {
        const v = Math.max(-1, Math.min(1, ((ly - 1) / (FACE_SIZE - 2)) * 2 - 1));
        for (let lx = 0; lx < FACE_SIZE; lx++) {
          const u = Math.max(-1, Math.min(1, ((lx - 1) / (FACE_SIZE - 2)) * 2 - 1));
          let dx = 0, dy = 0, dz = 0;
          switch (face) {
            case 0: dx = 1; dy = v; dz = u; break;
            case 1: dx = -u; dy = 1; dz = -v; break;
            case 2: dx = -u; dy = v; dz = 1; break;
            case 3: dx = -1; dy = v; dz = -u; break;
            case 4: dx = -u; dy = -1; dz = v; break;
            default: dx = u; dy = v; dz = -1; break;
          }
          const invLen = 1 / Math.sqrt(dx * dx + dy * dy + dz * dz);
          const [r, g, b] = sampleFallbackSkyRadiance(dx * invLen, dy * invLen, dz * invLen, blur, isDark);
          const off = ((y0 + ly) * WIDTH + (x0 + lx)) * 4;
          data[off] = Math.round(r * 255);
          data[off + 1] = Math.round(g * 255);
          data[off + 2] = Math.round(b * 255);
          data[off + 3] = 255;
        }
      }
    }
  }

  if (isDark) cachedNightCubeUvBytes = data;
  else cachedDayCubeUvBytes = data;
  return data;
}

/**
 * Returns the cached offline GGX-prefiltered maxMip=6 CubeUV PMREM DataTexture when ready,
 * or synchronously builds an RGBA8 CubeUV fallback while asynchronously swapping in the
 * high-resolution offline `.cub` atlas. Zero runtime PMREMGenerator, zero HalfFloatType!
 */
export function buildProceduralEnvMap(
  _renderer: THREE.WebGLRenderer,
  isDark: boolean,
  mood?: LightingMood
): THREE.Texture {
  const targetMood: LightingMood = mood ?? (isDark ? 'night' : 'morning');
  const precomputed = getCachedPmremSync(targetMood);
  if (precomputed) return precomputed;

  const bytes = buildFallbackCubeUvBuffer(isDark);
  const tex = new THREE.DataTexture(bytes, 336, 64, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.mapping = THREE.CubeUVReflectionMapping;
  tex.colorSpace = THREE.LinearSRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Attaches our offline-precomputed maxMip=6 PMREM environment texture asynchronously to `scene.environment`
 * with immediate fallback so frame 1 is never blank and reflections upgrade to 64x64 mirror quality.
 */
export function attachPrecomputedEnvironment(
  scene: THREE.Scene,
  renderer: THREE.WebGLRenderer,
  mood: LightingMood
): { dispose: () => void } {
  let disposed = false;
  let fallbackTex: THREE.Texture | null = null;
  const cached = getCachedPmremSync(mood);
  if (cached) {
    scene.environment = cached;
  } else {
    fallbackTex = buildProceduralEnvMap(renderer, mood === 'night' || mood === 'dusk', mood);
    scene.environment = fallbackTex;
    loadPrecomputedPmrem(mood)
      .then((hiRes) => {
        if (!disposed) {
          scene.environment = hiRes;
          if (fallbackTex && fallbackTex !== hiRes) {
            fallbackTex.dispose();
            fallbackTex = null;
          }
        }
      })
      .catch(() => {});
  }
  return {
    dispose: () => {
      disposed = true;
      fallbackTex?.dispose();
      fallbackTex = null;
    },
  };
}

interface MoodPalette {
  top: THREE.Color;
  mid: THREE.Color;
  horizon: THREE.Color;
  ground: THREE.Color;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiIntensity: number;
  sunCol: THREE.Color;
  sunIntensity: number;
  sunPos: THREE.Vector3;
  fillCol: THREE.Color;
  fillIntensity: number;
  fogCol: THREE.Color;
  fogDensity: number;
  sunGlow: number;
  godRayOpacity: number;
  starOpacity: number;
  exposure: number;
}

const PALETTES: Record<LightingMood, MoodPalette> = {
  // Crisp London morning (16 deg sun elevation, rich blue sky + warm peach horizon, ZERO washed-out white!)
  morning: {
    top: new THREE.Color(0x145cb2),
    mid: new THREE.Color(0x58ace8),
    horizon: new THREE.Color(0xf6c99b),
    ground: new THREE.Color(0x4a6f8f),
    hemiSky: new THREE.Color(0xb8dcff),
    hemiGround: new THREE.Color(0x585042),
    hemiIntensity: 0.92,
    sunCol: new THREE.Color(0xffe7bd),
    sunIntensity: 2.05,
    sunPos: new THREE.Vector3(44, 17, 30), // ~18 deg morning elevation -> long cinematic shadows!
    fillCol: new THREE.Color(0x88c4f4),
    fillIntensity: 0.62,
    fogCol: new THREE.Color(0xaecce6),
    fogDensity: 0.0050,
    sunGlow: 0.34,
    godRayOpacity: 0.24,
    starOpacity: 0.0,
    exposure: 0.94,
  },
  // Warm Golden Afternoon
  afternoon: {
    top: new THREE.Color(0x1a68b8),
    mid: new THREE.Color(0x69b5e6),
    horizon: new THREE.Color(0xfbc77b),
    ground: new THREE.Color(0x526b82),
    hemiSky: new THREE.Color(0xd0e6ff),
    hemiGround: new THREE.Color(0x69543d),
    hemiIntensity: 0.96,
    sunCol: new THREE.Color(0xffdba0),
    sunIntensity: 2.15,
    sunPos: new THREE.Vector3(34, 28, -16),
    fillCol: new THREE.Color(0xffcb80),
    fillIntensity: 0.72,
    fogCol: new THREE.Color(0xc2d5e4),
    fogDensity: 0.0048,
    sunGlow: 0.38,
    godRayOpacity: 0.28,
    starOpacity: 0.0,
    exposure: 0.98,
  },
  // Dramatic London Dusk / Sunset
  dusk: {
    top: new THREE.Color(0x131d4a),
    mid: new THREE.Color(0x4b2f64),
    horizon: new THREE.Color(0xe87b54),
    ground: new THREE.Color(0x1b172b),
    hemiSky: new THREE.Color(0x6f548c),
    hemiGround: new THREE.Color(0x45261c),
    hemiIntensity: 0.88,
    sunCol: new THREE.Color(0xff9c5b),
    sunIntensity: 1.75,
    sunPos: new THREE.Vector3(-42, 11, -34),
    fillCol: new THREE.Color(0xf59e0b),
    fillIntensity: 0.95,
    fogCol: new THREE.Color(0x3a2a4d),
    fogDensity: 0.0062,
    sunGlow: 0.44,
    godRayOpacity: 0.22,
    starOpacity: 0.32,
    exposure: 1.06,
  },
  // Signature CampusLine Night: Deep Indigo #0B1230 + Subtle Violet Horizon + Champagne-Gold Accents!
  night: {
    top: new THREE.Color(0x060b1f),
    mid: new THREE.Color(0x0b1230),
    horizon: new THREE.Color(0x312142),
    ground: new THREE.Color(0x050918),
    hemiSky: new THREE.Color(0x2a4582),
    hemiGround: new THREE.Color(0x3c2512),
    hemiIntensity: 0.92,
    sunCol: new THREE.Color(0xffd78a),
    sunIntensity: 1.68,
    sunPos: new THREE.Vector3(18, 28, 24),
    fillCol: new THREE.Color(0xf59e0b),
    fillIntensity: 1.42,
    fogCol: new THREE.Color(0x0e183a),
    fogDensity: 0.0068,
    sunGlow: 0.0,
    godRayOpacity: 0.0,
    starOpacity: 0.90,
    exposure: 1.14,
  },
};

function moodFromHour(hour: number): LightingMood {
  const h = ((hour % 24) + 24) % 24;
  if (h >= 6 && h < 12) return 'morning';
  if (h >= 12 && h < 17) return 'afternoon';
  if (h >= 17 && h < 20.5) return 'dusk';
  return 'night';
}

function nightMixFromHour(hour: number): number {
  const h = ((hour % 24) + 24) % 24;
  if (h >= 8 && h <= 16.5) return 0.0;
  if (h >= 20.5 || h <= 5.0) return 1.0;
  if (h > 16.5 && h < 20.5) return smoothstep(16.5, 20.5, h);
  return 1.0 - smoothstep(5.0, 8.0, h);
}

/**
 * Installs CampusLine's atmospheric Day/Night & 24-Hour Time-Travel lighting rig:
 * - Offline GGX-prefiltered maxMip=6 CubeUV PMREM reflections (zero runtime PMREMGenerator)
 * - Rich sRGB sky dome with Morning peach horizon / Night #0B1230 indigo + violet horizon
 * - Lightweight additive God-Ray sunbeam shafts in Morning/Afternoon/Dusk
 * - Twinkling Night starfield
 * - Independent directional shadow map resolution (1024 HIGH / 2048 ULTRA) & PCF softness
 */
export function createDayNightRig(
  scene: THREE.Scene,
  renderer: THREE.WebGLRenderer,
  isDark: boolean,
  enableShadows: boolean,
  skyRadius = 210,
  graphicsConfig?: GraphicsProfileConfig
): DayNightLightRig {
  let nightMix = isDark ? 1.0 : 0.0;
  let targetNightMix = nightMix;
  let activeMood: LightingMood = isDark ? 'night' : 'morning';
  let customHour: number | null = null;
  let disposed = false;

  const initPal = PALETTES[activeMood];

  const skyGeo = new THREE.SphereGeometry(skyRadius, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uTopColor: { value: initPal.top.clone() },
      uMidColor: { value: initPal.mid.clone() },
      uHorizonColor: { value: initPal.horizon.clone() },
      uGroundColor: { value: initPal.ground.clone() },
      uSunDir: { value: initPal.sunPos.clone().normalize() },
      uSunGlow: { value: initPal.sunGlow },
    },
    vertexShader: `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uTopColor;
      uniform vec3 uMidColor;
      uniform vec3 uHorizonColor;
      uniform vec3 uGroundColor;
      uniform vec3 uSunDir;
      uniform float uSunGlow;
      varying vec3 vWorldPos;
      void main() {
        vec3 dir = normalize(vWorldPos);
        float h = dir.y;
        vec3 col;
        if (h >= 0.0) {
          vec3 lowMix = mix(uHorizonColor, uMidColor, smoothstep(0.0, 0.25, h));
          col = mix(lowMix, uTopColor, smoothstep(0.20, 0.85, h));
        } else {
          col = mix(uHorizonColor, uGroundColor, smoothstep(0.0, -0.35, h));
        }
        // Controlled atmospheric solar aureole (zero white washout!)
        float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
        col += vec3(1.0, 0.84, 0.56) * (pow(sunDot, 18.0) * uSunGlow + pow(sunDot, 180.0) * uSunGlow * 1.45);
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  skyMesh.frustumCulled = false;
  scene.add(skyMesh);

  // Subtle Morning/Afternoon solar halo sprite
  const sunHalo = createBloomHaloSprite({
    color: 0xffd794,
    scale: 26,
    opacity: isDark ? 0.0 : 0.36,
  });
  sunHalo.position.copy(initPal.sunPos).normalize().multiplyScalar(115);
  sunHalo.visible = !isDark;
  scene.add(sunHalo);

  // Lightweight Volumetric-Look Additive God Ray Light Shafts (zero raymarching cost!)
  const godRays = new THREE.Group();
  const rayMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uColor: { value: new THREE.Color(0xffe1a8) },
      uOpacity: { value: initPal.godRayOpacity },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying vec2 vUv;
      void main() {
        float beam = sin(vUv.x * 3.14159265);
        float streaks = 0.65 + 0.35 * sin(vUv.x * 22.0) * sin(vUv.x * 9.0 + 1.2);
        float fadeY = smoothstep(0.0, 0.35, vUv.y) * (1.0 - smoothstep(0.65, 1.0, vUv.y));
        float a = pow(beam, 2.2) * fadeY * streaks * uOpacity;
        gl_FragColor = vec4(uColor * a, a);
      }
    `,
  });
  const rayGeo = new THREE.PlaneGeometry(24, 68);
  for (let i = 0; i < 3; i++) {
    const beam = new THREE.Mesh(rayGeo, rayMat);
    beam.position.set(16 + i * 11, 22 - i * 2, -26 - i * 14);
    beam.rotation.z = 0.42 + i * 0.08;
    beam.rotation.y = -0.35 + i * 0.14;
    godRays.add(beam);
  }
  godRays.visible = !isDark;
  scene.add(godRays);

  // Twinkling Night Starfield
  const starCount = 320;
  const starPositions = new Float32Array(starCount * 3);
  for (let i = 0; i < starCount; i++) {
    const theta = ((i * 2.399963) % (Math.PI * 2));
    const phi = Math.acos(1 - ((i + 0.5) / starCount) * 0.72);
    const r = skyRadius * 0.90;
    starPositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    starPositions[i * 3 + 1] = Math.max(8, r * Math.cos(phi));
    starPositions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
  const starMat = new THREE.PointsMaterial({
    color: 0xfff5d6,
    size: 1.05,
    transparent: true,
    opacity: initPal.starOpacity,
    depthWrite: false,
  });
  const starsPoints = new THREE.Points(starGeo, starMat);
  starsPoints.visible = initPal.starOpacity > 0.05;
  scene.add(starsPoints);

  const hemi = new THREE.HemisphereLight(
    initPal.hemiSky.clone(),
    initPal.hemiGround.clone(),
    initPal.hemiIntensity
  );
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(initPal.sunCol.clone(), initPal.sunIntensity);
  sun.position.copy(initPal.sunPos);
  const configureSunShadow = (cfg?: GraphicsProfileConfig) => {
    const allow = Boolean(enableShadows && renderer.shadowMap.enabled && (cfg ? cfg.enableRealtimeShadows : true));
    sun.castShadow = allow;
    if (allow) {
      const sz = cfg ? cfg.shadowMapSize : 1024;
      if (sun.shadow.mapSize.width !== sz) {
        sun.shadow.mapSize.set(sz, sz);
        sun.shadow.map?.dispose();
        sun.shadow.map = null;
      }
      sun.shadow.radius = cfg ? cfg.shadowPcfRadius : 2.2;
      sun.shadow.camera.near = 2;
      sun.shadow.camera.far = 140;
      sun.shadow.camera.left = -38;
      sun.shadow.camera.right = 38;
      sun.shadow.camera.top = 34;
      sun.shadow.camera.bottom = -24;
      sun.shadow.bias = -0.00045;
      sun.shadow.normalBias = 0.025;
    }
  };
  configureSunShadow(graphicsConfig);
  scene.add(sun);

  const fill = new THREE.DirectionalLight(initPal.fillCol.clone(), initPal.fillIntensity);
  fill.position.set(-24, 14, -20);
  scene.add(fill);

  scene.fog = new THREE.FogExp2(initPal.fogCol.getHex(), initPal.fogDensity);
  renderer.toneMappingExposure = initPal.exposure;

  let envHandle = attachPrecomputedEnvironment(scene, renderer, activeMood);
  const swapEnvMood = (mood: LightingMood, ren: THREE.WebGLRenderer) => {
    if (disposed || mood === activeMood) return;
    activeMood = mood;
    envHandle.dispose();
    envHandle = attachPrecomputedEnvironment(scene, ren, mood);
  };

  const applyBlendedPalette = (
    pA: MoodPalette,
    pB: MoodPalette,
    t: number,
    ren: THREE.WebGLRenderer,
    sunOverride?: THREE.Vector3
  ) => {
    skyMat.uniforms.uTopColor.value.copy(pA.top).lerp(pB.top, t);
    skyMat.uniforms.uMidColor.value.copy(pA.mid).lerp(pB.mid, t);
    skyMat.uniforms.uHorizonColor.value.copy(pA.horizon).lerp(pB.horizon, t);
    skyMat.uniforms.uGroundColor.value.copy(pA.ground).lerp(pB.ground, t);
    skyMat.uniforms.uSunGlow.value = lerp(pA.sunGlow, pB.sunGlow, t);

    const curSunPos = sunOverride ? sunOverride : pA.sunPos.clone().lerp(pB.sunPos, t);
    sun.position.copy(curSunPos);
    skyMat.uniforms.uSunDir.value.copy(curSunPos).normalize();
    sunHalo.position.copy(curSunPos).normalize().multiplyScalar(115);

    const haloOp = lerp(pA.sunGlow, pB.sunGlow, t) * 1.1;
    sunHalo.visible = haloOp > 0.03;
    (sunHalo.material as THREE.SpriteMaterial).opacity = haloOp;

    const rayOp = lerp(pA.godRayOpacity, pB.godRayOpacity, t);
    godRays.visible = rayOp > 0.02;
    rayMat.uniforms.uOpacity.value = rayOp;

    const starOp = lerp(pA.starOpacity, pB.starOpacity, t);
    starsPoints.visible = starOp > 0.04;
    starMat.opacity = starOp;

    hemi.color.copy(pA.hemiSky).lerp(pB.hemiSky, t);
    hemi.groundColor.copy(pA.hemiGround).lerp(pB.hemiGround, t);
    hemi.intensity = lerp(pA.hemiIntensity, pB.hemiIntensity, t);

    sun.color.copy(pA.sunCol).lerp(pB.sunCol, t);
    sun.intensity = lerp(pA.sunIntensity, pB.sunIntensity, t);

    fill.color.copy(pA.fillCol).lerp(pB.fillCol, t);
    fill.intensity = lerp(pA.fillIntensity, pB.fillIntensity, t);

    if (scene.fog instanceof THREE.FogExp2) {
      scene.fog.color.copy(pA.fogCol).lerp(pB.fogCol, t);
      scene.fog.density = lerp(pA.fogDensity, pB.fogDensity, t);
    }
    ren.toneMappingExposure = lerp(pA.exposure, pB.exposure, t);
  };

  const applyHour = (hour: number, ren: THREE.WebGLRenderer) => {
    const h = ((hour % 24) + 24) % 24;
    nightMix = nightMixFromHour(h);
    targetNightMix = nightMix;

    // Continuous orbital sun arc across London sky (6:00 East -> 13:00 High South -> 19:30 West -> Night Moon)
    const dayArc = clamp01((h - 5.5) / 14.5);
    const sunAngle = dayArc * Math.PI;
    const sunOverride =
      h >= 5.5 && h <= 20.0
        ? new THREE.Vector3(Math.cos(sunAngle) * 52, Math.max(7, Math.sin(sunAngle) * 44), 28 - dayArc * 52)
        : PALETTES.night.sunPos.clone();

    if (h >= 6 && h < 13) {
      applyBlendedPalette(PALETTES.morning, PALETTES.afternoon, (h - 6) / 7, ren, sunOverride);
    } else if (h >= 13 && h < 18.5) {
      applyBlendedPalette(PALETTES.afternoon, PALETTES.dusk, (h - 13) / 5.5, ren, sunOverride);
    } else if (h >= 18.5 && h < 21.5) {
      applyBlendedPalette(PALETTES.dusk, PALETTES.night, (h - 18.5) / 3.0, ren, sunOverride);
    } else if (h >= 4.5 && h < 6) {
      applyBlendedPalette(PALETTES.night, PALETTES.morning, (h - 4.5) / 1.5, ren, sunOverride);
    } else {
      applyBlendedPalette(PALETTES.night, PALETTES.night, 0, ren, sunOverride);
    }
    swapEnvMood(moodFromHour(h), ren);
  };

  const updateTheme = (dark: boolean, ren: THREE.WebGLRenderer) => {
    customHour = null;
    targetNightMix = dark ? 1.0 : 0.0;
    swapEnvMood(dark ? 'night' : 'morning', ren);
    nightMix = lerp(nightMix, targetNightMix, 0.38);
    applyBlendedPalette(PALETTES.morning, PALETTES.night, nightMix, ren);
  };

  const setTimeOfDay = (hour: number | null, ren: THREE.WebGLRenderer) => {
    customHour = hour;
    if (hour !== null) {
      applyHour(hour, ren);
    } else {
      updateTheme(targetNightMix > 0.5, ren);
    }
  };

  const tick = (dt: number, ren: THREE.WebGLRenderer): number => {
    if (customHour === null && Math.abs(targetNightMix - nightMix) > 0.002) {
      nightMix += (targetNightMix - nightMix) * Math.min(1, dt * 4.5);
      if (Math.abs(targetNightMix - nightMix) <= 0.002) {
        nightMix = targetNightMix;
      }
      applyBlendedPalette(PALETTES.morning, PALETTES.night, nightMix, ren);
    }
    return nightMix;
  };

  const dispose = () => {
    disposed = true;
    envHandle.dispose();
    skyGeo.dispose();
    skyMat.dispose();
    rayGeo.dispose();
    rayMat.dispose();
    starGeo.dispose();
    starMat.dispose();
    (sunHalo.material as THREE.SpriteMaterial).dispose();
  };

  return {
    hemi,
    sun,
    fill,
    skyMesh,
    starsPoints,
    sunHalo,
    godRays,
    getNightMix: () => nightMix,
    getMood: () => activeMood,
    setTimeOfDay,
    applyGraphicsConfig: (cfg, ren) => configureSunShadow(cfg),
    tick,
    updateTheme,
    dispose,
  };
}
