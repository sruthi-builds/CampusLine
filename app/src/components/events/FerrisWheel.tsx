import React, { useRef, useState } from 'react';
import {
  Animated,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useTheme } from '@/context/ThemeContext';
import { formatPrice, type EventItem } from '@/types/events';
import { isValidHexColor } from '@/components/clubs/formatters';

interface FerrisWheelProps {
  events: EventItem[];
  onSelectEvent: (event: EventItem) => void;
}

/**
 * Interactive London Eye-style Ferris wheel over a city skyline and river.
 * Supports vertical swipe gestures with smooth spring snap between glass event pods.
 */
export function FerrisWheel({ events, onSelectEvent }: FerrisWheelProps) {
  const { palette, resolved } = useTheme();
  const isDark = resolved === 'dark';

  const [activeIndex, setActiveIndex] = useState(0);
  const wheelAngle = useRef(new Animated.Value(0)).current;
  const currentDeg = useRef(0);

  const count = Math.max(events.length, 1);
  const stepDeg = 360 / count;

  const snapToIndex = (nextIdx: number) => {
    const wrapped = ((nextIdx % count) + count) % count;
    setActiveIndex(wrapped);
    const targetDeg = -wrapped * stepDeg;
    currentDeg.current = targetDeg;
    Animated.spring(wheelAngle, {
      toValue: targetDeg,
      useNativeDriver: false,
      friction: 7,
      tension: 45,
    }).start();
  };

  const panResponder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dy) > 10 || Math.abs(g.dx) > 10,
      onPanResponderRelease: (_, g) => {
        if (Math.abs(g.dy) >= Math.abs(g.dx)) {
          if (g.dy < -24) snapToIndex(activeIndex + 1);
          else if (g.dy > 24) snapToIndex(activeIndex - 1);
        } else {
          if (g.dx < -24) snapToIndex(activeIndex + 1);
          else if (g.dx > 24) snapToIndex(activeIndex - 1);
        }
      },
    })
  ).current;

  const skyTop = isDark ? '#081426' : '#8CC5E3';
  const skyBottom = isDark ? '#142B47' : '#DCEEF7';
  const skylineColor = isDark ? '#0D1E33' : '#7FA3BA';
  const riverColor = isDark ? '#0B233B' : '#4C8EB0';
  const rimColor = isDark ? '#7DD3FC' : '#0F5C75';
  const safeIndex = activeIndex % count;
  const activeEvent = events[safeIndex];

  const radius = 112;
  const wheelSize = 276;
  const center = wheelSize / 2;

  return (
    <View style={[styles.scene, { backgroundColor: skyTop, borderColor: palette.border }]} {...panResponder.panHandlers}>
      {/* Sky gradient band & celestial body */}
      <View style={[styles.skyBand, { backgroundColor: skyBottom }]} />
      <View style={[styles.celestial, { backgroundColor: isDark ? '#FDE68A' : '#FFD54F' }]} />

      {/* City skyline silhouette */}
      <View style={styles.skylineRow}>
        {[42, 68, 52, 86, 48, 74, 58, 92, 50, 66, 44].map((h, i) => (
          <View key={i} style={[styles.building, { height: h, backgroundColor: skylineColor }]} />
        ))}
      </View>

      {/* Wheel structure */}
      <View style={[styles.wheelWrap, { width: wheelSize, height: wheelSize }]}>
        {/* A-frame support legs */}
        <View style={[styles.legLeft, { backgroundColor: isDark ? '#334155' : '#475569' }]} />
        <View style={[styles.legRight, { backgroundColor: isDark ? '#334155' : '#475569' }]} />

        {/* Outer circular rim */}
        <View style={[styles.rim, { borderColor: rimColor, width: radius * 2, height: radius * 2, borderRadius: radius, left: center - radius, top: center - radius }]} />
        <View style={[styles.innerRim, { borderColor: `${rimColor}66`, width: radius * 1.4, height: radius * 1.4, borderRadius: radius * 0.7, left: center - radius * 0.7, top: center - radius * 0.7 }]} />

        {/* Glass Event Pods */}
        {events.map((ev, idx) => {
          const theta = ((idx - safeIndex) * (2 * Math.PI)) / count - Math.PI / 2;
          const x = center + radius * Math.cos(theta) - 24;
          const y = center + radius * Math.sin(theta) - 18;
          const isActive = idx === safeIndex;
          const podAccent = isValidHexColor(ev.accent_color) ? ev.accent_color : palette.accent;
          const fillingFast = ev.seats_remaining > 0 && ev.seats_remaining <= Math.max(3, Math.ceil(ev.capacity * 0.15));
          return (
            <Pressable
              key={ev.id}
              onPress={() => {
                if (isActive) onSelectEvent(ev);
                else snapToIndex(idx);
              }}
              accessibilityRole="button"
              accessibilityLabel={`${ev.title} pod`}
              style={[
                styles.pod,
                {
                  left: x,
                  top: y,
                  backgroundColor: isDark ? 'rgba(22,42,64,0.92)' : 'rgba(255,253,248,0.96)',
                  borderColor: isActive ? podAccent : `${rimColor}AA`,
                  borderWidth: isActive ? 2.5 : 1.4,
                  transform: [{ scale: isActive ? 1.24 : 0.92 }],
                  zIndex: isActive ? 10 : 4,
                },
              ]}
            >
              <View style={[styles.podRoof, { backgroundColor: podAccent }]} />
              <Text style={[styles.podText, { color: palette.text }]} numberOfLines={1}>
                {ev.title.slice(0, 6)}
              </Text>
              <Text style={{ fontSize: 8, fontWeight: '800', color: ev.my_registration_status === 'confirmed' ? palette.success : fillingFast ? palette.warning : palette.textMuted }}>
                {ev.my_registration_status === 'confirmed' ? 'BOOKED' : ev.is_bookmarked ? '★' : ev.seats_remaining === 0 ? 'WL' : formatPrice(ev.price_paise)}
              </Text>
            </Pressable>
          );
        })}

        {/* Center hub */}
        <View style={[styles.hub, { backgroundColor: rimColor, left: center - 12, top: center - 12 }]} />
      </View>

      {/* River with soft shimmering reflections */}
      <View style={[styles.river, { backgroundColor: riverColor }]}>
        <View style={[styles.reflection, { backgroundColor: isDark ? 'rgba(125,211,252,0.22)' : 'rgba(255,255,255,0.38)' }]} />
        <View style={[styles.reflection2, { backgroundColor: isDark ? 'rgba(253,230,138,0.18)' : 'rgba(255,255,255,0.28)' }]} />
      </View>

      {/* Active Pod Details Strip + Prev/Next Controls */}
      {activeEvent ? (
        <View style={[styles.activeCard, { backgroundColor: palette.surface, borderColor: palette.border }]}>
          <Pressable onPress={() => snapToIndex(safeIndex - 1)} style={[styles.navBtn, { borderColor: palette.border }]} hitSlop={8}>
            <Text style={{ color: palette.text, fontWeight: '900' }}>‹</Text>
          </Pressable>
          <Pressable style={{ flex: 1 }} onPress={() => onSelectEvent(activeEvent)}>
            <Text style={[styles.activeTitle, { color: palette.text }]} numberOfLines={1}>
              {activeEvent.title}
            </Text>
            <Text style={{ color: palette.textMuted, fontSize: 11.5 }} numberOfLines={1}>
              {activeEvent.club_name || 'Club'} · {activeEvent.venue} · {formatPrice(activeEvent.price_paise)} · {activeEvent.seats_remaining} left
            </Text>
          </Pressable>
          <Pressable onPress={() => snapToIndex(safeIndex + 1)} style={[styles.navBtn, { borderColor: palette.border }]} hitSlop={8}>
            <Text style={{ color: palette.text, fontWeight: '900' }}>›</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  scene: { borderRadius: 22, borderWidth: 1.5, overflow: 'hidden', position: 'relative', alignItems: 'center', paddingTop: 14 },
  skyBand: { position: 'absolute', top: '34%', left: 0, right: 0, bottom: 0 },
  celestial: { position: 'absolute', top: 18, right: 26, width: 32, height: 32, borderRadius: 16, opacity: 0.9 },
  skylineRow: { position: 'absolute', bottom: 98, left: 0, right: 0, flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-around', opacity: 0.55 },
  building: { width: 24, borderTopLeftRadius: 3, borderTopRightRadius: 3 },
  wheelWrap: { position: 'relative', zIndex: 3 },
  legLeft: { position: 'absolute', bottom: 6, left: 102, width: 6, height: 140, transform: [{ rotate: '18deg' }] },
  legRight: { position: 'absolute', bottom: 6, right: 102, width: 6, height: 140, transform: [{ rotate: '-18deg' }] },
  rim: { position: 'absolute', borderWidth: 4 },
  innerRim: { position: 'absolute', borderWidth: 1.5, borderStyle: 'dashed' },
  hub: { position: 'absolute', width: 24, height: 24, borderRadius: 12, zIndex: 12 },
  pod: { position: 'absolute', width: 48, height: 36, borderRadius: 12, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 3 },
  podRoof: { position: 'absolute', top: 0, left: 0, right: 0, height: 5 },
  podText: { fontSize: 8.5, fontWeight: '800', marginTop: 3 },
  river: { width: '100%', height: 28, marginTop: -8, zIndex: 2, justifyContent: 'center', gap: 5, paddingHorizontal: 30 },
  reflection: { height: 3, width: '58%', borderRadius: 2, alignSelf: 'center' },
  reflection2: { height: 2, width: '34%', borderRadius: 2, alignSelf: 'flex-end' },
  activeCard: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 11, width: '100%', borderTopWidth: 1, zIndex: 8 },
  navBtn: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  activeTitle: { fontSize: 15, fontWeight: '800' },
});
