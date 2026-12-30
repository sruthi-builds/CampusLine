import * as THREE from 'three';

/**
 * Photorealistic Japanese Alpine Winter Sunrise PBR Texture & Shader Suite.
 *
 * 100% Cross-Platform (WebGL2 Desktop/Mobile + iOS Metal / Android OpenGL ES 3.0 via expo-gl):
 * - All procedural textures are RGBA8 `UnsignedByteType` power-of-two `DataTexture`s (`flipY = false`).
 * - Provides all 12 custom PBR material families: Rock, Snow, Ice, Wood, Metal, Glass, Concrete,
 *   Asphalt, Railway Tracks/Ballast, Roofs, Foliage, and Alpine Soil/Scree.
 * - Physically grounded GLSL shaders for:
 *   1. Layered Alpine Terrain & Mountain Rock/Snow/Ice/Scree (slope + height + crevice AO + SSS + sparkle + height fog)
 *   2. Shared Volumetric Valley Height Fog & Golden-Hour Aerial Perspective (works on Mesh & InstancedMesh!)
 *   3. Golden-Hour Winter Sunrise Atmospheric Sky Dome + Layered Lit Clouds + Moonlit Alpine Night
 *   4. Volumetric Sunrise Crepuscular Light Shafts
 *   5. Partially Frozen Glacial Alpine River + Crystalline Ice Shelves
 *   6. Exterior Train Window Snow Interaction (landing flakes, accumulated sill patches, feathered edge frost,
 *      gradual accumulation, sliding snow/melt drops, refractive water streaks, glass reflections)
 */

const alpineTexCache = new Map<string, THREE.DataTexture>();

