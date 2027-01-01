import React from 'react';
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  StyleProp,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  ViewStyle,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';

/**
 * Unified Dark Navy & Restrained Warm Gold design tokens for the CampusLine
 * Founder Command Centre — harmonizes with the midnight-and-brass palette of
 * CampusLine's Alpine Express and Riverside 3D environments while providing a
 * calm, authoritative, high-contrast administrative workspace.
 */
export const FOUNDER_PALETTE = {
  // Deep navy / charcoal foundation
  bgBase: '#060A15',
  bgMid: '#0A1021',
  bgDeep: '#0E1730',
  sidebarBg: 'rgba(8, 13, 27, 0.88)',
  headerBg: 'rgba(9, 15, 31, 0.82)',

  // Layered glassmorphism surfaces
  surface: 'rgba(15, 23, 44, 0.78)',
  surfaceStrong: 'rgba(18, 28, 52, 0.90)',
  surfaceNested: 'rgba(8, 13, 27, 0.68)',
  surfaceHover: 'rgba(26, 38, 70, 0.72)',

  // Borders & specular hairlines
  border: 'rgba(148, 163, 184, 0.16)',
  borderSubtle: 'rgba(148, 163, 184, 0.10)',
  borderGold: 'rgba(217, 167, 74, 0.34)',
  specularTop: 'rgba(255, 255, 255, 0.10)',

  // Restrained warm gold accent
  gold: '#D9A74A',
  goldLight: '#F0CE7E',
  goldMuted: '#B68938',
  goldSoft: 'rgba(217, 167, 74, 0.13)',
  goldSoftStrong: 'rgba(217, 167, 74, 0.22)',
  onGold: '#0A0F1E',

  // High-contrast ink hierarchy (WCAG AA+)
  text: '#F8FAFC',
  textSecondary: '#CBD5E1',
  textMuted: '#8B9BB4',

  // Semantic statuses
  emerald: '#34D399',
  emeraldSolid: '#059669',
  emeraldSoft: 'rgba(16, 185, 129, 0.14)',
  emeraldBorder: 'rgba(52, 211, 153, 0.34)',

  amber: '#FBBF24',
  amberSolid: '#D97706',
  amberSoft: 'rgba(245, 158, 11, 0.14)',
  amberBorder: 'rgba(251, 191, 36, 0.34)',

  crimson: '#F87171',
  crimsonSolid: '#DC2626',
  crimsonSoft: 'rgba(239, 68, 68, 0.14)',
  crimsonBorder: 'rgba(248, 113, 113, 0.36)',

  sky: '#38BDF8',
  skySoft: 'rgba(56, 189, 248, 0.13)',
  skyBorder: 'rgba(56, 189, 248, 0.30)',

  slateSoft: 'rgba(148, 163, 184, 0.14)',
  slateBorder: 'rgba(148, 163, 184, 0.26)',
} as const;

const WEB_GLASS_20 =
  Platform.OS === 'web'
    ? ({
        backdropFilter: 'blur(20px) saturate(145%)',
        WebkitBackdropFilter: 'blur(20px) saturate(145%)',
      } as any)
    : null;

/**
 * Refined Dark Navy & Charcoal Atmospheric Backdrop.
 * Replaces unrelated illustrated backgrounds with restrained midnight gradients,
 * warm brass-gold horizon ambience, and subtle architectural depth.
 */
export const FounderCommandBackdrop: React.FC = () => {
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <LinearGradient
        colors={['#050914', '#091124', '#0D1730', '#070C1A']}
        locations={[0, 0.38, 0.74, 1]}
        start={{ x: 0.1, y: 0 }}
        end={{ x: 0.9, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
      {/* Restrained warm gold ambient vignette (upper right) */}
      <LinearGradient
        colors={['rgba(217, 167, 74, 0.11)', 'rgba(217, 167, 74, 0.03)', 'rgba(217, 167, 74, 0)']}
        start={{ x: 1, y: 0 }}
        end={{ x: 0.35, y: 0.55 }}
        style={styles.topRightGlow}
      />
      {/* Cool deep alpine sapphire atmospheric depth (lower left) */}
      <LinearGradient
        colors={['rgba(56, 130, 216, 0.09)', 'rgba(56, 130, 216, 0.02)', 'rgba(56, 130, 216, 0)']}
        start={{ x: 0, y: 1 }}
        end={{ x: 0.65, y: 0.45 }}
        style={styles.bottomLeftGlow}
      />
      {/* Subtle precision hairline horizon divider */}
      <View style={styles.subtleHorizonLine} />
    </View>
  );
};

interface CommandCardProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  accentTone?: 'default' | 'gold' | 'crimson' | 'emerald' | 'amber' | 'sky';
  padded?: boolean;
}

