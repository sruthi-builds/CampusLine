import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import Svg, { Circle, Ellipse, G, Line, LinearGradient, Path, Polygon, Rect, Stop, Defs } from 'react-native-svg';

export const TrainCarriageBackdrop: React.FC<{ isDark: boolean }> = ({ isDark }) => {
  const sceneryShift = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(sceneryShift, {
        toValue: 1,
        duration: 18000,
        easing: Easing.linear,
        useNativeDriver: true,
      })
    );
    loop.start();
    return () => loop.stop();
  }, [sceneryShift]);

  const tx = sceneryShift.interpolate({ inputRange: [0, 1], outputRange: [0, -80] });

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {/* Warm Mahogany & Brass Carriage Walls */}
      <Svg width="100%" height="100%" viewBox="0 0 400 760" preserveAspectRatio="xMidYMid slice">
        <Defs>
          <LinearGradient id="winSky" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0%" stopColor={isDark ? '#050B1E' : '#38BDF8'} />
            <Stop offset="100%" stopColor={isDark ? '#1B2A52' : '#FDE68A'} />
          </LinearGradient>
        </Defs>

        {/* Carriage Interior Panels */}
        <Rect x="0" y="0" width="400" height="760" fill={isDark ? '#12182C' : '#EFE5D5'} />

        {/* Overhead Brass Luggage Rack Motif */}
        <Rect x="0" y="0" width="400" height="54" fill={isDark ? '#1E152A' : '#5C3A21'} opacity="0.55" />
        <Line x1="0" y1="54" x2="400" y2="54" stroke="#D97706" strokeWidth="2.5" opacity="0.6" />

        {/* Two Panoramic Arched Carriage Windows */}
        <Rect x="22" y="76" width="166" height="230" rx="22" fill="url(#winSky)" stroke="#B45309" strokeWidth="5" opacity="0.52" />
        <Rect x="212" y="76" width="166" height="230" rx="22" fill="url(#winSky)" stroke="#B45309" strokeWidth="5" opacity="0.52" />

        {/* Soft Wood Wainscoting Below Windows */}
        <Rect x="0" y="330" width="400" height="430" fill={isDark ? '#0C1224' : '#F6EFE3'} opacity="0.88" />
        <Line x1="0" y1="330" x2="400" y2="330" stroke="#D97706" strokeWidth="2" opacity="0.45" />

        {/* Subtle Vintage Seat Silhouettes on Bottom Edges */}
        <Rect x="0" y="540" width="22" height="140" rx="8" fill={isDark ? '#1E293B' : '#9A6B4C'} opacity="0.25" />
        <Rect x="378" y="540" width="22" height="140" rx="8" fill={isDark ? '#1E293B' : '#9A6B4C'} opacity="0.25" />
      </Svg>

      {/* Gently passing clouds/stars through the upper panoramic windows */}
      <Animated.View style={[styles.windowDrift, { transform: [{ translateX: tx }] }]}>
        <Svg width="480" height="180" viewBox="0 0 480 180">
          {isDark ? (
            <G opacity="0.65">
              {[40, 120, 180, 260, 340, 420].map((cx, idx) => (
                <Circle key={idx} cx={cx} cy={45 + (idx % 3) * 35} r="2.2" fill="#FEF3C7" />
              ))}
            </G>
          ) : (
            <G opacity="0.45">
              <Ellipse cx="90" cy="68" rx="34" ry="12" fill="#FFFFFF" />
              <Ellipse cx="280" cy="96" rx="42" ry="13" fill="#FFFFFF" />
              <Ellipse cx="410" cy="60" rx="32" ry="10" fill="#FFFFFF" />
            </G>
          )}
        </Svg>
      </Animated.View>
    </View>
  );
};

interface PlaneProps {
  launchKey: number; // increment on every sent message to fly a paper aeroplane out the window!
}

/**
 * Section 12.5: Paper Aeroplane flying from inside the train carriage out the panoramic window
 * and disappearing into the sky on Send — strictly non-blocking so typing is never delayed.
 */
export const PaperAeroplaneFlight: React.FC<PlaneProps> = ({ launchKey }) => {
  const progress = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (launchKey <= 0) return;
    progress.setValue(0);
    Animated.timing(progress, {
      toValue: 1,
      duration: 920,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [launchKey, progress]);

  if (launchKey <= 0) return null;

  const translateX = progress.interpolate({ inputRange: [0, 0.5, 1], outputRange: [40, -60, -210] });
  const translateY = progress.interpolate({ inputRange: [0, 0.45, 1], outputRange: [0, -170, -340] });
  const scale = progress.interpolate({ inputRange: [0, 0.3, 0.8, 1], outputRange: [0.85, 1.15, 0.48, 0.1] });
  const opacity = progress.interpolate({ inputRange: [0, 0.12, 0.78, 1], outputRange: [0, 1, 0.85, 0] });
  const rotate = progress.interpolate({ inputRange: [0, 1], outputRange: ['-18deg', '-42deg'] });

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.planeContainer,
        {
          opacity,
          transform: [{ translateX }, { translateY }, { scale }, { rotate }],
        },
      ]}
    >
      <Svg width="64" height="48" viewBox="0 0 64 48">
        <Polygon points="2,24 62,4 44,44 26,30" fill="#FFFFFF" stroke="#0284C7" strokeWidth="2" />
        <Polygon points="26,30 62,4 32,36" fill="#BAE6FD" />
        <Path d="M26,30 L32,42 L38,34" fill="#7DD3FC" />
      </Svg>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  windowDrift: { position: 'absolute', top: 96, left: 0 },
  planeContainer: {
    position: 'absolute',
    bottom: 84,
    right: 34,
    zIndex: 40,
  },
});
