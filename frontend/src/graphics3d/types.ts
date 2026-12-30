import type * as THREE from 'three';
import type { GraphicsProfile, GraphicsProfileConfig } from '../context/GraphicsSettingsContext';

export type SceneQualityTier = 'ultra' | 'high' | 'medium' | 'low';
export type LightingMood = 'morning' | 'afternoon' | 'dusk' | 'night';

export interface ScenePerfMetrics {
  sceneId: string;
  fps: number;
  frameTimeMs: number;
  drawCalls: number;
  triangles: number;
  quality: SceneQualityTier;
  graphicsProfile: GraphicsProfile;
  shadowMapSize: number;
  postProcessingActive: boolean;
  platform: string;
  isDark: boolean;
}

export interface Scene3DContext {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  width: number;
  height: number;
  quality: SceneQualityTier;
  graphicsProfile: GraphicsProfile;
  profileConfig: GraphicsProfileConfig;
  isDark: boolean;
  /** Current 4-mood LUT & lighting target (supports smooth Time-Travel Sun Arc & Day/Night) */
  mood: LightingMood;
  /** Controlled Depth-of-Field focus intensity (0 = crisp navigation, 1 = pod dive / handover / landing) */
  dofFocus: number;
  /** Cinematic sequence boost (adds slight vignette & film grain during transitions only) */
  cinematicBoost: number;
  /** Low-pass filtered device gyroscope tilt normalized to [-1..1] (capped <= 4 deg in scenes) */
  gyroTilt: { x: number; y: number };
}

export interface Scene3DController {
  /** Called once when the WebGL context is ready to build geometry, lighting, and load GLB/PMREM assets. */
  init: (ctx: Scene3DContext) => Promise<void> | void;
  /** Called inside requestAnimationFrame with delta seconds (clamped <= 0.05s) and elapsed seconds. Zero React re-renders. */
  update: (dt: number, elapsed: number, ctx: Scene3DContext) => void;
  /** Called whenever Day/Night theme switches so lighting, sky, wheel material, reflections, and emissive windows update live. */
  onThemeChange?: (isDark: boolean, ctx: Scene3DContext) => void;
  /** Called when user switches between HIGH and ULTRA graphics profiles live. */
  onGraphicsProfileChange?: (profile: GraphicsProfile, ctx: Scene3DContext) => void;
  /** Called on viewport resize (desktop/mobile browser orientation or window resize). */
  onResize?: (width: number, height: number, ctx: Scene3DContext) => void;
  /** Called on unmount to cleanly dispose all GPU geometries, materials, and textures. */
  dispose?: () => void;
}
