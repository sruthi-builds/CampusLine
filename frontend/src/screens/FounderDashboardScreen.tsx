import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  ImageBackground,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { formatCollegeTime, getUserTimezone } from '../api/http';
import { founderApi } from '../api/services/founderApi';
import { notificationsApi } from '../api/services/notificationsApi';
import type {
  FounderAuditLogsOut,
  FounderCollegeAdminRequestOut,
  FounderCollegePrimaryAdminRowOut,
  FounderDomainOut,
  FounderIdQueueItemOut,
  FounderReportOut,
  InstitutionApplicationOut,
  NotificationOut,
  UserOut,
} from '../api/types';
import { AuthImage } from '../components/AuthImage';
import { LiquidGlassCard, LiquidGlassPill } from '../components/LiquidGlass';
import { useAuth } from '../context/AuthContext';
import { useDebouncedValue, useLatestAsyncController } from '../hooks/useDebouncedValue';
import { OBSERVATORY, OBSERVATORY_WALLPAPER, SERIF_FONT } from '../theme/observatoryTheme';

type FounderTab =
  | 'queue'
  | 'institutions'
  | 'reports'
  | 'domains'
  | 'admins'
  | 'directory'
  | 'notifications'
  | 'recovery'
  | 'audit';

const TABS: ReadonlyArray<{ key: FounderTab; label: string; icon: keyof typeof Ionicons.glyphMap }> = [
  { key: 'queue', label: 'ID Queue', icon: 'id-card-outline' },
  { key: 'institutions', label: 'Institutions', icon: 'business-outline' },
  { key: 'reports', label: 'Reports', icon: 'flag-outline' },
  { key: 'domains', label: 'Domains', icon: 'globe-outline' },
  { key: 'admins', label: 'College Admins', icon: 'shield-checkmark-outline' },
  { key: 'directory', label: 'Users', icon: 'people-outline' },
  { key: 'notifications', label: 'Notifications', icon: 'notifications-outline' },
  { key: 'recovery', label: 'Recovery', icon: 'medkit-outline' },
  { key: 'audit', label: 'Audit Log', icon: 'document-text-outline' },
];

interface ConfirmPrompt {
  title: string;
  message: string;
  confirmLabel: string;
  destructive?: boolean;
  onConfirm: () => Promise<void>;
}

function getStatusAppearance(status: string): { label: string; bg: string; fg: string; border: string } {
  switch (status) {
    case 'active':
    case 'approved':
      return {
        label: status.toUpperCase(),
        bg: OBSERVATORY.successBg,
        fg: OBSERVATORY.success,
        border: 'rgba(99, 210, 160, 0.45)',
      };
    case 'pending_activation':
      return {
        label: 'PENDING ACTIVATION',
        bg: OBSERVATORY.copperBg,
        fg: OBSERVATORY.accent,
        border: OBSERVATORY.border,
      };
    case 'pending':
    case 'pending_id':
    case 'id_review':
    case 'retake':
      return {
        label: status.replace(/_/g, ' ').toUpperCase(),
        bg: 'rgba(217, 178, 95, 0.16)',
        fg: OBSERVATORY.accent,
        border: OBSERVATORY.border,
      };
    case 'disabled':
    case 'rejected':
      return {
        label: status.toUpperCase(),
        bg: OBSERVATORY.dangerBg,
        fg: OBSERVATORY.danger,
        border: 'rgba(235, 107, 107, 0.45)',
      };
    default:
      return {
        label: status.replace(/_/g, ' ').toUpperCase(),
        bg: OBSERVATORY.surfaceAlt,
        fg: OBSERVATORY.textMuted,
        border: OBSERVATORY.borderSoft,
      };
  }
}

function resolveNotificationTarget(
  n: NotificationOut
): { tab: FounderTab; highlightId?: string } | null {
  const cat = (n.category || '').toLowerCase();
  const data = n.data || {};
  const entityId =
    (typeof data.verification_id === 'string' && data.verification_id) ||
    (typeof data.application_id === 'string' && data.application_id) ||
    (typeof data.report_id === 'string' && data.report_id) ||
    (typeof data.request_id === 'string' && data.request_id) ||
    (typeof data.entity_id === 'string' && data.entity_id) ||
    undefined;

  if (cat.includes('institution')) return { tab: 'institutions', highlightId: entityId };
  if (cat.includes('report')) return { tab: 'reports', highlightId: entityId };
  if (cat.includes('college_admin') || cat.includes('admin_request')) {
    return { tab: 'admins', highlightId: entityId };
  }
  if (cat.includes('id') || cat.includes('verification')) {
    return { tab: 'queue', highlightId: entityId };
  }
  return null;
}

const ObsBadge: React.FC<{ label: string; tone?: 'brass' | 'copper' | 'success' | 'danger' | 'muted' }> = ({
  label,
  tone = 'brass',
}) => {
  const palette =
    tone === 'success'
      ? { bg: OBSERVATORY.successBg, fg: OBSERVATORY.success, border: 'rgba(99, 210, 160, 0.45)' }
      : tone === 'danger'
      ? { bg: OBSERVATORY.dangerBg, fg: OBSERVATORY.danger, border: 'rgba(235, 107, 107, 0.45)' }
      : tone === 'copper'
      ? { bg: OBSERVATORY.copperBg, fg: OBSERVATORY.accent, border: 'rgba(184, 115, 51, 0.55)' }
      : tone === 'muted'
      ? { bg: OBSERVATORY.surfaceAlt, fg: OBSERVATORY.textMuted, border: OBSERVATORY.borderSoft }
      : { bg: 'rgba(217, 178, 95, 0.16)', fg: OBSERVATORY.accent, border: OBSERVATORY.border };

  return (
    <View style={[styles.badge, { backgroundColor: palette.bg, borderColor: palette.border }]}>
      <Text style={{ color: palette.fg, fontSize: 10.5, fontWeight: '800', letterSpacing: 0.4 }}>
        {label}
      </Text>
    </View>
  );
};

const ObsButton: React.FC<{
  title: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'danger';
  disabled?: boolean;
  loading?: boolean;
}> = ({ title, onPress, variant = 'primary', disabled = false, loading = false }) => {
  const bg =
    variant === 'primary'
      ? OBSERVATORY.accent
      : variant === 'danger'
      ? OBSERVATORY.danger
      : OBSERVATORY.surfaceAlt;
  const fg =
    variant === 'primary'
      ? OBSERVATORY.onAccent
      : variant === 'danger'
      ? '#FFFFFF'
      : OBSERVATORY.text;
  const borderColor = variant === 'secondary' ? OBSERVATORY.border : 'transparent';

  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={disabled || loading}
      activeOpacity={0.82}
      style={[
        styles.btn,
        {
          backgroundColor: bg,
          borderColor,
          borderWidth: variant === 'secondary' ? 1 : 0,
          opacity: disabled || loading ? 0.55 : 1,
        },
      ]}
    >
      {loading ? (
        <ActivityIndicator size="small" color={fg} />
      ) : (
        <Text style={{ color: fg, fontWeight: '800', fontSize: 12.5 }}>{title}</Text>
      )}
    </TouchableOpacity>
  );
};

/**
 * Campus Observatory — Founder Command Desk.
 * Preserves the brass-and-navy Observatory aesthetic while keeping full /api/v1
 * integration across all 9 founder workflows.
 */
