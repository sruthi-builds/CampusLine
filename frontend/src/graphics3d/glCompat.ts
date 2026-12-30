import { Platform } from 'react-native';
import type { ExpoWebGLRenderingContext } from 'expo-gl';

export interface Scene3DDiagnostic {
  sceneId: string;
  platform: string;
  stage:
    | 'mounted'
    | 'context_created'
    | 'renderer_ready'
    | 'scene_init_start'
    | 'scene_ready'
    | 'rendering'
    | 'failed';
  glVersion?: string;
  glRenderer?: string;
  glVendor?: string;
  shadingLanguageVersion?: string;
  drawingBufferWidth?: number;
  drawingBufferHeight?: number;
  maxTextureSize?: number;
  supportedExtensionsCount?: number;
  hasColorBufferFloat?: boolean;
  hasTextDecoderPolyfill?: boolean;
  hasUserAgentPolyfill?: boolean;
  loadedAssets?: string[];
  firstFrameMs?: number;
  errorStage?: string;
  errorMessage?: string;
  updatedAt: string;
}

declare global {
  // eslint-disable-next-line no-var
  var __CAMPUSLINE_3D_DIAGNOSTICS__: Record<string, Scene3DDiagnostic> | undefined;
}

let textDecoderPolyfilled = false;
let userAgentPolyfilled = false;

/**
 * Pure-JS UTF-8 decoder fallback for Hermes / React Native 0.88 / Expo SDK 58.
 *
 * Expo's winter runtime registers `TextDecoderStream`, NOT `TextDecoder`.
 * Three.js `GLTFLoader` (`GLTFBinaryExtension`) unconditionally calls
 * `new TextDecoder().decode(uint8Array)` to decode the JSON chunk of every `.glb` file.
 */
class NativeUtf8TextDecoder {
  readonly encoding: string;
  readonly fatal: boolean;
  readonly ignoreBOM: boolean;

  constructor(label: string = 'utf-8', options?: { fatal?: boolean; ignoreBOM?: boolean }) {
    this.encoding = (label || 'utf-8').toLowerCase();
    this.fatal = Boolean(options?.fatal);
    this.ignoreBOM = Boolean(options?.ignoreBOM);
  }

  decode(input?: ArrayBufferView | ArrayBuffer | null): string {
    if (!input) return '';
    let bytes: Uint8Array;
    if (input instanceof Uint8Array) {
      bytes = input;
    } else if (ArrayBuffer.isView(input)) {
      bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    } else if (input instanceof ArrayBuffer) {
      bytes = new Uint8Array(input);
    } else {
      bytes = new Uint8Array(0);
    }

    const len = bytes.length;
    if (len === 0) return '';

    let i = 0;
    if (!this.ignoreBOM && len >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      i = 3;
    }

    const chunks: string[] = [];
    const codeUnits: number[] = [];
    const FLUSH_SIZE = 4096;

    const flush = () => {
      if (codeUnits.length > 0) {
        chunks.push(String.fromCharCode(...codeUnits));
        codeUnits.length = 0;
      }
    };

    while (i < len) {
      const b0 = bytes[i++];
      if (b0 < 0x80) {
        codeUnits.push(b0);
      } else if ((b0 & 0xe0) === 0xc0 && i < len) {
        const b1 = bytes[i++];
        const cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
        codeUnits.push(cp);
      } else if ((b0 & 0xf0) === 0xe0 && i + 1 < len) {
        const b1 = bytes[i++];
        const b2 = bytes[i++];
        const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
        codeUnits.push(cp);
      } else if ((b0 & 0xf8) === 0xf0 && i + 2 < len) {
        const b1 = bytes[i++];
        const b2 = bytes[i++];
        const b3 = bytes[i++];
        let cp =
          ((b0 & 0x07) << 18) |
          ((b1 & 0x3f) << 12) |
          ((b2 & 0x3f) << 6) |
          (b3 & 0x3f);
        if (cp > 0xffff) {
          cp -= 0x10000;
          codeUnits.push(0xd800 + (cp >> 10));
          codeUnits.push(0xdc00 + (cp & 0x3ff));
        } else {
          codeUnits.push(cp);
        }
      } else {
        codeUnits.push(0xfffd);
      }

      if (codeUnits.length >= FLUSH_SIZE) {
        flush();
      }
    }

    flush();
    return chunks.join('');
  }
}

