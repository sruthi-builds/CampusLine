import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Svg, { Circle, G, Line, Path, Rect } from 'react-native-svg';

interface HeaderProps {
  isDark: boolean;
  tearingClubName: string | null;
  tearingColor: string;
  onSkipTear: () => void;
}

/**
 * Section 12.3: Illustrated Grand Station Ticket Counter with the Ticket Counter Lady
 * who reaches out and tears off a perforated ticket stub (~1s, skippable) when a club is picked.
 */
export const TicketCounterHeader: React.FC<HeaderProps> = ({
  isDark,
  tearingClubName,
  tearingColor,
  onSkipTear,
}) => {
  const handProgress = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!tearingClubName) {
      handProgress.setValue(0);
      return;
    }
    handProgress.setValue(0);
    Animated.timing(handProgress, {
      toValue: 1,
      duration: 950,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [tearingClubName, handProgress]);

  const ticketSlideY = handProgress.interpolate({ inputRange: [0, 0.45, 1], outputRange: [-12, 8, 42] });
  const ticketRotate = handProgress.interpolate({ inputRange: [0, 0.5, 1], outputRange: ['-10deg', '4deg', '0deg'] });
  const ticketScale = handProgress.interpolate({ inputRange: [0, 1], outputRange: [0.65, 1.05] });

  return (
    <View style={[styles.wrap, { backgroundColor: isDark ? '#0D1530' : '#D9C5A7' }]}>
      <Svg width="100%" height={172} viewBox="0 0 400 164" preserveAspectRatio="xMidYMid meet">
        {/* Arched Station Booth Wall */}
        <Rect x="0" y="0" width="400" height="164" fill={isDark ? '#0D1530' : '#D9C5A7'} />
        <Path
          d="M92 136 L92 54 Q200 -2 308 54 L308 136 Z"
          fill={isDark ? '#1B2A52' : '#FFF7E8'}
          stroke={isDark ? '#F59E0B' : '#92400E'}
          strokeWidth="4"
        />

        {/* Illustrated Ticket Counter Lady */}
        <G transform="translate(0, 10)">
          {/* Hair bun & hair */}
          <Circle cx="200" cy="48" r="22" fill="#1E1B4B" />
          <Circle cx="218" cy="36" r="9" fill="#1E1B4B" />
          {/* Station Attendant Cap */}
          <Path d="M180 38 Q200 22 220 38 Z" fill="#1D4ED8" />
          <Rect x="178" y="37" width="44" height="5" rx="2.5" fill="#FBBF24" />
          {/* Face */}
          <Circle cx="200" cy="57" r="16" fill="#FDBA74" />
          {/* Smiling eyes & cheerful smile */}
          <Circle cx="194" cy="55" r="2" fill="#0F172A" />
          <Circle cx="206" cy="55" r="2" fill="#0F172A" />
          <Path d="M194 63 Q200 68 206 63" stroke="#9A3412" strokeWidth="2" fill="none" strokeLinecap="round" />
          {/* Uniform Jacket with Brass Buttons */}
          <Path d="M168 122 Q174 82 200 82 Q226 82 232 122 Z" fill="#1E3A8A" />
          <Path d="M192 82 L200 96 L208 82 Z" fill="#FFFBEB" />
          <Circle cx="196" cy="102" r="2.2" fill="#FBBF24" />
          <Circle cx="204" cy="102" r="2.2" fill="#FBBF24" />
          <Circle cx="196" cy="112" r="2.2" fill="#FBBF24" />
          <Circle cx="204" cy="112" r="2.2" fill="#FBBF24" />
        </G>

        {/* Brass Ticket Booth Grille Bars */}
        {[125, 148, 252, 275].map((gx) => (
          <Line key={gx} x1={gx} y1="36" x2={gx} y2="122" stroke="#D97706" strokeWidth="2.5" opacity="0.72" />
        ))}
        {/* Pass-through arch opening */}
        <Path
          d="M160 124 Q200 98 240 124"
          fill="none"
          stroke="#D97706"
          strokeWidth="3"
        />

        {/* Brass Signboard */}
        <Rect x="122" y="6" width="156" height="22" rx="6" fill="#0F172A" stroke="#F59E0B" strokeWidth="1.5" />
        {/* Walnut Counter Table Ledge */}
        <Rect x="0" y="134" width="400" height="30" fill={isDark ? '#451A03' : '#78350F'} />
        <Rect x="0" y="134" width="400" height="4" fill="#F59E0B" opacity="0.7" />
      </Svg>

      <Text style={styles.signText}>CLUB TICKET COUNTER</Text>

      {/* Animated Torn Ticket Stub handed across the counter! */}
      {tearingClubName ? (
        <Animated.View
          style={[
            styles.tornTicket,
            {
              backgroundColor: tearingColor,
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
  wrap: { width: '100%', height: 174, overflow: 'visible', zIndex: 10 },
  signText: {
    position: 'absolute',
    top: 11,
    alignSelf: 'center',
    color: '#FDE68A',
    fontSize: 10,
    fontWeight: '900',
    letterSpacing: 1.6,
  },
  tornTicket: {
    position: 'absolute',
    bottom: 6,
    alignSelf: 'center',
    width: 268,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 2,
    borderColor: '#FFFBEB',
    shadowColor: '#000',
    shadowOpacity: 0.35,
    shadowRadius: 12,
    elevation: 10,
  },
  perfEdge: {
    width: 4,
    height: '100%',
    borderRightWidth: 2,
    borderStyle: 'dashed',
    borderColor: 'rgba(255,255,255,0.8)',
  },
  tornLabel: { color: 'rgba(255,255,255,0.86)', fontSize: 9, fontWeight: '900', letterSpacing: 1 },
  tornName: { color: '#FFF', fontSize: 15, fontWeight: '800', marginTop: 2 },
  skipMini: {
    backgroundColor: 'rgba(15,23,42,0.45)',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
  },
});
