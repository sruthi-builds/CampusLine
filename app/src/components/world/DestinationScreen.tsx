import React from 'react';
import {
  ActivityIndicator,
  ImageBackground,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView, type Edge } from 'react-native-safe-area-context';
import {
  DESTINATION_THEMES,
  SERIF_FONT,
  type DestinationId,
  type DestinationTheme,
} from '@/theme/destinations';

export function useDestination(id: DestinationId): DestinationTheme {
  return DESTINATION_THEMES[id];
}

interface DestinationScreenProps {
  theme: DestinationId;
  title?: string;
  subtitle?: string;
  kicker?: string;
  scroll?: boolean;
  edges?: readonly Edge[];
  refreshing?: boolean;
  onRefresh?: () => void;
  children: React.ReactNode;
}

/**
 * Full-screen WhatsApp-wallpaper destination layout.
 * Keeps the landmark's illustrated environment visible behind all scrollable content,
 * applying the destination's bespoke palette, scrim, motif, and header typography.
 */
export function DestinationScreen({
  theme: themeId,
  title,
  subtitle,
  kicker,
  scroll = true,
  edges = ['left', 'right', 'bottom'],
  refreshing = false,
  onRefresh,
  children,
}: DestinationScreenProps) {
  const t = DESTINATION_THEMES[themeId];
  const headingStyle = t.serifHeading ? { fontFamily: SERIF_FONT } : undefined;

  const headerBlock = title ? (
    <View
      style={[
        styles.headerPlate,
        {
          backgroundColor: t.surface,
          borderColor: t.border,
          borderTopColor: t.accent,
          borderTopWidth: t.motif === 'editorial' || t.motif === 'brass' ? 3 : 1.5,
          borderStyle: t.motif === 'ticket' ? 'dashed' : 'solid',
        },
      ]}
    >
      <View style={styles.kickerRow}>
        <View style={[styles.kickerDot, { backgroundColor: t.accent }]} />
        <Text style={[styles.kickerText, { color: t.accent }]}>
          {(kicker || t.landmark).toUpperCase()}
        </Text>
      </View>
      <Text style={[styles.headerTitle, { color: t.text }, headingStyle]}>{title}</Text>
      {subtitle ? (
        <Text style={[styles.headerSub, { color: t.textMuted }]}>{subtitle}</Text>
      ) : null}
    </View>
  ) : null;

  return (
    <ImageBackground source={t.wallpaper} style={styles.bg} resizeMode="cover">
      <View style={[styles.scrim, { backgroundColor: t.scrim }]}>
        <SafeAreaView edges={edges} style={styles.safe}>
          <KeyboardAvoidingView
            style={styles.flex}
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          >
            {scroll ? (
              <ScrollView
                contentContainerStyle={styles.scrollContent}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
                refreshControl={
                  onRefresh ? (
                    <RefreshControl
                      refreshing={refreshing}
                      onRefresh={onRefresh}
                      tintColor={t.accent}
                    />
                  ) : undefined
                }
              >
                <View style={styles.inner}>
                  {headerBlock}
                  {children}
                </View>
              </ScrollView>
            ) : (
              <View style={[styles.inner, styles.flex, styles.fixedPad]}>
                {headerBlock}
                {children}
              </View>
            )}
          </KeyboardAvoidingView>
        </SafeAreaView>
      </View>
    </ImageBackground>
  );
}

