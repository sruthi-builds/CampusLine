import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Image,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { formatTimestampInCollegeTz } from '@/components/clubs/formatters';
import { formatPrice, type EventItem } from '@/types/events';

const WHEEL_IMAGE = require('../../../assets/events/london_eye_wheel.png');
const CAPSULE_IMAGE = require('../../../assets/events/london_eye_capsule.png');

// Exact normalized outer-rim radius measured from london_eye_wheel.png (center=0.5,0.5).
const RIM_RADIUS_RATIO = 0.4825;
// Native aspect ratio of london_eye_capsule.png (340 x 196).
const CAPSULE_ASPECT = 196 / 340;

interface FerrisWheelProps {
  events: EventItem[];
  timezone?: string;
  onSelectEvent: (event: EventItem) => void;
}

function buildPeriodicRange(
  baseDeg: number,
  fn: (angularDistDeg: number) => number
): { inputRange: number[]; outputRange: number[] } {
  const inputRange: number[] = [];
  const outputRange: number[] = [];
  // Span -720..+720 in 15-degree steps for continuous drag & wrap-around animations.
  for (let d = -720; d <= 720; d += 15) {
    inputRange.push(d);
    const total = baseDeg + d;
    // Focus boarding position is 90deg (6 o'clock bottom-front).
    const rawDiff = ((((total - 90) % 360) + 540) % 360) - 180;
    outputRange.push(fn(Math.abs(rawDiff)));
  }
  return { inputRange, outputRange };
}

/**
 * Interactive photorealistic front-facing London Eye Ferris Wheel.
 * Layers the real 3D steel wheel render and upright glass passenger capsules
 * over the twilight Thames scene (rendered full-bleed by events.tsx).
 */
