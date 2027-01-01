import React, { useEffect, useState } from 'react';
import {
  Platform,
  StyleProp,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  ViewStyle,
} from 'react-native';
import { BlurView } from 'expo-blur';

interface LiquidGlassCardProps {
  isDark: boolean;
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  intensity?: number;
  radius?: number;
  accentBorder?: string;
}

/**
 * Shared Apple-Inspired Liquid Glass Surface across iOS, Android, and Web:
 * - Native iOS/Android: Expo BlurView + frosted tint + 1px specular rim + soft inner highlight + drop shadow.
 * - Web: CSS backdrop-filter blur(22px) saturate(165%) with matching specular top rim & elevation.
 */
export const LiquidGlassCard: React.FC<LiquidGlassCardProps> = ({
  isDark,
  children,
  style,
  contentStyle,
  intensity = 42,
  radius = 24,
  accentBorder,
}) => {
  const bg = isDark ? 'rgba(11, 18, 42, 0.58)' : 'rgba(255, 252, 246, 0.72)';
  const rimColor = accentBorder || (isDark ? 'rgba(255, 255, 255, 0.22)' : 'rgba(255, 255, 255, 0.78)');
  const innerTopGlow = isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(255, 255, 255, 0.88)';

  const webGlassStyle =
    Platform.OS === 'web'
      ? ({
          backdropFilter: 'blur(22px) saturate(165%)',
          WebkitBackdropFilter: 'blur(22px) saturate(165%)',
        } as any)
      : null;

  return (
    <View
      style={[
        styles.cardOuter,
        {
          borderRadius: radius,
          borderColor: rimColor,
          backgroundColor: Platform.OS === 'web' ? bg : isDark ? 'rgba(10, 17, 38, 0.42)' : 'rgba(255, 252, 246, 0.56)',
        },
        webGlassStyle,
        style,
      ]}
    >
      {Platform.OS !== 'web' && (
        <BlurView
          pointerEvents="none"
          intensity={intensity}
          tint={isDark ? 'dark' : 'light'}
          style={[StyleSheet.absoluteFill, { borderRadius: radius }]}
        />
      )}
      {/* Specular top-edge inner glass highlight */}
      <View
        pointerEvents="none"
        style={[
          styles.innerSpecular,
          {
            borderTopLeftRadius: radius,
            borderTopRightRadius: radius,
            backgroundColor: innerTopGlow,
          },
        ]}
      />
      <View style={[styles.cardInner, contentStyle]}>{children}</View>
    </View>
  );
};

interface LiquidGlassPillProps {
  isDark: boolean;
  onPress?: () => void;
  active?: boolean;
  activeColor?: string;
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  accessibilityLabel?: string;
}

export const LiquidGlassPill: React.FC<LiquidGlassPillProps> = ({
  isDark,
  onPress,
  active = false,
  activeColor = '#0284C7',
  children,
  style,
  accessibilityLabel,
}) => {
  const webGlass =
    Platform.OS === 'web'
      ? ({
          backdropFilter: 'blur(18px) saturate(160%)',
          WebkitBackdropFilter: 'blur(18px) saturate(160%)',
        } as any)
      : null;

  const baseBg = active
    ? activeColor
    : isDark
    ? 'rgba(12, 20, 44, 0.62)'
    : 'rgba(255, 252, 246, 0.78)';
  const rim = active
    ? 'rgba(255,255,255,0.42)'
    : isDark
    ? 'rgba(255, 255, 255, 0.20)'
    : 'rgba(15, 23, 42, 0.14)';

  const inner = (
    <View style={[styles.pill, { backgroundColor: baseBg, borderColor: rim }, webGlass, style]}>
      {children}
    </View>
  );

  if (!onPress) return inner;
  return (
    <TouchableOpacity
      activeOpacity={0.82}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={{ minHeight: 38, justifyContent: 'center' }}
    >
      {inner}
    </TouchableOpacity>
  );
};

interface SplitFlapTextProps {
  text: string;
  maxChars?: number;
  accent?: string;
  size?: number;
}

const FLAP_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 ·-/:';

/**
 * Animated mechanical split-flap departure board display (used in Ticket Counter & Forum Departure Board).
 * Characters sequentially flip through mechanical flap steps into place cleanly.
 */
export const SplitFlapText: React.FC<SplitFlapTextProps> = ({
  text,
  maxChars = 48,
  accent = '#FDE68A',
  size = 12,
}) => {
  const cleanText = (text || '').trim().toUpperCase().slice(0, maxChars);
  const target = cleanText.length >= 6 ? cleanText : cleanText.padEnd(6, ' ');
  const [displayed, setDisplayed] = useState(target);

  useEffect(() => {
    let step = 0;
    const totalSteps = 8;
    const timer = setInterval(() => {
      step += 1;
      if (step >= totalSteps) {
        setDisplayed(target);
        clearInterval(timer);
        return;
      }
      const next = target
        .split('')
        .map((ch, idx) => {
          if (idx < Math.floor((step / totalSteps) * target.length) || ch === ' ') return ch;
          return FLAP_ALPHABET[(idx * 7 + step * 5) % FLAP_ALPHABET.length];
        })
        .join('');
      setDisplayed(next);
    }, 42);
    return () => clearInterval(timer);
  }, [target]);

  const words = displayed.split(' ').filter((w) => w.length > 0);

  return (
    <View style={styles.flapRow}>
      {words.map((word, wIdx) => (
        <View key={`w-${wIdx}`} style={styles.flapWord}>
          {word.split('').map((ch, cIdx) => (
            <View
              key={`${wIdx}-${cIdx}`}
              style={[styles.flapCell, { minWidth: Math.ceil(size * 0.96), height: Math.ceil(size * 1.55) }]}
            >
              <Text style={[styles.flapChar, { fontSize: size, color: accent }]}>{ch}</Text>
              <View style={styles.flapSplitLine} pointerEvents="none" />
            </View>
          ))}
        </View>
      ))}
    </View>
  );
};

const styles = StyleSheet.create({
  cardOuter: {
    borderWidth: 1.25,
    overflow: 'hidden',
    ...(Platform.OS === 'web'
      ? {
          shadowColor: '#020617',
          shadowOffset: { width: 0, height: 10 },
          shadowOpacity: 0.24,
          shadowRadius: 20,
        }
      : { elevation: 10 }),
  },
  innerSpecular: {
    position: 'absolute',
    top: 0,
    left: 12,
    right: 12,
    height: 1.2,
    zIndex: 2,
  },
  cardInner: {
    position: 'relative',
    zIndex: 3,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    borderRadius: 999,
    borderWidth: 1.15,
    paddingHorizontal: 13,
    paddingVertical: 8,
    minHeight: 38,
    ...(Platform.OS === 'web'
      ? {
          shadowColor: '#020617',
          shadowOffset: { width: 0, height: 4 },
          shadowOpacity: 0.16,
          shadowRadius: 10,
        }
      : { elevation: 4 }),
  },
  flapRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: 7,
    rowGap: 4,
    alignItems: 'center',
    maxWidth: '100%',
  },
  flapWord: {
    flexDirection: 'row',
    flexWrap: 'nowrap',
    gap: 2,
    alignItems: 'center',
  },
  flapCell: {
    backgroundColor: '#0B1020',
    borderRadius: 3,
    borderWidth: 0.8,
    borderColor: 'rgba(251, 191, 36, 0.34)',
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
    overflow: 'hidden',
  },
  flapChar: {
    fontWeight: '900',
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  flapSplitLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: '50%',
    height: 0.8,
    backgroundColor: 'rgba(0,0,0,0.65)',
  },
});