export const FounderDashboardScreen: React.FC = () => {
  const { user, logout } = useAuth();
  const { width } = useWindowDimensions();
  const isWide = width >= 700;
  const tz = getUserTimezone(user);

  const [tab, setTab] = useState<FounderTab>('queue');
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [confirmPrompt, setConfirmPrompt] = useState<ConfirmPrompt | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [highlightId, setHighlightId] = useState<string | null>(null);

  // Data stores
  const [idFilter, setIdFilter] = useState<'pending' | 'retake' | 'approved' | 'rejected' | 'all'>('pending');
  const [idQueue, setIdQueue] = useState<FounderIdQueueItemOut[]>([]);
  const [instFilter, setInstFilter] = useState<'pending' | 'approved' | 'rejected' | 'all'>('pending');
  const [institutions, setInstitutions] = useState<InstitutionApplicationOut[]>([]);
  const [reportFilter, setReportFilter] = useState<'all' | 'open' | 'reviewed' | 'actioned' | 'dismissed'>('all');
  const [reports, setReports] = useState<FounderReportOut[]>([]);
  const [domains, setDomains] = useState<FounderDomainOut[]>([]);
  const [collegePrimaries, setCollegePrimaries] = useState<FounderCollegePrimaryAdminRowOut[]>([]);
  const [adminRequests, setAdminRequests] = useState<FounderCollegeAdminRequestOut[]>([]);
  const [users, setUsers] = useState<UserOut[]>([]);
  const [notifications, setNotifications] = useState<NotificationOut[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [audit, setAudit] = useState<FounderAuditLogsOut | null>(null);

  // Inputs — ID Queue / Reports / Institutions / Domains
  const [decisionReason, setDecisionReason] = useState('');
  const [reportNote, setReportNote] = useState('');
  const [instNote, setInstNote] = useState('');
  const [instBusyId, setInstBusyId] = useState<string | null>(null);
  const [newColName, setNewColName] = useState('');
  const [newColSlug, setNewColSlug] = useState('');
  const [newColDomain, setNewColDomain] = useState('');
  const [newColTz, setNewColTz] = useState('Asia/Kolkata');
  const [newColCity, setNewColCity] = useState('');

  // Inputs — College Admins & Primary Replacement
  const [replaceCollegeId, setReplaceCollegeId] = useState<string | null>(null);
  const [replaceQuery, setReplaceQuery] = useState('');
  const [replaceCandidates, setReplaceCandidates] = useState<UserOut[]>([]);
  const [replaceTargetUserId, setReplaceTargetUserId] = useState('');
  const [replaceReason, setReplaceReason] = useState('');
  const [adminSuspendReason, setAdminSuspendReason] = useState('');

  // Inputs — Users Directory
  const [userSearch, setUserSearch] = useState('');
  const debouncedUserSearch = useDebouncedValue(userSearch, 250);
  const [roleFilter, setRoleFilter] = useState<'all' | 'student' | 'faculty' | 'college_admin' | 'founder'>('all');
  const [userStatusFilter, setUserStatusFilter] = useState<
    'all' | 'active' | 'pending_activation' | 'pending_id' | 'id_review' | 'retake' | 'rejected' | 'disabled' | 'graduated'
  >('all');
  const [userActionReason, setUserActionReason] = useState('');
  const userSearchCtrl = useLatestAsyncController();

  // Inputs — Notifications & Recovery
  const [readingIds, setReadingIds] = useState<Record<string, boolean>>({});
  const [markingAll, setMarkingAll] = useState(false);
  const [reassignClubId, setReassignClubId] = useState('');
  const [reassignNewFacultyId, setReassignNewFacultyId] = useState('');
  const [reassignRemoveUserId, setReassignRemoveUserId] = useState('');
  const [reassignReason, setReassignReason] = useState('');

  const refreshUnread = useCallback(async () => {
    try {
      const res = await notificationsApi.getUnreadCount();
      setUnreadCount(res.unread_count);
    } catch {
      // keep existing count on transient failure
    }
  }, []);

  const loadActiveTab = useCallback(async () => {
    setLoading(true);
    try {
      if (tab === 'queue') {
        setIdQueue(await founderApi.listIdQueue(idFilter));
      } else if (tab === 'institutions') {
        setInstitutions(await founderApi.listInstitutionApplications(instFilter === 'all' ? undefined : instFilter));
      } else if (tab === 'reports') {
        setReports(await founderApi.listReports(reportFilter));
      } else if (tab === 'domains') {
        setDomains(await founderApi.listDomains());
      } else if (tab === 'admins') {
        const [primaries, reqs] = await Promise.all([
          founderApi.listCollegeAdmins(),
          founderApi.listCollegeAdminRequests('all'),
        ]);
        setCollegePrimaries(primaries);
        setAdminRequests(reqs);
      } else if (tab === 'notifications') {
        const [list, cnt] = await Promise.all([
          notificationsApi.list(),
          notificationsApi.getUnreadCount(),
        ]);
        setNotifications(list);
        setUnreadCount(cnt.unread_count);
      } else if (tab === 'audit') {
        setAudit(await founderApi.getAuditLogs(100));
      }
    } catch (e: any) {
      setBanner({ kind: 'error', text: e?.message || 'Could not load founder data.' });
    } finally {
      setLoading(false);
    }
  }, [tab, idFilter, instFilter, reportFilter]);

  useEffect(() => {
    void refreshUnread();
  }, [refreshUnread]);

  useEffect(() => {
    if (tab !== 'directory' && tab !== 'recovery') {
      void loadActiveTab();
    }
  }, [tab, loadActiveTab]);

  // Debounced Users search with AbortController
  useEffect(() => {
    if (tab !== 'directory') return;
    const { signal, isLatest } = userSearchCtrl.next();
    setLoading(true);
    founderApi
      .searchUsersFiltered(
        { q: debouncedUserSearch, role: roleFilter, status_filter: userStatusFilter },
        signal
      )
      .then((rows) => {
        if (isLatest()) setUsers(rows);
      })
      .catch((e: any) => {
        if (e?.name !== 'AbortError' && isLatest()) {
          setBanner({ kind: 'error', text: e?.message || 'User search failed.' });
        }
      })
      .finally(() => {
        if (isLatest()) setLoading(false);
      });
  }, [tab, debouncedUserSearch, roleFilter, userStatusFilter, userSearchCtrl]);

  const handleRefresh = async () => {
    setRefreshing(true);
    setBanner(null);
    try {
      await refreshUnread();
      if (tab === 'directory') {
        const rows = await founderApi.searchUsersFiltered({
          q: userSearch,
          role: roleFilter,
          status_filter: userStatusFilter,
        });
        setUsers(rows);
      } else if (tab !== 'recovery') {
        await loadActiveTab();
      }
    } catch (e: any) {
      setBanner({ kind: 'error', text: e?.message || 'Refresh failed.' });
    } finally {
      setRefreshing(false);
    }
  };

  if (!user || user.role !== 'founder') {
    return (
      <ImageBackground source={OBSERVATORY_WALLPAPER} style={styles.bg} resizeMode="cover">
        <View style={[styles.scrim, { backgroundColor: OBSERVATORY.scrim }]}>
          <View style={[styles.centerWrap, styles.safePad]}>
            <LiquidGlassCard isDark accentBorder={OBSERVATORY.border} style={styles.obsCard}>
              <Text style={styles.kickerText}>CAMPUS OBSERVATORY</Text>
              <Text style={styles.headerTitle}>Founder Command Desk</Text>
              <Text style={{ color: OBSERVATORY.danger, marginTop: 8, fontWeight: '700' }}>
                Founder access only (enforced server-side).
              </Text>
            </LiquidGlassCard>
          </View>
        </View>
      </ImageBackground>
    );
  }

  return (
    <ImageBackground source={OBSERVATORY_WALLPAPER} style={styles.bg} resizeMode="cover">
      <View style={[styles.scrim, { backgroundColor: OBSERVATORY.scrim }]}>
        <View style={[styles.safeFill, styles.safePad]}>
          <ScrollView
            contentContainerStyle={styles.scrollBody}
            keyboardShouldPersistTaps="handled"
            refreshControl={
              <RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} tintColor={OBSERVATORY.accent} />
            }
          >
            <View style={styles.container}>
              {/* Brass-accented Observatory Header Plate */}
              <View style={styles.headerPlate}>
                <View style={{ flex: 1, gap: 4 }}>
                  <View style={styles.kickerRow}>
                    <View style={styles.kickerDot} />
                    <Text style={styles.kickerText}>CAMPUS OBSERVATORY</Text>
                  </View>
                  <Text style={styles.headerTitle}>Founder Command Desk</Text>
                  <Text style={styles.headerSub}>
                    {user.name} · Platform oversight, encrypted ID verification, safety reports, governance & audit trail
                  </Text>
                </View>

                <View style={styles.headerActions}>
                  {unreadCount > 0 && (
                    <TouchableOpacity
                      onPress={() => {
                        setTab('notifications');
                        setBanner(null);
                      }}
                      style={styles.alertChip}
                    >
                      <Ionicons name="notifications" size={14} color={OBSERVATORY.onAccent} />
                      <Text style={{ color: OBSERVATORY.onAccent, fontWeight: '900', fontSize: 11.5 }}>
                        {unreadCount}
                      </Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity
                    onPress={() => void handleRefresh()}
                    accessibilityLabel="Refresh dashboard"
                    style={styles.headerIconBtn}
                  >
                    <Ionicons name="refresh" size={18} color={OBSERVATORY.accent} />
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => void logout()}
                    accessibilityLabel="Log out"
                    style={[styles.headerIconBtn, { borderColor: 'rgba(235, 107, 107, 0.45)' }]}
                  >
                    <Ionicons name="log-out-outline" size={18} color={OBSERVATORY.danger} />
                  </TouchableOpacity>
                </View>
              </View>

              {/* 9-Tab Navigation: wraps cleanly on desktop, horizontal scroll on narrow mobile */}
              {isWide ? (
                <View style={styles.tabWrap}>
                  {TABS.map((t) => {
                    const active = tab === t.key;
                    const label =
                      t.key === 'notifications' && unreadCount > 0
                        ? `${t.label} (${unreadCount})`
                        : t.label;
                    return (
                      <LiquidGlassPill
                        key={t.key}
                        isDark
                        active={active}
                        activeColor={OBSERVATORY.accent}
                        onPress={() => {
                          setTab(t.key);
                          setHighlightId(null);
                          setBanner(null);
                        }}
                      >
                        <Ionicons
                          name={t.icon}
                          size={14}
                          color={active ? OBSERVATORY.onAccent : OBSERVATORY.accent}
                        />
                        <Text
                          style={{
                            color: active ? OBSERVATORY.onAccent : OBSERVATORY.text,
                            fontWeight: '800',
                            fontSize: 12.5,
                          }}
                        >
                          {label}
                        </Text>
                      </LiquidGlassPill>
                    );
                  })}
                </View>
              ) : (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.tabScroll}
                >
                  {TABS.map((t) => {
                    const active = tab === t.key;
                    const label =
                      t.key === 'notifications' && unreadCount > 0
                        ? `${t.label} (${unreadCount})`
                        : t.label;
                    return (
                      <LiquidGlassPill
                        key={t.key}
                        isDark
                        active={active}
                        activeColor={OBSERVATORY.accent}
                        onPress={() => {
                          setTab(t.key);
                          setHighlightId(null);
                          setBanner(null);
                        }}
                      >
                        <Ionicons
                          name={t.icon}
                          size={14}
                          color={active ? OBSERVATORY.onAccent : OBSERVATORY.accent}
                        />
                        <Text
                          style={{
                            color: active ? OBSERVATORY.onAccent : OBSERVATORY.text,
                            fontWeight: '800',
                            fontSize: 12,
                          }}
                        >
                          {label}
                        </Text>
                      </LiquidGlassPill>
                    );
                  })}
                </ScrollView>
              )}

              {/* Feedback Banner */}
              {banner && (
                <View
                  style={[
                    styles.bannerBox,
                    {
                      backgroundColor:
                        banner.kind === 'error' ? OBSERVATORY.dangerBg : OBSERVATORY.successBg,
                      borderColor:
                        banner.kind === 'error'
                          ? 'rgba(235, 107, 107, 0.5)'
                          : 'rgba(99, 210, 160, 0.5)',
                    },
                  ]}
                >
                  <Text
                    style={{
                      color: banner.kind === 'error' ? OBSERVATORY.danger : OBSERVATORY.success,
                      fontWeight: '800',
                      fontSize: 12.5,
                      flex: 1,
                    }}
                  >
                    {banner.text}
                  </Text>
                  <TouchableOpacity onPress={() => setBanner(null)}>
                    <Ionicons name="close" size={16} color={OBSERVATORY.textMuted} />
                  </TouchableOpacity>
                </View>
              )}

              {loading && <ActivityIndicator color={OBSERVATORY.accent} style={{ marginVertical: 10 }} />}

              {/* 1. ID QUEUE */}
              {tab === 'queue' && (
                <View style={styles.sectionStack}>
                  <View style={styles.filterWrap}>
                    {(['pending', 'retake', 'approved', 'rejected', 'all'] as const).map((st) => (
                      <LiquidGlassPill
                        key={st}
                        isDark
                        active={idFilter === st}
                        activeColor={OBSERVATORY.accent}
                        onPress={() => setIdFilter(st)}
                      >
                        <Text
                          style={{
                            color: idFilter === st ? OBSERVATORY.onAccent : OBSERVATORY.text,
                            fontWeight: '800',
                            fontSize: 11.5,
                          }}
                        >
                          {st.toUpperCase()}
                        </Text>
                      </LiquidGlassPill>
                    ))}
                  </View>

                  <TextInput
                    value={decisionReason}
                    onChangeText={setDecisionReason}
                    placeholder="Decision reason (required for Reject or Retake)"
                    placeholderTextColor={OBSERVATORY.textMuted}
                    style={styles.input}
                  />

                  {idQueue.length === 0 ? (
                    <LiquidGlassCard isDark accentBorder={OBSERVATORY.border} style={styles.obsCard}>
                      <Text style={{ color: OBSERVATORY.textMuted, fontSize: 13 }}>
                        No {idFilter} ID verifications in queue.
                      </Text>
                    </LiquidGlassCard>
                  ) : (
                    idQueue.map((v) => {
                      const highlighted = highlightId === v.id;
                      const badge = getStatusAppearance(v.status);
                      return (
                        <LiquidGlassCard
                          key={v.id}
                          isDark
                          accentBorder={highlighted ? OBSERVATORY.accent : OBSERVATORY.border}
                          style={styles.obsCard}
                        >
                          <View style={styles.rowBetween}>
                            <Text style={styles.cardTitle}>
                              {highlighted ? '★ ' : ''}
                              {v.user.name}
                            </Text>
                            <View style={styles.rowWrap}>
                              <ObsBadge label={v.user.role} tone="copper" />
                              <View style={[styles.badge, { backgroundColor: badge.bg, borderColor: badge.border }]}>
                                <Text style={{ color: badge.fg, fontSize: 10.5, fontWeight: '800' }}>{badge.label}</Text>
                              </View>
                            </View>
                          </View>
                          <Text style={styles.mutedLine}>
                            {v.user.email} · {v.user.college_name}
                            {v.auto_decision ? ` · Advisory: ${v.auto_decision}` : ''}
                          </Text>
                          {v.liveness_prompt ? (
                            <Text style={styles.mutedLine}>Liveness Prompt: “{v.liveness_prompt}”</Text>
                          ) : null}
                          {Array.isArray(v.checks?.flags) && v.checks.flags.length > 0 && (
                            <Text style={{ color: OBSERVATORY.accent, fontSize: 12, fontWeight: '700' }}>
                              Flags: {v.checks.flags.join(', ')}
                            </Text>
                          )}
                          {v.review_reason ? (
                            <Text style={styles.mutedLine}>Review note: {v.review_reason}</Text>
                          ) : null}

                          <View style={styles.previewRow}>
                            <AuthImage
                              path={founderApi.getIdFilePath(v.id, 'id_card')}
                              style={styles.idPreview}
                              resizeMode="contain"
                            />
                            {v.mode !== 'student_id_only' && (
                              <AuthImage
                                path={founderApi.getIdFilePath(v.id, 'selfie')}
                                style={styles.idPreview}
                                resizeMode="contain"
                              />
                            )}
                          </View>

                          {v.status === 'approved' ? (
                            <ObsBadge label="Approved — account is active" tone="success" />
                          ) : v.status === 'rejected' ? (
                            <ObsButton
                              title="Allow Retake"
                              variant="secondary"
                              onPress={async () => {
                                if (!decisionReason.trim()) {
                                  setBanner({ kind: 'error', text: 'Enter a reason before reopening for retake.' });
                                  return;
                                }
                                try {
                                  await founderApi.decideId(v.id, 'retake', decisionReason);
                                  setDecisionReason('');
                                  setBanner({ kind: 'ok', text: `Reopened ${v.user.name} for retake.` });
                                  await loadActiveTab();
                                } catch (e: any) {
                                  setBanner({ kind: 'error', text: e?.message || 'Retake update failed.' });
                                }
                              }}
                            />
                          ) : (
                            <View style={styles.btnRow}>
                              <ObsButton
                                title="Approve"
                                onPress={async () => {
                                  try {
                                    await founderApi.decideId(v.id, 'approve');
                                    setBanner({ kind: 'ok', text: `Approved ${v.user.name}.` });
                                    await loadActiveTab();
                                  } catch (e: any) {
                                    setBanner({ kind: 'error', text: e?.message || 'Approval failed.' });
                                  }
                                }}
                              />
                              <ObsButton
                                title="Retake"
                                variant="secondary"
                                onPress={async () => {
                                  try {
                                    await founderApi.decideId(
                                      v.id,
                                      'retake',
                                      decisionReason || 'Blurry ID photo, please retake'
                                    );
                                    setDecisionReason('');
                                    setBanner({ kind: 'ok', text: `Requested retake from ${v.user.name}.` });
                                    await loadActiveTab();
                                  } catch (e: any) {
                                    setBanner({ kind: 'error', text: e?.message || 'Retake failed.' });
                                  }
                                }}
                              />
                              <ObsButton
                                title="Reject"
                                variant="danger"
                                onPress={() =>
                                  setConfirmPrompt({
                                    title: 'Reject ID Verification',
                                    message: `Reject verification for ${v.user.name} (${v.user.email})?`,
                                    confirmLabel: 'Confirm Reject',
                                    destructive: true,
                                    onConfirm: async () => {
                                      await founderApi.decideId(
                                        v.id,
                                        'reject',
                                        decisionReason || 'ID could not be verified'
                                      );
                                      setDecisionReason('');
                                      setBanner({ kind: 'ok', text: `Rejected ${v.user.name}.` });
                                      await loadActiveTab();
                                    },
                                  })
                                }
                              />
                            </View>
                          )}
                        </LiquidGlassCard>
                      );
                    })
                  )}
                </View>
              )}

              {/* 2. INSTITUTIONS */}
              {tab === 'institutions' && (
                <View style={styles.sectionStack}>
                  <View style={styles.filterWrap}>
                    {(['pending', 'approved', 'rejected', 'all'] as const).map((st) => (
                      <LiquidGlassPill
                        key={st}
                        isDark
                        active={instFilter === st}
                        activeColor={OBSERVATORY.accent}
                        onPress={() => setInstFilter(st)}
                      >
                        <Text
                          style={{
                            color: instFilter === st ? OBSERVATORY.onAccent : OBSERVATORY.text,
                            fontWeight: '800',
                            fontSize: 11.5,
                          }}
                        >
                          {st.toUpperCase()}
                        </Text>
                      </LiquidGlassPill>
                    ))}
                  </View>

                  <TextInput
                    value={instNote}
                    onChangeText={setInstNote}
                    placeholder="Institution review note (optional for approval, recommended for rejection)"
                    placeholderTextColor={OBSERVATORY.textMuted}
                    style={styles.input}
                  />

                  {institutions.length === 0 ? (
                    <LiquidGlassCard isDark accentBorder={OBSERVATORY.border} style={styles.obsCard}>
                      <Text style={{ color: OBSERVATORY.textMuted, fontSize: 13 }}>
                        No institution onboarding applications in this filter.
                      </Text>
                    </LiquidGlassCard>
                  ) : (
                    institutions.map((app) => {
                      const highlighted = highlightId === app.id;
                      return (
                        <LiquidGlassCard
                          key={app.id}
                          isDark
                          accentBorder={highlighted ? OBSERVATORY.accent : OBSERVATORY.border}
                          style={styles.obsCard}
                        >
                          <View style={styles.rowBetween}>
                            <Text style={styles.cardTitle}>
                              {highlighted ? '★ ' : ''}
                              {app.institution_name} ({app.college_slug || 'auto'})
                            </Text>
                            <ObsBadge
                              label={app.status.toUpperCase()}
                              tone={app.status === 'approved' ? 'success' : app.status === 'rejected' ? 'danger' : 'brass'}
                            />
                          </View>
                          <Text style={styles.mutedLine}>
                            {app.city}
                            {app.state_region ? `, ${app.state_region}` : ''}, {app.country} · {app.timezone}
                            {app.website_url ? ` · ${app.website_url}` : ''}
                          </Text>
                          <Text style={styles.bodyLine}>
                            Domains: {app.official_domains.map((d) => `@${d.domain} (${d.allowed_role})`).join(', ')}
                          </Text>
                          <Text style={styles.mutedLine}>
                            Applicant: {app.applicant_title ? `${app.applicant_title} ` : ''}
                            {app.applicant_name} ({app.applicant_email}) · {app.applicant_designation} · {app.applicant_department}
                            {app.applicant_employee_id ? ` · Emp ID: ${app.applicant_employee_id}` : ''}
                            {app.applicant_phone ? ` · ${app.applicant_phone}` : ''}
                          </Text>
                          {app.applicant_note ? (
                            <Text style={styles.bodyLine}>Applicant note: {app.applicant_note}</Text>
                          ) : null}

                          {app.documents?.length > 0 && (
                            <View style={{ gap: 6, marginTop: 4 }}>
                              <Text style={styles.subHeading}>Supporting Documents ({app.documents.length})</Text>
                              {app.documents.map((doc) => (
                                <View key={doc.id} style={styles.subPanel}>
                                  <Text style={{ color: OBSERVATORY.text, fontSize: 12.5, fontWeight: '700' }}>
                                    {doc.original_filename} · {doc.doc_kind} · {Math.ceil(doc.byte_size / 1024)} KB
                                  </Text>
                                  <ObsButton
                                    title="Download / View (Audited)"
                                    variant="secondary"
                                    onPress={async () => {
                                      try {
                                        await founderApi.downloadInstitutionDocument(
                                          app.id,
                                          doc.id,
                                          doc.original_filename,
                                          doc.content_type
                                        );
                                        setBanner({ kind: 'ok', text: `Opened ${doc.original_filename}.` });
                                      } catch (e: any) {
                                        setBanner({ kind: 'error', text: e?.message || 'Document download failed.' });
                                      }
                                    }}
                                  />
                                </View>
                              ))}
                            </View>
                          )}

                          {app.review_note ? (
                            <Text style={styles.mutedLine}>Review note: {app.review_note}</Text>
                          ) : null}

                          {app.status === 'pending' && (
                            <View style={styles.btnRow}>
                              <ObsButton
                                title="Approve & Appoint Admin"
                                loading={instBusyId === app.id}
                                onPress={async () => {
                                  setInstBusyId(app.id);
                                  try {
                                    await founderApi.decideInstitutionApplication(
                                      app.id,
                                      'approved',
                                      instNote || 'Approved by founder'
                                    );
                                    setInstNote('');
                                    setBanner({
                                      kind: 'ok',
                                      text: `Approved ${app.institution_name} and appointed Primary Admin.`,
                                    });
                                    await loadActiveTab();
                                  } catch (e: any) {
                                    setBanner({ kind: 'error', text: e?.message || 'Approval failed.' });
                                  } finally {
                                    setInstBusyId(null);
                                  }
                                }}
                              />
                              <ObsButton
                                title="Reject"
                                variant="danger"
                                loading={instBusyId === app.id}
                                onPress={() =>
                                  setConfirmPrompt({
                                    title: 'Reject Institution Application',
                                    message: `Reject onboarding for ${app.institution_name}? Audit history is preserved.`,
                                    confirmLabel: 'Confirm Reject',
                                    destructive: true,
                                    onConfirm: async () => {
                                      setInstBusyId(app.id);
                                      try {
                                        await founderApi.decideInstitutionApplication(
                                          app.id,
                                          'rejected',
                                          instNote || 'Rejected by founder'
                                        );
                                        setInstNote('');
                                        setBanner({ kind: 'ok', text: `Rejected ${app.institution_name}.` });
                                        await loadActiveTab();
                                      } finally {
                                        setInstBusyId(null);
                                      }
                                    },
                                  })
                                }
                              />
                            </View>
                          )}
                        </LiquidGlassCard>
                      );
                    })
                  )}
                </View>
              )}

              {/* 3. REPORTS */}
              {tab === 'reports' && (
                <View style={styles.sectionStack}>
                  <View style={styles.filterWrap}>
                    {(['all', 'open', 'reviewed', 'actioned', 'dismissed'] as const).map((st) => (
                      <LiquidGlassPill
                        key={st}
                        isDark
                        active={reportFilter === st}
                        activeColor={OBSERVATORY.accent}
                        onPress={() => setReportFilter(st)}
                      >
                        <Text
                          style={{
                            color: reportFilter === st ? OBSERVATORY.onAccent : OBSERVATORY.text,
                            fontWeight: '800',
                            fontSize: 11.5,
                          }}
                        >
                          {st.toUpperCase()}
                        </Text>
                      </LiquidGlassPill>
                    ))}
                  </View>

                  <TextInput
                    value={reportNote}
                    onChangeText={setReportNote}
                    placeholder="Resolution note (optional)"
                    placeholderTextColor={OBSERVATORY.textMuted}
                    style={styles.input}
                  />

                  {reports.length === 0 ? (
                    <LiquidGlassCard isDark accentBorder={OBSERVATORY.border} style={styles.obsCard}>
                      <Text style={{ color: OBSERVATORY.textMuted, fontSize: 13 }}>No safety reports in this filter.</Text>
                    </LiquidGlassCard>
                  ) : (
                    reports.map((r) => {
                      const highlighted = highlightId === r.id;
                      return (
                        <LiquidGlassCard
                          key={r.id}
                          isDark
                          accentBorder={highlighted ? OBSERVATORY.accent : OBSERVATORY.border}
                          style={styles.obsCard}
                        >
                          <View style={styles.rowBetween}>
                            <Text style={styles.cardTitle}>
                              {highlighted ? '★ ' : ''}
                              {r.target_name || r.target_email || r.target_type}
                            </Text>
                            <ObsBadge
                              label={r.status.toUpperCase()}
                              tone={r.status === 'actioned' ? 'danger' : r.status === 'open' ? 'brass' : 'muted'}
                            />
                          </View>
                          <Text style={styles.mutedLine}>
                            Reason: {r.reason} · Reporter: {r.reporter_name || '—'} ·{' '}
                            {formatCollegeTime(r.created_at, tz, 'full')}
                          </Text>
                          {r.details ? <Text style={styles.bodyLine}>{r.details}</Text> : null}
                          {r.reported_message_snapshot ? (
                            <View style={styles.subPanel}>
                              <Text style={styles.subHeading}>Reported Message Snapshot</Text>
                              <Text style={styles.bodyLine}>“{r.reported_message_snapshot}”</Text>
                            </View>
                          ) : null}
                          {r.resolution_note ? (
                            <Text style={styles.mutedLine}>Resolution: {r.resolution_note}</Text>
                          ) : null}
                          {r.status === 'open' && (
                            <View style={styles.btnRow}>
                              {(['reviewed', 'actioned', 'dismissed'] as const).map((st) => (
                                <ObsButton
                                  key={st}
                                  title={`Mark ${st}`}
                                  variant={st === 'actioned' ? 'danger' : st === 'dismissed' ? 'secondary' : 'primary'}
                                  onPress={async () => {
                                    try {
                                      await founderApi.resolveReport(
                                        r.id,
                                        st,
                                        reportNote.trim() || `Marked ${st} by founder`
                                      );
                                      setReportNote('');
                                      setBanner({ kind: 'ok', text: `Report marked ${st}.` });
                                      await loadActiveTab();
                                    } catch (e: any) {
                                      setBanner({ kind: 'error', text: e?.message || 'Report update failed.' });
                                    }
                                  }}
                                />
                              ))}
                            </View>
                          )}
                        </LiquidGlassCard>
                      );
                    })
                  )}
                </View>
              )}

              {/* 4. DOMAINS */}
              {tab === 'domains' && (
                <View style={styles.sectionStack}>
                  <LiquidGlassCard isDark accentBorder={OBSERVATORY.border} style={styles.obsCard}>
                    <Text style={styles.serifHeading}>Add Approved College & Domain</Text>
                    <Text style={styles.mutedLine}>
                      Controls which official institutional email domains can register on CampusLine. Disabling a
                      domain stops new signups immediately.
                    </Text>
                    <TextInput
                      value={newColName}
                      onChangeText={setNewColName}
                      placeholder="College Name (e.g. SNU Chennai)"
                      placeholderTextColor={OBSERVATORY.textMuted}
                      style={styles.input}
                    />
                    <TextInput
                      value={newColSlug}
                      onChangeText={setNewColSlug}
                      placeholder="College Slug (optional, e.g. snuchennai)"
                      placeholderTextColor={OBSERVATORY.textMuted}
                      autoCapitalize="none"
                      style={styles.input}
                    />
                    <TextInput
                      value={newColDomain}
                      onChangeText={setNewColDomain}
                      placeholder="Official Domain (e.g. snuchennai.edu.in)"
                      placeholderTextColor={OBSERVATORY.textMuted}
                      autoCapitalize="none"
                      style={styles.input}
                    />
                    <View style={styles.rowWrap}>
                      <TextInput
                        value={newColTz}
                        onChangeText={setNewColTz}
                        placeholder="Timezone"
                        placeholderTextColor={OBSERVATORY.textMuted}
                        style={[styles.input, { flex: 1, minWidth: 150 }]}
                      />
                      <TextInput
                        value={newColCity}
                        onChangeText={setNewColCity}
                        placeholder="City"
                        placeholderTextColor={OBSERVATORY.textMuted}
                        style={[styles.input, { flex: 1, minWidth: 150 }]}
                      />
                    </View>
                    <ObsButton
                      title="Add Approved Domain"
                      onPress={async () => {
                        if (!newColName.trim() || !newColDomain.trim()) {
                          setBanner({ kind: 'error', text: 'College name and domain are required.' });
                          return;
                        }
                        try {
                          await founderApi.addDomain({
                            college_name: newColName.trim(),
                            college_slug: newColSlug.trim() || undefined,
                            domain: newColDomain.trim(),
                            college_timezone: newColTz.trim() || 'Asia/Kolkata',
                            college_city: newColCity.trim() || undefined,
                          });
                          setNewColName('');
                          setNewColSlug('');
                          setNewColDomain('');
                          setNewColCity('');
                          setBanner({ kind: 'ok', text: 'Approved domain added.' });
                          await loadActiveTab();
                        } catch (e: any) {
                          setBanner({ kind: 'error', text: e?.message || 'Could not add domain.' });
                        }
                      }}
                    />
                  </LiquidGlassCard>

                  {domains.map((d) => (
                    <LiquidGlassCard key={d.id} isDark accentBorder={OBSERVATORY.border} style={styles.obsCard}>
                      <View style={styles.rowBetween}>
                        <Text style={styles.cardTitle}>@{d.domain}</Text>
                        <ObsBadge
                          label={d.is_active ? 'ACTIVE' : 'DISABLED'}
                          tone={d.is_active ? 'success' : 'danger'}
                        />
                      </View>
                      <Text style={styles.mutedLine}>
                        {d.college_name} · {d.college_timezone}
                        {d.college_city ? ` · ${d.college_city}` : ''}
                      </Text>
                      <ObsButton
                        title={d.is_active ? 'Disable Domain' : 'Enable Domain'}
                        variant={d.is_active ? 'danger' : 'secondary'}
                        onPress={() =>
                          setConfirmPrompt({
                            title: d.is_active ? 'Disable Domain' : 'Enable Domain',
                            message: `${d.is_active ? 'Disable' : 'Enable'} signups for @${d.domain}?`,
                            confirmLabel: d.is_active ? 'Disable' : 'Enable',
                            destructive: d.is_active,
                            onConfirm: async () => {
                              await founderApi.toggleDomain(d.id, !d.is_active);
                              setBanner({
                                kind: 'ok',
                                text: `@${d.domain} ${d.is_active ? 'disabled' : 'enabled'}.`,
                              });
                              await loadActiveTab();
                            },
                          })
                        }
                      />
                    </LiquidGlassCard>
                  ))}
                </View>
              )}

              {/* 5. COLLEGE ADMINS */}
              {tab === 'admins' && (
                <View style={styles.sectionStack}>
                  <LiquidGlassCard isDark accentBorder={OBSERVATORY.border} style={styles.obsCard}>
                    <Text style={styles.serifHeading}>Primary College Administrators ({collegePrimaries.length})</Text>
                    <Text style={styles.mutedLine}>
                      Each college has at most one active Primary College Administrator. Replacing a primary
                      administrator transitions the prior primary back to a regular faculty account.
                    </Text>
                    <TextInput
                      value={adminSuspendReason}
                      onChangeText={setAdminSuspendReason}
                      placeholder="Audit reason for verification toggle or admin revocation"
                      placeholderTextColor={OBSERVATORY.textMuted}
                      style={styles.input}
                    />
                  </LiquidGlassCard>

                  {collegePrimaries.map((col) => {
                    const selected = replaceCollegeId === col.college_id;
                    return (
                      <LiquidGlassCard
                        key={col.college_id}
                        isDark
                        accentBorder={selected ? OBSERVATORY.accent : OBSERVATORY.border}
                        style={styles.obsCard}
                      >
                        <View style={styles.rowBetween}>
                          <Text style={styles.cardTitle}>
                            {col.college_name} ({col.college_slug})
                          </Text>
                          <ObsBadge
                            label={
                              col.verification_suspended
                                ? 'VERIFICATION SUSPENDED'
                                : col.is_active
                                ? 'ACTIVE'
                                : 'INACTIVE'
                            }
                            tone={col.verification_suspended || !col.is_active ? 'danger' : 'success'}
                          />
                        </View>
                        {col.primary_admin ? (
                          <Text style={styles.bodyLine}>
                            Primary: <Text style={{ fontWeight: '800' }}>{col.primary_admin.name}</Text> (
                            {col.primary_admin.email}) · since {formatCollegeTime(col.primary_admin.since, tz, 'full')}
                          </Text>
                        ) : (
                          <Text style={{ color: OBSERVATORY.danger, fontWeight: '700', fontSize: 12.5 }}>
                            No Primary College Administrator appointed yet.
                          </Text>
                        )}
                        <Text style={styles.mutedLine}>
                          Additional admins: {col.additional_admins.length}
                          {col.additional_admins.length > 0
                            ? ` (${col.additional_admins.map((a) => a.name).join(', ')})`
                            : ''}
                        </Text>

                        <View style={styles.btnRow}>
                          <ObsButton
                            title={
                              selected
                                ? 'Cancel Selection'
                                : col.primary_admin
                                ? 'Replace Primary Admin'
                                : 'Appoint Primary Admin'
                            }
                            variant={selected ? 'secondary' : 'primary'}
                            onPress={() => {
                              if (selected) {
                                setReplaceCollegeId(null);
                                setReplaceTargetUserId('');
                                setReplaceReason('');
                                setReplaceCandidates([]);
                              } else {
                                setReplaceCollegeId(col.college_id);
                                setReplaceTargetUserId('');
                                setReplaceReason('');
                                setReplaceCandidates([]);
                              }
                            }}
                          />
                          <ObsButton
                            title={col.verification_suspended ? 'Resume Verification' : 'Suspend Verification'}
                            variant={col.verification_suspended ? 'secondary' : 'danger'}
                            onPress={() =>
                              setConfirmPrompt({
                                title: col.verification_suspended ? 'Resume Verification' : 'Suspend Verification',
                                message: `${col.verification_suspended ? 'Resume' : 'Suspend'} ID verification for ${col.college_name}?`,
                                confirmLabel: col.verification_suspended ? 'Resume' : 'Suspend',
                                destructive: !col.verification_suspended,
                                onConfirm: async () => {
                                  await founderApi.setCollegeVerificationSuspended(
                                    col.college_id,
                                    !col.verification_suspended,
                                    adminSuspendReason.trim() || 'Founder oversight toggle'
                                  );
                                  setBanner({
                                    kind: 'ok',
                                    text: `Verification ${col.verification_suspended ? 'resumed' : 'suspended'} for ${col.college_name}.`,
                                  });
                                  await loadActiveTab();
                                },
                              })
                            }
                          />
                        </View>

                        {selected && (
                          <View style={[styles.subPanel, { marginTop: 6, gap: 8 }]}>
                            <Text style={styles.subHeading}>
                              {col.primary_admin
                                ? `Replacing ${col.primary_admin.name}`
                                : `Appointing Primary Admin for ${col.college_name}`}
                            </Text>
                            <TextInput
                              value={replaceQuery}
                              onChangeText={setReplaceQuery}
                              placeholder="Search active faculty by name or email"
                              placeholderTextColor={OBSERVATORY.textMuted}
                              style={styles.input}
                            />
                            <ObsButton
                              title="Find Eligible Faculty"
                              variant="secondary"
                              onPress={async () => {
                                try {
                                  const [facs, adms] = await Promise.all([
                                    founderApi.searchUsersFiltered({
                                      q: replaceQuery,
                                      role: 'faculty',
                                      status_filter: 'active',
                                      college_id: col.college_id,
                                    }),
                                    founderApi.searchUsersFiltered({
                                      q: replaceQuery,
                                      role: 'college_admin',
                                      status_filter: 'active',
                                      college_id: col.college_id,
                                    }),
                                  ]);
                                  setReplaceCandidates(
                                    [...facs, ...adms].filter((u) => u.id !== col.primary_admin?.user_id)
                                  );
                                } catch (e: any) {
                                  setBanner({ kind: 'error', text: e?.message || 'Faculty lookup failed.' });
                                }
                              }}
                            />
                            {replaceCandidates.map((cand) => (
                              <TouchableOpacity
                                key={cand.id}
                                onPress={() => setReplaceTargetUserId(cand.id)}
                                style={[
                                  styles.subPanel,
                                  {
                                    borderColor:
                                      replaceTargetUserId === cand.id ? OBSERVATORY.accent : OBSERVATORY.borderSoft,
                                  },
                                ]}
                              >
                                <Text style={{ color: OBSERVATORY.text, fontWeight: '700', fontSize: 12.5 }}>
                                  {cand.name} ({cand.role})
                                </Text>
                                <Text style={styles.mutedLine}>{cand.email}</Text>
                              </TouchableOpacity>
                            ))}
                            <TextInput
                              value={replaceTargetUserId}
                              onChangeText={setReplaceTargetUserId}
                              placeholder="Selected Faculty User UUID"
                              placeholderTextColor={OBSERVATORY.textMuted}
                              autoCapitalize="none"
                              style={styles.input}
                            />
                            <TextInput
                              value={replaceReason}
                              onChangeText={setReplaceReason}
                              placeholder="Audit reason (e.g. Leadership rotation)"
                              placeholderTextColor={OBSERVATORY.textMuted}
                              style={styles.input}
                            />
                            <ObsButton
                              title={col.primary_admin ? 'Confirm Replacement' : 'Confirm Appointment'}
                              variant="danger"
                              onPress={() => {
                                if (!replaceTargetUserId.trim()) {
                                  setBanner({ kind: 'error', text: 'Select or enter an active faculty user UUID.' });
                                  return;
                                }
                                setConfirmPrompt({
                                  title: col.primary_admin ? 'Replace Primary Admin' : 'Appoint Primary Admin',
                                  message: `Appoint user ${replaceTargetUserId.trim()} as Primary College Admin for ${col.college_name}?`,
                                  confirmLabel: 'Confirm',
                                  destructive: Boolean(col.primary_admin),
                                  onConfirm: async () => {
                                    await founderApi.appointPrimaryAdmin(col.college_id, {
                                      user_id: replaceTargetUserId,
                                      reason: replaceReason,
                                    });
                                    setReplaceCollegeId(null);
                                    setReplaceTargetUserId('');
                                    setReplaceReason('');
                                    setReplaceCandidates([]);
                                    setBanner({
                                      kind: 'ok',
                                      text: `Updated Primary College Administrator for ${col.college_name}.`,
                                    });
                                    await loadActiveTab();
                                  },
                                });
                              }}
                            />
                          </View>
                        )}
                      </LiquidGlassCard>
                    );
                  })}

                  <LiquidGlassCard isDark accentBorder={OBSERVATORY.border} style={styles.obsCard}>
                    <Text style={styles.serifHeading}>
                      College Admin Requests ({adminRequests.length})
                    </Text>
                    {adminRequests.length === 0 ? (
                      <Text style={styles.mutedLine}>No college administrator requests.</Text>
                    ) : (
                      adminRequests.map((req) => {
                        const highlighted = highlightId === req.id;
                        return (
                          <View
                            key={req.id}
                            style={[
                              styles.subPanel,
                              highlighted ? { borderColor: OBSERVATORY.accent, borderWidth: 1.5 } : undefined,
                            ]}
                          >
                            <View style={styles.rowBetween}>
                              <Text style={{ color: OBSERVATORY.text, fontWeight: '800', fontSize: 13.5, flex: 1 }}>
                                {highlighted ? '★ ' : ''}
                                {req.user_name} ({req.college_name})
                              </Text>
                              <ObsBadge
                                label={req.status.toUpperCase()}
                                tone={
                                  req.status === 'approved'
                                    ? 'success'
                                    : req.status === 'rejected'
                                    ? 'danger'
                                    : 'brass'
                                }
                              />
                            </View>
                            <Text style={styles.mutedLine}>{req.user_email}</Text>
                            {req.reason ? <Text style={styles.bodyLine}>{req.reason}</Text> : null}
                            <View style={styles.btnRow}>
                              {req.status === 'pending' && (
                                <>
                                  <ObsButton
                                    title="Approve"
                                    onPress={async () => {
                                      try {
                                        await founderApi.decideCollegeAdminRequest(
                                          req.id,
                                          'approved',
                                          adminSuspendReason || 'Approved by founder'
                                        );
                                        setBanner({ kind: 'ok', text: `Approved ${req.user_name}.` });
                                        await loadActiveTab();
                                      } catch (e: any) {
                                        setBanner({ kind: 'error', text: e?.message || 'Approval failed.' });
                                      }
                                    }}
                                  />
                                  <ObsButton
                                    title="Reject"
                                    variant="danger"
                                    onPress={async () => {
                                      try {
                                        await founderApi.decideCollegeAdminRequest(
                                          req.id,
                                          'rejected',
                                          adminSuspendReason || 'Rejected by founder'
                                        );
                                        setBanner({ kind: 'ok', text: `Rejected ${req.user_name}.` });
                                        await loadActiveTab();
                                      } catch (e: any) {
                                        setBanner({ kind: 'error', text: e?.message || 'Rejection failed.' });
                                      }
                                    }}
                                  />
                                </>
                              )}
                              {req.status === 'approved' && (
                                <ObsButton
                                  title="Revoke Admin"
                                  variant="danger"
                                  onPress={() =>
                                    setConfirmPrompt({
                                      title: 'Revoke College Admin',
                                      message: `Revoke college administrator privileges for ${req.user_name}?`,
                                      confirmLabel: 'Confirm Revoke',
                                      destructive: true,
                                      onConfirm: async () => {
                                        await founderApi.revokeCollegeAdmin(
                                          req.user_id,
                                          adminSuspendReason || 'Revoked by founder',
                                          false
                                        );
                                        setBanner({ kind: 'ok', text: `Revoked admin access for ${req.user_name}.` });
                                        await loadActiveTab();
                                      },
                                    })
                                  }
                                />
                              )}
                            </View>
                          </View>
                        );
                      })
                    )}
                  </LiquidGlassCard>
                </View>
              )}

              {/* 6. USERS DIRECTORY */}
              {tab === 'directory' && (
                <View style={styles.sectionStack}>
                  <LiquidGlassCard isDark accentBorder={OBSERVATORY.border} style={styles.obsCard}>
                    <Text style={styles.serifHeading}>Platform User Directory</Text>
                    <TextInput
                      value={userSearch}
                      onChangeText={setUserSearch}
                      placeholder="Search users by name or email (250ms debounced)"
                      placeholderTextColor={OBSERVATORY.textMuted}
                      style={styles.input}
                    />
                    <View style={styles.filterWrap}>
                      {(['all', 'student', 'faculty', 'college_admin', 'founder'] as const).map((r) => (
                        <LiquidGlassPill
                          key={r}
                          isDark
                          active={roleFilter === r}
                          activeColor={OBSERVATORY.accent}
                          onPress={() => setRoleFilter(r)}
                        >
                          <Text
                            style={{
                              color: roleFilter === r ? OBSERVATORY.onAccent : OBSERVATORY.text,
                              fontWeight: '800',
                              fontSize: 11,
                            }}
                          >
                            {r.replace('_', ' ').toUpperCase()}
                          </Text>
                        </LiquidGlassPill>
                      ))}
                    </View>
                    <View style={styles.filterWrap}>
                      {(
                        [
                          'all',
                          'active',
                          'pending_activation',
                          'pending_id',
                          'id_review',
                          'retake',
                          'rejected',
                          'disabled',
                          'graduated',
                        ] as const
                      ).map((st) => (
                        <LiquidGlassPill
                          key={st}
                          isDark
                          active={userStatusFilter === st}
                          activeColor={OBSERVATORY.accentSecondary}
                          onPress={() => setUserStatusFilter(st)}
                        >
                          <Text style={{ color: OBSERVATORY.text, fontWeight: '700', fontSize: 10.5 }}>
                            {st.replace(/_/g, ' ').toUpperCase()}
                          </Text>
                        </LiquidGlassPill>
                      ))}
                    </View>
                    <TextInput
                      value={userActionReason}
                      onChangeText={setUserActionReason}
                      placeholder="Reason for Disable / Restore (min 3 characters)"
                      placeholderTextColor={OBSERVATORY.textMuted}
                      style={styles.input}
                    />
                  </LiquidGlassCard>

                  {users.length === 0 ? (
                    <LiquidGlassCard isDark accentBorder={OBSERVATORY.border} style={styles.obsCard}>
                      <Text style={{ color: OBSERVATORY.textMuted, fontSize: 13 }}>No matching users found.</Text>
                    </LiquidGlassCard>
                  ) : (
                    users.map((u) => {
                      const badge = getStatusAppearance(u.status);
                      return (
                        <LiquidGlassCard key={u.id} isDark accentBorder={OBSERVATORY.border} style={styles.obsCard}>
                          <View style={styles.rowBetween}>
                            <Text style={styles.cardTitle}>
                              {u.name} · {u.role}
                            </Text>
                            <View style={[styles.badge, { backgroundColor: badge.bg, borderColor: badge.border }]}>
                              <Text style={{ color: badge.fg, fontSize: 10.5, fontWeight: '800' }}>{badge.label}</Text>
                            </View>
                          </View>
                          <Text style={styles.mutedLine}>
                            {u.email}
                            {u.college?.name ? ` · ${u.college.name}` : ''}
                            {u.status === 'pending_activation' && !u.email_verified_at ? ' · Email unverified' : ''}
                            {u.disabled_reason ? ` · ${u.disabled_reason}` : ''}
                          </Text>
                          {u.role !== 'founder' && (
                            <View style={styles.btnRow}>
                              {u.status === 'disabled' ? (
                                <ObsButton
                                  title="Restore User"
                                  onPress={async () => {
                                    const reason = userActionReason.trim();
                                    if (reason.length < 3) {
                                      setBanner({ kind: 'error', text: 'Enter a restore reason (at least 3 chars).' });
                                      return;
                                    }
                                    try {
                                      await founderApi.restoreUser(u.id, reason);
                                      setBanner({ kind: 'ok', text: `Restored ${u.email}.` });
                                      setUsers(
                                        await founderApi.searchUsersFiltered({
                                          q: userSearch,
                                          role: roleFilter,
                                          status_filter: userStatusFilter,
                                        })
                                      );
                                    } catch (e: any) {
                                      setBanner({ kind: 'error', text: e?.message || 'Restore failed.' });
                                    }
                                  }}
                                />
                              ) : (
                                <ObsButton
                                  title="Disable User"
                                  variant="danger"
                                  onPress={() => {
                                    const reason = userActionReason.trim();
                                    if (reason.length < 3) {
                                      setBanner({ kind: 'error', text: 'Enter a disable reason (at least 3 chars).' });
                                      return;
                                    }
                                    setConfirmPrompt({
                                      title: 'Disable User Account',
                                      message: `Disable ${u.name} (${u.email})? Active sessions will be revoked.`,
                                      confirmLabel: 'Confirm Disable',
                                      destructive: true,
                                      onConfirm: async () => {
                                        await founderApi.disableUser(u.id, reason);
                                        setBanner({ kind: 'ok', text: `Disabled ${u.email}.` });
                                        setUsers(
                                          await founderApi.searchUsersFiltered({
                                            q: userSearch,
                                            role: roleFilter,
                                            status_filter: userStatusFilter,
                                          })
                                        );
                                      },
                                    });
                                  }}
                                />
                              )}
                            </View>
                          )}
                        </LiquidGlassCard>
                      );
                    })
                  )}
                </View>
              )}

              {/* 7. NOTIFICATIONS */}
              {tab === 'notifications' && (
                <LiquidGlassCard isDark accentBorder={OBSERVATORY.border} style={styles.obsCard}>
                  <View style={styles.rowBetween}>
                    <Text style={styles.serifHeading}>
                      Founder Alerts ({notifications.length}
                      {unreadCount > 0 ? ` · ${unreadCount} unread` : ''})
                    </Text>
                    {unreadCount > 0 && (
                      <ObsButton
                        title="Mark All Read"
                        variant="secondary"
                        loading={markingAll}
                        onPress={async () => {
                          setMarkingAll(true);
                          try {
                            await notificationsApi.markAllRead();
                            setNotifications((prev) =>
                              prev.map((n) => ({ ...n, read_at: n.read_at || new Date().toISOString() }))
                            );
                            setUnreadCount(0);
                          } catch (e: any) {
                            setBanner({ kind: 'error', text: e?.message || 'Could not mark notifications read.' });
                          } finally {
                            setMarkingAll(false);
                          }
                        }}
                      />
                    )}
                  </View>
                  {notifications.length === 0 ? (
                    <Text style={styles.mutedLine}>No founder alerts yet.</Text>
                  ) : (
                    notifications.map((n) => {
                      const target = resolveNotificationTarget(n);
                      const unread = !n.read_at;
                      return (
                        <View
                          key={n.id}
                          style={[
                            styles.subPanel,
                            unread ? { borderColor: OBSERVATORY.accent, backgroundColor: 'rgba(217, 178, 95, 0.12)' } : undefined,
                          ]}
                        >
                          <TouchableOpacity
                            onPress={async () => {
                              if (unread) {
                                try {
                                  const res = await notificationsApi.markRead(n.id);
                                  setUnreadCount(res.unread_count);
                                  setNotifications((prev) =>
                                    prev.map((x) =>
                                      x.id === n.id ? { ...x, read_at: new Date().toISOString() } : x
                                    )
                                  );
                                } catch {}
                              }
                              if (target) {
                                setHighlightId(target.highlightId || null);
                                setTab(target.tab);
                              }
                            }}
                            style={{ gap: 4 }}
                          >
                            <View style={styles.rowBetween}>
                              <Text style={{ color: OBSERVATORY.text, fontWeight: unread ? '800' : '600', flex: 1 }}>
                                {unread ? '● ' : ''}
                                {n.title}
                              </Text>
                              {unread && <ObsBadge label="UNREAD" tone="brass" />}
                            </View>
                            <Text style={styles.mutedLine}>{n.body}</Text>
                            <Text style={{ color: OBSERVATORY.textMuted, fontSize: 11 }}>
                              {n.category} · {formatCollegeTime(n.created_at, tz, 'full')}
                              {target ? ' · Tap to open section' : ''}
                            </Text>
                          </TouchableOpacity>
                          {unread && (
                            <ObsButton
                              title="Mark as Read"
                              variant="secondary"
                              loading={Boolean(readingIds[n.id])}
                              onPress={async () => {
                                setReadingIds((prev) => ({ ...prev, [n.id]: true }));
                                try {
                                  const res = await notificationsApi.markRead(n.id);
                                  setUnreadCount(res.unread_count);
                                  setNotifications((prev) =>
                                    prev.map((x) =>
                                      x.id === n.id ? { ...x, read_at: new Date().toISOString() } : x
                                    )
                                  );
                                } finally {
                                  setReadingIds((prev) => ({ ...prev, [n.id]: false }));
                                }
                              }}
                            />
                          )}
                        </View>
                      );
                    })
                  )}
                </LiquidGlassCard>
              )}

              {/* 8. RECOVERY */}
              {tab === 'recovery' && (
                <LiquidGlassCard isDark accentBorder={OBSERVATORY.border} style={styles.obsCard}>
                  <Text style={styles.serifHeading}>Emergency Coordinator Recovery</Text>
                  <Text style={styles.mutedLine}>
                    Uses scoped Stage 2B founder recovery RLS for a single club ID only — for emergencies when a
                    club’s sole faculty coordinator departs or is unavailable. Requires an audit reason and never
                    grants access to private applications, handovers, or student chats.
                  </Text>
                  <TextInput
                    value={reassignClubId}
                    onChangeText={setReassignClubId}
                    placeholder="Club UUID"
                    placeholderTextColor={OBSERVATORY.textMuted}
                    autoCapitalize="none"
                    style={styles.input}
                  />
                  <TextInput
                    value={reassignNewFacultyId}
                    onChangeText={setReassignNewFacultyId}
                    placeholder="Replacement Active Faculty User UUID"
                    placeholderTextColor={OBSERVATORY.textMuted}
                    autoCapitalize="none"
                    style={styles.input}
                  />
                  <TextInput
                    value={reassignRemoveUserId}
                    onChangeText={setReassignRemoveUserId}
                    placeholder="Existing Coordinator UUID to Remove (optional)"
                    placeholderTextColor={OBSERVATORY.textMuted}
                    autoCapitalize="none"
                    style={styles.input}
                  />
                  <TextInput
                    value={reassignReason}
                    onChangeText={setReassignReason}
                    placeholder="Audit Reason (min 5 characters)"
                    placeholderTextColor={OBSERVATORY.textMuted}
                    style={styles.input}
                  />
                  <ObsButton
                    title="Reassign Faculty Coordinator"
                    variant="danger"
                    onPress={() => {
                      if (!reassignClubId.trim() || !reassignNewFacultyId.trim() || reassignReason.trim().length < 5) {
                        setBanner({
                          kind: 'error',
                          text: 'Club UUID, replacement faculty UUID, and a 5+ character audit reason are required.',
                        });
                        return;
                      }
                      setConfirmPrompt({
                        title: 'Confirm Emergency Recovery',
                        message: `Reassign faculty coordinator for club ${reassignClubId.trim()}?`,
                        confirmLabel: 'Execute Recovery',
                        destructive: true,
                        onConfirm: async () => {
                          const res = await founderApi.reassignStuckClubCoordinator(reassignClubId.trim(), {
                            new_faculty_user_id: reassignNewFacultyId.trim(),
                            remove_existing_user_id: reassignRemoveUserId.trim() || null,
                            reason: reassignReason.trim(),
                          });
                          setReassignClubId('');
                          setReassignNewFacultyId('');
                          setReassignRemoveUserId('');
                          setReassignReason('');
                          setBanner({
                            kind: 'ok',
                            text: `Coordinator reassigned for club ${res.club_id.slice(0, 8)} (role ${res.appointed_role_id.slice(0, 8)}).`,
                          });
                        },
                      });
                    }}
                  />
                </LiquidGlassCard>
              )}

              {/* 9. AUDIT LOG */}
              {tab === 'audit' && audit && (
                <View style={styles.sectionStack}>
                  <LiquidGlassCard isDark accentBorder={OBSERVATORY.border} style={styles.obsCard}>
                    <Text style={styles.serifHeading}>
                      Private ID File Access Trail ({audit.id_file_access_logs.length})
                    </Text>
                    {audit.id_file_access_logs.length === 0 ? (
                      <Text style={styles.mutedLine}>No ID file views logged yet.</Text>
                    ) : (
                      audit.id_file_access_logs.map((l) => (
                        <View key={l.id} style={styles.subPanel}>
                          <Text style={styles.bodyLine}>
                            Viewer {l.viewer_user_id.slice(0, 8)} → File {l.file_id.slice(0, 8)}
                          </Text>
                          <Text style={styles.mutedLine}>
                            {l.reason} · IP: {l.ip_address || '—'} · {formatCollegeTime(l.created_at, tz, 'full')}
                          </Text>
                        </View>
                      ))
                    )}
                  </LiquidGlassCard>

                  <LiquidGlassCard isDark accentBorder={OBSERVATORY.border} style={styles.obsCard}>
                    <Text style={styles.serifHeading}>System Audit Log ({audit.audit_logs.length})</Text>
                    {audit.audit_logs.length === 0 ? (
                      <Text style={styles.mutedLine}>No audit events logged yet.</Text>
                    ) : (
                      audit.audit_logs.map((a) => (
                        <View key={a.id} style={styles.subPanel}>
                          <Text style={styles.bodyLine}>
                            {a.action} · {a.entity_type}
                            {a.entity_id ? ` (${String(a.entity_id).slice(0, 8)})` : ''}
                          </Text>
                          <Text style={styles.mutedLine}>
                            Actor: {a.actor_user_id ? a.actor_user_id.slice(0, 8) : 'system'} ·{' '}
                            {formatCollegeTime(a.created_at, tz, 'full')}
                          </Text>
                        </View>
                      ))
                    )}
                  </LiquidGlassCard>
                </View>
              )}
            </View>
          </ScrollView>

          {/* Observatory Confirmation Dialog (Web + iOS + Android) */}
          <Modal
            visible={Boolean(confirmPrompt)}
            transparent
            animationType="fade"
            onRequestClose={() => {
              if (!confirmBusy) setConfirmPrompt(null);
            }}
          >
            <View style={styles.modalBackdrop}>
              <LiquidGlassCard isDark accentBorder={OBSERVATORY.accent} style={styles.modalCard}>
                <Text style={styles.serifHeading}>{confirmPrompt?.title}</Text>
                <Text style={[styles.bodyLine, { marginTop: 6 }]}>{confirmPrompt?.message}</Text>
                <View style={[styles.btnRow, { marginTop: 14, justifyContent: 'flex-end' }]}>
                  <ObsButton
                    title="Cancel"
                    variant="secondary"
                    disabled={confirmBusy}
                    onPress={() => setConfirmPrompt(null)}
                  />
                  <ObsButton
                    title={confirmPrompt?.confirmLabel || 'Confirm'}
                    variant={confirmPrompt?.destructive ? 'danger' : 'primary'}
                    loading={confirmBusy}
                    onPress={async () => {
                      if (!confirmPrompt) return;
                      setConfirmBusy(true);
                      try {
                        await confirmPrompt.onConfirm();
                        setConfirmPrompt(null);
                      } catch (e: any) {
                        setBanner({ kind: 'error', text: e?.message || 'Action failed.' });
                        setConfirmPrompt(null);
                      } finally {
                        setConfirmBusy(false);
                      }
                    }}
                  />
                </View>
              </LiquidGlassCard>
            </View>
          </Modal>
        </View>
      </View>
    </ImageBackground>
  );
};

