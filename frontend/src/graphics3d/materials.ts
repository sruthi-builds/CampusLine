import * as THREE from 'three';

/**
 * Cross-platform Procedural PBR DataTexture & Contact-Shadow Library (Zero DOM / Zero Network).
 * All textures use raw RGBA8 Uint8Array buffers (`UnsignedByteType`, `flipY = false`, power-of-two)
 * so Albedo, Normal, Roughness, Metalness, Baked Ambient Occlusion, Soft Contact Shadows, and
 * Selective Bloom Halos work identically on iOS 27 (expo-gl OpenGL ES 3.0), Android, and Web.
 */

const textureCache = new Map<string, THREE.DataTexture>();

function hash2(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function smoothNoise(x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi);
  const b = hash2(xi + 1, yi);
  const c = hash2(xi, yi + 1);
  const d = hash2(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function fbm(x: number, y: number, octaves = 3): number {
  let val = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    val += smoothNoise(x * freq, y * freq) * amp;
    freq *= 2.02;
    amp *= 0.5;
  }
  return val;
}

function makeCachedDataTexture(
  key: string,
  size: number,
  fillPixel: (x: number, y: number, u: number, v: number) => [number, number, number, number],
  opts?: {
    repeatX?: number;
    repeatY?: number;
    isColor?: boolean;
    clamp?: boolean;
    generateMipmaps?: boolean;
  }
): THREE.DataTexture {
  const repeatX = opts?.repeatX ?? 1;
  const repeatY = opts?.repeatY ?? 1;
  const isColor = opts?.isColor ?? true;
  const clamp = opts?.clamp ?? false;
  const genMips = opts?.generateMipmaps ?? !clamp;

  const cacheKey = `${key}_${size}_${repeatX}_${repeatY}_${clamp ? 'c' : 'r'}`;
  const hit = textureCache.get(cacheKey);
  if (hit) return hit;

  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const [r, g, b, a] = fillPixel(x, y, x / size, y / size);
      data[idx] = Math.max(0, Math.min(255, Math.round(r)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      data[idx + 3] = Math.max(0, Math.min(255, Math.round(a)));
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.wrapT = clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.flipY = false;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.generateMipmaps = genMips;
  tex.minFilter = genMips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  textureCache.set(cacheKey, tex);
  return tex;
}

function heightToNormal(
  u: number,
  v: number,
  size: number,
  strength: number,
  heightFn: (a: number, b: number) => number
): [number, number, number, number] {
  const eps = 1 / size;
  const dx = (heightFn(u + eps, v) - heightFn(u - eps, v)) * strength;
  const dy = (heightFn(u, v + eps) - heightFn(u, v - eps)) * strength;
  const nx = -dx;
  const ny = -dy;
  const nz = 1.0;
  const invLen = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
  return [
    (nx * invLen * 0.5 + 0.5) * 255,
    (ny * invLen * 0.5 + 0.5) * 255,
    (nz * invLen * 0.5 + 0.5) * 255,
    255,
  ];
}

// ===========================================================================
// 1. ALBEDO / DIFFUSE TEXTURES
// ===========================================================================

/** Rich walnut / mahogany counter wood grain texture */
export function getWalnutWoodTexture(repeatX = 2, repeatY = 1): THREE.DataTexture {
  return makeCachedDataTexture(
    'walnut_wood',
    128,
    (_x, _y, u, v) => {
      const n = fbm(u * 10, v * 3.5, 3);
      const ring = Math.sin((v * 26 + n * 5.2) * Math.PI) * 0.5 + 0.5;
      const grain = 0.72 + ring * 0.28 + (hash2(_x, _y) - 0.5) * 0.05;
      return [108 * grain, 58 * grain, 30 * grain, 255];
    },
    { repeatX, repeatY, isColor: true }
  );
}

/** Cream & warm-gold veined station marble counter top */
export function getMarbleTexture(isDark: boolean, repeatX = 2, repeatY = 2): THREE.DataTexture {
  return makeCachedDataTexture(
    isDark ? 'marble_dark' : 'marble_light',
    128,
    (_x, _y, u, v) => {
      const turb = fbm(u * 6, v * 6, 4);
      const vein = Math.pow(Math.abs(Math.sin((u * 4 + v * 3 + turb * 3.2) * Math.PI)), 0.35);
      if (isDark) {
        const base = 42 + vein * 42;
        return [base * 1.04, base * 0.98, base * 1.08, 255];
      }
      const base = 216 + vein * 34;
      return [base, base * 0.95, base * 0.86, 255];
    },
    { repeatX, repeatY, isColor: true }
  );
}

/** Stone / architectural concrete station platform pavers with subtle grout lines & weathering */
export function getPlatformConcreteTexture(isDark: boolean, repeatX = 6, repeatY = 12): THREE.DataTexture {
  return makeCachedDataTexture(
    isDark ? 'concrete_dark' : 'concrete_light',
    128,
    (x, y, u, v) => {
      const speckle = fbm(u * 18, v * 18, 3);
      const wear = fbm(u * 4, v * 4, 2);
      const isGrout = x % 64 < 2 || y % 64 < 2;
      const base = isDark ? 46 + speckle * 22 + wear * 10 : 186 + speckle * 26 + wear * 10;
      const f = isGrout ? 0.62 : 1.0;
      return [base * f, base * 0.96 * f, base * 0.90 * f, 255];
    },
    { repeatX, repeatY, isColor: true }
  );
}

/** City building facade window grid (rich warm golden-amber windows at night, heritage glazing by day) */
export function getBuildingFacadeTexture(isDark: boolean, repeatX = 2, repeatY = 4): THREE.DataTexture {
  return makeCachedDataTexture(
    isDark ? 'facade_night_gold_v2' : 'facade_day_v2',
    128,
    (x, y) => {
      const col = Math.floor(x / 16);
      const row = Math.floor(y / 16);
      const lx = x % 16;
      const ly = y % 16;
      const inWin = lx >= 3 && lx <= 12 && ly >= 4 && ly <= 13;
      if (!inWin) {
        return isDark ? [18, 26, 44, 255] : [196, 184, 165, 255];
      }
      const litChance = hash2(col * 3.1 + 7, row * 5.7 + 13);
      const warmth = hash2(col * 9.3 + 2, row * 2.1 + 5);
      if (isDark) {
        if (litChance > 0.36) {
          // Rich honey-gold, warm champagne, and soft amber interior glow
          const bright = 0.78 + litChance * 0.22;
          const r = (255 - warmth * 12) * bright;
          const g = (206 - warmth * 34) * bright;
          const b = (106 - warmth * 36) * bright;
          return [r, g, b, 255];
        }
        return [14, 24, 46, 255];
      }
      const tint = 0.85 + litChance * 0.15;
      return [120 * tint, 156 * tint, 188 * tint, 255];
    },
    { repeatX, repeatY, isColor: true }
  );
}

/** Crisp cream parchment / boarding ticket paper texture with gold trim */
export function getTicketPaperTexture(): THREE.DataTexture {
  return makeCachedDataTexture(
    'ticket_paper',
    64,
    (x, y, u, v) => {
      const fiber = fbm(u * 24, v * 24, 2) * 14;
      const border = x < 4 || x > 59 || y < 4 || y > 59;
      if (border) return [224, 168, 56, 255];
      const headerBand = y > 46 && y < 56;
      if (headerBand) return [18, 42, 82, 255];
      return [248 - fiber, 238 - fiber, 208 - fiber, 255];
    },
    { repeatX: 1, repeatY: 1, isColor: true }
  );
}

// ===========================================================================
// 2. NORMAL MAPS (Fine Surface Micro-Geometry without High Poly Counts)
// ===========================================================================

/** Brushed structural metal + subtle bolt/seam grooves for London Eye steel, spokes & train hull */
export function getBrushedMetalNormalTexture(repeatX = 3, repeatY = 3): THREE.DataTexture {
  return makeCachedDataTexture(
    'metal_brushed_normal',
    128,
    (_x, _y, u, v) =>
      heightToNormal(u, v, 128, 1.35, (a, b) => {
        const streak = fbm(a * 4.0, b * 36.0, 3) * 0.45;
        const seam = Math.abs(((b * 4) % 1) - 0.5) < 0.03 ? -0.35 : 0;
        const rivetCellX = (a * 8) % 1;
        const rivetCellY = (b * 4) % 1;
        const dx = rivetCellX - 0.5;
        const dy = rivetCellY - 0.14;
        const rivet = dx * dx + dy * dy < 0.012 ? 0.45 : 0;
        return streak + seam + rivet;
      }),
    { repeatX, repeatY, isColor: false }
  );
}

/** Architectural concrete paver relief & weathered surface grain normal map */
export function getConcreteNormalTexture(repeatX = 6, repeatY = 12): THREE.DataTexture {
  return makeCachedDataTexture(
    'concrete_normal',
    128,
    (_x, _y, u, v) =>
      heightToNormal(u, v, 128, 1.5, (a, b) => {
        const gx = Math.min((a * 2) % 1, 1 - ((a * 2) % 1));
        const gy = Math.min((b * 2) % 1, 1 - ((b * 2) % 1));
        const grout = gx < 0.025 || gy < 0.025 ? -0.45 : 0;
        return fbm(a * 22, b * 22, 3) * 0.55 + grout;
      }),
    { repeatX, repeatY, isColor: false }
  );
}

/** Fine walnut / mahogany grain relief normal map for ticket office & carriage wood */
export function getWoodNormalTexture(repeatX = 2, repeatY = 1): THREE.DataTexture {
  return makeCachedDataTexture(
    'wood_normal',
    128,
    (_x, _y, u, v) =>
      heightToNormal(u, v, 128, 1.1, (a, b) => {
        const n = fbm(a * 10, b * 3.5, 3);
        return Math.sin((b * 26 + n * 5.2) * Math.PI) * 0.35 + fbm(a * 28, b * 6, 2) * 0.25;
      }),
    { repeatX, repeatY, isColor: false }
  );
}

/** Recessed window mullions & stone masonry facade normal map */
export function getBuildingNormalTexture(repeatX = 2, repeatY = 4): THREE.DataTexture {
  return makeCachedDataTexture(
    'building_normal',
    128,
    (_x, _y, u, v) =>
      heightToNormal(u, v, 128, 1.4, (a, b) => {
        const lx = (a * 8) % 1;
        const ly = (b * 8) % 1;
        const inWin = lx >= 0.18 && lx <= 0.80 && ly >= 0.24 && ly <= 0.82;
        return (inWin ? -0.55 : 0.12) + fbm(a * 16, b * 16, 2) * 0.15;
      }),
    { repeatX, repeatY, isColor: false }
  );
}

/** Thames water ripple normal map (tangent-space RGB normals) */
export function getWaterNormalTexture(repeatX = 12, repeatY = 12): THREE.DataTexture {
  return makeCachedDataTexture(
    'water_normal',
    128,
    (_x, _y, u, v) =>
      heightToNormal(u, v, 128, 1.9, (a, b) =>
        Math.sin(a * Math.PI * 10 + b * Math.PI * 4) * 0.35 +
        Math.cos(a * Math.PI * 6 - b * Math.PI * 14) * 0.35 +
        fbm(a * 14, b * 14, 3) * 0.65
      ),
    { repeatX, repeatY, isColor: false }
  );
}

// ===========================================================================
// 3. ROUGHNESS & METALNESS MAPS (Material Micro-Variation)
// ===========================================================================

/** Brushed champagne-gold / metallic roughness variation (0.14 - 0.34) */
export function getBrushedMetalRoughnessTexture(repeatX = 3, repeatY = 3): THREE.DataTexture {
  return makeCachedDataTexture(
    'metal_roughness',
    128,
    (_x, _y, u, v) => {
      const brush = fbm(u * 6, v * 34, 3);
      const patina = fbm(u * 4, v * 4, 2);
      const rough = 0.14 + brush * 0.14 + patina * 0.08;
      const c = Math.round(Math.min(1, Math.max(0.08, rough)) * 255);
      return [c, c, c, 255];
    },
    { repeatX, repeatY, isColor: false }
  );
}

/** Architectural metalness variation map (differentiates polished steel/gold ribs vs matte joints) */
export function getArchitecturalMetalnessTexture(repeatX = 3, repeatY = 3): THREE.DataTexture {
  return makeCachedDataTexture(
    'arch_metalness',
    128,
    (_x, _y, u, v) => {
      const seam = Math.abs(((v * 4) % 1) - 0.5) < 0.04 ? 0.58 : 0.92;
      const micro = (fbm(u * 10, v * 10, 2) - 0.5) * 0.12;
      const m = Math.min(0.98, Math.max(0.45, seam + micro));
      const c = Math.round(m * 255);
      return [c, c, c, 255];
    },
    { repeatX, repeatY, isColor: false }
  );
}

/** Worn concrete roughness map (foot-polished paths vs matte stone pavers: 0.55 - 0.92) */
export function getConcreteRoughnessTexture(repeatX = 6, repeatY = 12): THREE.DataTexture {
  return makeCachedDataTexture(
    'concrete_roughness',
    128,
    (x, y, u, v) => {
      const isGrout = x % 64 < 2 || y % 64 < 2;
      const wear = fbm(u * 8, v * 8, 3);
      const r = isGrout ? 0.94 : 0.58 + wear * 0.30;
      const c = Math.round(r * 255);
      return [c, c, c, 255];
    },
    { repeatX, repeatY, isColor: false }
  );
}

/** Subtle architectural glass roughness imperfection map (0.04 - 0.14) */
export function getGlassRoughnessTexture(): THREE.DataTexture {
  return makeCachedDataTexture(
    'glass_roughness',
    64,
    (_x, _y, u, v) => {
      const haze = fbm(u * 7, v * 7, 3);
      const r = 0.04 + haze * 0.10;
      const c = Math.round(r * 255);
      return [c, c, c, 255];
    },
    { repeatX: 1, repeatY: 1, isColor: false }
  );
}

// ===========================================================================
// 4. BAKED AMBIENT OCCLUSION (AO), SOFT CONTACT SHADOWS & BLOOM HALOS
// ===========================================================================

/** Precomputed seam & corner ambient occlusion map (bright center, soft natural contact darkening at borders) */
export function getBakedCornerAoTexture(): THREE.DataTexture {
  return makeCachedDataTexture(
    'baked_corner_ao',
    64,
    (_x, _y, u, v) => {
      const edgeX = Math.min(u, 1 - u);
      const edgeY = Math.min(v, 1 - v);
      const edge = Math.min(edgeX, edgeY);
      const ao = 0.56 + 0.44 * Math.min(1, edge / 0.16);
      const micro = (fbm(u * 10, v * 10, 2) - 0.5) * 0.05;
      const c = Math.round(Math.min(1, Math.max(0.45, ao + micro)) * 255);
      return [c, c, c, 255];
    },
    { repeatX: 1, repeatY: 1, isColor: false, clamp: true }
  );
}

/** Smooth radial Gaussian contact shadow alpha texture (native-safe grounded shadow without shadow FBOs!) */
export function getSoftContactShadowTexture(): THREE.DataTexture {
  return makeCachedDataTexture(
    'soft_contact_shadow',
    64,
    (_x, _y, u, v) => {
      const dx = (u - 0.5) * 2;
      const dy = (v - 0.5) * 2;
      const r2 = dx * dx + dy * dy;
      const alpha = r2 >= 1 ? 0 : Math.pow(1 - r2, 2.2) * 0.72;
      return [6, 10, 22, Math.round(alpha * 255)];
    },
    { clamp: true, isColor: true, generateMipmaps: false }
  );
}

/** Smooth inverse-square selective additive bloom halo texture for lights, sun glow, and rim bulbs */
export function getAdditiveGlowTexture(): THREE.DataTexture {
  return makeCachedDataTexture(
    'additive_bloom_halo',
    64,
    (_x, _y, u, v) => {
      const dx = (u - 0.5) * 2;
      const dy = (v - 0.5) * 2;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist >= 1) return [0, 0, 0, 0];
      const core = Math.exp(-dist * dist * 8.5);
      const halo = Math.pow(Math.max(0, 1 - dist), 2.6) * 0.55;
      const inten = Math.min(1, core + halo);
      const c = Math.round(inten * 255);
      return [c, c, c, c];
    },
    { clamp: true, isColor: true, generateMipmaps: false }
  );
}

// ===========================================================================
// 5. GEOMETRY & CONTACT-SHADOW HELPERS
// ===========================================================================

/** Copies `uv` to `uv1` on a BufferGeometry so Three.js `aoMap` renders with zero missing-UV warnings */
export function ensureUv2<T extends THREE.BufferGeometry>(geo: T): T {
  if (geo.attributes.uv && !geo.attributes.uv1) {
    geo.setAttribute('uv1', geo.attributes.uv);
  }
  return geo;
}

/** Creates a grounded soft contact-shadow decal plane resting cleanly above any horizontal surface */
export function createContactShadowMesh(
  width: number,
  depth: number,
  opacity = 0.52
): THREE.Mesh {
  const mat = new THREE.MeshBasicMaterial({
    map: getSoftContactShadowTexture(),
    transparent: true,
    opacity,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, depth), mat);
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
}

/** Helper to safely dispose a Three.js object subtree without disposing shared cached GLB assets or DataTextures */
export function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry && !mesh.geometry.userData?.sharedAsset) {
      mesh.geometry.dispose();
    }
    if (mesh.material) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (!m.userData?.sharedAsset) {
          m.dispose();
        }
      }
    }
  });
}