/** Destination-styled translucent panel preserving visual material motifs. */
export function DestPanel({
  theme: themeId,
  children,
  style,
}: {
  theme: DestinationId;
  children: React.ReactNode;
  style?: ViewStyle;
}) {
  const t = DESTINATION_THEMES[themeId];
  return (
    <View
      style={[
        styles.panel,
        {
          backgroundColor: t.surface,
          borderColor: t.border,
          borderStyle: t.motif === 'ticket' ? 'dashed' : 'solid',
          borderLeftWidth: t.motif === 'editorial' || t.motif === 'postcard' ? 4 : 1.2,
          borderLeftColor:
            t.motif === 'editorial' || t.motif === 'postcard' ? t.accent : t.border,
          borderRadius:
            t.motif === 'editorial'
              ? 8
              : t.motif === 'ticket'
              ? 14
              : t.motif === 'passport'
              ? 18
              : 16,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

export function DestButton({
  theme: themeId,
  title,
  onPress,
  loading,
  disabled,
  variant = 'primary',
}: {
  theme: DestinationId;
  title: string;
  onPress: () => void;
  loading?: boolean;
  disabled?: boolean;
  variant?: 'primary' | 'secondary' | 'danger';
}) {
  const t = DESTINATION_THEMES[themeId];
  const bg =
    variant === 'primary'
      ? t.accent
      : variant === 'danger'
      ? t.danger
      : t.surfaceAlt;
  const fg =
    variant === 'primary'
      ? t.onAccent
      : variant === 'danger'
      ? '#FFFFFF'
      : t.text;

  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed }) => [
        styles.btn,
        {
          backgroundColor: bg,
          borderColor: variant === 'secondary' ? t.border : 'transparent',
          borderWidth: variant === 'secondary' ? 1.2 : 0,
          borderRadius: t.motif === 'editorial' ? 6 : 12,
          opacity: disabled || loading ? 0.58 : pressed ? 0.85 : 1,
        },
      ]}
    >
      {loading ? (
        <ActivityIndicator color={fg} />
      ) : (
        <Text style={[styles.btnText, { color: fg }]}>{title}</Text>
      )}
    </Pressable>
  );
}

export function DestInput({
  theme: themeId,
  label,
  ...props
}: TextInputProps & { theme: DestinationId; label?: string }) {
  const t = DESTINATION_THEMES[themeId];
  return (
    <View style={{ gap: 5 }}>
      {label ? <Text style={[styles.label, { color: t.textMuted }]}>{label}</Text> : null}
      <TextInput
        placeholderTextColor={t.textMuted}
        style={[
          styles.input,
          {
            backgroundColor: t.surfaceAlt,
            borderColor: t.border,
            color: t.text,
            borderRadius: t.motif === 'editorial' ? 6 : 12,
          },
        ]}
        {...props}
      />
    </View>
  );
}

export function DestBadge({
  theme: themeId,
  label,
  tone = 'accent',
}: {
  theme: DestinationId;
  label: string;
  tone?: 'accent' | 'secondary' | 'success' | 'danger';
}) {
  const t = DESTINATION_THEMES[themeId];
  const col =
    tone === 'secondary'
      ? t.accentSecondary
      : tone === 'success'
      ? t.success
      : tone === 'danger'
      ? t.danger
      : t.accent;
  return (
    <View
      style={[
        styles.badge,
        {
          borderColor: col,
          backgroundColor: t.isLightSurface ? `${col}1C` : `${col}26`,
        },
      ]}
    >
      <Text style={[styles.badgeText, { color: t.isLightSurface ? col : t.text }]}>
        {label.toUpperCase()}
      </Text>
    </View>
  );
}

export function DestBanner({
  theme: themeId,
  text,
  tone = 'info',
}: {
  theme: DestinationId;
  text: string;
  tone?: 'info' | 'success' | 'warning' | 'error';
}) {
  const t = DESTINATION_THEMES[themeId];
  const bar =
    tone === 'error'
      ? t.danger
      : tone === 'success'
      ? t.success
      : tone === 'warning'
      ? '#D97706'
      : t.accent;
  return (
    <View
      style={[
        styles.banner,
        {
          backgroundColor: t.surfaceAlt,
          borderLeftColor: bar,
          borderRadius: t.motif === 'editorial' ? 4 : 10,
        },
      ]}
    >
      <Text style={{ color: t.text, fontSize: 13, lineHeight: 19, fontWeight: '600' }}>
        {text}
      </Text>
    </View>
  );
}

export function DestDivider({ theme: themeId }: { theme: DestinationId }) {
  const t = DESTINATION_THEMES[themeId];
  return (
    <View
      style={{
        height: t.motif === 'editorial' ? 1.5 : 1,
        backgroundColor: t.border,
        marginVertical: 2,
      }}
    />
  );
}

export function DestChipRow({
  theme: themeId,
  options,
  value,
  onSelect,
}: {
  theme: DestinationId;
  options: readonly string[];
  value: string;
  onSelect: (v: string) => void;
}) {
  const t = DESTINATION_THEMES[themeId];
  return (
    <View style={styles.chipRow}>
      {options.map((opt) => {
        const active = value === opt;
        return (
          <Pressable
            key={opt}
            onPress={() => onSelect(opt)}
            style={({ pressed }) => [
              styles.chip,
              {
                backgroundColor: active ? t.accent : t.surfaceAlt,
                borderColor: active ? t.accent : t.border,
                borderRadius: t.motif === 'editorial' ? 6 : 999,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Text
              style={[
                styles.chipText,
                { color: active ? t.onAccent : t.text },
              ]}
            >
              {opt}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bg: { flex: 1, width: '100%', height: '100%', backgroundColor: '#111428' },
  scrim: { flex: 1 },
  safe: { flex: 1 },
  flex: { flex: 1 },
  scrollContent: { padding: 16, paddingBottom: 40 },
  fixedPad: { padding: 12 },
  inner: { width: '100%', maxWidth: 690, alignSelf: 'center', gap: 13 },
  headerPlate: {
    borderRadius: 16,
    borderWidth: 1.2,
    paddingHorizontal: 15,
    paddingVertical: 12,
    gap: 3,
  },
  kickerRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  kickerDot: { width: 7, height: 7, borderRadius: 3.5 },
  kickerText: { fontSize: 10, fontWeight: '900', letterSpacing: 1.1 },
  headerTitle: { fontSize: 22, fontWeight: '900' },
  headerSub: { fontSize: 13, lineHeight: 18 },
  panel: {
    borderWidth: 1.2,
    padding: 15,
    gap: 11,
  },
  btn: {
    paddingVertical: 12,
    paddingHorizontal: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnText: { fontSize: 14.5, fontWeight: '800', letterSpacing: 0.2 },
  label: { fontSize: 12, fontWeight: '700', letterSpacing: 0.2 },
  input: {
    borderWidth: 1.1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  badge: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 2.5,
    alignSelf: 'flex-start',
  },
  badgeText: { fontSize: 10, fontWeight: '800', letterSpacing: 0.6 },
  banner: {
    borderLeftWidth: 4,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { borderWidth: 1.1, paddingHorizontal: 12, paddingVertical: 6.5 },
  chipText: { fontSize: 12.5, fontWeight: '700' },
});