const styles = StyleSheet.create({
  bg: { flex: 1, width: '100%', height: '100%' },
  scrim: { flex: 1, width: '100%', height: '100%' },
  safeFill: { flex: 1, width: '100%' },
  safePad: { paddingTop: Platform.OS === 'ios' ? 44 : Platform.OS === 'android' ? 24 : 0 },
  centerWrap: { flex: 1, justifyContent: 'center', padding: 20, maxWidth: 520, width: '100%', alignSelf: 'center' },
  scrollBody: { padding: 16, paddingBottom: 52 },
  container: { maxWidth: 880, width: '100%', alignSelf: 'center', gap: 12 },
  headerPlate: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    backgroundColor: OBSERVATORY.surface,
    borderWidth: 1.2,
    borderColor: OBSERVATORY.border,
    borderTopWidth: 3,
    borderTopColor: OBSERVATORY.accent,
    borderRadius: 18,
    padding: 16,
  },
  kickerRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  kickerDot: { width: 7, height: 7, borderRadius: 99, backgroundColor: OBSERVATORY.accent },
  kickerText: {
    color: OBSERVATORY.accent,
    fontSize: 10.5,
    fontWeight: '900',
    letterSpacing: 1.5,
  },
  headerTitle: {
    color: OBSERVATORY.text,
    fontSize: 22,
    fontWeight: '800',
    fontFamily: SERIF_FONT,
  },
  headerSub: { color: OBSERVATORY.textMuted, fontSize: 12.5, lineHeight: 17 },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  alertChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: OBSERVATORY.accent,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  headerIconBtn: {
    width: 38,
    height: 38,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: OBSERVATORY.border,
    backgroundColor: OBSERVATORY.surfaceAlt,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  tabScroll: { gap: 8, paddingVertical: 2 },
  filterWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  sectionStack: { gap: 12 },
  obsCard: { backgroundColor: OBSERVATORY.surface, padding: 15, gap: 10 },
  subPanel: {
    borderWidth: 1,
    borderColor: OBSERVATORY.borderSoft,
    backgroundColor: OBSERVATORY.surfaceAlt,
    borderRadius: 12,
    padding: 11,
    gap: 5,
  },
  serifHeading: {
    color: OBSERVATORY.accent,
    fontSize: 16,
    fontWeight: '800',
    fontFamily: SERIF_FONT,
  },
  subHeading: { color: OBSERVATORY.accent, fontSize: 12.5, fontWeight: '800' },
  cardTitle: { color: OBSERVATORY.text, fontSize: 15.5, fontWeight: '800', flex: 1 },
  bodyLine: { color: OBSERVATORY.text, fontSize: 13, lineHeight: 18 },
  mutedLine: { color: OBSERVATORY.textMuted, fontSize: 12, lineHeight: 17 },
  rowBetween: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  btnRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
  btn: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 38,
  },
  badge: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  input: {
    backgroundColor: OBSERVATORY.surfaceAlt,
    borderWidth: 1,
    borderColor: OBSERVATORY.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: Platform.OS === 'web' ? 10 : 9,
    color: OBSERVATORY.text,
    fontSize: 13.5,
  },
  previewRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  idPreview: {
    flex: 1,
    minWidth: 140,
    height: 156,
    borderRadius: 12,
    backgroundColor: '#0A1022',
    borderWidth: 1,
    borderColor: OBSERVATORY.border,
  },
  bannerBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(6, 9, 20, 0.78)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  modalCard: {
    maxWidth: 440,
    width: '100%',
    backgroundColor: OBSERVATORY.surface,
    padding: 18,
  },
});