// ===========================================================================
// 6. HIGH/ULTRA ANISOTROPY & RICH LONDON / RAILWAY / FUJI PBR TEXTURE SUITE
// ===========================================================================

let currentGlobalAnisotropy = 4;

/** Applies HIGH (4) vs ULTRA (8) anisotropic filtering across all cached PBR DataTextures */
export function setGlobalTextureAnisotropy(anisotropy: number): void {
  currentGlobalAnisotropy = Math.max(1, Math.min(16, Math.round(anisotropy)));
  for (const tex of textureCache.values()) {
    if (tex.generateMipmaps) {
      tex.anisotropy = currentGlobalAnisotropy;
      tex.needsUpdate = true;
    }
  }
}

/** Victorian Red-Brick London Terrace Facade (offset brick shades, white window frames, sills, night warm glow) */
export function getVictorianBrickTexture(isDark: boolean, repeatX = 2, repeatY = 3): THREE.DataTexture {
  return makeCachedDataTexture(
    `victorian_brick_${isDark ? 'night' : 'day'}`,
    128,
    (x, y, u, v) => {
      const row = Math.floor(y / 8);
      const bx = (x + (row % 2) * 8) % 16;
      const by = y % 8;
      const mortar = bx === 0 || by === 0;

      // Windows on 2x3 architectural bays with white Victorian mullions & stone sills
      const wx = (x % 64) / 64;
      const wy = (y % 42) / 42;
      const inFrame = wx > 0.18 && wx < 0.82 && wy > 0.16 && wy < 0.84;
      const inGlass = wx > 0.23 && wx < 0.77 && wy > 0.22 && wy < 0.78;
      const isMullion = Math.abs(wx - 0.5) < 0.025 || Math.abs(wy - 0.5) < 0.03;
      const isSill = wx > 0.14 && wx < 0.86 && wy >= 0.10 && wy <= 0.16;

      if (isSill) {
        return isDark ? [92, 86, 78, 255] : [224, 216, 202, 255];
      }
      if (inGlass && !isMullion) {
        const winSeed = hash2(Math.floor(x / 64) + 3, Math.floor(y / 42) + 7);
        if (isDark) {
          if (winSeed > 0.34) {
            const warm = 0.78 + winSeed * 0.22;
            return [Math.round(255 * warm), Math.round(194 * warm), Math.round(92 * warm), 255];
          }
          return [18, 28, 52, 255];
        }
        return [58, 86, 114, 255];
      }
      if (inFrame) {
        return isDark ? [115, 112, 108, 255] : [242, 238, 228, 255];
      }
      if (mortar) {
        return isDark ? [48, 42, 42, 255] : [182, 170, 154, 255];
      }
      const shade = hash2(Math.floor((x + (row % 2) * 8) / 16), row);
      const grime = fbm(u * 6, v * 6, 2) * 18;
      if (isDark) {
        return [
          Math.max(24, Math.round(88 + shade * 30 - grime)),
          Math.max(16, Math.round(40 + shade * 16 - grime * 0.7)),
          Math.max(16, Math.round(36 + shade * 12 - grime * 0.6)),
          255,
        ];
      }
      return [
        Math.round(142 + shade * 38 - grime),
        Math.round(62 + shade * 20 - grime * 0.7),
        Math.round(48 + shade * 14 - grime * 0.6),
        255,
      ];
    },
    { repeatX, repeatY, isColor: true }
  );
}

