import React, { useEffect, useRef, useState } from 'react';
import {
  Animated,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '@/context/ThemeContext';
import type { ClubSummary } from '@/types/clubs';
import { isValidHexColor } from './formatters';
import { type ClubJoiningMode, getClubActionLabel } from './TicketBunch';
import { AttendantPose, TicketCounterLady } from './TicketCounterLady';

interface TicketHandoverOverlayProps {
  club: ClubSummary | null;
  isFaculty: boolean;
  joiningMode?: ClubJoiningMode;
  onComplete: (club: ClubSummary) => void;
  onCancel?: () => void;
}

/**
 * Interactive ~1.0s ticket-tearing & handover sequence when a user selects a club bunch.
 *
 * Phases:
 *  - 0–280ms:  Attendant reaches down & lifts ticket from the selected club bunch
 *  - 280–620ms: Stub tears off along dashed perforation seam and recoils back onto the counter
 *  - 620–1020ms: Attendant hands the torn ticket forward toward the viewer, then navigates
 *
 * Includes a Skip button (and tap-anywhere-to-skip) so users are never delayed.
 */
export function TicketHandoverOverlay({
  club,
  isFaculty,
  joiningMode = 'application',
  onComplete,
  onCancel,
}: TicketHandoverOverlayProps) {
  const { palette, resolved } = useTheme();
  const insets = useSafeAreaInsets();
  const isDark = resolved === 'dark';
  const useNative = Platform.OS !== 'web';

  const [pose, setPose] = useState<AttendantPose>('idle');
  const [phaseLabel, setPhaseLabel] = useState('Reaching for your ticket…');

  const liftAnim = useRef(new Animated.Value(0)).current;
  const tearAnim = useRef(new Animated.Value(0)).current;
  const handOverAnim = useRef(new Animated.Value(0)).current;
  const finishedRef = useRef(false);
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([]);

  const clearTimers = () => {
    for (const t of timersRef.current) clearTimeout(t);
    timersRef.current = [];
  };

  const finishNow = (targetClub: ClubSummary) => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    clearTimers();
    onComplete(targetClub);
  };

  const cancelNow = (targetClub: ClubSummary) => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    clearTimers();
    if (onCancel) {
      onCancel();
    } else {
      onComplete(targetClub);
    }
  };

  useEffect(() => {
    if (!club) {
      finishedRef.current = false;
      clearTimers();
      setPose('idle');
      liftAnim.setValue(0);
      tearAnim.setValue(0);
      handOverAnim.setValue(0);
      return;
    }

    finishedRef.current = false;
    liftAnim.setValue(0);
    tearAnim.setValue(0);
    handOverAnim.setValue(0);

    // Phase 1 (0–280ms): Reach & pick
    setPose('reaching');
    setPhaseLabel('Pulling from the ticket bunch…');
    Animated.timing(liftAnim, {
      toValue: 1,
      duration: 280,
      useNativeDriver: useNative,
    }).start();

    // Phase 2 (280–620ms): Tear along perforation
    timersRef.current.push(
      setTimeout(() => {
        if (finishedRef.current) return;
        setPose('tearing');
        setPhaseLabel('Tearing your ticket…');
        Animated.timing(tearAnim, {
          toValue: 1,
          duration: 320,
          useNativeDriver: useNative,
        }).start();
      }, 280)
    );

    // Phase 3 (620–1020ms): Hand over toward the viewer
    timersRef.current.push(
      setTimeout(() => {
        if (finishedRef.current) return;
        setPose('handing');
        setPhaseLabel('Here is your ticket!');
        Animated.timing(handOverAnim, {
          toValue: 1,
          duration: 360,
          useNativeDriver: useNative,
        }).start();
      }, 600)
    );

    // Auto-complete at ~1.02s
    timersRef.current.push(
      setTimeout(() => {
        finishNow(club);
      }, 1020)
    );

    return () => {
      clearTimers();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [club?.id]);

  if (!club) return null;

  const accent = isValidHexColor(club.ticket_color) ? club.ticket_color : palette.primary;
  const actionLabel = getClubActionLabel(club, isFaculty, joiningMode);

  const ticketTranslateY = Animated.add(
    liftAnim.interpolate({ inputRange: [0, 1], outputRange: [30, -6] }),
    handOverAnim.interpolate({ inputRange: [0, 1], outputRange: [0, 44] })
  );
  const ticketScale = Animated.add(
    liftAnim.interpolate({ inputRange: [0, 1], outputRange: [0.84, 0.96] }),
    handOverAnim.interpolate({ inputRange: [0, 1], outputRange: [0, 0.14] })
  );
  const ticketRotate = tearAnim.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: ['0deg', '-3deg', '-1deg'],
  });

  const stubTranslateX = tearAnim.interpolate({ inputRange: [0, 1], outputRange: [0, 26] });
  const stubTranslateY = tearAnim.interpolate({ inputRange: [0, 1], outputRange: [0, 28] });
  const stubRotate = tearAnim.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '22deg'] });
  const stubOpacity = tearAnim.interpolate({ inputRange: [0, 0.7, 1], outputRange: [1, 0.7, 0] });

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => cancelNow(club)}>
      <Pressable
        style={[
          styles.backdrop,
          { backgroundColor: isDark ? 'rgba(4, 10, 18, 0.86)' : 'rgba(15, 34, 51, 0.68)' },
        ]}
        onPress={() => finishNow(club)}
      >
        {/* Always-accessible Skip button */}
        <Pressable
          onPress={() => finishNow(club)}
          accessibilityRole="button"
          accessibilityLabel="Skip ticket animation"
          style={[
            styles.skipBtn,
            {
              top: Math.max(insets.top + 12, 24),
              backgroundColor: palette.surface,
              borderColor: palette.border,
            },
          ]}
        >
          <Text style={[styles.skipText, { color: palette.text }]}>Skip →</Text>
        </Pressable>

        {/* Mini counter handover stage */}
        <View style={styles.stage} pointerEvents="none">
          <TicketCounterLady pose={pose} accentColor={accent} />

          {/* Timber counter lip */}
          <View
            style={[
              styles.counterLip,
              {
                backgroundColor: isDark ? '#5C3A21' : '#8C5A34',
                borderColor: isDark ? '#8B5A32' : '#B57B4C',
              },
            ]}
          />

          {/* Ticket being torn & handed forward */}
          <Animated.View
            style={[
              styles.ticketHandWrap,
              {
                transform: [
                  { translateY: ticketTranslateY },
                  { scale: ticketScale },
                  { rotate: ticketRotate },
                ],
              },
            ]}
          >
            {/* Main ticket body */}
            <View
              style={[
                styles.mainTicket,
                { backgroundColor: palette.surface, borderColor: accent },
              ]}
            >
              <View style={[styles.rail, { backgroundColor: accent }]} />
              <View style={styles.body}>
                <Text style={[styles.eyebrow, { color: accent }]}>
                  {club.category.toUpperCase()} · {club.slug.slice(0, 8).toUpperCase()}
                </Text>
                <Text style={[styles.clubName, { color: palette.text }]} numberOfLines={2}>
                  {club.name}
                </Text>
                <Text style={[styles.tagline, { color: palette.textMuted }]} numberOfLines={2}>
                  {club.short_tagline || 'Admit one · CampusLine Clubs Counter'}
                </Text>
                <View style={styles.stampRow}>
                  <View
                    style={[
                      styles.stamp,
                      { borderColor: club.is_active ? accent : palette.danger },
                    ]}
                  >
                    <Text
                      style={{
                        color: club.is_active ? accent : palette.danger,
                        fontSize: 12,
                        fontWeight: '900',
                        letterSpacing: 1.2,
                      }}
                    >
                      {actionLabel}
                    </Text>
                  </View>
                  <Text style={[styles.counts, { color: palette.textMuted }]}>
                    {club.member_count}m · {club.follower_count}f
                  </Text>
                </View>
              </View>
            </View>

            {/* Separating right stub */}
            <Animated.View
              style={[
                styles.tornStub,
                {
                  backgroundColor: `${accent}26`,
                  borderColor: accent,
                  opacity: stubOpacity,
                  transform: [
                    { translateX: stubTranslateX },
                    { translateY: stubTranslateY },
                    { rotate: stubRotate },
                  ],
                },
              ]}
            >
              <Text style={[styles.stubText, { color: accent }]}>STUB</Text>
              <Text style={[styles.stubSmall, { color: palette.textMuted }]}>KEPT</Text>
            </Animated.View>
          </Animated.View>

          <Text style={styles.statusCaption}>{phaseLabel}</Text>
        </View>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  skipBtn: {
    position: 'absolute',
    right: 20,
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 999,
    borderWidth: 1,
    zIndex: 20,
  },
  skipText: {
    fontSize: 13,
    fontWeight: '800',
  },
  stage: {
    width: '100%',
    maxWidth: 360,
    alignItems: 'center',
  },
  counterLip: {
    width: '100%',
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    marginTop: -6,
    zIndex: 6,
  },
  ticketHandWrap: {
    flexDirection: 'row',
    alignItems: 'stretch',
    marginTop: -12,
    zIndex: 10,
    width: '96%',
    maxWidth: 340,
  },
  mainTicket: {
    flex: 1,
    flexDirection: 'row',
    borderRadius: 14,
    borderWidth: 2,
    overflow: 'hidden',
    elevation: 8,
    shadowColor: '#000',
    shadowOpacity: 0.28,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
  },
  rail: { width: 10 },
  body: {
    flex: 1,
    padding: 14,
    gap: 5,
  },
  eyebrow: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  clubName: {
    fontSize: 18,
    fontWeight: '900',
    letterSpacing: -0.3,
  },
  tagline: {
    fontSize: 12,
    lineHeight: 16,
  },
  stampRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
  },
  stamp: {
    borderWidth: 2,
    borderRadius: 6,
    paddingHorizontal: 9,
    paddingVertical: 2,
    transform: [{ rotate: '-3deg' }],
  },
  counts: {
    fontSize: 11,
    fontWeight: '700',
  },
  tornStub: {
    width: 58,
    borderTopRightRadius: 14,
    borderBottomRightRadius: 14,
    borderWidth: 2,
    borderLeftWidth: 1.5,
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  stubText: {
    fontSize: 11,
    fontWeight: '900',
    letterSpacing: 0.8,
  },
  stubSmall: {
    fontSize: 9,
    fontWeight: '700',
  },
  statusCaption: {
    marginTop: 58,
    color: '#F8FAFC',
    fontSize: 13.5,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
});
