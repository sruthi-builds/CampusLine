import React from 'react';
import {
  ActivityIndicator,
  ImageBackground,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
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
  const [androidKeyboardPad, setAndroidKeyboardPad] = React.useState(0);

  React.useEffect(() => {
    if (Platform.OS !== 'android') return;
    const showSub = Keyboard.addListener('keyboardDidShow', (e) => {
      setAndroidKeyboardPad(e.endCoordinates?.height || 0);
    });
    const hideSub = Keyboard.addListener('keyboardDidHide', () => {
      setAndroidKeyboardPad(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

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
                contentContainerStyle={[
                  styles.scrollContent,
                  Platform.OS === 'android' && androidKeyboardPad > 0
                    ? { paddingBottom: androidKeyboardPad + 48 }
                    : null,
                ]}
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'none'}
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

  const isDisabled = Boolean(disabled || loading);

  return (
    <Pressable
      onPress={onPress}
      disabled={isDisabled}
      hitSlop={6}
      pressRetentionOffset={16}
      accessibilityRole="button"
      accessibilityState={{ disabled: isDisabled, busy: Boolean(loading) }}
      android_ripple={
        !isDisabled
          ? { color: t.isLightSurface ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.16)' }
          : undefined
      }
      style={({ pressed }) => [
        styles.btn,
        {
          backgroundColor: bg,
          borderColor: variant === 'secondary' ? t.border : 'transparent',
          borderWidth: variant === 'secondary' ? 1.2 : 0,
          borderRadius: t.motif === 'editorial' ? 6 : 12,
          opacity: isDisabled ? 0.58 : pressed ? 0.85 : 1,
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

export function DestSelect({
  theme: themeId,
  label,
  placeholder,
  options,
  value,
  onSelect,
  allowClear = false,
  disabled = false,
  emptyText = 'No options available',
}: {
  theme: DestinationId;
  label?: string;
  placeholder: string;
  options: readonly string[];
  value: string;
  onSelect: (v: string) => void;
  allowClear?: boolean;
  disabled?: boolean;
  emptyText?: string;
}) {
  const t = DESTINATION_THEMES[themeId];
  const [open, setOpen] = React.useState(false);
  const keyboardVisibleRef = React.useRef(false);
  const openTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    const showSub = Keyboard.addListener('keyboardDidShow', () => {
      keyboardVisibleRef.current = true;
    });
    const hideSub = Keyboard.addListener('keyboardDidHide', () => {
      keyboardVisibleRef.current = false;
    });
    return () => {
      showSub.remove();
      hideSub.remove();
      if (openTimerRef.current) clearTimeout(openTimerRef.current);
    };
  }, []);

  const handleOpen = () => {
    if (disabled) return;
    if (openTimerRef.current) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    if (keyboardVisibleRef.current && Platform.OS === 'android') {
      Keyboard.dismiss();
      openTimerRef.current = setTimeout(() => {
        setOpen(true);
        openTimerRef.current = null;
      }, 120);
      return;
    }
    Keyboard.dismiss();
    setOpen(true);
  };

  const handleChoose = (opt: string) => {
    onSelect(opt);
    setOpen(false);
  };

  return (
    <View style={{ gap: 5 }}>
      {label ? <Text style={[styles.label, { color: t.textMuted }]}>{label}</Text> : null}
      <Pressable
        onPress={handleOpen}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={label || placeholder}
        accessibilityState={{ expanded: open, disabled }}
        style={({ pressed }) => [
          styles.selectTrigger,
          {
            backgroundColor: t.surfaceAlt,
            borderColor: open ? t.accent : t.border,
            borderRadius: t.motif === 'editorial' ? 6 : 12,
            opacity: disabled ? 0.58 : pressed ? 0.85 : 1,
          },
        ]}
      >
        <Text
          numberOfLines={1}
          style={[
            styles.selectTriggerText,
            { color: value ? t.text : t.textMuted },
          ]}
        >
          {value || placeholder}
        </Text>
        <Text style={[styles.selectChevron, { color: t.textMuted }]}>▾</Text>
      </Pressable>

      <Modal
        visible={open}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setOpen(false)}
      >
        <View style={styles.modalRoot}>
          <Pressable
            style={styles.modalBackdrop}
            onPress={() => setOpen(false)}
            accessibilityLabel="Close selection dialog"
          />
          <View
            style={[
              styles.modalSheet,
              {
                backgroundColor: t.surface,
                borderColor: t.border,
                borderTopColor: t.accent,
              },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={[styles.modalTitle, { color: t.text }]}>
                {label || placeholder}
              </Text>
              <Pressable
                onPress={() => setOpen(false)}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="Close"
                style={({ pressed }) => [
                  styles.modalCloseBtn,
                  {
                    backgroundColor: t.surfaceAlt,
                    borderColor: t.border,
                    opacity: pressed ? 0.78 : 1,
                  },
                ]}
              >
                <Text style={[styles.modalCloseText, { color: t.text }]}>Close</Text>
              </Pressable>
            </View>

            <ScrollView
              style={styles.modalScroll}
              contentContainerStyle={styles.modalScrollContent}
              keyboardShouldPersistTaps="always"
              nestedScrollEnabled
            >
              {allowClear && value ? (
                <Pressable
                  onPress={() => handleChoose('')}
                  hitSlop={4}
                  android_ripple={{ color: 'rgba(255,255,255,0.14)' }}
                  style={({ pressed }) => [
                    styles.modalOption,
                    {
                      backgroundColor: t.surfaceAlt,
                      borderColor: t.border,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <Text style={[styles.modalOptionText, { color: t.textMuted }]}>
                    Clear selection
                  </Text>
                </Pressable>
              ) : null}

              {options.length === 0 ? (
                <Text style={[styles.modalEmpty, { color: t.textMuted }]}>{emptyText}</Text>
              ) : (
                options.map((opt) => {
                  const selected = value === opt;
                  return (
                    <Pressable
                      key={opt}
                      onPress={() => handleChoose(opt)}
                      hitSlop={4}
                      android_ripple={{ color: t.isLightSurface ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.14)' }}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      style={({ pressed }) => [
                        styles.modalOption,
                        {
                          backgroundColor: selected ? t.accent : t.surfaceAlt,
                          borderColor: selected ? t.accent : t.border,
                          opacity: pressed ? 0.85 : 1,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.modalOptionText,
                          {
                            color: selected ? t.onAccent : t.text,
                            fontWeight: selected ? '800' : '600',
                          },
                        ]}
                      >
                        {opt}
                      </Text>
                      {selected ? (
                        <Text style={[styles.modalCheck, { color: t.onAccent }]}>✓</Text>
                      ) : null}
                    </Pressable>
                  );
                })
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>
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
  scrollContent: { padding: 16, paddingBottom: 64 },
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
    minHeight: 48,
    paddingVertical: 12,
    paddingHorizontal: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnText: { fontSize: 14.5, fontWeight: '800', letterSpacing: 0.2 },
  label: { fontSize: 12, fontWeight: '700', letterSpacing: 0.2 },
  input: {
    minHeight: 46,
    borderWidth: 1.1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  selectTrigger: {
    minHeight: 48,
    borderWidth: 1.1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  selectTriggerText: { flex: 1, fontSize: 14 },
  selectChevron: { fontSize: 14, fontWeight: '800' },
  modalRoot: {
    flex: 1,
    justifyContent: 'center',
    padding: 20,
  },
  modalBackdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(6, 8, 22, 0.72)',
    zIndex: 1,
  },
  modalSheet: {
    maxHeight: '72%',
    width: '100%',
    maxWidth: 460,
    alignSelf: 'center',
    borderRadius: 16,
    borderWidth: 1.2,
    borderTopWidth: 3,
    overflow: 'hidden',
    zIndex: 10,
    elevation: 24,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 13,
    gap: 12,
  },
  modalTitle: { flex: 1, fontSize: 15.5, fontWeight: '800' },
  modalCloseBtn: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  modalCloseText: { fontSize: 12, fontWeight: '700' },
  modalScroll: { flexGrow: 0 },
  modalScrollContent: { paddingHorizontal: 14, paddingBottom: 16, gap: 8 },
  modalOption: {
    minHeight: 46,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 13,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  modalOptionText: { flex: 1, fontSize: 14 },
  modalCheck: { fontSize: 15, fontWeight: '900' },
  modalEmpty: { fontSize: 13, paddingVertical: 12, textAlign: 'center' },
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