export interface NativePolyfillStatus {
  hasTextDecoderPolyfill: boolean;
  hasUserAgentPolyfill: boolean;
}

/**
 * Ensures every browser global assumed by Three.js 0.174 + GLTFLoader exists on React Native 0.88 / Hermes:
 * 1. `globalThis.TextDecoder` (Hermes/Expo 58 registers TextDecoderStream, NOT TextDecoder).
 * 2. `globalThis.navigator.userAgent` (RN 0.88 defines `navigator = { product: 'ReactNative' }` with
 *    `userAgent === undefined`, causing `GLTFLoader.js:2584` `userAgent.match(/Version\/(\d+)/)` to
 *    throw `TypeError: Cannot read property 'match' of undefined` on every single GLB parse!).
 * 3. `globalThis.self` (used by `GLTFLoader.js:3277` `self.URL || self.webkitURL`).
 */
export function ensureNative3DPolyfills(): NativePolyfillStatus {
  // 1. UTF-8 TextDecoder polyfill
  let needsTextDecoder = typeof globalThis.TextDecoder !== 'function';
  if (!needsTextDecoder) {
    try {
      const sample = new Uint8Array([103, 108, 84, 70]); // "glTF"
      if (new globalThis.TextDecoder('utf-8').decode(sample) !== 'glTF') {
        needsTextDecoder = true;
      }
    } catch {
      needsTextDecoder = true;
    }
  }
  if (needsTextDecoder) {
    (globalThis as unknown as { TextDecoder: typeof NativeUtf8TextDecoder }).TextDecoder =
      NativeUtf8TextDecoder;
    if (!textDecoderPolyfilled) {
      textDecoderPolyfilled = true;
      console.log('[CampusLine3D:compat] Installed native UTF-8 TextDecoder polyfill for GLTFLoader');
    }
  }

  // 2. navigator.userAgent polyfill (CRITICAL fix for GLTFLoader.js:2584 `userAgent.match(...)` crash on iOS/Android!)
  const g = globalThis as unknown as Record<string, any>;
  const defaultUA = `CampusLine/1.0 (ReactNative; ${Platform.OS})`;
  if (typeof g.navigator === 'undefined' || g.navigator === null) {
    try {
      Object.defineProperty(g, 'navigator', {
        value: { product: 'ReactNative', userAgent: defaultUA },
        configurable: true,
        writable: true,
      });
      userAgentPolyfilled = true;
      console.log(`[CampusLine3D:compat] Installed global navigator.userAgent="${defaultUA}"`);
    } catch {}
  } else if (typeof g.navigator.userAgent !== 'string') {
    let patched = false;
    try {
      g.navigator.userAgent = defaultUA;
      patched = typeof g.navigator.userAgent === 'string';
    } catch {}
    if (!patched) {
      try {
        Object.defineProperty(g.navigator, 'userAgent', {
          value: defaultUA,
          configurable: true,
          writable: true,
          enumerable: true,
        });
        patched = typeof g.navigator.userAgent === 'string';
      } catch {}
    }
    if (!patched) {
      try {
        // Fallback: wrap navigator object if original property was non-configurable on RN host object
        const cloned = Object.create(g.navigator);
        Object.defineProperty(cloned, 'userAgent', {
          value: defaultUA,
          configurable: true,
          writable: true,
          enumerable: true,
        });
        Object.defineProperty(g, 'navigator', {
          value: cloned,
          configurable: true,
          writable: true,
        });
        patched = typeof g.navigator.userAgent === 'string';
      } catch {}
    }
    if (patched && !userAgentPolyfilled) {
      userAgentPolyfilled = true;
      console.log(`[CampusLine3D:compat] Patched navigator.userAgent="${defaultUA}" for GLTFLoader`);
    }
  }

  // 3. globalThis.self fallback (used by GLTFLoader texture blob URL handling if ever reached)
  if (typeof g.self === 'undefined') {
    try {
      g.self = globalThis;
    } catch {}
  }

  return {
    hasTextDecoderPolyfill: textDecoderPolyfilled,
    hasUserAgentPolyfill: userAgentPolyfilled,
  };
}

