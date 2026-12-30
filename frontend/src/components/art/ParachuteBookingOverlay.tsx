import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, Easing, Modal, Platform, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Scene3DViewport } from '../../graphics3d';
import { createParachuteSequenceController } from '../../graphics3d/scenes/ParachuteScene';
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
 * Phase 4: Full 3D Parachutist Booking Confirmation Sequence (~3.85s, with Skip).
 * CRITICAL: Strictly triggered ONLY after backend confirms registration & payment.
 * 1. Selected 3D London Eye capsule opens
 * 2. Rigged Blender 3D parachutist jumps & deploys 10-cell canopy with 12 connected lines
 * 3. Camera tracks descent over 3D Thames & London skyline to South Bank plaza
 * 4. Lands & folds Booking Confirmed ticket cleanly into the Wallet!
 */
export const ParachuteBookingOverlay: React.FC<Props> = ({
  visible,
  isDark,
  eventTitle,
  clubName,
  qrEnabled,
  onFinish,
}) => {
  const [phase, setPhase] = useState<'jump' | 'descend' | 'landed' | 'wallet'>('jump');
  const cardAnim = useRef(new Animated.Value(0)).current;
  const walletGlide = useRef(new Animated.Value(0)).current;
  const finishedRef = useRef(false);

  const safeFinish = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    onFinish();
  }, [onFinish]);

  useEffect(() => {
    if (!visible) return;
    finishedRef.current = false;
    setPhase('jump');
    cardAnim.setValue(0);
    walletGlide.setValue(0);

    // Safety fallback timer if device cannot sustain WebGL animation (allows 2s post-touchdown hold + fade)
    const fallbackTimer = setTimeout(() => safeFinish(), 6800);
    return () => clearTimeout(fallbackTimer);
  }, [visible, cardAnim, walletGlide, safeFinish]);

  useEffect(() => {
    if (phase === 'landed') {
      Animated.timing(cardAnim, {
        toValue: 1,
        duration: 360,
        easing: Easing.out(Easing.back(1.2)),
        useNativeDriver: true,
      }).start();
    } else if (phase === 'wallet') {
      Animated.timing(walletGlide, {
        toValue: 1,
        duration: 520,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true,
      }).start();
    }
  }, [phase, cardAnim, walletGlide]);

  const controllerFactory = useCallback(
    () =>
      createParachuteSequenceController({
        onPhaseChange: (p) => setPhase(p),
        onSequenceComplete: () => safeFinish(),
      }),
    [safeFinish]
  );

  if (!visible) return null;

  const cardTranslateY = walletGlide.interpolate({ inputRange: [0, 1], outputRange: [0, 220] });
  const cardScale = walletGlide.interpolate({ inputRange: [0, 1], outputRange: [1, 0.35] });
  const cardOpacity = Animated.multiply(
    cardAnim,
    walletGlide.interpolate({ inputRange: [0, 0.85, 1], outputRange: [1, 0.85, 0] })
  );

  const statusText =
    phase === 'jump'
      ? 'Capsule door opening...'
      : phase === 'descend'
      ? 'Parachute deployed — gliding over campus...'
      : phase === 'landed'
      ? 'Touchdown! Booking Confirmed'
      : 'Folding boarding pass into Wallet...';

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={safeFinish}>
      <View style={styles.root}>
        {/* Real 3D Parachutist Sequence across iOS, Android, and Web */}
        <Scene3DViewport
          sceneId="parachute_confirmation_3d"
          isDark={isDark}
          style={StyleSheet.absoluteFill}
          controllerFactory={controllerFactory}
          fallback={<CityRiverBackdrop isDark={isDark} />}
        />

        {/* Top Live Sequence Badge + Skip Button */}
        <View style={styles.topRow}>
          <View style={styles.phasePill}>
            <Ionicons name="airplane" size={14} color="#FDE68A" />
            <Text style={styles.phaseText}>{statusText}</Text>
          </View>
          <TouchableOpacity onPress={safeFinish} style={styles.skipBtn} accessibilityLabel="Skip booking animation">
            <Text style={styles.skipText}>Skip</Text>
            <Ionicons name="play-skip-forward" size={14} color="#FFF" />
          </TouchableOpacity>
        </View>

        {/* Booking Confirmed Frosted Ticket Overlay (Appears upon 3D touchdown & glides into Wallet) */}
        <Animated.View
          pointerEvents="none"
          style={[
            styles.confirmCard,
            {
              opacity: cardOpacity,
              transform: [{ translateY: cardTranslateY }, { scale: cardScale }],
            },
          ]}
        >
          <View style={styles.confirmHeader}>
            <Ionicons name="checkmark-circle" size={26} color="#10B981" />
            <Text style={styles.confirmKicker}>BOOKING CONFIRMED</Text>
          </View>
          <Text style={styles.confirmTitle} numberOfLines={2}>
            {eventTitle}
          </Text>
          <Text style={styles.confirmSub}>{clubName}</Text>
          <View style={styles.ticketFoot}>
            <Ionicons name={qrEnabled ? 'qr-code' : 'ticket'} size={16} color="#0284C7" />
            <Text style={styles.ticketFootText}>
              {qrEnabled ? 'Signed QR Ticket Added to Wallet' : 'Boarding Pass Added to Wallet'}
            </Text>
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#050816', justifyContent: 'flex-end', alignItems: 'center' },
  topRow: {
    position: 'absolute',
    top: Platform.OS === 'ios' ? 56 : 48,
    left: 16,
    right: 16,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    zIndex: 40,
  },
  phasePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(11, 19, 43, 0.78)',
    borderWidth: 1,
    borderColor: 'rgba(251, 191, 36, 0.45)',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
  },
  phaseText: { color: '#FEF3C7', fontSize: 12, fontWeight: '800' },
  skipBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(15, 23, 42, 0.78)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.28)',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
  },
  skipText: { color: '#FFFFFF', fontWeight: '800', fontSize: 12.5 },
  confirmCard: {
    marginBottom: 64,
    width: '86%',
    maxWidth: 360,
    backgroundColor: 'rgba(255, 253, 248, 0.96)',
    borderRadius: 24,
    padding: 20,
    borderWidth: 2,
    borderColor: '#F59E0B',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 22,
    elevation: 16,
    zIndex: 35,
  },
  confirmHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 },
  confirmKicker: { fontSize: 12, fontWeight: '900', letterSpacing: 1.2, color: '#059669' },
  confirmTitle: { fontSize: 19, fontWeight: '900', color: '#0F172A' },
  confirmSub: { fontSize: 13, fontWeight: '700', color: '#475569', marginTop: 2 },
  ticketFoot: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 12,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: 'rgba(15,23,42,0.12)',
  },
  ticketFootText: { fontSize: 12.5, fontWeight: '800', color: '#0369A1' },
});