export const CommandCard: React.FC<CommandCardProps> = ({
  children,
  style,
  accentTone = 'default',
  padded = true,
}) => {
  const borderColor =
    accentTone === 'gold'
      ? FOUNDER_PALETTE.borderGold
      : accentTone === 'crimson'
      ? FOUNDER_PALETTE.crimsonBorder
      : accentTone === 'emerald'
      ? FOUNDER_PALETTE.emeraldBorder
      : accentTone === 'amber'
      ? FOUNDER_PALETTE.amberBorder
      : accentTone === 'sky'
      ? FOUNDER_PALETTE.skyBorder
      : FOUNDER_PALETTE.border;

  return (
    <View
      style={[
        styles.card,
        { borderColor },
        padded && styles.cardPadded,
        WEB_GLASS_20,
        style,
      ]}
    >
      <View style={styles.cardSpecular} pointerEvents="none" />
      {children}
    </View>
  );
};

interface CommandMetricTileProps {
  label: string;
  value: number | string;
  sublabel?: string;
  icon: keyof typeof Ionicons.glyphMap;
  tone?: 'gold' | 'amber' | 'crimson' | 'emerald' | 'sky';
  active?: boolean;
  onPress?: () => void;
}

export const CommandMetricTile: React.FC<CommandMetricTileProps> = ({
  label,
  value,
  sublabel,
  icon,
  tone = 'gold',
  active = false,
  onPress,
}) => {
  const toneMap = {
    gold: { fg: FOUNDER_PALETTE.goldLight, bg: FOUNDER_PALETTE.goldSoft, border: FOUNDER_PALETTE.borderGold },
    amber: { fg: FOUNDER_PALETTE.amber, bg: FOUNDER_PALETTE.amberSoft, border: FOUNDER_PALETTE.amberBorder },
    crimson: { fg: FOUNDER_PALETTE.crimson, bg: FOUNDER_PALETTE.crimsonSoft, border: FOUNDER_PALETTE.crimsonBorder },
    emerald: { fg: FOUNDER_PALETTE.emerald, bg: FOUNDER_PALETTE.emeraldSoft, border: FOUNDER_PALETTE.emeraldBorder },
    sky: { fg: FOUNDER_PALETTE.sky, bg: FOUNDER_PALETTE.skySoft, border: FOUNDER_PALETTE.skyBorder },
  }[tone];

  return (
    <TouchableOpacity
      activeOpacity={0.82}
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : 'summary'}
      accessibilityLabel={`${label}: ${value}`}
      style={[
        styles.metricTile,
        {
          borderColor: active ? FOUNDER_PALETTE.borderGold : FOUNDER_PALETTE.border,
          backgroundColor: active ? 'rgba(21, 31, 58, 0.88)' : FOUNDER_PALETTE.surface,
        },
        WEB_GLASS_20,
      ]}
    >
      <View style={styles.metricTopRow}>
        <Text style={styles.metricLabel} numberOfLines={1}>
          {label}
        </Text>
        <View style={[styles.metricIconWrap, { backgroundColor: toneMap.bg, borderColor: toneMap.border }]}>
          <Ionicons name={icon} size={15} color={toneMap.fg} />
        </View>
      </View>
      <Text style={styles.metricValue}>{value}</Text>
      {sublabel ? (
        <Text style={styles.metricSublabel} numberOfLines={1}>
          {sublabel}
        </Text>
      ) : null}
    </TouchableOpacity>
  );
};

export type SemanticBadgeTone = 'gold' | 'emerald' | 'amber' | 'crimson' | 'sky' | 'slate';

export function statusToTone(status: string): SemanticBadgeTone {
  const s = (status || '').toLowerCase();
  if (s === 'active' || s === 'approved' || s === 'reviewed' || s === 'verified') return 'emerald';
  if (s === 'pending' || s === 'pending_id' || s === 'id_review' || s === 'retake' || s === 'pending_activation') return 'amber';
  if (s === 'open' || s === 'rejected' || s === 'disabled' || s === 'actioned' || s === 'suspended') return 'crimson';
  if (s === 'founder' || s === 'college_admin' || s === 'primary_college_admin') return 'gold';
  if (s === 'faculty' || s === 'student') return 'sky';
  return 'slate';
}

