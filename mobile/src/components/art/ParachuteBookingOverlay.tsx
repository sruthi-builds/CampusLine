import React, { useEffect, useRef } from 'react';
import { Animated, Easing, Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Svg, { Circle, Ellipse, G, Line, Path, Rect } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import { CityRiverBackdrop } from './CityRiverBackdrop';

interface Props {
  visible: boolean;
  isDark: boolean;
  eventTitle: string;
  clubName: string;
  qrEnabled: boolean;
  onFinish: () => void;
}

/**
 * Section 12.2: Signature 3.6-second interactive vector Booking Confirmation animation
 * triggered ONLY after server confirms registration (and payment, if paid):
 * 1. Pod door opens
 * 2. Little traveler jumps out & deploys parachute while camera follows down over the city
 * 3. Lands holding "Booking Confirmed" sheet
 * 4. Sheet folds into a sleek ticket with QR badge and slides into the Wallet!
 */
export const ParachuteBookingOverlay: React.FC<Props> = ({
  visible,
  isDark,
  eventTitle,
  clubName,
  qrEnabled,
  onFinish,
}) => {
  const doorOpen = useRef(new Animated.Value(0)).current;
  const jumperY = useRef(new Animated.Value(0)).current;
  const jumperSway = useRef(new Animated.Value(0)).current;
  const canopyScale = useRef(new Animated.Value(0.01)).current;
  const cameraPan = useRef(new Animated.Value(0)).current;
  const bannerOpacity = useRef(new Animated.Value(0)).current;
  const ticketFold = useRef(new Animated.Value(0)).current;
  const ticketSlide = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!visible) return;
    doorOpen.setValue(0);
    jumperY.setValue(0);
    jumperSway.setValue(0);
    canopyScale.setValue(0.01);
    cameraPan.setValue(0);
    bannerOpacity.setValue(0);
    ticketFold.setValue(0);
    ticketSlide.setValue(0);

    const anim = Animated.sequence([
      // Phase 1: Glass pod door slides open (0 - 600ms)
      Animated.timing(doorOpen, {
        toValue: 1,
        duration: 550,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      // Phase 2: Traveler leaps out, parachute opens, camera tracks descent over city (600ms - 2200ms)
      Animated.parallel([
        Animated.timing(canopyScale, {
          toValue: 1,
          duration: 420,
          easing: Easing.out(Easing.back(1.8)),
          useNativeDriver: true,
        }),
        Animated.timing(jumperY, {
          toValue: 1,
          duration: 1550,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(cameraPan, {
          toValue: 1,
          duration: 1550,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.sequence([
          Animated.timing(jumperSway, { toValue: 1, duration: 500, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
          Animated.timing(jumperSway, { toValue: -1, duration: 550, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
          Animated.timing(jumperSway, { toValue: 0, duration: 500, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        ]),
      ]),
      // Phase 3: Lands holding "Booking Confirmed" sheet (2200ms - 2950ms)
      Animated.timing(bannerOpacity, {
        toValue: 1,
        duration: 420,
        easing: Easing.out(Easing.back(1.2)),
        useNativeDriver: true,
      }),
      Animated.delay(450),
      // Phase 4: Sheet folds into Wallet Ticket & glides down into Wallet icon (2950ms - 3750ms)
      Animated.timing(ticketFold, {
        toValue: 1,
        duration: 380,
        easing: Easing.inOut(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(ticketSlide, {
        toValue: 1,
        duration: 520,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true,
      }),
    ]);

    anim.start(({ finished }) => {
      if (finished) onFinish();
    });
    return () => anim.stop();
  }, [visible, doorOpen, jumperY, jumperSway, canopyScale, cameraPan, bannerOpacity, ticketFold, ticketSlide, onFinish]);

  if (!visible) return null;

  const doorShift = doorOpen.interpolate({ inputRange: [0, 1], outputRange: [0, 44] });
  const podPanY = cameraPan.interpolate({ inputRange: [0, 1], outputRange: [0, -180] });
  const chuteTranslateY = jumperY.interpolate({ inputRange: [0, 1], outputRange: [-90, 115] });
  const chuteTranslateX = jumperSway.interpolate({ inputRange: [-1, 0, 1], outputRange: [-24, 0, 24] });
  const chuteRotate = jumperSway.interpolate({ inputRange: [-1, 0, 1], outputRange: ['-10deg', '0deg', '10deg'] });
  const sheetScaleX = ticketFold.interpolate({ inputRange: [0, 0.5, 1], outputRange: [1, 0.35, 1] });
  const ticketMoveY = ticketSlide.interpolate({ inputRange: [0, 1], outputRange: [0, 240] });
  const ticketScale = ticketSlide.interpolate({ inputRange: [0, 1], outputRange: [1, 0.28] });
  const ticketAlpha = ticketSlide.interpolate({ inputRange: [0, 0.85, 1], outputRange: [1, 0.8, 0] });

  return (
    <Modal visible={visible} animationType="fade" transparent={false}>
      <View style={styles.root}>
        <CityRiverBackdrop isDark={isDark} parallaxOffset={14} />

        {/* Skip button always visible top-right */}
        <TouchableOpacity style={styles.skipBtn} onPress={onFinish}>
          <Text style={styles.skipText}>Skip</Text>
          <Ionicons name="play-skip-forward" size={14} color="#FFF" />
        </TouchableOpacity>

        {/* Phase 1: Glass Ferris Pod with Sliding Door */}
        <Animated.View style={[styles.podWrap, { transform: [{ translateY: podPanY }] }]}>
          <Svg width={210} height={125} viewBox="0 0 210 125">
            <Ellipse
              cx="105"
              cy="64"
              rx="94"
              ry="48"
              fill={isDark ? 'rgba(15,23,48,0.88)' : 'rgba(255,255,255,0.92)'}
              stroke={isDark ? '#FBBF24' : '#0284C7'}
              strokeWidth="4"
            />
            <Rect x="72" y="24" width="66" height="74" rx="14" fill={isDark ? '#0B132B' : '#BAE6FD'} />
          </Svg>
          <Animated.View style={[styles.podDoor, { transform: [{ translateX: doorShift }] }]}>
            <View
              style={[
                styles.doorPane,
                {
                  backgroundColor: isDark ? 'rgba(56,189,248,0.45)' : 'rgba(2,132,199,0.28)',
                  borderColor: isDark ? '#FDE68A' : '#0284C7',
                },
              ]}
            />
          </Animated.View>
        </Animated.View>

        {/* Phase 2: Little Illustrated Traveler + Parachute */}
        <Animated.View
          style={[
            styles.chuteWrap,
            {
              transform: [{ translateY: chuteTranslateY }, { translateX: chuteTranslateX }, { rotate: chuteRotate }],
            },
          ]}
        >
          <Animated.View style={{ transform: [{ scale: canopyScale }] }}>
            <Svg width={140} height={155} viewBox="0 0 140 155">
              {/* Vintage Striped Parachute Canopy */}
              <Path d="M12 64 Q70 -8 128 64 Z" fill="#F59E0B" stroke="#FFFFFF" strokeWidth="2.5" />
              <Path d="M40 64 Q70 2 100 64 Z" fill="#0EA5E9" />
              <Path d="M58 64 Q70 10 82 64 Z" fill="#FEF3C7" />
              {/* Parachute Lines */}
              <Line x1="18" y1="64" x2="64" y2="112" stroke="#E2E8F0" strokeWidth="1.5" />
              <Line x1="50" y1="64" x2="67" y2="112" stroke="#E2E8F0" strokeWidth="1.5" />
              <Line x1="90" y1="64" x2="73" y2="112" stroke="#E2E8F0" strokeWidth="1.5" />
              <Line x1="122" y1="64" x2="76" y2="112" stroke="#E2E8F0" strokeWidth="1.5" />
              {/* Little Traveler */}
              <Circle cx="70" cy="106" r="10" fill="#FDBA74" stroke="#0F172A" strokeWidth="1.6" />
              <Path d="M62 117 L78 117 L82 138 L58 138 Z" fill="#2563EB" />
              <Line x1="63" y1="138" x2="58" y2="152" stroke="#0F172A" strokeWidth="3.5" strokeLinecap="round" />
              <Line x1="77" y1="138" x2="82" y2="152" stroke="#0F172A" strokeWidth="3.5" strokeLinecap="round" />
              <Line x1="61" y1="122" x2="46" y2="110" stroke="#FDBA74" strokeWidth="3.2" strokeLinecap="round" />
              <Line x1="79" y1="122" x2="94" y2="110" stroke="#FDBA74" strokeWidth="3.2" strokeLinecap="round" />
            </Svg>
          </Animated.View>
        </Animated.View>

        {/* Phase 3 & 4: "Booking Confirmed" Sheet folding into Wallet Ticket */}
        <Animated.View
          style={[
            styles.bannerWrap,
            {
              opacity: Animated.multiply(bannerOpacity, ticketAlpha),
              transform: [{ translateY: ticketMoveY }, { scaleX: sheetScaleX }, { scale: ticketScale }],
            },
          ]}
        >
          <View
            style={[
              styles.ticketCard,
              {
                backgroundColor: isDark ? '#101A35' : '#FFFDF8',
                borderColor: '#10B981',
              },
            ]}
          >
            <View style={styles.confirmPill}>
              <Ionicons name="checkmark-circle" size={18} color="#FFF" />
              <Text style={styles.confirmPillText}>BOOKING CONFIRMED</Text>
            </View>
            <Text style={[styles.evTitle, { color: isDark ? '#F8FAFC' : '#0F172A' }]} numberOfLines={2}>
              {eventTitle}
            </Text>
            <Text style={{ fontSize: 13, color: isDark ? '#94A3B8' : '#475569', marginTop: 2 }}>{clubName}</Text>
            <View style={styles.ticketFoot}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Ionicons name={qrEnabled ? 'qr-code' : 'ticket'} size={18} color="#0284C7" />
                <Text style={{ fontWeight: '700', color: '#0284C7', fontSize: 12 }}>
                  {qrEnabled ? 'Signed QR Ticket Added to Wallet' : 'Boarding Pass Added to Wallet'}
                </Text>
              </View>
            </View>
          </View>
        </Animated.View>

        {/* Wallet Dock Indicator at bottom */}
        <View style={styles.walletDock}>
          <Ionicons name="wallet" size={22} color="#FBBF24" />
          <Text style={{ color: '#F8FAFC', fontWeight: '700', fontSize: 12 }}>Sliding into CampusLine Wallet...</Text>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  skipBtn: {
    position: 'absolute',
    top: 52,
    right: 22,
    zIndex: 20,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
  },
  skipText: { color: '#FFF', fontWeight: '700', fontSize: 13 },
  podWrap: { position: 'absolute', top: '16%', alignItems: 'center', justifyContent: 'center' },
  podDoor: { position: 'absolute', top: 24, left: 72, width: 66, height: 74 },
  doorPane: { flex: 1, borderRadius: 14, borderWidth: 2 },
  chuteWrap: { position: 'absolute', top: '26%', alignItems: 'center' },
  bannerWrap: {
    position: 'absolute',
    bottom: 120,
    width: '86%',
    maxWidth: 360,
  },
  ticketCard: {
    borderRadius: 22,
    padding: 20,
    borderWidth: 2,
    alignItems: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 18,
    elevation: 12,
  },
  confirmPill: {
    backgroundColor: '#059669',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
    marginBottom: 12,
  },
  confirmPillText: { color: '#FFF', fontWeight: '900', fontSize: 12, letterSpacing: 1 },
  evTitle: { fontSize: 19, fontWeight: '800', textAlign: 'center' },
  ticketFoot: {
    marginTop: 14,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: 'rgba(148,163,184,0.25)',
    width: '100%',
    alignItems: 'center',
  },
  walletDock: {
    position: 'absolute',
    bottom: 42,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(15, 23, 42, 0.78)',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 999,
  },
});