/** Offset Victorian Brick Mortar & Recessed Window Normal Map */
export function getBrickNormalTexture(repeatX = 2, repeatY = 3): THREE.DataTexture {
  return makeCachedDataTexture(
    'victorian_brick_normal',
    128,
    (_x, _y, u, v) =>
      heightToNormal(u, v, 128, 2.2, (a, b) => {
        const row = Math.floor(b * 16);
        const bx = ((a * 8) + (row % 2) * 0.5) % 1;
        const by = (b * 16) % 1;
        const mortar = bx < 0.08 || by < 0.12 ? -0.45 : 0.2;
        const wx = (a * 2) % 1;
        const wy = (b * 3) % 1;
        const recessed = wx > 0.22 && wx < 0.78 && wy > 0.22 && wy < 0.78 ? -0.65 : 0.0;
        return mortar + recessed + fbm(a * 14, b * 14, 2) * 0.14;
      }),
    { repeatX, repeatY, isColor: false }
  );
}

/** Portland / Bath Limestone Civic Building Facade (carved courses, cornices, dark arched windows) */
export function getLimestoneFacadeTexture(isDark: boolean, repeatX = 2, repeatY = 3): THREE.DataTexture {
  return makeCachedDataTexture(
    `limestone_civic_${isDark ? 'night' : 'day'}`,
    128,
    (x, y, u, v) => {
      const course = y % 16 === 0 || (x + Math.floor(y / 16) * 16) % 32 === 0;
      const wx = (x % 32) / 32;
      const wy = (y % 42) / 42;
      const isWin = wx > 0.26 && wx < 0.74 && wy > 0.18 && wy < 0.80;
      const isCornice = y % 42 < 3;
      const grime = fbm(u * 7, v * 9, 3) * 24;

      if (isWin) {
        const lit = isDark && hash2(Math.floor(x / 32) + 9, Math.floor(y / 42) + 2) > 0.42;
        if (lit) return [248, 196, 98, 255];
        return isDark ? [20, 28, 46, 255] : [48, 66, 86, 255];
      }
      if (isCornice) {
        return isDark ? [118, 108, 92, 255] : [234, 224, 202, 255];
      }
      const base = course ? -14 : 0;
      if (isDark) {
        return [
          Math.max(40, Math.round(108 + base - grime * 0.6)),
          Math.max(36, Math.round(98 + base - grime * 0.6)),
          Math.max(32, Math.round(84 + base - grime * 0.5)),
          255,
        ];
      }
      return [
        Math.round(218 + base - grime),
        Math.round(205 + base - grime),
        Math.round(180 + base - grime * 0.9),
        255,
      ];
    },
    { repeatX, repeatY, isColor: true }
  );
}

