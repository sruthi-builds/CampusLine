import React, { useEffect, useRef, useState } from 'react';
import {
  AppState,
  Dimensions,
  type LayoutChangeEvent,
  PixelRatio,
  Platform,
  StyleProp,
  StyleSheet,
  Text,
  View,
  ViewStyle,
} from 'react-native';
import { GLView, type ExpoWebGLRenderingContext } from 'expo-gl';
import * as THREE from 'three';
import {
  resolveGraphicsProfileConfig,
  useGraphicsSettings,
  type GraphicsProfile,
} from '../context/GraphicsSettingsContext';
import {
  ensureNative3DPolyfills,
  patchExpoGLContext,
  record3DDiagnostic,
} from './glCompat';
import { setGlobalTextureAnisotropy } from './materials';
import { CinematicPostProcessor } from './postProcess';
import type { Scene3DContext, Scene3DController, ScenePerfMetrics, SceneQualityTier } from './types';

interface Props {
  sceneId: string;
  isDark: boolean;
  paused?: boolean;
  transparent?: boolean;
  quality?: SceneQualityTier;
  controllerFactory: () => Scene3DController;
  fallback?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  pointerEvents?: 'auto' | 'none' | 'box-none' | 'box-only';
}

declare global {
  interface Window {
    __CAMPUSLINE_3D_METRICS__?: Record<string, ScenePerfMetrics>;
  }
}

function recordPerfMetrics(metrics: ScenePerfMetrics): void {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    if (!window.__CAMPUSLINE_3D_METRICS__) {
      window.__CAMPUSLINE_3D_METRICS__ = {};
    }
    window.__CAMPUSLINE_3D_METRICS__[metrics.sceneId] = metrics;
  }
}

function formatError(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  return String(err);
}

/**
 * Shared Cross-Platform 3D WebGL2 / Expo-GL Viewport (iOS, Android & Web).
 * - Driven by global HIGH / ULTRA GraphicsSettingsContext (shadow resolution, PCF softness,
 *   anisotropy, DPR, MSAA, LOD detail, and RGBA8-safe CinematicPostProcessor).
 * - Preserves all iOS 27 / Hermes / OpenGL ES 3.0 compatibility patches (`glCompat.ts`).
 * - Optional low-pass-filtered Gyroscope / DeviceMotion parallax (<= 4 deg) on iOS/Android & subtle mouse tilt on Web.
 * - Reports real measured FPS for non-silent ULTRA thermal/performance advisories.
 */
