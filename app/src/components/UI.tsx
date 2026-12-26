import React from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TextInputProps,
  View,
} from 'react-native';
import { Edge, SafeAreaView } from 'react-native-safe-area-context';
import { useTheme } from '@/context/ThemeContext';

export function Screen({
  children,
  scroll = true,
  edges = ['left', 'right', 'bottom'],
}: {
  children: React.ReactNode;
  scroll?: boolean;
  edges?: readonly Edge[];
}) {
  const { palette } = useTheme();
  return (
    <SafeAreaView edges={edges} style={[styles.safe, { backgroundColor: palette.background }]}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        {scroll ? (
          <ScrollView
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
          >
            <View style={styles.inner}>{children}</View>
          </ScrollView>
        ) : (
          <View style={[styles.inner, styles.flex]}>{children}</View>
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

export function Card({ children }: { children: React.ReactNode }) {
  const { palette } = useTheme();
  return (
    <View
      style={[
        styles.card,
        { backgroundColor: palette.surface, borderColor: palette.border },
      ]}
    >
      {children}
    </View>
  );
}

export function Field({
  label,
  ...props
}: TextInputProps & { label: string }) {
  const { palette } = useTheme();
  return (
    <View style={styles.fieldWrap}>
      <Text style={[styles.label, { color: palette.textMuted }]}>{label}</Text>
      <TextInput
        placeholderTextColor={palette.textMuted}
        style={[
          styles.input,
          {
            backgroundColor: palette.surfaceAlt,
            borderColor: palette.border,
            color: palette.text,
          },
        ]}
        {...props}
      />
    </View>
  );
}

export function PrimaryButton({
  title,
  onPress,
  loading,
  variant = 'primary',
  disabled,
}: {
  title: string;
  onPress: () => void;
  loading?: boolean;
  variant?: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
}) {
  const { palette } = useTheme();
  const bg =
    variant === 'primary'
      ? palette.primary
      : variant === 'danger'
      ? palette.danger
      : palette.surfaceAlt;
  const fg =
    variant === 'primary'
      ? palette.primaryText
      : variant === 'danger'
      ? '#FFFFFF'
      : palette.text;

  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed }) => [
        styles.btn,
        {
          backgroundColor: bg,
          borderColor: variant === 'secondary' ? palette.border : 'transparent',
          borderWidth: variant === 'secondary' ? 1 : 0,
          opacity: disabled || loading ? 0.6 : pressed ? 0.85 : 1,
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

export function Banner({
  text,
  tone = 'info',
}: {
  text: string;
  tone?: 'info' | 'error' | 'success' | 'warning';
}) {
  const { palette } = useTheme();
  const color =
    tone === 'error'
      ? palette.danger
      : tone === 'success'
      ? palette.success
      : tone === 'warning'
      ? palette.warning
      : palette.primary;
  return (
    <View style={[styles.banner, { borderColor: color, backgroundColor: palette.surfaceAlt }]}>
      <Text style={{ color: palette.text, fontSize: 13, lineHeight: 19 }}>{text}</Text>
    </View>
  );
}

export function ChipRow({
  options,
  value,
  onSelect,
}: {
  options: readonly string[];
  value: string;
  onSelect: (v: string) => void;
}) {
  const { palette } = useTheme();
  return (
    <View style={styles.chipRow}>
      {options.map((opt) => {
        const active = opt === value;
        return (
          <Pressable
            key={opt}
            onPress={() => onSelect(opt)}
            style={[
              styles.chip,
              {
                backgroundColor: active ? palette.primary : palette.surfaceAlt,
                borderColor: active ? palette.primary : palette.border,
              },
            ]}
          >
            <Text
              style={{
                color: active ? palette.primaryText : palette.text,
                fontSize: 12,
                fontWeight: active ? '700' : '500',
              }}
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
  safe: { flex: 1 },
  flex: { flex: 1 },
  scrollContent: { padding: 18, paddingBottom: 40 },
  inner: { width: '100%', maxWidth: 680, alignSelf: 'center', gap: 14 },
  card: { borderRadius: 16, borderWidth: 1, padding: 16, gap: 12 },
  fieldWrap: { gap: 6 },
  label: { fontSize: 12, fontWeight: '600', letterSpacing: 0.3 },
  input: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 15,
  },
  btn: {
    borderRadius: 12,
    paddingVertical: 13,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnText: { fontSize: 15, fontWeight: '700' },
  banner: { borderRadius: 12, borderLeftWidth: 4, padding: 12 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingHorizontal: 11, paddingVertical: 7, borderRadius: 999, borderWidth: 1 },
});