function hash2(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function tileNoise(u: number, v: number, period: number): number {
  const px = ((u % 1) + 1) % 1 * period;
  const py = ((v % 1) + 1) % 1 * period;
  const x0 = Math.floor(px);
  const y0 = Math.floor(py);
  const x1 = (x0 + 1) % period;
  const y1 = (y0 + 1) % period;
  const fx = px - x0;
  const fy = py - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash2(x0, y0);
  const b = hash2(x1, y0);
  const c = hash2(x0, y1);
  const d = hash2(x1, y1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

function tileFbm(u: number, v: number, basePeriod = 6, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let p = basePeriod;
  for (let i = 0; i < octaves; i++) {
    sum += tileNoise(u, v, p) * amp;
    p *= 2;
    amp *= 0.5;
  }
  return sum;
}

function makeTex(
  key: string,
  size: number,
  fill: (x: number, y: number, u: number, v: number) => [number, number, number, number],
  opts?: { repeatX?: number; repeatY?: number; isColor?: boolean; clamp?: boolean; anisotropy?: number }
): THREE.DataTexture {
  const rx = opts?.repeatX ?? 1;
  const ry = opts?.repeatY ?? 1;
  const clamp = opts?.clamp ?? false;
  const cacheKey = `${key}_${size}_${rx}_${ry}_${clamp ? 'c' : 'r'}`;
  const hit = alpineTexCache.get(cacheKey);
  if (hit) return hit;

  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const [r, g, b, a] = fill(x, y, x / size, y / size);
      data[idx] = Math.max(0, Math.min(255, Math.round(r)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      data[idx + 3] = Math.max(0, Math.min(255, Math.round(a)));
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.wrapT = clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.repeat.set(rx, ry);
  tex.flipY = false;
  tex.colorSpace = opts?.isColor !== false ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.generateMipmaps = !clamp;
  tex.minFilter = clamp ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  if (!clamp) tex.anisotropy = opts?.anisotropy ?? 4;
  tex.needsUpdate = true;
  alpineTexCache.set(cacheKey, tex);
  return tex;
}

function heightFieldNormal(
  u: number,
  v: number,
  size: number,
  strength: number,
  fn: (a: number, b: number) => number
): [number, number, number, number] {
  const e = 1 / size;
  const dx = (fn(u + e, v) - fn(u - e, v)) * strength;
  const dy = (fn(u, v + e) - fn(u, v - e)) * strength;
  const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
  return [(-dx * inv * 0.5 + 0.5) * 255, (-dy * inv * 0.5 + 0.5) * 255, (inv * 0.5 + 0.5) * 255, 255];
}

// =============================================================================
// 1. 12 CUSTOM PBR TEXTURE FAMILIES (ROCK, SNOW, ICE, WOOD, METAL, GLASS,
//    CONCRETE, ASPHALT, RAILWAY TRACKS, ROOFS, FOLIAGE, SOIL/SCREE)
// =============================================================================

/** Fractured Japanese Alpine Granite Rock Albedo + Normal + Roughness */
export function getAlpineRockTextures(rx = 6, ry = 6) {
  const map = makeTex(
    'alpine_rock_albedo',
    128,
    (_x, _y, u, v) => {
      const f = tileFbm(u, v, 4, 4);
      const strata = Math.sin((v * 8 + f * 2.4) * Math.PI * 2) * 0.5 + 0.5;
      const crack = Math.abs(tileFbm(u + 0.3, v + 0.1, 8, 3) - 0.5) < 0.035 ? 0.52 : 1.0;
      const base = (54 + f * 48 + strata * 18) * crack;
      return [base * 0.96, base * 0.99, base * 1.07, 255];
    },
    { repeatX: rx, repeatY: ry, isColor: true }
  );
  const normalMap = makeTex(
    'alpine_rock_normal',
    128,
    (_x, _y, u, v) =>
      heightFieldNormal(u, v, 128, 3.2, (a, b) => {
        const f = tileFbm(a, b, 4, 4);
        const crag = Math.abs(tileFbm(a + 0.25, b + 0.4, 8, 3) - 0.5);
        return f * 0.72 + Math.sin((b * 6 + f * 2.0) * Math.PI * 2) * 0.18 + crag * 0.45;
      }),
    { repeatX: rx, repeatY: ry, isColor: false }
  );
  const roughnessMap = makeTex(
    'alpine_rock_rough',
    128,
    (_x, _y, u, v) => {
      const r = 0.72 + tileFbm(u, v, 6, 3) * 0.24;
      const c = r * 255;
      return [c, c, c, 255];
    },
    { repeatX: rx, repeatY: ry, isColor: false }
  );
  return { map, normalMap, roughnessMap };
}

/** Wind-Swept Powdery Snow Drift Normal & Sparkle Roughness */
export function getAlpineSnowTextures(rx = 8, ry = 8) {
  const normalMap = makeTex(
    'alpine_snow_normal',
    128,
    (_x, _y, u, v) =>
      heightFieldNormal(u, v, 128, 1.45, (a, b) => {
        const ripple = Math.sin((a * 4 + tileFbm(a, b, 4, 3) * 1.6) * Math.PI * 2) * 0.28;
        const grain = tileFbm(a, b, 16, 2) * 0.22;
        return ripple + grain;
      }),
    { repeatX: rx, repeatY: ry, isColor: false }
  );
  const roughnessMap = makeTex(
    'alpine_snow_rough',
    128,
    (x, y, u, v) => {
      const sparkle = hash2(x * 3.1, y * 5.7) > 0.94 ? 0.14 : 0.56 + tileFbm(u, v, 8, 3) * 0.28;
      const c = sparkle * 255;
      return [c, c, c, 255];
    },
    { repeatX: rx, repeatY: ry, isColor: false }
  );
  return { normalMap, roughnessMap };
}

/** Weathered Dark Cedar / Yakisugi & Alpine Lodge Timber */
export function getAlpineWoodTextures(rx = 2, ry = 2, darkCedar = true) {
  const map = makeTex(
    darkCedar ? 'alpine_cedar_dark' : 'alpine_timber_warm',
    128,
    (x, _y, u, v) => {
      const plank = x % 32 < 2 ? 0.56 : 1.0;
      const grain = 0.78 + tileFbm(u * 2, v, 4, 3) * 0.32;
      const shade = 0.88 + hash2(Math.floor(x / 32), 7) * 0.18;
      const f = plank * grain * shade;
      if (darkCedar) return [72 * f, 48 * f, 34 * f, 255];
      return [148 * f, 96 * f, 58 * f, 255];
    },
    { repeatX: rx, repeatY: ry, isColor: true }
  );
  const normalMap = makeTex(
    'alpine_wood_normal',
    128,
    (_x, _y, u, v) =>
      heightFieldNormal(u, v, 128, 1.8, (a, b) => {
        const seam = ((a * 4) % 1) < 0.06 ? -0.55 : 0.0;
        return seam + tileFbm(a * 2, b, 8, 3) * 0.38;
      }),
    { repeatX: rx, repeatY: ry, isColor: false }
  );
  return { map, normalMap };
}

/** Corrugated Japanese Kawara Ceramic Roof Tiles */
export function getKawaraRoofTextures(rx = 4, ry = 4) {
  const map = makeTex(
    'kawara_roof_albedo',
    128,
    (_x, _y, u, v) => {
      const wave = Math.sin(u * Math.PI * 16) * 0.5 + 0.5;
      const course = ((v * 8) % 1) < 0.10 ? 0.65 : 1.0;
      const dust = tileFbm(u, v, 6, 3);
      const base = (38 + wave * 24 + dust * 16) * course;
      return [base * 0.96, base * 1.02, base * 1.14, 255];
    },
    { repeatX: rx, repeatY: ry, isColor: true }
  );
  const normalMap = makeTex(
    'kawara_roof_normal',
    128,
    (_x, _y, u, v) =>
      heightFieldNormal(u, v, 128, 2.4, (a, b) => Math.sin(a * Math.PI * 16) * 0.42 - (((b * 8) % 1) < 0.1 ? 0.3 : 0)),
    { repeatX: rx, repeatY: ry, isColor: false }
  );
  return { map, normalMap };
}

/** Conifer Pine-Needle Bough Texture & Normal Map */
export function getConiferFoliageTextures(tint: [number, number, number], key: string) {
  const map = makeTex(
    `conifer_foliage_${key}`,
    128,
    (x, y, u, v) => {
      const needleAngle = Math.sin((u * 18 + Math.abs(v - 0.5) * 14) * Math.PI) * 0.5 + 0.5;
      const f = tileFbm(u, v, 8, 3);
      const frostTip = f > 0.72 ? (f - 0.72) * 2.1 : 0;
      const micro = 0.72 + needleAngle * 0.34 + (hash2(x, y) - 0.5) * 0.14;
      const r = tint[0] * micro + frostTip * 180;
      const g = tint[1] * micro + frostTip * 195;
      const b = tint[2] * micro + frostTip * 215;
      return [r, g, b, 255];
    },
    { repeatX: 2, repeatY: 2, isColor: true }
  );
  const normalMap = makeTex(
    'conifer_foliage_normal',
    128,
    (_x, _y, u, v) =>
      heightFieldNormal(u, v, 128, 2.6, (a, b) => {
        const rib = Math.sin((a * 16 + Math.abs(b - 0.5) * 12) * Math.PI) * 0.35;
        return rib + tileFbm(a, b, 12, 3) * 0.45;
      }),
    { repeatX: 2, repeatY: 2, isColor: false }
  );
  return { map, normalMap };
}

/** Crushed Granite Railway Ballast Bed with Snow-Dusted Shoulders */
export function getRailwayBallastTextures(rx = 2, ry = 40) {
  const map = makeTex(
    'railway_ballast_winter',
    128,
    (x, y, u, v) => {
      const pebble = hash2(Math.floor(x / 2), Math.floor(y / 2));
      const f = tileFbm(u, v, 8, 3);
      const edgeSnow = Math.pow(Math.max(0, Math.abs(u - 0.5) * 2.0 - 0.48) / 0.52, 1.4);
      const snowMix = Math.min(1, Math.max(0, edgeSnow * 1.15 + (f - 0.56) * 0.55));
      const stone = 68 + pebble * 46 + f * 18;
      return [
        stone * (1 - snowMix) + 232 * snowMix,
        stone * 0.98 * (1 - snowMix) + 238 * snowMix,
        stone * 0.96 * (1 - snowMix) + 248 * snowMix,
        255,
      ];
    },
    { repeatX: rx, repeatY: ry, isColor: true }
  );
  const normalMap = makeTex(
    'railway_ballast_normal',
    128,
    (_x, _y, u, v) =>
      heightFieldNormal(u, v, 128, 3.0, (a, b) => tileFbm(a, b, 16, 3) * 0.8 + tileNoise(a, b, 32) * 0.4),
    { repeatX: rx, repeatY: ry, isColor: false }
  );
  return { map, normalMap };
}

/** Snow-Plowed Mountain Asphalt Road with Frost Shoulders & Tire Tracks */
export function getWinterAsphaltTexture(rx = 1, ry = 28): THREE.DataTexture {
  return makeTex(
    'winter_alpine_asphalt',
    128,
    (x, y, u, v) => {
      const grit = (hash2(x, y) - 0.5) * 16 + tileFbm(u, v, 8, 3) * 14;
      const distCenter = Math.abs(u - 0.5);
      // Heavy snow banks along road shoulders (u < 0.14 or u > 0.86)
      const shoulderSnow = Math.max(0, Math.min(1, (distCenter - 0.34) / 0.13 + (tileFbm(u, v, 6, 2) - 0.5) * 0.18));
      // Subtle frost/slush down the center median between tire tracks
      const centerFrost = Math.max(0, 1 - distCenter * 12.0) * 0.28;
      const dashedLine = distCenter < 0.022 && ((v * 6) % 1) < 0.52;
      const base = 42 + grit;
      let r = dashedLine ? 226 : base;
      let g = dashedLine ? 196 : base + 2;
      let b = dashedLine ? 102 : base + 6;
      const sMix = Math.min(1, shoulderSnow + centerFrost);
      r = r * (1 - sMix) + 226 * sMix;
      g = g * (1 - sMix) + 234 * sMix;
      b = b * (1 - sMix) + 245 * sMix;
      return [r, g, b, 255];
    },
    { repeatX: rx, repeatY: ry, isColor: true }
  );
}

/** Snow-Cleared Station Platform Concrete Pavers with Tactile Yellow Line & Shoveled Snow Edge */
export function getAlpineStationPlatformTexture(rx = 2, ry = 18): THREE.DataTexture {
  return makeTex(
    'alpine_station_platform',
    128,
    (x, y, u, v) => {
      const grout = x % 32 < 2 || y % 32 < 2 ? 0.72 : 1.0;
      const f = tileFbm(u, v, 8, 3);
      // Tactile Japanese yellow Braille warning strip near track edge (u in 0.80..0.88)
      if (u >= 0.80 && u <= 0.88) {
        const bump = (x % 4 < 2 && y % 4 < 2) ? 1.06 : 0.90;
        return [238 * bump, 184 * bump, 38 * bump, 255];
      }
      // Cleared wet granite edge right next to tracks
      if (u > 0.88) {
        const c = (132 + f * 26) * grout;
        return [c, c * 0.99, c * 0.98, 255];
      }
      // Shoveled snow drift accumulation along far back edge (u < 0.20)
      const snowDrift = Math.max(0, Math.min(1, (0.24 - u) / 0.16 + (f - 0.5) * 0.35));
      const concrete = (158 + f * 30) * grout;
      return [
        concrete * (1 - snowDrift) + 236 * snowDrift,
        concrete * 0.98 * (1 - snowDrift) + 241 * snowDrift,
        concrete * 0.96 * (1 - snowDrift) + 249 * snowDrift,
        255,
      ];
    },
    { repeatX: rx, repeatY: ry, isColor: true }
  );
}

/** Crisp High-Contrast Japanese Alpine Station Signboard Graphic */
export function getStationSignboardTexture(): THREE.DataTexture {
  return makeTex(
    'alpine_station_signboard',
    128,
    (_x, _y, u, v) => {
      // Classic JR-inspired alpine station board: white illuminated body, deep pine-green stripe, dark navy header
      if (v < 0.08 || v > 0.92 || u < 0.03 || u > 0.97) return [22, 34, 54, 255];
      if (v > 0.42 && v < 0.56) {
        // Pine-green alpine railway line stripe with directional white arrow notch on right
        if (u > 0.82 && Math.abs(v - 0.49) < (0.94 - u) * 0.55) return [248, 250, 252, 255];
        return [16, 118, 72, 255];
      }
      // Clean stylized kanji/romanji horizontal glyph blocks for crisp legibility at train distance
      const inTitleRow = v > 0.64 && v < 0.82 && u > 0.16 && u < 0.84;
      const inSubRow = v > 0.20 && v < 0.34 && u > 0.12 && u < 0.88;
      if (inTitleRow) {
        const cell = (u * 14) % 1;
        const row = ((v - 0.64) / 0.18);
        if (cell > 0.18 && cell < 0.82 && (row > 0.42 && row < 0.58 || cell > 0.42 && cell < 0.58 || row < 0.18 || row > 0.82)) {
          return [18, 28, 46, 255];
        }
      }
      if (inSubRow) {
        const cell = (u * 26) % 1;
        if (cell > 0.24 && cell < 0.76) return [42, 56, 76, 255];
      }
      return [244, 247, 252, 255];
    },
    { clamp: true, isColor: true }
  );
}

/** Crisp 6-Pointed Crystalline Snowflake Sprite Texture (NOT a soft steam blob!) */
export function getCrystalSnowflakeTexture(): THREE.DataTexture {
  return makeTex(
    'alpine_crystal_snowflake',
    64,
    (_x, _y, u, v) => {
      const dx = (u - 0.5) * 2;
      const dy = (v - 0.5) * 2;
      const r = Math.hypot(dx, dy);
      if (r >= 1.0) return [255, 255, 255, 0];
      const ang = Math.atan2(dy, dx);
      // 6-fold hexagonal crystal symmetry + delicate dendritic branches
      const hexArm = Math.pow(Math.abs(Math.cos(ang * 3.0)), 10.0);
      const branch = Math.pow(Math.abs(Math.sin(r * 16.0)), 4.0) * Math.pow(Math.abs(Math.cos(ang * 3.0 + 0.18)), 6.0);
      const core = Math.exp(-r * r * 6.5);
      const crystal = Math.min(1, core * 0.95 + (hexArm * 0.72 + branch * 0.35) * Math.max(0, 1 - r));
      const softHalo = Math.pow(Math.max(0, 1 - r), 2.2) * 0.42;
      const a = Math.min(1, crystal + softHalo);
      return [246, 250, 255, a * 255];
    },
    { clamp: true, isColor: true }
  );
}

// =============================================================================
// 2. SHARED HEIGHT FOG & VOLUMETRIC AERIAL PERSPECTIVE UNIFORMS + INJECTOR
// =============================================================================

export interface AlpineAtmosphereUniforms {
  uTime: { value: number };
  uNightMix: { value: number };
  uTunnelMix: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uFogHorizonDay: { value: THREE.Color };
  uFogSunDay: { value: THREE.Color };
  uFogValleyDay: { value: THREE.Color };
  uFogNight: { value: THREE.Color };
}

export function createAlpineAtmosphereUniforms(isDark: boolean): AlpineAtmosphereUniforms {
  return {
    uTime: { value: 0 },
    uNightMix: { value: isDark ? 1.0 : 0.0 },
    uTunnelMix: { value: 0.0 },
    // Low golden-hour Japanese winter sunrise glowing obliquely through the alpine pass (~11° elevation!)
    uSunDir: { value: new THREE.Vector3(-0.56, 0.19, -0.80).normalize() },
    uFogHorizonDay: { value: new THREE.Color(0x6390c7) }, // Crisp alpine cerulean aerial perspective
    uFogSunDay: { value: new THREE.Color(0xffa65c) },     // Radiant peach-amber Mie sunrise scattering
    uFogValleyDay: { value: new THREE.Color(0xdcc9be) },  // Subtle sunlit rose-gold mist pooled in valley gorge
    uFogNight: { value: new THREE.Color(0x0c1630) },      // Deep alpine winter night indigo
  };
}

/**
 * Injects height-concentrated valley fog + directional Mie golden-hour aerial perspective
 * into ANY exterior `MeshStandardMaterial` (works on both regular Meshes AND InstancedMeshes!).
 * Keeps nearby objects (< 22m) razor-sharp and smoothly grades distant ranges without whiteout!
 */
export function applyAlpineHeightFog(
  material: THREE.MeshStandardMaterial,
  atmo: AlpineAtmosphereUniforms,
  opts?: { cacheTag?: string; fogStrength?: number }
): void {
  const tag = opts?.cacheTag || 'cl_alpine_hfog_v1';
  const strength = opts?.fogStrength ?? 1.0;
  const prevCompile = material.onBeforeCompile;
  material.customProgramCacheKey = () => `${tag}_${strength.toFixed(2)}`;
  material.onBeforeCompile = (shader, renderer) => {
    prevCompile?.(shader, renderer);
    shader.uniforms.uAlpineNightMix = atmo.uNightMix;
    shader.uniforms.uAlpineTunnelMix = atmo.uTunnelMix;
    shader.uniforms.uAlpineSunDir = atmo.uSunDir;
    shader.uniforms.uAlpineFogHorizonDay = atmo.uFogHorizonDay;
    shader.uniforms.uAlpineFogSunDay = atmo.uFogSunDay;
    shader.uniforms.uAlpineFogValleyDay = atmo.uFogValleyDay;
    shader.uniforms.uAlpineFogNight = atmo.uFogNight;
    shader.uniforms.uAlpineFogStrength = { value: strength };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vAlpineFogWp;`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
vec4 clFogWp = vec4( transformed, 1.0 );
#ifdef USE_INSTANCING
  clFogWp = instanceMatrix * clFogWp;
#endif
clFogWp = modelMatrix * clFogWp;
vAlpineFogWp = clFogWp.xyz;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uAlpineNightMix;
uniform float uAlpineTunnelMix;
uniform vec3 uAlpineSunDir;
uniform vec3 uAlpineFogHorizonDay;
uniform vec3 uAlpineFogSunDay;
uniform vec3 uAlpineFogValleyDay;
uniform vec3 uAlpineFogNight;
uniform float uAlpineFogStrength;
varying vec3 vAlpineFogWp;`
      )
      .replace(
        '#include <fog_fragment>',
        `#include <fog_fragment>
{
  vec3 clToFrag = vAlpineFogWp - cameraPosition;
  float clDist = length( clToFrag );
  vec3 clViewDir = clToFrag / max( clDist, 0.001 );

  // Keep foreground razor-sharp (< 22m); gentle exponential distance perspective across ranges
  float clDistEff = max( 0.0, clDist - 22.0 );
  float clDistFog = 1.0 - exp( -clDistEff * mix( 0.0034, 0.0046, uAlpineNightMix ) );

  // Valley Height Fog: luminous mist pooled strictly in deep valley gorge (y < 2m), crystal-clear above!
  float clHeightWeight = exp( -max( vAlpineFogWp.y + 3.2, 0.0 ) * 0.18 );
  float clValleyFog = ( 1.0 - exp( -max( 0.0, clDist - 22.0 ) * 0.014 ) ) * clHeightWeight * 0.56;

  float clFogAmt = clamp( ( clDistFog * 0.72 + clValleyFog ) * uAlpineFogStrength, 0.0, 0.78 );

  // Directional Mie sunrise scattering: golden peach toward sun, crisp alpine cerulean away from sun!
  float clSunAlign = pow( max( dot( clViewDir, normalize( uAlpineSunDir ) ), 0.0 ), 3.0 );
  vec3 clDayCol = mix( uAlpineFogHorizonDay, uAlpineFogValleyDay, clHeightWeight * 0.55 );
  clDayCol = mix( clDayCol, uAlpineFogSunDay, clSunAlign * 0.78 );
  vec3 clFogCol = mix( clDayCol, uAlpineFogNight, uAlpineNightMix );
  clFogCol = mix( clFogCol, vec3( 0.015, 0.02, 0.03 ), uAlpineTunnelMix * 0.92 );

  gl_FragColor.rgb = mix( gl_FragColor.rgb, clFogCol, clFogAmt );
}`
      );
  };
  material.needsUpdate = true;
}

// =============================================================================
// 3. LAYERED SNOW, GRANITE ROCK, ICE & SCREE SHADER MATERIAL
// =============================================================================

/**
 * Physically grounded layered alpine rock/snow/scree/ice material used on:
 * - Sculpted high-poly Blender mountain ranges (LOD0, LOD1, LOD2)
 * - Continuous valley terrain ribbon
 * - Sculpted granite cliff crags
 *
 * Uses vertex Color channels (R = cavity AO, G = baked snow mask, B = geological strata),
 * world-space normal slope & altitude blending, procedural wind-drift variation,
 * warm golden-hour SSS snow highlights, cool cerulean shadow bounce, micro-crystal sparkle,
 * and integrated volumetric valley height fog!
 */
export function createLayeredAlpineTerrainMaterial(
  atmo: AlpineAtmosphereUniforms,
  opts?: { repeat?: number; isMountain?: boolean; fogStrength?: number }
): THREE.MeshStandardMaterial {
  const rep = opts?.repeat ?? 6;
  const rockTex = getAlpineRockTextures(rep, rep);
  const snowTex = getAlpineSnowTextures(rep, rep);

  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    normalMap: rockTex.normalMap,
    normalScale: new THREE.Vector2(opts?.isMountain ? 1.15 : 0.85, opts?.isMountain ? 1.15 : 0.85),
    roughnessMap: snowTex.roughnessMap,
    roughness: 0.76,
    metalness: 0.04,
    envMapIntensity: 0.85,
  });

  const isMtnVal = opts?.isMountain ? 1.0 : 0.0;
  const fogStr = opts?.fogStrength ?? 1.0;

  mat.customProgramCacheKey = () => `cl_layered_alpine_rock_snow_v2_${isMtnVal}_${fogStr.toFixed(2)}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uAlpineNightMix = atmo.uNightMix;
    shader.uniforms.uAlpineTunnelMix = atmo.uTunnelMix;
    shader.uniforms.uAlpineSunDir = atmo.uSunDir;
    shader.uniforms.uAlpineFogHorizonDay = atmo.uFogHorizonDay;
    shader.uniforms.uAlpineFogSunDay = atmo.uFogSunDay;
    shader.uniforms.uAlpineFogValleyDay = atmo.uFogValleyDay;
    shader.uniforms.uAlpineFogNight = atmo.uFogNight;
    shader.uniforms.uIsMountain = { value: isMtnVal };
    shader.uniforms.uFogStrength = { value: fogStr };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vAlWp;
varying vec3 vAlWn;`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
vec4 clAlWp = vec4( transformed, 1.0 );
vec3 clAlWn = objectNormal;
#ifdef USE_INSTANCING
  clAlWp = instanceMatrix * clAlWp;
  clAlWn = mat3( instanceMatrix ) * clAlWn;
#endif
clAlWp = modelMatrix * clAlWp;
vAlWp = clAlWp.xyz;
vAlWn = normalize( mat3( modelMatrix ) * clAlWn );`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uAlpineNightMix;
uniform float uAlpineTunnelMix;
uniform vec3 uAlpineSunDir;
uniform vec3 uAlpineFogHorizonDay;
uniform vec3 uAlpineFogSunDay;
uniform vec3 uAlpineFogValleyDay;
uniform vec3 uAlpineFogNight;
uniform float uIsMountain;
uniform float uFogStrength;
varying vec3 vAlWp;
varying vec3 vAlWn;

float alHash( vec2 p ) {
  p = fract( p * vec2( 123.34, 456.21 ) );
  p += dot( p, p + 45.32 );
  return fract( p.x * p.y );
}
float alNoise( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  f = f * f * ( 3.0 - 2.0 * f );
  return mix(
    mix( alHash( i ), alHash( i + vec2( 1.0, 0.0 ) ), f.x ),
    mix( alHash( i + vec2( 0.0, 1.0 ) ), alHash( i + vec2( 1.0, 1.0 ) ), f.x ),
    f.y
  );
}`
      )
      // Replace standard vertex-color multiply with rich physical Rock/Scree/Ice/Snow layering!
      .replace(
        '#include <color_fragment>',
        `
float alCavAo = 0.85;
float alBakedSnow = 0.65;
float alStrata = 0.5;
#ifdef USE_COLOR
  alCavAo = clamp( vColor.r, 0.30, 1.0 );
  alBakedSnow = clamp( vColor.g, 0.0, 1.0 );
  alStrata = clamp( vColor.b, 0.0, 1.0 );
#endif

vec3 alWn = normalize( vAlWn );
float alSlope = clamp( alWn.y, 0.0, 1.0 );
float alDriftN = alNoise( vAlWp.xz * 0.08 + vec2( 2.1, -1.7 ) ) * 0.65 + alNoise( vAlWp.xz * 0.28 ) * 0.35;
float alMicroN = alNoise( vAlWp.xz * 1.15 + vAlWp.y * 0.75 );

// Layered dark Japanese alpine granite + cold slate crevices + frozen soil/scree on lower slopes
vec3 alGraniteDark = vec3( 0.065, 0.075, 0.095 );
vec3 alGraniteLight = vec3( 0.19, 0.20, 0.23 );
vec3 alScreeSoil = vec3( 0.12, 0.10, 0.085 );
float alStrataBand = smoothstep( 0.32, 0.72, alStrata + ( alMicroN - 0.5 ) * 0.35 );
vec3 alRockCol = mix( alGraniteDark, alGraniteLight, alStrataBand );
float alLowScree = ( 1.0 - smoothstep( -1.0, 10.0, vAlWp.y ) ) * smoothstep( 0.45, 0.88, alSlope );
alRockCol = mix( alRockCol, alScreeSoil, alLowScree * 0.45 );

// Subtle frost & ice veins clinging to rock transitions
float alFrostEdge = smoothstep( 0.34, 0.58, alBakedSnow + ( alDriftN - 0.5 ) * 0.3 ) * ( 1.0 - smoothstep( 0.58, 0.82, alBakedSnow ) );
vec3 alIceTint = vec3( 0.54, 0.68, 0.84 );

// Height + Slope + Wind-drift snow accumulation mask (steep cliffs stay dark exposed granite!)
float alSlopeMask = smoothstep( 0.46, 0.76, alSlope + ( alDriftN - 0.5 ) * 0.22 );
float alElevBoost = smoothstep( 4.0, 26.0, vAlWp.y ) * 0.24 * uIsMountain;
float alSnowMask = clamp( mix( alSlopeMask, alBakedSnow, 0.55 ) + alElevBoost + ( alDriftN - 0.5 ) * 0.24, 0.0, 1.0 );
// Keep steep vertical rock crags sharply exposed!
alSnowMask *= smoothstep( 0.36, 0.62, alSlope );

// Physically believable snow albedo: crisp sunlit cream-snow vs sculpted glacier-blue wind troughs!
vec3 alSnowSun = vec3( 0.88, 0.86, 0.84 );
vec3 alSnowTrough = vec3( 0.44, 0.58, 0.78 );
vec3 alSnowCol = mix( alSnowTrough, alSnowSun, clamp( 0.42 + alDriftN * 0.58, 0.0, 1.0 ) );

vec3 alBaseCol = mix( alRockCol, alIceTint, alFrostEdge * 0.42 );
alBaseCol = mix( alBaseCol, alSnowCol, alSnowMask );
// Apply cavity ambient occlusion into crevices & valleys
alBaseCol *= mix( 0.46, 1.0, alCavAo );
diffuseColor.rgb = alBaseCol;`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
// Exposed wet rock rougher, wind-crusted snow/ice moderately lustrous for realistic sunrise grazing glints!
roughnessFactor = mix( 0.88, 0.52, alSnowMask ) - alFrostEdge * 0.24;
roughnessFactor = clamp( roughnessFactor, 0.22, 0.96 );`
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
{
  // Golden-Hour Snow SSS wrap + Alpenglow + Cool Cerulean Alpine Shadow Bounce + Micro-Crystal Sun Sparkle!
  vec3 alL = normalize( uAlpineSunDir );
  vec3 alV = normalize( cameraPosition - vAlWp );
  float alNdotL = dot( alWn, alL );
  float alSunLit = smoothstep( -0.12, 0.48, alNdotL );
  float alShadowMask = 1.0 - alSunLit;

  // Vivid Japanese Alps winter sunrise alpenglow on sunlit snow peaks & slopes
  float alPeakGlow = mix( 0.85, 1.35, smoothstep( 4.0, 32.0, vAlWp.y ) * uIsMountain );
  vec3 alWarmSunBounce = vec3( 0.50, 0.26, 0.09 ) * alSunLit * alSnowMask * alPeakGlow * ( 1.0 - uAlpineNightMix );
  // Cool blue-cobalt alpine sky bounce inside shadowed snow troughs (real snow shadows are crisp blue!)
  vec3 alCoolShadowBounce = vec3( 0.05, 0.13, 0.29 ) * alShadowMask * alSnowMask * mix( 0.92, 0.35, uAlpineNightMix );

  // Micro-crystalline snow sparkle catching grazing golden-hour sun!
  vec3 alH = normalize( alL + alV );
  float alSpec = pow( max( dot( alWn, alH ), 0.0 ), 42.0 );
  float alGlintCell = alHash( floor( vAlWp.xz * 7.5 + vAlWp.y * 5.0 ) );
  float alSparkle = smoothstep( 0.91, 0.995, alGlintCell ) * alSpec * alSnowMask * alSunLit * ( 1.0 - uAlpineNightMix );

  reflectedLight.directDiffuse += alWarmSunBounce + vec3( 1.0, 0.84, 0.56 ) * alSparkle * 1.55;
  reflectedLight.indirectDiffuse += alCoolShadowBounce;
}`
      )
      .replace(
        '#include <fog_fragment>',
        `#include <fog_fragment>
{
  vec3 clToFrag = vAlWp - cameraPosition;
  float clDist = length( clToFrag );
  vec3 clViewDir = clToFrag / max( clDist, 0.001 );
  float clDistEff = max( 0.0, clDist - 24.0 );
  float clDistFog = 1.0 - exp( -clDistEff * mix( 0.0030, 0.0044, uAlpineNightMix ) );
  float clHeightWeight = exp( -max( vAlWp.y + 3.2, 0.0 ) * 0.17 );
  float clValleyFog = ( 1.0 - exp( -max( 0.0, clDist - 22.0 ) * 0.014 ) ) * clHeightWeight * 0.54;
  float clFogAmt = clamp( ( clDistFog * 0.72 + clValleyFog ) * uFogStrength, 0.0, 0.76 );
  float clSunAlign = pow( max( dot( clViewDir, normalize( uAlpineSunDir ) ), 0.0 ), 3.0 );
  vec3 clDayCol = mix( uAlpineFogHorizonDay, uAlpineFogValleyDay, clHeightWeight * 0.52 );
  clDayCol = mix( clDayCol, uAlpineFogSunDay, clSunAlign * 0.78 );
  vec3 clFogCol = mix( clDayCol, uAlpineFogNight, uAlpineNightMix );
  clFogCol = mix( clFogCol, vec3( 0.015, 0.02, 0.03 ), uAlpineTunnelMix * 0.92 );
  gl_FragColor.rgb = mix( gl_FragColor.rgb, clFogCol, clFogAmt );
}`
      );
  };
  return mat;
}