export const Scene3DViewport: React.FC<Props> = ({
  sceneId,
  isDark,
  paused = false,
  transparent = false,
  quality: qualityProp,
  controllerFactory,
  fallback = null,
  style,
  pointerEvents = 'none',
}) => {
  const {
    profile,
    shadowSoftness,
    gyroEnabled,
    reportMeasuredFps,
  } = useGraphicsSettings();

  const [failed, setFailed] = useState(false);
  const [failureDetail, setFailureDetail] = useState<string | null>(null);

  const isDarkRef = useRef(isDark);
  const pausedRef = useRef(paused);
  const profileRef = useRef<GraphicsProfile>(profile);
  const softnessRef = useRef(shadowSoftness);
  const gyroEnabledRef = useRef(gyroEnabled);
  const gyroTiltRef = useRef({ x: 0, y: 0 });
  const targetTiltRef = useRef({ x: 0, y: 0 });
  const ctxRef = useRef<Scene3DContext | null>(null);
  const controllerRef = useRef<Scene3DController | null>(null);
  const postProcRef = useRef<CinematicPostProcessor | null>(null);
  const factoryRef = useRef(controllerFactory);
  factoryRef.current = controllerFactory;

  // Sync Day/Night without tearing down the 3D world
  useEffect(() => {
    const prev = isDarkRef.current;
    isDarkRef.current = isDark;
    if (prev !== isDark && ctxRef.current) {
      ctxRef.current.isDark = isDark;
      ctxRef.current.mood = isDark ? 'night' : 'morning';
      try {
        controllerRef.current?.onThemeChange?.(isDark, ctxRef.current);
      } catch (err) {
        console.error(`[CampusLine3D:${sceneId}] onThemeChange error:`, formatError(err));
      }
    }
  }, [isDark, sceneId]);

  // Sync HIGH / ULTRA graphics profile & shadow softness live across all 5 scenes
  useEffect(() => {
    profileRef.current = profile;
    softnessRef.current = shadowSoftness;
    const ctx = ctxRef.current;
    if (!ctx) return;

    const isSoftGl = ctx.quality === 'low';
    const nextCfg = resolveGraphicsProfileConfig(profile, shadowSoftness, { isSoftwareGl: isSoftGl });
    ctx.graphicsProfile = profile;
    ctx.profileConfig = nextCfg;
    ctx.quality = isSoftGl ? 'low' : profile;

    setGlobalTextureAnisotropy(nextCfg.anisotropy);

    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      postProcRef.current?.updateConfig(nextCfg);
      const dpr = isSoftGl
        ? Math.min(0.65, Math.sqrt(260000 / Math.max(ctx.width * ctx.height, 1)))
        : Math.min(window.devicePixelRatio || 1, nextCfg.maxDpr);
      ctx.renderer.setPixelRatio(dpr);
      ctx.renderer.setSize(ctx.width, ctx.height, false);
      ctx.renderer.shadowMap.enabled = nextCfg.enableRealtimeShadows;
    } else if (profile === 'ultra') {
      if (!postProcRef.current) {
        postProcRef.current = new CinematicPostProcessor(ctx.renderer, ctx.width, ctx.height, nextCfg);
      } else {
        postProcRef.current.updateConfig(nextCfg);
      }
    } else if (postProcRef.current) {
      postProcRef.current.dispose();
      postProcRef.current = null;
    }

    try {
      controllerRef.current?.onGraphicsProfileChange?.(profile, ctx);
    } catch (err) {
      console.error(`[CampusLine3D:${sceneId}] onGraphicsProfileChange error:`, formatError(err));
    }
  }, [profile, shadowSoftness, sceneId]);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => {
    gyroEnabledRef.current = gyroEnabled;
    if (!gyroEnabled) {
      targetTiltRef.current.x = 0;
      targetTiltRef.current.y = 0;
    }
  }, [gyroEnabled]);

  // Optional Low-Pass-Filtered Gyroscope / DeviceMotion (Native) & Pointer Parallax (Web)
  useEffect(() => {
    if (!gyroEnabled) return;

    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      const onMove = (e: MouseEvent) => {
        const nx = (e.clientX / Math.max(window.innerWidth, 1) - 0.5) * 2;
        const ny = (e.clientY / Math.max(window.innerHeight, 1) - 0.5) * 2;
        targetTiltRef.current.x = Math.max(-1, Math.min(1, nx));
        targetTiltRef.current.y = Math.max(-1, Math.min(1, ny));
      };
      window.addEventListener('mousemove', onMove, { passive: true });
      return () => window.removeEventListener('mousemove', onMove);
    }

    // Native iOS / Android: lazy-load expo-sensors DeviceMotion gracefully without crashing if unavailable
    let sub: { remove: () => void } | null = null;
    let active = true;
    (async () => {
      try {
        const sensors = await import('expo-sensors');
        const dm = sensors.DeviceMotion;
        if (!dm || !active) return;
        const avail = await dm.isAvailableAsync();
        if (!avail || !active) return;
        dm.setUpdateInterval(50);
        sub = dm.addListener((data) => {
          const rot = data?.rotation;
          if (!rot) return;
          // Normalize gentle handheld tilt into [-1..1]
          const gx = Math.max(-1, Math.min(1, (rot.gamma || 0) * 1.4));
          const gy = Math.max(-1, Math.min(1, ((rot.beta || 0) - 0.85) * 1.2));
          targetTiltRef.current.x = gx;
          targetTiltRef.current.y = gy;
        });
      } catch {
        // Motion sensors unavailable or permission declined -> gracefully stay at 0 tilt
      }
    })();

    return () => {
      active = false;
      sub?.remove();
    };
  }, [gyroEnabled]);

  // =========================================================================
  // WEB RENDERING PATH (Desktop & Mobile Browsers — WebGL2)
  // =========================================================================
  const webHostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const host = webHostRef.current;
    if (!host || typeof window === 'undefined') return;

    let disposed = false;
    let rafId = 0;
    const startWallMs = performance.now();

    record3DDiagnostic(sceneId, { stage: 'mounted' });

    const canvas = document.createElement('canvas');
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.style.touchAction = 'none';
    host.innerHTML = '';
    host.appendChild(canvas);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: transparent,
        powerPreference: 'high-performance',
        preserveDrawingBuffer: false,
      });
    } catch (err) {
      const msg = formatError(err);
      record3DDiagnostic(sceneId, { stage: 'failed', errorStage: 'webgl_renderer', errorMessage: msg });
      setFailureDetail(`webgl_renderer: ${msg}`);
      setFailed(true);
      return;
    }

    let isSoftwareGl = false;
    let glVersion = 'webgl2';
    let glRenderer = 'unknown';
    try {
      const glCtx = renderer.getContext();
      glVersion = String(glCtx.getParameter(glCtx.VERSION) || 'webgl2');
      const dbg = glCtx.getExtension('WEBGL_debug_renderer_info');
      glRenderer = dbg ? String(glCtx.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '') : '';
      isSoftwareGl = /swiftshader|llvmpipe|software|mesa offscreen/i.test(glRenderer);
    } catch {}

    const activeProfile = profileRef.current;
    const profileConfig = resolveGraphicsProfileConfig(activeProfile, softnessRef.current, { isSoftwareGl });
    const effectiveQuality: SceneQualityTier = qualityProp
      ? qualityProp
      : isSoftwareGl
      ? 'low'
      : activeProfile;

    setGlobalTextureAnisotropy(profileConfig.anisotropy);

    const resolveWebDpr = (w: number, h: number) =>
      isSoftwareGl
        ? Math.min(0.65, Math.sqrt(260000 / Math.max(w * h, 1)))
        : Math.min(window.devicePixelRatio || 1, profileConfig.maxDpr);

    const initW = Math.max(host.clientWidth || 360, 1);
    const initH = Math.max(host.clientHeight || 300, 1);
    const dpr = resolveWebDpr(initW, initH);
    renderer.setPixelRatio(dpr);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = isDarkRef.current ? 1.14 : 0.94;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = profileConfig.enableRealtimeShadows;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setSize(initW, initH, false);

    const postProc = new CinematicPostProcessor(renderer, initW * dpr, initH * dpr, profileConfig);
    postProcRef.current = postProc;

    const readyDiag = record3DDiagnostic(sceneId, {
      stage: 'renderer_ready',
      glVersion,
      glRenderer,
      drawingBufferWidth: initW,
      drawingBufferHeight: initH,
    });
    host.setAttribute('data-campusline-3d-diagnostics', JSON.stringify(readyDiag));

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(46, initW / initH, 0.1, 600);

    const ctx: Scene3DContext = {
      scene,
      camera,
      renderer,
      width: initW,
      height: initH,
      quality: effectiveQuality,
      graphicsProfile: activeProfile,
      profileConfig,
      isDark: isDarkRef.current,
      mood: isDarkRef.current ? 'night' : 'morning',
      dofFocus: 0,
      cinematicBoost: 0,
      gyroTilt: { x: 0, y: 0 },
    };
    ctxRef.current = ctx;

    const controller = factoryRef.current();
    controllerRef.current = controller;

    const onContextLost = (e: Event) => {
      e.preventDefault();
      pausedRef.current = true;
    };
    const onContextRestored = () => {
      pausedRef.current = paused;
    };
    canvas.addEventListener('webglcontextlost', onContextLost, false);
    canvas.addEventListener('webglcontextrestored', onContextRestored, false);

    let resizeObs: ResizeObserver | null = null;
    const handleResize = () => {
      if (disposed || !host) return;
      const w = Math.max(host.clientWidth || 1, 1);
      const h = Math.max(host.clientHeight || 1, 1);
      if (w === ctx.width && h === ctx.height) return;
      ctx.width = w;
      ctx.height = h;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      const nextDpr = resolveWebDpr(w, h);
      renderer.setPixelRatio(nextDpr);
      renderer.setSize(w, h, false);
      postProc.setSize(w * nextDpr, h * nextDpr);
      controller.onResize?.(w, h, ctx);
    };
    if (typeof ResizeObserver !== 'undefined') {
      resizeObs = new ResizeObserver(handleResize);
      resizeObs.observe(host);
    } else {
      window.addEventListener('resize', handleResize);
    }

    let lastTime = performance.now();
    let elapsed = 0;
    let framesInWindow = 0;
    let windowStart = lastTime;
    let recordedFirstFrame = false;
    let softTimerId: ReturnType<typeof setTimeout> | null = null;

    const scheduleNextFrame = () => {
      if (disposed) return;
      if (isSoftwareGl) {
        // Yield after CPU-rasterized software WebGL completes so UI input & compositor stay responsive
        softTimerId = setTimeout(() => {
          softTimerId = null;
          if (!disposed) rafId = requestAnimationFrame(loop);
        }, 160);
      } else {
        rafId = requestAnimationFrame(loop);
      }
    };

    const loop = (now: number) => {
      if (disposed) return;

      if (pausedRef.current || (typeof document !== 'undefined' && document.hidden)) {
        lastTime = now;
        scheduleNextFrame();
        return;
      }

      const elapsedMs = now - lastTime;
      const rawDt = elapsedMs / 1000;
      lastTime = now;
      const dt = Math.min(Math.max(rawDt, 0.001), 0.05);
      elapsed += dt;

      // Low-pass filter gyroscope / pointer parallax smoothly
      const lp = Math.min(1, dt * 6.0);
      gyroTiltRef.current.x += (targetTiltRef.current.x - gyroTiltRef.current.x) * lp;
      gyroTiltRef.current.y += (targetTiltRef.current.y - gyroTiltRef.current.y) * lp;
      ctx.gyroTilt.x = gyroEnabledRef.current ? gyroTiltRef.current.x : 0;
      ctx.gyroTilt.y = gyroEnabledRef.current ? gyroTiltRef.current.y : 0;

      controller.update(dt, elapsed, ctx);
      if (postProc.isActive()) {
        postProc.render(scene, camera, {
          elapsed,
          mood: ctx.mood,
          dofFocus: ctx.profileConfig.enableDof ? ctx.dofFocus : 0,
          cinematicBoost: ctx.cinematicBoost,
        });
      } else {
        renderer.render(scene, camera);
      }
      if (isSoftwareGl) {
        // Prevent WebGL command-buffer pileup on CPU software rasterizers (SwiftShader/llvmpipe)
        try {
          renderer.getContext().finish();
        } catch {}
      }

      if (!recordedFirstFrame) {
        recordedFirstFrame = true;
        record3DDiagnostic(sceneId, {
          stage: 'rendering',
          firstFrameMs: Math.round(now - startWallMs),
        });
      }

      framesInWindow += 1;
      const spanMs = now - windowStart;
      if (spanMs >= 1000) {
        const fps = Math.round((framesInWindow * 1000) / spanMs);
        const metrics: ScenePerfMetrics = {
          sceneId,
          fps,
          frameTimeMs: Number((spanMs / Math.max(framesInWindow, 1)).toFixed(2)),
          drawCalls: renderer.info.render.calls,
          triangles: renderer.info.render.triangles,
          quality: ctx.quality,
          graphicsProfile: ctx.graphicsProfile,
          shadowMapSize: ctx.profileConfig.shadowMapSize,
          postProcessingActive: postProc.isActive(),
          platform: isSoftwareGl ? 'web-software' : 'web-gpu',
          isDark: ctx.isDark,
        };
        recordPerfMetrics(metrics);
        host.setAttribute('data-campusline-3d-metrics', JSON.stringify(metrics));
        framesInWindow = 0;
        windowStart = now;
      }

      scheduleNextFrame();
    };

    record3DDiagnostic(sceneId, { stage: 'scene_init_start' });
    Promise.resolve(controller.init(ctx))
      .then(() => {
        if (!disposed) {
          record3DDiagnostic(sceneId, { stage: 'scene_ready' });
          lastTime = performance.now();
          rafId = requestAnimationFrame(loop);
        }
      })
      .catch((err) => {
        const msg = formatError(err);
        record3DDiagnostic(sceneId, { stage: 'failed', errorStage: 'scene_init', errorMessage: msg });
        if (!disposed) {
          setFailureDetail(`scene_init: ${msg}`);
          setFailed(true);
        }
      });

    return () => {
      disposed = true;
      if (rafId) cancelAnimationFrame(rafId);
      if (softTimerId) clearTimeout(softTimerId);
      resizeObs?.disconnect();
      window.removeEventListener('resize', handleResize);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      postProc.dispose();
      postProcRef.current = null;
      controller.dispose?.();
      renderer.dispose();
      ctxRef.current = null;
      controllerRef.current = null;
      if (host.contains(canvas)) host.removeChild(canvas);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sceneId, transparent]);

  // =========================================================================
  // NATIVE RENDERING PATH (iOS 27 Metal + Android OpenGL ES 3.0 via expo-gl)
  // =========================================================================
  const nativeCleanupRef = useRef<(() => void) | null>(null);
  const appActiveRef = useRef(true);
  const layoutSizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  const nativeSyncSizeRef = useRef<((w: number, h: number) => void) | null>(null);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    ensureNative3DPolyfills();
    record3DDiagnostic(sceneId, { stage: 'mounted' });

    const sub = AppState.addEventListener('change', (state) => {
      appActiveRef.current = state === 'active';
    });
    return () => {
      sub.remove();
      nativeCleanupRef.current?.();
      nativeCleanupRef.current = null;
      nativeSyncSizeRef.current = null;
    };
  }, [sceneId]);

  const handleNativeLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width > 0 && height > 0) {
      layoutSizeRef.current = { width, height };
      const scale = PixelRatio.get() || 1;
      nativeSyncSizeRef.current?.(Math.round(width * scale), Math.round(height * scale));
    }
  };

  const handleNativeContextCreate = async (gl: ExpoWebGLRenderingContext) => {
    nativeCleanupRef.current?.();

    const startWallMs = Date.now();
    let disposed = false;
    let rafId = 0;

    // 1. Install Hermes TextDecoder + navigator.userAgent + self polyfills & Expo-GL compatibility patches
    const { hasTextDecoderPolyfill, hasUserAgentPolyfill } = ensureNative3DPolyfills();
    const glCaps = patchExpoGLContext(gl);

    const win = Dimensions.get('window');
    const scale = PixelRatio.get() || 1;
    const fallbackW = Math.max(Math.round((layoutSizeRef.current.width || win.width || 390) * scale), 1);
    const fallbackH = Math.max(Math.round((layoutSizeRef.current.height || win.height || 844) * scale), 1);
    const w = Math.max(gl.drawingBufferWidth || fallbackW, 1);
    const h = Math.max(gl.drawingBufferHeight || fallbackH, 1);

    record3DDiagnostic(sceneId, {
      stage: 'context_created',
      ...glCaps,
      drawingBufferWidth: w,
      drawingBufferHeight: h,
      hasTextDecoderPolyfill,
      hasUserAgentPolyfill,
    });

    const mockCanvas = {
      width: w,
      height: h,
      clientWidth: w,
      clientHeight: h,
      style: {},
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as HTMLCanvasElement;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        context: gl as unknown as WebGLRenderingContext,
        canvas: mockCanvas,
        antialias: true,
        alpha: transparent,
      });
    } catch (err) {
      const msg = formatError(err);
      record3DDiagnostic(sceneId, { stage: 'failed', errorStage: 'native_webgl_renderer', errorMessage: msg });
      setFailureDetail(`renderer: ${msg}`);
      setFailed(true);
      return;
    }

    const activeProfile = profileRef.current;
    const profileConfig = resolveGraphicsProfileConfig(activeProfile, softnessRef.current);
    setGlobalTextureAnisotropy(profileConfig.anisotropy);

    // Explicit iOS OpenGL ES 3.0 Metal capability handling:
    // Our 3D pipeline (CinematicPostProcessor + precomputed .cub PMREM atlases) strictly uses
    // RGBA8 UnsignedByteType render targets when EXT_color_buffer_float is unavailable.
    // However, Three.js 0.174 calls extensions.get('EXT_color_buffer_float') inside
    // WebGLTextures.getInternalFormat() whenever a SkinnedMesh bone DataTexture (RGBA32F,
    // which is sampled-only and core in OpenGL ES 3.0) uploads, triggering a spurious warnOnce.
    // Return null cleanly without spamming the warning while keeping extensions.has() === false.
    (renderer as unknown as { __hasColorBufferFloat?: boolean }).__hasColorBufferFloat =
      glCaps.hasColorBufferFloat;
    if (!glCaps.hasColorBufferFloat && renderer.extensions && typeof renderer.extensions.get === 'function') {
      const origExtGet = renderer.extensions.get.bind(renderer.extensions);
      renderer.extensions.get = ((name: string) => {
        if (name === 'EXT_color_buffer_float' || name === 'EXT_color_buffer_half_float') {
          return null;
        }
        return origExtGet(name);
      }) as typeof renderer.extensions.get;
    }

    renderer.setPixelRatio(1); // expo-gl drawingBuffer is already native device pixels
    renderer.setSize(w, h, false);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = isDarkRef.current ? 1.14 : 0.94;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    // Safely probe offscreen depth shadow support only on ULTRA; HIGH relies on baked AO + soft contact shadows for locked 60 FPS!
    renderer.shadowMap.enabled = false;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    // I1-D3: Allocate offscreen RGBA8 post-processing FBOs on native ONLY in ULTRA mode
    // so native HIGH mode keeps zero unused GPU FBO memory while toggling ULTRA allocates lazily.
    postProcRef.current =
      activeProfile === 'ultra'
        ? new CinematicPostProcessor(renderer, w, h, profileConfig)
        : null;

    record3DDiagnostic(sceneId, {
      stage: 'renderer_ready',
      drawingBufferWidth: w,
      drawingBufferHeight: h,
    });

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(46, w / h, 0.1, 600);

    const ctx: Scene3DContext = {
      scene,
      camera,
      renderer,
      width: w,
      height: h,
      quality: qualityProp ?? activeProfile,
      graphicsProfile: activeProfile,
      profileConfig,
      isDark: isDarkRef.current,
      mood: isDarkRef.current ? 'night' : 'morning',
      dofFocus: 0,
      cinematicBoost: 0,
      gyroTilt: { x: 0, y: 0 },
    };
    ctxRef.current = ctx;

    const controller = factoryRef.current();
    controllerRef.current = controller;

    const syncNativeSize = (nextW: number, nextH: number) => {
      if (disposed || nextW < 2 || nextH < 2) return;
      if (nextW === ctx.width && nextH === ctx.height) return;
      ctx.width = nextW;
      ctx.height = nextH;
      camera.aspect = nextW / nextH;
      camera.updateProjectionMatrix();
      renderer.setSize(nextW, nextH, false);
      postProcRef.current?.setSize(nextW, nextH);
      controller.onResize?.(nextW, nextH, ctx);
    };
    nativeSyncSizeRef.current = syncNativeSize;

    nativeCleanupRef.current = () => {
      disposed = true;
      if (rafId) cancelAnimationFrame(rafId);
      nativeSyncSizeRef.current = null;
      postProcRef.current?.dispose();
      postProcRef.current = null;
      controller.dispose?.();
      renderer.dispose();
      ctxRef.current = null;
      controllerRef.current = null;
    };

    try {
      record3DDiagnostic(sceneId, { stage: 'scene_init_start' });
      await controller.init(ctx);
      if (disposed) return;
      record3DDiagnostic(sceneId, { stage: 'scene_ready' });
    } catch (err) {
      const msg = formatError(err);
      record3DDiagnostic(sceneId, { stage: 'failed', errorStage: 'native_scene_init', errorMessage: msg });
      if (!disposed) {
        setFailureDetail(`init: ${msg}`);
        setFailed(true);
      }
      return;
    }

    let lastTime = Date.now();
    let elapsed = 0;
    let recordedFirstFrame = false;
    let consecutiveErrors = 0;
    let lowFpsWindows = 0;
    let framesInWindow = 0;
    let windowStart = lastTime;

    const renderLoop = () => {
      if (disposed) return;
      rafId = requestAnimationFrame(renderLoop);

      if (pausedRef.current || !appActiveRef.current) {
        lastTime = Date.now();
        return;
      }

      const curW = gl.drawingBufferWidth || 0;
      const curH = gl.drawingBufferHeight || 0;
      if (curW > 1 && curH > 1 && (curW !== ctx.width || curH !== ctx.height)) {
        syncNativeSize(curW, curH);
      }

      const now = Date.now();
      const dt = Math.min(Math.max((now - lastTime) / 1000, 0.001), 0.05);
      lastTime = now;
      elapsed += dt;

      const lp = Math.min(1, dt * 6.0);
      gyroTiltRef.current.x += (targetTiltRef.current.x - gyroTiltRef.current.x) * lp;
      gyroTiltRef.current.y += (targetTiltRef.current.y - gyroTiltRef.current.y) * lp;
      ctx.gyroTilt.x = gyroEnabledRef.current ? gyroTiltRef.current.x : 0;
      ctx.gyroTilt.y = gyroEnabledRef.current ? gyroTiltRef.current.y : 0;

      try {
        controller.update(dt, elapsed, ctx);
        const activePostProc = postProcRef.current;
        if (activePostProc?.isActive() && ctx.graphicsProfile === 'ultra') {
          activePostProc.render(scene, camera, {
            elapsed,
            mood: ctx.mood,
            dofFocus: ctx.profileConfig.enableDof ? ctx.dofFocus : 0,
            cinematicBoost: ctx.cinematicBoost,
          });
        } else {
          renderer.render(scene, camera);
        }
        gl.endFrameEXP();
        consecutiveErrors = 0;

        if (!recordedFirstFrame) {
          recordedFirstFrame = true;
          record3DDiagnostic(sceneId, {
            stage: 'rendering',
            firstFrameMs: Date.now() - startWallMs,
            drawingBufferWidth: ctx.width,
            drawingBufferHeight: ctx.height,
          });
        }

        framesInWindow += 1;
        const spanMs = now - windowStart;
        if (spanMs >= 1500) {
          const avgFps = (framesInWindow * 1000) / spanMs;
          if (ctx.graphicsProfile === 'ultra' && avgFps < 24) {
            lowFpsWindows += 1;
            if (lowFpsWindows >= 3) {
              reportMeasuredFps(sceneId, avgFps);
              lowFpsWindows = 0;
            }
          } else {
            lowFpsWindows = 0;
          }
          framesInWindow = 0;
          windowStart = now;
        }
      } catch (err) {
        consecutiveErrors += 1;
        const msg = formatError(err);
        if (consecutiveErrors === 1 || consecutiveErrors >= 3) {
          record3DDiagnostic(sceneId, {
            stage: 'failed',
            errorStage: 'native_render_frame',
            errorMessage: msg,
          });
        }
        if (consecutiveErrors >= 3 && !disposed) {
          disposed = true;
          cancelAnimationFrame(rafId);
          setFailureDetail(`render: ${msg}`);
          setFailed(true);
        }
      }
    };

    rafId = requestAnimationFrame(renderLoop);
  };

  if (failed) {
    return (
      <View style={[styles.fill, style]} pointerEvents={pointerEvents}>
        {fallback}
        {failureDetail ? (
          <View style={styles.diagPill} pointerEvents="none">
            <Text style={styles.diagText} numberOfLines={2}>
              3D fallback ({sceneId}): {failureDetail}
            </Text>
          </View>
        ) : null}
      </View>
    );
  }

  if (Platform.OS === 'web') {
    return (
      <View style={[styles.fill, style]} pointerEvents={pointerEvents}>
        <div
          ref={webHostRef}
          style={{
            width: '100%',
            height: '100%',
            position: 'relative',
            overflow: 'hidden',
          }}
        />
      </View>
    );
  }

  return (
    <View style={[styles.fill, style]} pointerEvents={pointerEvents} onLayout={handleNativeLayout}>
      <GLView
        style={StyleSheet.absoluteFill}
        msaaSamples={profile === 'ultra' ? 4 : Platform.OS === 'ios' ? 4 : 2}
        onContextCreate={handleNativeContextCreate}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  fill: {
    flex: 1,
    overflow: 'hidden',
  },
  diagPill: {
    position: 'absolute',
    left: 10,
    right: 10,
    bottom: 92,
    backgroundColor: 'rgba(15, 23, 42, 0.86)',
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.6)',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 5,
    zIndex: 99,
  },
  diagText: {
    color: '#FDE68A',
    fontSize: 10,
    fontWeight: '700',
  },
});
