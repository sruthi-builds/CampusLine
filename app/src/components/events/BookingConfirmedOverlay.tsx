import React, { useEffect, useRef } from 'react';
import { Animated, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/context/ThemeContext';

interface BookingConfirmedOverlayProps {
  visible: boolean;
  eventTitle: string;
  onDone: () => void;
}

/**
 * 3.2s skippable booking confirmation animation.
 * MUST ONLY be mounted/visible after server-verified confirmation & payment!
 * Sequence: Pod opens -> parachuting character lands -> Booking Confirmed -> ticket folds to Wallet.
 */
export function BookingConfirmedOverlay({ visible, eventTitle, onDone }: BookingConfirmedOverlayProps) {
  const { palette, resolved } = useTheme();
  const insets = useSafeAreaInsets();
  const isDark = resolved === 'dark';
  const useNative = Platform.OS !== 'web';

  const drop = useRef(new Animated.Value(0)).current;
  const fold = useRef(new Animated.Value(0)).current;
  const finished = useRef(false);

  useEffect(() => {
    if (!visible) {
      finished.current = false;
      drop.setValue(0);
      fold.setValue(0);
      return;
    }
    finished.current = false;
    drop.setValue(0);
    fold.setValue(0);
    Animated.sequence([
      Animated.timing(drop, { toValue: 1, duration: 1600, useNativeDriver: useNative }),
      Animated.timing(fold, { toValue: 1, duration: 1300, useNativeDriver: useNative }),
    ]).start();
    const timer = setTimeout(() => {
      if (!finished.current) {
        finished.current = true;
        onDone();
      }
    }, 3200);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  if (!visible) return null;

  const chuteY = drop.interpolate({ inputRange: [0, 1], outputRange: [-90, 18] });
  const sway = drop.interpolate({ inputRange: [0, 0.35, 0.7, 1], outputRange: ['-12deg', '12deg', '-6deg', '0deg'] });
  const ticketScale = fold.interpolate({ inputRange: [0, 0.6, 1], outputRange: [1, 0.92, 0.2] });
  const ticketY = fold.interpolate({ inputRange: [0, 1], outputRange: [0, 150] });

  const skip = () => {
    if (finished.current) return;
    finished.current = true;
    onDone();
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={skip}>
      <View style={[styles.backdrop, { backgroundColor: isDark ? 'rgba(4,12,24,0.9)' : 'rgba(15,34,51,0.72)' }]}>
        <Pressable onPress={skip} style={[styles.skipBtn, { top: Math.max(insets.top + 12, 24), backgroundColor: palette.surface, borderColor: palette.border }]}>
          <Text style={{ color: palette.text, fontWeight: '800', fontSize: 13 }}>Skip →</Text>
        </Pressable>

        <Animated.View style={[styles.chuteWrap, { transform: [{ translateY: chuteY }, { rotate: sway }] }]}>
          <View style={[styles.canopy, { backgroundColor: palette.accent }]} />
          <View style={styles.cords} />
          <View style={[styles.traveler, { backgroundColor: palette.primary }]} />
        </Animated.View>

        <Animated.View style={[styles.ticketCard, { backgroundColor: palette.surface, borderColor: palette.success, transform: [{ translateY: ticketY }, { scale: ticketScale }] }]}>
          <Text style={{ color: palette.success, fontWeight: '900', fontSize: 12, letterSpacing: 1.2 }}>
            ✓ BOOKING CONFIRMED
          </Text>
          <Text style={{ color: palette.text, fontWeight: '800', fontSize: 18, textAlign: 'center' }}>
            {eventTitle}
          </Text>
          <Text style={{ color: palette.textMuted, fontSize: 12.5 }}>
            Folding ticket into your Wallet…
          </Text>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
  skipBtn: { position: 'absolute', right: 20, paddingHorizontal: 16, paddingVertical: 8, borderRadius: 999, borderWidth: 1 },
  chuteWrap: { alignItems: 'center', marginBottom: 22 },
  canopy: { width: 82, height: 42, borderTopLeftRadius: 42, borderTopRightRadius: 42 },
  cords: { width: 44, height: 22, borderLeftWidth: 1.5, borderRightWidth: 1.5, borderColor: '#E2E8F0' },
  traveler: { width: 22, height: 28, borderRadius: 8 },
  ticketCard: { borderWidth: 2, borderRadius: 16, padding: 20, alignItems: 'center', gap: 6, width: '100%', maxWidth: 320 },
});