/** Modern London Blue-Green Glass Skyscraper Curtain Wall with Mullions & Warm Night Office Floors */
export function getGlassTowerTexture(isDark: boolean, repeatX = 2, repeatY = 4): THREE.DataTexture {
  return makeCachedDataTexture(
    `glass_tower_${isDark ? 'night' : 'day'}`,
    128,
    (x, y, u, v) => {
      const mx = x % 16;
      const my = y % 16;
      const isMullion = mx < 2 || my < 2;
      if (isMullion) {
        return isDark ? [26, 36, 54, 255] : [62, 82, 98, 255];
      }
      const floorBand = Math.floor(y / 16);
      const colBand = Math.floor(x / 16);
      const seed = hash2(colBand + 17, floorBand + 3);
      const skyGrad = fbm(u * 4, v * 4, 2) * 28;
      if (isDark) {
        if (seed > 0.52) {
          const w = 0.72 + (seed - 0.52) * 0.58;
          return [Math.round(245 * w), Math.round(192 * w), Math.round(108 * w), 255];
        }
        return [Math.round(18 + skyGrad * 0.3), Math.round(42 + skyGrad * 0.5), Math.round(68 + skyGrad * 0.6), 255];
      }
      return [
        Math.round(58 + skyGrad * 0.9),
        Math.round(126 + skyGrad * 1.1),
        Math.round(146 + skyGrad * 1.2),
        255,
      ];
    },
    { repeatX, repeatY, isColor: true }
  );
}

