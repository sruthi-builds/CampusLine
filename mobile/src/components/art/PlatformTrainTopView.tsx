import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Svg, { Circle, Line, Path, Rect } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';

interface Props {
  isDark: boolean;
  clubName: string;
  accentColor: string;
  forumCount: number;
  eventCount: number;
  onOpenForums: () => void;
  onOpenEvents: () => void;
}

/**
 * Section 12.4: Top-down architectural Club Platform & Train scene.
 * Left 30%: Sleek top-down express train on wooden sleepers & steel rails (partly cropped at left).
 * Right 70%: Station platform floor with two tactile interactive floor tiles: Forums & Events.
 */
export const PlatformTrainTopView: React.FC<Props> = ({
  isDark,
  clubName,
  accentColor,
  forumCount,
  eventCount,
  onOpenForums,
  onOpenEvents,
}) => {
  return (
    <View style={[styles.container, { backgroundColor: isDark ? '#0B1226' : '#E2D8C8' }]}>
      {/* LEFT 30%: Top-view Train on Rails (partly cropped at left edge) */}
      <View style={styles.trainTrackZone}>
        <Svg width="100%" height="100%" viewBox="0 0 120 460" preserveAspectRatio="xMaxYMid slice">
          {/* Gravel Ballast Bed */}
          <Rect x="0" y="0" width="120" height="460" fill={isDark ? '#070B16' : '#64748B'} />
          {/* Wooden Track Sleepers */}
          {Array.from({ length: 24 }, (_, i) => (
            <Rect
              key={i}
              x="6"
              y={i * 20}
              width="108"
              height="7"
              rx="2"
              fill={isDark ? '#1E293B' : '#475569'}
            />
          ))}
          {/* Gleaming Parallel Steel Rails */}
          <Rect x="16" y="0" width="5" height="460" fill={isDark ? '#94A3B8' : '#CBD5E1'} />
          <Rect x="100" y="0" width="5" height="460" fill={isDark ? '#94A3B8' : '#CBD5E1'} />

          {/* Train Carriages (top-down, partly cut off on left!) */}
          {/* Carriage 1 */}
          <Rect x="-22" y="14" width="114" height="196" rx="18" fill={isDark ? '#1E293B' : '#1E3A5F'} stroke={accentColor} strokeWidth="3.5" />
          <Rect x="-6" y="34" width="72" height="156" rx="10" fill={isDark ? '#0F172A' : '#2B4C7E'} />
          {/* Roof Skylight Glows */}
          <Rect x="12" y="54" width="36" height="46" rx="6" fill={isDark ? '#FDE68A' : '#BAE6FD'} opacity={isDark ? 0.75 : 0.85} />
          <Rect x="12" y="118" width="36" height="46" rx="6" fill={isDark ? '#38BDF8' : '#E0F2FE'} opacity={isDark ? 0.72 : 0.85} />
          {/* Boarding Door Strip Facing Platform */}
          <Rect x="88" y="84" width="7" height="48" rx="3" fill="#FBBF24" />

          {/* Vestibule Coupler */}
          <Rect x="2" y="210" width="68" height="24" rx="4" fill="#334155" />
          <Line x1="12" y1="222" x2="60" y2="222" stroke="#94A3B8" strokeWidth="2" strokeDasharray="4 4" />

          {/* Carriage 2 */}
          <Rect x="-22" y="234" width="114" height="212" rx="18" fill={isDark ? '#1E293B' : '#1E3A5F'} stroke={accentColor} strokeWidth="3.5" />
          <Rect x="-6" y="254" width="72" height="172" rx="10" fill={isDark ? '#0F172A' : '#2B4C7E'} />
          <Rect x="12" y="274" width="36" height="52" rx="6" fill={isDark ? '#FDE68A' : '#BAE6FD'} opacity={isDark ? 0.75 : 0.85} />
          <Rect x="12" y="344" width="36" height="52" rx="6" fill={isDark ? '#38BDF8' : '#E0F2FE'} opacity={isDark ? 0.72 : 0.85} />
          <Rect x="88" y="308" width="7" height="48" rx="3" fill="#FBBF24" />
        </Svg>
        <View style={styles.platformEdgeYellow} />
      </View>

      {/* RIGHT 70%: Grand Station Platform Floor with Two Tiles (Forums & Events) */}
      <View style={[styles.platformFloor, { backgroundColor: isDark ? '#121C38' : '#F3ECE0' }]}>
        {/* Subtle Top-Down Platform Tile Grid Lines */}
        <View style={styles.stationSign}>
          <Text style={[styles.platformLabel, { color: isDark ? '#FBBF24' : '#92400E' }]}>
            PLATFORM 1 · {clubName.toUpperCase()}
          </Text>
          <Text style={{ fontSize: 12, color: isDark ? '#94A3B8' : '#64748B', marginTop: 2 }}>
            Board the train for club forums, or take the promenade to the Ferris Wheel
          </Text>
        </View>

        {/* Floor Tile 1: FORUMS (steps inside the train!) */}
        <TouchableOpacity
          activeOpacity={0.86}
          onPress={onOpenForums}
          style={[
            styles.floorTile,
            {
              backgroundColor: isDark ? '#1A274A' : '#FFFFFF',
              borderColor: accentColor,
            },
          ]}
        >
          <View style={styles.tileTopRow}>
            <View style={[styles.tileBadge, { backgroundColor: `${accentColor}22` }]}>
              <Ionicons name="train" size={24} color={accentColor} />
            </View>
            <View style={styles.doorHint}>
              <Ionicons name="arrow-back" size={14} color="#F59E0B" />
              <Text style={{ color: '#F59E0B', fontWeight: '800', fontSize: 11 }}>BOARD TRAIN</Text>
            </View>
          </View>
          <Text style={[styles.tileTitle, { color: isDark ? '#F8FAFC' : '#0F172A' }]}>Forums</Text>
          <Text style={[styles.tileDesc, { color: isDark ? '#94A3B8' : '#475569' }]}>
            Step inside the express carriage — departure board with Public, Private & Hidden forums.
          </Text>
          <View style={styles.tileFooter}>
            <Text style={{ fontWeight: '800', color: accentColor, fontSize: 13 }}>
              {forumCount} accessible {forumCount === 1 ? 'forum' : 'forums'}
            </Text>
            <Ionicons name="chevron-forward" size={18} color={accentColor} />
          </View>
        </TouchableOpacity>

        {/* Floor Tile 2: EVENTS (opens Ferris Wheel filtered to this club!) */}
        <TouchableOpacity
          activeOpacity={0.86}
          onPress={onOpenEvents}
          style={[
            styles.floorTile,
            {
              backgroundColor: isDark ? '#1A274A' : '#FFFFFF',
              borderColor: '#0EA5E9',
            },
          ]}
        >
          <View style={styles.tileTopRow}>
            <View style={[styles.tileBadge, { backgroundColor: 'rgba(14,165,233,0.16)' }]}>
              <Svg width={26} height={26} viewBox="0 0 28 28">
                <Circle cx="14" cy="14" r="10" fill="none" stroke="#0EA5E9" strokeWidth="2.2" />
                <Circle cx="14" cy="14" r="3" fill="#0EA5E9" />
                <Line x1="14" y1="4" x2="14" y2="24" stroke="#0EA5E9" strokeWidth="1.5" />
                <Line x1="4" y1="14" x2="24" y2="14" stroke="#0EA5E9" strokeWidth="1.5" />
                <Path d="M8 25 L14 14 L20 25" stroke="#0EA5E9" strokeWidth="1.8" fill="none" />
              </Svg>
            </View>
            <View style={styles.doorHint}>
              <Text style={{ color: '#0EA5E9', fontWeight: '800', fontSize: 11 }}>FERRIS WHEEL</Text>
              <Ionicons name="arrow-forward" size={14} color="#0EA5E9" />
            </View>
          </View>
          <Text style={[styles.tileTitle, { color: isDark ? '#F8FAFC' : '#0F172A' }]}>Events</Text>
          <Text style={[styles.tileDesc, { color: isDark ? '#94A3B8' : '#475569' }]}>
            Spin the London Eye Ferris Wheel filtered straight to {clubName}’s events.
          </Text>
          <View style={styles.tileFooter}>
            <Text style={{ fontWeight: '800', color: '#0EA5E9', fontSize: 13 }}>
              {eventCount} club {eventCount === 1 ? 'event' : 'events'}
            </Text>
            <Ionicons name="chevron-forward" size={18} color="#0EA5E9" />
          </View>
        </TouchableOpacity>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    minHeight: 430,
    borderRadius: 24,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(148,163,184,0.22)',
  },
  trainTrackZone: {
    width: '30%',
    position: 'relative',
  },
  platformEdgeYellow: {
    position: 'absolute',
    right: 0,
    top: 0,
    bottom: 0,
    width: 6,
    backgroundColor: '#F59E0B',
  },
  platformFloor: {
    width: '70%',
    padding: 16,
    justifyContent: 'center',
    gap: 14,
  },
  stationSign: {
    marginBottom: 4,
  },
  platformLabel: {
    fontSize: 11,
    fontWeight: '900',
    letterSpacing: 1.4,
  },
  floorTile: {
    borderRadius: 20,
    padding: 16,
    borderWidth: 2,
    shadowColor: '#000',
    shadowOpacity: 0.12,
    shadowRadius: 10,
    elevation: 4,
  },
  tileTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  tileBadge: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  doorHint: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  tileTitle: {
    fontSize: 20,
    fontWeight: '900',
    marginBottom: 4,
  },
  tileDesc: {
    fontSize: 12.5,
    lineHeight: 18,
  },
  tileFooter: {
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
});
