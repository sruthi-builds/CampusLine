import { Platform } from 'react-native';
import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { ensureNative3DPolyfills } from './glCompat';
import type { LightingMood } from './types';

export type ModelAssetKey =
  | 'attendant'
  | 'parachutist'
  | 'passenger'
  | 'london_eye_capsule'
  | 'train_locomotive'
  | 'pod_student_hoodie'
  | 'pod_student_kurta'
  | 'pod_student_jacket'
  | 'pod_student_cardigan'
  | 'pod_student_tee'
  | 'alpine_mountains'
  | 'alpine_trees'
  | 'alpine_village'
  | 'alpine_station';

// Static require registry so Metro bundles every Blender-authored .glb on iOS, Android, and Web
const MODEL_MODULES: Record<ModelAssetKey, number> = {
  attendant: require('../../assets/3d/models/attendant.glb'),
  parachutist: require('../../assets/3d/models/parachutist.glb'),
  passenger: require('../../assets/3d/models/passenger.glb'),
  london_eye_capsule: require('../../assets/3d/models/london_eye_capsule.glb'),
  train_locomotive: require('../../assets/3d/models/train_locomotive.glb'),
  pod_student_hoodie: require('../../assets/3d/models/pod_student_hoodie.glb'),
  pod_student_kurta: require('../../assets/3d/models/pod_student_kurta.glb'),
  pod_student_jacket: require('../../assets/3d/models/pod_student_jacket.glb'),
  pod_student_cardigan: require('../../assets/3d/models/pod_student_cardigan.glb'),
  pod_student_tee: require('../../assets/3d/models/pod_student_tee.glb'),
  alpine_mountains: require('../../assets/3d/models/alpine_mountains.glb'),
  alpine_trees: require('../../assets/3d/models/alpine_trees.glb'),
  alpine_village: require('../../assets/3d/models/alpine_village.glb'),
  alpine_station: require('../../assets/3d/models/alpine_station.glb'),
};

// Static require registry for offline GGX-prefiltered CubeUV PMREM RGBA8 atlases (336x256, maxMip=6)
const PMREM_MODULES: Record<LightingMood, number> = {
  morning: require('../../assets/3d/hdri/morning_pmrem.cub'),
  afternoon: require('../../assets/3d/hdri/afternoon_pmrem.cub'),
  dusk: require('../../assets/3d/hdri/dusk_pmrem.cub'),
  night: require('../../assets/3d/hdri/night_pmrem.cub'),
};

export interface LoadedGlbAsset {
  key: ModelAssetKey;
  scene: THREE.Group;
  animations: THREE.AnimationClip[];
  byteLength: number;
  meshCount: number;
  resolvedVia: string;
}

export interface GlbAssetDiagnostic {
  key: ModelAssetKey;
  status: 'loading' | 'loaded' | 'failed';
  resolvedVia?: string;
  byteLength?: number;
  meshCount?: number;
  animationCount?: number;
  loadMs?: number;
  stage?: string;
  errorMessage?: string;
  errorStack?: string;
}

declare global {
  // eslint-disable-next-line no-var
  var __CAMPUSLINE_3D_ASSETS__: Record<string, GlbAssetDiagnostic> | undefined;
}

const gltfCache = new Map<ModelAssetKey, Promise<LoadedGlbAsset>>();
let gltfLoaderSingleton: GLTFLoader | null = null;

function recordAssetDiagnostic(key: ModelAssetKey, diag: GlbAssetDiagnostic): void {
  if (!globalThis.__CAMPUSLINE_3D_ASSETS__) {
    globalThis.__CAMPUSLINE_3D_ASSETS__ = {};
  }
  globalThis.__CAMPUSLINE_3D_ASSETS__[key] = diag;
}

function getGltfLoader(): GLTFLoader {
  ensureNative3DPolyfills();
  if (!gltfLoaderSingleton) {
    gltfLoaderSingleton = new GLTFLoader();
  }
  return gltfLoaderSingleton;
}

function validateGlbMagic(buf: ArrayBuffer, label: string): ArrayBuffer {
  if (!buf || buf.byteLength < 20) {
    throw new Error(`3D asset '${label}' is empty or truncated (${buf?.byteLength ?? 0} bytes)`);
  }
  const view = new Uint8Array(buf, 0, 4);
  // Binary glTF 2.0 magic header: "glTF" (0x67, 0x6c, 0x54, 0x46)
  if (view[0] !== 0x67 || view[1] !== 0x6c || view[2] !== 0x54 || view[3] !== 0x46) {
    const sig = Array.from(view)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join(' ');
    throw new Error(
      `3D asset '${label}' is not a valid binary GLB (magic=${sig}, bytes=${buf.byteLength})`
    );
  }
  return buf;
}