export const StatusBadge: React.FC<{
  label: string;
  tone?: SemanticBadgeTone;
  icon?: keyof typeof Ionicons.glyphMap;
}> = ({ label, tone, icon }) => {
  const resolved = tone ?? statusToTone(label);
  const palette = {
    gold: { bg: FOUNDER_PALETTE.goldSoft, border: FOUNDER_PALETTE.borderGold, fg: FOUNDER_PALETTE.goldLight },
    emerald: { bg: FOUNDER_PALETTE.emeraldSoft, border: FOUNDER_PALETTE.emeraldBorder, fg: FOUNDER_PALETTE.emerald },
    amber: { bg: FOUNDER_PALETTE.amberSoft, border: FOUNDER_PALETTE.amberBorder, fg: FOUNDER_PALETTE.amber },
    crimson: { bg: FOUNDER_PALETTE.crimsonSoft, border: FOUNDER_PALETTE.crimsonBorder, fg: FOUNDER_PALETTE.crimson },
    sky: { bg: FOUNDER_PALETTE.skySoft, border: FOUNDER_PALETTE.skyBorder, fg: FOUNDER_PALETTE.sky },
    slate: { bg: FOUNDER_PALETTE.slateSoft, border: FOUNDER_PALETTE.slateBorder, fg: FOUNDER_PALETTE.textSecondary },
  }[resolved];

  return (
    <View style={[styles.badge, { backgroundColor: palette.bg, borderColor: palette.border }]}>
      {icon ? <Ionicons name={icon} size={11} color={palette.fg} /> : null}
      <Text style={[styles.badgeText, { color: palette.fg }]}>{label.replace(/_/g, ' ').toUpperCase()}</Text>
    </View>
  );
};

export interface FilterChipOption<T extends string> {
  key: T;
  label: string;
  count?: number;
}