/** Weathered Thames Industrial Warehouse Brick + Steel Loading Bays */
export function getWarehouseFacadeTexture(isDark: boolean, repeatX = 2, repeatY = 2): THREE.DataTexture {
  return makeCachedDataTexture(
    `warehouse_facade_${isDark ? 'night' : 'day'}`,
    128,
    (x, y, u, v) => {
      const wx = (x % 42) / 42;
      const wy = (y % 42) / 42;
      const inPane = wx > 0.16 && wx < 0.84 && wy > 0.20 && wy < 0.80;
      const gridBar = Math.abs(wx - 0.5) < 0.03 || Math.abs(wy - 0.5) < 0.03;
      const grime = fbm(u * 8, v * 8, 3) * 32;
      if (inPane && !gridBar) {
        const lit = isDark && hash2(Math.floor(x / 42), Math.floor(y / 42)) > 0.5;
        return lit ? [242, 178, 86, 255] : isDark ? [16, 22, 34, 255] : [44, 54, 66, 255];
      }
      if (inPane && gridBar) return [38, 42, 48, 255];
      if (isDark) {
        return [
          Math.max(22, Math.round(68 - grime * 0.5)),
          Math.max(18, Math.round(50 - grime * 0.45)),
          Math.max(18, Math.round(44 - grime * 0.4)),
          255,
        ];
      }
      return [
        Math.max(52, Math.round(118 - grime)),
        Math.max(40, Math.round(86 - grime * 0.85)),
        Math.max(36, Math.round(74 - grime * 0.8)),
        255,
      ];
    },
    { repeatX, repeatY, isColor: true }
  );
}