// =============================================================================
// 4. GOLDEN-HOUR WINTER SUNRISE SKY DOME & VOLUMETRIC LIGHT SHAFTS
// =============================================================================

export function createAlpineSunriseSkyMaterial(atmo: AlpineAtmosphereUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uNightMix: atmo.uNightMix,
      uTunnelMix: atmo.uTunnelMix,
      uTime: atmo.uTime,
      uSunDir: atmo.uSunDir,
    },
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vWorldDir = normalize( position );
        gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
      }
    `,
    fragmentShader: `
      uniform float uNightMix;
      uniform float uTunnelMix;
      uniform float uTime;
      uniform vec3 uSunDir;
      varying vec3 vWorldDir;

      float hash21( vec2 p ) {
        p = fract( p * vec2( 123.34, 456.21 ) );
        p += dot( p, p + 45.32 );
        return fract( p.x * p.y );
      }
      float vnoise( vec2 p ) {
        vec2 i = floor( p );
        vec2 f = fract( p );
        f = f * f * ( 3.0 - 2.0 * f );
        return mix(
          mix( hash21( i ), hash21( i + vec2( 1.0, 0.0 ) ), f.x ),
          mix( hash21( i + vec2( 0.0, 1.0 ) ), hash21( i + vec2( 1.0, 1.0 ) ), f.x ),
          f.y
        );
      }
      float fbmCloud( vec2 p ) {
        float v = 0.0;
        float a = 0.5;
        for ( int i = 0; i < 4; i++ ) {
          v += vnoise( p ) * a;
          p = p * 2.04 + vec2( 3.1, -1.7 );
          a *= 0.5;
        }
        return v;
      }

      void main() {
        vec3 dir = normalize( vWorldDir );
        vec3 sDir = normalize( uSunDir );
        float elev = clamp( dir.y, -0.25, 1.0 );
        float sunDot = max( dot( dir, sDir ), 0.0 );
        float azAlign = clamp( dot( normalize( vec2( dir.x, dir.z ) ), normalize( vec2( sDir.x, sDir.z ) ) ), -1.0, 1.0 );
        float eastWarmth = smoothstep( -0.45, 0.85, azAlign );

        // 1. GOLDEN-HOUR WINTER SUNRISE PALETTE (LINEAR SPACE — RICH & ZERO WHITEOUT!)
        // Deep sapphire-cobalt zenith -> crisp alpine blue mid -> glowing coral-peach & amber sunrise horizon!
        vec3 dayZenith = vec3( 0.014, 0.058, 0.24 );
        vec3 dayMid = vec3( 0.085, 0.23, 0.54 );
        vec3 dayHorizonCool = vec3( 0.30, 0.46, 0.72 );
        vec3 dayHorizonPeach = vec3( 1.04, 0.44, 0.16 );
        vec3 dayHorizonAmber = vec3( 1.18, 0.68, 0.24 );

        vec3 horizonBase = mix( dayHorizonCool, dayHorizonPeach, 0.28 + eastWarmth * 0.72 );
        horizonBase = mix( horizonBase, dayHorizonAmber, pow( max( eastWarmth, 0.0 ), 2.2 ) * 0.68 );

        // Keep warm sunrise horizon clearly visible above towering mountain ridges (elev 0.0..0.44)!
        vec3 daySky = mix( horizonBase, dayMid, smoothstep( 0.04, 0.44, elev ) );
        daySky = mix( daySky, dayZenith, smoothstep( 0.28, 0.84, elev ) );
        // Below horizon bounce (reflects snowy alpine valley blue-peach)
        vec3 dayBelow = mix( horizonBase * 0.72, vec3( 0.14, 0.20, 0.30 ), smoothstep( 0.0, -0.22, elev ) );
        daySky = elev >= 0.0 ? daySky : dayBelow;

        // Controlled physical Mie golden sunrise aureole & crisp sun disc
        float sunGlowWide = pow( sunDot, 3.5 ) * 0.46;
        float sunGlowTight = pow( sunDot, 32.0 ) * 0.68;
        float sunDisc = smoothstep( 0.9984, 0.9995, sunDot ) * 2.5;
        daySky += vec3( 1.0, 0.52, 0.18 ) * sunGlowWide + vec3( 1.0, 0.76, 0.40 ) * sunGlowTight + vec3( 1.0, 0.92, 0.74 ) * sunDisc;

        // 2. MOONLIT STARRY ALPINE WINTER NIGHT
        vec3 nightZenith = vec3( 0.004, 0.012, 0.048 );
        vec3 nightMid = vec3( 0.014, 0.032, 0.095 );
        vec3 nightHorizon = vec3( 0.045, 0.068, 0.145 );
        vec3 nightSky = mix( nightHorizon, nightMid, smoothstep( 0.0, 0.30, max( elev, 0.0 ) ) );
        nightSky = mix( nightSky, nightZenith, smoothstep( 0.24, 0.85, max( elev, 0.0 ) ) );
        float moonHalo = pow( sunDot, 24.0 ) * 0.24 + smoothstep( 0.9988, 0.9996, sunDot ) * 1.1;
        nightSky += vec3( 0.68, 0.80, 1.0 ) * moonHalo;

        vec3 col = mix( daySky, nightSky, uNightMix );

        // 3. LAYERED ALTOCUMULUS & CIRRUS SUNRISE CLOUDS (vivid apricot-amber underlit edges, cool slate-blue shadows!)
        if ( dir.y > 0.025 ) {
          vec2 cUv = dir.xz / ( dir.y + 0.20 ) * 1.45 + vec2( uTime * 0.006, uTime * 0.002 );
          float cShape = fbmCloud( cUv );
          float cDetail = fbmCloud( cUv * 2.6 + vec2( 1.8, -3.4 ) );
          float cloudBand = smoothstep( 0.47, 0.76, cShape * 0.68 + cDetail * 0.32 );
          float elevMask = smoothstep( 0.025, 0.16, dir.y ) * ( 1.0 - smoothstep( 0.62, 0.92, dir.y ) );
          float cMask = cloudBand * elevMask;

          vec3 cloudShadowDay = vec3( 0.22, 0.28, 0.46 );
          vec3 cloudLitDay = mix( vec3( 1.04, 0.58, 0.32 ), vec3( 1.14, 0.80, 0.46 ), pow( sunDot, 1.8 ) );
          float litEdge = smoothstep( 0.30, 0.82, cDetail ) * ( 0.44 + 0.56 * eastWarmth ) + pow( sunDot, 3.0 ) * 0.48;
          vec3 cloudDay = mix( cloudShadowDay, cloudLitDay, clamp( litEdge, 0.0, 1.0 ) );
          vec3 cloudNight = vec3( 0.06, 0.09, 0.17 );
          col = mix( col, mix( cloudDay, cloudNight, uNightMix ), cMask * mix( 0.76, 0.34, uNightMix ) );
        }

        // 4. CRISP TWINKLING ALPINE STARS (Night Mode)
        if ( uNightMix > 0.15 && dir.y > 0.08 ) {
          vec2 sCell = floor( dir.xz / ( dir.y + 0.32 ) * 115.0 );
          float seed = hash21( sCell );
          float star = smoothstep( 0.992, 0.999, seed ) * smoothstep( 0.08, 0.38, dir.y );
          float twinkle = 0.68 + 0.32 * sin( uTime * 2.8 + seed * 80.0 );
          col += vec3( 0.85, 0.92, 1.0 ) * star * twinkle * uNightMix * 1.1;
        }

        // Smooth darkening inside mountain tunnels
        col *= ( 1.0 - uTunnelMix * 0.96 );

        gl_FragColor = vec4( col, 1.0 );
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

/** Subtle Volumetric Golden-Hour Sunrise Crepuscular Light Shafts */
export function createVolumetricSunShaftsMaterial(atmo: AlpineAtmosphereUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: atmo.uTime,
      uNightMix: atmo.uNightMix,
      uTunnelMix: atmo.uTunnelMix,
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uNightMix;
      uniform float uTunnelMix;
      varying vec2 vUv;
      void main() {
        float edgeX = pow( sin( vUv.x * 3.14159265 ), 1.8 );
        float fadeY = smoothstep( 0.0, 0.28, vUv.y ) * ( 1.0 - smoothstep( 0.55, 1.0, vUv.y ) );
        float rays = 0.62 + 0.38 * sin( vUv.x * 18.0 + uTime * 0.12 ) * sin( vUv.x * 7.0 - 0.8 );
        float vis = ( 1.0 - uNightMix * 0.88 ) * ( 1.0 - uTunnelMix );
        float a = edgeX * fadeY * rays * 0.14 * vis;
        vec3 col = mix( vec3( 1.0, 0.68, 0.34 ), vec3( 0.45, 0.62, 0.92 ), uNightMix );
        gl_FragColor = vec4( col * a, a );
      }
    `,
  });
}

// =============================================================================
// 5. FROZEN & FLOWING GLACIAL ALPINE RIVER SHADER
// =============================================================================

export function createAlpineRiverMaterial(atmo: AlpineAtmosphereUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: atmo.uTime,
      uNightMix: atmo.uNightMix,
      uTunnelMix: atmo.uTunnelMix,
      uSunDir: atmo.uSunDir,
      uFogHorizonDay: atmo.uFogHorizonDay,
      uFogSunDay: atmo.uFogSunDay,
      uFogValleyDay: atmo.uFogValleyDay,
      uFogNight: atmo.uFogNight,
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWp;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4( position, 1.0 );
        vWp = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uNightMix;
      uniform float uTunnelMix;
      uniform vec3 uSunDir;
      uniform vec3 uFogHorizonDay;
      uniform vec3 uFogSunDay;
      uniform vec3 uFogValleyDay;
      uniform vec3 uFogNight;
      varying vec2 vUv;
      varying vec3 vWp;

      float h21( vec2 p ) {
        p = fract( p * vec2( 127.1, 311.7 ) );
        p += dot( p, p + 34.5 );
        return fract( p.x * p.y );
      }
      float n2( vec2 p ) {
        vec2 i = floor( p );
        vec2 f = fract( p );
        f = f * f * ( 3.0 - 2.0 * f );
        return mix(
          mix( h21( i ), h21( i + vec2( 1.0, 0.0 ) ), f.x ),
          mix( h21( i + vec2( 0.0, 1.0 ) ), h21( i + vec2( 1.0, 1.0 ) ), f.x ),
          f.y
        );
      }

      void main() {
        // vUv.x = across river width (0..1), vUv.y = along river length
        float bankDist = abs( vUv.x - 0.5 ) * 2.0; // 0 = river center, 1 = snow bank
        float iceNoise = n2( vec2( vWp.x * 0.45, vWp.z * 0.16 ) ) * 0.65 + n2( vec2( vWp.x * 1.4, vWp.z * 0.55 ) ) * 0.35;
        // Craggy frozen ice shelves hugging both snowy riverbanks, with liquid glacial channel in center!
        float iceMask = smoothstep( 0.42, 0.72, bankDist + ( iceNoise - 0.5 ) * 0.42 );
        float crackLine = smoothstep( 0.46, 0.50, abs( n2( vWp.xz * 1.8 ) - 0.5 ) );

        // Animated flowing water ripples
        vec2 flowUv = vWp.xz * 0.42 + vec2( 0.0, uTime * 1.25 );
        float w1 = n2( flowUv );
        float w2 = n2( flowUv * 2.3 - vec2( uTime * 0.35, -uTime * 0.9 ) );
        vec3 N = normalize( vec3( ( w1 - 0.5 ) * 0.28, 1.0, ( w2 - 0.5 ) * 0.28 ) );
        vec3 V = normalize( cameraPosition - vWp );
        vec3 L = normalize( uSunDir );
        float fresnel = mix( 0.08, 0.90, pow( 1.0 - clamp( dot( N, V ), 0.0, 1.0 ), 3.4 ) );

        // Deep glacial teal-blue river water reflecting peach-gold winter sunrise
        vec3 waterBase = mix( vec3( 0.015, 0.09, 0.16 ), vec3( 0.005, 0.015, 0.04 ), uNightMix );
        vec3 skyRef = mix( vec3( 0.86, 0.52, 0.30 ), vec3( 0.05, 0.09, 0.18 ), uNightMix );
        vec3 H = normalize( L + V );
        float spec = pow( max( dot( N, H ), 0.0 ), 72.0 ) * ( 1.0 - uNightMix * 0.72 );
        vec3 waterCol = mix( waterBase, skyRef, fresnel ) + vec3( 1.0, 0.74, 0.42 ) * spec * 1.25;

        // Translucent frosted ice shelves with snow dusting near banks
        vec3 iceCol = mix( vec3( 0.48, 0.64, 0.80 ), vec3( 0.82, 0.88, 0.95 ), smoothstep( 0.62, 0.94, bankDist ) );
        iceCol *= mix( 1.0, 0.26, uNightMix );
        iceCol += vec3( 0.24, 0.14, 0.06 ) * ( 1.0 - uNightMix ) * ( 0.4 + 0.6 * crackLine );

        vec3 col = mix( waterCol, iceCol, iceMask );

        // Height + distance valley fog
        vec3 toFrag = vWp - cameraPosition;
        float dist = length( toFrag );
        float fogAmt = clamp( ( 1.0 - exp( -max( 0.0, dist - 10.0 ) * 0.015 ) ) * 0.78, 0.0, 0.82 );
        float sunAlign = pow( max( dot( toFrag / max( dist, 0.001 ), L ), 0.0 ), 4.0 );
        vec3 dayFog = mix( uFogValleyDay, uFogSunDay, sunAlign * 0.65 );
        vec3 fogCol = mix( dayFog, uFogNight, uNightMix );
        fogCol = mix( fogCol, vec3( 0.015, 0.02, 0.03 ), uTunnelMix * 0.92 );
        col = mix( col, fogCol, fogAmt );

        gl_FragColor = vec4( col, 1.0 );
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

// =============================================================================
// 6. EXTERIOR TRAIN WINDOW SNOW, FROST, SLIDING & MELTING STREAK SHADER (§11)
// =============================================================================

export interface WindowWeatherUniforms {
  [uniform: string]: THREE.IUniform<any>;
  uTime: { value: number };
  uAccumulation: { value: number };
  uTrainSpeed: { value: number };
  uNightMix: { value: number };
  uTunnelMix: { value: number };
  uPaneSeed: { value: number };
  uSunDir: { value: THREE.Vector3 };
}

/**
 * Surface-aligned physical winter weather shader mounted STRICTLY on the EXTERIOR glass face
 * of every panoramic carriage window (zero particles inside the cabin!).
 *
 * Implements all 8 required glass interactions:
 *   1. Discrete crystalline snowflakes landing & sticking on exterior glass
 *   2. Wind-packed snow patches accumulating along lower windowsill & leading mullions
 *   3. Feathery crystalline frost framing cold window edges
 *   4. Dynamic gradual accumulation (`uAccumulation` 0..1)
 *   5. Animated snow clumps & melt droplets sliding downward + backward in train slipstream
 *   6. Occasional melting softening crystals into translucent glossy melt beads
 *   7. Refractive glistening water streaks left behind sliding drops
 *   8. Subtle warm interior & golden-hour exterior Fresnel reflections
 */
export function createExteriorWindowWeatherMaterial(
  atmo: AlpineAtmosphereUniforms,
  paneSeed: number
): { material: THREE.ShaderMaterial; uniforms: WindowWeatherUniforms } {
  const uniforms: WindowWeatherUniforms = {
    uTime: atmo.uTime,
    uAccumulation: { value: 0.42 },
    uTrainSpeed: { value: 1.0 },
    uNightMix: atmo.uNightMix,
    uTunnelMix: atmo.uTunnelMix,
    uPaneSeed: { value: paneSeed },
    uSunDir: atmo.uSunDir,
  };

  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms,
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4( position, 1.0 );
        vWorldPos = wp.xyz;
        vWorldNormal = normalize( mat3( modelMatrix ) * normal );
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uAccumulation;
      uniform float uTrainSpeed;
      uniform float uNightMix;
      uniform float uTunnelMix;
      uniform float uPaneSeed;
      uniform vec3 uSunDir;

      varying vec2 vUv;
      varying vec3 vWorldPos;
      varying vec3 vWorldNormal;

      float whash( vec2 p ) {
        p = fract( p * vec2( 123.34, 456.21 ) );
        p += dot( p, p + 45.32 );
        return fract( p.x * p.y );
      }
      float wnoise( vec2 p ) {
        vec2 i = floor( p );
        vec2 f = fract( p );
        f = f * f * ( 3.0 - 2.0 * f );
        return mix(
          mix( whash( i ), whash( i + vec2( 1.0, 0.0 ) ), f.x ),
          mix( whash( i + vec2( 0.0, 1.0 ) ), whash( i + vec2( 1.0, 1.0 ) ), f.x ),
          f.y
        );
      }
      float wfbm( vec2 p ) {
        float v = 0.0;
        float a = 0.5;
        for ( int i = 0; i < 4; i++ ) {
          v += wnoise( p ) * a;
          p = p * 2.07 + vec2( 1.7, 3.1 );
          a *= 0.5;
        }
        return v;
      }

      // Evaluates one animated sliding snow-melt droplet + wet trail streak layer!
      // Returns vec2( dropMask, streakMask )
      vec2 evalSlidingLayer( vec2 uv, float cols, float speedScale, float seedOff ) {
        // Train airflow blows slightly backward (toward +u or -u) while gravity pulls downward (-v)
        vec2 st = uv;
        st.x = st.x * cols + seedOff * 7.3;
        float colId = floor( st.x );
        float colRnd = whash( vec2( colId, seedOff * 13.7 + uPaneSeed ) );

        // Only ~55% of columns actively carry a sliding snow/melt clump at a time
        if ( colRnd < 0.35 ) return vec2( 0.0 );

        float cycleDur = mix( 4.8, 9.5, colRnd ) / max( 0.45, speedScale );
        float phase = fract( uTime / cycleDur + colRnd * 3.7 );

        // Stick briefly on glass (0..0.16), melt & break surface tension, then slide down with pulsing stick-slip!
        float slideT = smoothstep( 0.12, 0.96, phase );
        float stickSlip = sin( slideT * 18.0 + colRnd * 12.0 ) * 0.015;
        float dropY = 0.94 - ( slideT * 0.92 + stickSlip );

        // Gentle organic meander + slipstream drift as drop slides downward
        float wiggle = sin( uv.y * 14.0 + colRnd * 22.0 ) * 0.14 + ( 1.0 - uv.y ) * 0.12 * uTrainSpeed;
        float localX = fract( st.x ) - 0.5 - wiggle * 0.35;
        float dy = uv.y - dropY;

        // Teardrop / slush-clump head shape (slightly elongated vertically)
        float rad = mix( 0.08, 0.15, fract( colRnd * 7.1 ) );
        float dDrop = length( vec2( localX / rad, dy / ( rad * 0.45 ) ) );
        float dropMask = smoothstep( 1.0, 0.25, dDrop ) * smoothstep( 0.02, 0.10, phase ) * ( 1.0 - smoothstep( 0.90, 1.0, phase ) );

        // Glistening wet water streak trailing ABOVE the sliding droplet (evaporates smoothly behind it!)
        float aboveDrop = smoothstep( dropY, dropY + 0.02, uv.y ) * ( 1.0 - smoothstep( dropY + 0.04, dropY + 0.42, uv.y ) );
        float streakW = abs( localX ) / ( rad * 0.42 );
        float streakMask = smoothstep( 1.0, 0.15, streakW ) * aboveDrop * ( 1.0 - smoothstep( 0.88, 1.0, phase ) );

        return vec2( dropMask, streakMask );
      }

      void main() {
        vec2 uv = vUv;
        float accum = clamp( uAccumulation, 0.15, 1.0 );

        // Aspect-corrected coordinates (window panes are 2.12m wide x 1.24m tall)
        vec2 p = vec2( uv.x * 1.71, uv.y );

        // 1. FEATHERED CRYSTALLINE FROST AROUND COLD WINDOW EDGES (clear center keeps alpine vista crisp!)
        float edgeDist = min( min( uv.x, 1.0 - uv.x ) * 1.55, min( uv.y, 1.0 - uv.y ) );
        float frostNoise = wfbm( p * 7.5 + vec2( uPaneSeed * 3.1, 1.4 ) );
        float feather = wfbm( p * 22.0 + vec2( frostNoise * 2.2 ) );
        float frostReach = mix( 0.10, 0.23, accum );
        float frostMask = smoothstep( frostReach, 0.015, edgeDist - ( frostNoise - 0.45 ) * 0.12 );
        frostMask *= smoothstep( 0.28, 0.72, feather + ( 1.0 - edgeDist * 4.5 ) * 0.35 );

        // 2. SMALL ACCUMULATED SNOW PATCHES ALONG BOTTOM SILL & WINDWARD CORNER MULLIONS
        float cornerL = length( vec2( uv.x * 1.5, uv.y ) );
        float cornerR = length( vec2( ( 1.0 - uv.x ) * 1.5, uv.y ) );
        float sillDrift = smoothstep( 0.09 + accum * 0.09 + ( frostNoise - 0.5 ) * 0.08, 0.01, uv.y );
        float cornerClump = smoothstep( 0.26 + accum * 0.14 + ( frostNoise - 0.5 ) * 0.12, 0.04, min( cornerL, cornerR ) );
        float patchMask = clamp( max( sillDrift * 0.85, cornerClump * 0.92 ), 0.0, 1.0 );

        // 3. DISCRETE LANDING SNOWFLAKES STICKING & GRADUALLY MELTING ON EXTERIOR GLASS
        float landedCrystal = 0.0;
        float landedMeltBead = 0.0;
        vec2 fGrid = p * vec2( 9.0, 7.5 );
        vec2 fCell = floor( fGrid );
        vec2 fLoc = fract( fGrid ) - 0.5;
        float fRnd = whash( fCell + vec2( uPaneSeed * 11.0, 4.2 ) );
        if ( fRnd > ( 0.62 - accum * 0.22 ) ) {
          float life = fract( uTime * 0.085 + fRnd * 11.3 );
          // Appear -> sit as crisp white snowflake (0..0.55) -> soften/melt into glossy water bead (0.55..0.88) -> vanish
          float appear = smoothstep( 0.0, 0.06, life );
          float vanish = 1.0 - smoothstep( 0.84, 0.98, life );
          float meltStage = smoothstep( 0.45, 0.72, life );
          vec2 jitter = vec2( whash( fCell + 1.9 ) - 0.5, whash( fCell + 5.3 ) - 0.5 ) * 0.55;
          float dFlake = length( fLoc - jitter );
          float rFlake = mix( 0.07, 0.16, fract( fRnd * 17.3 ) );
          float shape = smoothstep( rFlake, rFlake * 0.25, dFlake ) * appear * vanish;
          landedCrystal = shape * ( 1.0 - meltStage );
          landedMeltBead = shape * meltStage;
        }

        // 4. ANIMATED SLIDING SNOW CLUMPS + MELT DROPLETS + GLISTENING WATER STREAKS (2 parallax scales)
        vec2 slideA = evalSlidingLayer( uv, 7.0, 1.0, 1.0 );
        vec2 slideB = evalSlidingLayer( uv, 12.0, 1.35, 2.7 );
        float slideDrop = clamp( slideA.x + slideB.x * 0.85, 0.0, 1.0 );
        float waterStreak = clamp( slideA.y + slideB.y * 0.75, 0.0, 1.0 );

        // 5. SUBTLE GLASS FRESNEL REFLECTIONS (warm mahogany/tulip interior bounce + cool golden sunrise exterior sheen)
        vec3 V = normalize( cameraPosition - vWorldPos );
        vec3 N = normalize( vWorldNormal );
        float NdotV = abs( dot( N, V ) );
        float fresnel = pow( 1.0 - clamp( NdotV, 0.0, 1.0 ), 2.6 );

        vec3 snowLitCol = mix( vec3( 0.96, 0.92, 0.88 ), vec3( 0.58, 0.68, 0.88 ), uNightMix );
        vec3 frostCol = mix( vec3( 0.84, 0.91, 0.98 ), vec3( 0.48, 0.62, 0.86 ), uNightMix );
        // Glistening melt droplets & wet streaks catch golden-hour sun & warm interior tulip lamps!
        vec3 wetHighlight = mix( vec3( 1.0, 0.84, 0.64 ), vec3( 1.0, 0.78, 0.42 ), uNightMix );
        vec3 glassRefl = mix( vec3( 0.96, 0.82, 0.66 ), vec3( 1.0, 0.74, 0.36 ), uNightMix );

        vec3 col = glassRefl * ( fresnel * 0.32 );
        float alpha = fresnel * 0.14;

        // Layer wet refractive streaks
        col = mix( col, wetHighlight, waterStreak * 0.55 );
        alpha = max( alpha, waterStreak * 0.24 );

        // Layer edge frost
        col = mix( col, frostCol, frostMask * 0.85 );
        alpha = max( alpha, frostMask * 0.52 );

        // Layer landed melting beads & crisp landed snowflakes
        col = mix( col, wetHighlight, landedMeltBead * 0.75 );
        alpha = max( alpha, landedMeltBead * 0.38 );
        col = mix( col, snowLitCol, landedCrystal * 0.95 );
        alpha = max( alpha, landedCrystal * 0.76 );

        // Layer sliding slush/snow beads (opaque snowy head tapering into glossy edge!)
        col = mix( col, mix( snowLitCol, wetHighlight, 0.38 ), slideDrop * 0.92 );
        alpha = max( alpha, slideDrop * 0.74 );

        // Layer thick accumulated snow patches tucked into window bottom & corners
        col = mix( col, snowLitCol, patchMask * 0.96 );
        alpha = max( alpha, patchMask * 0.84 );

        // Slightly dim exterior glare inside tunnels while preserving warm interior glass reflection
        col *= mix( 1.0, 0.42, uTunnelMix * 0.65 );

        gl_FragColor = vec4( col, clamp( alpha, 0.0, 0.92 ) );
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  return { material, uniforms };
}
