import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { formatCollegeTime } from '../api/http';
import { useTheme } from '../theme/ThemeContext';

interface Props {
  label: string;
  valueIso: string | null;
  onChangeIso: (iso: string | null) => void;
  timeZone?: string;
  allowClear?: boolean;
  presets?: Array<{ label: string; offsetHours: number }>;
}

function toLocalInputs(iso: string | null): { date: string; time: string } {
  if (!iso) return { date: '', time: '' };
  const d = new Date(iso);
  if (isNaN(d.getTime())) return { date: '', time: '' };
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  };
}

/**
 * Cross-platform Liquid Glass Date & Time picker (iOS, Android & Web, zero native pod bloat).
 * Parses local `YYYY-MM-DD` + `HH:MM` into canonical UTC ISO-8601 and displays formatted
 * preview strictly in the college's timezone.
 */
export const DateTimeField: React.FC<Props> = ({
  label,
  valueIso,
  onChangeIso,
  timeZone = 'Asia/Kolkata',
  allowClear = false,
  presets,
}) => {
  const { theme } = useTheme();
  const initial = toLocalInputs(valueIso);
  const [dateStr, setDateStr] = useState(initial.date);
  const [timeStr, setTimeStr] = useState(initial.time);
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    const next = toLocalInputs(valueIso);
    setDateStr(next.date);
    setTimeStr(next.time);
    setInvalid(false);
  }, [valueIso]);

  const tryCommit = (nextDate: string, nextTime: string) => {
    setDateStr(nextDate);
    setTimeStr(nextTime);
    if (!nextDate.trim() && !nextTime.trim()) {
      setInvalid(false);
      onChangeIso(null);
      return;
    }
    const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(nextDate.trim());
    const tm = /^(\d{1,2}):(\d{2})$/.exec((nextTime || '09:00').trim());
    if (!dm || !tm) {
      setInvalid(true);
      return;
    }
    const y = Number(dm[1]);
    const mo = Number(dm[2]) - 1;
    const da = Number(dm[3]);
    const h = Number(tm[1]);
    const mi = Number(tm[2]);
    if (mo < 0 || mo > 11 || da < 1 || da > 31 || h < 0 || h > 23 || mi < 0 || mi > 59) {
      setInvalid(true);
      return;
    }
    const dt = new Date(y, mo, da, h, mi, 0, 0);
    if (isNaN(dt.getTime())) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    onChangeIso(dt.toISOString());
  };

  const applyPreset = (offsetHours: number) => {
    const base = new Date(Date.now() + offsetHours * 3600_000);
    base.setMinutes(0, 0, 0);
    onChangeIso(base.toISOString());
  };

  const defaultPresets = presets ?? [
    { label: '+1d', offsetHours: 24 },
    { label: '+3d', offsetHours: 72 },
    { label: '+7d', offsetHours: 168 },
  ];

  return (
    <View style={styles.wrap}>
      <View style={styles.labelRow}>
        <Text style={[styles.label, { color: theme.textMuted }]}>{label}</Text>
        <View style={{ flexDirection: 'row', gap: 5 }}>
          {defaultPresets.map((p) => (
            <TouchableOpacity
              key={p.label}
              onPress={() => applyPreset(p.offsetHours)}
              style={[styles.presetBtn, { backgroundColor: theme.primarySoft }]}
            >
              <Text style={{ color: theme.primary, fontSize: 10.5, fontWeight: '800' }}>{p.label}</Text>
            </TouchableOpacity>
          ))}
          {allowClear && valueIso ? (
            <TouchableOpacity
              onPress={() => onChangeIso(null)}
              style={[styles.presetBtn, { backgroundColor: 'rgba(239,68,68,0.14)' }]}
            >
              <Text style={{ color: '#EF4444', fontSize: 10.5, fontWeight: '800' }}>Clear</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </View>

      <View style={styles.row}>
        <TextInput
          value={dateStr}
          onChangeText={(txt) => tryCommit(txt, timeStr || '10:00')}
          placeholder="YYYY-MM-DD"
          placeholderTextColor={theme.textMuted}
          style={[
            styles.input,
            {
              flex: 1.3,
              color: theme.text,
              borderColor: invalid ? '#EF4444' : theme.border,
              backgroundColor: theme.card,
            },
          ]}
        />
        <TextInput
          value={timeStr}
          onChangeText={(txt) => tryCommit(dateStr, txt)}
          placeholder="HH:MM (24h)"
          placeholderTextColor={theme.textMuted}
          style={[
            styles.input,
            {
              flex: 0.9,
              color: theme.text,
              borderColor: invalid ? '#EF4444' : theme.border,
              backgroundColor: theme.card,
            },
          ]}
        />
      </View>

      {invalid ? (
        <Text style={{ color: '#EF4444', fontSize: 11, fontWeight: '700' }}>
          Use YYYY-MM-DD and 24-hour HH:MM (e.g. 2027-02-15 and 14:30)
        </Text>
      ) : valueIso ? (
        <Text style={{ color: theme.textMuted, fontSize: 11 }}>
          College time ({timeZone}): {formatCollegeTime(valueIso, timeZone, 'full')}
        </Text>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: { gap: 5 },
  labelRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  label: { fontSize: 10.5, fontWeight: '900', letterSpacing: 0.8 },
  presetBtn: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 },
  row: { flexDirection: 'row', gap: 8 },
  input: { borderWidth: 1, borderRadius: 11, paddingHorizontal: 11, paddingVertical: 9, fontSize: 13.5 },
});