export interface NativeGLCapabilitiesReport {
  glVersion: string;
  glRenderer: string;
  glVendor: string;
  shadingLanguageVersion: string;
  drawingBufferWidth: number;
  drawingBufferHeight: number;
  maxTextureSize: number;
  supportedExtensionsCount: number;
  hasColorBufferFloat: boolean;
}

/**
 * Patches Expo-GL (`ExpoWebGLRenderingContext`) for full compatibility with Three.js 0.174 on iOS & Android:
 * 1. Silences unsupported `pixelStorei` WebGL parameters (`UNPACK_PREMULTIPLY_ALPHA_WEBGL`,
 *    `UNPACK_COLORSPACE_CONVERSION_WEBGL`) that spam `EXWebGLMethods.cpp` warnings.
 * 2. Coerces `undefined` pixel buffers to `null` in `texImage2D` / `texSubImage2D` / `texImage3D` /
 *    `texSubImage3D` because `EXWebGLMethodsTextures.cpp` checks `.isNull()` (throwing on `undefined`!).
 * 3. Safely guards `getExtension` so missing WebGL2 extensions (`EXT_color_buffer_float`) return `null`.
 * 4. Returns a structured OpenGL ES capability summary for runtime diagnostics.
 */
export function patchExpoGLContext(gl: ExpoWebGLRenderingContext): NativeGLCapabilitiesReport {
  const anyGl = gl as unknown as Record<string, any>;

  if (!anyGl.__campuslinePatched) {
    anyGl.__campuslinePatched = true;

    // 1. Safe pixelStorei wrapper (Expo-GL only implements UNPACK_FLIP_Y_WEBGL & UNPACK_ALIGNMENT)
    if (typeof gl.pixelStorei === 'function') {
      const origPixelStorei = gl.pixelStorei.bind(gl);
      const UNPACK_FLIP_Y_WEBGL = gl.UNPACK_FLIP_Y_WEBGL ?? 0x9240;
      const UNPACK_ALIGNMENT = gl.UNPACK_ALIGNMENT ?? 0x0cf5;
      gl.pixelStorei = ((pname: number, param: number | boolean) => {
        if (pname === UNPACK_FLIP_Y_WEBGL || pname === UNPACK_ALIGNMENT) {
          return origPixelStorei(pname, param);
        }
      }) as typeof gl.pixelStorei;
    }

    // 2. Coerce `undefined` pixel args -> `null` for Expo-GL C++ `.isNull()` checks
    if (typeof gl.texImage2D === 'function') {
      const origTexImage2D = anyGl.texImage2D as (...args: any[]) => unknown;
      anyGl.texImage2D = (...args: any[]) => {
        if (args.length === 9 && args[8] === undefined) {
          args[8] = null;
        }
        return origTexImage2D.apply(gl, args);
      };
    }

    if (typeof gl.texSubImage2D === 'function') {
      const origTexSubImage2D = anyGl.texSubImage2D as (...args: any[]) => unknown;
      anyGl.texSubImage2D = (...args: any[]) => {
        if (args.length === 9 && args[8] === undefined) {
          args[8] = null;
        }
        return origTexSubImage2D.apply(gl, args);
      };
    }

    if (typeof anyGl.texImage3D === 'function') {
      const origTexImage3D = anyGl.texImage3D as (...args: any[]) => unknown;
      anyGl.texImage3D = (...args: any[]) => {
        if (args.length >= 10 && args[9] === undefined) {
          args[9] = null;
        }
        return origTexImage3D.apply(gl, args);
      };
    }

    if (typeof anyGl.texSubImage3D === 'function') {
      const origTexSubImage3D = anyGl.texSubImage3D as (...args: any[]) => unknown;
      anyGl.texSubImage3D = (...args: any[]) => {
        if (args.length >= 11 && args[10] === undefined) {
          args[10] = null;
        }
        return origTexSubImage3D.apply(gl, args);
      };
    }

    // 3. Guard getExtension against unexpected C++ throws on exotic WebGL2 extension probes
    if (typeof gl.getExtension === 'function') {
      const origGetExt = gl.getExtension.bind(gl);
      gl.getExtension = ((name: string) => {
        try {
          return origGetExt(name);
        } catch {
          return null;
        }
      }) as typeof gl.getExtension;
    }
  }

  const safeParam = (pname: number | undefined, fallback: string | number) => {
    if (pname === undefined) return fallback;
    try {
      const val = gl.getParameter(pname);
      return val ?? fallback;
    } catch {
      return fallback;
    }
  };

  let supportedExts: string[] = [];
  try {
    supportedExts = gl.getSupportedExtensions() || [];
  } catch {
    supportedExts = [];
  }

  let hasColorBufferFloat = false;
  try {
    hasColorBufferFloat = Boolean(
      gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float')
    );
  } catch {
    hasColorBufferFloat = false;
  }

  return {
    glVersion: String(safeParam(gl.VERSION, 'unknown')),
    glRenderer: String(safeParam(gl.RENDERER, 'unknown')),
    glVendor: String(safeParam(gl.VENDOR, 'unknown')),
    shadingLanguageVersion: String(safeParam(gl.SHADING_LANGUAGE_VERSION, 'unknown')),
    drawingBufferWidth: Number(gl.drawingBufferWidth || 0),
    drawingBufferHeight: Number(gl.drawingBufferHeight || 0),
    maxTextureSize: Number(safeParam(gl.MAX_TEXTURE_SIZE, 2048)),
    supportedExtensionsCount: supportedExts.length,
    hasColorBufferFloat,
  };
}