export function FilterChipBar<T extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: FilterChipOption<T>[];
  value: T;
  onChange: (next: T) => void;
  label?: string;
}) {
  return (
    <View style={styles.filterWrap}>
      {label ? <Text style={styles.filterGroupLabel}>{label}</Text> : null}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={Platform.OS === 'web' ? ({ touchAction: 'pan-x pan-y' } as any) : undefined}
        contentContainerStyle={styles.filterRow}
      >
        {options.map((opt) => {
          const active = opt.key === value;
          return (
            <TouchableOpacity
              key={opt.key}
              activeOpacity={0.8}
              onPress={() => onChange(opt.key)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={[
                styles.filterChip,
                active ? styles.filterChipActive : styles.filterChipIdle,
              ]}
            >
              <Text style={[styles.filterChipText, active && styles.filterChipTextActive]}>
                {opt.label}
              </Text>
              {typeof opt.count === 'number' ? (
                <View style={[styles.filterCountPill, active && styles.filterCountPillActive]}>
                  <Text style={[styles.filterCountText, active && styles.filterCountTextActive]}>
                    {opt.count}
                  </Text>
                </View>
              ) : null}
            </TouchableOpacity>
          );
        })}
      </ScrollView>
    </View>
  );
}

export const EmptyStateCard: React.FC<{
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
}> = ({ icon, title, description, actionLabel, onAction }) => (
  <CommandCard style={styles.emptyCard}>
    <View style={styles.emptyIconCircle}>
      <Ionicons name={icon} size={24} color={FOUNDER_PALETTE.goldLight} />
    </View>
    <Text style={styles.emptyTitle}>{title}</Text>
    <Text style={styles.emptyDesc}>{description}</Text>
    {actionLabel && onAction ? (
      <TouchableOpacity
        activeOpacity={0.82}
        onPress={onAction}
        accessibilityRole="button"
        style={styles.emptyActionBtn}
      >
        <Ionicons name="refresh" size={14} color={FOUNDER_PALETTE.goldLight} />
        <Text style={styles.emptyActionText}>{actionLabel}</Text>
      </TouchableOpacity>
    ) : null}
  </CommandCard>
);

export const LoadingStateCard: React.FC<{ label?: string }> = ({ label = 'Synchronizing live records…' }) => (
  <CommandCard style={styles.loadingCard}>
    <ActivityIndicator size="small" color={FOUNDER_PALETTE.gold} />
    <Text style={styles.loadingText}>{label}</Text>
  </CommandCard>
);

const styles = StyleSheet.create({
  topRightGlow: {
    position: 'absolute',
    top: -60,
    right: -60,
    width: '65%',
    height: '52%',
    borderRadius: 999,
  },
  bottomLeftGlow: {
    position: 'absolute',
    bottom: -80,
    left: -60,
    width: '62%',
    height: '50%',
    borderRadius: 999,
  },
  subtleHorizonLine: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 1.5,
    backgroundColor: 'rgba(217, 167, 74, 0.28)',
  },
  card: {
    backgroundColor: FOUNDER_PALETTE.surface,
    borderRadius: 16,
    borderWidth: 1,
    overflow: 'hidden',
    ...(Platform.OS === 'web'
      ? {
          shadowColor: '#020617',
          shadowOffset: { width: 0, height: 10 },
          shadowOpacity: 0.28,
          shadowRadius: 20,
        }
      : { elevation: 8 }),
  },
  cardPadded: {
    padding: 18,
  },
  cardSpecular: {
    position: 'absolute',
    top: 0,
    left: 16,
    right: 16,
    height: 1,
    backgroundColor: FOUNDER_PALETTE.specularTop,
  },
  metricTile: {
    flex: 1,
    minWidth: 144,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 13,
    paddingVertical: 13,
    gap: 5,
  },
  metricTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  metricLabel: {
    fontSize: 10.5,
    fontWeight: '700',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
    color: FOUNDER_PALETTE.textMuted,
    flex: 1,
  },
  metricIconWrap: {
    width: 28,
    height: 28,
    borderRadius: 9,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  metricValue: {
    fontSize: 26,
    fontWeight: '800',
    color: FOUNDER_PALETTE.text,
    letterSpacing: -0.5,
  },
  metricSublabel: {
    fontSize: 11.5,
    color: FOUNDER_PALETTE.textMuted,
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    alignSelf: 'flex-start',
  },
  badgeText: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.65,
  },
  filterWrap: {
    gap: 6,
  },
  filterGroupLabel: {
    fontSize: 10.5,
    fontWeight: '800',
    letterSpacing: 0.9,
    textTransform: 'uppercase',
    color: FOUNDER_PALETTE.textMuted,
  },
  filterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 2,
  },
  filterChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 13,
    paddingVertical: 8,
    minHeight: 38,
    borderRadius: 10,
    borderWidth: 1,
  },
  filterChipIdle: {
    backgroundColor: FOUNDER_PALETTE.surfaceNested,
    borderColor: FOUNDER_PALETTE.border,
  },
  filterChipActive: {
    backgroundColor: FOUNDER_PALETTE.goldSoftStrong,
    borderColor: FOUNDER_PALETTE.borderGold,
  },
  filterChipText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: FOUNDER_PALETTE.textSecondary,
  },
  filterChipTextActive: {
    color: FOUNDER_PALETTE.goldLight,
    fontWeight: '800',
  },
  filterCountPill: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 999,
    backgroundColor: 'rgba(148, 163, 184, 0.16)',
  },
  filterCountPillActive: {
    backgroundColor: 'rgba(217, 167, 74, 0.25)',
  },
  filterCountText: {
    fontSize: 10.5,
    fontWeight: '800',
    color: FOUNDER_PALETTE.textMuted,
  },
  filterCountTextActive: {
    color: FOUNDER_PALETTE.goldLight,
  },
  emptyCard: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 40,
    paddingHorizontal: 24,
    gap: 10,
  },
  emptyIconCircle: {
    width: 52,
    height: 52,
    borderRadius: 16,
    backgroundColor: FOUNDER_PALETTE.goldSoft,
    borderWidth: 1,
    borderColor: FOUNDER_PALETTE.borderGold,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: FOUNDER_PALETTE.text,
    textAlign: 'center',
  },
  emptyDesc: {
    fontSize: 13,
    lineHeight: 19,
    color: FOUNDER_PALETTE.textMuted,
    textAlign: 'center',
    maxWidth: 440,
  },
  emptyActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
    minHeight: 40,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: FOUNDER_PALETTE.borderGold,
    backgroundColor: FOUNDER_PALETTE.goldSoft,
  },
  emptyActionText: {
    fontSize: 12.5,
    fontWeight: '800',
    color: FOUNDER_PALETTE.goldLight,
  },
  loadingCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    paddingVertical: 28,
  },
  loadingText: {
    fontSize: 13,
    fontWeight: '700',
    color: FOUNDER_PALETTE.textSecondary,
  },
});
