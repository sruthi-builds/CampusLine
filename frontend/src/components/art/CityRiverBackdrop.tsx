import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import Svg, {
  Circle,
  Defs,
  Ellipse,
  G,
  Line,
  LinearGradient,
  Path,
  Polygon,
  RadialGradient,
  Rect,
  Stop,
} from 'react-native-svg';

interface Props {
  isDark: boolean;
  parallaxOffset?: number; // subtle 2.5D vertical shift driven by Ferris wheel rotation
}

/**
 * Painterly 2D + 2.5D illustrated riverside skyline backdrop for the London Eye Ferris Wheel.
 * Day mode: sunlit sky, drifting clouds, gliding riverboats, warm turquoise water.
 * Night mode: twinkling stars, lit skyline windows, river reflections, glowing wheel aura.
 */
export const CityRiverBackdrop: React.FC<Props> = ({ isDark, parallaxOffset = 0 }) => {
  const cloudDrift = useRef(new Animated.Value(0)).current;
  const boatDrift = useRef(new Animated.Value(0)).current;
  const shimmer = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const cAnim = Animated.loop(
      Animated.timing(cloudDrift, {
        toValue: 1,
        duration: 28000,
        easing: Easing.linear,
        useNativeDriver: true,
      })
    );
    const bAnim = Animated.loop(
      Animated.timing(boatDrift, {
        toValue: 1,
        duration: 22000,
        easing: Easing.linear,
        useNativeDriver: true,
      })
    );
    const sAnim = Animated.loop(
      Animated.sequence([
        Animated.timing(shimmer, { toValue: 1, duration: 2400, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        Animated.timing(shimmer, { toValue: 0, duration: 2400, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      ])
    );
    cAnim.start();
    bAnim.start();
    sAnim.start();
    return () => {
      cAnim.stop();
      bAnim.stop();
      sAnim.stop();
    };
  }, [cloudDrift, boatDrift, shimmer]);

  const cloudTranslateX = cloudDrift.interpolate({ inputRange: [0, 1], outputRange: [-90, 90] });
  const boat1TranslateX = boatDrift.interpolate({ inputRange: [0, 1], outputRange: [-140, 220] });
  const boat2TranslateX = boatDrift.interpolate({ inputRange: [0, 1], outputRange: [180, -160] });
  const starOpacity = shimmer.interpolate({ inputRange: [0, 1], outputRange: [0.45, 1] });
  const clampParallax = Math.max(-18, Math.min(18, parallaxOffset));

  const litWindows = [
    [22, 342], [30, 342], [22, 354], [30, 366], [56, 326], [64, 326], [56, 340], [64, 352],
    [106, 336], [116, 336], [106, 350], [116, 362], [174, 314], [182, 314], [174, 328], [182, 342],
    [174, 356], [238, 332], [248, 332], [238, 346], [248, 358], [298, 320], [308, 320], [298, 334],
    [308, 348], [344, 336], [354, 348], [386, 328], [396, 342],
  ];

  const stars = [
    [34, 48, 1.8], [76, 86, 1.3], [122, 38, 2.1], [168, 92, 1.5], [218, 54, 1.9],
    [264, 32, 1.4], [304, 78, 2.2], [348, 44, 1.6], [394, 88, 1.5], [58, 134, 1.3],
    [144, 146, 1.7], [250, 128, 1.4], [334, 136, 1.9], [382, 152, 1.2], [94, 174, 1.5],
  ];

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {/* Layer 1: Atmospheric Sky & Distant Hills */}
      <Svg width="100%" height="100%" viewBox="0 0 420 760" preserveAspectRatio="xMidYMid slice">
        <Defs>
          <LinearGradient id="skyGrad" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0%" stopColor={isDark ? '#040714' : '#1D8FE1'} />
            <Stop offset="38%" stopColor={isDark ? '#0D1736' : '#62C4F6'} />
            <Stop offset="64%" stopColor={isDark ? '#1D2B53' : '#FDE2B8'} />
            <Stop offset="100%" stopColor={isDark ? '#2A274B' : '#FBBF77'} />
          </LinearGradient>

          <RadialGradient id="celestialGlow" cx="76%" cy="22%" r="36%">
            <Stop offset="0%" stopColor={isDark ? '#FDE68A' : '#FFF7D6'} stopOpacity={isDark ? '0.34' : '0.92'} />
            <Stop offset="50%" stopColor={isDark ? '#38BDF8' : '#FDE68A'} stopOpacity={isDark ? '0.12' : '0.45'} />
            <Stop offset="100%" stopColor={isDark ? '#0D1736' : '#FDE68A'} stopOpacity="0" />
          </RadialGradient>

          <LinearGradient id="riverGrad" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0%" stopColor={isDark ? '#102145' : '#38BDF8'} />
            <Stop offset="50%" stopColor={isDark ? '#0A142D' : '#0284C7'} />
            <Stop offset="100%" stopColor={isDark ? '#050918' : '#0C4A6E'} />
          </LinearGradient>

          <RadialGradient id="wheelAura" cx="12%" cy="48%" r="55%">
            <Stop offset="0%" stopColor={isDark ? '#FBBF24' : '#FEF3C7'} stopOpacity={isDark ? '0.22' : '0.32'} />
            <Stop offset="60%" stopColor={isDark ? '#38BDF8' : '#7DD3FC'} stopOpacity={isDark ? '0.10' : '0.10'} />
            <Stop offset="100%" stopColor="#000" stopOpacity="0" />
          </RadialGradient>
        </Defs>

        {/* Sky */}
        <Rect x="0" y="0" width="420" height="500" fill="url(#skyGrad)" />
        <Rect x="0" y="0" width="420" height="500" fill="url(#celestialGlow)" />
        <Rect x="0" y="100" width="420" height="440" fill="url(#wheelAura)" />

        {/* Sun or Crescent Moon */}
        {isDark ? (
          <G>
            <Circle cx="326" cy="148" r="24" fill="#FEF3C7" opacity="0.95" />
            <Circle cx="336" cy="141" r="21" fill="#0C1634" />
          </G>
        ) : (
          <G>
            <Circle cx="322" cy="156" r="32" fill="#FFFBEB" opacity="0.92" />
            <Circle cx="322" cy="156" r="46" fill="#FDE68A" opacity="0.28" />
          </G>
        )}

        {/* Distant Misty Hills (Parallax Layer) */}
        <Path
          d={`M0 ${425 + clampParallax * 0.25} Q90 ${372 + clampParallax * 0.25} 185 ${405 + clampParallax * 0.25} T420 ${388 + clampParallax * 0.25} L420 490 L0 490 Z`}
          fill={isDark ? '#141E3E' : '#8CC5E3'}
          opacity="0.72"
        />

        {/* Monumental Skyline Silhouette (London Eye Riverside Inspiration) */}
        <G transform={`translate(0, ${clampParallax * 0.55})`}>
          {/* Left Buildings */}
          <Rect x="12" y="332" width="32" height="145" rx="2" fill={isDark ? '#0B1329' : '#3E5C76'} />
          <Rect x="48" y="314" width="30" height="163" rx="2" fill={isDark ? '#0E1938' : '#334E68'} />
          {/* Cathedral Dome */}
          <Path d="M84 477 L84 374 Q112 328 140 374 L140 477 Z" fill={isDark ? '#121E42' : '#486581'} />
          <Rect x="110" y="330" width="4" height="22" fill={isDark ? '#FBBF24' : '#334E68'} />
          {/* Tall Clock Tower (Big Ben inspired) */}
          <Rect x="166" y="294" width="28" height="183" fill={isDark ? '#0A1228' : '#243B53'} />
          <Polygon points="164,294 180,256 196,294" fill={isDark ? '#172554' : '#1D3557'} />
          <Circle cx="180" cy="306" r="8" fill={isDark ? '#FDE68A' : '#FFFBEB'} />
          <Line x1="180" y1="306" x2="180" y2="300" stroke="#0F172A" strokeWidth="1.5" />
          <Line x1="180" y1="306" x2="185" y2="306" stroke="#0F172A" strokeWidth="1.5" />
          {/* Modern Glass Shard & Towers */}
          <Polygon points="204,477 216,274 228,477" fill={isDark ? '#162447' : '#527999'} />
          <Rect x="232" y="322" width="32" height="155" rx="2" fill={isDark ? '#0D1733' : '#3E5C76'} />
          <Rect x="270" y="352" width="22" height="125" fill={isDark ? '#111E3D' : '#4A6FA5'} />
          <Rect x="294" y="308" width="30" height="169" rx="2" fill={isDark ? '#0B132B' : '#2E475D'} />
          <Rect x="334" y="328" width="38" height="149" rx="2" fill={isDark ? '#132044' : '#3B5978'} />
          <Rect x="378" y="318" width="36" height="159" rx="2" fill={isDark ? '#0B1329' : '#2A435E'} />

          {/* Suspension Bridge over River */}
          <Path
            d="M0 462 Q105 426 210 462 T420 462"
            stroke={isDark ? '#38BDF8' : '#E2E8F0'}
            strokeWidth="2"
            fill="none"
            opacity={isDark ? 0.65 : 0.75}
          />
          <Rect x="0" y="462" width="420" height="7" fill={isDark ? '#1E293B' : '#475569'} />
          {[50, 110, 170, 250, 310, 370].map((lx) => (
            <Circle
              key={lx}
              cx={lx}
              cy="461"
              r={isDark ? 2.5 : 1.6}
              fill={isDark ? '#FDE68A' : '#FFFFFF'}
              opacity={isDark ? 0.95 : 0.7}
            />
          ))}

          {/* Lit Skyline Windows in Night Mode */}
          {isDark &&
            litWindows.map(([wx, wy], i) => (
              <Rect
                key={i}
                x={wx}
                y={wy}
                width="4"
                height="6"
                rx="0.8"
                fill={i % 3 === 0 ? '#38BDF8' : '#FDE68A'}
                opacity={i % 4 === 0 ? 0.95 : 0.78}
              />
            ))}
        </G>

        {/* River Surface */}
        <Rect x="0" y="476" width="420" height="284" fill="url(#riverGrad)" />

        {/* Water Reflections (Night: golden/cyan shimmering bands; Day: crisp sunlit ripples) */}
        {isDark ? (
          <G opacity="0.52">
            {[26, 62, 114, 180, 216, 246, 306, 352, 392].map((rx, idx) => (
              <G key={idx}>
                <Rect x={rx - 7} y={492 + (idx % 3) * 8} width="14" height="3" rx="1.5" fill={idx % 2 === 0 ? '#FBBF24' : '#38BDF8'} />
                <Rect x={rx - 12} y={512 + (idx % 4) * 10} width="24" height="2.5" rx="1.2" fill={idx % 2 === 0 ? '#FDE68A' : '#7DD3FC'} opacity="0.65" />
                <Rect x={rx - 6} y={544 + (idx % 3) * 14} width="12" height="2" rx="1" fill="#FBBF24" opacity="0.45" />
                <Rect x={rx - 15} y={586 + (idx % 4) * 12} width="30" height="2" rx="1" fill="#38BDF8" opacity="0.32" />
              </G>
            ))}
          </G>
        ) : (
          <G opacity="0.42">
            {[40, 120, 220, 310, 360].map((rx, idx) => (
              <G key={idx}>
                <Ellipse cx={rx} cy={505 + idx * 14} rx="28" ry="2.2" fill="#FFFBEB" />
                <Ellipse cx={rx - 18} cy={558 + idx * 18} rx="38" ry="2" fill="#E0F2FE" />
                <Ellipse cx={rx + 12} cy={622 + idx * 15} rx="22" ry="1.8" fill="#FEF3C7" />
              </G>
            ))}
          </G>
        )}

        {/* Embankment Promenade Foreground Curve */}
        <Path
          d="M0 704 Q210 684 420 704 L420 760 L0 760 Z"
          fill={isDark ? '#070B19' : '#1E293B'}
          opacity="0.88"
        />
      </Svg>

      {/* Layer 2: Twinkling Night Stars OR Drifting Day Clouds */}
      {isDark ? (
        <Animated.View style={[StyleSheet.absoluteFill, { opacity: starOpacity }]}>
          <Svg width="100%" height="55%" viewBox="0 0 420 340">
            {stars.map(([sx, sy, sr], idx) => (
              <Circle key={idx} cx={sx} cy={sy} r={sr} fill={idx % 3 === 0 ? '#BAE6FD' : '#FEF3C7'} />
            ))}
          </Svg>
        </Animated.View>
      ) : (
        <Animated.View style={[StyleSheet.absoluteFill, { transform: [{ translateX: cloudTranslateX }] }]}>
          <Svg width="100%" height="50%" viewBox="0 0 420 320">
            {/* Soft Painted Clouds */}
            <G opacity="0.84">
              <Ellipse cx="95" cy="112" rx="46" ry="16" fill="#FFFFFF" />
              <Circle cx="76" cy="102" r="18" fill="#FFFFFF" />
              <Circle cx="104" cy="98" r="22" fill="#FFFFFF" />
            </G>
            <G opacity="0.72">
              <Ellipse cx="275" cy="84" rx="54" ry="15" fill="#FFFDF7" />
              <Circle cx="255" cy="74" r="19" fill="#FFFDF7" />
              <Circle cx="288" cy="70" r="21" fill="#FFFDF7" />
            </G>
            <G opacity="0.62">
              <Ellipse cx="185" cy="182" rx="40" ry="12" fill="#FFFBEB" />
              <Circle cx="176" cy="174" r="14" fill="#FFFBEB" />
            </G>
          </Svg>
        </Animated.View>
      )}

      {/* Layer 3: Animated River Boats (prominent in Day mode, lit cruise silhouette in Night mode) */}
      <Animated.View style={[styles.boatLayer1, { transform: [{ translateX: boat1TranslateX }] }]}>
        <Svg width="68" height="32" viewBox="0 0 68 32">
          <Path d="M6 22 L58 22 L52 29 L12 29 Z" fill={isDark ? '#1E293B' : '#FFFFFF'} />
          <Rect x="18" y="14" width="24" height="8" rx="2" fill={isDark ? '#334155' : '#0284C7'} />
          <Rect x="22" y="16" width="5" height="4" rx="1" fill={isDark ? '#FDE68A' : '#E0F2FE'} />
          <Rect x="30" y="16" width="5" height="4" rx="1" fill={isDark ? '#FDE68A' : '#E0F2FE'} />
          <Line x1="2" y1="30" x2="64" y2="30" stroke={isDark ? '#38BDF8' : '#FFF'} strokeWidth="1.5" opacity="0.5" />
        </Svg>
      </Animated.View>

      <Animated.View style={[styles.boatLayer2, { transform: [{ translateX: boat2TranslateX }] }]}>
        <Svg width="48" height="26" viewBox="0 0 48 26">
          <Path d="M6 18 L42 18 L37 24 L10 24 Z" fill={isDark ? '#0F172A' : '#FEF3C7'} />
          <Polygon points="22,3 22,17 34,17" fill={isDark ? '#38BDF8' : '#FFFFFF'} opacity="0.9" />
          <Polygon points="20,6 20,17 11,17" fill={isDark ? '#FBBF24' : '#FDBA74'} opacity="0.85" />
        </Svg>
      </Animated.View>
    </View>
  );
};

const styles = StyleSheet.create({
  boatLayer1: {
    position: 'absolute',
    bottom: '24%',
    left: '35%',
  },
  boatLayer2: {
    position: 'absolute',
    bottom: '16%',
    right: '28%',
  },
});
