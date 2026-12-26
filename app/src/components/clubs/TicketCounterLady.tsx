import React, { useEffect, useRef } from 'react';
import { Animated, Platform, StyleSheet, View } from 'react-native';
import { useTheme } from '@/context/ThemeContext';

export type AttendantPose = 'idle' | 'reaching' | 'tearing' | 'handing';

interface TicketCounterLadyProps {
  pose?: AttendantPose;
  accentColor?: string;
}

/**
 * Original stylized illustration of the CampusLine ticket-counter attendant.
 * Built entirely from layered React Native shapes + Animated transforms (zero stock photos,
 * zero video, zero extra native dependencies) so it works identically on Android, iOS, and web.
 */
export function TicketCounterLady({ pose = 'idle', accentColor }: TicketCounterLadyProps) {
  const { palette, resolved } = useTheme();
  const isDark = resolved === 'dark';

  const breath = useRef(new Animated.Value(0)).current;
  const blink = useRef(new Animated.Value(1)).current;
  const poseAnim = useRef(new Animated.Value(0)).current;

  const useNative = Platform.OS !== 'web';

  // Gentle idle breathing loop.
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(breath, { toValue: 1, duration: 2200, useNativeDriver: useNative }),
        Animated.timing(breath, { toValue: 0, duration: 2200, useNativeDriver: useNative }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [breath, useNative]);

  // Occasional natural eye blink.
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleBlink = () => {
      if (!active) return;
      timer = setTimeout(() => {
        if (!active) return;
        Animated.sequence([
          Animated.timing(blink, { toValue: 0.12, duration: 90, useNativeDriver: useNative }),
          Animated.timing(blink, { toValue: 1, duration: 110, useNativeDriver: useNative }),
        ]).start(() => scheduleBlink());
      }, 3200 + Math.random() * 2000);
    };
    scheduleBlink();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [blink, useNative]);

  // Expressive reach -> tear -> handover motion.
  useEffect(() => {
    const target = pose === 'idle' ? 0 : pose === 'reaching' ? 1 : pose === 'tearing' ? 2 : 3;
    Animated.timing(poseAnim, {
      toValue: target,
      duration: pose === 'idle' ? 200 : 220,
      useNativeDriver: useNative,
    }).start();
  }, [pose, poseAnim, useNative]);

  const bodyTranslateY = breath.interpolate({ inputRange: [0, 1], outputRange: [0, -2.5] });
  const headTilt = poseAnim.interpolate({
    inputRange: [0, 1, 2, 3],
    outputRange: ['0deg', '-3deg', '2deg', '0deg'],
  });
  const torsoLeanY = poseAnim.interpolate({
    inputRange: [0, 1, 2, 3],
    outputRange: [0, 4, 2, 6],
  });
  const rightArmRotate = poseAnim.interpolate({
    inputRange: [0, 1, 2, 3],
    outputRange: ['8deg', '-22deg', '-34deg', '-14deg'],
  });
  const rightArmY = poseAnim.interpolate({
    inputRange: [0, 1, 2, 3],
    outputRange: [0, 8, -4, 14],
  });
  const leftArmRotate = poseAnim.interpolate({
    inputRange: [0, 1, 2, 3],
    outputRange: ['-8deg', '12deg', '24deg', '10deg'],
  });
  const leftArmY = poseAnim.interpolate({
    inputRange: [0, 1, 2, 3],
    outputRange: [0, 6, -2, 12],
  });

  // Character palette tuned for warmth and contrast in both Day & Night themes.
  const skin = isDark ? '#D9A787' : '#E2B190';
  const skinShadow = isDark ? '#C08D6E' : '#C99675';
  const hair = '#261C1B';
  const hairHighlight = '#443330';
  const jacket = isDark ? '#1A4B63' : '#0F5C75';
  const jacketDark = isDark ? '#113344' : '#0A4356';
  const scarf = accentColor || palette.accent;
  const brass = isDark ? '#F5B85A' : '#D4942A';

  return (
    <View style={styles.container} pointerEvents="none">
      <Animated.View
        style={[
          styles.figure,
          { transform: [{ translateY: bodyTranslateY }, { translateY: torsoLeanY }] },
        ]}
      >
        {/* Back Hair Bun */}
        <View style={[styles.hairBun, { backgroundColor: hair }]} />

        {/* Head Assembly */}
        <Animated.View style={[styles.headWrap, { transform: [{ rotate: headTilt }] }]}>
          {/* Hair sides */}
          <View style={[styles.hairBack, { backgroundColor: hair }]} />
          {/* Neck */}
          <View style={[styles.neck, { backgroundColor: skinShadow }]} />
          {/* Ears */}
          <View style={[styles.ear, styles.earLeft, { backgroundColor: skinShadow }]} />
          <View style={[styles.ear, styles.earRight, { backgroundColor: skinShadow }]} />
          {/* Face */}
          <View style={[styles.face, { backgroundColor: skin }]}>
            {/* Hair bangs */}
            <View style={[styles.bangLeft, { backgroundColor: hair }]} />
            <View style={[styles.bangRight, { backgroundColor: hairHighlight }]} />

            {/* Eyebrows */}
            <View style={[styles.brow, styles.browLeft, { backgroundColor: hair }]} />
            <View style={[styles.brow, styles.browRight, { backgroundColor: hair }]} />

            {/* Blinking eyes */}
            <Animated.View style={[styles.eye, styles.eyeLeft, { transform: [{ scaleY: blink }] }]}>
              <View style={styles.eyeSpark} />
            </Animated.View>
            <Animated.View style={[styles.eye, styles.eyeRight, { transform: [{ scaleY: blink }] }]}>
              <View style={styles.eyeSpark} />
            </Animated.View>

            {/* Rosy cheeks */}
            <View style={[styles.cheek, styles.cheekLeft]} />
            <View style={[styles.cheek, styles.cheekRight]} />

            {/* Nose */}
            <View style={[styles.nose, { backgroundColor: skinShadow }]} />

            {/* Warm smile */}
            <View style={styles.smile} />
          </View>

          {/* Vintage Station Attendant Visored Cap */}
          <View style={[styles.capCrown, { backgroundColor: jacketDark, borderColor: brass }]}>
            <View style={[styles.capBadge, { backgroundColor: brass }]} />
          </View>
          <View style={[styles.capBand, { backgroundColor: scarf }]} />
          <View style={[styles.capVisor, { backgroundColor: '#142029' }]} />
        </Animated.View>

        {/* Torso / Uniform Jacket */}
        <View style={[styles.torso, { backgroundColor: jacket, borderColor: jacketDark }]}>
          {/* Shoulder epaulettes */}
          <View style={[styles.epaulette, styles.epLeft, { backgroundColor: brass }]} />
          <View style={[styles.epaulette, styles.epRight, { backgroundColor: brass }]} />

          {/* Crisp white shirt V-neck */}
          <View style={styles.shirtCollar} />

          {/* Neckerchief / Scarf */}
          <View style={[styles.scarfKnot, { backgroundColor: scarf }]} />
          <View style={[styles.scarfTail, { backgroundColor: scarf }]} />

          {/* Lapels */}
          <View style={[styles.lapel, styles.lapelLeft, { backgroundColor: jacketDark }]} />
          <View style={[styles.lapel, styles.lapelRight, { backgroundColor: jacketDark }]} />

          {/* Brass uniform buttons */}
          <View style={[styles.button, { top: 36, backgroundColor: brass }]} />
          <View style={[styles.button, { top: 49, backgroundColor: brass }]} />

          {/* Tiny name tag */}
          <View style={[styles.nameTag, { borderColor: brass }]} />
        </View>

        {/* Left articulated arm + hand */}
        <Animated.View
          style={[
            styles.arm,
            styles.armLeft,
            {
              backgroundColor: jacketDark,
              transform: [{ translateY: leftArmY }, { rotate: leftArmRotate }],
            },
          ]}
        >
          <View style={[styles.cuff, { backgroundColor: brass }]} />
          <View style={[styles.hand, { backgroundColor: skin }]} />
        </Animated.View>

        {/* Right articulated arm + hand */}
        <Animated.View
          style={[
            styles.arm,
            styles.armRight,
            {
              backgroundColor: jacketDark,
              transform: [{ translateY: rightArmY }, { rotate: rightArmRotate }],
            },
          ]}
        >
          <View style={[styles.cuff, { backgroundColor: brass }]} />
          <View style={[styles.hand, { backgroundColor: skin }]} />
        </Animated.View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: 'center',
    justifyContent: 'flex-end',
    height: 158,
    width: 170,
  },
  figure: {
    alignItems: 'center',
    width: 150,
    height: 152,
    position: 'relative',
  },
  hairBun: {
    position: 'absolute',
    top: 2,
    width: 30,
    height: 26,
    borderRadius: 15,
    right: 36,
  },
  headWrap: {
    position: 'absolute',
    top: 8,
    width: 84,
    height: 82,
    alignItems: 'center',
    zIndex: 4,
  },
  hairBack: {
    position: 'absolute',
    top: 16,
    width: 66,
    height: 56,
    borderRadius: 28,
  },
  neck: {
    position: 'absolute',
    bottom: 2,
    width: 20,
    height: 18,
    borderRadius: 6,
  },
  ear: {
    position: 'absolute',
    top: 38,
    width: 11,
    height: 15,
    borderRadius: 6,
  },
  earLeft: { left: 10 },
  earRight: { right: 10 },
  face: {
    position: 'absolute',
    top: 18,
    width: 54,
    height: 52,
    borderRadius: 26,
    overflow: 'hidden',
  },
  bangLeft: {
    position: 'absolute',
    top: -4,
    left: -6,
    width: 38,
    height: 22,
    borderBottomRightRadius: 18,
    transform: [{ rotate: '-10deg' }],
  },
  bangRight: {
    position: 'absolute',
    top: -4,
    right: -6,
    width: 34,
    height: 20,
    borderBottomLeftRadius: 18,
    transform: [{ rotate: '12deg' }],
  },
  brow: {
    position: 'absolute',
    top: 20,
    width: 10,
    height: 2.2,
    borderRadius: 2,
  },
  browLeft: { left: 11, transform: [{ rotate: '-6deg' }] },
  browRight: { right: 11, transform: [{ rotate: '6deg' }] },
  eye: {
    position: 'absolute',
    top: 25,
    width: 6.5,
    height: 7.5,
    borderRadius: 4,
    backgroundColor: '#1E1A18',
    alignItems: 'flex-end',
    paddingTop: 1,
    paddingRight: 1,
  },
  eyeLeft: { left: 13 },
  eyeRight: { right: 13 },
  eyeSpark: {
    width: 2,
    height: 2,
    borderRadius: 1,
    backgroundColor: '#FFFFFF',
  },
  cheek: {
    position: 'absolute',
    top: 33,
    width: 9,
    height: 5,
    borderRadius: 4,
    backgroundColor: 'rgba(229, 115, 115, 0.38)',
  },
  cheekLeft: { left: 7 },
  cheekRight: { right: 7 },
  nose: {
    position: 'absolute',
    top: 30,
    left: 25,
    width: 4,
    height: 5,
    borderRadius: 3,
    opacity: 0.55,
  },
  smile: {
    position: 'absolute',
    bottom: 9,
    left: 19,
    width: 16,
    height: 8,
    borderBottomWidth: 2.4,
    borderColor: '#7A352E',
    borderBottomLeftRadius: 10,
    borderBottomRightRadius: 10,
  },
  capCrown: {
    position: 'absolute',
    top: 2,
    width: 58,
    height: 18,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderBottomLeftRadius: 4,
    borderBottomRightRadius: 4,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  capBadge: {
    width: 10,
    height: 8,
    borderRadius: 3,
  },
  capBand: {
    position: 'absolute',
    top: 16,
    width: 58,
    height: 4.5,
    borderRadius: 2,
  },
  capVisor: {
    position: 'absolute',
    top: 19,
    width: 64,
    height: 6.5,
    borderBottomLeftRadius: 14,
    borderBottomRightRadius: 14,
  },
  torso: {
    position: 'absolute',
    bottom: -4,
    width: 94,
    height: 76,
    borderTopLeftRadius: 30,
    borderTopRightRadius: 30,
    borderWidth: 1,
    alignItems: 'center',
    overflow: 'hidden',
    zIndex: 2,
  },
  epaulette: {
    position: 'absolute',
    top: 2,
    width: 18,
    height: 5,
    borderRadius: 3,
  },
  epLeft: { left: 10, transform: [{ rotate: '-18deg' }] },
  epRight: { right: 10, transform: [{ rotate: '18deg' }] },
  shirtCollar: {
    position: 'absolute',
    top: -4,
    width: 30,
    height: 28,
    backgroundColor: '#F5F7FA',
    transform: [{ rotate: '45deg' }],
  },
  scarfKnot: {
    position: 'absolute',
    top: 12,
    width: 14,
    height: 10,
    borderRadius: 5,
    zIndex: 3,
  },
  scarfTail: {
    position: 'absolute',
    top: 18,
    width: 12,
    height: 22,
    borderBottomLeftRadius: 6,
    borderBottomRightRadius: 6,
    transform: [{ rotate: '12deg' }],
    left: 44,
    zIndex: 2,
  },
  lapel: {
    position: 'absolute',
    top: 6,
    width: 14,
    height: 36,
  },
  lapelLeft: { left: 26, transform: [{ rotate: '-20deg' }] },
  lapelRight: { right: 26, transform: [{ rotate: '20deg' }] },
  button: {
    position: 'absolute',
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  nameTag: {
    position: 'absolute',
    top: 32,
    right: 12,
    width: 18,
    height: 8,
    backgroundColor: '#F8FAFC',
    borderRadius: 2,
    borderWidth: 1,
  },
  arm: {
    position: 'absolute',
    bottom: 2,
    width: 24,
    height: 54,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'flex-end',
    zIndex: 5,
  },
  armLeft: { left: 16 },
  armRight: { right: 16 },
  cuff: {
    position: 'absolute',
    bottom: 12,
    width: 24,
    height: 4,
  },
  hand: {
    width: 18,
    height: 16,
    borderRadius: 8,
    marginBottom: -4,
  },
});
