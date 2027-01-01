import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { ApiError, formatCollegeTime, getUserTimezone } from '../api/http';
import { clubsApi } from '../api/services/clubsApi';
import { eventsApi, normalizeFacultyActivityOverview } from '../api/services/eventsApi';
import { forumsDmApi } from '../api/services/forumsDmApi';
import type {
  ClubHandoverOut,
  ClubRoleInvitationOut,
  FacultyActivityOverviewOut,
  ForumOut,
} from '../api/types';
import { TrainChatModal } from './TrainChatModal';
import { LiquidGlassCard } from '../components/LiquidGlass';
import { useAuth } from '../context/AuthContext';
import { useSync } from '../context/SyncContext';
import { useTheme } from '../theme/ThemeContext';

export interface FacultyErrorState {
  title: string;
  message: string;
  kind: 'auth' | 'forbidden' | 'server' | 'offline' | 'error';
}

export function formatFacultyWorkspaceError(e: unknown): FacultyErrorState {
  if (e instanceof ApiError) {
    if (e.isNetworkError || e.status === 0) {
      return {
        kind: 'offline',
        title: 'Offline',
        message: 'You appear to be offline. Connect to the internet to load your Faculty Workspace.',
      };
    }
    if (e.status === 401) {
      return {
        kind: 'auth',
        title: 'Session Expired',
        message: 'Your session has expired. Please sign in again to access your Faculty Workspace.',
      };
    }
    if (e.status === 403) {
      return {
        kind: 'forbidden',
        title: 'Access Restricted',
        message: e.message || 'You do not have permission to view the Faculty Workspace.',
      };
    }
    if (e.status >= 500) {
      return {
        kind: 'server',
        title: 'Server Error',
        message: `The server returned an error (HTTP ${e.status}) while loading Faculty Workspace. Please try again shortly.`,
      };
    }
    return {
      kind: 'error',
      title: 'Unable to Load Workspace',
      message: e.message || 'Could not load Faculty Workspace.',
    };
  }
  const msg = e instanceof Error ? e.message : '';
  return {
    kind: 'error',
    title: 'Unable to Load Workspace',
    message: msg || 'Could not load Faculty Workspace.',
  };
}

interface Props {
  onOpenEvent: (eventId: string) => void;
  onOpenCreateEvent: (clubId?: string) => void;
  onOpenFests: () => void;
  onOpenClubs: () => void;
  refreshTick: number;
}

/**
 * 2D Liquid Glass Faculty Workspace (replaces Wallet tab for `faculty` role, matching Backend V1
 * `GET /api/v1/events/faculty/activity-overview` aggregate-count club activity design).
 * Strictly scoped to the faculty member's coordinated/advised clubs; zero revenue or PII leakage.
 */
