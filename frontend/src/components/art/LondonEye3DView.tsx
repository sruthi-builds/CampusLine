import React, { useCallback } from 'react';
import { StyleSheet, View } from 'react-native';
import { Scene3DViewport } from '../../graphics3d';
import { createLondonEyeController, type LondonEyeSharedState } from '../../graphics3d/scenes/LondonEyeScene';
import { CityRiverBackdrop } from './CityRiverBackdrop';

interface Props {
  isDark: boolean;
  paused?: boolean;
  sharedRef: React.MutableRefObject<LondonEyeSharedState>;
}

/**
 * Full-screen interactive 3D London Eye & Thames River World.
 * Uses the exact same WebGL / Expo-GL scene and Blender `london_eye_capsule.glb` model
 * across iOS 27, Android, Desktop Web, and Mobile Web, with graceful fallback if WebGL is unavailable.
 */
export const LondonEye3DView: React.FC<Props> = ({ isDark, paused = false, sharedRef }) => {
  const controllerFactory = useCallback(() => createLondonEyeController(sharedRef), [sharedRef]);

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Scene3DViewport
        sceneId="london_eye_events"
        isDark={isDark}
        paused={paused}
        controllerFactory={controllerFactory}
        fallback={<CityRiverBackdrop isDark={isDark} />}
      />
    </View>
  );
};
