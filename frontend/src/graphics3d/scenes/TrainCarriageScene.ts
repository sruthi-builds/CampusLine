import * as THREE from 'three';
import {
  applyFresnelRimEnhancement,
  attachPrecomputedEnvironment,
  cloneGlbInstance,
  createBloomHaloSprite,
  createContactShadowMesh,
  disposeObject3D,
  enhanceGlbCharacterMaterial,
  ensureUv2,
  getBakedCornerAoTexture,
  getBrushedMetalNormalTexture,
  getBrushedMetalRoughnessTexture,
  getBuildingFacadeTexture,
  getBuildingNormalTexture,
  getConcreteNormalTexture,
  getConcreteRoughnessTexture,
  getGlassRoughnessTexture,
  getHeritageCarpetTexture,
  getSakuraPetalTexture,
  getSteamPuffTexture,
  getVelvetNormalTexture,
  getWalnutWoodTexture,
  getWoodNormalTexture,
  loadGlbAsset,
  type Scene3DContext,
  type Scene3DController,
} from '../index';

export type ForumLightingMode = 'public' | 'private_visible' | 'private_hidden';

export interface TrainCarriageSharedState {
  /** Increment ONLY on confirmed sent message -> launches 900ms origami aeroplane out the window! */
  planeLaunchKey: number;
  /** Interior ambient accent mood: public=warm amber, private_visible=teal, private_hidden=violet */
  forumVisibility?: ForumLightingMode;
}

const ROUTE_LENGTH = 1600; // Full 5-minute continuous round trip (Fuji -> Rice -> Town -> Station -> City -> Terminus -> Tunnel -> Fuji)
const ROUND_TRIP_SECONDS = 300;
const PLANE_DURATION = 0.92; // ~900ms crisp Bezier flight through nearest panoramic window!

const VIS_COLORS: Record<ForumLightingMode, number> = {
  public: 0xffc857, // Warm golden amber
  private_visible: 0x38bdf8, // Refined ocean teal
  private_hidden: 0xa78bfa, // Atmospheric midnight violet
};

/**
 * Builds a high-resolution sculpted Mount Fuji volcanic peak geometry with:
 * - Authentic graceful concave catenary slopes widening toward forested plains
 * - Recessed summit volcanic crater caldera rim
 * - Radial volcanic ridges and erosion gullies (couloirs)
 * - Irregular snowline vertex colours trailing naturally deeper down gullies than sunlit ridges
 */
function buildRealisticMountFujiGeometry(radialSegs = 64, heightSegs = 34): THREE.BufferGeometry {
  const cols = radialSegs + 1;
  const rows = heightSegs + 1;
  const vertCount = cols * rows;
  const positions = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices: number[] = [];

  const baseR = 46.5;
  const craterR = 4.4;
  const peakHeight = 29.0;
  const cPine = new THREE.Color(0x1f4932);
  const cBasalt = new THREE.Color(0x2f4362);
  const cScree = new THREE.Color(0x475569);
  const cSnowSun = new THREE.Color(0xf8fbff);
  const cSnowShadow = new THREE.Color(0xdbe8f9);
  const tmpColor = new THREE.Color();

  let vi = 0;
  for (let iy = 0; iy <= heightSegs; iy++) {
    const h = iy / heightSegs;
    for (let ir = 0; ir <= radialSegs; ir++) {
      const u = ir / radialSegs;
      const theta = u * Math.PI * 2;

      // Multi-frequency radial ridges & erosion gullies radiating from summit
      const gully =
        Math.sin(theta * 7.0 + 0.35) * 0.46 +
        Math.sin(theta * 15.0 - 1.15) * 0.28 +
        Math.sin(theta * 27.0 + h * 3.1) * 0.16 +
        Math.cos(theta * 41.0 - h * 4.8) * 0.08;

      let r: number;
      let y: number;
      if (h <= 0.94) {
        const s = h / 0.94;
        // Classic Mount Fuji sweeping concave catenary silhouette
        r = craterR + (baseR - craterR) * Math.pow(1.0 - s, 1.62);
        const ridgeAmp = Math.sin(s * Math.PI) * 1.65;
        r += gully * ridgeAmp;
        y = s * peakHeight + Math.sin(theta * 9.0 + s * 2.2) * 0.28 * Math.sin(s * Math.PI);
      } else {
        // Recessed summit caldera rim dipping smoothly inward
        const c = (h - 0.94) / 0.06;
        const rimWave = Math.sin(theta * 5.0 + 0.6) * 0.38 + Math.cos(theta * 11.0) * 0.16;
        r = Math.max(0.25, craterR * (1.0 - c * 0.85) + gully * 0.22 * (1.0 - c));
        y = peakHeight + rimWave * (1.0 - c) - c * 1.75;
      }

      const x = Math.cos(theta) * r;
      const z = Math.sin(theta) * r;
      positions[vi * 3] = x;
      positions[vi * 3 + 1] = y;
      positions[vi * 3 + 2] = z;
      uvs[vi * 2] = u * 4.0;
      uvs[vi * 2 + 1] = h * 3.0;

      // Natural elevation + gully-following snowline blending
      const pineToRock = THREE.MathUtils.smoothstep(h, 0.08, 0.28);
      tmpColor.copy(cPine).lerp(cBasalt, pineToRock);
      const ridgeScree = THREE.MathUtils.clamp((gully + 0.4) * 0.55, 0, 1) * THREE.MathUtils.smoothstep(h, 0.22, 0.52);
      tmpColor.lerp(cScree, ridgeScree * 0.52);

      // Snow extends significantly further down shaded gullies (gully < 0) and higher on wind-scoured ridges
      const snowStart = 0.56 + gully * 0.13 + Math.sin(theta * 11.0 + 1.6) * 0.04;
      const snowMix = THREE.MathUtils.smoothstep(h, snowStart - 0.055, snowStart + 0.055);
      if (snowMix > 0.001) {
        const gullyShade = THREE.MathUtils.clamp((-gully + 0.15) * 0.65, 0, 1);
        const snowCol = cSnowSun.clone().lerp(cSnowShadow, gullyShade * 0.72);
        tmpColor.lerp(snowCol, snowMix);
      }

      colors[vi * 3] = tmpColor.r;
      colors[vi * 3 + 1] = tmpColor.g;
      colors[vi * 3 + 2] = tmpColor.b;
      vi++;
    }
  }

  for (let iy = 0; iy < heightSegs; iy++) {
    for (let ir = 0; ir < radialSegs; ir++) {
      const a = iy * cols + ir;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices.push(a, b, c);
      indices.push(b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return ensureUv2(geo);
}

/** Merges multiple transformed non-indexed geometries into one single draw-call BufferGeometry. */
function mergeSimpleGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const nonIndexed = parts.map((g) => (g.index ? g.toNonIndexed() : g));
  let totalVerts = 0;
  for (const g of nonIndexed) totalVerts += g.attributes.position.count;

  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);

  let offset = 0;
  for (const g of nonIndexed) {
    const p = g.attributes.position;
    const n = g.attributes.normal;
    const u = g.attributes.uv;
    for (let i = 0; i < p.count; i++) {
      const o3 = (offset + i) * 3;
      const o2 = (offset + i) * 2;
      pos[o3] = p.getX(i);
      pos[o3 + 1] = p.getY(i);
      pos[o3 + 2] = p.getZ(i);
      norm[o3] = n ? n.getX(i) : 0;
      norm[o3 + 1] = n ? n.getY(i) : 1;
      norm[o3 + 2] = n ? n.getZ(i) : 0;
      uv[o2] = u ? u.getX(i) : 0;
      uv[o2 + 1] = u ? u.getY(i) : 0;
    }
    offset += p.count;
    g.dispose();
  }
  for (const g of parts) g.dispose();

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return ensureUv2(merged);
}

/** Builds a gnarled multi-branch Japanese sakura tree trunk + primary & secondary boughs in one geometry. */
function buildSakuraTreeTrunkGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const addLimb = (
    rTop: number,
    rBot: number,
    len: number,
    pos: [number, number, number],
    rot: [number, number, number]
  ) => {
    const g = new THREE.CylinderGeometry(rTop, rBot, len, 7, 1);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2]));
    m.compose(new THREE.Vector3(pos[0], pos[1], pos[2]), q, new THREE.Vector3(1, 1, 1));
    g.applyMatrix4(m);
    parts.push(g);
  };

  // Gently leaning flared root trunk
  addLimb(0.18, 0.29, 1.35, [0.02, 0.65, 0.0], [0.04, 0, -0.08]);
  addLimb(0.13, 0.18, 1.05, [0.09, 1.75, 0.02], [-0.05, 0, 0.10]);
  // 4 splayed primary boughs reaching outward into the canopy
  addLimb(0.065, 0.12, 1.45, [-0.46, 2.48, 0.26], [0.36, 0.2, 0.66]);
  addLimb(0.06, 0.115, 1.40, [0.52, 2.46, -0.22], [-0.30, -0.1, -0.68]);
  addLimb(0.055, 0.105, 1.32, [0.16, 2.58, 0.56], [0.64, 0.15, -0.20]);
  addLimb(0.055, 0.10, 1.28, [-0.22, 2.52, -0.52], [-0.62, 0.05, 0.28]);
  // 4 secondary branch forks
  addLimb(0.032, 0.062, 0.85, [-0.95, 2.95, 0.42], [0.22, 0, 0.92]);
  addLimb(0.032, 0.06, 0.82, [0.98, 2.92, -0.35], [-0.18, 0, -0.90]);
  addLimb(0.03, 0.055, 0.80, [0.28, 3.02, 0.96], [0.85, 0, -0.25]);
  addLimb(0.03, 0.055, 0.78, [-0.38, 2.96, -0.92], [-0.82, 0, 0.32]);

  return mergeSimpleGeometries(parts);
}

