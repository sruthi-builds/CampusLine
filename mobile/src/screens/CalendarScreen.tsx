import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { apiRequest, formatCollegeTime } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';

type CalScope = 'college' | 'personal' | 'bookmarked' | 'fests' | 'responsibilities';

export const CalendarScreen: React.FC<{
  onOpenEvent: (eventId: string) => void;
  refreshTick: number;
  onOpenAdmin?: () => void;
}> = ({ onOpenEvent, refreshTick, onOpenAdmin }) => {
  const { theme } = useTheme();
  const { user } = useAuth();
  const tz = user?.college_timezone || 'Asia/Kolkata';

  const [scope, setScope] = useState<CalScope>('college');
  const [items, setItems] = useState<any[]>([]);
  const [selectedDayKey, setSelectedDayKey] = useState<string | null>(null);

  const loadCalendar = useCallback(async () => {
    try {
      const res = await apiRequest<any[]>(`/calendar?scope=${scope}`);
      setItems(Array.isArray(res) ? res : []);
    } catch {
      setItems([]);
    }
  }, [scope]);

  useEffect(() => {
    loadCalendar();
  }, [loadCalendar, refreshTick]);

  const days = useMemo(() => {
    const out: { key: string; weekday: string; dayNum: string; count: number }[] = [];
    const now = new Date();
    const counts: Record<string, number> = {};
    for (const item of items) {
      const k = new Date(item.start_at).toISOString().slice(0, 10);
      counts[k] = (counts[k] || 0) + 1;
    }
    for (let i = 0; i < 16; i++) {
      const d = new Date(now.getTime() + i * 86400000);
      const key = d.toISOString().slice(0, 10);
      out.push({
        key,
        weekday: d.toLocaleDateString('en-US', { weekday: 'short' }),
        dayNum: String(d.getDate()),
        count: counts[key] || 0,
      });
    }
    return out;
  }, [items]);

  const filteredItems = useMemo(() => {
    if (!selectedDayKey) return items;
    return items.filter((i) => new Date(i.start_at).toISOString().slice(0, 10) === selectedDayKey);
  }, [items, selectedDayKey]);

  const scopes: { key: CalScope; label: string }[] = [
    { key: 'college', label: 'College' },
    { key: 'personal', label: 'Personal' },
    { key: 'bookmarked', label: 'Saved' },
    { key: 'fests', label: 'Fests' },
    { key: 'responsibilities', label: 'Duties' },
  ];

  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.bg }} contentContainerStyle={styles.container}>
      <View style={styles.titleRow}>
        <View>
          <Text style={{ fontSize: 11, fontWeight: '900', color: theme.accent, letterSpacing: 1.2 }}>
            TIMEZONE · {tz}
          </Text>
          <Text style={{ fontSize: 28, fontWeight: '900', color: theme.text }}>Calendar</Text>
        </View>
        {onOpenAdmin && (
          <TouchableOpacity onPress={onOpenAdmin} style={[styles.adminBtn, { backgroundColor: '#D97706' }]}>
            <Ionicons name="add" size={16} color="#FFF" />
            <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Admin Entries</Text>
          </TouchableOpacity>
        )}
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, marginBottom: 14 }}>
        {scopes.map((s) => (
          <TouchableOpacity
            key={s.key}
            onPress={() => {
              setScope(s.key);
              setSelectedDayKey(null);
            }}
            style={[
              styles.scopePill,
              {
                backgroundColor: scope === s.key ? '#EF4444' : theme.card,
                borderColor: scope === s.key ? '#EF4444' : theme.border,
              },
            ]}
          >
            <Text style={{ color: scope === s.key ? '#FFF' : theme.text, fontWeight: '800', fontSize: 12.5 }}>
              {s.label}
            </Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, marginBottom: 16 }}>
        <TouchableOpacity
          onPress={() => setSelectedDayKey(null)}
          style={[
            styles.dayChip,
            { backgroundColor: !selectedDayKey ? theme.primary : theme.card, borderColor: theme.border },
          ]}
        >
          <Text style={{ fontSize: 10, fontWeight: '800', color: !selectedDayKey ? '#FFF' : theme.textMuted }}>ALL</Text>
          <Text style={{ fontSize: 15, fontWeight: '900', color: !selectedDayKey ? '#FFF' : theme.text }}>{items.length}</Text>
        </TouchableOpacity>
        {days.map((d) => {
          const active = selectedDayKey === d.key;
          return (
            <TouchableOpacity
              key={d.key}
              onPress={() => setSelectedDayKey(active ? null : d.key)}
              style={[
                styles.dayChip,
                { backgroundColor: active ? '#EF4444' : theme.card, borderColor: theme.border },
              ]}
            >
              <Text style={{ fontSize: 10, fontWeight: '700', color: active ? '#FFF' : theme.textMuted }}>{d.weekday}</Text>
              <Text style={{ fontSize: 16, fontWeight: '900', color: active ? '#FFF' : theme.text }}>{d.dayNum}</Text>
              {d.count > 0 && <View style={[styles.dot, { backgroundColor: active ? '#FFF' : '#EF4444' }]} />}
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      {filteredItems.length === 0 ? (
        <View style={[styles.emptyBox, { backgroundColor: theme.card, borderColor: theme.border }]}>
          <Ionicons name="calendar-outline" size={38} color={theme.textMuted} />
          <Text style={{ color: theme.textMuted, marginTop: 8, fontWeight: '700' }}>No scheduled entries in this view.</Text>
        </View>
      ) : (
        <View style={{ gap: 10 }}>
          {filteredItems.map((item) => {
            const isFest = item.item_type === 'fest';
            return (
              <TouchableOpacity
                key={`${item.item_type}-${item.id}`}
                disabled={isFest}
                onPress={() => !isFest && onOpenEvent(item.id)}
                style={[styles.eventCard, { backgroundColor: theme.card, borderColor: isFest ? '#7C3AED' : theme.border }]}
              >
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Text style={{ fontSize: 10.5, fontWeight: '900', color: isFest ? '#7C3AED' : theme.primary }}>
                    {(item.club_name || item.item_type || 'EVENT').toUpperCase()}
                  </Text>
                  {item.od_eligible && (
                    <Text style={{ fontSize: 10, fontWeight: '900', color: '#059669' }}>OD ✓</Text>
                  )}
                </View>
                <Text style={{ fontSize: 16, fontWeight: '900', color: theme.text, marginTop: 3 }}>{item.title}</Text>
                <Text style={{ fontSize: 12.5, color: theme.textMuted, marginTop: 2 }}>
                  {formatCollegeTime(item.start_at, tz, 'full')} · {item.venue}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      )}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { padding: 16, paddingTop: 48, paddingBottom: 110, maxWidth: 640, width: '100%', alignSelf: 'center' },
  titleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
  adminBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999 },
  scopePill: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 999, borderWidth: 1 },
  dayChip: { width: 52, paddingVertical: 9, borderRadius: 14, alignItems: 'center', borderWidth: 1, gap: 2 },
  dot: { width: 5, height: 5, borderRadius: 3, marginTop: 2 },
  emptyBox: { borderRadius: 18, padding: 28, alignItems: 'center', borderWidth: 1 },
  eventCard: { borderRadius: 16, padding: 14, borderWidth: 1 },
});
