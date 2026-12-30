#!/usr/bin/env node
/**
 * Offline HDRI -> CubeUV PMREM Prefilter Generator (Build-Time Only)
 * ------------------------------------------------------------------
 * Generates high-resolution, GGX roughness-prefiltered Three.js CubeUV
 * reflection atlases (maxMip = 6 -> 336x256 RGBA8 = 64x64 mirror faces +
 * 32x32 satin faces + 7x 16x16 rough/diffuse filter columns) for:
 *   - morning_pmrem.cub   (crisp London blue sky, 16 deg morning sun, peach horizon, soft clouds, crisp silver reflections)
 *   - afternoon_pmrem.cub (warm golden-afternoon sun, luminous azure sky, rich architectural bounce)
 *   - dusk_pmrem.cub      (amber-rose-violet London sunset, glowing skyline transition)
 *   - night_pmrem.cub     (deep #0B1230 midnight-indigo sky, warm champagne-gold London lights & Thames reflections)
 *
 * ZERO runtime PMREMGenerator, ZERO HalfFloatType, ZERO EXT_color_buffer_float on iOS/Android/Web!
 * Each file starts with a 16-byte header: ASCII "CLPM" + uint16(version=1, width=336, height=256, maxMip=6, flags=0, reserved=0)
 * followed by 336 * 256 * 4 raw linear-sRGB RGBA8 bytes.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const OUT_DIR = path.resolve(__dirname, '../assets/3d/hdri');

const MAX_MIP = 6;
const WIDTH = 336; // 3 * max(2^6, 7 * 16) = 3 * 112
const HEIGHT = 256; // 4 * 2^6
const HEADER_BYTES = 16;

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
function lerp(a, b, t) {
  return a + (b - a) * t;
}
function smoothstep(e0, e1, x) {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

// Deterministic 3D directional noise for realistic soft cloud decks & architectural skyline glints
function hash3(x, y, z) {
  const n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453123;
  return n - Math.floor(n);
}

function noise2(x, y) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash3(ix, iy, 1.0);
  const b = hash3(ix + 1, iy, 1.0);
  const c = hash3(ix, iy + 1, 1.0);
  const d = hash3(ix + 1, iy + 1, 1.0);
  return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
}

function fbm2(x, y) {
  let v = 0;
  let amp = 0.5;
  let freq = 1.0;
  for (let i = 0; i < 4; i++) {
    v += noise2(x * freq, y * freq) * amp;
    freq *= 2.07;
    amp *= 0.5;
  }
  return v;
}

/**
 * Evaluates raw unblurred HDR environment radiance for a unit sphere direction (dx, dy, dz).
 */
