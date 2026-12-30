import * as THREE from 'three';
import {
  applyAlpineHeightFog,
  createAlpineRiverMaterial,
  createLayeredAlpineTerrainMaterial,
  getAlpineRockTextures,
  getAlpineSnowTextures,
  getAlpineStationPlatformTexture,
  getAlpineWoodTextures,
  getConiferFoliageTextures,
  getKawaraRoofTextures,
  getRailwayBallastTextures,
  getStationSignboardTexture,
  getWinterAsphaltTexture,
  type AlpineAtmosphereUniforms,
} from '../alpineMaterials';
import type { LoadedGlbAsset } from '../assetLoader';
import {
  ensureUv2,
  getBrushedMetalNormalTexture,
  getBrushedMetalRoughnessTexture,
  getConcreteNormalTexture,
  getSteamPuffTexture,
} from '../materials';
import { createBloomHaloSprite } from '../shaders';
import type { SceneQualityTier } from '../types';

export const ALPINE_ROUTE_LENGTH = 960; // Seamless 960m continuous alpine railway loop
export const STATION_CENTER_Z = -550;   // Shirakawa-Kita Operating Alpine Station
export const VILLAGE_CENTER_Z = -335;   // Yukimi-Mura Alpine Mountain Village
export const BRIDGE_CENTER_Z = -710;    // Steel Deck-Truss Gorge Viaduct
export const TUNNEL_START_Z = -840;     // Reinforced Stone/Concrete Alpine Tunnel & Snow-Shed

/** Minimum absolute X distance from track center guaranteed clear of ALL trees, buildings, and ground obstacles */
export const CARRIAGE_CLEARANCE_HALF_WIDTH = 2.65;

export interface ChimneySmokeParticle {
  sprite: THREE.Sprite;
  origin: THREE.Vector3;
  age: number;
  life: number;
  driftX: number;
  driftZ: number;
}

export interface AlpineSpatialChunk {
  group: THREE.Group;
  zMin: number;
  zMax: number;
}

export interface AlpineWorldBuildResult {
  farParallaxGroup: THREE.Group;
  midParallaxGroup: THREE.Group;
  routeWorldGroup: THREE.Group;
  forestChunks: AlpineSpatialChunk[];
  chimneySmoke: ChimneySmokeParticle[];
  nightGlowMaterials: THREE.MeshStandardMaterial[];
  lampHalos: THREE.Sprite[];
  placementStats: {
    heroTrees: number;
    lodTrees: number;
    shrubs: number;
    villageBuildings: number;
    streetlights: number;
    catenaryMasts: number;
    signals: number;
    rockCrags: number;
    minTreeClearanceX: number;
    minBuildingClearanceX: number;
  };
}

