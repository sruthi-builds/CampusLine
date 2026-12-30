import React, { useCallback, useEffect, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { Scene3DViewport } from '../../graphics3d';
import {
  createTrainCarriageController,
  type ForumLightingMode,
  type TrainCarriageSharedState,
} from '../../graphics3d/scenes/TrainCarriageScene';

interface BackdropProps {
  isDark: boolean;
  /** Increment ONLY on confirmed sent message to fly the 900ms 3D origami paper aeroplane out the window! */
  planeLaunchKey?: number;
  /** Sets carriage ambient accent: public=warm amber, private_visible=teal, private_hidden=violet */
  forumVisibility?: ForumLightingMode;
  paused?: boolean;
}

/**
 * Luxury 3D Train Carriage Interior + Persistent Preloaded Continuous Mount Fuji Scenic World.
 */
export const TrainCarriageBackdrop: React.FC<BackdropProps> = ({
  isDark,
  planeLaunchKey = 0,
  forumVisibility = 'public',
  paused = false,
}) => {
  const sharedRef = useRef<TrainCarriageSharedState>({
    planeLaunchKey: 0,
    forumVisibility,
  });

  useEffect(() => {
    sharedRef.current.planeLaunchKey = planeLaunchKey;
  }, [planeLaunchKey]);

  useEffect(() => {
    sharedRef.current.forumVisibility = forumVisibility;
  }, [forumVisibility]);

  const controllerFactory = useCallback(() => createTrainCarriageController(sharedRef), []);

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <Scene3DViewport
        sceneId="train_carriage_interior_3d"
        isDark={isDark}
        paused={paused}
        controllerFactory={controllerFactory}
        fallback={
          <View
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: isDark ? '#0B1226' : '#EFE5D5' },
            ]}
          />
        }
      />
      {/* Subtle readability scrim preserving full scenic Mount Fuji depth while keeping bubbles >=4.5:1 legible */}
      <View
        style={[
          StyleSheet.absoluteFill,
          { backgroundColor: isDark ? 'rgba(6, 11, 26, 0.28)' : 'rgba(246, 241, 231, 0.20)' },
        ]}
      />
    </View>
  );
};

interface PlaneProps {
  launchKey: number;
}

/** Preserved export for backward compatibility; 3D origami plane flies directly inside TrainCarriageBackdrop. */
export const PaperAeroplaneFlight: React.FC<PlaneProps> = () => null;