export function FerrisWheel({ events, timezone, onSelectEvent }: FerrisWheelProps) {
  const { width: winWidth, height: winHeight } = useWindowDimensions();

  const count = events.length;
  const stepDeg = count > 0 ? 360 / count : 360;

  const [activeIndex, setActiveIndex] = useState(0);
  const activeIndexRef = useRef(0);
  const wheelAngle = useRef(new Animated.Value(0)).current;
  const currentDegRef = useRef(0);
  const dragStartDegRef = useRef(0);
  const countRef = useRef(count);
  const stepDegRef = useRef(stepDeg);
  countRef.current = count;
  stepDegRef.current = stepDeg;

  // Responsive front-facing wheel diameter ensuring the ENTIRE wheel stays visible.
  const maxByWidth = Math.min(winWidth - 52, 360);
  const maxByHeight = Math.max(230, winHeight * 0.42);
  const wheelSize = Math.round(Math.min(maxByWidth, maxByHeight));
  const radius = wheelSize * RIM_RADIUS_RATIO;
  const center = wheelSize / 2;

  // Realistic glass passenger capsule size scaled proportionally to the wheel.
  const capsuleW = Math.round(Math.max(50, Math.min(wheelSize * 0.215, 72)));
  const capsuleH = Math.round(capsuleW * CAPSULE_ASPECT);

  useEffect(() => {
    activeIndexRef.current = 0;
    setActiveIndex(0);
    currentDegRef.current = 0;
    wheelAngle.stopAnimation();
    wheelAngle.setValue(0);
  }, [count, wheelAngle]);

  const animateToStepDelta = useCallback(
    (deltaSteps: number) => {
      const n = countRef.current;
      const step = stepDegRef.current;
      if (n <= 1) {
        Animated.spring(wheelAngle, {
          toValue: 0,
          friction: 7,
          tension: 48,
          useNativeDriver: true,
        }).start();
        return;
      }

      const nextRawIdx = activeIndexRef.current + deltaSteps;
      const wrapped = ((nextRawIdx % n) + n) % n;
      activeIndexRef.current = wrapped;
      setActiveIndex(wrapped);

      const targetDeg = currentDegRef.current - deltaSteps * step;
      currentDegRef.current = targetDeg;

      Animated.timing(wheelAngle, {
        toValue: targetDeg,
        duration: 580,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished) {
          const norm = ((currentDegRef.current % 360) + 360) % 360;
          const exactDeg = norm > 180 ? norm - 360 : norm;
          currentDegRef.current = exactDeg;
          wheelAngle.setValue(exactDeg);
        }
      });
    },
    [wheelAngle]
  );

  const rotateToIndex = useCallback(
    (targetIdx: number) => {
      const n = countRef.current;
      if (n <= 1) return;
      const cur = activeIndexRef.current;
      if (targetIdx === cur) return;
      let diff = targetIdx - cur;
      if (diff > n / 2) diff -= n;
      if (diff < -n / 2) diff += n;
      animateToStepDelta(diff);
    },
    [animateToStepDelta]
  );

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_, g) =>
          countRef.current > 1 && Math.abs(g.dy) > 8 && Math.abs(g.dy) >= Math.abs(g.dx) * 0.7,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          wheelAngle.stopAnimation((val) => {
            currentDegRef.current = val;
            dragStartDegRef.current = val;
          });
        },
        onPanResponderMove: (_, g) => {
          // Swipe UP (dy < 0) rotates wheel smoothly toward next event cabin.
          const next = Math.max(-540, Math.min(540, dragStartDegRef.current + g.dy * 0.65));
          wheelAngle.setValue(next);
          currentDegRef.current = next;
        },
        onPanResponderRelease: (_, g) => {
          const n = countRef.current;
          const step = stepDegRef.current;
          if (n <= 1) return;

          if (g.dy < -28 || g.vy < -0.35) {
            const targetIdx = (activeIndexRef.current + 1) % n;
            const targetDeg = Math.round((dragStartDegRef.current - step) / step) * step;
            activeIndexRef.current = targetIdx;
            setActiveIndex(targetIdx);
            currentDegRef.current = targetDeg;
            Animated.spring(wheelAngle, {
              toValue: targetDeg,
              friction: 8,
              tension: 44,
              useNativeDriver: true,
            }).start(({ finished }) => {
              if (finished) {
                const norm = ((currentDegRef.current % 360) + 360) % 360;
                const exact = norm > 180 ? norm - 360 : norm;
                currentDegRef.current = exact;
                wheelAngle.setValue(exact);
              }
            });
          } else if (g.dy > 28 || g.vy > 0.35) {
            const targetIdx = (activeIndexRef.current - 1 + n) % n;
            const targetDeg = Math.round((dragStartDegRef.current + step) / step) * step;
            activeIndexRef.current = targetIdx;
            setActiveIndex(targetIdx);
            currentDegRef.current = targetDeg;
            Animated.spring(wheelAngle, {
              toValue: targetDeg,
              friction: 8,
              tension: 44,
              useNativeDriver: true,
            }).start(({ finished }) => {
              if (finished) {
                const norm = ((currentDegRef.current % 360) + 360) % 360;
                const exact = norm > 180 ? norm - 360 : norm;
                currentDegRef.current = exact;
                wheelAngle.setValue(exact);
              }
            });
          } else {
            currentDegRef.current = dragStartDegRef.current;
            Animated.spring(wheelAngle, {
              toValue: dragStartDegRef.current,
              friction: 8,
              tension: 50,
              useNativeDriver: true,
            }).start();
          }
        },
        onPanResponderTerminate: () => {
          Animated.spring(wheelAngle, {
            toValue: dragStartDegRef.current,
            friction: 8,
            tension: 50,
            useNativeDriver: true,
          }).start();
        },
      }),
    [wheelAngle]
  );

  const rotateWheel = wheelAngle.interpolate({
    inputRange: [-720, 720],
    outputRange: ['-720deg', '720deg'],
  });
  const counterRotateCabin = wheelAngle.interpolate({
    inputRange: [-720, 720],
    outputRange: ['720deg', '-720deg'],
  });

  const cabinCurves = useMemo(() => {
    return events.map((_, idx) => {
      // idx=0 starts at 90deg (6 o'clock bottom focus); subsequent cabins follow clockwise.
      const baseDeg = 90 + idx * stepDeg;
      const scaleCurve = buildPeriodicRange(baseDeg, (dist) => {
        // Moderately prominent selected cabin (1.20x) so the entire wheel always stays visible.
        if (dist <= 22) return 1.2 - (dist / 22) * 0.14;
        if (dist <= 95) return 1.06 - ((dist - 22) / 73) * 0.2;
        return 0.86 - (Math.min(dist - 95, 85) / 85) * 0.1;
      });
      const opacityCurve = buildPeriodicRange(baseDeg, (dist) => {
        if (dist <= 30) return 1;
        if (dist <= 115) return 1 - ((dist - 30) / 85) * 0.18;
        return 0.82 - (Math.min(dist - 115, 65) / 65) * 0.08;
      });
      return { baseDeg, scaleCurve, opacityCurve };
    });
  }, [events, stepDeg]);

  if (count === 0) return null;

  const safeIndex = ((activeIndex % count) + count) % count;
  const activeEvent = events[safeIndex];
  const fillingFast =
    activeEvent.seats_remaining > 0 &&
    activeEvent.seats_remaining <= Math.max(3, Math.ceil(activeEvent.capacity * 0.15));

  return (
    <View style={styles.container}>
      {/* Interactive Front-Facing Wheel Zone */}
      <View style={styles.wheelZone} {...panResponder.panHandlers}>
        <View style={[styles.wheelFrame, { width: wheelSize, height: wheelSize }]}>
          {/* Grounding ambient water reflection below the wheel rim */}
          <View
            pointerEvents="none"
            style={[
              styles.waterReflectionHalo,
              {
                width: wheelSize * 0.72,
                height: 26,
                left: (wheelSize - wheelSize * 0.72) / 2,
                bottom: -24,
              },
            ]}
          />

          {/* Subtle tapered steel A-frame support pier anchoring the hub to the river embankment */}
          <View
            pointerEvents="none"
            style={[
              styles.supportLeg,
              {
                left: center - 38,
                top: center + 4,
                height: radius + 34,
                transform: [{ rotate: '18deg' }],
              },
            ]}
          />
          <View
            pointerEvents="none"
            style={[
              styles.supportLeg,
              {
                left: center + 31,
                top: center + 4,
                height: radius + 34,
                transform: [{ rotate: '-18deg' }],
              },
            ]}
          />

          {/* Warm subtle ambient illumination halo around the selected 6 o'clock boarding slot */}
          <View
            pointerEvents="none"
            style={[
              styles.focusGlow,
              {
                width: capsuleW * 1.9,
                height: capsuleH * 1.9,
                borderRadius: capsuleW,
                left: center - capsuleW * 0.95,
                top: center + radius - capsuleH * 0.95,
              },
            ]}
          />

          {/* ROTATING 3D LONDON EYE WHEEL + UPRIGHT GLASS CAPSULES */}
          <Animated.View
            style={[
              styles.rotatingLayer,
              {
                width: wheelSize,
                height: wheelSize,
                transform: [{ rotate: rotateWheel }],
              },
            ]}
          >
            <Image
              source={WHEEL_IMAGE}
              style={{ width: wheelSize, height: wheelSize }}
              resizeMode="contain"
              accessibilityIgnoresInvertColors
            />

            {events.map((ev, idx) => {
              const curve = cabinCurves[idx];
              const rad = (curve.baseDeg * Math.PI) / 180;
              const cx = center + radius * Math.cos(rad);
              const cy = center + radius * Math.sin(rad);
              const isSelected = idx === safeIndex;

              const dynScale = wheelAngle.interpolate(curve.scaleCurve);
              const dynOpacity = wheelAngle.interpolate(curve.opacityCurve);

              const statusDotColor =
                ev.my_registration_status === 'confirmed'
                  ? '#34D399'
                  : ev.is_bookmarked
                  ? '#FBBF24'
                  : isSelected
                  ? '#FDE68A'
                  : null;

              return (
                <Animated.View
                  key={ev.id}
                  style={[
                    styles.capsuleAnchor,
                    {
                      left: cx - capsuleW / 2,
                      top: cy - capsuleH / 2,
                      width: capsuleW,
                      height: capsuleH,
                      opacity: dynOpacity,
                      zIndex: isSelected ? 40 : 12,
                      transform: [{ rotate: counterRotateCabin }, { scale: dynScale }],
                    },
                  ]}
                >
                  <Pressable
                    onPress={() => {
                      if (isSelected) onSelectEvent(ev);
                      else rotateToIndex(idx);
                    }}
                    hitSlop={10}
                    accessibilityRole="button"
                    accessibilityLabel={`${ev.title} passenger capsule`}
                    style={[
                      styles.capsuleTouch,
                      isSelected && styles.capsuleSelectedHalo,
                    ]}
                  >
                    <Image
                      source={CAPSULE_IMAGE}
                      style={{ width: capsuleW, height: capsuleH }}
                      resizeMode="contain"
                      accessibilityIgnoresInvertColors
                    />
                    {statusDotColor ? (
                      <View
                        style={[
                          styles.statusPip,
                          {
                            backgroundColor: statusDotColor,
                            width: isSelected ? 9 : 7,
                            height: isSelected ? 9 : 7,
                          },
                        ]}
                      />
                    ) : null}
                  </Pressable>
                </Animated.View>
              );
            })}
          </Animated.View>
        </View>

        {/* Subtle swipe hint */}
        <Text style={styles.swipeHint}>
          {count > 1 ? 'Swipe up / down on wheel to rotate' : 'Tap capsule for event details'}
        </Text>
      </View>

      {/* Luminous visual connector tying the selected 6 o'clock capsule to the showcase card */}
      <View pointerEvents="none" style={styles.connectorWrap}>
        <View style={styles.connectorDot} />
        <View style={styles.connectorLine} />
      </View>

      {/* Premium Frosted Evening Glass Event Showcase Panel */}
      <View style={styles.panel}>
        <View style={styles.panelHeader}>
          <View style={styles.badgeRow}>
            <View style={styles.categoryChip}>
              <Text style={styles.categoryText}>{activeEvent.category.toUpperCase()}</Text>
            </View>
            <Text style={styles.cabinCounter}>
              Capsule {safeIndex + 1} of {count}
            </Text>
            {activeEvent.my_registration_status === 'confirmed' ? (
              <View style={[styles.tagChip, styles.bookedChip]}>
                <Text style={styles.bookedText}>BOOKED</Text>
              </View>
            ) : fillingFast ? (
              <View style={[styles.tagChip, styles.fastChip]}>
                <Text style={styles.fastText}>FILLING FAST</Text>
              </View>
            ) : null}
            {activeEvent.od_eligible ? (
              <View style={[styles.tagChip, styles.odChip]}>
                <Text style={styles.odText}>OD</Text>
              </View>
            ) : null}
          </View>
          <Text style={styles.priceText}>
            {formatPrice(activeEvent.price_paise, activeEvent.currency)}
          </Text>
        </View>

        <Text style={styles.title} numberOfLines={2}>
          {activeEvent.title}
        </Text>

        <View style={styles.metaBlock}>
          <Text style={styles.metaLine} numberOfLines={1}>
            {formatTimestampInCollegeTz(activeEvent.start_at, timezone)}
          </Text>
          <Text style={styles.metaLine} numberOfLines={1}>
            {activeEvent.venue} ·{' '}
            {activeEvent.seats_remaining > 0
              ? `${activeEvent.seats_remaining}/${activeEvent.capacity} seats left`
              : activeEvent.waitlist_enabled
              ? 'Waitlist open'
              : 'Sold out'}
          </Text>
        </View>

        <View style={styles.actionRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Previous event capsule"
            onPress={() => animateToStepDelta(-1)}
            disabled={count <= 1}
            style={[styles.stepBtn, count <= 1 && styles.stepBtnDisabled]}
          >
            <Text style={styles.stepBtnText}>↓</Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="View selected event details"
            onPress={() => onSelectEvent(activeEvent)}
            style={({ pressed }) => [styles.detailsBtn, pressed && { opacity: 0.86 }]}
          >
            <Text style={styles.detailsBtnText}>View Details</Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Next event capsule"
            onPress={() => animateToStepDelta(1)}
            disabled={count <= 1}
            style={[styles.stepBtn, count <= 1 && styles.stepBtnDisabled]}
          >
            <Text style={styles.stepBtnText}>↑</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'space-between',
    paddingBottom: 6,
  },
  wheelZone: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  wheelFrame: {
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'center',
  },
  supportLeg: {
    position: 'absolute',
    width: 7,
    borderRadius: 4,
    backgroundColor: 'rgba(18, 22, 44, 0.72)',
    borderLeftWidth: 1,
    borderLeftColor: 'rgba(226, 232, 240, 0.3)',
    zIndex: 0,
  },
  waterReflectionHalo: {
    position: 'absolute',
    borderRadius: 999,
    backgroundColor: 'rgba(251, 191, 36, 0.14)',
    borderTopWidth: 2,
    borderTopColor: 'rgba(196, 181, 253, 0.25)',
    zIndex: 0,
  },
  focusGlow: {
    position: 'absolute',
    backgroundColor: 'rgba(251, 191, 36, 0.22)',
    zIndex: 1,
  },
  rotatingLayer: {
    position: 'relative',
    zIndex: 5,
  },
  capsuleAnchor: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
  },
  capsuleTouch: {
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'center',
  },
  capsuleSelectedHalo: {
    shadowColor: '#FBBF24',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.9,
    shadowRadius: 12,
    elevation: 10,
  },
  statusPip: {
    position: 'absolute',
    top: 2,
    right: 6,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: '#0F172A',
  },
  swipeHint: {
    color: 'rgba(254, 243, 199, 0.85)',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.4,
    textShadowColor: 'rgba(0,0,0,0.85)',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
  connectorWrap: {
    alignItems: 'center',
    marginVertical: 2,
  },
  connectorDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: '#FBBF24',
  },
  connectorLine: {
    width: 1.5,
    height: 16,
    backgroundColor: 'rgba(251, 191, 36, 0.72)',
  },
  panel: {
    backgroundColor: 'rgba(10, 14, 34, 0.86)',
    borderRadius: 20,
    borderWidth: 1.2,
    borderColor: 'rgba(251, 191, 36, 0.44)',
    paddingHorizontal: 15,
    paddingVertical: 13,
    gap: 6,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.45,
    shadowRadius: 16,
    elevation: 12,
  },
  panelHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
    flex: 1,
  },
  categoryChip: {
    backgroundColor: 'rgba(192, 132, 252, 0.22)',
    borderWidth: 1,
    borderColor: 'rgba(216, 180, 254, 0.65)',
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  categoryText: {
    color: '#F5E8FF',
    fontSize: 9.5,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  cabinCounter: {
    color: '#CBD5E1',
    fontSize: 10.5,
    fontWeight: '700',
  },
  tagChip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 1.5,
  },
  bookedChip: { backgroundColor: 'rgba(16,185,129,0.22)', borderColor: '#34D399' },
  bookedText: { color: '#6EE7B7', fontSize: 9.5, fontWeight: '800' },
  fastChip: { backgroundColor: 'rgba(245,158,11,0.22)', borderColor: '#FBBF24' },
  fastText: { color: '#FDE68A', fontSize: 9.5, fontWeight: '800' },
  odChip: { backgroundColor: 'rgba(168,85,247,0.24)', borderColor: '#C084FC' },
  odText: { color: '#E9D5FF', fontSize: 9.5, fontWeight: '800' },
  priceText: {
    color: '#FBBF24',
    fontSize: 15.5,
    fontWeight: '900',
  },
  title: {
    color: '#FFFFFF',
    fontSize: 17.5,
    fontWeight: '900',
    letterSpacing: 0.15,
  },
  metaBlock: {
    gap: 2,
  },
  metaLine: {
    color: '#CBD5E1',
    fontSize: 12.2,
    fontWeight: '600',
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 4,
  },
  stepBtn: {
    width: 42,
    height: 40,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.09)',
    borderWidth: 1,
    borderColor: 'rgba(192,132,252,0.42)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepBtnDisabled: {
    opacity: 0.35,
  },
  stepBtnText: {
    color: '#FDE68A',
    fontSize: 17,
    fontWeight: '900',
  },
  detailsBtn: {
    flex: 1,
    height: 40,
    borderRadius: 12,
    backgroundColor: '#F59E0B',
    alignItems: 'center',
    justifyContent: 'center',
  },
  detailsBtnText: {
    color: '#0F172A',
    fontSize: 14,
    fontWeight: '900',
    letterSpacing: 0.3,
  },
});
