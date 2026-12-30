import React, { useCallback, useEffect, useRef } from 'react';
import { Animated, Easing, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { SpatialAudio } from '../../audio/spatialAudio';
import { Scene3DViewport } from '../../graphics3d';
import {
  createTicketCounterController,
  type TicketCounterSharedState,
} from '../../graphics3d/scenes/TicketCounterScene';

interface HeaderProps {
  isDark: boolean;
  tearingClubName: string | null;
  tearingColor: string;
  onSkipTear: () => void;
  paused?: boolean;
}

/**
 * Grand Station Railway Ticket Office & Expressive Rigged Attendant (Part 14).
 * Syncs paper-tear & rubber-stamp haptics + optional spatial audio with the 3D attendant sequence.
 */
export const TicketCounterHeader: React.FC<HeaderProps> = ({
  isDark,
  tearingClubName,
  tearingColor,
  onSkipTear,
  paused = false,
}) => {
  const handProgress = useRef(new Animated.Value(0)).current;
  const sceneStateRef = useRef<TicketCounterSharedState>({
    tearing: false,
    tearSeqId: 0,
    accentHex: '#0EA5E9',
  });

  useEffect(() => {
    if (!tearingClubName) {
      sceneStateRef.current.tearing = false;
      handProgress.setValue(0);
      return;
    }
    sceneStateRef.current.tearing = true;
    sceneStateRef.current.tearSeqId += 1;
    sceneStateRef.current.accentHex = tearingColor || '#0EA5E9';

    // Synced tactile & optional mechanical audio cues (tear at 0.25s, stamp at 0.56s)
    const tTear = setTimeout(() => {
      SpatialAudio.playTicketTear();
      if (Platform.OS !== 'web') Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    }, 240);
    const tStamp = setTimeout(() => {
      SpatialAudio.playRubberStamp();
      if (Platform.OS !== 'web') Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    }, 560);

    handProgress.setValue(0);
    Animated.sequence([
      Animated.delay(420),
      Animated.timing(handProgress, {
        toValue: 1,
        duration: 850,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start();

    return () => {
      clearTimeout(tTear);
      clearTimeout(tStamp);
    };
  }, [tearingClubName, tearingColor, handProgress]);

  const controllerFactory = useCallback(
    () => createTicketCounterController(sceneStateRef),
    []
  );

  const ticketSlideY = handProgress.interpolate({ inputRange: [0, 0.5, 1], outputRange: [-18, 6, 32] });
  const ticketRotate = handProgress.interpolate({ inputRange: [0, 0.5, 1], outputRange: ['-8deg', '3deg', '0deg'] });
  const ticketScale = handProgress.interpolate({ inputRange: [0, 1], outputRange: [0.68, 1.04] });
  const ticketOpacity = handProgress.interpolate({ inputRange: [0, 0.15, 1], outputRange: [0, 1, 1] });

  return (
    <View style={[styles.wrap, { backgroundColor: isDark ? '#0B1224' : '#2A2018' }]}>
      <View style={styles.viewportBox}>
        <Scene3DViewport
          sceneId="grand_station_ticket_counter"
          isDark={isDark}
          paused={paused}
          controllerFactory={controllerFactory}
          fallback={
            <View style={[styles.fallbackBox, { backgroundColor: isDark ? '#101A36' : '#6B4C35' }]}>
              <Text style={styles.signText}>GRAND STATION TICKET OFFICE</Text>
            </View>
          }
        />
      </View>

      {/* Architectural Brass Station Plaque Overlay */}
      <View style={styles.plaqueWrap} pointerEvents="none">
        <View style={styles.plaque}>
          <Text style={styles.signText}>CLUB TICKET COUNTER · 3D</Text>
        </View>
      </View>

      {/* Animated Torn Ticket Stub handed across the marble counter */}
      {tearingClubName ? (
        <Animated.View
          style={[
            styles.tornTicket,
            {
              backgroundColor: tearingColor,
              opacity: ticketOpacity,
              transform: [{ translateY: ticketSlideY }, { rotate: ticketRotate }, { scale: ticketScale }],
            },
          ]}
        >
          <View style={styles.perfEdge} />
          <View style={{ flex: 1 }}>
            <Text style={styles.tornLabel}>ADMIT ONE · TEARING TICKET</Text>
            <Text style={styles.tornName} numberOfLines={1}>
              {tearingClubName}
            </Text>
          </View>
          <TouchableOpacity onPress={onSkipTear} style={styles.skipMini}>
            <Text style={{ color: '#FFF', fontSize: 11, fontWeight: '800' }}>Skip</Text>
          </TouchableOpacity>
        </Animated.View>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: {
    width: '100%',
    position: 'relative',
    alignItems: 'center',
    overflow: 'visible',
    borderBottomWidth: 2,
    borderBottomColor: 'rgba(217, 160, 52, 0.55)',
    zIndex: 60,
    elevation: 16,
  },
  viewportBox: {
    width: '100%',
    height: Platform.OS === 'ios' ? 268 : 230,
    overflow: 'hidden',
    zIndex: 1,
  },
  fallbackBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  plaqueWrap: {
    position: 'absolute',
    top: Platform.OS === 'ios' ? 54 : 10,
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 5,
  },
  plaque: {
    backgroundColor: 'rgba(11, 19, 43, 0.84)',
    borderWidth: 1.5,
    borderColor: '#D9A034',
    paddingHorizontal: 14,
    paddingVertical: 4,
    borderRadius: 999,
  },
  signText: {
    color: '#FDE68A',
    fontWeight: '900',
    fontSize: 10.5,
    letterSpacing: 1.4,
  },
  tornTicket: {
    position: 'absolute',
    bottom: -10,
    width: '86%',
    maxWidth: 340,
    borderRadius: 14,
    paddingVertical: 11,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 2,
    borderColor: '#FEF3C7',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 16,
    elevation: 24,
    zIndex: 120,
  },
  perfEdge: {
    width: 6,
    height: 36,
    borderRightWidth: 2,
    borderStyle: 'dashed',
    borderColor: 'rgba(255,255,255,0.75)',
  },
  tornLabel: { color: '#FEF3C7', fontSize: 9.5, fontWeight: '900', letterSpacing: 1 },
  tornName: { color: '#FFFFFF', fontSize: 15, fontWeight: '900' },
  skipMini: {
    backgroundColor: 'rgba(15,23,42,0.58)',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    zIndex: 130,
  },
});