export function record3DDiagnostic(
  sceneId: string,
  patch: Partial<Scene3DDiagnostic> & { stage: Scene3DDiagnostic['stage'] }
): Scene3DDiagnostic {
  if (!globalThis.__CAMPUSLINE_3D_DIAGNOSTICS__) {
    globalThis.__CAMPUSLINE_3D_DIAGNOSTICS__ = {};
  }
  const prev = globalThis.__CAMPUSLINE_3D_DIAGNOSTICS__[sceneId];
  const next: Scene3DDiagnostic = {
    ...(prev || { sceneId, platform: Platform.OS }),
    ...patch,
    sceneId,
    platform: Platform.OS,
    updatedAt: new Date().toISOString(),
  };
  globalThis.__CAMPUSLINE_3D_DIAGNOSTICS__[sceneId] = next;

  if (patch.stage === 'failed') {
    console.error(
      `[CampusLine3D:${sceneId}] FAILED at stage=${patch.errorStage || 'unknown'}: ${patch.errorMessage || 'Unknown error'}`,
      next
    );
  } else {
    console.log(
      `[CampusLine3D:${sceneId}] stage=${patch.stage}` +
        (next.drawingBufferWidth ? ` buf=${next.drawingBufferWidth}x${next.drawingBufferHeight}` : '') +
        (next.glVersion ? ` gl="${next.glVersion}"` : '') +
        (next.firstFrameMs !== undefined ? ` firstFrame=${next.firstFrameMs}ms` : '')
    );
  }

  return next;
}