/** London Asphalt Road Texture with Aggregate Grit, Dashed Centerline, and Double Yellow Kerb Lines */
export function getAsphaltRoadTexture(isDark: boolean, repeatX = 12, repeatY = 1): THREE.DataTexture {
  return makeCachedDataTexture(
    `asphalt_road_${isDark ? 'night' : 'day'}`,
    128,
    (x, y, u, v) => {
      const grit = (hash2(x, y) - 0.5) * 20 + fbm(u * 12, v * 12, 2) * 14;
      // Dashed white center lane divider along u at v ~ 0.5
      const centerLine = Math.abs(v - 0.5) < 0.025 && (x % 32) < 18;
      // Subtle double yellow London kerb lines near edges
      const kerbYellow = (Math.abs(v - 0.08) < 0.016 || Math.abs(v - 0.92) < 0.016);
      if (centerLine) {
        return isDark ? [176, 182, 192, 255] : [236, 238, 240, 255];
      }
      if (kerbYellow) {
        return isDark ? [168, 134, 48, 255] : [224, 182, 56, 255];
      }
      const base = isDark ? 26 : 56;
      const c = Math.max(14, Math.min(110, Math.round(base + grit)));
      return [c, c + 2, c + 6, 255];
    },
    { repeatX, repeatY, isColor: true }
  );
}