function sampleHdriEnvironment(dx, dy, dz, mood) {
  const az = Math.atan2(dz, dx); // -PI..PI

  if (mood === 'morning') {
    // Sun at ~16 deg elevation in crisp London morning sky (front-right golden warmth + cool blue opposite sky)
    const sx = 0.62, sy = 0.28, sz = 0.73;
    const invS = 1 / Math.hypot(sx, sy, sz);
    const sunDot = Math.max(0, dx * sx * invS + dy * sy * invS + dz * sz * invS);

    let r, g, b;
    if (dy >= 0) {
      const lowT = smoothstep(0.0, 0.22, dy);
      const highT = smoothstep(0.18, 0.88, dy);
      // Warm peach horizon -> bright clear azure -> deep crisp sky blue zenith
      r = lerp(lerp(1.05, 0.44, lowT), 0.14, highT);
      g = lerp(lerp(0.84, 0.72, lowT), 0.42, highT);
      b = lerp(lerp(0.68, 0.96, lowT), 0.88, highT);

      // Soft sunlit morning cloud deck at mid-elevation
      const cU = (dx / (dy + 0.28)) * 1.45;
      const cV = (dz / (dy + 0.28)) * 1.45;
      const cloud = smoothstep(0.50, 0.78, fbm2(cU + 2.3, cV - 1.1)) * smoothstep(0.03, 0.22, dy) * (1 - smoothstep(0.62, 0.95, dy));
      const cLit = 0.72 + 0.45 * Math.pow(sunDot, 2.0);
      r = lerp(r, 1.05 * cLit, cloud * 0.62);
      g = lerp(g, 0.98 * cLit, cloud * 0.62);
      b = lerp(b, 0.92 * cLit, cloud * 0.56);
    } else {
      // Architectural London stone + cool sky-reflecting Thames below horizon
      const gT = smoothstep(0.0, -0.58, dy);
      const riverBand = smoothstep(0.2, 0.8, Math.sin(az * 2.0 + 0.6) * 0.5 + 0.5);
      const stoneR = lerp(0.68, 0.24, gT);
      const stoneG = lerp(0.64, 0.27, gT);
      const stoneB = lerp(0.58, 0.34, gT);
      const waterR = lerp(0.32, 0.08, gT);
      const waterG = lerp(0.52, 0.20, gT);
      const waterB = lerp(0.72, 0.36, gT);
      r = lerp(stoneR, waterR, riverBand * 0.65);
      g = lerp(stoneG, waterG, riverBand * 0.65);
      b = lerp(stoneB, waterB, riverBand * 0.65);
    }

    // Crisp sun disc + warm peach solar aureole (creates crisp silver highlights on brushed steel!)
    const sunDisc = Math.pow(sunDot, 220) * 4.2;
    const sunHalo = Math.pow(sunDot, 16) * 0.85;
    const skyBounce = Math.max(0, -dx * 0.6 + dy * 0.3) * 0.16;
    r += sunDisc * 1.0 + sunHalo * 1.0 + skyBounce * 0.55;
    g += sunDisc * 0.94 + sunHalo * 0.86 + skyBounce * 0.82;
    b += sunDisc * 0.80 + sunHalo * 0.64 + skyBounce * 1.15;
    return [r, g, b];
  }

  if (mood === 'afternoon') {
    const sx = 0.58, sy = 0.44, sz = -0.52;
    const invS = 1 / Math.hypot(sx, sy, sz);
    const sunDot = Math.max(0, dx * sx * invS + dy * sy * invS + dz * sz * invS);
    let r, g, b;
    if (dy >= 0) {
      const lowT = smoothstep(0.0, 0.26, dy);
      const highT = smoothstep(0.22, 0.86, dy);
      r = lerp(lerp(1.12, 0.54, lowT), 0.18, highT);
      g = lerp(lerp(0.82, 0.72, lowT), 0.46, highT);
      b = lerp(lerp(0.48, 0.88, lowT), 0.84, highT);
      const cloud = smoothstep(0.54, 0.82, fbm2((dx / (dy + 0.3)) * 1.3 + 4.1, (dz / (dy + 0.3)) * 1.3)) * smoothstep(0.04, 0.25, dy);
      r = lerp(r, 1.08, cloud * 0.5);
      g = lerp(g, 0.94, cloud * 0.5);
      b = lerp(b, 0.76, cloud * 0.45);
    } else {
      const gT = smoothstep(0.0, -0.55, dy);
      r = lerp(0.82, 0.24, gT);
      g = lerp(0.68, 0.24, gT);
      b = lerp(0.46, 0.26, gT);
    }
    const sunDisc = Math.pow(sunDot, 160) * 3.8;
    const sunHalo = Math.pow(sunDot, 12) * 0.95;
    r += sunDisc * 1.0 + sunHalo * 1.0;
    g += sunDisc * 0.88 + sunHalo * 0.78;
    b += sunDisc * 0.62 + sunHalo * 0.42;
    return [r, g, b];
  }

  if (mood === 'dusk') {
    const sx = -0.68, sy = 0.14, sz = -0.71;
    const invS = 1 / Math.hypot(sx, sy, sz);
    const sunDot = Math.max(0, dx * sx * invS + dy * sy * invS + dz * sz * invS);
    let r, g, b;
    if (dy >= 0) {
      const lowT = smoothstep(0.0, 0.22, dy);
      const highT = smoothstep(0.18, 0.82, dy);
      r = lerp(lerp(1.18, 0.48, lowT), 0.08, highT);
      g = lerp(lerp(0.52, 0.24, lowT), 0.10, highT);
      b = lerp(lerp(0.32, 0.46, lowT), 0.34, highT);
    } else {
      const gT = smoothstep(0.0, -0.55, dy);
      r = lerp(0.74, 0.12, gT);
      g = lerp(0.36, 0.09, gT);
      b = lerp(0.24, 0.16, gT);
    }
    const sunDisc = Math.pow(sunDot, 110) * 3.4;
    const sunHalo = Math.pow(sunDot, 10) * 0.95;
    r += sunDisc * 1.0 + sunHalo * 1.0;
    g += sunDisc * 0.62 + sunHalo * 0.48;
    b += sunDisc * 0.30 + sunHalo * 0.32;
    return [r, g, b];
  }

  // NIGHT: Deep midnight-indigo #0B1230 zenith, subtle violet horizon, rich champagne-gold London city lights & Thames glow!
  const sx = 0.40, sy = 0.50, sz = 0.62;
  const invS = 1 / Math.hypot(sx, sy, sz);
  const keyDot = Math.max(0, dx * sx * invS + dy * sy * invS + dz * sz * invS);

  const gx = -0.46, gy = 0.06, gz = -0.68;
  const invG = 1 / Math.hypot(gx, gy, gz);
  const cityDot = Math.max(0, dx * gx * invG + dy * gy * invG + dz * gz * invG);

  let r, g, b;
  if (dy >= 0) {
    const lowT = smoothstep(0.0, 0.28, dy);
    const highT = smoothstep(0.20, 0.86, dy);
    // Warm golden-plum city horizon -> midnight navy -> deep #0B1230 indigo zenith
    r = lerp(lerp(0.84, 0.11, lowT), 0.025, highT);
    g = lerp(lerp(0.52, 0.12, lowT), 0.045, highT);
    b = lerp(lerp(0.24, 0.28, lowT), 0.16, highT);

    // Distinct illuminated London architectural towers & warm window sparkle bands near horizon (dy 0..0.16)
    if (dy < 0.18) {
      const colId = Math.floor((az + Math.PI) * 14.0);
      const bHeight = 0.03 + hash3(colId, 3.1, 7.2) * 0.12;
      if (dy < bHeight) {
        const winGrid = hash3(Math.floor((az + Math.PI) * 42.0), Math.floor(dy * 90.0), 11.3);
        const lit = winGrid > 0.56 ? 1.0 : 0.12;
        r += lit * 1.15;
        g += lit * 0.72;
        b += lit * 0.22;
      }
    }
  } else {
    // Shimmering champagne-gold & midnight-navy Thames reflection below!
    const gT = smoothstep(0.0, -0.55, dy);
    const waveShimmer = 0.65 + 0.35 * Math.sin(az * 18.0 + dy * 28.0);
    r = lerp(0.82 * waveShimmer, 0.12, gT);
    g = lerp(0.50 * waveShimmer, 0.08, gT);
    b = lerp(0.18, 0.12, gT);
  }

  // Champagne-gold architectural key lobe + warm golden skyline glow + continuous golden horizon ring
  const keySpec = Math.pow(keyDot, 64) * 2.4 + Math.pow(keyDot, 8) * 0.52;
  const cityGlow = Math.pow(cityDot, 12) * 1.35;
  const horizonGold = Math.exp(-Math.pow((dy + 0.01) / 0.14, 2)) * 0.72;
  r += keySpec * 1.0 + cityGlow * 0.98 + horizonGold * 1.0;
  g += keySpec * 0.78 + cityGlow * 0.66 + horizonGold * 0.66;
  b += keySpec * 0.36 + cityGlow * 0.22 + horizonGold * 0.20;
  return [r, g, b];
}