/** Builds an organic perturbed blossom cluster puff (non-spherical silhouette) for layered sakura canopies. */
function buildOrganicBlossomClusterGeometry(): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1.0, 1);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const lobe =
      0.86 +
      0.18 * Math.sin(x * 3.8 + y * 2.9) +
      0.12 * Math.cos(z * 4.4 - x * 2.2) +
      0.08 * Math.sin(y * 5.2 + z * 3.1);
    pos.setXYZ(i, x * lobe * 1.15, y * lobe * 0.74, z * lobe * 1.12);
  }
  geo.computeVertexNormals();
  return geo;
}

/** Creates an HDRI-style procedural atmospheric sky dome ShaderMaterial (Rayleigh gradient + sun/moon + wispy cirrus + stars). */
function createAlpineSkyDomeMaterial(isDark: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uNightMix: { value: isDark ? 1.0 : 0.0 },
      uTime: { value: 0.0 },
      uSunDir: { value: new THREE.Vector3(-0.62, 0.36, -0.69).normalize() },
    },
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vWorldDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uNightMix;
      uniform float uTime;
      uniform vec3 uSunDir;
      varying vec3 vWorldDir;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      float cloudNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = hash21(i);
        float b = hash21(i + vec2(1.0, 0.0));
        float c = hash21(i + vec2(0.0, 1.0));
        float d = hash21(i + vec2(1.0, 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }

      void main() {
        vec3 dir = normalize(vWorldDir);
        float elev = clamp(dir.y, -0.15, 1.0);
        float hGrad = pow(clamp(elev, 0.0, 1.0), 0.55);

        // Day alpine sky: rich crisp zenith blue -> airy alpine cyan -> warm pearlescent golden horizon haze
        vec3 dayZenith = vec3(0.14, 0.42, 0.80);
        vec3 dayMid = vec3(0.42, 0.72, 0.94);
        vec3 dayHorizon = vec3(0.92, 0.91, 0.87);
        vec3 dayCol = mix(dayHorizon, dayMid, smoothstep(0.0, 0.34, elev));
        dayCol = mix(dayCol, dayZenith, smoothstep(0.28, 0.92, hGrad));

        // Night alpine sky: deep starry indigo zenith -> cool slate horizon -> subtle Fuji horizon glow
        vec3 nightZenith = vec3(0.02, 0.05, 0.14);
        vec3 nightMid = vec3(0.06, 0.11, 0.24);
        vec3 nightHorizon = vec3(0.13, 0.19, 0.33);
        vec3 nightCol = mix(nightHorizon, nightMid, smoothstep(0.0, 0.36, elev));
        nightCol = mix(nightCol, nightZenith, smoothstep(0.32, 0.92, hGrad));

        vec3 col = mix(dayCol, nightCol, uNightMix);

        // Solar Mie glow + disc (Day) / Silver Lunar Halo (Night)
        float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
        float mieDay = pow(sunDot, 7.0) * 0.32 + pow(sunDot, 48.0) * 0.48 + smoothstep(0.9975, 0.9994, sunDot) * 1.1;
        float mieNight = pow(sunDot, 16.0) * 0.22 + smoothstep(0.9985, 0.9996, sunDot) * 0.85;
        col += vec3(1.0, 0.92, 0.76) * mieDay * (1.0 - uNightMix);
        col += vec3(0.76, 0.86, 1.0) * mieNight * uNightMix;

        // Subtle high-altitude cirrus cloud wisps drifting lazily over Mount Fuji
        if (dir.y > 0.03) {
          vec2 cUv = dir.xz / (dir.y + 0.24) * 1.65 + vec2(uTime * 0.012, uTime * 0.004);
          float c1 = cloudNoise(cUv);
          float c2 = cloudNoise(cUv * 2.3 + vec2(4.1, -2.7));
          float wisps = smoothstep(0.56, 0.86, c1 * 0.65 + c2 * 0.35) * smoothstep(0.03, 0.25, dir.y) * (1.0 - smoothstep(0.62, 0.96, dir.y));
          vec3 cloudTint = mix(vec3(1.0, 0.99, 0.97), vec3(0.24, 0.32, 0.48), uNightMix);
          col = mix(col, cloudTint, wisps * mix(0.52, 0.24, uNightMix));
        }

        // Crisp subtle stars in night sky
        if (uNightMix > 0.15 && dir.y > 0.10) {
          vec2 sCell = floor(dir.xz / (dir.y + 0.35) * 95.0);
          float starSeed = hash21(sCell);
          float star = smoothstep(0.9935, 0.999, starSeed) * smoothstep(0.10, 0.42, dir.y);
          float twinkle = 0.72 + 0.28 * sin(uTime * 2.6 + starSeed * 60.0);
          col += vec3(0.88, 0.93, 1.0) * star * twinkle * uNightMix * 0.95;
        }

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
}

/**
 * Luxury Vintage Express Train Carriage & Persistent Preloaded Continuous Mount Fuji World:
 * - Interior: Mahogany wainscoting, sealed opaque vaulted arched ceiling & end bulkheads, overhead brass luggage racks,
 *   glowing tulip-glass lamps, gently swaying leather straps, tufted velvet seats, heritage carpet, animated commuters.
 * - Persistent Continuous Scenic World (ZERO repeated decoding/rebuilding, origin-rebased pooled motion):
 *   1. HDRI-style atmospheric alpine sky dome, sculpted Mount Fuji volcanic peak with ridge/gully snowline + SSS snow glow,
 *      organic multi-branch sakura trees with layered canopies, continuous wind-driven snow particles & drifting petals.
 *   2. Reflective Terraced Rice Fields
 *   3. Traditional Lantern Town
 *   4. Wayside Country Station
 *   5. Illuminated Metropolis Skyline
 *   6. Grand Terminus Canopy + Stone Mountain Tunnel masking seamless return to Mount Fuji.
 */
export function createTrainCarriageController(
  sharedRef: { current: TrainCarriageSharedState }
): Scene3DController {
  let rootGroup: THREE.Group | null = null;
  let envHandle: { dispose: () => void } | null = null;
  let worldParallaxFar: THREE.Group | null = null;
  let worldRouteMid: THREE.Group | null = null;
  let tunnelShell: THREE.Mesh | null = null;
  let sakuraPetals: THREE.Points | null = null;
  let snowParticles: THREE.Points | null = null;
  let planeGroup: THREE.Group | null = null;
  let planeWingL: THREE.Mesh | null = null;
  let planeWingR: THREE.Mesh | null = null;
  let planeTrail: THREE.Sprite | null = null;
  let interiorLight: THREE.PointLight | null = null;
  let accentFillLight: THREE.PointLight | null = null;
  let sunThroughWindow: THREE.DirectionalLight | null = null;
  let hemiLight: THREE.HemisphereLight | null = null;
  let cityFacadeMat: THREE.MeshStandardMaterial | null = null;
  let skyDomeMat: THREE.ShaderMaterial | null = null;
  let fujiMat: THREE.MeshStandardMaterial | null = null;
  let lakeMat: THREE.MeshStandardMaterial | null = null;
  let tulipBulbMat: THREE.MeshStandardMaterial | null = null;
  const tulipHalos: THREE.Sprite[] = [];
  const grabHandles: THREE.Group[] = [];
  const seatMixers: THREE.AnimationMixer[] = [];
  const seatedRoots: THREE.Object3D[] = [];

  let lastLaunchKey = 0;
  let planeTime = -1;
  let lastVisMode: ForumLightingMode = 'public';
  let journeyDist = 45; // Start right alongside Mount Fuji & Sakura Lake for instant awe!

  const applyTheme = (isDark: boolean, renderer: THREE.WebGLRenderer, scene: THREE.Scene) => {
    scene.background = new THREE.Color(isDark ? 0x070d22 : 0x62b4eb);
    renderer.toneMappingExposure = isDark ? 1.14 : 1.02;
    if (skyDomeMat) {
      skyDomeMat.uniforms.uNightMix.value = isDark ? 1.0 : 0.0;
    }
    if (fujiMat) {
      fujiMat.emissive.setHex(isDark ? 0x1b2d52 : 0x122238);
      fujiMat.emissiveIntensity = isDark ? 0.24 : 0.07;
    }
    if (lakeMat) lakeMat.color.setHex(isDark ? 0x102046 : 0x2a76a8);
    if (cityFacadeMat) {
      cityFacadeMat.map = getBuildingFacadeTexture(isDark, 2, 3);
      cityFacadeMat.emissive.setHex(isDark ? 0xffbe55 : 0x000000);
      cityFacadeMat.emissiveMap = isDark ? getBuildingFacadeTexture(true, 2, 3) : null;
      cityFacadeMat.emissiveIntensity = isDark ? 1.05 : 0.0;
      cityFacadeMat.needsUpdate = true;
    }
    if (hemiLight) {
      hemiLight.color.setHex(isDark ? 0x456099 : 0xfff3de);
      hemiLight.groundColor.setHex(isDark ? 0x2b1b10 : 0x3b2a1c);
      hemiLight.intensity = isDark ? 0.92 : 1.24;
    }
    envHandle?.dispose();
    envHandle = attachPrecomputedEnvironment(scene, renderer, isDark ? 'night' : 'morning');
  };

  return {
    async init(ctx: Scene3DContext) {
      const { scene, camera, renderer, isDark, profileConfig } = ctx;
      scene.background = new THREE.Color(isDark ? 0x070d22 : 0x62b4eb);
      renderer.toneMappingExposure = isDark ? 1.14 : 1.02;
      envHandle = attachPrecomputedEnvironment(scene, renderer, isDark ? 'night' : 'morning');

      rootGroup = new THREE.Group();
      scene.add(rootGroup);

      // Lighting (dynamically shifts inside mountain tunnels & by forum visibility!)
      hemiLight = new THREE.HemisphereLight(
        isDark ? 0x456099 : 0xfff3de,
        isDark ? 0x2b1b10 : 0x3b2a1c,
        isDark ? 0.92 : 1.24
      );
      scene.add(hemiLight);

      interiorLight = new THREE.PointLight(0xffcf70, isDark ? 15.0 : 9.5, 16, 1.35);
      interiorLight.position.set(0, 2.48, -1.8);
      scene.add(interiorLight);

      accentFillLight = new THREE.PointLight(VIS_COLORS.public, 5.5, 12, 1.5);
      accentFillLight.position.set(0, 2.15, -5.2);
      scene.add(accentFillLight);

      sunThroughWindow = new THREE.DirectionalLight(isDark ? 0x99b8ff : 0xfff2d4, isDark ? 0.85 : 1.95);
      sunThroughWindow.position.set(-10, 5.5, -2);
      scene.add(sunThroughWindow);

      // Shared PBR Materials
      const woodNormal = getWoodNormalTexture(2, 1);
      const metalNormal = getBrushedMetalNormalTexture(2, 2);
      const metalRough = getBrushedMetalRoughnessTexture(2, 2);
      const velvetNormal = getVelvetNormalTexture(3, 3);
      const cornerAo = getBakedCornerAoTexture();

      const mahoganyMat = new THREE.MeshStandardMaterial({
        map: getWalnutWoodTexture(2, 1),
        normalMap: woodNormal,
        normalScale: new THREE.Vector2(0.7, 0.7),
        aoMap: cornerAo,
        aoMapIntensity: 0.56,
        color: 0x6b3a24,
        roughness: 0.36,
        metalness: 0.08,
      });
      const creamVaultMat = new THREE.MeshStandardMaterial({
        color: 0xf1e8d6,
        aoMap: cornerAo,
        aoMapIntensity: 0.45,
        roughness: 0.58,
      });
      const floorMat = new THREE.MeshStandardMaterial({
        color: 0x1a2232,
        aoMap: cornerAo,
        aoMapIntensity: 0.55,
        roughness: 0.72,
      });
      const carpetMat = new THREE.MeshStandardMaterial({
        map: getHeritageCarpetTexture(2, 10),
        aoMap: cornerAo,
        aoMapIntensity: 0.42,
        roughness: 0.90,
      });
      // Tufted buttoned plush velvet seat upholstery
      const velvetSeatMat = new THREE.MeshStandardMaterial({
        color: 0x1b3a5c,
        normalMap: velvetNormal,
        normalScale: new THREE.Vector2(0.85, 0.85),
        aoMap: cornerAo,
        aoMapIntensity: 0.55,
        roughness: 0.90,
      });
      const headrestMat = new THREE.MeshStandardMaterial({ color: 0xf6efe0, roughness: 0.78 });
      const brassMat = new THREE.MeshStandardMaterial({
        color: 0xe2ad42,
        normalMap: metalNormal,
        normalScale: new THREE.Vector2(0.32, 0.32),
        roughnessMap: metalRough,
        roughness: 0.22,
        metalness: 0.95,
        envMapIntensity: 1.65,
      });
      const chromeMat = new THREE.MeshStandardMaterial({
        color: 0xe6e0d2,
        normalMap: metalNormal,
        roughness: 0.18,
        metalness: 0.94,
        envMapIntensity: 1.55,
      });
      const leatherMat = new THREE.MeshStandardMaterial({ color: 0x6e351a, roughness: 0.58 });
      const glassMat = new THREE.MeshStandardMaterial({
        color: isDark ? 0xffe4b5 : 0xcbe8fa,
        roughnessMap: getGlassRoughnessTexture(),
        roughness: 0.06,
        metalness: 0.18,
        transparent: true,
        opacity: 0.20,
        envMapIntensity: 1.65,
      });
      applyFresnelRimEnhancement(glassMat, {
        color: isDark ? 0xfcd34d : 0xdff2ff,
        intensity: 0.72,
        power: 2.5,
        cacheKey: 'cl_fresnel_carriage_glass',
      });

      tulipBulbMat = new THREE.MeshStandardMaterial({
        color: 0xfffbeb,
        emissive: 0xffc857,
        emissiveIntensity: isDark ? 2.9 : 1.25,
      });

      // =====================================================================
      // 1. LUXURY ONE-POINT PERSPECTIVE CARRIAGE INTERIOR
      // =====================================================================
      const floor = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(3.25, 0.12, 13.0)), floorMat);
      floor.position.set(0, 0, -2.5);
      rootGroup.add(floor);

      const runner = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(1.02, 0.02, 12.6)), carpetMat);
      runner.position.set(0, 0.07, -2.5);
      rootGroup.add(runner);

      // Vaulted Arched Ceiling (opaque DoubleSide + exterior dark-iron roof cap so zero sky ever leaks!)
      creamVaultMat.side = THREE.DoubleSide;
      const archedCeiling = new THREE.Mesh(
        new THREE.CylinderGeometry(1.68, 1.68, 13.0, 24, 1, true, 0, Math.PI),
        creamVaultMat
      );
      archedCeiling.rotation.z = Math.PI / 2;
      archedCeiling.rotation.y = Math.PI / 2;
      archedCeiling.scale.set(1, 0.42, 1);
      archedCeiling.position.set(0, 2.54, -2.5);
      rootGroup.add(archedCeiling);

      // Solid opaque exterior roof deck capping the vaulted ceiling cleanly
      const outerRoofCap = new THREE.Mesh(
        new THREE.BoxGeometry(3.40, 0.14, 13.1),
        new THREE.MeshStandardMaterial({ color: 0x1e242e, roughness: 0.78, metalness: 0.35 })
      );
      outerRoofCap.position.set(0, 3.28, -2.5);
      rootGroup.add(outerRoofCap);

      for (const rz of [3.2, 0.8, -1.6, -4.0, -6.4, -8.42]) {
        const rib = new THREE.Mesh(new THREE.TorusGeometry(1.56, 0.045, 8, 28, Math.PI), mahoganyMat);
        rib.scale.set(1, 0.42, 1);
        rib.position.set(0, 2.52, rz);
        rootGroup.add(rib);
      }

      // Far Vestibule Bulkhead: fully sealed walls + solid mahogany transom lintel + arched tympanum closing y = 2.25..3.26!
      const farWallL = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(1.12, 2.70, 0.18)), mahoganyMat);
      farWallL.position.set(-1.08, 1.35, -8.5);
      const farWallR = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(1.12, 2.70, 0.18)), mahoganyMat);
      farWallR.position.set(1.08, 1.35, -8.5);
      const farTransom = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(3.34, 0.56, 0.18)), mahoganyMat);
      farTransom.position.set(0, 2.48, -8.5);
      const farArchTympanum = new THREE.Mesh(
        new THREE.CircleGeometry(1.68, 28, 0, Math.PI),
        new THREE.MeshStandardMaterial({
          map: getWalnutWoodTexture(2, 1),
          normalMap: woodNormal,
          normalScale: new THREE.Vector2(0.6, 0.6),
          color: 0x5c301d,
          roughness: 0.44,
          side: THREE.DoubleSide,
        })
      );
      farArchTympanum.scale.set(1, 0.43, 1);
      farArchTympanum.position.set(0, 2.54, -8.49);

      // Matching sealed rear bulkhead behind the camera so reflections & gyro tilt never reveal an open carriage end
      const rearBulkheadWall = new THREE.Mesh(new THREE.BoxGeometry(3.34, 2.70, 0.16), mahoganyMat);
      rearBulkheadWall.position.set(0, 1.35, 3.96);
      const rearArchTympanum = farArchTympanum.clone();
      rearArchTympanum.position.set(0, 2.54, 3.94);

      const farDoorFrame = new THREE.Mesh(new THREE.BoxGeometry(1.08, 2.25, 0.12), brassMat);
      farDoorFrame.position.set(0, 1.18, -8.52);
      const farDoorGlass = new THREE.Mesh(new THREE.BoxGeometry(0.76, 1.65, 0.14), glassMat);
      farDoorGlass.position.set(0, 1.42, -8.52);
      const mapFrame = new THREE.Mesh(new THREE.BoxGeometry(1.62, 0.36, 0.06), brassMat);
      mapFrame.position.set(0, 2.48, -8.38);
      const mapScreen = new THREE.Mesh(
        new THREE.BoxGeometry(1.50, 0.26, 0.07),
        new THREE.MeshStandardMaterial({ color: 0x0f172a, emissive: 0xf59e0b, emissiveIntensity: 0.72 })
      );
      mapScreen.position.set(0, 2.48, -8.37);
      rootGroup.add(
        farWallL,
        farWallR,
        farTransom,
        farArchTympanum,
        rearBulkheadWall,
        rearArchTympanum,
        farDoorFrame,
        farDoorGlass,
        mapFrame,
        mapScreen
      );

      // Mahogany Sidewalls, Wooden Windowsills, Panoramic Glass, Tulip-Glass Wall Lamps & Brass Luggage Racks with Suitcases!
      tulipHalos.length = 0;
      const petalTex = getSakuraPetalTexture();
      const petalMat = new THREE.MeshBasicMaterial({ map: petalTex, transparent: true, side: THREE.DoubleSide });
      for (const side of [-1, 1]) {
        const sx = side * 1.56;
        const lowerWall = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(0.14, 0.94, 13.0)), mahoganyMat);
        lowerWall.position.set(sx, 0.48, -2.5);
        rootGroup.add(lowerWall);

        // Detailed bevelled mahogany windowsill + occasional resting pink sakura petals!
        const sill = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.06, 12.6), mahoganyMat);
        sill.position.set(side * 1.48, 0.96, -2.5);
        rootGroup.add(sill);
        for (const pz of [-0.6, -2.9, -5.1]) {
          const pet = new THREE.Mesh(new THREE.PlaneGeometry(0.06, 0.06), petalMat);
          pet.rotation.x = -Math.PI / 2;
          pet.rotation.z = pz * 1.4;
          pet.position.set(side * 1.44, 0.996, pz);
          rootGroup.add(pet);
        }

        const upperValance = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(0.16, 0.44, 13.0)), mahoganyMat);
        upperValance.position.set(sx, 2.50, -2.5);
        rootGroup.add(upperValance);

        // Window Mullion Pillars + Glowing Tulip-Glass Sconce Lamps!
        for (const pz of [2.2, -0.2, -2.6, -5.0, -7.4]) {
          const pillar = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(0.18, 1.38, 0.24)), mahoganyMat);
          pillar.position.set(sx, 1.64, pz);
          rootGroup.add(pillar);

          if (pz === -0.2 || pz === -2.6 || pz === -5.0) {
            // Vintage Tulip-Glass Wall Lamp on brass bracket
            const bracket = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.04, 0.04), brassMat);
            bracket.position.set(side * 1.42, 1.98, pz);
            const tulip = new THREE.Mesh(new THREE.ConeGeometry(0.085, 0.14, 12), tulipBulbMat);
            tulip.position.set(side * 1.36, 2.04, pz);
            rootGroup.add(bracket, tulip);

            const halo = createBloomHaloSprite({ color: 0xffd166, scale: 1.05, opacity: isDark ? 0.48 : 0.18 });
            halo.position.set(side * 1.34, 2.04, pz);
            rootGroup.add(halo);
            tulipHalos.push(halo);
          }
        }

        // Panoramic Fresnel Glass Panes
        for (const wz of [1.0, -1.4, -3.8, -6.2]) {
          const pane = new THREE.Mesh(new THREE.BoxGeometry(0.03, 1.24, 2.12), glassMat);
          pane.position.set(sx, 1.62, wz);
          rootGroup.add(pane);
        }

        // Overhead Brass Luggage Racks + Vintage Leather Suitcases
        const rackBar = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 11.4, 8), brassMat);
        rackBar.rotation.x = Math.PI / 2;
        rackBar.position.set(side * 1.12, 2.26, -2.5);
        const rackShelf = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.025, 11.2), brassMat);
        rackShelf.position.set(side * 1.30, 2.26, -2.5);
        rootGroup.add(rackBar, rackShelf);

        for (const sz of [-1.2, -4.4]) {
          const suitcase = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.24, 0.62), leatherMat);
          suitcase.position.set(side * 1.26, 2.39, sz);
          suitcase.rotation.y = side * 0.08;
          const clasp = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.04, 0.06), brassMat);
          clasp.position.set(side * 1.26, 2.39, sz);
          rootGroup.add(suitcase, clasp);
        }

        // Overhead Handrail & Gently Swaying Leather Grab Straps
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 11.2, 8), chromeMat);
        pole.rotation.x = Math.PI / 2;
        pole.position.set(side * 0.56, 2.38, -2.5);
        rootGroup.add(pole);

        for (const hz of [0.2, -1.8, -3.8, -5.8]) {
          const hg = new THREE.Group();
          hg.position.set(side * 0.56, 2.38, hz);
          const strap = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.30, 0.016), leatherMat);
          strap.position.y = -0.15;
          const handleRing = new THREE.Mesh(new THREE.TorusGeometry(0.072, 0.015, 8, 16), brassMat);
          handleRing.position.y = -0.34;
          hg.add(strap, handleRing);
          rootGroup.add(hg);
          grabHandles.push(hg);
        }
      }

      // Buttoned Plush Velvet Facing Seats + Contact Shadows
      for (const sz of [-0.5, -3.1, -5.7]) {
        for (const side of [-1, 1]) {
          const seatX = side * 1.02;
          const cushion = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(0.84, 0.18, 0.66)), velvetSeatMat);
          cushion.position.set(seatX, 0.44, sz);
          const backrest = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(0.84, 0.78, 0.16)), velvetSeatMat);
          backrest.position.set(seatX, 0.88, sz - 0.28);
          const antimacassar = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.22, 0.05), headrestMat);
          antimacassar.position.set(seatX, 1.16, sz - 0.19);
          const armrest = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.28, 0.58), mahoganyMat);
          armrest.position.set(side * 0.60, 0.56, sz);
          const leg = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.36, 0.44), floorMat);
          leg.position.set(seatX, 0.22, sz);
          const sShadow = createContactShadowMesh(1.0, 0.88, 0.48);
          sShadow.position.set(seatX, 0.068, sz);
          rootGroup.add(cushion, backrest, antimacassar, armrest, leg, sShadow);
        }
      }

      // =====================================================================
      // 2. LIVELY ANIMATED SEATED PASSENGERS (`passenger.glb` + Skin SSS)
      // =====================================================================
      const passengerAsset = await loadGlbAsset('passenger');
      seatMixers.length = 0;
      seatedRoots.length = 0;
      const seatedDefs = [
        { x: -1.04, z: -5.45, ry: 0.32, coat: 0x3b2f63 },
        { x: 1.04, z: -3.28, ry: -0.35, coat: 0x7c2d12 },
      ];
      for (const sd of seatedDefs) {
        const inst = cloneGlbInstance(passengerAsset, {
          cloneMaterials: true,
          onMaterial: (mat, meshName) => {
            enhanceGlbCharacterMaterial(mat, meshName, { isDark });
            if (/jacket|coat/.test((mat.name || '').toLowerCase())) {
              mat.color.setHex(sd.coat);
            }
          },
        });
        // Tuck seated passengers comfortably into seat recess so legs never clip the front cushion
        inst.root.position.set(sd.x, -0.14, sd.z);
        inst.root.rotation.y = sd.ry;
        inst.root.scale.setScalar(0.86);
        rootGroup.add(inst.root);
        seatedRoots.push(inst.root);
        const clip = inst.actions['SitRide'];
        if (clip) {
          clip.reset().setLoop(THREE.LoopRepeat, Infinity).play();
        }
        seatMixers.push(inst.mixer);
      }

      // =====================================================================
      // 3. PERSISTENT PRELOADED CONTINUOUS 1,600m MOUNT FUJI SCENIC WORLD!
      //    Built ONCE at init -> ZERO re-decoding or jumping; continuous pooled parallax!
      // =====================================================================
      // HDRI-style Procedural Atmospheric Alpine Sky Dome (Rayleigh gradient + Sun/Moon + Cirrus + Night Stars)
      skyDomeMat = createAlpineSkyDomeMaterial(isDark);
      const skyBox = new THREE.Mesh(new THREE.SphereGeometry(185, 32, 20), skyDomeMat);
      rootGroup.add(skyBox);

      // --- LAYER A: DISTANT PARALLAX BACKDROP (Sculpted Volcanic Mount Fuji + SSS Snow + Layered Lenticular Cloud + Fuji Lake!) ---
      worldParallaxFar = new THREE.Group();
      rootGroup.add(worldParallaxFar);

      // High-detail sculpted Mount Fuji volcanic peak with radial ridges, gullies, irregular snowline & SSS-style snow glow!
      fujiMat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        normalMap: getConcreteNormalTexture(6, 6),
        normalScale: new THREE.Vector2(0.75, 0.75),
        roughnessMap: getConcreteRoughnessTexture(6, 6),
        roughness: 0.84,
        metalness: 0.04,
        aoMap: cornerAo,
        aoMapIntensity: 0.45,
        emissive: new THREE.Color(isDark ? 0x1b2d52 : 0x122238),
        emissiveIntensity: isDark ? 0.24 : 0.07,
      });
      // Subsurface-scattering-style snow light wrap + cool alpine rim scatter on high-albedo snow vertices
      fujiMat.customProgramCacheKey = () => 'cl_fuji_snow_sss_v1';
      fujiMat.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <dithering_fragment>',
          `
          #ifdef USE_COLOR
            float snowMask = smoothstep(0.68, 0.92, (vColor.r + vColor.g + vColor.b) * 0.3333);
            vec3 viewDirF = normalize(vViewPosition);
            float rimSnow = pow(1.0 - max(dot(normalize(normal), viewDirF), 0.0), 2.4);
            // Warm sunlit snow subsurface scatter + subtle icy alpine sky bounce
            gl_FragColor.rgb += snowMask * (vec3(0.11, 0.10, 0.08) * 0.55 + vec3(0.08, 0.14, 0.22) * rimSnow);
          #endif
          #include <dithering_fragment>
          `
        );
      };

      const fujiGroup = new THREE.Group();
      fujiGroup.position.set(-56, -0.9, -15);
      fujiGroup.scale.setScalar(1.22);

      const fujiMesh = new THREE.Mesh(buildRealisticMountFujiGeometry(64, 34), fujiMat);
      fujiGroup.add(fujiMesh);

      // Layered organic forested alpine ridges hugging Mount Fuji's lower flanks (not primitive cones!)
      const foothillMat = new THREE.MeshStandardMaterial({
        color: isDark ? 0x0e2420 : 0x1e4d32,
        normalMap: getConcreteNormalTexture(3, 3),
        normalScale: new THREE.Vector2(0.55, 0.55),
        roughness: 0.92,
      });
      const ridgeGeo = buildOrganicBlossomClusterGeometry();
      for (const [fx, fz, sx, sy, sz] of [
        [23, -24, 15.5, 6.2, 13.0],
        [27, -4, 18.0, 5.4, 16.5],
        [25, 16, 16.0, 6.4, 15.0],
        [18, 34, 14.5, 5.2, 12.5],
      ]) {
        const ridge = new THREE.Mesh(ridgeGeo, foothillMat);
        ridge.scale.set(sx, sy, sz);
        ridge.position.set(fx, sy * 0.34, fz);
        fujiGroup.add(ridge);
      }

      // Soft multi-lobe volumetric lenticular cloud cap hovering gracefully over Fuji's caldera
      const cloudMat = new THREE.MeshStandardMaterial({
        color: isDark ? 0x3b5280 : 0xffffff,
        roughness: 0.94,
        transparent: true,
        opacity: 0.72,
      });
      const cloudCaps: [number, number, number, number, number, number][] = [
        [0, 30.8, 0, 15.5, 1.55, 13.5],
        [-3.2, 31.8, 2.2, 10.5, 1.25, 9.5],
        [3.6, 30.1, -2.6, 12.0, 1.15, 10.5],
      ];
      for (const [cx, cy, cz, sx, sy, sz] of cloudCaps) {
        const lobe = new THREE.Mesh(ridgeGeo, cloudMat);
        lobe.scale.set(sx, sy, sz);
        lobe.position.set(cx, cy, cz);
        fujiGroup.add(lobe);
      }
      worldParallaxFar.add(fujiGroup);

      // Shimmering Reflective Fuji Lake stretched beneath the mountain!
      lakeMat = new THREE.MeshStandardMaterial({
        color: isDark ? 0x102046 : 0x2a76a8,
        roughness: 0.14,
        metalness: 0.38,
        envMapIntensity: 1.5,
      });
      const fujiLake = new THREE.Mesh(new THREE.PlaneGeometry(54, 180), lakeMat);
      fujiLake.rotation.x = -Math.PI / 2;
      fujiLake.position.set(-34, -0.4, -14);
      worldParallaxFar.add(fujiLake);

      // --- LAYER B: CONTINUOUS MIDGROUND ROUTE (Sakura -> Rice Fields -> Traditional Town -> Station -> City -> Terminus) ---
      worldRouteMid = new THREE.Group();
      rootGroup.add(worldRouteMid);

      const dummy = new THREE.Object3D();
      const trunkMat = new THREE.MeshStandardMaterial({
        color: 0x3b261c,
        normalMap: woodNormal,
        normalScale: new THREE.Vector2(0.85, 0.85),
        roughness: 0.90,
      });
      const sakuraShades = [
        new THREE.MeshStandardMaterial({ color: 0xfbcfe8, emissive: isDark ? 0x6b2848 : 0x000000, emissiveIntensity: 0.35, roughness: 0.80 }),
        new THREE.MeshStandardMaterial({ color: 0xf472b6, emissive: isDark ? 0x5c1d40 : 0x000000, emissiveIntensity: 0.30, roughness: 0.82 }),
        new THREE.MeshStandardMaterial({ color: 0xfff1f2, emissive: isDark ? 0x4c2440 : 0x000000, emissiveIntensity: 0.25, roughness: 0.78 }),
        new THREE.MeshStandardMaterial({ color: 0xf9a8d4, emissive: isDark ? 0x581f3d : 0x000000, emissiveIntensity: 0.32, roughness: 0.83 }),
      ];

      // Zone 1 (z = 0..-280): Multi-Branch Sculpted Sakura Trees with Layered Multi-Cluster Canopies!
      const sakuraCount = profileConfig.profile === 'ultra' ? 24 : 16;
      const sakuraTrunkGeo = buildSakuraTreeTrunkGeometry();
      const blossomClusterGeo = buildOrganicBlossomClusterGeometry();
      const sTrunkInst = new THREE.InstancedMesh(sakuraTrunkGeo, trunkMat, sakuraCount);
      const clustersPerTree = 5;
      const maxClustersPerShade = Math.ceil((sakuraCount * clustersPerTree) / sakuraShades.length) + 4;
      const sCrownInsts = sakuraShades.map(
        (mat) => new THREE.InstancedMesh(blossomClusterGeo, mat, maxClustersPerShade)
      );
      const cIdx = [0, 0, 0, 0];
      const clusterOffsets: [number, number, number, number][] = [
        [-0.95, 3.25, 0.48, 0.92],
        [0.98, 3.18, -0.38, 0.88],
        [0.24, 3.45, 0.86, 0.82],
        [-0.36, 3.32, -0.84, 0.84],
        [0.05, 3.72, 0.04, 1.06],
      ];

      for (let i = 0; i < sakuraCount; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        const sx = side * (6.2 + (i % 4) * 2.2);
        const sz = -i * (270 / sakuraCount);
        const treeYaw = i * 1.15;
        const treeScale = 0.92 + (i % 4) * 0.12;
        dummy.position.set(sx, -0.35, sz);
        dummy.scale.setScalar(treeScale);
        dummy.rotation.set(0, treeYaw, 0);
        dummy.updateMatrix();
        sTrunkInst.setMatrixAt(i, dummy.matrix);

        const cosY = Math.cos(treeYaw);
        const sinY = Math.sin(treeYaw);
        for (let k = 0; k < clustersPerTree; k++) {
          const [ox, oy, oz, cs] = clusterOffsets[k];
          const rx = (ox * cosY + oz * sinY) * treeScale;
          const rz = (-ox * sinY + oz * cosY) * treeScale;
          const shade = (i + k) % sakuraShades.length;
          if (cIdx[shade] < maxClustersPerShade) {
            dummy.position.set(sx + rx, -0.35 + oy * treeScale, sz + rz);
            dummy.rotation.set((k * 0.4) % 1.2, treeYaw + k * 0.9, (i * 0.25) % 0.5);
            dummy.scale.set(
              cs * treeScale * (0.95 + ((i + k) % 3) * 0.12),
              cs * treeScale * 0.86,
              cs * treeScale * (0.92 + ((i + k * 2) % 3) * 0.12)
            );
            dummy.updateMatrix();
            sCrownInsts[shade].setMatrixAt(cIdx[shade]++, dummy.matrix);
          }
        }
      }
      sCrownInsts.forEach((inst, idx) => {
        inst.count = cIdx[idx];
        inst.instanceMatrix.needsUpdate = true;
      });
      worldRouteMid.add(sTrunkInst, ...sCrownInsts);

      // Zone 2 (z = -280..-520): Reflective Terraced Rice Fields + Swaying Emerald Shoots
      const paddyWaterMat = new THREE.MeshStandardMaterial({ color: isDark ? 0x122642 : 0x3b8698, roughness: 0.16, metalness: 0.42 });
      const paddyGreenMat = new THREE.MeshStandardMaterial({ color: isDark ? 0x163820 : 0x4d9c3a, roughness: 0.88 });
      for (const side of [-1, 1]) {
        const paddyBase = new THREE.Mesh(new THREE.PlaneGeometry(34, 240), paddyWaterMat);
        paddyBase.rotation.x = -Math.PI / 2;
        paddyBase.position.set(side * 22, -0.35, -400);
        worldRouteMid.add(paddyBase);
      }
      const shootInst = new THREE.InstancedMesh(new THREE.BoxGeometry(26, 0.36, 4.2), paddyGreenMat, 28);
      for (let i = 0; i < 28; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        dummy.position.set(side * 19, -0.18, -288 - Math.floor(i / 2) * 16.5);
        dummy.scale.set(1, 1, 1);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        shootInst.setMatrixAt(i, dummy.matrix);
      }
      worldRouteMid.add(shootInst);

      // Zone 3 (z = -520..-760): Traditional Japanese Lantern Town (tiled roofs, timber houses, warm glowing lanterns!)
      const houseWallMat = new THREE.MeshStandardMaterial({ color: isDark ? 0x262120 : 0xdccbb2, roughness: 0.84 });
      const tileRoofMat = new THREE.MeshStandardMaterial({ color: 0x1d2633, roughness: 0.62, metalness: 0.22 });
      const lanternMat = new THREE.MeshStandardMaterial({ color: 0xffedd5, emissive: 0xf97316, emissiveIntensity: 2.8 });
      const houseInst = new THREE.InstancedMesh(new THREE.BoxGeometry(4.2, 3.2, 4.6), houseWallMat, 22);
      const tRoofInst = new THREE.InstancedMesh(new THREE.ConeGeometry(3.6, 1.5, 4), tileRoofMat, 22);
      const lanternInst = new THREE.InstancedMesh(new THREE.SphereGeometry(0.24, 8, 6), lanternMat, 22);
      for (let i = 0; i < 22; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        const hx = side * (9.0 + (i % 3) * 3.8);
        const hz = -530 - i * 10.5;
        dummy.position.set(hx, 1.3, hz);
        dummy.scale.set(1, 0.9 + (i % 3) * 0.25, 1);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        houseInst.setMatrixAt(i, dummy.matrix);

        dummy.position.set(hx, 3.2 + (i % 3) * 0.4, hz);
        dummy.rotation.set(0, Math.PI / 4, 0);
        dummy.updateMatrix();
        tRoofInst.setMatrixAt(i, dummy.matrix);

        dummy.position.set(hx - side * 2.3, 2.2, hz);
        dummy.scale.set(1, 1.3, 1);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        lanternInst.setMatrixAt(i, dummy.matrix);
      }
      worldRouteMid.add(houseInst, tRoofInst, lanternInst);

      // Zone 4 (z = -760..-940): Wayside Country Station Platform + Canopy + Lamps
      const stationDeck = new THREE.Mesh(new THREE.BoxGeometry(6.5, 1.2, 84), new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.85 }));
      stationDeck.position.set(-7.5, 0.1, -850);
      const stationCanopy = new THREE.Mesh(new THREE.BoxGeometry(7.2, 0.24, 72), tileRoofMat);
      stationCanopy.position.set(-7.5, 4.4, -850);
      worldRouteMid.add(stationDeck, stationCanopy);

      // Zone 5 (z = -940..-1240): Illuminated Metropolis City Towers
      cityFacadeMat = new THREE.MeshStandardMaterial({
        map: getBuildingFacadeTexture(isDark, 2, 3),
        normalMap: getBuildingNormalTexture(2, 3),
        normalScale: new THREE.Vector2(0.5, 0.5),
        emissive: new THREE.Color(isDark ? 0xffbe55 : 0x000000),
        emissiveMap: isDark ? getBuildingFacadeTexture(true, 2, 3) : null,
        emissiveIntensity: isDark ? 1.05 : 0.0,
        roughness: 0.55,
      });
      const towerInst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), cityFacadeMat, 28);
      for (let i = 0; i < 28; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        const h = 10 + (i % 5) * 4.8;
        dummy.position.set(side * (12.5 + (i % 4) * 5.2), h * 0.5 - 1.5, -955 - i * 10.2);
        dummy.scale.set(5.2, h, 5.8);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        towerInst.setMatrixAt(i, dummy.matrix);
      }
      worldRouteMid.add(towerInst);

      // Zone 6 (z = -1240..-1420): Grand Glass-and-Iron Terminus Arch Canopy
      const terminusArchMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.42, metalness: 0.78 });
      for (let i = 0; i < 6; i++) {
        const arch = new THREE.Mesh(new THREE.TorusGeometry(11.5, 0.35, 8, 24, Math.PI), terminusArchMat);
        arch.position.set(0, 0.4, -1260 - i * 26);
        worldRouteMid.add(arch);
      }

      // Stone Mountain Tunnel Shell around the carriage (fades in smoothly during 1420..1600m return transition!)
      const tunnelMat = new THREE.MeshStandardMaterial({
        color: 0x0c1018,
        roughness: 0.95,
        side: THREE.BackSide,
        transparent: true,
        opacity: 0.0,
      });
      tunnelShell = new THREE.Mesh(new THREE.CylinderGeometry(4.2, 4.2, 24, 16, 1, true), tunnelMat);
      tunnelShell.rotation.x = Math.PI / 2;
      tunnelShell.position.set(0, 1.5, -2.5);
      tunnelShell.visible = false;
      rootGroup.add(tunnelShell);

      // GPU Falling Sakura Petals drifting lazily outside both windows during Mount Fuji Zone!
      const pCount = Math.round(70 * profileConfig.particleScale);
      const pPos = new Float32Array(pCount * 3);
      for (let i = 0; i < pCount; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        pPos[i * 3] = side * (2.2 + Math.random() * 5.5);
        pPos[i * 3 + 1] = Math.random() * 4.2;
        pPos[i * 3 + 2] = 2.0 - Math.random() * 14.0;
      }
      const pGeo = new THREE.BufferGeometry();
      pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
      sakuraPetals = new THREE.Points(
        pGeo,
        new THREE.PointsMaterial({
          map: petalTex,
          color: 0xfbcfe8,
          size: 0.22,
          transparent: true,
          opacity: 0.88,
          depthWrite: false,
        })
      );
      rootGroup.add(sakuraPetals);

      // Continuous Moving Alpine Snow Particles rushing smoothly past the carriage windows (§15)!
      const snowCount = Math.round(130 * profileConfig.particleScale);
      const snowPos = new Float32Array(snowCount * 3);
      for (let i = 0; i < snowCount; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        snowPos[i * 3] = side * (1.95 + Math.random() * 8.5);
        snowPos[i * 3 + 1] = 0.2 + Math.random() * 5.6;
        snowPos[i * 3 + 2] = 3.2 - Math.random() * 18.0;
      }
      const snowGeo = new THREE.BufferGeometry();
      snowGeo.setAttribute('position', new THREE.BufferAttribute(snowPos, 3));
      snowParticles = new THREE.Points(
        snowGeo,
        new THREE.PointsMaterial({
          map: getSteamPuffTexture(),
          color: 0xf8fbff,
          size: 0.14,
          transparent: true,
          opacity: 0.78,
          depthWrite: false,
        })
      );
      rootGroup.add(snowParticles);

      // =====================================================================
      // 4. 900ms 3D ORIGAMI PAPER AEROPLANE (Cubic Bezier Bank Out Nearest Window!)
      // =====================================================================
      planeGroup = new THREE.Group();
      planeGroup.visible = false;
      const paperMat = new THREE.MeshStandardMaterial({
        color: 0xfffcf5,
        emissive: 0x38bdf8,
        emissiveIntensity: 0.22,
        roughness: 0.50,
        side: THREE.DoubleSide,
      });
      const wingLGeo = new THREE.BufferGeometry();
      wingLGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, -0.32, -0.22, 0.03, 0.24, 0, -0.04, 0.18]), 3));
      wingLGeo.computeVertexNormals();
      planeWingL = new THREE.Mesh(wingLGeo, paperMat);

      const wingRGeo = new THREE.BufferGeometry();
      wingRGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, -0.32, 0, -0.04, 0.18, 0.22, 0.03, 0.24]), 3));
      wingRGeo.computeVertexNormals();
      planeWingR = new THREE.Mesh(wingRGeo, paperMat);

      planeTrail = createBloomHaloSprite({ color: 0x7dd3fc, scale: 0.42, opacity: 0.65 });
      planeTrail.position.set(0, 0, 0.24);
      planeGroup.add(planeWingL, planeWingR, planeTrail);
      rootGroup.add(planeGroup);

      const initPortrait = ctx.width / Math.max(ctx.height, 1) < 0.85;
      camera.fov = initPortrait ? 58 : 54;
      camera.aspect = Math.max(ctx.width, 1) / Math.max(ctx.height, 1);
      camera.updateProjectionMatrix();
      camera.position.set(initPortrait ? 0.44 : 0, 1.54, initPortrait ? 2.02 : 2.25);
      camera.lookAt(initPortrait ? -0.92 : 0, 1.46, initPortrait ? -4.8 : -6.5);
    },

    update(dt: number, elapsed: number, ctx: Scene3DContext) {
      const state = sharedRef.current;

      // Animate HDRI atmospheric sky dome (drifting cirrus clouds + twinkling night stars)
      if (skyDomeMat) {
        skyDomeMat.uniforms.uTime.value = elapsed;
      }

      // 1. Forum visibility-coded lighting (Public=Warm Amber, Private=Teal, Hidden=Violet)
      const visMode: ForumLightingMode = state.forumVisibility || 'public';
      if (visMode !== lastVisMode && accentFillLight) {
        lastVisMode = visMode;
        accentFillLight.color.setHex(VIS_COLORS[visMode]);
      }

      // 2. Continuous S-Curve 5-Minute Scenic World Progression (ZERO abrupt jumps!)
      const routeSpeed = ROUTE_LENGTH / ROUND_TRIP_SECONDS; // ~5.33 m/s scenic cruise
      // Smooth slowdown near wayside station (850m) & terminus (1330m)
      const nearStation = Math.exp(-Math.pow((journeyDist - 850) / 55, 2));
      const nearTerminus = Math.exp(-Math.pow((journeyDist - 1330) / 65, 2));
      const speedFactor = 1.0 - 0.52 * Math.max(nearStation, nearTerminus);
      journeyDist = (journeyDist + dt * routeSpeed * speedFactor) % ROUTE_LENGTH;

      // Smooth Tunnel Transition (1420..1600m) masks seamless return to Mount Fuji!
      let tunnelMix = 0;
      if (journeyDist > 1420) {
        const inT = THREE.MathUtils.smoothstep(journeyDist, 1420, 1465);
        const outT = 1.0 - THREE.MathUtils.smoothstep(journeyDist, 1555, 1600);
        tunnelMix = inT * outT;
      }

      if (tunnelShell) {
        tunnelShell.visible = tunnelMix > 0.02;
        (tunnelShell.material as THREE.MeshStandardMaterial).opacity = tunnelMix * 0.96;
      }

      // Inside tunnels: dim exterior sunlight and bring warm carriage tulip lamps forward!
      if (sunThroughWindow) {
        const baseSun = ctx.isDark ? 0.85 : 1.95;
        sunThroughWindow.intensity = baseSun * (1 - tunnelMix * 0.92);
      }
      if (interiorLight) {
        const baseInt = ctx.isDark ? 15.0 : 9.5;
        interiorLight.intensity = baseInt + tunnelMix * 8.5;
      }
      if (tulipBulbMat) {
        tulipBulbMat.emissiveIntensity = (ctx.isDark ? 2.9 : 1.25) + tunnelMix * 1.4;
      }
      for (const h of tulipHalos) {
        (h.material as THREE.SpriteMaterial).opacity = (ctx.isDark ? 0.48 : 0.18) + tunnelMix * 0.35;
      }

      // Advance persistent world groups smoothly (zero object allocation!)
      if (worldRouteMid) {
        worldRouteMid.position.z = journeyDist;
      }
      if (worldParallaxFar) {
        // Gentle slow alpine parallax so Mount Fuji remains majestic throughout Zone 1 & fades smoothly after
        const fujiVisible = journeyDist < 420 || journeyDist > 1540;
        worldParallaxFar.visible = fujiVisible;
        if (fujiVisible) {
          const relDist = journeyDist > 1500 ? journeyDist - ROUTE_LENGTH : journeyDist;
          worldParallaxFar.position.z = relDist * 0.18;
        }
      }

      // Falling pink sakura petals drift past carriage windows during Fuji & Rice Field zones!
      if (sakuraPetals) {
        const inSakuraZone = journeyDist < 360 || journeyDist > 1560;
        sakuraPetals.visible = inSakuraZone && tunnelMix < 0.5;
        if (sakuraPetals.visible) {
          const pAttr = sakuraPetals.geometry.getAttribute('position') as THREE.BufferAttribute;
          const arr = pAttr.array as Float32Array;
          for (let i = 0; i < arr.length; i += 3) {
            arr[i + 1] -= dt * 0.55;
            arr[i + 2] += dt * (4.2 * speedFactor);
            arr[i] += Math.sin(elapsed * 2.4 + i) * 0.008;
            if (arr[i + 1] < 0.2 || arr[i + 2] > 3.0) {
              arr[i + 1] = 3.6 + Math.random() * 0.8;
              arr[i + 2] = -10.5 - Math.random() * 3.0;
            }
          }
          pAttr.needsUpdate = true;
        }
      }

      // Continuous wind-driven alpine snowflakes rushing past both carriage windows with train velocity!
      if (snowParticles) {
        snowParticles.visible = tunnelMix < 0.45;
        if (snowParticles.visible) {
          (snowParticles.material as THREE.PointsMaterial).opacity = (ctx.isDark ? 0.82 : 0.72) * (1 - tunnelMix * 1.8);
          const sAttr = snowParticles.geometry.getAttribute('position') as THREE.BufferAttribute;
          const arr = sAttr.array as Float32Array;
          for (let i = 0; i < arr.length; i += 3) {
            arr[i + 1] -= dt * (0.85 + (i % 5) * 0.12); // gentle gravity fall
            arr[i + 2] += dt * (7.2 * speedFactor); // continuous train-relative forward motion!
            arr[i] += Math.sin(elapsed * 1.9 + i * 0.37) * dt * 0.38; // subtle wind flutter
            if (arr[i + 1] < 0.05 || arr[i + 2] > 3.6) {
              const side = (i / 3) % 2 === 0 ? -1 : 1;
              arr[i] = side * (1.95 + Math.random() * 8.5);
              arr[i + 1] = 4.6 + Math.random() * 1.6;
              arr[i + 2] = -12.5 - Math.random() * 4.5;
            }
          }
          sAttr.needsUpdate = true;
        }
      }

      // Gentle authentic railway bogie sway & overhead leather grab straps
      const sway = Math.sin(elapsed * 2.15) * 0.065 + Math.sin(elapsed * 5.2) * 0.015;
      for (let i = 0; i < grabHandles.length; i++) {
        grabHandles[i].rotation.z = sway + Math.sin(elapsed * 2.6 + i * 0.7) * 0.025;
      }
      for (const m of seatMixers) m.update(dt);
      // Natural subtle gazing/reading sway on seated commuters
      for (let i = 0; i < seatedRoots.length; i++) {
        seatedRoots[i].rotation.y = (i === 0 ? 0.32 : -0.35) + Math.sin(elapsed * 0.55 + i * 2.1) * 0.08;
      }

      // Subtle cabin vibration + <= 4 deg gyro parallax + panoramic portrait window view of Mount Fuji!
      const isPortrait = ctx.width / Math.max(ctx.height, 1) < 0.85;
      const desiredFov = isPortrait ? 58 : 54;
      if (ctx.camera.fov !== desiredFov) {
        ctx.camera.fov = desiredFov;
        ctx.camera.updateProjectionMatrix();
      }
      ctx.camera.position.set(
        (isPortrait ? 0.44 : 0) + Math.sin(elapsed * 1.8) * 0.014 + ctx.gyroTilt.x * 0.14,
        1.54 + Math.sin(elapsed * 4.4) * 0.005 + ctx.gyroTilt.y * 0.08,
        isPortrait ? 2.02 : 2.25
      );
      ctx.camera.lookAt(
        (isPortrait ? -0.92 : 0) + ctx.gyroTilt.x * 0.22,
        1.46 + ctx.gyroTilt.y * 0.12,
        isPortrait ? -4.8 : -6.5
      );

      // 3. 900ms Cubic Bezier Origami Paper Aeroplane Flight (triggered ONLY on confirmed message send!)
      if (state.planeLaunchKey !== lastLaunchKey) {
        lastLaunchKey = state.planeLaunchKey;
        planeTime = 0;
      }
      if (planeGroup && planeWingL && planeWingR && planeTime >= 0) {
        planeTime += dt;
        const u = planeTime / PLANE_DURATION;
        if (u >= 1) {
          planeGroup.visible = false;
          planeTime = -1;
        } else {
          planeGroup.visible = true;
          // Initial origami fold-crease animation (u = 0..0.18)
          const foldAngle = (1 - THREE.MathUtils.smoothstep(u, 0, 0.18)) * 0.85;
          planeWingL.rotation.z = -foldAngle;
          planeWingR.rotation.z = foldAngle;

          // Cubic Bezier banking smoothly through the nearest left panoramic window (-1.56) into the rushing Fuji vista!
          const omt = 1 - u;
          const x = 3 * omt * omt * u * 0.35 + 3 * omt * u * u * -1.35 + u * u * u * -3.85;
          const y = omt * omt * omt * 0.88 + 3 * omt * omt * u * 1.56 + 3 * omt * u * u * 1.72 + u * u * u * 1.98;
          const z = omt * omt * omt * 1.38 + 3 * omt * omt * u * -0.1 + 3 * omt * u * u * -1.55 + u * u * u * -4.2;

          planeGroup.position.set(x, y, z);
          planeGroup.rotation.set(
            THREE.MathUtils.lerp(0.24, -0.08, u),
            THREE.MathUtils.lerp(0.18, 0.82, u),
            THREE.MathUtils.lerp(0.0, 0.52, Math.sin(u * Math.PI))
          );
          const sc = u < 0.72 ? 1.0 : THREE.MathUtils.lerp(1.0, 0.16, (u - 0.72) / 0.28);
          planeGroup.scale.setScalar(sc);
          if (planeTrail) {
            (planeTrail.material as THREE.SpriteMaterial).opacity = Math.sin(u * Math.PI) * 0.75;
          }
        }
      }
    },

    onThemeChange(isDark: boolean, ctx: Scene3DContext) {
      applyTheme(isDark, ctx.renderer, ctx.scene);
    },

    dispose() {
      envHandle?.dispose();
      if (rootGroup) disposeObject3D(rootGroup);
      grabHandles.length = 0;
      seatMixers.length = 0;
      seatedRoots.length = 0;
      tulipHalos.length = 0;
    },
  };
}
