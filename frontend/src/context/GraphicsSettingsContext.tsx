import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { SpatialAudio } from '../audio/spatialAudio';

export type GraphicsProfile = 'high' | 'ultra';
export type ShadowSoftness = 'soft' | 'crisp';

export interface GraphicsProfileConfig {
  profile: GraphicsProfile;
  shadowMapSize: 1024 | 2048;
  shadowPcfRadius: number;
  enableRealtimeShadows: boolean;
  reflectionResolutionScale: number;
  reflectionUpdateInterval: number;
  anisotropy: number;
  maxDpr: number;
  msaaSamples: 2 | 4;
  enablePostProcessing: boolean;
  bloomStrength: number;
  vignetteStrength: number;
  grainStrength: number;
  enableDof: boolean;
  lodDetail: number; // 0.78 HIGH, 1.0 ULTRA
  capsuleCount: number; // 18 HIGH, 24 ULTRA
  particleScale: number; // 0.65 HIGH, 1.0 ULTRA
}

export interface LowFpsAdvisory {
  sceneId: string;
  avgFps: number;
  reportedAt: number;
}

const STORAGE_KEY_PROFILE = 'campusline_graphics_profile_v1';
const STORAGE_KEY_SOFTNESS = 'campusline_shadow_softness_v1';
const STORAGE_KEY_GYRO = 'campusline_gyro_parallax_v1';
const STORAGE_KEY_AUDIO = 'campusline_spatial_audio_v1';
const STORAGE_KEY_AUDIO_VOL = 'campusline_spatial_audio_vol_v1';

/**
 * Computes genuine rendering parameters for HIGH vs ULTRA across iOS, Android, and Web.
 * Never silently reports ULTRA while rendering HIGH: every field drives actual renderer,
 * shadow map, reflection, anisotropy, LOD, and post-processing settings.
 */
export function resolveGraphicsProfileConfig(
  profile: GraphicsProfile,
  shadowSoftness: ShadowSoftness = 'soft',
  opts?: { isSoftwareGl?: boolean }
): GraphicsProfileConfig {
  const isUltra = profile === 'ultra';
  const softnessScale = shadowSoftness === 'soft' ? 1.0 : 0.45;
  const isSoftware = Boolean(opts?.isSoftwareGl);

  if (isUltra) {
    return {
      profile: 'ultra',
      shadowMapSize: 2048,
      shadowPcfRadius: 3.8 * softnessScale,
      enableRealtimeShadows: !isSoftware,
      reflectionResolutionScale: isSoftware ? 0.5 : 1.0,
      reflectionUpdateInterval: 1,
      anisotropy: isSoftware ? 2 : 8,
      maxDpr: isSoftware ? 0.85 : Platform.OS === 'web' ? 2.0 : 2.0,
      msaaSamples: 4,
      enablePostProcessing: !isSoftware,
      bloomStrength: 0.92,
      vignetteStrength: 0.16,
      grainStrength: 0.022, // < 3% subtle cinematic film grain
      enableDof: !isSoftware,
      lodDetail: 1.0,
      capsuleCount: isSoftware ? 16 : 24,
      particleScale: isSoftware ? 0.55 : 1.0,
    };
  }

  // HIGH: premium visual quality optimized for locked 60 FPS on iPhone 14 Pro & >=30 FPS mid-range Android
  return {
    profile: 'high',
    shadowMapSize: 1024,
    shadowPcfRadius: 2.2 * softnessScale,
    enableRealtimeShadows: !isSoftware && Platform.OS === 'web',
    reflectionResolutionScale: 0.5,
    reflectionUpdateInterval: 2,
    anisotropy: isSoftware ? 1 : 4,
    maxDpr: isSoftware ? 0.75 : 1.5,
    msaaSamples: Platform.OS === 'ios' ? 4 : 2,
    enablePostProcessing: !isSoftware,
    bloomStrength: 0.64,
    vignetteStrength: 0.12,
    grainStrength: 0.014,
    enableDof: !isSoftware,
    lodDetail: 0.78,
    capsuleCount: isSoftware ? 12 : 20,
    particleScale: isSoftware ? 0.45 : 0.68,
  };
}

interface GraphicsSettingsContextValue {
  profile: GraphicsProfile;
  shadowSoftness: ShadowSoftness;
  gyroEnabled: boolean;
  soundEnabled: boolean;
  soundVolume: number;
  config: GraphicsProfileConfig;
  lowFpsAdvisory: LowFpsAdvisory | null;
  setProfile: (next: GraphicsProfile) => void;
  setShadowSoftness: (next: ShadowSoftness) => void;
  setGyroEnabled: (enabled: boolean) => void;
  setSoundEnabled: (enabled: boolean) => void;
  setSoundVolume: (volume: number) => void;
  reportMeasuredFps: (sceneId: string, avgFps: number) => void;
  dismissAdvisory: () => void;
}

const DEFAULT_PROFILE: GraphicsProfile = Platform.OS === 'web' ? 'ultra' : 'high';

const GraphicsSettingsContext = createContext<GraphicsSettingsContextValue>({
  profile: DEFAULT_PROFILE,
  shadowSoftness: 'soft',
  gyroEnabled: true,
  soundEnabled: false,
  soundVolume: 0.75,
  config: resolveGraphicsProfileConfig(DEFAULT_PROFILE, 'soft'),
  lowFpsAdvisory: null,
  setProfile: () => {},
  setShadowSoftness: () => {},
  setGyroEnabled: () => {},
  setSoundEnabled: () => {},
  setSoundVolume: () => {},
  reportMeasuredFps: () => {},
  dismissAdvisory: () => {},
});