// Hammersley / Fibonacci hemisphere tangent-space basis for deterministic GGX importance prefiltering
function buildTangentBasis(nx, ny, nz) {
  const upX = Math.abs(ny) < 0.99 ? 0 : 1;
  const upY = Math.abs(ny) < 0.99 ? 1 : 0;
  const upZ = 0;
  // tx = normalize(cross(up, n))
  let tx = upY * nz - upZ * ny;
  let ty = upZ * nx - upX * nz;
  let tz = upX * ny - upY * nx;
  const tLen = Math.hypot(tx, ty, tz) || 1;
  tx /= tLen; ty /= tLen; tz /= tLen;
  // bx = cross(n, t)
  const bx = ny * tz - nz * ty;
  const by = nz * tx - nx * tz;
  const bz = nx * ty - ny * tx;
  return [tx, ty, tz, bx, by, bz];
}

function prefilterDirection(dx, dy, dz, roughness, mood) {
  if (roughness <= 0.03) {
    return sampleHdriEnvironment(dx, dy, dz, mood);
  }
  const [tx, ty, tz, bx, by, bz] = buildTangentBasis(dx, dy, dz);
  const alpha = roughness * roughness;
  const samples = roughness > 0.55 ? 28 : 20;
  let accR = 0, accG = 0, accB = 0, wSum = 0;

  for (let i = 0; i < samples; i++) {
    const u1 = (i + 0.5) / samples;
    const u2 = ((i * 0.61803398875) % 1);
    const phi = 2 * Math.PI * u2;
    // GGX NDF microfacet cone sampling
    const cosTheta = Math.sqrt((1 - u1) / (1 + (alpha * alpha - 1) * u1));
    const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));
    const lx = sinTheta * Math.cos(phi);
    const ly = sinTheta * Math.sin(phi);
    const lz = cosTheta;

    const sx = tx * lx + bx * ly + dx * lz;
    const sy = ty * lx + by * ly + dy * lz;
    const sz = tz * lx + bz * ly + dz * lz;
    const len = Math.hypot(sx, sy, sz) || 1;
    const w = Math.max(0.05, cosTheta);
    const [r, g, b] = sampleHdriEnvironment(sx / len, sy / len, sz / len, mood);
    accR += r * w;
    accG += g * w;
    accB += b * w;
    wSum += w;
  }
  return [accR / wSum, accG / wSum, accB / wSum];
}

