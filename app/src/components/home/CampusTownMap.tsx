import React, { useState } from 'react';
import {
  Image,
  LayoutChangeEvent,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

const TOWN_MAP_IMAGE = require('../../../assets/home/campus_town_map.jpg');

// Natural dimensions of optimized campus_town_map.jpg.
const MAP_NAT_W = 864;
const MAP_NAT_H = 1152;

export type TownDestinationId =
  | 'clubs'
  | 'events'
  | 'forums'
  | 'messages'
  | 'calendar'
  | 'profile'
  | 'teams'
  | 'wallet'
  | 'notices';

interface TownHotspot {
  id: TownDestinationId;
  label: string;
  building: string;
  x: number; // Normalized 0..1 on the source artwork
  y: number; // Normalized 0..1 on the source artwork
  dotColor: string;
  align?: 'center' | 'left' | 'right';
}

// Visually verified on campus_grid_check.jpg so every pill sits cleanly at each building apron.
const TOWN_HOTSPOTS: readonly TownHotspot[] = [
  { id: 'notices', label: 'Notices', building: 'Administration Building', x: 0.22, y: 0.34, dotColor: '#FDBA74', align: 'center' },
  { id: 'calendar', label: 'Calendar', building: 'Clock Tower', x: 0.5, y: 0.365, dotColor: '#FDE047', align: 'center' },
  { id: 'profile', label: 'Profile', building: 'Library', x: 0.79, y: 0.345, dotColor: '#C4B5FD', align: 'center' },
  { id: 'forums', label: 'Forums', building: 'Newspaper Office', x: 0.17, y: 0.61, dotColor: '#FBBF24', align: 'left' },
  { id: 'teams', label: 'Teams', building: 'Campus Garden', x: 0.5, y: 0.56, dotColor: '#86EFAC', align: 'center' },
  { id: 'messages', label: 'Messages', building: 'Post Office', x: 0.84, y: 0.585, dotColor: '#93C5FD', align: 'right' },
  { id: 'clubs', label: 'Clubs', building: 'Railway Station', x: 0.24, y: 0.785, dotColor: '#D8B4FE', align: 'center' },
  { id: 'events', label: 'Events', building: 'Riverside Ferris Wheel', x: 0.64, y: 0.855, dotColor: '#FBBF24', align: 'center' },
  { id: 'wallet', label: 'Wallet', building: 'Ticket Arcade', x: 0.86, y: 0.905, dotColor: '#FDBA74', align: 'right' },
];

interface CampusTownMapProps {
  unreadNotices?: number;
  isDark?: boolean;
  fullScreen?: boolean;
  showHotspots?: boolean;
  hiddenIds?: readonly TownDestinationId[];
  labelOverrides?: Partial<Record<TownDestinationId, { label: string; building: string; dotColor?: string }>>;
  onSelect: (destination: TownDestinationId) => void;
}

/**
 * Full-screen interactive dusk/twilight illustrated university town.
 * Computes exact resizeMode="cover" crop offsets so all building hotspots stay
 * pixel-locked to their corresponding architecture on any phone, tablet, or web ratio.
 */
export function CampusTownMap({
  unreadNotices = 0,
  isDark = false,
  fullScreen = true,
  showHotspots = true,
  hiddenIds,
  labelOverrides,
  onSelect,
}: CampusTownMapProps) {
  const [size, setSize] = useState({ width: 0, height: 0 });

  const handleLayout = (e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width > 0 && height > 0 && (Math.abs(width - size.width) > 1 || Math.abs(height - size.height) > 1)) {
      setSize({ width, height });
    }
  };

  // Match React Native's resizeMode="cover" centering math identically.
  const coverScale =
    size.width > 0 && size.height > 0
      ? Math.max(size.width / MAP_NAT_W, size.height / MAP_NAT_H)
      : 1;
  const drawW = MAP_NAT_W * coverScale;
  const drawH = MAP_NAT_H * coverScale;
  const offsetX = (size.width - drawW) / 2;
  const offsetY = (size.height - drawH) / 2;

  const compact = size.width > 0 && size.width < 360;
  const estPinW = compact ? 64 : 72;
  const estPinH = compact ? 24 : 26;

  return (
    <View style={[styles.frame, fullScreen && styles.fullFrame]} onLayout={handleLayout}>
      <Image
        source={TOWN_MAP_IMAGE}
        style={styles.image}
        resizeMode="cover"
        accessibilityLabel="CampusLine interactive town map"
      />
      {/* Gentle atmospheric theme veil without hiding warm windows or pathways */}
      <View
        pointerEvents="none"
        style={[
          styles.moodOverlay,
          { backgroundColor: isDark ? 'rgba(6, 9, 26, 0.24)' : 'rgba(255, 224, 190, 0.03)' },
        ]}
      />

      {showHotspots && size.width > 0 && size.height > 0
        ? TOWN_HOTSPOTS.filter((spot) => !hiddenIds?.includes(spot.id)).map((spot) => {
            const override = labelOverrides?.[spot.id];
            const spotLabel = override?.label ?? spot.label;
            const spotBuilding = override?.building ?? spot.building;
            const spotDot = override?.dotColor ?? spot.dotColor;
            const rawX = offsetX + spot.x * drawW;
            const rawY = offsetY + spot.y * drawH;

            const shiftX =
              spot.align === 'left'
                ? -14
                : spot.align === 'right'
                ? -(estPinW - 14)
                : -estPinW / 2;
            const left = Math.max(8, Math.min(size.width - estPinW - 8, rawX + shiftX));
            const top = Math.max(84, Math.min(size.height - estPinH - 22, rawY - estPinH / 2));

            const showBadge = spot.id === 'notices' && unreadNotices > 0;

            return (
              <Pressable
                key={spot.id}
                onPress={() => onSelect(spot.id)}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel={`${spotBuilding}: open ${spotLabel}`}
                style={({ pressed }) => [
                  styles.pin,
                  {
                    left,
                    top,
                    minWidth: estPinW,
                    height: estPinH,
                    opacity: pressed ? 0.8 : 1,
                    transform: [{ scale: pressed ? 0.93 : 1 }],
                    borderColor: `${spotDot}CC`,
                  },
                ]}
              >
                <View style={[styles.dot, { backgroundColor: spotDot }]} />
                <Text style={[styles.pinText, compact && styles.pinTextCompact]} numberOfLines={1}>
                  {spotLabel}
                </Text>
                {showBadge ? (
                  <View style={styles.badge}>
                    <Text style={styles.badgeText}>{unreadNotices > 9 ? '9+' : unreadNotices}</Text>
                  </View>
                ) : null}
              </Pressable>
            );
          })
        : null}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    width: '100%',
    aspectRatio: MAP_NAT_W / MAP_NAT_H,
    overflow: 'hidden',
    position: 'relative',
    backgroundColor: '#121536',
  },
  fullFrame: {
    flex: 1,
    aspectRatio: undefined,
  },
  image: {
    width: '100%',
    height: '100%',
  },
  moodOverlay: {
    ...StyleSheet.absoluteFillObject,
  },
  pin: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 9,
    borderRadius: 999,
    backgroundColor: 'rgba(12, 15, 38, 0.78)',
    borderWidth: 1.2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.48,
    shadowRadius: 6,
    elevation: 7,
  },
  dot: {
    width: 6.5,
    height: 6.5,
    borderRadius: 3.5,
  },
  pinText: {
    color: '#FFFFFF',
    fontSize: 10.5,
    fontWeight: '800',
    letterSpacing: 0.25,
  },
  pinTextCompact: {
    fontSize: 9.5,
  },
  badge: {
    backgroundColor: '#EF4444',
    borderRadius: 999,
    minWidth: 15,
    height: 15,
    paddingHorizontal: 3,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: '900',
  },
});
