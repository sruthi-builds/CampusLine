import React, { useCallback, useRef, useState } from 'react';
import { Animated, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { Ionicons } from '@expo/vector-icons';
import { SpatialAudio } from '../../audio/spatialAudio';
import { Scene3DViewport } from '../../graphics3d';
import {
  createPlatformTrainController,
  type PlatformTrainSharedState,
} from '../../graphics3d/scenes/PlatformTrainScene';

interface Props {
  isDark: boolean;
  clubName: string;
  accentColor: string;
  forumCount: number;
  eventCount: number;
  clubMetaSummary?: string;
  paused?: boolean;
  onOpenForums: () => void;
  onOpenEvents: () => void;
}

/**
 * Full-Screen Edge-to-Edge 40/60 Railway Platform & Deep-Green Vintage British Express Train (Part 15):
 * - Extends edge-to-edge into all four visible screen corners (zero white margins, zero inset clipping).
 * - Left 40%: Deep-green vintage steam locomotive + coupled heritage carriage + tracks + billowing steam.
 * - Right 60%: Stone station platform with physically embedded weathered enamel painted floor decals
 *   for FORUMS (triggers steam burst + boarding camera glide!) and EVENTS (launches 3D Ferris Wheel).
 */
export const PlatformTrainTopView: React.FC<Props> = ({
  isDark,
  clubName,
  accentColor,
  forumCount,
  eventCount,
  clubMetaSummary,
  paused = false,
  onOpenForums,
  onOpenEvents,
}) => {
  const sharedRef = useRef<PlatformTrainSharedState>({ boarding: false });
  const [boardingNow, setBoardingNow] = useState(false);
  const forumPulse = useRef(new Animated.Value(1)).current;
  const eventPulse = useRef(new Animated.Value(1)).current;

  const controllerFactory = useCallback(
    () => createPlatformTrainController(accentColor, sharedRef),
    [accentColor]
  );

  const handleBoardForums = () => {
    if (boardingNow) return;
    setBoardingNow(true);
    sharedRef.current.boarding = true;
    SpatialAudio.playSteamWhistle();
    if (Platform.OS !== 'web') Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});

    Animated.sequence([
      Animated.timing(forumPulse, { toValue: 0.95, duration: 90, useNativeDriver: true }),
      Animated.timing(forumPulse, { toValue: 1.02, duration: 180, useNativeDriver: true }),
    ]).start();

    setTimeout(() => {
      sharedRef.current.boarding = false;
      setBoardingNow(false);
      onOpenForums();
    }, 460);
  };

  const handleOpenEvents = () => {
    if (Platform.OS !== 'web') Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    Animated.sequence([
      Animated.timing(eventPulse, { toValue: 0.95, duration: 85, useNativeDriver: true }),
      Animated.timing(eventPulse, { toValue: 1.0, duration: 120, useNativeDriver: true }),
    ]).start(() => onOpenEvents());
  };

  return (
    <View style={[styles.fullScreenRoot, { backgroundColor: isDark ? '#070E1F' : '#CBC2B4' }]}>
      {/* EDGE-TO-EDGE FULL-SCREEN 3D RAILWAY WORLD FILLING ALL 4 CORNERS */}
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        <Scene3DViewport
          sceneId="club_platform_train_3d"
          isDark={isDark}
          paused={paused}
          controllerFactory={controllerFactory}
          fallback={<View style={{ flex: 1, backgroundColor: isDark ? '#070E1F' : '#D2CABD' }} />}
        />
      </View>

      {/* 40% Left Train Window (unobstructed vintage steam locomotive + tracks) */}
      <View style={styles.leftTrainCol} pointerEvents="none">
        <View style={styles.trackStencil}>
          <Ionicons name="train" size={11} color="#FDE68A" />
          <Text style={styles.trackStencilText}>EXPRESS · TRACK 1</Text>
        </View>
      </View>

      {/* 60% Right Station Platform with Physically Embedded Enamel Painted Floor Decals */}
      <View style={styles.rightPlatformCol}>
        <View style={styles.platformHeaderStencil} pointerEvents="none">
          <Text style={[styles.platformKicker, { color: '#FDE68A' }]} numberOfLines={1}>
            PLATFORM 1 · {clubName.toUpperCase()}
          </Text>
          {clubMetaSummary ? (
            <Text style={[styles.platformSub, { color: '#F8FAFC' }]} numberOfLines={1}>
              {clubMetaSummary}
            </Text>
          ) : null}
        </View>

        {/* Embedded Enamel Floor Decal 1: FORUMS (painted onto platform stone!) */}
        <Animated.View style={{ transform: [{ scale: forumPulse }, { skewX: '-2deg' }] }}>
          <TouchableOpacity
            activeOpacity={0.86}
            onPress={handleBoardForums}
            accessibilityRole="button"
            accessibilityLabel={`Board express train for ${clubName} forums (${forumCount} forums)`}
            style={[
              styles.enamelDecal,
              {
                backgroundColor: isDark ? 'rgba(11, 59, 36, 0.74)' : 'rgba(11, 59, 36, 0.80)',
                borderColor: '#EAB308',
              },
            ]}
          >
            <View style={styles.enamelInnerRule}>
              <View style={styles.decalTopRow}>
                <View style={styles.decalArrowBadge}>
                  <Ionicons name="arrow-back" size={13} color="#FDE68A" />
                  <Text style={styles.decalHintText}>{boardingNow ? 'BOARDING...' : 'BOARD TRAIN'}</Text>
                </View>
                <Ionicons name="train-outline" size={20} color="#FDE68A" />
              </View>
              <Text style={styles.decalTitle}>FORUMS</Text>
              <Text style={styles.decalSubtitle} numberOfLines={2}>
                Step aboard the vintage express · Public, Private & Hidden departure board
              </Text>
              <View style={styles.decalFooter}>
                <Text style={styles.decalCount}>
                  {forumCount} {forumCount === 1 ? 'FORUM' : 'FORUMS'}
                </Text>
                <Ionicons name="chevron-forward" size={16} color="#FDE68A" />
              </View>
            </View>
          </TouchableOpacity>
        </Animated.View>

        {/* Embedded Enamel Floor Decal 2: EVENTS (painted onto platform stone!) */}
        <Animated.View style={{ transform: [{ scale: eventPulse }, { skewX: '-2deg' }] }}>
          <TouchableOpacity
            activeOpacity={0.86}
            onPress={handleOpenEvents}
            accessibilityRole="button"
            accessibilityLabel={`Open 3D Ferris Wheel filtered to ${clubName} events (${eventCount} events)`}
            style={[
              styles.enamelDecal,
              {
                backgroundColor: isDark ? 'rgba(15, 29, 64, 0.74)' : 'rgba(20, 40, 78, 0.80)',
                borderColor: '#F59E0B',
              },
            ]}
          >
            <View style={styles.enamelInnerRule}>
              <View style={styles.decalTopRow}>
                <Ionicons name="aperture-outline" size={20} color="#FBBF24" />
                <View style={styles.decalArrowBadge}>
                  <Text style={styles.decalHintText}>3D FERRIS WHEEL</Text>
                  <Ionicons name="arrow-forward" size={13} color="#FBBF24" />
                </View>
              </View>
              <Text style={styles.decalTitle}>EVENTS</Text>
              <Text style={styles.decalSubtitle} numberOfLines={2}>
                Walk the embankment promenade to the London Eye filtered to {clubName}
              </Text>
              <View style={styles.decalFooter}>
                <Text style={styles.decalCount}>
                  {eventCount} ACTIVE {eventCount === 1 ? 'EVENT' : 'EVENTS'}
                </Text>
                <Ionicons name="chevron-forward" size={16} color="#FBBF24" />
              </View>
            </View>
          </TouchableOpacity>
        </Animated.View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  fullScreenRoot: {
    flex: 1,
    flexDirection: 'row',
    position: 'relative',
    width: '100%',
    height: '100%',
  },
  // Exact 40% train / 60% platform split
  leftTrainCol: {
    width: '40%',
    justifyContent: 'flex-end',
    alignItems: 'center',
    paddingBottom: Platform.OS === 'ios' ? 104 : 92,
    paddingHorizontal: 6,
  },
  trackStencil: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(11, 18, 42, 0.78)',
    borderWidth: 1,
    borderColor: 'rgba(234, 179, 8, 0.58)',
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
  },
  trackStencilText: {
    color: '#FDE68A',
    fontSize: 9,
    fontWeight: '900',
    letterSpacing: 1.0,
  },
  rightPlatformCol: {
    width: '60%',
    justifyContent: 'center',
    paddingTop: Platform.OS === 'ios' ? 108 : 88,
    paddingBottom: Platform.OS === 'ios' ? 102 : 90,
    paddingLeft: 8,
    paddingRight: 14,
    gap: 16,
  },
  platformHeaderStencil: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderLeftWidth: 3,
    borderLeftColor: '#EAB308',
    backgroundColor: 'rgba(11, 20, 42, 0.82)',
    borderRadius: 8,
  },
  platformKicker: {
    fontSize: 10.5,
    fontWeight: '900',
    letterSpacing: 1.3,
  },
  platformSub: {
    fontSize: 11,
    fontWeight: '700',
    marginTop: 2,
  },
  // Physically integrated weathered enamel floor plaque aesthetic (NOT floating white card!)
  enamelDecal: {
    borderRadius: 12,
    borderWidth: 2,
    padding: 4,
    ...(Platform.OS === 'web'
      ? {
          shadowColor: '#000',
          shadowOffset: { width: 0, height: 6 },
          shadowOpacity: 0.28,
          shadowRadius: 10,
        }
      : { elevation: 6 }),
  },
  enamelInnerRule: {
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: 'rgba(253, 230, 138, 0.48)',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  decalTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  decalArrowBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  decalHintText: {
    color: '#FDE68A',
    fontWeight: '900',
    fontSize: 9.5,
    letterSpacing: 1.0,
  },
  decalTitle: {
    color: '#FFFBEB',
    fontSize: 20,
    fontWeight: '900',
    letterSpacing: 1.8,
  },
  decalSubtitle: {
    color: 'rgba(254, 243, 199, 0.86)',
    fontSize: 11.5,
    lineHeight: 15.5,
    marginTop: 3,
  },
  decalFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 9,
    paddingTop: 7,
    borderTopWidth: 1,
    borderTopColor: 'rgba(253, 230, 138, 0.26)',
  },
  decalCount: {
    color: '#FDE68A',
    fontWeight: '900',
    fontSize: 11,
    letterSpacing: 0.9,
  },
});