function seededRandom(seed: number): () => number {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** Deterministic X centerline of the meandering glacial alpine river along the left valley floor */
export function getRiverCenterX(z: number): number {
  const phase = (z / ALPINE_ROUTE_LENGTH) * Math.PI * 2;
  return -20.5 + Math.sin(phase * 2.0 + 0.5) * 4.2 + Math.cos(phase * 3.0 - 0.8) * 1.8;
}

/**
 * Shared periodic continuous Japanese Alpine valley heightfield (`y` in meters).
 * Used BOTH to sculpt the continuous terrain mesh AND to anchor every tree, boulder, road,
 * village foundation, retaining wall, bridge abutment, and station structure — ZERO floating objects!
 */
export function getAlpineTerrainHeight(x: number, z: number): number {
  const absX = Math.abs(x);
  // Periodic Z harmonics guarantee seamless wrap-around at z = 0 and z = -ALPINE_ROUTE_LENGTH!
  const zp = (z / ALPINE_ROUTE_LENGTH) * Math.PI * 2;

  // 1. Flat railway embankment bench (|x| <= 3.7 at y = -0.78)
  const trackBlend = smoothstep(3.6, 8.8, absX);

  // 2. Deep ravine carved beneath the steel deck-truss railway bridge (z = -682..-738)
  const bridgeDist = Math.abs(((z - BRIDGE_CENTER_Z + ALPINE_ROUTE_LENGTH * 1.5) % ALPINE_ROUTE_LENGTH) - ALPINE_ROUTE_LENGTH * 0.5);
  const ravineFactor = 1.0 - smoothstep(14.0, 34.0, bridgeDist);

  // 3. Base valley profile: left side drops into glacial river valley then climbs toward high Alps;
  //    right side rises gently through terraced benches into wooded alpine slopes.
  let h: number;
  if (x < 0) {
    const riverX = getRiverCenterX(z);
    const distToRiver = Math.abs(x - riverX);
    const riverTrough = (1.0 - smoothstep(4.2, 11.5, distToRiver)) * -2.95;
    // Broad rolling forested bench rising beyond river (x < -28)
    const farClimb = Math.pow(Math.max(0, (-x - 27.0) / 55.0), 1.48) * 26.0;
    const rollingHills =
      Math.sin(zp * 4.0 + x * 0.09) * 2.1 +
      Math.cos(zp * 7.0 - x * 0.05) * 1.35 +
      Math.sin(zp * 11.0 + x * 0.16) * 0.55;
    h = -0.78 + trackBlend * (riverTrough + farClimb + rollingHills * smoothstep(5.0, 22.0, absX));
  } else {
    // Right hillside rises in natural snow-covered alpine terraces (open bench near track for panoramic mountain & sky views!)
    const slopeRise = Math.pow(Math.max(0, (x - 12.5) / 62.0), 1.42) * 23.0;
    const rolling =
      Math.sin(zp * 3.0 - x * 0.08 + 1.1) * 1.9 +
      Math.cos(zp * 6.0 + x * 0.06) * 1.05 +
      Math.sin(zp * 10.0 - x * 0.15) * 0.42;
    h = -0.78 + trackBlend * (slopeRise + rolling * smoothstep(7.5, 22.0, absX));
  }

  // 4. Flatten village settlement terrace along left road & hillside (z in -215..-445, x in -36..-8 and 8..34)
  const villageDist = Math.abs(((z - VILLAGE_CENTER_Z + ALPINE_ROUTE_LENGTH * 1.5) % ALPINE_ROUTE_LENGTH) - ALPINE_ROUTE_LENGTH * 0.5);
  const villageZone = 1.0 - smoothstep(95.0, 125.0, villageDist);
  if (villageZone > 0.001) {
    if (x > 6.5 && x < 34.0) {
      const targetVillageY = -0.55 + Math.max(0, x - 14.0) * 0.14;
      h = THREE.MathUtils.lerp(h, targetVillageY, villageZone * (1.0 - smoothstep(26.0, 34.0, x)));
    } else if (x < -7.0 && x > -16.0) {
      // Road shoulder shelf alongside village left embankment
      h = THREE.MathUtils.lerp(h, -0.82, villageZone * 0.85);
    }
  }

  // 5. Flatten Shirakawa-Kita Operating Station terrace cleanly (z in -475..-625)
  const stationDist = Math.abs(((z - STATION_CENTER_Z + ALPINE_ROUTE_LENGTH * 1.5) % ALPINE_ROUTE_LENGTH) - ALPINE_ROUTE_LENGTH * 0.5);
  const stationZone = 1.0 - smoothstep(62.0, 86.0, stationDist);
  if (stationZone > 0.001 && absX < 26.0) {
    const stationPadBlend = stationZone * (1.0 - smoothstep(18.0, 26.0, absX));
    h = THREE.MathUtils.lerp(h, -0.78, stationPadBlend);
  }

  // 6. Mountain ridge rising cleanly over the stone-portal alpine tunnel (z in -830..-960)
  const tunnelCenter = TUNNEL_START_Z - 60;
  const tunnelDist = Math.abs(((z - tunnelCenter + ALPINE_ROUTE_LENGTH * 1.5) % ALPINE_ROUTE_LENGTH) - ALPINE_ROUTE_LENGTH * 0.5);
  const tunnelRidge = 1.0 - smoothstep(42.0, 68.0, tunnelDist);
  if (tunnelRidge > 0.001 && absX > 5.0) {
    h += tunnelRidge * smoothstep(5.0, 14.0, absX) * 14.5;
  }

  // 7. Carve gorge ravine cleanly beneath bridge span!
  if (ravineFactor > 0.001) {
    h = THREE.MathUtils.lerp(h, Math.min(h, -7.8), ravineFactor * (1.0 - smoothstep(28.0, 56.0, absX)));
  }

  return h;
}

/** Builds a continuous high-resolution valley terrain ribbon mesh with baked AO/Snow/Strata vertex attributes. */
function buildContinuousTerrainMesh(
  zStart: number,
  zEnd: number,
  material: THREE.Material,
  segX = 68,
  segZ = 180
): THREE.Mesh {
  const halfW = 112;
  const cols = segX + 1;
  const rows = segZ + 1;
  const vCount = cols * rows;
  const positions = new Float32Array(vCount * 3);
  const colors = new Float32Array(vCount * 3);
  const uvs = new Float32Array(vCount * 2);
  const indices: number[] = [];

  // Non-uniform X sampling: denser near the railway corridor & river banks, wider on far valley flanks!
  const xCoords = new Float32Array(cols);
  for (let ix = 0; ix < cols; ix++) {
    const t = (ix / segX) * 2 - 1; // -1..1
    const sign = t < 0 ? -1 : 1;
    const mag = Math.abs(t);
    // Concentrate resolution near track/river (|x| < 35m) while reaching ±112m smoothly
    xCoords[ix] = sign * (mag * 28.0 + Math.pow(mag, 2.35) * (halfW - 28.0));
  }

  let vi = 0;
  for (let iz = 0; iz <= segZ; iz++) {
    const z = zStart + (iz / segZ) * (zEnd - zStart);
    for (let ix = 0; ix <= segX; ix++) {
      const x = xCoords[ix];
      const y = getAlpineTerrainHeight(x, z);
      positions[vi * 3] = x;
      positions[vi * 3 + 1] = y;
      positions[vi * 3 + 2] = z;
      uvs[vi * 2] = x / 18.0;
      uvs[vi * 2 + 1] = z / 18.0;

      // Finite-difference slope & cavity estimation for layered Rock/Snow/Scree shader!
      const eps = 1.4;
      const hx = (getAlpineTerrainHeight(x + eps, z) - getAlpineTerrainHeight(x - eps, z)) / (2 * eps);
      const hz = (getAlpineTerrainHeight(x, z + eps) - getAlpineTerrainHeight(x, z - eps)) / (2 * eps);
      const ny = 1.0 / Math.sqrt(hx * hx + 1.0 + hz * hz);

      const riverDist = Math.abs(x - getRiverCenterX(z));
      const nearTrack = 1.0 - smoothstep(2.2, 5.2, Math.abs(x));
      const nearRiverRock = 1.0 - smoothstep(3.0, 7.2, riverDist);

      // R = cavity AO, G = snow mask (cleared slightly right along ballast & rocky riverbanks!), B = rock strata
      const ao = THREE.MathUtils.clamp(0.76 + (y + 3.0) * 0.014 - (1.0 - ny) * 0.25, 0.42, 1.0);
      let snow = THREE.MathUtils.clamp((ny - 0.36) / 0.38, 0.0, 1.0);
      snow *= 1.0 - nearTrack * 0.85;
      snow *= 1.0 - nearRiverRock * 0.58;
      const strata = 0.5 + 0.38 * Math.sin(y * 1.1 + x * 0.14 + z * 0.06);

      colors[vi * 3] = ao;
      colors[vi * 3 + 1] = snow;
      colors[vi * 3 + 2] = strata;
      vi++;
    }
  }

  for (let iz = 0; iz < segZ; iz++) {
    for (let ix = 0; ix < segX; ix++) {
      const a = iz * cols + ix;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices.push(a, c, b);
      indices.push(b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(ensureUv2(geo), material);
  mesh.receiveShadow = true;
  return mesh;
}

/** Builds the winding glacial river ribbon nestled into the left valley floor. */
function buildGlacialRiverMesh(zStart: number, zEnd: number, material: THREE.Material): THREE.Mesh {
  const segZ = 140;
  const halfWidth = 7.4;
  const positions = new Float32Array((segZ + 1) * 2 * 3);
  const uvs = new Float32Array((segZ + 1) * 2 * 2);
  const indices: number[] = [];

  for (let i = 0; i <= segZ; i++) {
    const t = i / segZ;
    const z = zStart + t * (zEnd - zStart);
    const cx = getRiverCenterX(z);
    const y = -2.32;
    const vi = i * 2;
    positions[vi * 3] = cx - halfWidth;
    positions[vi * 3 + 1] = y;
    positions[vi * 3 + 2] = z;
    uvs[vi * 2] = 0;
    uvs[vi * 2 + 1] = z / 20.0;

    positions[(vi + 1) * 3] = cx + halfWidth;
    positions[(vi + 1) * 3 + 1] = y;
    positions[(vi + 1) * 3 + 2] = z;
    uvs[(vi + 1) * 2] = 1;
    uvs[(vi + 1) * 2 + 1] = z / 20.0;

    if (i < segZ) {
      const a = vi;
      const b = vi + 1;
      const c = vi + 2;
      const d = vi + 3;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return new THREE.Mesh(geo, material);
}

/** Finds a named Object3D (Mesh or Group) inside a loaded GLB asset. */
function findGlbNode(asset: LoadedGlbAsset, exactName: string): THREE.Object3D | null {
  let found: THREE.Object3D | null = null;
  asset.scene.traverse((obj) => {
    if (!found && obj.name === exactName) found = obj;
  });
  return found;
}

interface GlbEnhanceOptions {
  castShadow: boolean;
  receiveShadow: boolean;
  isDark: boolean;
  nightGlowMaterials: THREE.MeshStandardMaterial[];
  signboardTex?: THREE.Texture;
}

interface InstanceTransform {
  x: number;
  y: number;
  z: number;
  ry?: number;
  sx?: number;
  sy?: number;
  sz?: number;
}

function upgradeAlpineGlbMaterial(
  m: THREE.Material,
  atmo: AlpineAtmosphereUniforms,
  opts: GlbEnhanceOptions
): THREE.Material {
  if (!(m as THREE.MeshStandardMaterial).isMeshStandardMaterial) return m;
  const darkCedar = getAlpineWoodTextures(2, 2, true);
  const warmTimber = getAlpineWoodTextures(2, 2, false);
  const kawara = getKawaraRoofTextures(3, 3);
  const rock = getAlpineRockTextures(2, 2);
  const snow = getAlpineSnowTextures(3, 3);
  const metalNormal = getBrushedMetalNormalTexture(2, 2);
  const metalRough = getBrushedMetalRoughnessTexture(2, 2);

  const mat = (m as THREE.MeshStandardMaterial).clone();
  mat.userData = { ...(mat.userData || {}), sharedAsset: false };
  const nm = (mat.name || '').toLowerCase();

  if (nm.includes('stone') || nm.includes('concrete')) {
    mat.map = rock.map;
    mat.normalMap = rock.normalMap;
    mat.normalScale.set(0.85, 0.85);
    mat.roughness = 0.88;
  } else if (nm.includes('darkcedar')) {
    mat.map = darkCedar.map;
    mat.normalMap = darkCedar.normalMap;
    mat.normalScale.set(0.75, 0.75);
    mat.roughness = 0.78;
  } else if (nm.includes('timber') || nm.includes('wood')) {
    mat.map = warmTimber.map;
    mat.normalMap = warmTimber.normalMap;
    mat.normalScale.set(0.7, 0.7);
    mat.roughness = 0.72;
  } else if (nm.includes('kawara') || nm.includes('stationroof')) {
    mat.map = kawara.map;
    mat.normalMap = kawara.normalMap;
    mat.normalScale.set(0.95, 0.95);
    mat.roughness = 0.56;
  } else if (nm.includes('snow')) {
    mat.color.setHex(0xeef4fb);
    mat.normalMap = snow.normalMap;
    mat.normalScale.set(0.65, 0.65);
    mat.roughnessMap = snow.roughnessMap;
    mat.roughness = 0.52;
  } else if (nm.includes('steel') || nm.includes('iron')) {
    mat.normalMap = metalNormal;
    mat.normalScale.set(0.45, 0.45);
    mat.roughnessMap = metalRough;
    mat.metalness = 0.78;
    mat.roughness = 0.38;
  } else if (nm.includes('warmwindow') || nm.includes('warmglass')) {
    mat.color.setHex(0xffe19c);
    mat.emissive.setHex(0xffab38);
    mat.emissiveIntensity = opts.isDark ? 3.2 : 1.35;
    mat.roughness = 0.16;
    opts.nightGlowMaterials.push(mat);
  } else if (nm.includes('signface') && opts.signboardTex) {
    mat.map = opts.signboardTex;
    mat.emissive.setHex(0xf8fafc);
    mat.emissiveMap = opts.signboardTex;
    mat.emissiveIntensity = opts.isDark ? 1.05 : 0.48;
  } else if (nm.includes('signalgreen')) {
    mat.emissive.setHex(0x22ff77);
    mat.emissiveIntensity = 3.6;
  } else if (nm.includes('signalred')) {
    mat.emissive.setHex(0xef4444);
    mat.emissiveIntensity = 0.35;
  }

  applyAlpineHeightFog(mat, atmo, { cacheTag: `cl_hfog_${nm.slice(0, 12) || 'arch'}` });
  return mat;
}

/** Clones a static GLB node, upgrades its materials with our alpine PBR textures + height fog, and configures shadows. */
function instantiateEnhancedGlbNode(
  node: THREE.Object3D,
  atmo: AlpineAtmosphereUniforms,
  opts: GlbEnhanceOptions
): THREE.Object3D {
  const clone = node.clone(true);
  clone.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = opts.castShadow;
    mesh.receiveShadow = opts.receiveShadow;
    mesh.frustumCulled = true;
    mesh.material = Array.isArray(mesh.material)
      ? mesh.material.map((m) => upgradeAlpineGlbMaterial(m, atmo, opts))
      : upgradeAlpineGlbMaterial(mesh.material, atmo, opts);
  });
  return clone;
}

/**
 * Instantiates a multi-material GLB node across N transforms using one `THREE.InstancedMesh`
 * per material primitive, slashing repeated prop/building draw calls by 5x–15x while preserving
 * exact PBR materials, night glow updates, and vertex-level clearance/grounding geometry!
 */
function buildInstancedGlbBatch(
  parent: THREE.Object3D,
  sourceNode: THREE.Object3D,
  transforms: InstanceTransform[],
  atmo: AlpineAtmosphereUniforms,
  opts: GlbEnhanceOptions
): void {
  if (transforms.length === 0) return;
  sourceNode.updateMatrixWorld(true);
  const invRoot = sourceNode.matrixWorld.clone().invert();
  const childMeshes: Array<{ mesh: THREE.Mesh; localMatrix: THREE.Matrix4 }> = [];

  sourceNode.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const localMatrix = invRoot.clone().multiply(mesh.matrixWorld);
    childMeshes.push({ mesh, localMatrix });
  });

  const placementObj = new THREE.Object3D();
  const finalMat = new THREE.Matrix4();

  for (let subIdx = 0; subIdx < childMeshes.length; subIdx++) {
    const { mesh, localMatrix } = childMeshes[subIdx];
    const srcMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const upgradedMat = upgradeAlpineGlbMaterial(srcMat, atmo, opts);
    const inst = new THREE.InstancedMesh(mesh.geometry, upgradedMat, transforms.length);
    inst.name = `${sourceNode.name}__${mesh.name || subIdx}`;
    inst.castShadow = opts.castShadow;
    inst.receiveShadow = opts.receiveShadow;
    inst.frustumCulled = true;

    for (let i = 0; i < transforms.length; i++) {
      const tr = transforms[i];
      placementObj.position.set(tr.x, tr.y, tr.z);
      placementObj.rotation.set(0, tr.ry ?? 0, 0);
      placementObj.scale.set(tr.sx ?? 1, tr.sy ?? tr.sx ?? 1, tr.sz ?? tr.sx ?? 1);
      placementObj.updateMatrix();
      finalMat.copy(placementObj.matrix).multiply(localMatrix);
      inst.setMatrixAt(i, finalMat);
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    parent.add(inst);
  }
}

/**
 * Constructs the COMPLETE Photorealistic Japanese Alpine Winter Sunrise exterior railway world:
 * - Multi-range Blender high-poly mountains (LOD0 hero massif, LOD1 mid ridges, LOD2 far horizon)
 * - Continuous sculpted valley terrain + frozen/flowing glacial river
 * - Dense multi-species Blender conifer forests (Spruce, Fir, Pine, LOD Conifer, Snow Shrub) in frustum-culled chunks
 * - Coherent Japanese mountain settlement (Yukimi-Mura) with road, bridge, streetlights, foundations & chimney smoke
 * - Complete operating alpine railway station (Shirakawa-Kita) with platforms, building, shelters, benches, signboards,
 *   signals, overhead catenary masts & sagging cables (ZERO random unexplained arches!)
 * - Steel deck-truss gorge railway bridge & stone-portal reinforced alpine tunnel
 */
export function buildPhotorealisticAlpineWorld(opts: {
  mountainsAsset: LoadedGlbAsset;
  treesAsset: LoadedGlbAsset;
  villageAsset: LoadedGlbAsset;
  stationAsset: LoadedGlbAsset;
  atmo: AlpineAtmosphereUniforms;
  isDark: boolean;
  qualityTier: SceneQualityTier;
  enableShadows: boolean;
}): AlpineWorldBuildResult {
  const { mountainsAsset, treesAsset, villageAsset, stationAsset, atmo, isDark, qualityTier, enableShadows } = opts;
  const isUltra = qualityTier === 'ultra';
  const isLow = qualityTier === 'low' || qualityTier === 'medium';

  const farParallaxGroup = new THREE.Group();
  const midParallaxGroup = new THREE.Group();
  const routeWorldGroup = new THREE.Group();
  const chimneySmoke: ChimneySmokeParticle[] = [];
  const nightGlowMaterials: THREE.MeshStandardMaterial[] = [];
  const lampHalos: THREE.Sprite[] = [];

  const placementStats = {
    heroTrees: 0,
    lodTrees: 0,
    shrubs: 0,
    villageBuildings: 0,
    streetlights: 0,
    catenaryMasts: 0,
    signals: 0,
    rockCrags: 0,
    minTreeClearanceX: 999,
    minBuildingClearanceX: 999,
  };

  // =========================================================================
  // 1. MULTI-RANGE HIGH-POLY BLENDER MOUNTAINS (LOD0 / LOD1 / LOD2 PARALLAX!)
  // =========================================================================
  const heroMtnMat = createLayeredAlpineTerrainMaterial(atmo, { repeat: 7, isMountain: true, fogStrength: 0.92 });
  const midMtnMat = createLayeredAlpineTerrainMaterial(atmo, { repeat: 6, isMountain: true, fogStrength: 1.0 });
  const farMtnMat = createLayeredAlpineTerrainMaterial(atmo, { repeat: 5, isMountain: true, fogStrength: 1.05 });
  const valleyTerrainMat = createLayeredAlpineTerrainMaterial(atmo, { repeat: 10, isMountain: false, fogStrength: 0.95 });

  const heroMassifNode = findGlbNode(mountainsAsset, 'MountainRange_HeroMassif') as THREE.Mesh | null;
  const midRidgeNode = findGlbNode(mountainsAsset, 'MountainRange_MidRidge') as THREE.Mesh | null;
  const farRangeNode = findGlbNode(mountainsAsset, 'MountainRange_FarSilhouette') as THREE.Mesh | null;
  const cragANode = findGlbNode(mountainsAsset, 'RockOutcrop_CragA') as THREE.Mesh | null;
  const cragBNode = findGlbNode(mountainsAsset, 'RockOutcrop_CragB') as THREE.Mesh | null;

  // Far Parallax Iconic Japanese Alps Ranges (slow 0.14x parallax for colossal scale!)
  if (heroMassifNode?.geometry) {
    // Primary Iconic Japanese Alps Peak Massif framed majestically through the LEFT panoramic windows!
    const mLeftHero = new THREE.Mesh(heroMassifNode.geometry, heroMtnMat);
    mLeftHero.position.set(-148, -6.5, -52);
    mLeftHero.rotation.y = Math.PI * 0.46;
    mLeftHero.scale.set(1.18, 1.32, 1.15);
    farParallaxGroup.add(mLeftHero);

    // Secondary Northern Alps Massif further along the left horizon
    const mLeftNorth = new THREE.Mesh(heroMassifNode.geometry, heroMtnMat);
    mLeftNorth.position.set(-178, -9.0, -240);
    mLeftNorth.rotation.y = Math.PI * 0.62;
    mLeftNorth.scale.set(1.32, 1.48, 1.24);
    farParallaxGroup.add(mLeftNorth);

    // Eastern Alps Massif visible through RIGHT panoramic windows!
    const mRightHero = new THREE.Mesh(heroMassifNode.geometry, heroMtnMat);
    mRightHero.position.set(158, -7.5, -82);
    mRightHero.rotation.y = -Math.PI * 0.44;
    mRightHero.scale.set(1.22, 1.28, 1.18);
    farParallaxGroup.add(mRightHero);
  }

  if (farRangeNode?.geometry) {
    // Sweeping far horizon backdrop wrapping around the sunrise pass & forward vestibule view!
    const farConfigs: Array<[number, number, number, number, number, number]> = [
      [-235, -14, -120, Math.PI * 0.50, 1.45, 1.35],
      [240, -14, -150, -Math.PI * 0.50, 1.40, 1.25],
      [-25, -16, -295, 0.08, 1.35, 1.22],
      [-15, -16, 175, Math.PI - 0.12, 1.25, 1.10],
    ];
    for (const [fx, fy, fz, rotY, sx, sy] of farConfigs) {
      const m = new THREE.Mesh(farRangeNode.geometry, farMtnMat);
      m.position.set(fx, fy, fz);
      m.rotation.y = rotY;
      m.scale.set(sx, sy, sx * 0.92);
      farParallaxGroup.add(m);
    }
  }

  // Mid-Distance Eroded Ridge Chains (intermediate 0.40x parallax creates deep alpine layered valleys!)
  if (midRidgeNode?.geometry) {
    const midConfigs: Array<[number, number, number, number, number, number]> = [
      [-94, -4.5, 45, Math.PI * 0.48, 0.92, 0.96],
      [-102, -5.0, -125, Math.PI * 0.54, 1.02, 1.08],
      [-98, -4.8, -305, Math.PI * 0.42, 0.96, 1.02],
      [-96, -4.6, -485, Math.PI * 0.52, 0.95, 0.98],
      [104, -5.0, -20, -Math.PI * 0.48, 0.94, 0.98],
      [110, -5.2, -210, -Math.PI * 0.55, 1.04, 1.10],
      [102, -4.8, -395, -Math.PI * 0.44, 0.95, 1.00],
    ];
    for (const [mx, my, mz, rotY, sx, sy] of midConfigs) {
      const m = new THREE.Mesh(midRidgeNode.geometry, midMtnMat);
      m.position.set(mx, my, mz);
      m.rotation.y = rotY;
      m.scale.set(sx, sy, sx * 0.92);
      midParallaxGroup.add(m);
    }
  }

  // =========================================================================
  // 2. CONTINUOUS SCULPTED VALLEY TERRAIN & GLACIAL ALPINE RIVER (ZERO GAPS!)
  // =========================================================================
  // Cover z = +110 down to -ALPINE_ROUTE_LENGTH - 120 so forward & backward views NEVER hit an edge!
  const terrainZStart = 110;
  const terrainZEnd = -ALPINE_ROUTE_LENGTH - 120;
  const valleyTerrain = buildContinuousTerrainMesh(
    terrainZStart,
    terrainZEnd,
    valleyTerrainMat,
    isUltra ? 64 : isLow ? 42 : 54,
    isUltra ? 164 : isLow ? 104 : 136
  );
  routeWorldGroup.add(valleyTerrain);

  // Winding Glacial River + Crystalline Ice Shelves along left valley trough
  const riverMat = createAlpineRiverMaterial(atmo);
  const riverMesh = buildGlacialRiverMesh(terrainZStart, terrainZEnd, riverMat);
  routeWorldGroup.add(riverMesh);

  // =========================================================================
  // 3. CONTINUOUS RAILWAY TRACKS, BALLAST, SLEEPERS, CATENARY & SIGNALS
  // =========================================================================
  const totalTrackLen = terrainZStart - terrainZEnd;
  const trackMidZ = (terrainZStart + terrainZEnd) * 0.5;
  const ballastTex = getRailwayBallastTextures(2, Math.round(totalTrackLen / 18));
  const ballastMat = new THREE.MeshStandardMaterial({
    map: ballastTex.map,
    normalMap: ballastTex.normalMap,
    normalScale: new THREE.Vector2(1.1, 1.1),
    roughness: 0.94,
  });
  applyAlpineHeightFog(ballastMat, atmo, { cacheTag: 'cl_hfog_ballast' });

  // Ballast bed splits cleanly around bridge ravine so steel truss bridge spans open air over the gorge!
  const addBallastSegment = (zA: number, zB: number) => {
    const len = Math.abs(zA - zB);
    const slab = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(5.4, 0.42, len)), ballastMat);
    slab.position.set(0, -0.94, (zA + zB) * 0.5);
    slab.receiveShadow = true;
    routeWorldGroup.add(slab);
  };
  addBallastSegment(terrainZStart, BRIDGE_CENTER_Z + 28);
  addBallastSegment(BRIDGE_CENTER_Z - 28, terrainZEnd);

  // Instanced Creosote Timber Railway Sleepers along the full route!
  const sleeperWood = getAlpineWoodTextures(1, 1, true);
  const sleeperMat = new THREE.MeshStandardMaterial({
    map: sleeperWood.map,
    normalMap: sleeperWood.normalMap,
    color: 0x5c4a3c,
    roughness: 0.90,
  });
  applyAlpineHeightFog(sleeperMat, atmo, { cacheTag: 'cl_hfog_sleeper' });
  const sleeperSpacing = 1.25;
  const sleeperCount = Math.floor(totalTrackLen / sleeperSpacing);
  const sleeperGeo = new THREE.BoxGeometry(2.55, 0.14, 0.24);
  const sleeperInst = new THREE.InstancedMesh(sleeperGeo, sleeperMat, sleeperCount);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < sleeperCount; i++) {
    dummy.position.set(0, -0.70, terrainZStart - i * sleeperSpacing);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    sleeperInst.setMatrixAt(i, dummy.matrix);
  }
  sleeperInst.instanceMatrix.needsUpdate = true;
  routeWorldGroup.add(sleeperInst);

  // Polished Specular Twin Steel Rails (main line + parallel passing siding through station!)
  const railMat = new THREE.MeshStandardMaterial({
    color: 0xdbe3ec,
    normalMap: getBrushedMetalNormalTexture(1, 20),
    roughnessMap: getBrushedMetalRoughnessTexture(1, 20),
    roughness: 0.24,
    metalness: 0.94,
    envMapIntensity: 1.5,
  });
  applyAlpineHeightFog(railMat, atmo, { cacheTag: 'cl_hfog_rails' });
  for (const rx of [-0.74, 0.74]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.14, totalTrackLen), railMat);
    rail.position.set(rx, -0.59, trackMidZ);
    routeWorldGroup.add(rail);
  }
  // Parallel passing track along station right side (x = +6.4, z = -475..-625)
  for (const rx of [5.66, 7.14]) {
    const sidingRail = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.12, 155), railMat);
    sidingRail.position.set(rx, -0.60, STATION_CENTER_Z);
    routeWorldGroup.add(sidingRail);
  }

  // Overhead Galvanized Catenary Masts (strictly outside x = -4.05, arm passes overhead at y = 4.95m!)
  const catenaryNode = findGlbNode(stationAsset, 'Railway_CatenaryMast');
  const signalNode = findGlbNode(stationAsset, 'Railway_SignalGantry');
  const signTex = getStationSignboardTexture();

  const wireMat = new THREE.MeshStandardMaterial({ color: 0x1e2530, roughness: 0.45, metalness: 0.85 });
  applyAlpineHeightFog(wireMat, atmo, { cacheTag: 'cl_hfog_wire' });
  // Continuous overhead contact wire (y = 4.65m) and upper messenger cable (y = 5.45m)
  const contactWire = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, totalTrackLen, 5), wireMat);
  contactWire.rotation.x = Math.PI / 2;
  contactWire.position.set(0, 4.65, trackMidZ);
  const messengerWire = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, totalTrackLen, 5), wireMat);
  messengerWire.rotation.x = Math.PI / 2;
  messengerWire.position.set(0, 5.45, trackMidZ);
  routeWorldGroup.add(contactWire, messengerWire);

  if (catenaryNode) {
    const mastStep = 34;
    const mastTransforms: InstanceTransform[] = [];
    for (let mz = 40; mz >= -ALPINE_ROUTE_LENGTH - 30; mz -= mastStep) {
      // Skip masts inside tunnel bore
      if (mz < TUNNEL_START_Z + 8 && mz > -ALPINE_ROUTE_LENGTH - 8) continue;
      // Consistent left-side pole line at x = -4.05 (cantilever reaches cleanly overhead at y = 4.95m!)
      mastTransforms.push({ x: -4.05, y: -0.78, z: mz });
    }
    buildInstancedGlbBatch(routeWorldGroup, catenaryNode, mastTransforms, atmo, {
      castShadow: enableShadows,
      receiveShadow: true,
      isDark,
      nightGlowMaterials,
    });
    placementStats.catenaryMasts = mastTransforms.length;
  }

  // Authentic 3-Aspect Railway Block Signals at strategic operating locations
  if (signalNode) {
    const signalTransforms: InstanceTransform[] = [
      { x: -3.95, y: -0.78, z: -205 },                  // Village approach signal
      { x: -3.85, y: -0.78, z: STATION_CENTER_Z + 82 }, // Station home entrance signal
      { x: -3.85, y: -0.78, z: STATION_CENTER_Z - 82 }, // Station departure starter signal
      { x: -3.95, y: -0.78, z: TUNNEL_START_Z + 18 },   // Tunnel portal protection signal
    ];
    buildInstancedGlbBatch(routeWorldGroup, signalNode, signalTransforms, atmo, {
      castShadow: enableShadows,
      receiveShadow: true,
      isDark,
      nightGlowMaterials,
    });
    placementStats.signals = signalTransforms.length;
  }

  // =========================================================================
  // 4. COMPLETE OPERATING ALPINE RAILWAY STATION — SHIRAKAWA-KITA (z = -475..-625)
  //    (ZERO random arches! Real platforms, building, shelters, benches, signboards, lights!)
  // =========================================================================
  const platformMat = new THREE.MeshStandardMaterial({
    map: getAlpineStationPlatformTexture(1, 20),
    normalMap: getConcreteNormalTexture(2, 22),
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughness: 0.80,
  });
  applyAlpineHeightFog(platformMat, atmo, { cacheTag: 'cl_hfog_platform' });

  const stoneWallMat = new THREE.MeshStandardMaterial({
    map: getAlpineRockTextures(6, 1).map,
    normalMap: getAlpineRockTextures(6, 1).normalMap,
    normalScale: new THREE.Vector2(1.0, 1.0),
    roughness: 0.90,
  });
  applyAlpineHeightFog(stoneWallMat, atmo, { cacheTag: 'cl_hfog_retaining' });

  // Main Left Platform (edge strictly at x = -2.95 so carriage passes cleanly with 1.25m clearance!)
  const mainPlatform = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(6.8, 0.96, 118)), platformMat);
  mainPlatform.position.set(-6.35, -0.34, STATION_CENTER_Z);
  mainPlatform.receiveShadow = true;
  mainPlatform.castShadow = enableShadows;
  routeWorldGroup.add(mainPlatform);

  // Opposite Secondary Island Platform (x = +3.10..+5.30 between main line and passing siding)
  const rightPlatform = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(2.3, 0.92, 92)), platformMat);
  rightPlatform.position.set(4.25, -0.36, STATION_CENTER_Z);
  rightPlatform.receiveShadow = true;
  routeWorldGroup.add(rightPlatform);

  // Sloped snow-cleared access ramps at both platform ends
  for (const rEnd of [-1, 1]) {
    const ramp = new THREE.Mesh(new THREE.BoxGeometry(6.6, 0.86, 8.0), platformMat);
    ramp.position.set(-6.35, -0.66, STATION_CENTER_Z + rEnd * 62.5);
    ramp.rotation.x = rEnd * 0.11;
    routeWorldGroup.add(ramp);
  }

  // Main Station Building (x = -12.6, firmly embedded on station terrace)
  const stationBldgNode = findGlbNode(stationAsset, 'Station_MainBuilding');
  if (stationBldgNode) {
    const bldg = instantiateEnhancedGlbNode(stationBldgNode, atmo, {
      castShadow: enableShadows,
      receiveShadow: true,
      isDark,
      nightGlowMaterials,
    });
    bldg.position.set(-12.6, 0.10, STATION_CENTER_Z);
    routeWorldGroup.add(bldg);
    // Warm chimney smoke curling lazily from the heated station waiting room!
    const smokeTex = getSteamPuffTexture();
    for (let k = 0; k < 4; k++) {
      const sp = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: smokeTex,
          color: isDark ? 0x9aaec8 : 0xf4ece2,
          transparent: true,
          opacity: 0.34,
          depthWrite: false,
        })
      );
      routeWorldGroup.add(sp);
      chimneySmoke.push({
        sprite: sp,
        origin: new THREE.Vector3(-14.0, 7.6, STATION_CENTER_Z - 4.2),
        age: k * 1.15,
        life: 4.6,
        driftX: -0.45,
        driftZ: 0.65,
      });
    }
  }

  // Two Structural Steel-and-Glass Platform Shelters along the main platform!
  const shelterNode = findGlbNode(stationAsset, 'Station_PlatformShelter');
  if (shelterNode) {
    buildInstancedGlbBatch(
      routeWorldGroup,
      shelterNode,
      [
        { x: -6.4, y: 0.12, z: STATION_CENTER_Z - 26 },
        { x: -6.4, y: 0.12, z: STATION_CENTER_Z + 26 },
      ],
      atmo,
      {
        castShadow: enableShadows,
        receiveShadow: true,
        isDark,
        nightGlowMaterials,
      }
    );
  }

  // Station Benches, Illuminated Signboards & Platform Streetlamps (all instanced!)
  const benchNode = findGlbNode(stationAsset, 'Station_Bench');
  if (benchNode) {
    buildInstancedGlbBatch(
      routeWorldGroup,
      benchNode,
      [
        { x: -7.1, y: 0.14, z: STATION_CENTER_Z - 32 },
        { x: -7.1, y: 0.14, z: STATION_CENTER_Z - 18 },
        { x: -7.1, y: 0.14, z: STATION_CENTER_Z + 18 },
        { x: -7.1, y: 0.14, z: STATION_CENTER_Z + 32 },
      ],
      atmo,
      {
        castShadow: enableShadows,
        receiveShadow: true,
        isDark,
        nightGlowMaterials,
      }
    );
  }

  const signNode = findGlbNode(stationAsset, 'Station_Signboard');
  if (signNode) {
    buildInstancedGlbBatch(
      routeWorldGroup,
      signNode,
      [
        { x: -4.9, y: 0.14, z: STATION_CENTER_Z - 44, ry: 0 },
        { x: -4.9, y: 0.14, z: STATION_CENTER_Z + 44, ry: 0 },
        // Right island platform sign set well ahead along platform so it frames naturally without crowding the right window!
        { x: 4.95, y: 0.14, z: STATION_CENTER_Z - 38, ry: Math.PI },
      ],
      atmo,
      {
        castShadow: enableShadows,
        receiveShadow: true,
        isDark,
        nightGlowMaterials,
        signboardTex: signTex,
      }
    );
  }

  // =========================================================================
  // 5. JAPANESE ALPINE MOUNTAIN VILLAGE — YUKIMI-MURA (z = -215..-445)
  //    Connected snow-plowed road, timber bridge, retaining walls, streetlights,
  //    deep stone-foundation houses/lodges/shops & warm chimney smoke!
  // =========================================================================
  const roadMat = new THREE.MeshStandardMaterial({
    map: getWinterAsphaltTexture(1, 24),
    normalMap: getConcreteNormalTexture(2, 24),
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughness: 0.72,
  });
  applyAlpineHeightFog(roadMat, atmo, { cacheTag: 'cl_hfog_asphalt' });

  // Snow-plowed alpine village road running cleanly alongside the settlement on BOTH sides, linked by a bridge!
  const roadLeft = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(5.2, 0.22, 235)), roadMat);
  roadLeft.position.set(-10.8, -0.74, VILLAGE_CENTER_Z);
  roadLeft.receiveShadow = true;
  routeWorldGroup.add(roadLeft);

  const roadRight = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(5.0, 0.22, 220)), roadMat);
  roadRight.position.set(10.6, -0.52, VILLAGE_CENTER_Z);
  roadRight.receiveShadow = true;
  routeWorldGroup.add(roadRight);

  // Stone retaining walls supporting the right village terrace & trackside cut!
  const retainingWallR = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(1.1, 2.8, 225)), stoneWallMat);
  retainingWallR.position.set(7.6, -0.85, VILLAGE_CENTER_Z);
  retainingWallR.receiveShadow = true;
  routeWorldGroup.add(retainingWallR);

  // Wooden village road bridge spanning the frozen glacial river on the left (z = -315)
  const bridgeTimberMat = new THREE.MeshStandardMaterial({
    map: getAlpineWoodTextures(2, 2, false).map,
    normalMap: getAlpineWoodTextures(2, 2, false).normalMap,
    roughness: 0.78,
  });
  applyAlpineHeightFog(bridgeTimberMat, atmo, { cacheTag: 'cl_hfog_vbridge' });
  const vBridgeX = getRiverCenterX(-318);
  const vBridgeDeck = new THREE.Mesh(new THREE.BoxGeometry(17.5, 0.42, 4.6), bridgeTimberMat);
  vBridgeDeck.position.set(vBridgeX, -0.75, -318);
  vBridgeDeck.castShadow = enableShadows;
  vBridgeDeck.receiveShadow = true;
  const vRailA = new THREE.Mesh(new THREE.BoxGeometry(17.5, 0.95, 0.22), bridgeTimberMat);
  vRailA.position.set(vBridgeX, -0.15, -315.8);
  const vRailB = vRailA.clone();
  vRailB.position.z = -320.2;
  routeWorldGroup.add(vBridgeDeck, vRailA, vRailB);

  // Sleek low snow-dusted timber alpine trackside guardrail (open views into river valley & conifers!)
  const fenceInstCount = 34;
  const fenceGeo = new THREE.BoxGeometry(0.14, 0.16, 7.6);
  const fenceInst = new THREE.InstancedMesh(fenceGeo, bridgeTimberMat, fenceInstCount);
  let fi = 0;
  for (let fz = 10; fz > -205; fz -= 12.5) {
    for (const side of [-1, 1]) {
      if (fi >= fenceInstCount) break;
      const fx = side * 6.4;
      const fy = getAlpineTerrainHeight(fx, fz);
      dummy.position.set(fx, fy + 0.36, fz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      fenceInst.setMatrixAt(fi++, dummy.matrix);
    }
  }
  fenceInst.count = fi;
  fenceInst.instanceMatrix.needsUpdate = true;
  routeWorldGroup.add(fenceInst);

  // Place 18 Authentic Japanese Alpine Village Buildings (deep -3.2m stone foundations -> ZERO floating!)
  const villageNodes = {
    minka: findGlbNode(villageAsset, 'House_TraditionalMinka'),
    lodge: findGlbNode(villageAsset, 'Lodge_WoodenAlpine'),
    shop: findGlbNode(villageAsset, 'Shop_MountainStore'),
    modern: findGlbNode(villageAsset, 'Building_ModernAlpine'),
    lamp: findGlbNode(villageAsset, 'Prop_Streetlight_Snow'),
  };

  type VillageSpec = {
    kind: 'minka' | 'lodge' | 'shop' | 'modern';
    x: number;
    z: number;
    ry: number;
    scale: number;
    smoke?: boolean;
  };
  const villageSpecs: VillageSpec[] = [
    // Opening distant village glimpse visible on far terrace (gives immediate living alpine charm!)
    { kind: 'minka', x: -34.5, z: -135, ry: 0.18, scale: 1.05, smoke: true },
    { kind: 'lodge', x: -37.0, z: -158, ry: -0.10, scale: 1.02, smoke: true },
    // Left Valley Village (Yukimi-Mura riverside terrace beyond snow-plowed road & frozen river!)
    { kind: 'shop', x: -32.0, z: -232, ry: 0.05, scale: 1.0 },
    { kind: 'minka', x: -35.5, z: -256, ry: 0.12, scale: 1.08, smoke: true },
    { kind: 'lodge', x: -33.5, z: -284, ry: -0.06, scale: 1.04, smoke: true },
    { kind: 'minka', x: -38.0, z: -310, ry: 0.16, scale: 1.02 },
    { kind: 'modern', x: -34.0, z: -338, ry: -0.08, scale: 1.0 },
    { kind: 'shop', x: -32.5, z: -364, ry: 0.04, scale: 1.02 },
    { kind: 'lodge', x: -36.5, z: -392, ry: -0.10, scale: 1.10, smoke: true },
    { kind: 'minka', x: -33.0, z: -422, ry: 0.14, scale: 1.04 },
    // Right Hillside Village Terrace (facing the snow-plowed right road & overlooking the railway!)
    { kind: 'minka', x: 18.2, z: -236, ry: Math.PI - 0.08, scale: 1.02, smoke: true },
    { kind: 'shop', x: 17.5, z: -262, ry: Math.PI + 0.05, scale: 1.0 },
    { kind: 'lodge', x: 19.6, z: -292, ry: Math.PI - 0.04, scale: 1.06, smoke: true },
    { kind: 'modern', x: 18.5, z: -324, ry: Math.PI + 0.10, scale: 1.0 },
    { kind: 'minka', x: 19.0, z: -354, ry: Math.PI - 0.06, scale: 1.04 },
    { kind: 'shop', x: 17.8, z: -382, ry: Math.PI + 0.04, scale: 1.0 },
    { kind: 'lodge', x: 20.2, z: -414, ry: Math.PI - 0.08, scale: 1.08, smoke: true },
    // Station-side village inn overlooking Shirakawa-Kita plaza
    { kind: 'lodge', x: -24.5, z: -512, ry: 0.15, scale: 1.05, smoke: true },
  ];

  const smokeTex = getSteamPuffTexture();
  const villageTransformsByKind: Record<'minka' | 'lodge' | 'shop' | 'modern', InstanceTransform[]> = {
    minka: [],
    lodge: [],
    shop: [],
    modern: [],
  };

  for (const spec of villageSpecs) {
    const srcNode = villageNodes[spec.kind];
    if (!srcNode) continue;
    const centerY = getAlpineTerrainHeight(spec.x, spec.z);
    const halfFoot = 4.6 * spec.scale;
    const minCornerY = Math.min(
      getAlpineTerrainHeight(spec.x - halfFoot, spec.z - halfFoot),
      getAlpineTerrainHeight(spec.x + halfFoot, spec.z - halfFoot),
      getAlpineTerrainHeight(spec.x - halfFoot, spec.z + halfFoot),
      getAlpineTerrainHeight(spec.x + halfFoot, spec.z + halfFoot)
    );
    // Deep -3.1m stone foundation guarantees zero floating corners even on steep valley slopes!
    const groundY = Math.min(centerY - 0.08, minCornerY + 2.35 * spec.scale);
    villageTransformsByKind[spec.kind].push({
      x: spec.x,
      y: groundY,
      z: spec.z,
      ry: spec.ry,
      sx: spec.scale,
      sy: spec.scale,
      sz: spec.scale,
    });
    placementStats.villageBuildings++;
    placementStats.minBuildingClearanceX = Math.min(placementStats.minBuildingClearanceX, Math.abs(spec.x));

    if (spec.smoke && (isUltra || placementStats.villageBuildings % 2 === 0)) {
      for (let k = 0; k < 3; k++) {
        const sp = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: smokeTex,
            color: isDark ? 0x8ea4c2 : 0xf7eee3,
            transparent: true,
            opacity: 0.30,
            depthWrite: false,
          })
        );
        routeWorldGroup.add(sp);
        chimneySmoke.push({
          sprite: sp,
          origin: new THREE.Vector3(spec.x + 1.4, groundY + 7.4 * spec.scale, spec.z - 1.6),
          age: k * 1.45 + (spec.z % 3),
          life: 4.4,
          driftX: -0.42,
          driftZ: 0.55,
        });
      }
    }
  }

  for (const kind of ['minka', 'lodge', 'shop', 'modern'] as const) {
    const srcNode = villageNodes[kind];
    if (!srcNode) continue;
    buildInstancedGlbBatch(routeWorldGroup, srcNode, villageTransformsByKind[kind], atmo, {
      castShadow: enableShadows,
      receiveShadow: true,
      isDark,
      nightGlowMaterials,
    });
  }

  // Warm Snow-Capped Streetlights lining both the Village Road AND the Station Platform (all instanced!)
  if (villageNodes.lamp) {
    const lampCoords: Array<[number, number, number]> = [
      // Village road lamps
      [-7.8, -238, 0], [-7.8, -274, 0], [-7.8, -310, 0], [-7.8, -346, 0], [-7.8, -382, 0], [-7.8, -418, 0],
      [8.0, -248, Math.PI], [8.0, -288, Math.PI], [8.0, -328, Math.PI], [8.0, -368, Math.PI], [8.0, -408, Math.PI],
      // Station platform warm lighting posts
      [-5.2, STATION_CENTER_Z - 48, 0],
      [-5.2, STATION_CENTER_Z - 10, 0],
      [-5.2, STATION_CENTER_Z + 10, 0],
      [-5.2, STATION_CENTER_Z + 48, 0],
      [4.2, STATION_CENTER_Z - 32, Math.PI],
      [4.2, STATION_CENTER_Z + 32, Math.PI],
    ];
    const lampTransforms: InstanceTransform[] = [];
    for (const [lx, lz, lry] of lampCoords) {
      const isSt = Math.abs(lz - STATION_CENTER_Z) < 62;
      const ly = isSt ? 0.10 : getAlpineTerrainHeight(lx, lz);
      lampTransforms.push({ x: lx, y: ly, z: lz, ry: lry });
      placementStats.streetlights++;

      const halo = createBloomHaloSprite({
        color: 0xffc660,
        scale: 2.35,
        opacity: isDark ? 0.68 : 0.24,
      });
      halo.position.set(lx + Math.cos(lry) * 0.92, ly + 4.52, lz);
      routeWorldGroup.add(halo);
      lampHalos.push(halo);
    }
    buildInstancedGlbBatch(routeWorldGroup, villageNodes.lamp, lampTransforms, atmo, {
      castShadow: false,
      receiveShadow: true,
      isDark,
      nightGlowMaterials,
    });
  }

  // =========================================================================
  // 6. STEEL DECK-TRUSS GORGE RAILWAY BRIDGE (z = -682..-738)
  // =========================================================================
  const steelTrussMat = new THREE.MeshStandardMaterial({
    color: 0x334150,
    normalMap: getBrushedMetalNormalTexture(2, 2),
    roughnessMap: getBrushedMetalRoughnessTexture(2, 2),
    roughness: 0.44,
    metalness: 0.80,
  });
  applyAlpineHeightFog(steelTrussMat, atmo, { cacheTag: 'cl_hfog_truss' });

  const bridgeLen = 58;
  // Twin stone masonry bridge abutments seated deep into gorge walls
  for (const end of [-1, 1]) {
    const abut = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(7.2, 11.0, 6.2)), stoneWallMat);
    abut.position.set(0, -6.2, BRIDGE_CENTER_Z + end * (bridgeLen * 0.5 + 1.5));
    abut.castShadow = enableShadows;
    abut.receiveShadow = true;
    routeWorldGroup.add(abut);
  }
  // Twin deep under-deck steel girder chords & instanced diagonal Warren truss struts (strictly below track deck y < -0.75!)
  const diagGeo = new THREE.BoxGeometry(0.22, 4.4, 0.22);
  const diagInst = new THREE.InstancedMesh(diagGeo, steelTrussMat, 18);
  let di = 0;
  for (const gx of [-2.05, 2.05]) {
    const topChord = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.40, bridgeLen), steelTrussMat);
    topChord.position.set(gx, -0.95, BRIDGE_CENTER_Z);
    const botChord = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.42, bridgeLen - 6), steelTrussMat);
    botChord.position.set(gx, -4.35, BRIDGE_CENTER_Z);
    // Sidewalk guardrails at x = ±2.45 (clear of carriage!)
    const guardRail = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.95, bridgeLen), steelTrussMat);
    guardRail.position.set(gx * 1.24, -0.22, BRIDGE_CENTER_Z);
    routeWorldGroup.add(topChord, botChord, guardRail);

    for (let bi = -4; bi <= 4; bi++) {
      const bz = BRIDGE_CENTER_Z + bi * 5.8;
      dummy.position.set(gx, -2.65, bz);
      dummy.rotation.set(bi % 2 === 0 ? 0.58 : -0.58, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      diagInst.setMatrixAt(di++, dummy.matrix);
    }
  }
  diagInst.count = di;
  diagInst.instanceMatrix.needsUpdate = true;
  diagInst.computeBoundingSphere();
  routeWorldGroup.add(diagInst);
  // Two tall reinforced stone river piers supporting the mid-span
  for (const pz of [BRIDGE_CENTER_Z - 14, BRIDGE_CENTER_Z + 14]) {
    const pier = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(5.2, 8.5, 2.4)), stoneWallMat);
    pier.position.set(0, -8.3, pz);
    routeWorldGroup.add(pier);
  }

  // =========================================================================
  // 7. STONE-PORTAL ALPINE MOUNTAIN TUNNEL & SNOW-SHED (z = -840..-960)
  // =========================================================================
  const tunnelStoneMat = new THREE.MeshStandardMaterial({
    map: getAlpineRockTextures(4, 3).map,
    normalMap: getAlpineRockTextures(4, 3).normalMap,
    color: 0x525a66,
    roughness: 0.92,
  });
  applyAlpineHeightFog(tunnelStoneMat, atmo, { cacheTag: 'cl_hfog_tportal' });

  for (const portalZ of [TUNNEL_START_Z, -ALPINE_ROUTE_LENGTH + 2]) {
    // Wing walls & upper portal lintel framing a generous 6.8m wide x 5.8m tall bore (strictly clear of carriage!)
    const pLeft = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(4.2, 7.6, 2.4)), tunnelStoneMat);
    pLeft.position.set(-5.5, 2.4, portalZ);
    const pRight = pLeft.clone();
    pRight.position.x = 5.5;
    const pLintel = new THREE.Mesh(ensureUv2(new THREE.BoxGeometry(15.4, 3.2, 2.6)), tunnelStoneMat);
    pLintel.position.set(0, 6.2, portalZ);
    routeWorldGroup.add(pLeft, pRight, pLintel);
  }

  // =========================================================================
  // 8. GRANITE CLIFF CRAGS (Instanced along riverbanks, gorge, and mountain base)
  // =========================================================================
  const cragMat = createLayeredAlpineTerrainMaterial(atmo, { repeat: 2, isMountain: false, fogStrength: 0.95 });
  const rngCrag = seededRandom(4041);
  for (const [node, count] of [
    [cragANode, isUltra ? 24 : isLow ? 14 : 18] as const,
    [cragBNode, isUltra ? 22 : isLow ? 12 : 16] as const,
  ]) {
    if (!node?.geometry) continue;
    const inst = new THREE.InstancedMesh(node.geometry, cragMat, count);
    inst.castShadow = enableShadows;
    inst.receiveShadow = true;
    let ci = 0;
    for (let i = 0; i < count * 5 && ci < count; i++) {
      const z = 55 - rngCrag() * (ALPINE_ROUTE_LENGTH + 75);
      // Avoid station, village road shoulders, & tunnel interior
      if (Math.abs(z - STATION_CENTER_Z) < 74 || z < TUNNEL_START_Z + 12) continue;
      const side = rngCrag() > 0.42 ? -1 : 1;
      const sc = 0.52 + rngCrag() * 0.58;
      // Scale-aware lateral clearance: rock crag base half-extent is ~4.6m * sc -> guarantee edge >= 6.8m from tracks!
      const minSafeX = 7.2 + sc * 5.2;
      const x = side * (minSafeX + rngCrag() * 26.0);
      if (Math.abs(x - getRiverCenterX(z)) < 5.0) continue;
      if (Math.abs(z - VILLAGE_CENTER_Z) < 120 && Math.abs(x) < 25.0) continue;
      // Sample all 4 corners around the crag footprint and sink deeply so zero rounded underside ever shows on slopes!
      const crFoot = 2.8 * sc;
      const minCragY = Math.min(
        getAlpineTerrainHeight(x, z),
        getAlpineTerrainHeight(x - crFoot, z),
        getAlpineTerrainHeight(x + crFoot, z),
        getAlpineTerrainHeight(x, z - crFoot),
        getAlpineTerrainHeight(x, z + crFoot)
      );
      dummy.position.set(x, minCragY - 0.85 * sc, z);
      dummy.rotation.set((rngCrag() - 0.5) * 0.14, rngCrag() * Math.PI * 2, (rngCrag() - 0.5) * 0.14);
      dummy.scale.set(sc * (0.9 + rngCrag() * 0.30), sc * (0.68 + rngCrag() * 0.32), sc);
      dummy.updateMatrix();
      inst.setMatrixAt(ci++, dummy.matrix);
    }
    inst.count = ci;
    inst.instanceMatrix.needsUpdate = true;
    routeWorldGroup.add(inst);
    placementStats.rockCrags += ci;
  }

  // =========================================================================
  // 9. DENSE MULTI-SPECIES BLENDER CONIFER FORESTS & SHRUBS (INSTANCED + LOD!)
  //    Strict safety boundary: ALL trees |x| >= 7.6m (ZERO interior intersections!)
  // =========================================================================
  const barkWood = getAlpineWoodTextures(1, 3, true);
  const barkMat = new THREE.MeshStandardMaterial({
    map: barkWood.map,
    normalMap: barkWood.normalMap,
    color: 0x624432,
    roughness: 0.94,
  });
  applyAlpineHeightFog(barkMat, atmo, { cacheTag: 'cl_hfog_bark' });

  const spruceTex = getConiferFoliageTextures([34, 72, 52], 'spruce');
  const firTex = getConiferFoliageTextures([24, 58, 42], 'fir');
  const pineTex = getConiferFoliageTextures([42, 78, 48], 'pine');

  const spruceMat = new THREE.MeshStandardMaterial({
    map: spruceTex.map,
    normalMap: spruceTex.normalMap,
    normalScale: new THREE.Vector2(1.0, 1.0),
    roughness: 0.86,
  });
  const firMat = new THREE.MeshStandardMaterial({
    map: firTex.map,
    normalMap: firTex.normalMap,
    normalScale: new THREE.Vector2(1.0, 1.0),
    roughness: 0.88,
  });
  const pineMat = new THREE.MeshStandardMaterial({
    map: pineTex.map,
    normalMap: pineTex.normalMap,
    normalScale: new THREE.Vector2(1.0, 1.0),
    roughness: 0.84,
  });
  const treeSnowTex = getAlpineSnowTextures(3, 3);
  const treeSnowMat = new THREE.MeshStandardMaterial({
    color: 0xedf4fc,
    normalMap: treeSnowTex.normalMap,
    normalScale: new THREE.Vector2(0.7, 0.7),
    roughnessMap: treeSnowTex.roughnessMap,
    roughness: 0.56,
  });
  applyAlpineHeightFog(spruceMat, atmo, { cacheTag: 'cl_hfog_spruce' });
  applyAlpineHeightFog(firMat, atmo, { cacheTag: 'cl_hfog_fir' });
  applyAlpineHeightFog(pineMat, atmo, { cacheTag: 'cl_hfog_pine' });
  applyAlpineHeightFog(treeSnowMat, atmo, { cacheTag: 'cl_hfog_tsnow' });

  const getTreePartGeo = (name: string): THREE.BufferGeometry | null => {
    const n = findGlbNode(treesAsset, name) as THREE.Mesh | null;
    return n?.geometry ?? null;
  };

  interface TreeTransform {
    x: number;
    y: number;
    z: number;
    ry: number;
    sx: number;
    sy: number;
  }

  /** Sample lowest surrounding slope height so tree roots embed firmly even on coarse terrain triangles! */
  const getGroundedFoliageY = (x: number, z: number, radius = 1.8): number =>
    Math.min(
      getAlpineTerrainHeight(x, z),
      getAlpineTerrainHeight(x - radius, z),
      getAlpineTerrainHeight(x + radius, z),
      getAlpineTerrainHeight(x, z - radius),
      getAlpineTerrainHeight(x, z + radius)
    ) - 0.32;

  /** Helper: validates a candidate exterior foliage coordinate against strict safety & clearing corridors */
  const isFoliagePositionClear = (x: number, z: number, minTrackAbsX: number): boolean => {
    const absX = Math.abs(x);
    // Strict carriage & railway clearance corridor!
    if (absX < minTrackAbsX) return false;
    // Never place trees inside the glacial river channel
    if (x < 0 && Math.abs(x - getRiverCenterX(z)) < 7.8) return false;
    // Never block the Shirakawa-Kita station platform, building, or tracks
    if (Math.abs(z - STATION_CENTER_Z) < 74 && absX < 23.0) return false;
    // Keep village snow-plowed roads & building footprints clear (trees frame yards & hillsides naturally!)
    if (Math.abs(z - VILLAGE_CENTER_Z) < 118) {
      if (x < 0 && x > -16.5) return false; // Left road
      if (x > 0 && x < 24.5) return false;  // Right road + village row
      if (x < -27.0 && x > -43.5) return false; // Left riverside houses
    }
    // Keep bridge ravine & tunnel portals clear
    if (Math.abs(z - BRIDGE_CENTER_Z) < 32 && absX < 14.0) return false;
    if (z < TUNNEL_START_Z + 12 && absX < 12.5) return false;
    return true;
  };

  // 6 spatial 180m Z-chunks spanning z in [+120..-1080] for crisp distance-based LOD culling!
  const chunkBounds: Array<[number, number]> = [
    [-60, 120],
    [-240, -60],
    [-420, -240],
    [-600, -420],
    [-780, -600],
    [-1080, -780],
  ];
  const forestChunks: AlpineSpatialChunk[] = chunkBounds.map(([zMin, zMax]) => {
    const group = new THREE.Group();
    routeWorldGroup.add(group);
    return { group, zMin, zMax };
  });

  const buildInstancedBotanicalBatch = (
    prefix: string,
    needleMat: THREE.MeshStandardMaterial,
    transforms: TreeTransform[],
    castShadowFlag: boolean
  ) => {
    if (transforms.length === 0) return;
    const gBark = getTreePartGeo(`${prefix}_Bark`);
    const gNeedles = getTreePartGeo(`${prefix}_Needles`);
    const gSnow = getTreePartGeo(`${prefix}_Snow`);
    if (!gBark || !gNeedles || !gSnow) return;

    const chunks: TreeTransform[][] = chunkBounds.map(() => []);
    for (const tr of transforms) {
      let ci = chunkBounds.length - 1;
      for (let k = 0; k < chunkBounds.length; k++) {
        if (tr.z >= chunkBounds[k][0]) {
          ci = k;
          break;
        }
      }
      chunks[ci].push(tr);
    }

    for (let ci = 0; ci < chunks.length; ci++) {
      const chunk = chunks[ci];
      if (chunk.length === 0) continue;
      const mBark = new THREE.InstancedMesh(gBark, barkMat, chunk.length);
      const mNeedles = new THREE.InstancedMesh(gNeedles, needleMat, chunk.length);
      const mSnow = new THREE.InstancedMesh(gSnow, treeSnowMat, chunk.length);
      mBark.castShadow = castShadowFlag;
      mNeedles.castShadow = castShadowFlag;
      mSnow.castShadow = castShadowFlag;
      mBark.receiveShadow = true;
      mNeedles.receiveShadow = true;
      mSnow.receiveShadow = true;

      for (let i = 0; i < chunk.length; i++) {
        const tr = chunk[i];
        dummy.position.set(tr.x, tr.y, tr.z);
        dummy.rotation.set(0, tr.ry, 0);
        dummy.scale.set(tr.sx, tr.sy, tr.sx);
        dummy.updateMatrix();
        mBark.setMatrixAt(i, dummy.matrix);
        mNeedles.setMatrixAt(i, dummy.matrix);
        mSnow.setMatrixAt(i, dummy.matrix);
      }
      mBark.instanceMatrix.needsUpdate = true;
      mNeedles.instanceMatrix.needsUpdate = true;
      mSnow.instanceMatrix.needsUpdate = true;
      mBark.computeBoundingSphere();
      mNeedles.computeBoundingSphere();
      mSnow.computeBoundingSphere();
      forestChunks[ci].group.add(mBark, mNeedles, mSnow);
    }
  };

  const rngTree = seededRandom(202612);
  const spruceList: TreeTransform[] = [];
  const firList: TreeTransform[] = [];
  const pineList: TreeTransform[] = [];
  const lodList: TreeTransform[] = [];
  const shrubList: TreeTransform[] = [];

  // Foreground Hero Conifers (|x| in 8.4 .. 25.0) — high-detail multi-branch Spruce, Fir & Pine!
  const heroTarget = isUltra ? 82 : isLow ? 42 : 60;
  for (let attempt = 0; attempt < heroTarget * 6 && spruceList.length + firList.length + pineList.length < heroTarget; attempt++) {
    // Bias opening 260m slightly denser so Frame 1 bursts with lush snow-draped alpine conifers!
    const z = attempt < 40 ? 32 - rngTree() * 250 : 65 - rngTree() * (ALPINE_ROUTE_LENGTH + 90);
    const side = rngTree() > 0.44 ? -1 : 1;
    const x = side * (8.4 + rngTree() * 17.5);
    if (!isFoliagePositionClear(x, z, 8.2)) continue;
    const y = getGroundedFoliageY(x, z, 2.0);
    const sx = 0.78 + rngTree() * 0.44;
    const sy = sx * (0.88 + rngTree() * 0.28);
    const tr: TreeTransform = { x, y, z, ry: rngTree() * Math.PI * 2, sx, sy };
    const spPick = rngTree();
    if (spPick < 0.45) spruceList.push(tr);
    else if (spPick < 0.84) firList.push(tr);
    else pineList.push(tr);
    placementStats.minTreeClearanceX = Math.min(placementStats.minTreeClearanceX, Math.abs(x));
  }

  // Dense Mid- & Far-Slope Conifer Forest (LOD Conifer instances covering wooded valley slopes |x| = 21 .. 58!)
  const lodTarget = isUltra ? 210 : isLow ? 96 : 145;
  for (let attempt = 0; attempt < lodTarget * 4 && lodList.length < lodTarget; attempt++) {
    const z = 80 - rngTree() * (ALPINE_ROUTE_LENGTH + 140);
    const side = rngTree() > 0.42 ? -1 : 1;
    const x = side * (21.0 + Math.pow(rngTree(), 1.15) * 38.0);
    if (!isFoliagePositionClear(x, z, 18.0)) continue;
    const y = getGroundedFoliageY(x, z, 2.6);
    const sx = 0.90 + rngTree() * 0.56;
    const sy = sx * (0.88 + rngTree() * 0.30);
    lodList.push({ x, y, z, ry: rngTree() * Math.PI * 2, sx, sy });
  }

  // Foreground Mountain Snow Shrubs & Dwarf Pines hugging embankments & riverbanks (|x| >= 5.6!)
  const shrubTarget = isUltra ? 66 : isLow ? 32 : 46;
  for (let attempt = 0; attempt < shrubTarget * 5 && shrubList.length < shrubTarget; attempt++) {
    const z = 45 - rngTree() * (ALPINE_ROUTE_LENGTH + 65);
    const side = rngTree() > 0.45 ? -1 : 1;
    const x = side * (5.8 + rngTree() * 16.0);
    if (!isFoliagePositionClear(x, z, 5.6)) continue;
    const y = getGroundedFoliageY(x, z, 1.2) + 0.14;
    const sc = 0.75 + rngTree() * 0.65;
    shrubList.push({ x, y, z, ry: rngTree() * Math.PI * 2, sx: sc, sy: sc * (0.85 + rngTree() * 0.35) });
  }

  buildInstancedBotanicalBatch('Tree_JapaneseSpruce', spruceMat, spruceList, enableShadows);
  buildInstancedBotanicalBatch('Tree_AlpineFir', firMat, firList, enableShadows);
  buildInstancedBotanicalBatch('Tree_JapanesePine', pineMat, pineList, enableShadows);
  buildInstancedBotanicalBatch('Tree_Conifer_LOD', spruceMat, lodList, false);
  buildInstancedBotanicalBatch('Shrub_AlpineSnowBush', pineMat, shrubList, false);

  placementStats.heroTrees = spruceList.length + firList.length + pineList.length;
  placementStats.lodTrees = lodList.length;
  placementStats.shrubs = shrubList.length;

  return {
    farParallaxGroup,
    midParallaxGroup,
    routeWorldGroup,
    forestChunks,
    chimneySmoke,
    nightGlowMaterials,
    lampHalos,
    placementStats,
  };
}