async function readLocalFileArrayBuffer(localUri: string): Promise<ArrayBuffer> {
  const file = new File(localUri);
  const bytes = await file.bytes();
  if (!bytes || bytes.byteLength === 0) {
    throw new Error(`Expo File.bytes() returned 0 bytes for ${localUri}`);
  }
  // Always slice exact TypedArray view bounds so GLTFLoader receives a clean exact-length ArrayBuffer
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
    return bytes.buffer as ArrayBuffer;
  }
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function fetchUrlArrayBuffer(url: string, label: string): Promise<ArrayBuffer> {
  if (typeof url !== 'string' || url.length === 0) {
    throw new Error(`Invalid empty URI when fetching 3D asset '${label}'`);
  }
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching 3D asset '${label}' from ${url}`);
  }
  return res.arrayBuffer();
}

async function fetchModuleArrayBuffer(
  key: ModelAssetKey,
  moduleRef: number
): Promise<{ buffer: ArrayBuffer; resolvedVia: string }> {
  const asset = Asset.fromModule(moduleRef);
  if (!asset) {
    throw new Error(`Asset.fromModule(${String(moduleRef)}) returned null/undefined for '${key}'`);
  }

  const assetUri = typeof asset.uri === 'string' ? asset.uri : '';

  if (Platform.OS === 'web') {
    const buf = await fetchUrlArrayBuffer(assetUri, key);
    return { buffer: validateGlbMagic(buf, key), resolvedVia: 'web_fetch' };
  }

  // Native iOS & Android: resilient multi-path loader with strict string guards
  const errors: string[] = [];
  let localUri: string = typeof asset.localUri === 'string' ? asset.localUri : '';

  if (!localUri) {
    try {
      await asset.downloadAsync();
      localUri =
        typeof asset.localUri === 'string' && asset.localUri.length > 0
          ? asset.localUri
          : assetUri;
    } catch (err: any) {
      errors.push(`downloadAsync: ${err?.message || String(err)}`);
      localUri =
        typeof asset.localUri === 'string' && asset.localUri.length > 0
          ? asset.localUri
          : assetUri;
    }
  }

  // Path 1: Local file:// URI via Expo SDK 58 File.bytes()
  if (typeof localUri === 'string' && localUri.startsWith('file://')) {
    try {
      const buf = await readLocalFileArrayBuffer(localUri);
      return { buffer: validateGlbMagic(buf, key), resolvedVia: 'expo_file_bytes' };
    } catch (err: any) {
      errors.push(`File.bytes(${localUri}): ${err?.message || String(err)}`);
    }

    // Path 2: Fallback fetch() on file:// URI
    try {
      const buf = await fetchUrlArrayBuffer(localUri, key);
      return { buffer: validateGlbMagic(buf, key), resolvedVia: 'native_fetch_file' };
    } catch (err: any) {
      errors.push(`fetch(localUri): ${err?.message || String(err)}`);
    }
  }

  // Path 3: Direct HTTP(S) fetch (Metro dev server or remote CDN asset URI)
  const httpCandidate =
    typeof localUri === 'string' && (localUri.startsWith('http://') || localUri.startsWith('https://'))
      ? localUri
      : assetUri;

  if (typeof httpCandidate === 'string' && httpCandidate.length > 0) {
    try {
      const buf = await fetchUrlArrayBuffer(httpCandidate, key);
      return { buffer: validateGlbMagic(buf, key), resolvedVia: 'native_fetch_http' };
    } catch (err: any) {
      errors.push(`fetch(${httpCandidate}): ${err?.message || String(err)}`);
    }
  }

  throw new Error(
    `Failed to read native GLB '${key}' (uri=${assetUri || 'empty'}, localUri=${localUri || 'empty'}): ${errors.join(' | ')}`
  );
}

function parseGlbBuffer(buffer: ArrayBuffer, key: ModelAssetKey): Promise<GLTF> {
  // Always ensure TextDecoder, navigator.userAgent, and self are present right before GLTFParser runs!
  ensureNative3DPolyfills();
  const loader = getGltfLoader();
  return new Promise((resolve, reject) => {
    try {
      loader.parse(
        buffer,
        '',
        (gltf) => resolve(gltf),
        (err) => {
          const e = err instanceof Error ? err : new Error(String(err));
          reject(new Error(`GLTFLoader.parse('${key}.glb') failed: ${e.message}`));
        }
      );
    } catch (syncErr) {
      const e = syncErr instanceof Error ? syncErr : new Error(String(syncErr));
      const wrapped = new Error(`GLTFLoader.parse('${key}.glb') threw: ${e.message}`);
      if (e.stack) wrapped.stack = e.stack;
      reject(wrapped);
    }
  });
}

/**
 * Loads and caches a Blender-authored .glb asset across iOS, Android, and Web.
 * Always use `cloneGlbInstance` when placing into a scene so cached originals stay pristine.
 */
export function loadGlbAsset(key: ModelAssetKey): Promise<LoadedGlbAsset> {
  const existing = gltfCache.get(key);
  if (existing) return existing;

  const task = (async () => {
    const t0 = Date.now();
    let stage = 'polyfills';
    recordAssetDiagnostic(key, { key, status: 'loading', stage });

    try {
      ensureNative3DPolyfills();

      stage = 'fetch_binary';
      const { buffer, resolvedVia } = await fetchModuleArrayBuffer(key, MODEL_MODULES[key]);

      stage = 'gltf_parse';
      const gltf = await parseGlbBuffer(buffer, key);

      stage = 'finalize_scene';
      let meshCount = 0;
      gltf.scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.isMesh) {
          meshCount += 1;
          mesh.frustumCulled = true;
          // Ensure UV2 exists when UV1 exists so baked aoMap channels work without warnings
          const geo = mesh.geometry;
          if (geo) {
            geo.userData = { ...(geo.userData || {}), sharedAsset: true };
            if (geo.attributes?.uv && !geo.attributes.uv1) {
              geo.setAttribute('uv1', geo.attributes.uv);
            }
          }
          if (mesh.material) {
            const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
            for (const mat of mats) {
              mat.userData = { ...(mat.userData || {}), sharedAsset: true };
            }
          }
        }
      });

      const loadMs = Date.now() - t0;
      const animCount = (gltf.animations || []).length;
      recordAssetDiagnostic(key, {
        key,
        status: 'loaded',
        resolvedVia,
        byteLength: buffer.byteLength,
        meshCount,
        animationCount: animCount,
        loadMs,
        stage: 'ready',
      });

      console.log(
        `[CampusLine3D:asset] Loaded '${key}.glb' via ${resolvedVia} (${buffer.byteLength}B, ${meshCount} meshes, ${animCount} clips) in ${loadMs}ms`
      );

      return {
        key,
        scene: gltf.scene,
        animations: gltf.animations || [],
        byteLength: buffer.byteLength,
        meshCount,
        resolvedVia,
      };
    } catch (err: any) {
      const msg = err instanceof Error ? err.message : String(err);
      const stack = err instanceof Error ? err.stack : undefined;
      recordAssetDiagnostic(key, {
        key,
        status: 'failed',
        stage,
        errorMessage: msg,
        errorStack: stack,
      });
      console.error(
        `[CampusLine3D:asset] Failed loading '${key}.glb' at stage=${stage}: ${msg}`,
        stack ? `\n${stack.split('\n').slice(0, 6).join('\n')}` : ''
      );
      gltfCache.delete(key);
      throw err;
    }
  })();

  gltfCache.set(key, task);
  return task;
}

/**
 * Properly clones a loaded GLB (including SkinnedMesh skeleton bindings via SkeletonUtils.clone)
 * and creates a dedicated AnimationMixer + named clip map.
 * Optionally clones & enhances materials via callback so per-instance shaders/tints stay isolated.
 */
export function cloneGlbInstance(
  asset: LoadedGlbAsset,
  opts?: {
    castShadow?: boolean;
    receiveShadow?: boolean;
    cloneMaterials?: boolean;
    onMaterial?: (mat: THREE.MeshStandardMaterial, meshName: string) => void;
  }
): {
  root: THREE.Object3D;
  mixer: THREE.AnimationMixer;
  actions: Record<string, THREE.AnimationAction>;
} {
  const root = SkeletonUtils.clone(asset.scene);
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh) {
      if (opts?.castShadow !== undefined) mesh.castShadow = opts.castShadow;
      if (opts?.receiveShadow !== undefined) mesh.receiveShadow = opts.receiveShadow;
      // Avoid skinned bounding-box frustum pop-out during large animations like parachute deployment
      if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) {
        mesh.frustumCulled = false;
      }
      if (opts?.cloneMaterials || opts?.onMaterial) {
        const applyMat = (m: THREE.Material) => {
          const cloned = opts?.cloneMaterials ? m.clone() : m;
          if (opts?.cloneMaterials) {
            cloned.userData = { ...(cloned.userData || {}), sharedAsset: false };
          }
          if (opts?.onMaterial && (cloned as THREE.MeshStandardMaterial).isMeshStandardMaterial) {
            opts.onMaterial(cloned as THREE.MeshStandardMaterial, mesh.name || cloned.name || '');
          }
          return cloned;
        };
        if (Array.isArray(mesh.material)) {
          mesh.material = mesh.material.map(applyMat);
        } else if (mesh.material) {
          mesh.material = applyMat(mesh.material);
        }
      }
    }
  });

  const mixer = new THREE.AnimationMixer(root);
  const actions: Record<string, THREE.AnimationAction> = {};
  for (const clip of asset.animations) {
    actions[clip.name] = mixer.clipAction(clip);
  }
  return { root, mixer, actions };
}

/** Pre-warm commonly used models asynchronously without blocking UI startup */
export function preloadCoreModels(keys: ModelAssetKey[]): void {
  ensureNative3DPolyfills();
  for (const k of keys) {
    loadGlbAsset(k).catch(() => {});
  }
}

// ===========================================================================
// OFFLINE PRECOMPUTED HDRI PMREM CUBEUV BINARY LOADER (.cub — ZERO RUNTIME PMREM!)
// ===========================================================================

const pmremPromiseCache = new Map<LightingMood, Promise<THREE.DataTexture>>();
const pmremSyncCache = new Map<LightingMood, THREE.DataTexture>();

function parseClpmBuffer(buf: ArrayBuffer, mood: LightingMood): THREE.DataTexture {
  if (!buf || buf.byteLength < 16) {
    throw new Error(`PMREM asset '${mood}' is empty or truncated`);
  }
  const hdr = new DataView(buf, 0, 16);
  const magic =
    String.fromCharCode(hdr.getUint8(0), hdr.getUint8(1), hdr.getUint8(2), hdr.getUint8(3));
  if (magic !== 'CLPM') {
    throw new Error(`PMREM asset '${mood}' invalid magic '${magic}'`);
  }
  const width = hdr.getUint16(6, true);
  const height = hdr.getUint16(8, true);
  const expectedBytes = 16 + width * height * 4;
  if (buf.byteLength < expectedBytes) {
    throw new Error(`PMREM asset '${mood}' truncated (${buf.byteLength} < ${expectedBytes})`);
  }
  const pixels = new Uint8Array(buf, 16, width * height * 4);
  const tex = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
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

async function fetchRawPmremBuffer(mood: LightingMood, moduleRef: number): Promise<ArrayBuffer> {
  const asset = Asset.fromModule(moduleRef);
  if (!asset) throw new Error(`Asset.fromModule failed for PMREM '${mood}'`);
  const assetUri = typeof asset.uri === 'string' ? asset.uri : '';
  if (Platform.OS === 'web') {
    return fetchUrlArrayBuffer(assetUri, `pmrem_${mood}`);
  }
  let localUri = typeof asset.localUri === 'string' ? asset.localUri : '';
  if (!localUri) {
    try {
      await asset.downloadAsync();
      localUri = typeof asset.localUri === 'string' && asset.localUri.length > 0 ? asset.localUri : assetUri;
    } catch {
      localUri = assetUri;
    }
  }
  if (typeof localUri === 'string' && localUri.startsWith('file://')) {
    try {
      return await readLocalFileArrayBuffer(localUri);
    } catch {
      return fetchUrlArrayBuffer(localUri, `pmrem_${mood}`);
    }
  }
  return fetchUrlArrayBuffer(localUri || assetUri, `pmrem_${mood}`);
}

/** Synchronously returns cached precomputed maxMip=6 CubeUV PMREM DataTexture if already loaded */
export function getCachedPmremSync(mood: LightingMood): THREE.DataTexture | null {
  return pmremSyncCache.get(mood) ?? null;
}

/**
 * Loads and caches an offline-prefiltered 336x256 (maxMip=6, 64x64 mirror faces) RGBA8 CubeUV
 * environment map. Never runs PMREMGenerator or allocates HalfFloat render targets at runtime!
 */
export function loadPrecomputedPmrem(mood: LightingMood): Promise<THREE.DataTexture> {
  const cached = pmremPromiseCache.get(mood);
  if (cached) return cached;

  ensureNative3DPolyfills();
  const promise = (async () => {
    const buf = await fetchRawPmremBuffer(mood, PMREM_MODULES[mood]);
    const tex = parseClpmBuffer(buf, mood);
    pmremSyncCache.set(mood, tex);
    return tex;
  })();

  promise.catch(() => {
    pmremPromiseCache.delete(mood);
  });
  pmremPromiseCache.set(mood, promise);
  return promise;
}

/** Pre-warms Morning & Night offline PMREM atlases on app start (Afternoon/Dusk lazy-cached on demand) */
export function preloadCorePmrems(): void {
  loadPrecomputedPmrem('morning').catch(() => {});
  loadPrecomputedPmrem('night').catch(() => {});
}