function faceDir(face, u, v) {
  let dx = 0, dy = 0, dz = 0;
  switch (face) {
    case 0: dx = 1; dy = v; dz = u; break;
    case 1: dx = -u; dy = 1; dz = -v; break;
    case 2: dx = -u; dy = v; dz = 1; break;
    case 3: dx = -1; dy = v; dz = -u; break;
    case 4: dx = -u; dy = -1; dz = v; break;
    default: dx = u; dy = v; dz = -1; break;
  }
  const inv = 1 / Math.hypot(dx, dy, dz);
  return [dx * inv, dy * inv, dz * inv];
}

// Soft HDR knee compression into RGBA8 [0..1] linear space preserving specular peaks without harsh clipping
function packHdrToByte(v) {
  const mapped = v / (1 + v * 0.28);
  return Math.round(clamp01(mapped) * 255);
}

function generateCubeUvAtlas(mood) {
  const buf = Buffer.alloc(HEADER_BYTES + WIDTH * HEIGHT * 4);
  buf.write('CLPM', 0, 4, 'ascii');
  buf.writeUInt16LE(1, 4);        // version
  buf.writeUInt16LE(WIDTH, 6);    // 336
  buf.writeUInt16LE(HEIGHT, 8);   // 256
  buf.writeUInt16LE(MAX_MIP, 10); // 6
  buf.writeUInt16LE(0, 12);
  buf.writeUInt16LE(0, 14);

  const pixels = new Uint8Array(buf.buffer, buf.byteOffset + HEADER_BYTES, WIDTH * HEIGHT * 4);

  // Fill background with ambient color so unused atlas padding never bleeds black
  const [ambR, ambG, ambB] = prefilterDirection(0, 0.2, 0, 1.0, mood);
  const aR = packHdrToByte(ambR), aG = packHdrToByte(ambG), aB = packHdrToByte(ambB);
  for (let i = 0; i < WIDTH * HEIGHT; i++) {
    const o = i * 4;
    pixels[o] = aR; pixels[o + 1] = aG; pixels[o + 2] = aB; pixels[o + 3] = 255;
  }

  // Three.js CubeUV mip levels for maxMip = 6:
  // mipInt 6 (64x64, r=0.02), mipInt 5 (32x32, r=0.12), mipInt 4..(-2) (16x16, filterInt=0..6)
  const levels = [
    { mipInt: 6, filterInt: 0, faceSize: 64, roughness: 0.02 },
    { mipInt: 5, filterInt: 0, faceSize: 32, roughness: 0.12 },
    { mipInt: 4, filterInt: 0, faceSize: 16, roughness: 0.21 },
    { mipInt: 3, filterInt: 1, faceSize: 16, roughness: 0.305 },
    { mipInt: 2, filterInt: 2, faceSize: 16, roughness: 0.40 },
    { mipInt: 1, filterInt: 3, faceSize: 16, roughness: 0.54 },
    { mipInt: 0, filterInt: 4, faceSize: 16, roughness: 0.68 },
    { mipInt: -1, filterInt: 5, faceSize: 16, roughness: 0.82 },
    { mipInt: -2, filterInt: 6, faceSize: 16, roughness: 0.98 },
  ];

  for (const lvl of levels) {
    const { faceSize, filterInt, roughness } = lvl;
    const yBase = 4 * (64 - faceSize);
    const xFilterBase = filterInt * 3 * 16;

    for (let face = 0; face < 6; face++) {
      const fCol = face % 3;
      const fRow = face > 2 ? 1 : 0;
      const x0 = xFilterBase + fCol * faceSize;
      const y0 = yBase + fRow * faceSize;

      for (let ly = 0; ly < faceSize; ly++) {
        const v = Math.max(-1, Math.min(1, ((ly - 1) / (faceSize - 2)) * 2 - 1));
        for (let lx = 0; lx < faceSize; lx++) {
          const u = Math.max(-1, Math.min(1, ((lx - 1) / (faceSize - 2)) * 2 - 1));
          const [dx, dy, dz] = faceDir(face, u, v);
          const [r, g, b] = prefilterDirection(dx, dy, dz, roughness, mood);
          const off = ((y0 + ly) * WIDTH + (x0 + lx)) * 4;
          pixels[off] = packHdrToByte(r);
          pixels[off + 1] = packHdrToByte(g);
          pixels[off + 2] = packHdrToByte(b);
          pixels[off + 3] = 255;
        }
      }
    }
  }

  return buf;
}

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const mood of ['morning', 'afternoon', 'dusk', 'night']) {
  const t0 = Date.now();
  const buf = generateCubeUvAtlas(mood);
  const outPath = path.join(OUT_DIR, `${mood}_pmrem.cub`);
  fs.writeFileSync(outPath, buf);
  console.log(`[HDRI-PMREM] Wrote ${path.relative(process.cwd(), outPath)} (${(buf.length / 1024).toFixed(1)} KB, 336x256 maxMip=6) in ${Date.now() - t0}ms`);
}
