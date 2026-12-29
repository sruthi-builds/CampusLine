import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Svg, { Circle, G, Line, Path, Rect } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';

interface Props {
  isDark: boolean;
  onClearFilters: () => void;
  hasActiveFilters: boolean;
}

/**
 * Front-facing monumental London Eye view revealed when no events match filters,
 * swinging smoothly from the edge-on perspective to a full frontal view of the wheel.
 */
export const FrontFerrisWheelArt: React.FC<Props> = ({ isDark, onClearFilters, hasActiveFilters }) => {
  const swingAnim = useRef(new Animated.Value(0)).current;
  const slowSpin = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.spring(swingAnim, {
      toValue: 1,
      friction: 7,
      tension: 50,
      useNativeDriver: true,
    }).start();

    const loop = Animated.loop(
      Animated.timing(slowSpin, {
        toValue: 1,
        duration: 42000,
        easing: Easing.linear,
        useNativeDriver: true,
      })
    );
    loop.start();
    return () => loop.stop();
  }, [swingAnim, slowSpin]);

  const scale = swingAnim.interpolate({ inputRange: [0, 1], outputRange: [0.78, 1] });
  const spinDeg = slowSpin.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] });

  const pods = Array.from({ length: 12 }, (_, i) => {
    const a = (i * Math.PI * 2) / 12;
    return { x: 140 + Math.cos(a) * 102, y: 132 + Math.sin(a) * 102 };
  });

  return (
    <Animated.View style={[styles.wrap, { opacity: swingAnim, transform: [{ scale }] }]}>
      <View style={styles.wheelBox}>
        {/* Support A-Frame Pylon */}
        <Svg width={280} height={290} viewBox="0 0 280 290" style={StyleSheet.absoluteFill}>
          <Line x1="140" y1="132" x2="82" y2="274" stroke={isDark ? '#64748B' : '#334155'} strokeWidth="6" strokeLinecap="round" />
          <Line x1="140" y1="132" x2="198" y2="274" stroke={isDark ? '#64748B' : '#334155'} strokeWidth="6" strokeLinecap="round" />
          <Rect x="64" y="270" width="152" height="10" rx="5" fill={isDark ? '#334155' : '#475569'} />
        </Svg>

        {/* Slowly rotating front rim & glass pods */}
        <Animated.View style={{ transform: [{ rotate: spinDeg }] }}>
          <Svg width={280} height={264} viewBox="0 0 280 264">
            {/* Outer Luminous Rim */}
            <Circle
              cx="140"
              cy="132"
              r="102"
              fill="none"
              stroke={isDark ? '#FBBF24' : '#0284C7'}
              strokeWidth="4.5"
            />
            <Circle
              cx="140"
              cy="132"
              r="88"
              fill="none"
              stroke={isDark ? '#38BDF8' : '#E0F2FE'}
              strokeWidth="2"
              strokeDasharray="6 6"
            />
            {pods.map((p, idx) => (
              <G key={idx}>
                <Line
                  x1="140"
                  y1="132"
                  x2={p.x}
                  y2={p.y}
                  stroke={isDark ? 'rgba(148,163,184,0.45)' : 'rgba(15,23,42,0.28)'}
                  strokeWidth="1.4"
                />
                <Circle
                  cx={p.x}
                  cy={p.y}
                  r="10"
                  fill={isDark ? '#1E293B' : '#FFFFFF'}
                  stroke={isDark ? '#FDE68A' : '#0284C7'}
                  strokeWidth="2.2"
                />
                <Circle cx={p.x} cy={p.y} r="4.5" fill={isDark ? '#38BDF8' : '#BAE6FD'} opacity="0.85" />
              </G>
            ))}
            <Circle cx="140" cy="132" r="14" fill={isDark ? '#FBBF24' : '#0F172A'} />
            <Circle cx="140" cy="132" r="6" fill="#FFFFFF" />
          </Svg>
        </Animated.View>
      </View>

      <View
        style={[
          styles.emptyCard,
          {
            backgroundColor: isDark ? 'rgba(15, 23, 48, 0.88)' : 'rgba(255, 253, 248, 0.92)',
            borderColor: isDark ? 'rgba(251,191,36,0.35)' : 'rgba(2,132,199,0.25)',
          },
        ]}
      >
        <Text style={[styles.title, { color: isDark ? '#F8FAFC' : '#0F172A' }]}>No event found</Text>
        <Text style={[styles.sub, { color: isDark ? '#94A3B8' : '#475569' }]}>
          The Ferris wheel turned full circle, and no pods matched your current filters.
        </Text>
        {hasActiveFilters && (
          <TouchableOpacity style={styles.clearBtn} onPress={onClearFilters}>
            <Ionicons name="refresh" size={16} color="#FFF" />
            <Text style={styles.clearBtnText}>Clear filters & spin again</Text>
          </TouchableOpacity>
        )}
      </View>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  wrap: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 },
  wheelBox: { width: 280, height: 290, alignItems: 'center', justifyContent: 'flex-start' },
  emptyCard: {
    marginTop: 8,
    borderRadius: 22,
    padding: 20,
    borderWidth: 1.5,
    alignItems: 'center',
    maxWidth: 340,
    width: '100%',
  },
  title: { fontSize: 20, fontWeight: '800', marginBottom: 6 },
  sub: { fontSize: 13, textAlign: 'center', lineHeight: 19, marginBottom: 14 },
  clearBtn: {
    backgroundColor: '#0284C7',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 999,
  },
  clearBtnText: { color: '#FFF', fontWeight: '800', fontSize: 13 },
});