/** Promenade Stone Roughness Map with Damp Puddle Patches (smooth mirror puddles 0.14 amidst matte 0.84 granite) */
export function getPromenadePuddleRoughnessTexture(repeatX = 14, repeatY = 4): THREE.DataTexture {
  return makeCachedDataTexture(
    'promenade_puddle_rough',
    128,
    (x, y, u, v) => {
      const isGrout = x % 32 < 2 || y % 32 < 2;
      const puddleNoise = fbm(u * 4.5, v * 4.5, 3);
      const isPuddle = !isGrout && puddleNoise > 0.68;
      const r = isGrout ? 0.96 : isPuddle ? 0.14 : 0.64 + fbm(u * 9, v * 9, 2) * 0.24;
      const c = Math.round(r * 255);
      return [c, c, c, 255];
    },
    { repeatX, repeatY, isColor: false }
  );
}

/** Heritage Diamond-Patterned Luxury Railway Carriage Carpet */
export function getHeritageCarpetTexture(repeatX = 2, repeatY = 10): THREE.DataTexture {
  return makeCachedDataTexture(
    'heritage_carpet',
    128,
    (x, y, u, v) => {
      const border = u < 0.10 || u > 0.90;
      const goldStripe = (u > 0.10 && u < 0.15) || (u > 0.85 && u < 0.90);
      const weave = (hash2(x, y) - 0.5) * 14;
      if (goldStripe) {
        return [Math.round(196 + weave), Math.round(152 + weave), Math.round(62 + weave), 255];
      }
      if (border) {
        return [Math.round(58 + weave), Math.round(18 + weave), Math.round(22 + weave), 255];
      }
      const dx = Math.abs(((x % 32) / 32) - 0.5);
      const dy = Math.abs(((y % 32) / 32) - 0.5);
      const diamond = Math.abs(dx + dy - 0.42) < 0.06;
      if (diamond) {
        return [Math.round(176 + weave), Math.round(134 + weave), Math.round(56 + weave), 255];
      }
      return [Math.round(108 + weave), Math.round(26 + weave), Math.round(32 + weave), 255];
    },
    { repeatX, repeatY, isColor: true }
  );
}