export const GraphicsSettingsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [profile, setProfileState] = useState<GraphicsProfile>(DEFAULT_PROFILE);
  const [shadowSoftness, setSoftnessState] = useState<ShadowSoftness>('soft');
  const [gyroEnabled, setGyroState] = useState<boolean>(true);
  const [soundEnabled, setSoundState] = useState<boolean>(false); // Off by default until user enables
  const [soundVolume, setSoundVolumeState] = useState<number>(0.75);
  const [lowFpsAdvisory, setLowFpsAdvisory] = useState<LowFpsAdvisory | null>(null);
  const [advisoryDismissed, setAdvisoryDismissed] = useState<boolean>(false);

  useEffect(() => {
    Promise.all([
      AsyncStorage.getItem(STORAGE_KEY_PROFILE),
      AsyncStorage.getItem(STORAGE_KEY_SOFTNESS),
      AsyncStorage.getItem(STORAGE_KEY_GYRO),
      AsyncStorage.getItem(STORAGE_KEY_AUDIO),
      AsyncStorage.getItem(STORAGE_KEY_AUDIO_VOL),
    ])
      .then(([savedProf, savedSoft, savedGyro, savedAudio, savedVol]) => {
        if (savedProf === 'high' || savedProf === 'ultra') setProfileState(savedProf);
        if (savedSoft === 'soft' || savedSoft === 'crisp') setSoftnessState(savedSoft);
        if (savedGyro === 'true' || savedGyro === 'false') setGyroState(savedGyro === 'true');
        if (savedAudio === 'true' || savedAudio === 'false') setSoundState(savedAudio === 'true');
        if (savedVol) {
          const parsed = Number(savedVol);
          if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
            setSoundVolumeState(parsed);
          }
        }
      })
      .catch(() => {});
  }, []);

  const setProfile = useCallback((next: GraphicsProfile) => {
    setProfileState(next);
    setLowFpsAdvisory(null);
    setAdvisoryDismissed(false);
    AsyncStorage.setItem(STORAGE_KEY_PROFILE, next).catch(() => {});
  }, []);

  const setShadowSoftness = useCallback((next: ShadowSoftness) => {
    setSoftnessState(next);
    AsyncStorage.setItem(STORAGE_KEY_SOFTNESS, next).catch(() => {});
  }, []);

  const setGyroEnabled = useCallback((enabled: boolean) => {
    setGyroState(enabled);
    AsyncStorage.setItem(STORAGE_KEY_GYRO, String(enabled)).catch(() => {});
  }, []);

  const setSoundEnabled = useCallback((enabled: boolean) => {
    setSoundState(enabled);
    // Synchronously unlock & ramp AudioContext inside the browser user-gesture callstack!
    SpatialAudio.unlockFromGesture(enabled);
    if (enabled) {
      SpatialAudio.playBookingConfirmed();
    }
    AsyncStorage.setItem(STORAGE_KEY_AUDIO, String(enabled)).catch(() => {});
  }, []);

  const setSoundVolume = useCallback((vol: number) => {
    const clamped = Math.max(0, Math.min(1, vol));
    setSoundVolumeState(clamped);
    SpatialAudio.setVolume(clamped);
    AsyncStorage.setItem(STORAGE_KEY_AUDIO_VOL, String(clamped)).catch(() => {});
  }, []);

  // Thermal/performance advisory: informs user if ULTRA runs slowly & offers HIGH without silently downgrading!
  const reportMeasuredFps = useCallback(
    (sceneId: string, avgFps: number) => {
      if (profile !== 'ultra' || advisoryDismissed) return;
      if (Platform.OS !== 'web' && avgFps > 0 && avgFps < 24) {
        setLowFpsAdvisory({ sceneId, avgFps: Math.round(avgFps), reportedAt: Date.now() });
      }
    },
    [profile, advisoryDismissed]
  );

  const dismissAdvisory = useCallback(() => {
    setAdvisoryDismissed(true);
    setLowFpsAdvisory(null);
  }, []);

  const config = useMemo(
    () => resolveGraphicsProfileConfig(profile, shadowSoftness),
    [profile, shadowSoftness]
  );

  const value = useMemo<GraphicsSettingsContextValue>(
    () => ({
      profile,
      shadowSoftness,
      gyroEnabled,
      soundEnabled,
      soundVolume,
      config,
      lowFpsAdvisory,
      setProfile,
      setShadowSoftness,
      setGyroEnabled,
      setSoundEnabled,
      setSoundVolume,
      reportMeasuredFps,
      dismissAdvisory,
    }),
    [
      profile,
      shadowSoftness,
      gyroEnabled,
      soundEnabled,
      soundVolume,
      config,
      lowFpsAdvisory,
      setProfile,
      setShadowSoftness,
      setGyroEnabled,
      setSoundEnabled,
      setSoundVolume,
      reportMeasuredFps,
      dismissAdvisory,
    ]
  );

  return <GraphicsSettingsContext.Provider value={value}>{children}</GraphicsSettingsContext.Provider>;
};

export const useGraphicsSettings = () => useContext(GraphicsSettingsContext);
