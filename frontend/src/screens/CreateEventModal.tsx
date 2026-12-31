import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { getUserTimezone } from '../api/http';
import { pickLocalFile, PickedUploadFile } from '../api/multipart';
import { clubsApi } from '../api/services/clubsApi';
import { eventsApi } from '../api/services/eventsApi';
import type {
  ClubSummaryOut,
  EventConflictItem,
  EventDeliveryMode,
  EventOut,
} from '../api/types';
import { DateTimeField } from '../components/DateTimeField';
import { useAuth } from '../context/AuthContext';
import { useSync } from '../context/SyncContext';
import { useDebouncedValue, useLatestAsyncController } from '../hooks/useDebouncedValue';
import { useTheme } from '../theme/ThemeContext';

interface Props {
  visible: boolean;
  defaultClubId?: string | null;
  editEvent?: EventOut | null;
  onClose: () => void;
  onSaved: (ev: EventOut) => void;
}

const CATEGORIES = ['General', 'Tech', 'Cultural', 'Games', 'Sports', 'Workshop', 'Others'];
const DELIVERY_MODES: EventDeliveryMode[] = ['offline', 'online', 'hybrid'];

export const CreateEventModal: React.FC<Props> = ({
  visible,
  defaultClubId,
  editEvent = null,
  onClose,
  onSaved,
}) => {
  const { theme } = useTheme();
  const { user } = useAuth();
  const { responsibilities } = useSync();
  const tz = getUserTimezone(user);

  const [clubs, setClubs] = useState<ClubSummaryOut[]>([]);
  const [clubId, setClubId] = useState(defaultClubId || '');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('Tech');
  const [venue, setVenue] = useState('Main Auditorium');
  const [deliveryMode, setDeliveryMode] = useState<EventDeliveryMode>('offline');
  const [eligibilityText, setEligibilityText] = useState('');
  const [tagsCsv, setTagsCsv] = useState('Tech');
  const [externalRegUrl, setExternalRegUrl] = useState('');

  // Real Date/Time values (zero hardcoded submit timestamps!)
  const [startAt, setStartAt] = useState<string | null>(null);
  const [endAt, setEndAt] = useState<string | null>(null);
  const [regOpenAt, setRegOpenAt] = useState<string | null>(null);
  const [regCloseAt, setRegCloseAt] = useState<string | null>(null);

  const [isTeamEvent, setIsTeamEvent] = useState(false);
  const [teamMin, setTeamMin] = useState('2');
  const [teamMax, setTeamMax] = useState('4');
  const [capacity, setCapacity] = useState('100');
  const [priceRs, setPriceRs] = useState('0');
  const [waitlistEnabled, setWaitlistEnabled] = useState(true);
  const [odEligible, setOdEligible] = useState(false);
  const [refundAllowed, setRefundAllowed] = useState(true);
  const [refundCutoffHours, setRefundCutoffHours] = useState('24');

  // Dynamic Custom Form Questions (`form_schema_json`)
  const [questions, setQuestions] = useState<Array<{ key: string; label: string; required: boolean }>>([]);
  const [newQuestionLabel, setNewQuestionLabel] = useState('');

  // Poster upload
  const [posterFile, setPosterFile] = useState<PickedUploadFile | null>(null);

  // Live conflict check
  const [conflicts, setConflicts] = useState<EventConflictItem[]>([]);
  const [checkingConflicts, setCheckingConflicts] = useState(false);
  const [conflictOverrideReason, setConflictOverrideReason] = useState('');
  const conflictCtrl = useLatestAsyncController();

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Populate manageable clubs & form defaults when modal opens
  useEffect(() => {
    if (!visible) return;
    setError(null);
    setPosterFile(null);
    setConflicts([]);

    if (editEvent) {
      setClubId(editEvent.club_id);
      setTitle(editEvent.title);
      setDescription(editEvent.description || '');
      setCategory(editEvent.category || 'General');
      setVenue(editEvent.venue || '');
      setDeliveryMode(editEvent.delivery_mode || 'offline');
      setEligibilityText(editEvent.eligibility_text || '');
      setTagsCsv((editEvent.tags || []).join(', '));
      setExternalRegUrl(editEvent.external_reg_url || '');
      setStartAt(editEvent.start_at);
      setEndAt(editEvent.end_at);
      setRegOpenAt(editEvent.reg_open_at);
      setRegCloseAt(editEvent.reg_close_at);
      setIsTeamEvent(editEvent.is_team_event);
      setTeamMin(String(editEvent.team_min_size || 2));
      setTeamMax(String(editEvent.team_max_size || 4));
      setCapacity(String(editEvent.capacity || 50));
      setPriceRs(String((editEvent.price_paise || 0) / 100));
      setWaitlistEnabled(editEvent.waitlist_enabled);
      setOdEligible(editEvent.od_eligible);
      setRefundAllowed(editEvent.refund_allowed);
      setRefundCutoffHours(String(editEvent.refund_cutoff_hours ?? 24));
      setConflictOverrideReason(editEvent.conflict_override_reason || '');
      setQuestions(
        (editEvent.form_schema_json || []).map((q, idx) => ({
          key: String(q.key || `q_${idx + 1}`),
          label: String(q.label || q.question || `Question ${idx + 1}`),
          required: Boolean(q.required),
        }))
      );
    } else {
      const defStart = new Date(Date.now() + 72 * 3600_000);
      defStart.setMinutes(0, 0, 0);
      const defEnd = new Date(defStart.getTime() + 3 * 3600_000);
      const defRegClose = new Date(defStart.getTime() - 2 * 3600_000);
      setTitle('');
      setDescription('');
      setCategory('Tech');
      setVenue('Main Auditorium');
      setDeliveryMode('offline');
      setEligibilityText('');
      setTagsCsv('Tech');
      setExternalRegUrl('');
      setStartAt(defStart.toISOString());
      setEndAt(defEnd.toISOString());
      setRegOpenAt(new Date().toISOString());
      setRegCloseAt(defRegClose.toISOString());
      setIsTeamEvent(false);
      setTeamMin('2');
      setTeamMax('4');
      setCapacity('100');
      setPriceRs('0');
      setWaitlistEnabled(true);
      setOdEligible(false);
      setRefundAllowed(true);
      setRefundCutoffHours('24');
      setConflictOverrideReason('');
      setQuestions([]);
    }

    clubsApi
      .listClubs({ limit: 100 })
      .then((page) => {
        const all = page.items || [];
        const allowedClubIds = new Set(
          (responsibilities?.club_roles || [])
            .filter((r) =>
              r.effective_capabilities.includes('manage_events') ||
              r.effective_capabilities.includes('create_activity') ||
              ['faculty_coordinator', 'club_head'].includes(r.role)
            )
            .map((r) => r.club_id)
        );
        for (const vm of responsibilities?.vertical_memberships || []) {
          if (vm.delegated_permissions?.manage_events || vm.delegated_permissions?.create_activity) {
            allowedClubIds.add(vm.club_id);
          }
        }
        const manageable =
          user?.role === 'college_admin'
            ? all
            : all.filter((c) => allowedClubIds.has(c.id));
        setClubs(manageable);
        if (editEvent) {
          setClubId(editEvent.club_id);
        } else if (defaultClubId && manageable.some((c) => c.id === defaultClubId)) {
          setClubId(defaultClubId);
        } else if (manageable.length > 0) {
          setClubId(manageable[0].id);
        } else {
          setClubId('');
        }
      })
      .catch(() => {});
  }, [visible, defaultClubId, editEvent, user?.role, responsibilities]);

  const selectedClub = useMemo(() => clubs.find((c) => c.id === clubId) || null, [clubs, clubId]);
  // BL-10 safeguard: Backend V1 does not enforce `club.payments_disabled` inside create_event
  const clubPaymentsDisabled = Boolean(selectedClub?.payments_disabled);

  useEffect(() => {
    if (clubPaymentsDisabled) {
      setPriceRs('0');
    }
  }, [clubPaymentsDisabled]);

  // Live debounced schedule & venue conflict checking
  const debouncedVenue = useDebouncedValue(venue, 300);
  useEffect(() => {
    if (!visible || !clubId || !debouncedVenue.trim() || !startAt || !endAt) {
      setConflicts([]);
      return;
    }
    if (new Date(endAt).getTime() <= new Date(startAt).getTime()) {
      setConflicts([]);
      return;
    }
    const { signal, isLatest } = conflictCtrl.next();
    setCheckingConflicts(true);
    eventsApi
      .checkConflicts(
        {
          club_id: clubId,
          venue: debouncedVenue.trim(),
          start_at: startAt,
          end_at: endAt,
          exclude_event_id: editEvent?.id || null,
        },
        signal
      )
      .then((res) => {
        if (isLatest()) setConflicts(res.conflicts || []);
      })
      .catch(() => {
        if (isLatest()) setConflicts([]);
      })
      .finally(() => {
        if (isLatest()) setCheckingConflicts(false);
      });
  }, [visible, clubId, debouncedVenue, startAt, endAt, editEvent?.id]);

  const handlePickPoster = async () => {
    setError(null);
    try {
      const f = await pickLocalFile({
        acceptWeb: 'image/jpeg,image/png,image/webp',
        mimeTypesNative: ['image/jpeg', 'image/png', 'image/webp'],
      });
      if (f) setPosterFile(f);
    } catch (e: any) {
      setError(e.message || 'Could not select poster image.');
    }
  };

  const addQuestion = () => {
    const label = newQuestionLabel.trim();
    if (!label) return;
    const key = label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '') || `q_${questions.length + 1}`;
    setQuestions((prev) => [...prev, { key: `${key}_${prev.length + 1}`, label, required: false }]);
    setNewQuestionLabel('');
  };

  const submit = async (publishNow: boolean) => {
    setError(null);
    if (!clubId) {
      setError('Select an authorized host club to create or edit an event.');
      return;
    }
    if (title.trim().length < 2) {
      setError('Event title must be at least 2 characters.');
      return;
    }
    if (!startAt || !endAt || new Date(endAt).getTime() <= new Date(startAt).getTime()) {
      setError('End date/time must be strictly after start date/time.');
      return;
    }
    const endMs = new Date(endAt).getTime();
    if (regOpenAt && new Date(regOpenAt).getTime() > endMs) {
      setError('Registration open time cannot be after event end time.');
      return;
    }
    if (regCloseAt && new Date(regCloseAt).getTime() > endMs) {
      setError('Registration closing deadline cannot be after event end time.');
      return;
    }
    if (regOpenAt && regCloseAt && new Date(regCloseAt).getTime() < new Date(regOpenAt).getTime()) {
      setError('Registration closing deadline cannot be before registration open time.');
      return;
    }
    if (conflicts.length > 0 && conflictOverrideReason.trim().length < 3) {
      setError('Schedule/venue conflicts were detected — enter a conflict override reason to proceed.');
      return;
    }

    const parsedCap = Math.max(1, parseInt(capacity, 10) || 50);
    const computedPricePaise = clubPaymentsDisabled
      ? 0
      : Math.max(0, Math.round((parseFloat(priceRs) || 0) * 100));
    const parsedTags = tagsCsv
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 20);

    setBusy(true);
    try {
      let saved: EventOut;
      if (editEvent) {
        saved = await eventsApi.updateEvent(editEvent.id, {
          title: title.trim(),
          description: description.trim(),
          category,
          venue: venue.trim() || 'TBD',
          delivery_mode: deliveryMode,
          eligibility_text: eligibilityText.trim(),
          conflict_override_reason: conflictOverrideReason.trim() || null,
          start_at: startAt,
          end_at: endAt,
          capacity: parsedCap,
          price_paise: computedPricePaise,
          waitlist_enabled: waitlistEnabled,
          od_eligible: odEligible,
          refund_allowed: refundAllowed,
          refund_cutoff_hours: Math.max(0, parseInt(refundCutoffHours, 10) || 24),
          is_published: publishNow,
          tags: parsedTags,
          external_reg_url: externalRegUrl.trim() || null,
          reg_open_at: regOpenAt,
          reg_close_at: regCloseAt,
        });
      } else {
        saved = await eventsApi.createEvent({
          club_id: clubId,
          title: title.trim(),
          description: description.trim(),
          category,
          venue: venue.trim() || 'TBD',
          delivery_mode: deliveryMode,
          eligibility_text: eligibilityText.trim(),
          conflict_override_reason: conflictOverrideReason.trim() || null,
          start_at: startAt,
          end_at: endAt,
          capacity: parsedCap,
          price_paise: computedPricePaise,
          currency: 'INR',
          is_team_event: isTeamEvent,
          team_min_size: isTeamEvent ? Math.max(1, parseInt(teamMin, 10) || 2) : 1,
          team_max_size: isTeamEvent ? Math.max(1, parseInt(teamMax, 10) || 4) : 1,
          waitlist_enabled: waitlistEnabled,
          od_eligible: odEligible,
          refund_allowed: refundAllowed,
          refund_cutoff_hours: Math.max(0, parseInt(refundCutoffHours, 10) || 24),
          is_published: publishNow,
          form_schema_json: questions,
          tags: parsedTags,
          external_reg_url: externalRegUrl.trim() || null,
          reg_open_at: regOpenAt,
          reg_close_at: regCloseAt,
        });
      }

      if (posterFile) {
        try {
          await eventsApi.uploadPoster(saved.id, posterFile);
        } catch (posterErr: any) {
          setError(`Event saved, but poster upload failed: ${posterErr.message}`);
        }
      }

      onSaved(saved);
      onClose();
    } catch (e: any) {
      setError(e.message || 'Could not save event.');
    } finally {
      setBusy(false);
    }
  };

  if (!visible) return null;

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        <View style={[styles.header, { backgroundColor: theme.bgElevated, borderBottomColor: theme.border }]}>
          <TouchableOpacity onPress={onClose}>
            <Ionicons name="close" size={24} color={theme.text} />
          </TouchableOpacity>
          <Text style={{ fontSize: 18, fontWeight: '900', color: theme.text }}>
            {editEvent ? 'Edit Club Event' : 'Create Club Event'}
          </Text>
        </View>

        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          {error ? (
            <View style={styles.errorBox}>
              <Ionicons name="alert-circle" size={16} color="#DC2626" />
              <Text style={{ color: '#DC2626', fontWeight: '800', flex: 1, fontSize: 12.5 }}>{error}</Text>
            </View>
          ) : null}

          {!editEvent && (
            <>
              <Text style={styles.label}>HOST CLUB</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                {clubs.map((c) => (
                  <TouchableOpacity
                    key={c.id}
                    onPress={() => setClubId(c.id)}
                    style={[
                      styles.chip,
                      { backgroundColor: clubId === c.id ? theme.primary : theme.card, borderColor: theme.border },
                    ]}
                  >
                    <Text style={{ color: clubId === c.id ? '#FFF' : theme.text, fontWeight: '800', fontSize: 12.5 }}>
                      {c.name}
                    </Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </>
          )}

          <TextInput
            value={title}
            onChangeText={setTitle}
            placeholder="Event Title *"
            placeholderTextColor={theme.textMuted}
            style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
          />
          <TextInput
            value={description}
            onChangeText={setDescription}
            placeholder="Description"
            multiline
            placeholderTextColor={theme.textMuted}
            style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card, minHeight: 74 }]}
          />

          <Text style={styles.label}>CATEGORY & DELIVERY MODE</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
            {CATEGORIES.map((c) => (
              <TouchableOpacity
                key={c}
                onPress={() => setCategory(c)}
                style={[styles.chip, { backgroundColor: category === c ? theme.primary : theme.card, borderColor: theme.border }]}
              >
                <Text style={{ color: category === c ? '#FFF' : theme.text, fontWeight: '800', fontSize: 12 }}>{c}</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>

          <View style={{ flexDirection: 'row', gap: 8 }}>
            {DELIVERY_MODES.map((dm) => (
              <TouchableOpacity
                key={dm}
                onPress={() => setDeliveryMode(dm)}
                style={[
                  styles.chip,
                  { flex: 1, alignItems: 'center', backgroundColor: deliveryMode === dm ? theme.accent : theme.card, borderColor: theme.border },
                ]}
              >
                <Text style={{ color: deliveryMode === dm ? '#FFF' : theme.text, fontWeight: '800', fontSize: 12 }}>
                  {dm.toUpperCase()}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <TextInput
            value={venue}
            onChangeText={setVenue}
            placeholder="Venue / Meeting Room"
            placeholderTextColor={theme.textMuted}
            style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
          />

          {/* Real Cross-Platform Date/Time Pickers */}
          <DateTimeField label="EVENT START *" valueIso={startAt} onChangeIso={setStartAt} timeZone={tz} />
          <DateTimeField
            label="EVENT END *"
            valueIso={endAt}
            onChangeIso={setEndAt}
            timeZone={tz}
            presets={[
              { label: '+1d+3h', offsetHours: 27 },
              { label: '+3d+3h', offsetHours: 75 },
              { label: '+7d+3h', offsetHours: 171 },
            ]}
          />
          <DateTimeField label="REGISTRATIONS OPEN (OPTIONAL)" valueIso={regOpenAt} onChangeIso={setRegOpenAt} timeZone={tz} allowClear />
          <DateTimeField label="REGISTRATIONS CLOSE (OPTIONAL)" valueIso={regCloseAt} onChangeIso={setRegCloseAt} timeZone={tz} allowClear />

          {/* Live Schedule / Venue Conflict Checker */}
          {checkingConflicts && (
            <Text style={{ color: theme.textMuted, fontSize: 11.5 }}>Checking venue & schedule conflicts...</Text>
          )}
          {conflicts.length > 0 && (
            <View style={styles.conflictBox}>
              <Text style={{ color: '#D97706', fontWeight: '900', fontSize: 12.5 }}>
                ⚠ {conflicts.length} Schedule / Venue Conflict(s) Detected
              </Text>
              {conflicts.map((c, idx) => (
                <Text key={idx} style={{ color: theme.text, fontSize: 12, marginTop: 2 }}>
                  • {c.title || c.name || c.kind || 'Overlap'} {c.venue ? `@ ${c.venue}` : ''}{' '}
                  {c.message ? `— ${c.message}` : ''}
                </Text>
              ))}
              <TextInput
                value={conflictOverrideReason}
                onChangeText={setConflictOverrideReason}
                placeholder="Required override reason to publish despite conflict..."
                placeholderTextColor={theme.textMuted}
                style={[styles.input, { marginTop: 8, color: theme.text, borderColor: '#F59E0B', backgroundColor: theme.bgElevated }]}
              />
            </View>
          )}

          {/* Capacity & Fee (with BL-10 payments_disabled guard) */}
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <Text style={styles.label}>CAPACITY *</Text>
              <TextInput
                value={capacity}
                onChangeText={setCapacity}
                keyboardType="number-pad"
                style={[styles.input, { marginTop: 4, color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.label}>FEE (INR, 0 = FREE)</Text>
              <TextInput
                value={clubPaymentsDisabled ? '0' : priceRs}
                onChangeText={setPriceRs}
                editable={!clubPaymentsDisabled}
                keyboardType="decimal-pad"
                style={[
                  styles.input,
                  {
                    marginTop: 4,
                    color: clubPaymentsDisabled ? theme.textMuted : theme.text,
                    borderColor: theme.border,
                    backgroundColor: theme.card,
                    opacity: clubPaymentsDisabled ? 0.6 : 1,
                  },
                ]}
              />
            </View>
          </View>

          {clubPaymentsDisabled && (
            <Text style={{ color: '#D97706', fontSize: 11.5, fontWeight: '700' }}>
              Payments are disabled for {selectedClub?.name} — events must be Free (INR 0).
            </Text>
          )}

          <TextInput
            value={eligibilityText}
            onChangeText={setEligibilityText}
            placeholder="Eligibility notes (optional, e.g. Open to all UG streams)"
            placeholderTextColor={theme.textMuted}
            style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
          />
          <TextInput
            value={tagsCsv}
            onChangeText={setTagsCsv}
            placeholder="Tags (comma-separated, e.g. Tech, Hackathon, AI)"
            placeholderTextColor={theme.textMuted}
            style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
          />
          <TextInput
            value={externalRegUrl}
            onChangeText={setExternalRegUrl}
            placeholder="External registration URL (optional)"
            placeholderTextColor={theme.textMuted}
            autoCapitalize="none"
            style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.card }]}
          />

          {/* Poster Upload */}
          <TouchableOpacity
            onPress={() => void handlePickPoster()}
            style={[styles.posterBtn, { borderColor: theme.border, backgroundColor: theme.card }]}
          >
            <Ionicons name="image-outline" size={18} color={theme.primary} />
            <Text style={{ color: theme.text, fontWeight: '700', fontSize: 13 }}>
              {posterFile ? `Poster selected: ${posterFile.name}` : 'Attach Event Poster (JPEG/PNG/WebP <= 10 MB)'}
            </Text>
          </TouchableOpacity>

          {/* Switches */}
          <View style={[styles.switchCard, { backgroundColor: theme.card, borderColor: theme.border }]}>
            {!editEvent && (
              <View style={styles.sRow}>
                <Text style={{ color: theme.text, fontWeight: '700' }}>Team Event</Text>
                <Switch value={isTeamEvent} onValueChange={setIsTeamEvent} />
              </View>
            )}
            {isTeamEvent && !editEvent && (
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TextInput
                  value={teamMin}
                  onChangeText={setTeamMin}
                  placeholder="Min Team"
                  keyboardType="number-pad"
                  style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border }]}
                />
                <TextInput
                  value={teamMax}
                  onChangeText={setTeamMax}
                  placeholder="Max Team"
                  keyboardType="number-pad"
                  style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border }]}
                />
              </View>
            )}
            <View style={styles.sRow}>
              <Text style={{ color: theme.text, fontWeight: '700' }}>OD Eligible (Signed QR Ticket)</Text>
              <Switch value={odEligible} onValueChange={setOdEligible} />
            </View>
            <View style={styles.sRow}>
              <Text style={{ color: theme.text, fontWeight: '700' }}>Auto-Waitlist When Full</Text>
              <Switch value={waitlistEnabled} onValueChange={setWaitlistEnabled} />
            </View>
            <View style={styles.sRow}>
              <Text style={{ color: theme.text, fontWeight: '700' }}>Refund Allowed on Cancellation</Text>
              <Switch value={refundAllowed} onValueChange={setRefundAllowed} />
            </View>
            {refundAllowed && (
              <View style={styles.sRow}>
                <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>Refund Cutoff (hours before start)</Text>
                <TextInput
                  value={refundCutoffHours}
                  onChangeText={setRefundCutoffHours}
                  keyboardType="number-pad"
                  style={[styles.input, { width: 76, paddingVertical: 6, textAlign: 'center', color: theme.text, borderColor: theme.border }]}
                />
              </View>
            )}
          </View>

          {/* Custom Registration Questions */}
          {!editEvent && (
            <View style={[styles.switchCard, { backgroundColor: theme.card, borderColor: theme.border }]}>
              <Text style={styles.label}>CUSTOM REGISTRATION FORM QUESTIONS ({questions.length})</Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TextInput
                  value={newQuestionLabel}
                  onChangeText={setNewQuestionLabel}
                  placeholder="e.g. GitHub Profile URL or T-Shirt Size"
                  placeholderTextColor={theme.textMuted}
                  style={[styles.input, { flex: 1, color: theme.text, borderColor: theme.border }]}
                />
                <TouchableOpacity
                  onPress={addQuestion}
                  style={[styles.miniBtn, { backgroundColor: theme.primary }]}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>+ Add</Text>
                </TouchableOpacity>
              </View>
              {questions.map((q, idx) => (
                <View key={q.key} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                  <Text style={{ color: theme.text, fontSize: 12.5, flex: 1 }}>
                    {idx + 1}. {q.label} {q.required ? '(Required)' : ''}
                  </Text>
                  <View style={{ flexDirection: 'row', gap: 10 }}>
                    <TouchableOpacity
                      onPress={() =>
                        setQuestions((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, required: !item.required } : item))
                        )
                      }
                    >
                      <Text style={{ color: theme.primary, fontSize: 11.5, fontWeight: '800' }}>
                        {q.required ? 'Optional' : 'Required'}
                      </Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => setQuestions((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      <Ionicons name="trash-outline" size={16} color={theme.danger} />
                    </TouchableOpacity>
                  </View>
                </View>
              ))}
            </View>
          )}

          <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
            <TouchableOpacity
              style={[styles.btn, { flex: 1, backgroundColor: theme.card, borderWidth: 1, borderColor: theme.border }]}
              onPress={() => void submit(false)}
              disabled={busy}
            >
              <Text style={{ color: theme.text, fontWeight: '800' }}>Save Draft</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.btn, { flex: 1, backgroundColor: theme.primary }]}
              onPress={() => void submit(true)}
              disabled={busy}
            >
              {busy ? (
                <ActivityIndicator color="#FFF" />
              ) : (
                <Text style={{ color: '#FFF', fontWeight: '900' }}>
                  {editEvent ? 'Save & Publish' : 'Publish to Wheel'}
                </Text>
              )}
            </TouchableOpacity>
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 48, paddingBottom: 14, paddingHorizontal: 16, borderBottomWidth: 1 },
  body: { padding: 16, gap: 12, maxWidth: 640, width: '100%', alignSelf: 'center', paddingBottom: 52 },
  label: { fontSize: 10.5, fontWeight: '900', color: '#94A3B8', letterSpacing: 1 },
  chip: { paddingHorizontal: 13, paddingVertical: 8, borderRadius: 999, borderWidth: 1 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14 },
  switchCard: { borderRadius: 16, padding: 14, borderWidth: 1, gap: 10 },
  sRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  btn: { paddingVertical: 14, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  miniBtn: { paddingHorizontal: 14, borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
  posterBtn: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 13, borderRadius: 13, borderWidth: 1, borderStyle: 'dashed' },
  errorBox: { flexDirection: 'row', gap: 8, alignItems: 'center', backgroundColor: 'rgba(220,38,38,0.12)', padding: 12, borderRadius: 12 },
  conflictBox: { backgroundColor: 'rgba(245,158,11,0.12)', borderWidth: 1.2, borderColor: '#F59E0B', borderRadius: 14, padding: 12 },
});
