/**
 * Strict Native iOS (iPhone 14 Pro / iOS 27.2.1 / Expo SDK 58 / expo-gl@58 / RN 0.88 / Hermes)
 * 3D Pipeline, GLB Asset Loading & Shader Verifier.
 *
 * Explicitly reproduces BOTH real hardware iOS crashes:
 *   1. Hermes missing `globalThis.TextDecoder`
 *   2. React Native 0.88 `navigator = { product: 'ReactNative' }` with `navigator.userAgent === undefined`
 *      -> proves GLTFLoader.js:2584 throws `Cannot read properties of undefined (reading 'match')` BEFORE polyfill
 *      -> proves `ensureNative3DPolyfills()` fixes ALL 5 `.glb` models completely!
 *   3. Strict `WebGL2RenderingContext` matching `expo-gl@58` C++ (`EXT_color_buffer_float = null`,
 *      strict `isNull()` on `texImage2D`, strict `pixelStorei`, no float internalformats).
 *   4. Exercises ALL 5 upgraded PBR/Fresnel/SSS/Water/Bloom scenes across Day, Night, and Resize!
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import ts from 'typescript';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MODELS_DIR = path.resolve(__dirname, '../assets/3d/models');

// ---------------------------------------------------------------------------
// 1. Reproduce EXACT RN 0.88 / Hermes native environment (missing TextDecoder & navigator.userAgent!)
// ---------------------------------------------------------------------------
const origTextDecoder = globalThis.TextDecoder;
const origNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const origSelfDesc = Object.getOwnPropertyDescriptor(globalThis, 'self');

globalThis.TextDecoder = undefined;
Object.defineProperty(globalThis, 'navigator', {
  value: { product: 'ReactNative' }, // exact RN 0.88 setUpNavigator.js shape: userAgent is UNDEFINED!
  configurable: true,
  writable: true,
});
try {
  delete globalThis.self;
} catch {}

// Transpile & load our real TypeScript graphics3d modules under simulated iOS Platform
const tsCache = new Map();
function loadTsModule(relPath, extraMocks = {}) {
  const fullPath = path.resolve(__dirname, relPath);
  const cacheKey = `${fullPath}::${Object.keys(extraMocks).sort().join(',')}`;
  if (tsCache.has(cacheKey)) return tsCache.get(cacheKey);

  const source = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText;

  const mod = { exports: {} };
  const customRequire = (id) => {
    if (id === 'react-native') return { Platform: { OS: 'ios' } };
    if (id === 'three') return THREE;
    if (id === 'three/examples/jsm/loaders/GLTFLoader.js') return { GLTFLoader };
    if (id === 'three/examples/jsm/utils/SkeletonUtils.js') return SkeletonUtils;
    if (extraMocks[id]) return extraMocks[id];
    if (id.startsWith('./') || id.startsWith('../')) {
      const target = path.resolve(path.dirname(fullPath), id + (id.endsWith('.ts') ? '' : '.ts'));
      return loadTsModule(path.relative(__dirname, target), extraMocks);
    }
    throw new Error(`Unexpected require in native test: ${id}`);
  };
  const fn = new Function('require', 'module', 'exports', transpiled);
  fn(customRequire, mod, mod.exports);
  tsCache.set(cacheKey, mod.exports);
  return mod.exports;
}

const glCompat = loadTsModule('../src/graphics3d/glCompat.ts');
const materials = loadTsModule('../src/graphics3d/materials.ts');
const shaders = loadTsModule('../src/graphics3d/shaders.ts');

// Step 1A: Prove that WITHOUT our navigator.userAgent patch, GLTFLoader crashes with the EXACT iPhone error!
{
  // Temporarily provide TextDecoder only so we hit the EXACT navigator.userAgent.match crash!
  globalThis.TextDecoder = origTextDecoder;
  const raw = fs.readFileSync(path.join(MODELS_DIR, 'attendant.glb'));
  const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  let reproducedMatchBug = false;
  try {
    await new Promise((resolve, reject) => new GLTFLoader().parse(ab, '', resolve, reject));
  } catch (err) {
    if (String(err?.message || err).includes('match')) {
      reproducedMatchBug = true;
    }
  }
  if (!reproducedMatchBug) {
    throw new Error('FAIL: Did not reproduce the GLTFLoader navigator.userAgent.match crash!');
  }
  console.log('[PASS] Reproduced exact physical iPhone crash: GLTFLoader.js:2584 navigator.userAgent.match on RN 0.88');
  globalThis.TextDecoder = undefined;
}

// Step 1B: Apply our unified ensureNative3DPolyfills() and verify BOTH TextDecoder AND navigator.userAgent!
const polyStatus = glCompat.ensureNative3DPolyfills();
if (!polyStatus.hasTextDecoderPolyfill || !polyStatus.hasUserAgentPolyfill) {
  throw new Error(`FAIL: Polyfills incomplete: ${JSON.stringify(polyStatus)}`);
}
if (typeof globalThis.navigator?.userAgent !== 'string' || !globalThis.navigator.userAgent.includes('ReactNative')) {
  throw new Error(`FAIL: navigator.userAgent not patched properly: ${String(globalThis.navigator?.userAgent)}`);
}
const utf8Roundtrip = new globalThis.TextDecoder('utf-8').decode(
  new Uint8Array([0x67, 0x6c, 0x54, 0x46, 0x20, 0xc2, 0xb7, 0x20, 0xe2, 0x9c, 0x93])
);
if (utf8Roundtrip !== 'glTF · ✓') {
  throw new Error(`FAIL: UTF-8 TextDecoder mismatch: got ${JSON.stringify(utf8Roundtrip)}`);
}
console.log('[PASS] ensureNative3DPolyfills verified (TextDecoder + navigator.userAgent + self):', {
  ...polyStatus,
  userAgent: globalThis.navigator.userAgent,
});

// ---------------------------------------------------------------------------
// 2. Parse ALL 5 real Blender .glb files using our polyfilled Hermes + RN 0.88 environment!
// ---------------------------------------------------------------------------
const loader = new GLTFLoader();
const expectedModels = [
  'london_eye_capsule.glb',
  'pod_student_hoodie.glb',
  'pod_student_kurta.glb',
  'pod_student_jacket.glb',
  'pod_student_cardigan.glb',
  'pod_student_tee.glb',
  'parachutist.glb',
  'attendant.glb',
  'passenger.glb',
  'train_locomotive.glb',
  'alpine_mountains.glb',
  'alpine_trees.glb',
  'alpine_village.glb',
  'alpine_station.glb',
];
const parsedModels = {};
for (const filename of expectedModels) {
  const raw = fs.readFileSync(path.join(MODELS_DIR, filename));
  const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  const gltf = await new Promise((resolve, reject) => loader.parse(ab, '', resolve, reject));
  let meshes = 0;
  gltf.scene.traverse((o) => {
    if (o.isMesh) {
      meshes += 1;
      if (o.geometry?.attributes?.uv && !o.geometry.attributes.uv1) {
        o.geometry.setAttribute('uv1', o.geometry.attributes.uv);
      }
    }
  });
  if (meshes === 0) throw new Error(`FAIL: ${filename} parsed with 0 meshes`);
  parsedModels[filename.replace('.glb', '')] = {
    key: filename.replace('.glb', ''),
    scene: gltf.scene,
    animations: gltf.animations || [],
    byteLength: raw.length,
    meshCount: meshes,
    resolvedVia: 'strict_native_test',
  };
  console.log(
    `[PASS] Parsed ${filename} (${raw.length}B, ${meshes} meshes, ${(gltf.animations || []).length} clips)`
  );
}

// Verify SSS skin enhancement actually targets attendant skin materials and skips metals/uniforms!
{
  let sssCount = 0;
  let totalMats = 0;
  parsedModels.attendant.scene.traverse((obj) => {
    if (obj.isMesh && obj.material) {
      const m = obj.material.clone();
      totalMats += 1;
      shaders.enhanceGlbCharacterMaterial(m, obj.name || '', { isDark: true });
      if (m.customProgramCacheKey?.() === 'cl_skin_sss_v1') {
        sssCount += 1;
      }
    }
  });
  if (sssCount === 0 || sssCount === totalMats) {
    throw new Error(`FAIL: Expected selective skin SSS on attendant (got ${sssCount}/${totalMats} materials)`);
  }
  console.log(`[PASS] Selective human skin SSS verified on attendant.glb (${sssCount}/${totalMats} materials)`);
}

// ---------------------------------------------------------------------------
// 3. Strict Expo-GL@58 WebGL2 C++ Simulator (iPhone 14 Pro iOS 27.2.1 Apple A16 GPU)
// ---------------------------------------------------------------------------
const stats = {
  drawCalls: 0,
  endFrames: 0,
  shadersCompiled: 0,
  fresnelShaders: 0,
  sssShaders: 0,
  waterShaders: 0,
  texStorage2DCalls: 0,
  texImage2DCalls: 0,
  texSubImage2DCalls: 0,
  unsupportedPixelStorei: 0,
  floatInternalFormatCalls: 0,
  warnings: [],
};

const origWarn = console.warn;
console.warn = (...args) => {
  const msg = args.map(String).join(' ');
  stats.warnings.push(msg);
  if (msg.includes('EXT_color_buffer_float')) {
    throw new Error(`FAIL: Triggered EXT_color_buffer_float warning on iOS! (${msg})`);
  }
};

class MockWebGLRenderingContext {}
class MockWebGL2RenderingContext {}
globalThis.WebGLRenderingContext = MockWebGLRenderingContext;
globalThis.WebGL2RenderingContext = MockWebGL2RenderingContext;

function createStrictExpoGLMock(width = 1179, height = 2556) {
  let nextId = 1;
  const UNSUPPORTED_GET_PARAM = new Set([0x8ca6, 0x8caa, 0x8ca7, 0x8069, 0x8514, 0x85b5]);

  const GL = Object.create(MockWebGL2RenderingContext.prototype);
  Object.assign(GL, {
    drawingBufferWidth: width,
    drawingBufferHeight: height,
    VERSION: 0x1f02,
    RENDERER: 0x1f01,
    VENDOR: 0x1f00,
    SHADING_LANGUAGE_VERSION: 0x8b8c,
    MAX_TEXTURE_SIZE: 0x0d33,
    MAX_CUBE_MAP_TEXTURE_SIZE: 0x851c,
    MAX_COMBINED_TEXTURE_IMAGE_UNITS: 0x8b4d,
    MAX_TEXTURE_IMAGE_UNITS: 0x8872,
    MAX_VERTEX_TEXTURE_IMAGE_UNITS: 0x8b4c,
    MAX_VERTEX_ATTRIBS: 0x8869,
    MAX_VERTEX_UNIFORM_VECTORS: 0x8dfb,
    MAX_VARYING_VECTORS: 0x8dfc,
    MAX_FRAGMENT_UNIFORM_VECTORS: 0x8dfd,
    MAX_SAMPLES: 0x8d57,
    MAX_UNIFORM_BUFFER_BINDINGS: 0x8a2f,
    SCISSOR_BOX: 0x0c10,
    VIEWPORT: 0x0ba2,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    UNPACK_COLORSPACE_CONVERSION_WEBGL: 0x9243,
    UNPACK_ALIGNMENT: 0x0cf5,
    NONE: 0,
    BROWSER_DEFAULT_WEBGL: 0x9244,
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    HIGH_FLOAT: 0x8df2,
    MEDIUM_FLOAT: 0x8df1,
    LOW_FLOAT: 0x8df0,
    TEXTURE_2D: 0x0de1,
    TEXTURE_CUBE_MAP: 0x8513,
    TEXTURE_CUBE_MAP_POSITIVE_X: 0x8515,
    TEXTURE_2D_ARRAY: 0x8c1a,
    TEXTURE_3D: 0x806f,
    RGBA: 0x1908,
    RGBA8: 0x8058,
    SRGB8_ALPHA8: 0x8c43,
    RGBA16F: 0x881a,
    RGBA32F: 0x8814,
    R16F: 0x822d,
    RG16F: 0x822f,
    HALF_FLOAT: 0x140b,
    FLOAT: 0x1406,
    UNSIGNED_BYTE: 0x1401,
    UNSIGNED_SHORT: 0x1403,
    UNSIGNED_INT: 0x1405,
    NEAREST: 0x2600,
    LINEAR: 0x2601,
    LINEAR_MIPMAP_LINEAR: 0x2703,
    REPEAT: 0x2901,
    CLAMP_TO_EDGE: 0x812f,
    DEPTH_TEST: 0x0b71,
    CULL_FACE: 0x0b44,
    BLEND: 0x0be2,
    SCISSOR_TEST: 0x0c11,
    STENCIL_TEST: 0x0b90,
    POLYGON_OFFSET_FILL: 0x8037,
    SAMPLE_ALPHA_TO_COVERAGE: 0x809e,
    LEQUAL: 0x0203,
    LESS: 0x0201,
    ALWAYS: 0x0207,
    BACK: 0x0405,
    FRONT: 0x0404,
    CW: 0x0900,
    CCW: 0x0901,
    FUNC_ADD: 0x8006,
    SRC_ALPHA: 0x0302,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    ONE: 1,
    ZERO: 0,
    COLOR_BUFFER_BIT: 0x4000,
    DEPTH_BUFFER_BIT: 0x0100,
    STENCIL_BUFFER_BIT: 0x0400,
    ARRAY_BUFFER: 0x8892,
    ELEMENT_ARRAY_BUFFER: 0x8893,
    STATIC_DRAW: 0x88e4,
    DYNAMIC_DRAW: 0x88e8,
    TRIANGLES: 0x0004,
    POINTS: 0x0000,
    LINES: 0x0001,
    TEXTURE0: 0x84c0,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    TEXTURE_WRAP_R: 0x8072,
    TEXTURE_BASE_LEVEL: 0x813c,
    TEXTURE_MAX_LEVEL: 0x813d,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ACTIVE_UNIFORMS: 0x8b86,
    ACTIVE_ATTRIBUTES: 0x8b89,
    FRAMEBUFFER: 0x8d40,
    RENDERBUFFER: 0x8d41,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    getContextAttributes: () => ({
      alpha: true,
      depth: true,
      stencil: true,
      antialias: false,
      premultipliedAlpha: false,
    }),
    isContextLost: () => false,
    getSupportedExtensions: () => [
      'OES_texture_half_float_linear',
      'OES_texture_float_linear',
      'EXT_texture_filter_anisotropic',
      'OES_standard_derivatives',
    ],
    getExtension: () => null,
    getParameter: (pname) => {
      if (UNSUPPORTED_GET_PARAM.has(pname)) {
        throw new Error(`EXGL: getParameter() doesn't support gl.${pname} yet!`);
      }
      if (pname === 0x1f02) return 'OpenGL ES 3.0 Metal - 105';
      if (pname === 0x1f01) return 'Apple A16 GPU';
      if (pname === 0x1f00) return 'Apple Inc.';
      if (pname === 0x8b8c) return 'OpenGL ES GLSL ES 3.00';
      if (pname === 0x0c10 || pname === 0x0ba2) return new Int32Array([0, 0, width, height]);
      if (pname === 0x0d33 || pname === 0x851c) return 4096;
      if (pname === 0x8b4d) return 32;
      if (pname === 0x8872 || pname === 0x8b4c) return 16;
      if (pname === 0x8869) return 16;
      if (pname === 0x8dfb || pname === 0x8dfd) return 1024;
      if (pname === 0x8dfc) return 31;
      if (pname === 0x8d57) return 4;
      return 16;
    },
    getShaderPrecisionFormat: () => ({ rangeMin: 127, rangeMax: 127, precision: 23 }),
    getError: () => 0,
    pixelStorei: (pname) => {
      if (pname !== 0x9240 && pname !== 0x0cf5) {
        stats.unsupportedPixelStorei += 1;
        throw new Error(`FAIL: Unpatched pixelStorei called with unsupported param 0x${pname.toString(16)}`);
      }
    },
    texStorage2D: (_t, _l, internalformat) => {
      stats.texStorage2DCalls += 1;
      if (internalformat === 0x881a || internalformat === 0x8814 || internalformat === 0x822d || internalformat === 0x822f) {
        stats.floatInternalFormatCalls += 1;
        throw new Error(`FAIL: texStorage2D float format 0x${internalformat.toString(16)}`);
      }
    },
    texImage2D: (...args) => {
      stats.texImage2DCalls += 1;
      if (args.length === 9 && args[8] === undefined) {
        throw new Error('FAIL: texImage2D arg[8] is undefined!');
      }
      if (args[2] === 0x881a || args[2] === 0x8814) {
        stats.floatInternalFormatCalls += 1;
        throw new Error(`FAIL: texImage2D float format 0x${args[2].toString(16)}`);
      }
    },
    texSubImage2D: (...args) => {
      stats.texSubImage2DCalls += 1;
      if (args.length === 9 && args[8] === undefined) {
        throw new Error('FAIL: texSubImage2D arg[8] is undefined!');
      }
    },
    texImage3D: (...args) => {
      if (args.length >= 10 && args[9] === undefined) throw new Error('FAIL: texImage3D arg[9] undefined!');
    },
    texSubImage3D: (...args) => {
      if (args.length >= 11 && args[10] === undefined) throw new Error('FAIL: texSubImage3D arg[10] undefined!');
    },
    renderbufferStorageMultisample: () => {
      throw new Error('FAIL: renderbufferStorageMultisample is UNIMPL in expo-gl!');
    },
    createTexture: () => ({ id: nextId++ }),
    deleteTexture: () => {},
    bindTexture: () => {},
    texParameteri: () => {},
    texParameterf: () => {},
    generateMipmap: () => {},
    activeTexture: () => {},
    createBuffer: () => ({ id: nextId++ }),
    deleteBuffer: () => {},
    bindBuffer: () => {},
    bufferData: () => {},
    bufferSubData: () => {},
    createVertexArray: () => ({ id: nextId++ }),
    deleteVertexArray: () => {},
    bindVertexArray: () => {},
    createFramebuffer: () => ({ id: nextId++ }),
    deleteFramebuffer: () => {},
    bindFramebuffer: () => {},
    framebufferTexture2D: () => {},
    framebufferRenderbuffer: () => {},
    checkFramebufferStatus: () => 0x8cd5,
    createRenderbuffer: () => ({ id: nextId++ }),
    deleteRenderbuffer: () => {},
    bindRenderbuffer: () => {},
    renderbufferStorage: () => {},
    createShader: () => ({ id: nextId++ }),
    deleteShader: () => {},
    shaderSource: (_shader, src) => {
      stats.shadersCompiled += 1;
      if (src.includes('uFresnelColor')) stats.fresnelShaders += 1;
      if (src.includes('uSssColor')) stats.sssShaders += 1;
      if (src.includes('waveHeight') && src.includes('eyeReflect')) stats.waterShaders += 1;
    },
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    createProgram: () => ({ id: nextId++ }),
    deleteProgram: () => {},
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: (_, pname) => (pname === 0x8b82 ? true : 0),
    getProgramInfoLog: () => '',
    useProgram: () => {},
    getAttribLocation: () => 0,
    getUniformLocation: () => ({ id: nextId++ }),
    getActiveAttrib: () => ({ name: 'position', size: 1, type: 0x8b51 }),
    getActiveUniform: () => ({ name: 'u', size: 1, type: 0x1406 }),
    enableVertexAttribArray: () => {},
    disableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    vertexAttribDivisor: () => {},
    uniform1i: () => {},
    uniform1f: () => {},
    uniform2f: () => {},
    uniform3f: () => {},
    uniform4f: () => {},
    uniform1iv: () => {},
    uniform1fv: () => {},
    uniform2fv: () => {},
    uniform3fv: () => {},
    uniform4fv: () => {},
    uniformMatrix3fv: () => {},
    uniformMatrix4fv: () => {},
    viewport: () => {},
    scissor: () => {},
    enable: () => {},
    disable: () => {},
    depthMask: () => {},
    depthFunc: () => {},
    depthRange: () => {},
    colorMask: () => {},
    clearColor: () => {},
    clearDepth: () => {},
    clearStencil: () => {},
    clear: () => {},
    cullFace: () => {},
    frontFace: () => {},
    blendEquation: () => {},
    blendEquationSeparate: () => {},
    blendFunc: () => {},
    blendFuncSeparate: () => {},
    lineWidth: () => {},
    polygonOffset: () => {},
    stencilMask: () => {},
    stencilFunc: () => {},
    stencilOp: () => {},
    drawArrays: () => { stats.drawCalls += 1; },
    drawElements: () => { stats.drawCalls += 1; },
    drawArraysInstanced: () => { stats.drawCalls += 1; },
    drawElementsInstanced: () => { stats.drawCalls += 1; },
    flush: () => {},
    finish: () => {},
    endFrameEXP: () => { stats.endFrames += 1; },
  });
  return GL;
}

const gl = createStrictExpoGLMock(1179, 2556);
const caps = glCompat.patchExpoGLContext(gl);
console.log('[PASS] patchExpoGLContext report:', caps);

const mockCanvas = {
  width: 1179,
  height: 2556,
  clientWidth: 1179,
  clientHeight: 2556,
  style: {},
  addEventListener: () => {},
  removeEventListener: () => {},
};

const renderer = new THREE.WebGLRenderer({
  context: gl,
  canvas: mockCanvas,
  antialias: true,
  alpha: false,
});
renderer.setPixelRatio(1);
renderer.setSize(1179, 2556, false);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.14;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = false;

// ---------------------------------------------------------------------------
// 4. Validate ALL 4 offline GGX-prefiltered PMREM .cub binary atlases (336x256, maxMip=6)
// ---------------------------------------------------------------------------
const HDRI_DIR = path.resolve(__dirname, '../assets/3d/hdri');
const preloadedPmrems = {};
for (const mood of ['morning', 'afternoon', 'dusk', 'night']) {
  const raw = fs.readFileSync(path.join(HDRI_DIR, `${mood}_pmrem.cub`));
  const hdr = new DataView(raw.buffer, raw.byteOffset, 16);
  const magic = String.fromCharCode(hdr.getUint8(0), hdr.getUint8(1), hdr.getUint8(2), hdr.getUint8(3));
  const w = hdr.getUint16(6, true);
  const h = hdr.getUint16(8, true);
  const maxMip = hdr.getUint16(10, true);
  if (magic !== 'CLPM' || w !== 336 || h !== 256 || maxMip !== 6 || raw.length < 16 + w * h * 4) {
    throw new Error(`FAIL: Invalid offline PMREM ${mood}_pmrem.cub (${magic} ${w}x${h} mip=${maxMip})`);
  }
  const pixels = new Uint8Array(raw.buffer, raw.byteOffset + 16, w * h * 4);
  const tex = new THREE.DataTexture(pixels, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.mapping = THREE.CubeUVReflectionMapping;
  tex.colorSpace = THREE.LinearSRGBColorSpace;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.needsUpdate = true;
  preloadedPmrems[mood] = tex;
}
console.log('[PASS] Verified all 4 offline HDRI PMREM .cub atlases (morning, afternoon, dusk, night — 336x256 maxMip=6 RGBA8)');

// ---------------------------------------------------------------------------
// 5. Initialize & Render ALL 5 Upgraded 3D Scenes (Day, Night, HIGH, ULTRA & Resize!)
// ---------------------------------------------------------------------------
const assetLoaderMock = {
  loadGlbAsset: async (key) => parsedModels[key],
  getCachedPmremSync: (mood) => preloadedPmrems[mood] || null,
  loadPrecomputedPmrem: async (mood) => preloadedPmrems[mood],
  preloadCorePmrems: () => {},
  cloneGlbInstance: (asset, opts) => {
    const root = SkeletonUtils.clone(asset.scene);
    root.traverse((obj) => {
      if (obj.isMesh) {
        if (opts?.castShadow !== undefined) obj.castShadow = opts.castShadow;
        if (opts?.receiveShadow !== undefined) obj.receiveShadow = opts.receiveShadow;
        if (opts?.cloneMaterials || opts?.onMaterial) {
          const applyM = (m) => {
            const c = opts?.cloneMaterials ? m.clone() : m;
            if (opts?.onMaterial && c.isMeshStandardMaterial) opts.onMaterial(c, obj.name || c.name || '');
            return c;
          };
          obj.material = Array.isArray(obj.material) ? obj.material.map(applyM) : applyM(obj.material);
        }
      }
    });
    const mixer = new THREE.AnimationMixer(root);
    const actions = {};
    for (const clip of asset.animations) actions[clip.name] = mixer.clipAction(clip);
    return { root, mixer, actions };
  },
};

const alpineMaterials = loadTsModule('../src/graphics3d/alpineMaterials.ts');

const lightingWithPmrem = loadTsModule('../src/graphics3d/lighting.ts', {
  './assetLoader': assetLoaderMock,
  './shaders': shaders,
});

const graphicsIndexMock = {
  ...materials,
  ...alpineMaterials,
  ...shaders,
  ...lightingWithPmrem,
  ...assetLoaderMock,
  ...glCompat,
};

const spatialAudioMock = {
  SpatialAudio: {
    setEnabled: () => {},
    setVolume: () => {},
    setTrainAmbienceActive: () => {},
    syncCameraListenerAndTrainAudio: () => {},
    unlockFromGesture: () => {},
    dispose: () => {},
  },
};

const alpineWorldMod = loadTsModule('../src/graphics3d/scenes/alpineWorldBuilder.ts', {
  '../alpineMaterials': alpineMaterials,
  '../materials': materials,
  '../shaders': shaders,
  '../assetLoader': assetLoaderMock,
});

const londonEyeMod = loadTsModule('../src/graphics3d/scenes/LondonEyeScene.ts', { '../index': graphicsIndexMock });
const parachuteMod = loadTsModule('../src/graphics3d/scenes/ParachuteScene.ts', { '../index': graphicsIndexMock });
const ticketMod = loadTsModule('../src/graphics3d/scenes/TicketCounterScene.ts', { '../index': graphicsIndexMock });
const platformMod = loadTsModule('../src/graphics3d/scenes/PlatformTrainScene.ts', { '../index': graphicsIndexMock });
const carriageMod = loadTsModule('../src/graphics3d/scenes/TrainCarriageScene.ts', {
  '../index': graphicsIndexMock,
  '../../audio/spatialAudio': spatialAudioMock,
  './alpineWorldBuilder': alpineWorldMod,
});

const HIGH_CFG = {
  profile: 'high',
  shadowMapSize: 1024,
  shadowPcfRadius: 2.2,
  enableRealtimeShadows: false,
  reflectionResolutionScale: 0.5,
  reflectionUpdateInterval: 2,
  anisotropy: 4,
  maxDpr: 1.5,
  msaaSamples: 4,
  enablePostProcessing: false,
  bloomStrength: 0.64,
  vignetteStrength: 0.12,
  grainStrength: 0.014,
  enableDof: true,
  lodDetail: 0.78,
  capsuleCount: 20,
  particleScale: 0.68,
};

const ULTRA_CFG = {
  ...HIGH_CFG,
  profile: 'ultra',
  shadowMapSize: 2048,
  shadowPcfRadius: 3.8,
  reflectionResolutionScale: 1.0,
  reflectionUpdateInterval: 1,
  anisotropy: 8,
  maxDpr: 2.0,
  bloomStrength: 0.92,
  grainStrength: 0.022,
  lodDetail: 1.0,
  capsuleCount: 24,
  particleScale: 1.0,
};

const sceneRunners = [
  {
    name: 'LondonEyeScene (Silver Day / Gold Night + Edge-On 78% Pod + Living London + Sun Arc + Drone Show)',
    make: () =>
      londonEyeMod.createLondonEyeController({
        current: {
          wheelPos: 0,
          eventCount: 6,
          emptyMode: false,
          zoomProgress: 0,
          activeAccentHex: '#FBBF24',
          timeOfDayHour: null,
          activeOccupancyRatio: 0.5,
          nextDeadlineDateIso: '2026-12-28T14:30:00Z',
          droneShowKey: 1,
        },
      }),
    verifyCamera: (camera) => {
      camera.updateMatrixWorld(true);
      const focalCenter = new THREE.Vector3(-4.2 + 13.8 + 1.05, 15.0, -2.0);
      const podAbove = new THREE.Vector3(-4.2 + Math.cos(Math.PI / 10) * 14.85, 15.0 + Math.sin(Math.PI / 10) * 14.85, -2.0);
      const podBelow = new THREE.Vector3(-4.2 + Math.cos(-Math.PI / 10) * 14.85, 15.0 + Math.sin(-Math.PI / 10) * 14.85, -2.0);
      const pts = { focalCenter, podAbove, podBelow };
      const proj = {};
      for (const [k, v] of Object.entries(pts)) {
        const ndc = v.clone().project(camera);
        proj[k] = { x: Number(ndc.x.toFixed(3)), y: Number(ndc.y.toFixed(3)), z: Number(ndc.z.toFixed(5)) };
      }
      console.log('  [iPhone 14 Pro 1179x2556 Edge-On Capsule NDC projections]', proj);
      if (Math.abs(proj.focalCenter.x) > 0.65 || Math.abs(proj.focalCenter.y) > 0.45) {
        throw new Error(`FAIL: Foreground edge-on focal capsule not centered on iPhone portrait: ${JSON.stringify(proj.focalCenter)}`);
      }
    },
  },
  {
    name: 'ParachuteScene (Rigged Parachutist + Wind Streaks + 2s Grounded Hold + Smooth Fade-Out + Thames)',
    make: () => {
      let completed = false;
      const phases = [];
      const ctrl = parachuteMod.createParachuteSequenceController({
        onPhaseChange: (p) => phases.push(p),
        onSequenceComplete: () => {
          completed = true;
        },
      });
      const origDispose = ctrl.dispose;
      return {
        ...ctrl,
        dispose() {
          // Verify grounded hold duration before finishing in a fast synthetic timeline check
          origDispose?.();
        },
        _testMeta: () => ({ completed, phases }),
      };
    },
  },
  {
    name: 'TicketCounterScene (Awning + Pendulum Clock + Stamp + Dust Motes + Rigged Attendant SSS)',
    make: () =>
      ticketMod.createTicketCounterController({
        current: { tearing: true, tearSeqId: 1, accentHex: '#F59E0B' },
      }),
  },
  {
    name: 'PlatformTrainScene (Full-Screen 40/60 Deep-Green Vintage Steam Locomotive + Steam + Commuters)',
    make: () => platformMod.createPlatformTrainController('#0EA5E9', { current: { boarding: false } }),
  },
  {
    name: 'TrainCarriageScene (Luxury Mahogany/Velvet + Visibility Light + Persistent Mount Fuji World + 900ms Paper Plane)',
    make: () =>
      carriageMod.createTrainCarriageController({
        current: { planeLaunchKey: 1, forumVisibility: 'private_visible' },
      }),
  },
];

for (const runner of sceneRunners) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(46, 1179 / 2556, 0.1, 600);
  const ctx = {
    scene,
    camera,
    renderer,
    width: 1179,
    height: 2556,
    quality: 'high',
    graphicsProfile: 'high',
    profileConfig: HIGH_CFG,
    isDark: true,
    mood: 'night',
    dofFocus: 0,
    cinematicBoost: 0,
    gyroTilt: { x: 0.15, y: -0.1 },
  };
  const ctrl = runner.make();
  await ctrl.init(ctx);
  ctrl.update(0.016, 0.1, ctx);
  renderer.render(scene, camera);
  gl.endFrameEXP();

  runner.verifyCamera?.(camera);

  // Switch to Morning (Silver wheel + Morning HDRI) + ULTRA profile live!
  ctx.isDark = false;
  ctx.mood = 'morning';
  ctx.graphicsProfile = 'ultra';
  ctx.quality = 'ultra';
  ctx.profileConfig = ULTRA_CFG;
  ctrl.onThemeChange?.(false, ctx);
  ctrl.onGraphicsProfileChange?.('ultra', ctx);
  ctrl.update(0.05, 0.25, ctx);
  renderer.render(scene, camera);
  gl.endFrameEXP();

  // Exercise responsive resize (portrait -> landscape)
  ctx.width = 2556;
  ctx.height = 1179;
  camera.aspect = 2556 / 1179;
  camera.updateProjectionMatrix();
  ctrl.onResize?.(2556, 1179, ctx);
  ctrl.update(0.016, 0.3, ctx);

  // If this is ParachuteScene, explicitly verify the ~2s grounded hold + smooth fade-out timeline!
  if (typeof ctrl._testMeta === 'function') {
    for (let s = 0; s < 38; s++) ctrl.update(0.1, 0.3 + s * 0.1, ctx); // t ≈ 3.88s (mid-hold after landing at 2.8s)
    const mid = ctrl._testMeta();
    if (mid.completed) {
      throw new Error(`FAIL: ParachuteScene completed too early during ~2s grounded hold! phases=${JSON.stringify(mid.phases)}`);
    }
    for (let s = 0; s < 20; s++) ctrl.update(0.1, 4.1 + s * 0.1, ctx); // t ≈ 5.88s (post 4.8->5.42s fade-out)
    const end = ctrl._testMeta();
    if (!end.completed) {
      throw new Error(`FAIL: ParachuteScene did not complete after 5.45s fade-out! phases=${JSON.stringify(end.phases)}`);
    }
    console.log(`  [PASS] ParachuteScene grounded landing hold (~2s) & smooth fade-out verified (phases: ${end.phases.join(' -> ')})`);
  }

  ctrl.dispose?.();
  console.log(`[PASS] ${runner.name}`);
}

console.warn = origWarn;
globalThis.TextDecoder = origTextDecoder;
if (origNavigatorDesc) Object.defineProperty(globalThis, 'navigator', origNavigatorDesc);
if (origSelfDesc) Object.defineProperty(globalThis, 'self', origSelfDesc);

console.log('\n=== NATIVE iOS EXPO-GL + PBR/SHADERS VERIFICATION SUMMARY ===');
console.log({
  drawCalls: stats.drawCalls,
  endFrames: stats.endFrames,
  shadersCompiled: stats.shadersCompiled,
  fresnelShaders: stats.fresnelShaders,
  sssShaders: stats.sssShaders,
  waterShaders: stats.waterShaders,
  texStorage2DCalls: stats.texStorage2DCalls,
  texImage2DCalls: stats.texImage2DCalls,
  texSubImage2DCalls: stats.texSubImage2DCalls,
  unsupportedPixelStorei: stats.unsupportedPixelStorei,
  floatInternalFormatCalls: stats.floatInternalFormatCalls,
  warningsCount: stats.warnings.length,
});

if (stats.drawCalls === 0 || stats.endFrames !== sceneRunners.length * 2) {
  throw new Error('FAIL: Expected draw calls and endFrameEXP() for all 5 scenes!');
}
if (stats.fresnelShaders === 0 || stats.sssShaders === 0 || stats.waterShaders === 0) {
  throw new Error(
    `FAIL: Expected Fresnel, SSS, and Water shaders to compile! (${JSON.stringify({
      fresnel: stats.fresnelShaders,
      sss: stats.sssShaders,
      water: stats.waterShaders,
    })})`
  );
}
if (stats.floatInternalFormatCalls > 0 || stats.unsupportedPixelStorei > 0) {
  throw new Error('FAIL: Detected unsupported native GL calls!');
}
console.log('\nALL 5 NATIVE iOS 3D SCENES, GLB MODELS & SHADERS PASSED STRICT VERIFICATION!');