export const FacultyWorkspaceScreen: React.FC<Props> = ({
  onOpenEvent,
  onOpenCreateEvent,
  onOpenFests,
  onOpenClubs,
  refreshTick,
}) => {
  const { theme } = useTheme();
  const { user, offlineMode } = useAuth();
  const { domainTicks, refreshResponsibilities } = useSync();
  const tz = getUserTimezone(user);

  const [overview, setOverview] = useState<FacultyActivityOverviewOut | null>(null);
  const [roleInvites, setRoleInvites] = useState<ClubRoleInvitationOut[]>([]);
  const [handovers, setHandovers] = useState<ClubHandoverOut[]>([]);
  const [coordForums, setCoordForums] = useState<any[]>([]);
  const [openForum, setOpenForum] = useState<ForumOut | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [error, setError] = useState<FacultyErrorState | null>(null);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const isAuthorizedRole = Boolean(user && (user.role === 'faculty' || user.role === 'college_admin'));

  const load = useCallback(async () => {
    if (!user || (user.role !== 'faculty' && user.role !== 'college_admin')) {
      setOverview(null);
      setRoleInvites([]);
      setHandovers([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [rawOverview, rawInvites, rawHandovers, rawForums] = await Promise.all([
        eventsApi.getFacultyActivityOverview(),
        clubsApi.listMyRoleInvitations().catch(() => [] as ClubRoleInvitationOut[]),
        clubsApi.listIncomingHandovers().catch(() => [] as ClubHandoverOut[]),
        forumsDmApi.listFacultyCoordinationForums().catch(() => []),
      ]);
      const normalized = normalizeFacultyActivityOverview(rawOverview);
      setOverview(normalized);
      setCoordForums(Array.isArray(rawForums) ? rawForums : []);
      setRoleInvites(
        Array.isArray(rawInvites) ? rawInvites.filter((i) => i && i.status === 'pending') : []
      );
      setHandovers(
        Array.isArray(rawHandovers) ? rawHandovers.filter((h) => h && h.status === 'pending') : []
      );
    } catch (e: unknown) {
      setError(formatFacultyWorkspaceError(e));
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    void load();
  }, [load, refreshTick, domainTicks.events, domainTicks.clubs, domainTicks.responsibilities]);

  const handleRoleInvitationDecision = async (
    inviteId: string,
    decision: 'accepted' | 'declined'
  ) => {
    setBusyActionId(inviteId);
    setBanner(null);
    try {
      await clubsApi.respondRoleInvitation(inviteId, decision);
      setBanner({
        kind: 'ok',
        text: decision === 'accepted' ? 'Role invitation accepted!' : 'Role invitation declined.',
      });
      await Promise.all([load(), ...(decision === 'accepted' ? [refreshResponsibilities()] : [])]);
    } catch (e: unknown) {
      const formatted = formatFacultyWorkspaceError(e);
      setBanner({ kind: 'error', text: formatted.message });
    } finally {
      setBusyActionId(null);
    }
  };

  const handleHandoverDecision = async (
    clubId: string,
    handoverId: string,
    decision: 'accepted' | 'declined'
  ) => {
    setBusyActionId(handoverId);
    setBanner(null);
    try {
      await clubsApi.respondHandover(clubId, handoverId, decision);
      setBanner({
        kind: 'ok',
        text: decision === 'accepted' ? 'Handover accepted!' : 'Handover declined.',
      });
      await Promise.all([load(), ...(decision === 'accepted' ? [refreshResponsibilities()] : [])]);
    } catch (e: unknown) {
      const formatted = formatFacultyWorkspaceError(e);
      setBanner({ kind: 'error', text: formatted.message });
    } finally {
      setBusyActionId(null);
    }
  };

  const coordinatedClubs = Array.isArray(overview?.coordinated_clubs) ? overview.coordinated_clubs : [];
  const managedEvents = Array.isArray(overview?.events) ? overview.events : [];
  const publishedFests = Array.isArray(overview?.fests) ? overview.fests : [];

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.bg }}
      contentContainerStyle={styles.container}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={load} tintColor={theme.primary} />}
    >
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-end' }}>
        <View>
          <Text style={{ fontSize: 11, fontWeight: '900', color: theme.accent, letterSpacing: 1.2 }}>
            FACULTY WORKSPACE · {tz}
          </Text>
          <Text style={{ fontSize: 27, fontWeight: '900', color: theme.text }}>Club Activity</Text>
        </View>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <TouchableOpacity
            onPress={onOpenFests}
            style={[styles.pillBtn, { backgroundColor: 'rgba(124,58,237,0.16)' }]}
          >
            <Ionicons name="sparkles" size={14} color="#7C3AED" />
            <Text style={{ color: '#7C3AED', fontWeight: '900', fontSize: 12 }}>Fests</Text>
          </TouchableOpacity>
          <TouchableOpacity
            disabled={offlineMode || !isAuthorizedRole}
            onPress={() => onOpenCreateEvent()}
            style={[
              styles.pillBtn,
              { backgroundColor: theme.primary, opacity: offlineMode || !isAuthorizedRole ? 0.55 : 1 },
            ]}
          >
            <Ionicons name="add" size={16} color="#FFF" />
            <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 12 }}>Event</Text>
          </TouchableOpacity>
        </View>
      </View>

      {banner && (
        <View
          style={[
            styles.msgBox,
            {
              borderColor: banner.kind === 'error' ? theme.danger : '#059669',
              backgroundColor:
                banner.kind === 'error' ? 'rgba(220,38,38,0.12)' : 'rgba(5,150,105,0.12)',
            },
          ]}
        >
          <Text
            style={{
              color: banner.kind === 'error' ? theme.danger : theme.success,
              fontWeight: '800',
              fontSize: 12.5,
            }}
          >
            {banner.text}
          </Text>
        </View>
      )}

      {error && (
        <LiquidGlassCard
          isDark={theme.isDark}
          radius={18}
          accentBorder={theme.danger}
          contentStyle={{ padding: 15, gap: 8 }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Ionicons
              name={
                error.kind === 'offline'
                  ? 'cloud-offline-outline'
                  : error.kind === 'auth' || error.kind === 'forbidden'
                  ? 'lock-closed-outline'
                  : 'alert-circle-outline'
              }
              size={18}
              color={theme.danger}
            />
            <Text style={{ color: theme.danger, fontWeight: '900', fontSize: 14 }}>{error.title}</Text>
          </View>
          <Text style={{ color: theme.text, fontSize: 12.5, lineHeight: 18 }}>{error.message}</Text>
          <TouchableOpacity onPress={() => void load()} style={{ alignSelf: 'flex-start', paddingTop: 2 }}>
            <Text style={{ color: theme.primary, fontWeight: '900', fontSize: 13 }}>Retry</Text>
          </TouchableOpacity>
        </LiquidGlassCard>
      )}

      {/* Pending Role Invitations & Handovers */}
      {roleInvites.map((inv) => {
        const isBusy = busyActionId === inv.id;
        const roleLabel = inv.custom_title || String(inv.role || 'club_role').replace(/_/g, ' ');
        return (
          <LiquidGlassCard
            key={inv.id}
            isDark={theme.isDark}
            radius={18}
            accentBorder="#38BDF8"
            contentStyle={{ padding: 14, gap: 8 }}
          >
            <Text style={{ fontWeight: '900', color: theme.text }}>
              Club Role Invitation: {inv.club_name || 'Club'} ({roleLabel})
            </Text>
            {inv.from_name ? (
              <Text style={{ fontSize: 11.5, color: theme.textMuted }}>Invited by {inv.from_name}</Text>
            ) : null}
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TouchableOpacity
                disabled={isBusy}
                onPress={() => void handleRoleInvitationDecision(inv.id, 'accepted')}
                style={[styles.miniBtn, { backgroundColor: '#059669', opacity: isBusy ? 0.6 : 1 }]}
              >
                <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Accept</Text>
              </TouchableOpacity>
              <TouchableOpacity
                disabled={isBusy}
                onPress={() => void handleRoleInvitationDecision(inv.id, 'declined')}
                style={[styles.miniBtn, { backgroundColor: '#DC2626', opacity: isBusy ? 0.6 : 1 }]}
              >
                <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Decline</Text>
              </TouchableOpacity>
            </View>
          </LiquidGlassCard>
        );
      })}

      {handovers.map((h) => {
        const isBusy = busyActionId === h.id;
        return (
          <LiquidGlassCard
            key={h.id}
            isDark={theme.isDark}
            radius={18}
            accentBorder="#F59E0B"
            contentStyle={{ padding: 14, gap: 8 }}
          >
            <Text style={{ fontWeight: '900', color: theme.text }}>
              Coordinator Handover: {h.club_name || 'Club'}
            </Text>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TouchableOpacity
                disabled={isBusy}
                onPress={() => void handleHandoverDecision(h.club_id, h.id, 'accepted')}
                style={[styles.miniBtn, { backgroundColor: '#059669', opacity: isBusy ? 0.6 : 1 }]}
              >
                <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Accept</Text>
              </TouchableOpacity>
              <TouchableOpacity
                disabled={isBusy}
                onPress={() => void handleHandoverDecision(h.club_id, h.id, 'declined')}
                style={[styles.miniBtn, { backgroundColor: '#DC2626', opacity: isBusy ? 0.6 : 1 }]}
              >
                <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 12 }}>Decline</Text>
              </TouchableOpacity>
            </View>
          </LiquidGlassCard>
        );
      })}

      {!isAuthorizedRole ? (
        <LiquidGlassCard isDark={theme.isDark} radius={22} contentStyle={{ padding: 18, gap: 6 }}>
          <Text style={[styles.secHead, { color: theme.text }]}>Faculty Access Only</Text>
          <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
            The Faculty Workspace is only available to verified faculty and college administrator accounts.
          </Text>
        </LiquidGlassCard>
      ) : loading && !overview ? (
        <ActivityIndicator size="large" color={theme.primary} style={{ marginTop: 32 }} />
      ) : overview ? (
        <>
          {/* Aggregate KPI Row */}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {[
              { l: 'My Clubs', v: overview.totals.clubs_count, c: theme.primary },
              { l: 'Upcoming', v: overview.totals.upcoming_events_count, c: '#7C3AED' },
              { l: 'Confirmed', v: overview.totals.confirmed_registrations, c: '#059669' },
              { l: 'Attended', v: overview.totals.attended_count, c: '#0EA5E9' },
            ].map((k) => (
              <LiquidGlassCard
                key={k.l}
                isDark={theme.isDark}
                radius={18}
                style={{ flex: 1, minWidth: 135 }}
                contentStyle={{ padding: 13 }}
              >
                <Text style={{ fontSize: 22, fontWeight: '900', color: k.c }}>{k.v}</Text>
                <Text style={{ fontSize: 11.5, fontWeight: '800', color: theme.textMuted }}>{k.l}</Text>
              </LiquidGlassCard>
            ))}
          </View>

          {/* Faculty Coordination Forums (incl. strictly faculty/advisor forum) */}
          {coordForums.length > 0 && (
            <LiquidGlassCard isDark={theme.isDark} radius={22} contentStyle={{ padding: 16, gap: 10 }}>
              <Text style={[styles.secHead, { color: theme.text }]}>
                Faculty Coordination Forums ({coordForums.length})
              </Text>
              {coordForums.map((cf) => {
                const primaryForumId = cf.faculty_advisors_forum_id || cf.forum_id;
                const primaryForumName =
                  cf.faculty_advisors_forum_name || cf.forum_name || `${cf.club_name} Faculty Forum`;
                return (
                  <TouchableOpacity
                    key={cf.club_id || primaryForumId}
                    disabled={!primaryForumId}
                    onPress={() => {
                      if (!primaryForumId) return;
                      setOpenForum({
                        id: primaryForumId,
                        club_id: cf.club_id || null,
                        name: primaryForumName,
                        description: 'Private faculty coordination channel',
                        visibility: 'private_hidden',
                        posting_policy: 'everyone',
                        forum_type: cf.faculty_advisors_forum_id ? 'faculty_advisors' : 'faculty_coordinators',
                        is_member: true,
                        is_admin: cf.my_role === 'faculty_coordinator',
                        can_join_open: false,
                        unread_count: 0,
                      });
                    }}
                    style={[styles.rowCard, { borderColor: theme.border, backgroundColor: theme.bgElevated }]}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontWeight: '900', color: theme.text, fontSize: 14 }}>
                        {primaryForumName}
                      </Text>
                      <Text style={{ fontSize: 11.5, color: theme.textMuted, marginTop: 2 }}>
                        {cf.club_name} · Role: {(cf.my_role || 'faculty').replace(/_/g, ' ')}
                      </Text>
                    </View>
                    <Ionicons name="chatbubbles-outline" size={18} color={theme.primary} />
                  </TouchableOpacity>
                );
              })}
            </LiquidGlassCard>
          )}

          {/* Coordinated / Advised Clubs (Backend V1 `coordinated_clubs`) */}
          <LiquidGlassCard isDark={theme.isDark} radius={22} contentStyle={{ padding: 16, gap: 10 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={[styles.secHead, { color: theme.text }]}>
                Coordinated &amp; Advised Clubs ({coordinatedClubs.length})
              </Text>
              <TouchableOpacity onPress={onOpenClubs}>
                <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 12 }}>Open Clubs →</Text>
              </TouchableOpacity>
            </View>
            {coordinatedClubs.length === 0 ? (
              <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
                You are not yet assigned as a faculty coordinator or advisor for any club.
              </Text>
            ) : (
              coordinatedClubs.map((c) => {
                const roles = Array.isArray(c.roles) ? c.roles : [];
                const canCreateForClub =
                  roles.includes('faculty_coordinator') || roles.includes('college_admin');
                return (
                  <View
                    key={c.id}
                    style={[styles.rowCard, { borderColor: theme.border, backgroundColor: theme.bgElevated }]}
                  >
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontWeight: '900', color: theme.text, fontSize: 14.5 }}>{c.name}</Text>
                      <Text style={{ fontSize: 11.5, color: theme.textMuted, marginTop: 2 }}>
                        {roles.map((r) => r.replace(/_/g, ' ')).join(' · ') || c.category} · {c.event_count} events ·{' '}
                        {c.confirmed_registrations} confirmed
                      </Text>
                    </View>
                    {canCreateForClub && !offlineMode && (
                      <TouchableOpacity
                        onPress={() => onOpenCreateEvent(c.id)}
                        style={[styles.miniBtn, { backgroundColor: theme.primarySoft }]}
                      >
                        <Text style={{ color: theme.primary, fontWeight: '900', fontSize: 11.5 }}>+ Event</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                );
              })
            )}
          </LiquidGlassCard>

          {/* Managed Club Events (Aggregate counts only) */}
          <LiquidGlassCard isDark={theme.isDark} radius={22} contentStyle={{ padding: 16, gap: 10 }}>
            <Text style={[styles.secHead, { color: theme.text }]}>Club Events ({managedEvents.length})</Text>
            {managedEvents.length === 0 ? (
              <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>No club events scheduled yet.</Text>
            ) : (
              managedEvents.map((ev) => (
                <TouchableOpacity
                  key={ev.id}
                  onPress={() => onOpenEvent(ev.id)}
                  style={[styles.rowCard, { borderColor: theme.border, backgroundColor: theme.bgElevated }]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontWeight: '900', color: theme.text, fontSize: 14 }}>{ev.title}</Text>
                    <Text style={{ fontSize: 11.5, color: theme.textMuted, marginTop: 2 }}>
                      {ev.club_name} · {formatCollegeTime(ev.start_at, tz)}
                    </Text>
                    <Text style={{ fontSize: 11.5, color: theme.primary, fontWeight: '800', marginTop: 3 }}>
                      Confirmed {ev.confirmed_registrations}/{ev.capacity} · Attended {ev.attended_count}
                      {ev.od_eligible ? ` · OD Marked ${ev.od_marked_count ?? 0}` : ''}
                      {ev.waitlisted_registrations > 0 ? ` · Waitlist ${ev.waitlisted_registrations}` : ''}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />
                </TouchableOpacity>
              ))
            )}
          </LiquidGlassCard>

          {/* College Published Fests (Aggregate pass counts only, matching Backend V1 `fests`) */}
          {publishedFests.length > 0 && (
            <LiquidGlassCard isDark={theme.isDark} radius={22} contentStyle={{ padding: 16, gap: 10 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                <Text style={[styles.secHead, { color: theme.text }]}>
                  Published Fests ({publishedFests.length})
                </Text>
                <TouchableOpacity onPress={onOpenFests}>
                  <Text style={{ color: '#7C3AED', fontWeight: '800', fontSize: 12 }}>Manage Fests →</Text>
                </TouchableOpacity>
              </View>
              {publishedFests.map((f) => (
                <TouchableOpacity
                  key={f.id}
                  onPress={onOpenFests}
                  style={[styles.rowCard, { borderColor: theme.border, backgroundColor: theme.bgElevated }]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontWeight: '900', color: theme.text, fontSize: 14 }}>{f.name}</Text>
                    <Text style={{ fontSize: 11.5, color: theme.textMuted, marginTop: 2 }}>
                      {formatCollegeTime(f.start_at, tz)} · {f.sub_event_count} sub-events
                    </Text>
                    <Text style={{ fontSize: 11.5, color: '#7C3AED', fontWeight: '800', marginTop: 3 }}>
                      Passes confirmed {f.pass_confirmed}
                      {f.pass_pending_payment > 0 ? ` · Pending ${f.pass_pending_payment}` : ''}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />
                </TouchableOpacity>
              ))}
            </LiquidGlassCard>
          )}
        </>
      ) : !error ? (
        <LiquidGlassCard isDark={theme.isDark} radius={22} contentStyle={{ padding: 18, gap: 8 }}>
          <Text style={[styles.secHead, { color: theme.text }]}>No Activity Data Yet</Text>
          <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
            Pull down or tap refresh to load your coordinated club activity.
          </Text>
          <TouchableOpacity onPress={() => void load()} style={{ alignSelf: 'flex-start' }}>
            <Text style={{ color: theme.primary, fontWeight: '900', fontSize: 13 }}>Refresh</Text>
          </TouchableOpacity>
        </LiquidGlassCard>
      ) : null}

      <Modal visible={Boolean(openForum)} animationType="slide" onRequestClose={() => setOpenForum(null)}>
        {openForum ? <TrainChatModal forum={openForum} onClose={() => setOpenForum(null)} /> : null}
      </Modal>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { padding: 16, paddingTop: 50, paddingBottom: 110, gap: 14, maxWidth: 640, width: '100%', alignSelf: 'center' },
  pillBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999 },
  msgBox: { padding: 12, borderRadius: 14, borderWidth: 1 },
  secHead: { fontSize: 15.5, fontWeight: '900' },
  rowCard: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 14, borderWidth: 1 },
  miniBtn: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 10 },
});
