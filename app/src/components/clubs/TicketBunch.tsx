import React from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useTheme } from '@/context/ThemeContext';
import type { ClubSummary } from '@/types/clubs';
import { getAccessibleAccentTextColor, isValidHexColor } from './formatters';

/**
 * UI-ready joining mode helper.
 *
 * IMPORTANT: The current Stage 2A database (`0002_stage2_clubs`) only supports
 * application-based joining (no `joining_mode` column exists yet), so every active
 * non-member student ticket honestly renders `APPLY`. Once the approved backend schema
 * extension adds `joining_mode: 'open' | 'application'`, pass it here to display `JOIN`.
 */
export type ClubJoiningMode = 'open' | 'application';

export function getClubActionLabel(
  club: ClubSummary,
  isFaculty: boolean,
  joiningMode: ClubJoiningMode = 'application'
): string {
  if (!club.is_active) return 'CLOSED';
  if (club.my_roles.length > 0) return 'MEMBER';
  if (isFaculty) return 'VIEW';
  return joiningMode === 'open' ? 'JOIN' : 'APPLY';
}

interface TicketBunchProps {
  club: ClubSummary;
  joiningMode?: ClubJoiningMode;
  onSelect: (club: ClubSummary) => void;
  onToggleFollow?: (club: ClubSummary) => void;
  followBusy?: boolean;
  isFaculty?: boolean;
  index?: number;
}

/**
 * Physical stacked ticket bunch resting on the wooden ticket-counter table.
 * Each club has a visually distinct colour band, slight natural angle, brass clip/band,
 * perforated notches, and interactive Follow chip.
 */