/** Buttoned Plush Velvet Normal Map for Luxury Carriage Seats */
export function getVelvetNormalTexture(repeatX = 3, repeatY = 3): THREE.DataTexture {
  return makeCachedDataTexture(
    'velvet_tufted_normal',
    128,
    (_x, _y, u, v) =>
      heightToNormal(u, v, 128, 2.0, (a, b) => {
        const fx = ((a * 4) % 1) - 0.5;
        const fy = ((b * 4) % 1) - 0.5;
        const d = Math.hypot(fx, fy);
        // Tufted dimple at button center + soft pillow cushion dome
        const tuft = Math.min(1, d * 2.4) * 0.45 - Math.exp(-d * d * 40) * 0.65;
        return tuft + fbm(a * 24, b * 24, 2) * 0.08;
      }),
    { repeatX, repeatY, isColor: false }
  );
}

/** Soft Billowing Steam Puff Texture for Vintage British Express Locomotive Chimney & Pistons */
export function getSteamPuffTexture(): THREE.DataTexture {
  return makeCachedDataTexture(
    'steam_puff',
    64,
    (_x, _y, u, v) => {
      const dx = (u - 0.5) * 2;
      const dy = (v - 0.5) * 2;
      const dist = Math.hypot(dx, dy);
      if (dist >= 1) return [240, 244, 248, 0];
      const wisp = fbm(u * 4.2 + 1.1, v * 4.2 + 2.7, 3);
      const alpha = Math.pow(Math.max(0, 1 - dist), 1.7) * (0.52 + wisp * 0.48);
      return [238, 242, 246, Math.round(Math.min(1, alpha) * 210)];
    },
    { clamp: true, isColor: true, generateMipmaps: false }
  );
}

/** Soft Delicate Pink Sakura Blossom Petal Texture for Mount Fuji Train Journey */
export function getSakuraPetalTexture(): THREE.DataTexture {
  return makeCachedDataTexture(
    'sakura_petal',
    32,
    (_x, _y, u, v) => {
      const dx = (u - 0.5) * 2;
      const dy = (v - 0.5) * 2;
      const notch = dy > 0.45 && Math.abs(dx) < 0.25 ? 1 : 0;
      const inside = (dx * dx) / 0.58 + (dy * dy) / 0.86 < 1.0 && !notch;
      if (!inside) return [255, 200, 218, 0];
      const blush = Math.max(0, 1 - (dy + 0.6) * 0.65);
      return [255, Math.round(192 + blush * 42), Math.round(212 + blush * 30), 235];
    },
    { clamp: true, isColor: true, generateMipmaps: false }
  );
}