export function TicketBunch({
  club,
  joiningMode = 'application',
  onSelect,
  onToggleFollow,
  followBusy = false,
  isFaculty = false,
  index = 0,
}: TicketBunchProps) {
  const { palette, resolved } = useTheme();
  const isDark = resolved === 'dark';

  const accent = isValidHexColor(club.ticket_color) ? club.ticket_color : palette.primary;
  const isMember = club.my_roles.length > 0;
  const stubLabel = getClubActionLabel(club, isFaculty, joiningMode);
  const paperBase = isDark ? '#1D2D3D' : '#FFFDF8';
  const paperBack1 = isDark ? '#162432' : '#F2ECE1';
  const paperBack2 = isDark ? '#101C28' : '#E5DCCB';
  const accentText = getAccessibleAccentTextColor(accent, paperBase, isDark);
  const brass = isDark ? '#F0B65A' : '#C88B28';
  // Subtle natural desk angle per bunch so the counter feels hand-placed, never rigid.
  const deskTilt = index % 3 === 0 ? '-0.7deg' : index % 3 === 1 ? '0.6deg' : '-0.3deg';

  return (
    <View style={[styles.bunchWrapper, { transform: [{ rotate: deskTilt }] }]}>
      {/* Tabletop contact shadow */}
      <View
        style={[
          styles.tableShadow,
          { backgroundColor: isDark ? 'rgba(0,0,0,0.45)' : 'rgba(60,34,14,0.22)' },
        ]}
      />

      {/* Stacked under-tickets */}
      <View
        style={[
          styles.stackCardBack2,
          { backgroundColor: paperBack2, borderColor: `${accent}66` },
        ]}
      />
      <View
        style={[
          styles.stackCardBack1,
          { backgroundColor: paperBack1, borderColor: `${accent}99` },
        ]}
      />

      {/* Top interactive physical ticket */}
      <Pressable
        onPress={() => onSelect(club)}
        accessibilityRole="button"
        accessibilityLabel={`${club.name} ticket bunch, ${stubLabel}`}
        style={({ pressed }) => [
          styles.topTicketPressable,
          { transform: [{ scale: pressed ? 0.975 : 1 }] },
        ]}
      >
        <View
          style={[
            styles.ticketRow,
            {
              backgroundColor: paperBase,
              borderColor: club.is_following ? accent : isDark ? '#35506A' : '#C9BFA9',
            },
          ]}
        >
          {/* Brass bunch clip across top-left edge */}
          <View style={[styles.brassClip, { backgroundColor: brass }]} />

          {/* Left colour rail */}
          <View style={[styles.colorRail, { backgroundColor: accent }]} />

          {/* Main ticket face */}
          <View style={styles.mainBody}>
            <View style={styles.badgeRow}>
              <View
                style={[
                  styles.categoryPill,
                  { backgroundColor: `${accent}20`, borderColor: `${accent}66` },
                ]}
              >
                <Text style={[styles.categoryText, { color: accentText }]} numberOfLines={1}>
                  {club.category.toUpperCase()}
                </Text>
              </View>
              {club.last_visited_at ? (
                <Text style={[styles.metaTag, { color: palette.accent }]}>★ RECENT</Text>
              ) : null}
              {!club.is_active ? (
                <Text style={[styles.metaTag, { color: palette.danger }]}>INACTIVE</Text>
              ) : isMember ? (
                <Text style={[styles.metaTag, { color: palette.success }]}>OFFICIAL</Text>
              ) : club.is_following ? (
                <Text style={[styles.metaTag, { color: palette.primary }]}>FOLLOWING</Text>
              ) : null}
            </View>

            <Text style={[styles.clubName, { color: palette.text }]} numberOfLines={1}>
              {club.name}
            </Text>
            <Text style={[styles.tagline, { color: palette.textMuted }]} numberOfLines={2}>
              {club.short_tagline || 'Tap to have the attendant tear your ticket.'}
            </Text>

            <View style={styles.footerRow}>
              <Text style={[styles.counts, { color: palette.textMuted }]}>
                {club.member_count} {club.member_count === 1 ? 'member' : 'members'} ·{' '}
                {club.follower_count} {club.follower_count === 1 ? 'follower' : 'followers'}
              </Text>
              {onToggleFollow && (club.is_active || club.is_following) ? (
                <Pressable
                  onPress={(e) => {
                    e.stopPropagation();
                    if (!followBusy) onToggleFollow(club);
                  }}
                  hitSlop={8}
                  disabled={followBusy}
                  style={[
                    styles.followChip,
                    {
                      backgroundColor: club.is_following ? `${accent}22` : isDark ? '#24384C' : '#EFE8DA',
                      borderColor: club.is_following ? accent : isDark ? '#3B5672' : '#C9BFA9',
                      opacity: followBusy ? 0.55 : 1,
                    },
                  ]}
                >
                  <Text
                    style={{
                      color: club.is_following ? accentText : palette.text,
                      fontSize: 11,
                      fontWeight: '700',
                    }}
                  >
                    {club.is_following ? 'Following ✓' : '+ Follow'}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>

          {/* Perforated tear seam with semicircle notches */}
          <View style={styles.seamWrap}>
            <View
              style={[
                styles.notchTop,
                {
                  backgroundColor: isDark ? '#3E2716' : '#80512D',
                  borderColor: club.is_following ? accent : isDark ? '#35506A' : '#C9BFA9',
                },
              ]}
            />
            <View style={[styles.dashedSeam, { borderColor: isDark ? '#45607B' : '#C6B8A1' }]} />
            <View
              style={[
                styles.notchBottom,
                {
                  backgroundColor: isDark ? '#3E2716' : '#80512D',
                  borderColor: club.is_following ? accent : isDark ? '#35506A' : '#C9BFA9',
                },
              ]}
            />
          </View>

          {/* Right stub */}
          <View style={[styles.stub, { backgroundColor: `${accent}1A` }]}>
            <Text style={[styles.stubSerial, { color: palette.textMuted }]}>
              NO. {club.slug.slice(0, 4).toUpperCase()}
            </Text>
            <View
              style={[
                styles.stampBox,
                { borderColor: club.is_active ? accent : palette.danger },
              ]}
            >
              <Text
                style={[
                  styles.stubAction,
                  { color: club.is_active ? accentText : palette.danger },
                ]}
              >
                {stubLabel}
              </Text>
            </View>
            <Text style={[styles.stubHint, { color: palette.textMuted }]}>TEAR →</Text>
          </View>
        </View>
      </Pressable>
    </View>
  );
}

/**
 * Blank ticket pad placed on the counter exclusively for faculty/management accounts.
 * Routes safely to the Workstream B placeholder without implementing management logic here.
 */
export function BlankCreateClubTicket({ onPress }: { onPress: () => void }) {
  const { palette, resolved } = useTheme();
  const isDark = resolved === 'dark';

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel="Create a Club (Faculty & Management)"
      style={({ pressed }) => [
        styles.blankTicket,
        {
          borderColor: isDark ? '#F0B65A' : '#B57920',
          backgroundColor: isDark ? 'rgba(29,45,61,0.92)' : 'rgba(255,253,248,0.96)',
          opacity: pressed ? 0.88 : 1,
        },
      ]}
    >
      <View style={styles.blankInner}>
        <View
          style={[
            styles.blankIconBox,
            { backgroundColor: isDark ? 'rgba(240,182,90,0.18)' : 'rgba(181,121,32,0.14)' },
          ]}
        >
          <Text style={[styles.blankPlus, { color: isDark ? '#F0B65A' : '#9B6516' }]}>＋</Text>
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={[styles.blankTitle, { color: palette.text }]}>
            Blank Ticket Pad · Create a Club
          </Text>
          <Text style={[styles.blankSub, { color: palette.textMuted }]}>
            Reserved for faculty & management (opens management workspace)
          </Text>
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bunchWrapper: {
    position: 'relative',
    paddingBottom: 12,
    paddingRight: 10,
  },
  tableShadow: {
    position: 'absolute',
    top: 12,
    left: 10,
    right: -2,
    bottom: 0,
    borderRadius: 16,
  },
  stackCardBack2: {
    position: 'absolute',
    top: 8,
    left: 8,
    right: 2,
    bottom: 4,
    borderRadius: 14,
    borderWidth: 1,
  },
  stackCardBack1: {
    position: 'absolute',
    top: 4,
    left: 4,
    right: 6,
    bottom: 8,
    borderRadius: 14,
    borderWidth: 1,
  },
  topTicketPressable: {
    zIndex: 2,
  },
  ticketRow: {
    flexDirection: 'row',
    borderRadius: 14,
    borderWidth: 1.5,
    overflow: 'hidden',
    minHeight: 118,
    position: 'relative',
  },
  brassClip: {
    position: 'absolute',
    top: 0,
    left: 22,
    width: 24,
    height: 6,
    borderBottomLeftRadius: 4,
    borderBottomRightRadius: 4,
    zIndex: 5,
  },
  colorRail: { width: 9 },
  mainBody: {
    flex: 1,
    paddingVertical: 13,
    paddingHorizontal: 12,
    gap: 5,
    justifyContent: 'space-between',
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  categoryPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
    maxWidth: 132,
  },
  categoryText: { fontSize: 9.5, fontWeight: '800', letterSpacing: 0.6 },
  metaTag: { fontSize: 9.5, fontWeight: '800', letterSpacing: 0.5 },
  clubName: { fontSize: 16, fontWeight: '800', letterSpacing: -0.2 },
  tagline: { fontSize: 12, lineHeight: 16.5 },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginTop: 2,
    flexWrap: 'wrap',
  },
  counts: { fontSize: 11, fontWeight: '600' },
  followChip: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  seamWrap: {
    width: 14,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  dashedSeam: {
    position: 'absolute',
    top: 12,
    bottom: 12,
    borderLeftWidth: 1.5,
    borderStyle: 'dashed',
  },
  notchTop: {
    position: 'absolute',
    top: -9,
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 1.5,
  },
  notchBottom: {
    position: 'absolute',
    bottom: -9,
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 1.5,
  },
  stub: {
    width: 82,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 5,
    gap: 5,
  },
  stubSerial: { fontSize: 8.5, fontWeight: '700', letterSpacing: 0.7 },
  stampBox: {
    borderWidth: 1.8,
    borderRadius: 5,
    paddingHorizontal: 6,
    paddingVertical: 2,
    transform: [{ rotate: '-4deg' }],
  },
  stubAction: { fontSize: 11.5, fontWeight: '900', letterSpacing: 0.7 },
  stubHint: { fontSize: 9, fontWeight: '700', letterSpacing: 0.4 },
  blankTicket: {
    borderRadius: 14,
    borderWidth: 2,
    borderStyle: 'dashed',
    padding: 13,
  },
  blankInner: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  blankIconBox: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  blankPlus: { fontSize: 24, fontWeight: '800' },
  blankTitle: { fontSize: 14.5, fontWeight: '800' },
  blankSub: { fontSize: 11.5, lineHeight: 16 },
});
