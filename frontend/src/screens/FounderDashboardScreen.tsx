import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { formatCollegeTime } from '../api/http';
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
import {
  CommandCard,
  CommandMetricTile,
  EmptyStateCard,
  FOUNDER_PALETTE as P,
  FilterChipBar,
  FounderCommandBackdrop,
  LoadingStateCard,
  StatusBadge,
} from '../components/FounderCommandSurface';
import { useAuth } from '../context/AuthContext';
import { useDebouncedValue, useLatestAsyncController } from '../hooks/useDebouncedValue';

type FounderTab =
  | 'queue'
  | 'institutions'
  | 'reports'
  | 'domains'
  | 'college_admins'
  | 'users'
  | 'notifications'
  | 'recovery'
  | 'audit';

interface NavItem {
  key: FounderTab;
  label: string;
  shortLabel: string;
  icon: keyof typeof Ionicons.glyphMap;
  group: 'Operations' | 'Directory & Access' | 'Oversight & System';
  description: string;
}

const NAV_ITEMS: NavItem[] = [
  {
    key: 'queue',
    label: 'ID Queue',
    shortLabel: 'ID Queue',
    icon: 'id-card-outline',
    group: 'Operations',
    description: 'Audit encrypted student & faculty college ID verifications.',
  },
  {
    key: 'institutions',
    label: 'Institutions',
    shortLabel: 'Institutions',
    icon: 'business-outline',
    group: 'Operations',
    description: 'Review institution onboarding applications, documents & admin provisioning.',
  },
  {
    key: 'reports',
    label: 'Reports',
    shortLabel: 'Reports',
    icon: 'shield-half-outline',
    group: 'Operations',
    description: 'Triage and resolve reported user accounts, messages & safety incidents.',
  },
  {
    key: 'domains',
    label: 'Domains',
    shortLabel: 'Domains',
    icon: 'globe-outline',
    group: 'Directory & Access',
    description: 'Manage approved college email domains, timezones and activation state.',
  },
  {
    key: 'college_admins',
    label: 'College Admins',
    shortLabel: 'Admins',
    icon: 'ribbon-outline',
    group: 'Directory & Access',
    description: 'Review faculty admin requests, appoint primary administrators and manage revocations.',
  },
  {
    key: 'users',
    label: 'Users',
    shortLabel: 'Users',
    icon: 'people-outline',
    group: 'Directory & Access',
    description: 'Search cross-college accounts with audited disable and restore controls.',
  },
  {
    key: 'notifications',
    label: 'Notifications',
    shortLabel: 'Alerts',
    icon: 'notifications-outline',
    group: 'Oversight & System',
    description: 'Platform-level governance alerts, onboarding filings and moderation notices.',
  },
  {
    key: 'recovery',
    label: 'Recovery',
    shortLabel: 'Recovery',
    icon: 'construct-outline',
    group: 'Oversight & System',
    description: 'Emergency stuck-club coordinator reassignment and college verification kill-switch.',
  },
  {
    key: 'audit',
    label: 'Audit Log',
    shortLabel: 'Audit Log',
    icon: 'document-text-outline',
    group: 'Oversight & System',
    description: 'Immutable platform governance trail and encrypted ID file access log.',
  },
];

const NAV_GROUPS: Array<NavItem['group']> = [
  'Operations',
  'Directory & Access',
  'Oversight & System',
];

function slugifyCollege(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function parseMessageSnapshot(
  snap: FounderReportOut['reported_message_snapshot']
): { sender?: string; body: string; createdAt?: string } | null {
  if (!snap) return null;
  if (typeof snap === 'string') {
    const trimmed = snap.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object') {
          return {
            sender: typeof parsed.sender_name === 'string' ? parsed.sender_name : undefined,
            body: typeof parsed.body === 'string' ? parsed.body : trimmed,
            createdAt: typeof parsed.created_at === 'string' ? parsed.created_at : undefined,
          };
        }
      } catch {
        // plain string snapshot
      }
    }
    return { body: trimmed };
  }
  if (typeof snap === 'object') {
    return {
      sender: typeof snap.sender_name === 'string' ? snap.sender_name : undefined,
      body: typeof snap.body === 'string' ? snap.body : JSON.stringify(snap),
      createdAt: typeof snap.created_at === 'string' ? snap.created_at : undefined,
    };
  }
  return { body: String(snap) };
}

function resolveTabFromNotification(n: NotificationOut): FounderTab | null {
  const cat = (n.category || '').toLowerCase();
  if (cat.includes('institution')) return 'institutions';
  if (cat.includes('id_') || cat.includes('verification')) return 'queue';
  if (cat.includes('report')) return 'reports';
  if (cat.includes('college_admin')) return 'college_admins';
  if (cat.includes('domain')) return 'domains';
  if (cat.includes('club')) return 'recovery';
  return null;
}

/**
 * CampusLine Founder Command Centre (Backend V1 Native).
 *
 * - Refined deep navy/charcoal & warm gold administrative visual system harmonized
 *   with CampusLine's luxury railway and riverside experiences.
 * - Full 9-section governance navigation: ID Queue, Institutions, Reports, Domains,
 *   College Admins, Users, Notifications, Recovery, and Audit Log.
 * - Responsive desktop sidebar rail, tablet workspace, and mobile horizontal tabs.
 * - Preserves 100% of Backend V1 endpoints, permissions, actions, and error handling.
 */
export const FounderDashboardScreen: React.FC = () => {
  const { width } = useWindowDimensions();
  const isDesktop = width >= 1024;
  const isTablet = width >= 700 && width < 1024;
  const isMobile = width < 700;
  const isWideCards = width >= 900;

  const mainScrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  const [webViewportHeight, setWebViewportHeight] = useState<number | null>(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
    const vv = window.visualViewport;
    if (vv && vv.scale <= 1.01 && vv.height > 0) {
      return Math.round(Math.min(window.innerHeight || vv.height, vv.height));
    }
    return window.innerHeight > 0 ? Math.round(window.innerHeight) : null;
  });

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }

    const prevHtmlBg = document.documentElement.style.backgroundColor;
    const prevBodyBg = document.body.style.backgroundColor;
    document.documentElement.style.backgroundColor = P.bgBase;
    document.body.style.backgroundColor = P.bgBase;

    const syncViewportHeight = () => {
      const vv = window.visualViewport;
      if (vv && vv.scale <= 1.01 && vv.height > 0) {
        const next = Math.round(Math.min(window.innerHeight || vv.height, vv.height));
        setWebViewportHeight((prev) => (prev === next ? prev : next));
        return;
      }
      if (window.innerHeight > 0) {
        const next = Math.round(window.innerHeight);
        setWebViewportHeight((prev) => (prev === next ? prev : next));
      }
    };

    syncViewportHeight();
    window.addEventListener('resize', syncViewportHeight);
    window.addEventListener('orientationchange', syncViewportHeight);
    const vv = window.visualViewport;
    vv?.addEventListener('resize', syncViewportHeight);

    return () => {
      document.documentElement.style.backgroundColor = prevHtmlBg;
      document.body.style.backgroundColor = prevBodyBg;
      window.removeEventListener('resize', syncViewportHeight);
      window.removeEventListener('orientationchange', syncViewportHeight);
      vv?.removeEventListener('resize', syncViewportHeight);
    };
  }, []);

  const { user, logout } = useAuth();

  const [tab, setTab] = useState<FounderTab>('queue');
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  // Live overview counters (all fetched from real Backend V1 endpoints)
  const [summaryCounts, setSummaryCounts] = useState<{
    pendingIds: number | null;
    pendingInstitutions: number | null;
    openReports: number | null;
    activeDomains: number | null;
    unreadNotifs: number;
  }>({
    pendingIds: null,
    pendingInstitutions: null,
    openReports: null,
    activeDomains: null,
    unreadNotifs: 0,
  });

  // Tab datasets
  const [idFilter, setIdFilter] = useState<'pending' | 'approved' | 'rejected' | 'retake' | 'all'>('pending');
  const [idQueue, setIdQueue] = useState<FounderIdQueueItemOut[]>([]);
  const [decisionReason, setDecisionReason] = useState('');

  const [instFilter, setInstFilter] = useState<'pending' | 'approved' | 'rejected' | 'all'>('pending');
  const [institutions, setInstitutions] = useState<InstitutionApplicationOut[]>([]);
  const [instNote, setInstNote] = useState('');

  const [reportFilter, setReportFilter] = useState<'open' | 'reviewed' | 'actioned' | 'dismissed' | 'all'>('open');
  const [reports, setReports] = useState<FounderReportOut[]>([]);
  const [reportNote, setReportNote] = useState('');

  const [domains, setDomains] = useState<FounderDomainOut[]>([]);
  const [domainSearch, setDomainSearch] = useState('');
  const [newColName, setNewColName] = useState('');
  const [newColSlug, setNewColSlug] = useState('');
  const [newColDomain, setNewColDomain] = useState('');
  const [newColTz, setNewColTz] = useState('Asia/Kolkata');
  const [newColCity, setNewColCity] = useState('');

  const [adminReqFilter, setAdminReqFilter] = useState<'pending' | 'approved' | 'rejected' | 'all'>('pending');
  const [adminRequests, setAdminRequests] = useState<FounderCollegeAdminRequestOut[]>([]);
  const [collegePrimaries, setCollegePrimaries] = useState<FounderCollegePrimaryAdminRowOut[]>([]);
  const [adminReviewNote, setAdminReviewNote] = useState('');
  const [replaceCollegeId, setReplaceCollegeId] = useState<string | null>(null);
  const [replaceCandidateQuery, setReplaceCandidateQuery] = useState('');
  const debouncedCandidateQuery = useDebouncedValue(replaceCandidateQuery, 250);
  const [replaceCandidates, setReplaceCandidates] = useState<UserOut[]>([]);
  const [replaceTargetUserId, setReplaceTargetUserId] = useState('');
  const [replaceReason, setReplaceReason] = useState('');

  const [userSearch, setUserSearch] = useState('');
  const debouncedUserSearch = useDebouncedValue(userSearch, 250);
  const [roleFilter, setRoleFilter] = useState<'all' | 'student' | 'faculty' | 'college_admin' | 'founder'>('all');
  const [userStatusFilter, setUserStatusFilter] = useState<'all' | 'active' | 'pending_id' | 'disabled' | 'graduated'>('all');
  const [users, setUsers] = useState<UserOut[]>([]);
  const [userActionReason, setUserActionReason] = useState('');

  const [notifications, setNotifications] = useState<NotificationOut[]>([]);
  const [markingAllRead, setMarkingAllRead] = useState(false);

  // Recovery: Stuck Club Coordinator Reassign & College Verification Kill-Switch
  const [reassignClubId, setReassignClubId] = useState('');
  const [reassignNewFacultyId, setReassignNewFacultyId] = useState('');
  const [reassignRemoveUserId, setReassignRemoveUserId] = useState('');
  const [reassignReason, setReassignReason] = useState('');
  const [killSwitchCollegeId, setKillSwitchCollegeId] = useState('');
  const [killSwitchReason, setKillSwitchReason] = useState('');

  // Audit Log
  const [audit, setAudit] = useState<FounderAuditLogsOut | null>(null);
  const [auditView, setAuditView] = useState<'all' | 'audit' | 'id_access'>('all');
  const [auditLimit, setAuditLimit] = useState<50 | 100 | 200>(100);

  const userSearchCtrl = useLatestAsyncController();
  const candidateSearchCtrl = useLatestAsyncController();

  const loadSummary = useCallback(async () => {
    const [pendingIdsRes, pendingInstRes, openReportsRes, domainsRes, unreadRes] = await Promise.all([
      founderApi.listIdQueue('pending').catch(() => null),
      founderApi.listInstitutionApplications('pending').catch(() => null),
      founderApi.listReports('open').catch(() => null),
      founderApi.listDomains().catch(() => null),
      notificationsApi.getUnreadCount().catch(() => null),
    ]);
    setSummaryCounts((prev) => ({
      pendingIds: pendingIdsRes ? pendingIdsRes.length : prev.pendingIds,
      pendingInstitutions: pendingInstRes ? pendingInstRes.length : prev.pendingInstitutions,
      openReports: openReportsRes ? openReportsRes.length : prev.openReports,
      activeDomains: domainsRes ? domainsRes.filter((d) => d.is_active).length : prev.activeDomains,
      unreadNotifs: unreadRes ? unreadRes.unread_count : prev.unreadNotifs,
    }));
  }, []);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const loadActiveTab = useCallback(async () => {
    if (tab === 'users') return;
    setLoading(true);
    try {
      if (tab === 'queue') {
        const rows = await founderApi.listIdQueue(idFilter);
        setIdQueue(rows);
        if (idFilter === 'pending') {
          setSummaryCounts((p) => ({ ...p, pendingIds: rows.length }));
        }
      } else if (tab === 'institutions') {
        const rows = await founderApi.listInstitutionApplications(instFilter);
        setInstitutions(rows);
        if (instFilter === 'pending') {
          setSummaryCounts((p) => ({ ...p, pendingInstitutions: rows.length }));
        }
      } else if (tab === 'reports') {
        const rows = await founderApi.listReports(reportFilter);
        setReports(rows);
        if (reportFilter === 'open') {
          setSummaryCounts((p) => ({ ...p, openReports: rows.length }));
        }
      } else if (tab === 'domains') {
        const rows = await founderApi.listDomains();
        setDomains(rows);
        setSummaryCounts((p) => ({ ...p, activeDomains: rows.filter((d) => d.is_active).length }));
      } else if (tab === 'college_admins') {
        const [reqs, primaries] = await Promise.all([
          founderApi.listCollegeAdminRequests(adminReqFilter),
          founderApi.listCollegePrimaryAdmins(),
        ]);
        setAdminRequests(reqs);
        setCollegePrimaries(primaries);
      } else if (tab === 'notifications') {
        const [items, unread] = await Promise.all([
          notificationsApi.list(),
          notificationsApi.getUnreadCount().catch(() => null),
        ]);
        setNotifications(items);
        setSummaryCounts((p) => ({
          ...p,
          unreadNotifs: unread ? unread.unread_count : items.filter((n) => !n.read_at).length,
        }));
      } else if (tab === 'recovery') {
        const [primaries, doms] = await Promise.all([
          founderApi.listCollegePrimaryAdmins().catch(() => [] as FounderCollegePrimaryAdminRowOut[]),
          founderApi.listDomains().catch(() => [] as FounderDomainOut[]),
        ]);
        setCollegePrimaries(primaries);
        setDomains(doms);
      } else if (tab === 'audit') {
        setAudit(await founderApi.getAuditLogs(auditLimit));
      }
    } catch (e: any) {
      setBanner({ kind: 'error', text: e?.message || 'Could not load founder console data.' });
    } finally {
      setLoading(false);
    }
  }, [tab, idFilter, instFilter, reportFilter, adminReqFilter, auditLimit]);

  useEffect(() => {
    if (tab !== 'users') {
      void loadActiveTab();
    }
  }, [tab, loadActiveTab]);

  // Debounced cross-college user directory search with AbortController
  const runUserSearch = useCallback(() => {
    const { signal, isLatest } = userSearchCtrl.next();
    setLoading(true);
    founderApi
      .searchUsers(debouncedUserSearch, signal, {
        role: roleFilter,
        status_filter: userStatusFilter,
      })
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
  }, [debouncedUserSearch, roleFilter, userStatusFilter, userSearchCtrl]);

  useEffect(() => {
    if (tab !== 'users') return;
    runUserSearch();
  }, [tab, runUserSearch]);

  // Debounced active-faculty search inside College Admins appoint/replace drawer
  useEffect(() => {
    if (tab !== 'college_admins' || !replaceCollegeId) {
      setReplaceCandidates([]);
      return;
    }
    const { signal, isLatest } = candidateSearchCtrl.next();
    founderApi
      .searchUsers(debouncedCandidateQuery, signal, {
        role: 'faculty',
        status_filter: 'active',
        college_id: replaceCollegeId,
      })
      .then((rows) => {
        if (isLatest()) setReplaceCandidates(rows);
      })
      .catch(() => {
        // non-blocking candidate suggestions
      });
  }, [tab, replaceCollegeId, debouncedCandidateQuery, candidateSearchCtrl]);

  const handleRefreshAll = useCallback(() => {
    setBanner(null);
    void loadSummary();
    if (tab === 'users') {
      runUserSearch();
    } else {
      void loadActiveTab();
    }
  }, [tab, loadSummary, loadActiveTab, runUserSearch]);

  const recoveryColleges = useMemo(() => {
    if (collegePrimaries.length > 0) {
      return collegePrimaries.map((c) => ({
        id: c.college_id,
        name: c.college_name,
        suspended: c.verification_suspended,
      }));
    }
    return Array.from(
      new Map(
        domains.map((d) => [d.college_id, { id: d.college_id, name: d.college_name, suspended: false }])
      ).values()
    );
  }, [collegePrimaries, domains]);

  const filteredDomains = useMemo(() => {
    const q = domainSearch.trim().toLowerCase();
    if (!q) return domains;
    return domains.filter(
      (d) =>
        d.domain.toLowerCase().includes(q) ||
        d.college_name.toLowerCase().includes(q) ||
        (d.college_city || '').toLowerCase().includes(q)
    );
  }, [domains, domainSearch]);

  const activeNav = useMemo(
    () => NAV_ITEMS.find((n) => n.key === tab) || NAV_ITEMS[0],
    [tab]
  );

  const navBadgeFor = (key: FounderTab): number | null => {
    if (key === 'queue') return summaryCounts.pendingIds && summaryCounts.pendingIds > 0 ? summaryCounts.pendingIds : null;
    if (key === 'institutions')
      return summaryCounts.pendingInstitutions && summaryCounts.pendingInstitutions > 0
        ? summaryCounts.pendingInstitutions
        : null;
    if (key === 'reports') return summaryCounts.openReports && summaryCounts.openReports > 0 ? summaryCounts.openReports : null;
    if (key === 'notifications') return summaryCounts.unreadNotifs > 0 ? summaryCounts.unreadNotifs : null;
    return null;
  };

  const switchTab = (next: FounderTab) => {
    setTab(next);
    setBanner(null);
    mainScrollRef.current?.scrollTo({ y: 0, animated: false });
  };

  const runAction = async (key: string, fn: () => Promise<void>) => {
    setBusyKey(key);
    setBanner(null);
    try {
      await fn();
    } catch (e: any) {
      setBanner({ kind: 'error', text: e?.message || 'Action failed. Please check inputs and retry.' });
    } finally {
      setBusyKey(null);
    }
  };

  // =========================================================================
  // RENDER HELPERS — SIDEBAR & MOBILE/TABLET NAVIGATION
  // =========================================================================

  const renderSidebar = () => (
    <View style={styles.sidebar}>
      {/* Brand Lockup */}
      <View style={styles.brandBlock}>
        <View style={styles.brandMonogram}>
          <Ionicons name="shield-checkmark" size={18} color={P.goldLight} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.brandEyebrow}>CAMPUSLINE</Text>
          <Text style={styles.brandTitle}>Command Centre</Text>
        </View>
      </View>

      <ScrollView
        style={{ flex: 1, minHeight: 0 }}
        contentContainerStyle={styles.sidebarNavScroll}
        showsVerticalScrollIndicator={false}
      >
        {NAV_GROUPS.map((groupName) => {
          const items = NAV_ITEMS.filter((n) => n.group === groupName);
          return (
            <View key={groupName} style={styles.navGroup}>
              <Text style={styles.navGroupLabel}>{groupName}</Text>
              {items.map((item) => {
                const active = tab === item.key;
                const badge = navBadgeFor(item.key);
                return (
                  <TouchableOpacity
                    key={item.key}
                    activeOpacity={0.78}
                    onPress={() => switchTab(item.key)}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: active }}
                    accessibilityLabel={item.label}
                    style={[styles.sidebarNavItem, active && styles.sidebarNavItemActive]}
                  >
                    {active ? <View style={styles.sidebarActiveBar} /> : null}
                    <Ionicons
                      name={item.icon}
                      size={17}
                      color={active ? P.goldLight : P.textMuted}
                    />
                    <Text style={[styles.sidebarNavLabel, active && styles.sidebarNavLabelActive]}>
                      {item.label}
                    </Text>
                    {badge !== null ? (
                      <View
                        style={[
                          styles.navBadge,
                          item.key === 'reports' && styles.navBadgeDanger,
                          active && styles.navBadgeActive,
                        ]}
                      >
                        <Text
                          style={[
                            styles.navBadgeText,
                            item.key === 'reports' && styles.navBadgeTextDanger,
                            active && styles.navBadgeTextActive,
                          ]}
                        >
                          {badge}
                        </Text>
                      </View>
                    ) : null}
                  </TouchableOpacity>
                );
              })}
            </View>
          );
        })}
      </ScrollView>

      {/* Signed-in Founder Footer */}
      <View style={styles.sidebarFooter}>
        <View style={styles.founderProfileRow}>
          <View style={styles.founderAvatar}>
            <Text style={styles.founderAvatarText}>
              {(user?.name || 'F').trim().slice(0, 1).toUpperCase()}
            </Text>
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.founderName} numberOfLines={1}>
              {user?.name || 'Platform Founder'}
            </Text>
            <Text style={styles.founderEmail} numberOfLines={1}>
              {user?.email || 'Founder Console'}
            </Text>
          </View>
        </View>
        <TouchableOpacity
          activeOpacity={0.82}
          onPress={() => void logout()}
          accessibilityRole="button"
          accessibilityLabel="Sign out of Founder Command Centre"
          style={styles.sidebarSignOutBtn}
        >
          <Ionicons name="log-out-outline" size={15} color={P.crimson} />
          <Text style={styles.sidebarSignOutText}>Sign Out</Text>
        </TouchableOpacity>
      </View>
    </View>
  );

  const renderCompactNav = () => (
    <View style={styles.compactNavContainer}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={Platform.OS === 'web' ? ({ touchAction: 'pan-x pan-y' } as any) : undefined}
        contentContainerStyle={styles.compactNavRow}
      >
        {NAV_ITEMS.map((item) => {
          const active = tab === item.key;
          const badge = navBadgeFor(item.key);
          return (
            <TouchableOpacity
              key={item.key}
              activeOpacity={0.8}
              onPress={() => switchTab(item.key)}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              accessibilityLabel={item.label}
              style={[styles.compactNavPill, active && styles.compactNavPillActive]}
            >
              <Ionicons
                name={item.icon}
                size={15}
                color={active ? P.goldLight : P.textMuted}
              />
              <Text style={[styles.compactNavText, active && styles.compactNavTextActive]}>
                {isTablet ? item.label : item.shortLabel}
              </Text>
              {badge !== null ? (
                <View style={[styles.navBadge, active && styles.navBadgeActive]}>
                  <Text style={[styles.navBadgeText, active && styles.navBadgeTextActive]}>
                    {badge}
                  </Text>
                </View>
              ) : null}
            </TouchableOpacity>
          );
        })}
      </ScrollView>
    </View>
  );

  // =========================================================================
  // MAIN RENDER
  // =========================================================================

  return (
    <View
      style={[
        styles.root,
        Platform.OS === 'web' &&
          ({
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            width: '100%',
            height: webViewportHeight ?? '100%',
            maxHeight: webViewportHeight ?? '100%',
            minHeight: 0,
            overflow: 'hidden',
          } as any),
      ]}
    >
      <FounderCommandBackdrop />

      <View style={[styles.shell, isDesktop && styles.shellDesktop]}>
        {isDesktop ? renderSidebar() : null}

        <View style={styles.mainColumn}>
          {/* Top Command Header */}
          <View style={[styles.topHeader, !isDesktop && styles.topHeaderCompact]}>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <View style={styles.headerBreadcrumbRow}>
                {!isDesktop ? (
                  <View style={styles.compactBrandTag}>
                    <Ionicons name="shield-checkmark" size={12} color={P.goldLight} />
                    <Text style={styles.compactBrandTagText}>CAMPUSLINE FOUNDER</Text>
                  </View>
                ) : (
                  <Text style={styles.headerEyebrow}>
                    {activeNav.group.toUpperCase()} · PLATFORM GOVERNANCE
                  </Text>
                )}
              </View>
              <Text style={[styles.headerTitle, isMobile && styles.headerTitleCompact]}>
                {activeNav.label}
              </Text>
              <Text style={styles.headerSubtitle} numberOfLines={isMobile ? 1 : 2}>
                {activeNav.description}
              </Text>
            </View>

            <View style={styles.headerActions}>
              <TouchableOpacity
                activeOpacity={0.82}
                onPress={handleRefreshAll}
                accessibilityRole="button"
                accessibilityLabel="Refresh live data"
                style={styles.headerBtn}
              >
                {loading ? (
                  <ActivityIndicator size="small" color={P.goldLight} />
                ) : (
                  <Ionicons name="refresh-outline" size={17} color={P.textSecondary} />
                )}
                {isDesktop || isTablet ? <Text style={styles.headerBtnText}>Refresh</Text> : null}
              </TouchableOpacity>

              <TouchableOpacity
                activeOpacity={0.82}
                onPress={() => switchTab('notifications')}
                accessibilityRole="button"
                accessibilityLabel={`Notifications, ${summaryCounts.unreadNotifs} unread`}
                style={[styles.headerBtn, tab === 'notifications' && styles.headerBtnActive]}
              >
                <Ionicons
                  name="notifications-outline"
                  size={17}
                  color={tab === 'notifications' ? P.goldLight : P.textSecondary}
                />
                {summaryCounts.unreadNotifs > 0 ? (
                  <View style={styles.headerUnreadDot}>
                    <Text style={styles.headerUnreadText}>{summaryCounts.unreadNotifs}</Text>
                  </View>
                ) : null}
              </TouchableOpacity>

              {!isDesktop ? (
                <TouchableOpacity
                  activeOpacity={0.82}
                  onPress={() => void logout()}
                  accessibilityRole="button"
                  accessibilityLabel="Sign out"
                  style={[styles.headerBtn, styles.headerBtnDanger]}
                >
                  <Ionicons name="log-out-outline" size={17} color={P.crimson} />
                </TouchableOpacity>
              ) : null}
            </View>
          </View>

          {!isDesktop ? renderCompactNav() : null}

          <ScrollView
            ref={mainScrollRef}
            style={[
              styles.mainScroll,
              Platform.OS === 'web' &&
                ({
                  overflowY: 'auto',
                  overflowX: 'hidden',
                  WebkitOverflowScrolling: 'touch',
                  overscrollBehaviorY: 'contain',
                  touchAction: 'pan-y',
                } as any),
            ]}
            contentContainerStyle={[
              styles.contentScroll,
              isDesktop && styles.contentScrollDesktop,
              !isDesktop && styles.contentScrollMobile,
              Platform.OS === 'web' &&
                !isDesktop &&
                ({
                  paddingBottom: 'calc(128px + env(safe-area-inset-bottom, 0px))',
                } as any),
            ]}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator
          >
            {/* Overview Metrics Strip (Live Backend V1 Counts) */}
            <View style={[styles.metricsGrid, !isDesktop && !isTablet && styles.metricsGridMobile]}>
              <CommandMetricTile
                label="Pending IDs"
                value={summaryCounts.pendingIds ?? '—'}
                sublabel="Awaiting verification"
                icon="id-card-outline"
                tone="amber"
                active={tab === 'queue'}
                onPress={() => switchTab('queue')}
              />
              <CommandMetricTile
                label="Institutions"
                value={summaryCounts.pendingInstitutions ?? '—'}
                sublabel="Pending onboarding"
                icon="business-outline"
                tone="gold"
                active={tab === 'institutions'}
                onPress={() => switchTab('institutions')}
              />
              <CommandMetricTile
                label="Open Reports"
                value={summaryCounts.openReports ?? '—'}
                sublabel="Active safety queue"
                icon="shield-half-outline"
                tone="crimson"
                active={tab === 'reports'}
                onPress={() => switchTab('reports')}
              />
              <CommandMetricTile
                label="Active Domains"
                value={summaryCounts.activeDomains ?? '—'}
                sublabel="Approved campuses"
                icon="globe-outline"
                tone="emerald"
                active={tab === 'domains'}
                onPress={() => switchTab('domains')}
              />
            </View>

            {/* Feedback Banner */}
            {banner ? (
              <View
                style={[
                  styles.banner,
                  banner.kind === 'error' ? styles.bannerError : styles.bannerOk,
                ]}
              >
                <Ionicons
                  name={banner.kind === 'error' ? 'alert-circle' : 'checkmark-circle'}
                  size={18}
                  color={banner.kind === 'error' ? P.crimson : P.emerald}
                />
                <Text
                  style={[
                    styles.bannerText,
                    { color: banner.kind === 'error' ? '#FCA5A5' : '#A7F3D0' },
                  ]}
                >
                  {banner.text}
                </Text>
                <TouchableOpacity
                  onPress={() => setBanner(null)}
                  accessibilityRole="button"
                  accessibilityLabel="Dismiss notification"
                  style={styles.bannerClose}
                >
                  <Ionicons name="close" size={16} color={P.textMuted} />
                </TouchableOpacity>
              </View>
            ) : null}

            {/* ============================================================
                SECTION 1: ID REVIEW QUEUE
               ============================================================ */}
            {tab === 'queue' && (
              <View style={styles.sectionStack}>
                <CommandCard style={styles.toolbarCard}>
                  <View style={[styles.toolbarLayout, isWideCards && styles.toolbarLayoutWide]}>
                    <View style={{ flex: 1 }}>
                      <FilterChipBar
                        label="Verification Status"
                        value={idFilter}
                        onChange={setIdFilter}
                        options={[
                          { key: 'pending', label: 'Pending', count: idFilter === 'pending' ? idQueue.length : undefined },
                          { key: 'retake', label: 'Retake' },
                          { key: 'approved', label: 'Approved' },
                          { key: 'rejected', label: 'Rejected' },
                          { key: 'all', label: 'All' },
                        ]}
                      />
                    </View>
                    <View style={[styles.toolbarInputCol, isWideCards && { minWidth: 320, maxWidth: 420 }]}>
                      <Text style={styles.fieldLabel}>Decision Note (Required for Retake / Reject)</Text>
                      <TextInput
                        value={decisionReason}
                        onChangeText={setDecisionReason}
                        placeholder="e.g. Glare on ID photo — please retake"
                        placeholderTextColor={P.textMuted}
                        style={styles.input}
                      />
                    </View>
                  </View>
                </CommandCard>

                {loading && idQueue.length === 0 ? (
                  <LoadingStateCard label="Loading encrypted ID review queue…" />
                ) : idQueue.length === 0 ? (
                  <EmptyStateCard
                    icon="checkmark-done-circle-outline"
                    title={
                      idFilter === 'pending'
                        ? 'ID Verification Queue Clear'
                        : `No ${idFilter} ID verifications`
                    }
                    description="New student and faculty live college ID submissions appear here with encrypted document previews and automated quality checks."
                    actionLabel="Refresh Queue"
                    onAction={handleRefreshAll}
                  />
                ) : (
                  <View style={[styles.cardGrid, isWideCards && styles.cardGridTwoCol]}>
                    {idQueue.map((v) => {
                      const flags = Array.isArray(v.checks?.flags) ? v.checks.flags : [];
                      const isBusy = busyKey?.startsWith(`id:${v.id}`);
                      return (
                        <CommandCard
                          key={v.id}
                          accentTone={v.status === 'pending' ? 'gold' : 'default'}
                          style={[styles.gridCardItem, isWideCards && styles.gridCardItemHalf]}
                        >
                          <View style={styles.cardHeaderRow}>
                            <View style={{ flex: 1, gap: 3 }}>
                              <Text style={styles.cardTitle}>{v.user.name}</Text>
                              <Text style={styles.cardMeta}>
                                {v.user.email} · {v.user.college_name}
                              </Text>
                            </View>
                            <StatusBadge label={v.status} />
                          </View>

                          <View style={styles.tagRow}>
                            <StatusBadge label={v.user.role} />
                            <StatusBadge
                              label={v.mode === 'student_id_only' ? 'ID Card Only' : 'ID + Selfie'}
                              tone="slate"
                              icon="camera-outline"
                            />
                            {v.auto_decision ? (
                              <StatusBadge label={`Auto: ${v.auto_decision}`} tone="sky" />
                            ) : null}
                            {v.liveness_confirmed ? (
                              <StatusBadge label="Liveness OK" tone="emerald" icon="checkmark" />
                            ) : null}
                          </View>

                          {flags.length > 0 || v.checks?.id_blur_variance !== undefined ? (
                            <View style={styles.nestedInfoBox}>
                              <Text style={styles.nestedInfoLabel}>AUTOMATED QUALITY SIGNALS</Text>
                              <Text style={styles.nestedInfoText}>
                                {[
                                  v.checks?.id_blur_variance !== undefined
                                    ? `Sharpness: ${Number(v.checks.id_blur_variance).toFixed(1)}`
                                    : null,
                                  v.checks?.id_glare_ratio !== undefined
                                    ? `Glare: ${(Number(v.checks.id_glare_ratio) * 100).toFixed(1)}%`
                                    : null,
                                  flags.length > 0 ? `Flags: ${flags.join(', ')}` : null,
                                ]
                                  .filter(Boolean)
                                  .join('  ·  ')}
                              </Text>
                            </View>
                          ) : null}

                          <View style={styles.idPreviewRow}>
                            <View style={styles.idPreviewBox}>
                              <Text style={styles.previewCaption}>COLLEGE ID CARD</Text>
                              <AuthImage
                                path={founderApi.getIdFilePath(v.id, 'id_card')}
                                style={styles.idPreview}
                                resizeMode="contain"
                              />
                            </View>
                            {v.selfie_file_id ? (
                              <View style={styles.idPreviewBox}>
                                <Text style={styles.previewCaption}>LIVE SELFIE</Text>
                                <AuthImage
                                  path={founderApi.getIdFilePath(v.id, 'selfie')}
                                  style={styles.idPreview}
                                  resizeMode="contain"
                                />
                              </View>
                            ) : null}
                          </View>

                          <Text style={styles.timestampText}>
                            Submitted {formatCollegeTime(v.created_at, 'Asia/Kolkata', 'full')}
                            {v.reviewed_at
                              ? ` · Reviewed ${formatCollegeTime(v.reviewed_at, 'Asia/Kolkata', 'full')}`
                              : ''}
                          </Text>

                          {v.review_reason ? (
                            <View style={styles.nestedInfoBox}>
                              <Text style={styles.nestedInfoLabel}>REVIEW NOTE</Text>
                              <Text style={styles.nestedInfoText}>{v.review_reason}</Text>
                            </View>
                          ) : null}

                          {v.status === 'pending' ? (
                            <View style={styles.actionRow}>
                              <TouchableOpacity
                                disabled={Boolean(isBusy)}
                                activeOpacity={0.82}
                                style={[styles.actionBtn, styles.actionBtnApprove]}
                                onPress={() =>
                                  void runAction(`id:${v.id}:approve`, async () => {
                                    await founderApi.decideId(v.id, 'approve');
                                    setBanner({ kind: 'ok', text: `Approved ${v.user.name}.` });
                                    await Promise.all([loadActiveTab(), loadSummary()]);
                                  })
                                }
                              >
                                <Ionicons name="checkmark-circle-outline" size={15} color="#FFF" />
                                <Text style={styles.actionBtnText}>Approve</Text>
                              </TouchableOpacity>
                              <TouchableOpacity
                                disabled={Boolean(isBusy)}
                                activeOpacity={0.82}
                                style={[styles.actionBtn, styles.actionBtnWarn]}
                                onPress={() =>
                                  void runAction(`id:${v.id}:retake`, async () => {
                                    await founderApi.decideId(
                                      v.id,
                                      'retake',
                                      decisionReason.trim() || 'Blurry ID photo, please retake'
                                    );
                                    setBanner({ kind: 'ok', text: `Requested retake from ${v.user.name}.` });
                                    await Promise.all([loadActiveTab(), loadSummary()]);
                                  })
                                }
                              >
                                <Ionicons name="refresh-outline" size={15} color="#FFF" />
                                <Text style={styles.actionBtnText}>Retake</Text>
                              </TouchableOpacity>
                              <TouchableOpacity
                                disabled={Boolean(isBusy)}
                                activeOpacity={0.82}
                                style={[styles.actionBtn, styles.actionBtnDanger]}
                                onPress={() =>
                                  void runAction(`id:${v.id}:reject`, async () => {
                                    await founderApi.decideId(
                                      v.id,
                                      'reject',
                                      decisionReason.trim() || 'ID could not be verified'
                                    );
                                    setBanner({ kind: 'ok', text: `Rejected ${v.user.name}.` });
                                    await Promise.all([loadActiveTab(), loadSummary()]);
                                  })
                                }
                              >
                                <Ionicons name="close-circle-outline" size={15} color="#FFF" />
                                <Text style={styles.actionBtnText}>Reject</Text>
                              </TouchableOpacity>
                            </View>
                          ) : null}
                        </CommandCard>
                      );
                    })}
                  </View>
                )}
              </View>
            )}

            {/* ============================================================
                SECTION 2: INSTITUTION ONBOARDING APPLICATIONS
               ============================================================ */}
            {tab === 'institutions' && (
              <View style={styles.sectionStack}>
                <CommandCard style={styles.toolbarCard}>
                  <View style={[styles.toolbarLayout, isWideCards && styles.toolbarLayoutWide]}>
                    <View style={{ flex: 1 }}>
                      <FilterChipBar
                        label="Application Status"
                        value={instFilter}
                        onChange={setInstFilter}
                        options={[
                          { key: 'pending', label: 'Pending', count: instFilter === 'pending' ? institutions.length : undefined },
                          { key: 'approved', label: 'Approved' },
                          { key: 'rejected', label: 'Rejected' },
                          { key: 'all', label: 'All' },
                        ]}
                      />
                    </View>
                    <View style={[styles.toolbarInputCol, isWideCards && { minWidth: 320, maxWidth: 420 }]}>
                      <Text style={styles.fieldLabel}>Founder Review Note</Text>
                      <TextInput
                        value={instNote}
                        onChangeText={setInstNote}
                        placeholder="Decision note attached to onboarding audit…"
                        placeholderTextColor={P.textMuted}
                        style={styles.input}
                      />
                    </View>
                  </View>
                </CommandCard>

                {loading && institutions.length === 0 ? (
                  <LoadingStateCard label="Loading institution onboarding applications…" />
                ) : institutions.length === 0 ? (
                  <EmptyStateCard
                    icon="business-outline"
                    title={
                      instFilter === 'pending'
                        ? 'No Pending Institution Applications'
                        : `No ${instFilter} institution applications`
                    }
                    description="Colleges and universities applying to join CampusLine appear here along with encrypted supporting credentials and proposed official email domains."
                    actionLabel="Refresh Applications"
                    onAction={handleRefreshAll}
                  />
                ) : (
                  <View style={[styles.cardGrid, isWideCards && styles.cardGridTwoCol]}>
                    {institutions.map((app) => {
                      const isBusy = busyKey?.startsWith(`inst:${app.id}`);
                      return (
                        <CommandCard
                          key={app.id}
                          accentTone={app.status === 'pending' ? 'gold' : 'default'}
                          style={[styles.gridCardItem, isWideCards && styles.gridCardItemHalf]}
                        >
                          <View style={styles.cardHeaderRow}>
                            <View style={{ flex: 1, gap: 3 }}>
                              <Text style={styles.cardTitle}>{app.institution_name}</Text>
                              <Text style={styles.cardMeta}>
                                {[app.city, app.state_region, app.country].filter(Boolean).join(', ')} ·{' '}
                                {app.timezone}
                              </Text>
                            </View>
                            <StatusBadge label={app.status} />
                          </View>

                          <View style={styles.nestedInfoBox}>
                            <Text style={styles.nestedInfoLabel}>PRIMARY APPLICANT</Text>
                            <Text style={styles.nestedInfoStrong}>
                              {app.applicant_title ? `${app.applicant_title} ` : ''}
                              {app.applicant_name}
                            </Text>
                            <Text style={styles.nestedInfoText}>
                              {app.applicant_email}
                              {app.applicant_designation ? ` · ${app.applicant_designation}` : ''}
                              {app.applicant_department ? ` (${app.applicant_department})` : ''}
                            </Text>
                            {app.applicant_employee_id || app.applicant_phone ? (
                              <Text style={styles.nestedInfoSub}>
                                {[
                                  app.applicant_employee_id ? `Emp ID: ${app.applicant_employee_id}` : null,
                                  app.applicant_phone ? `Phone: ${app.applicant_phone}` : null,
                                ]
                                  .filter(Boolean)
                                  .join('  ·  ')}
                              </Text>
                            ) : null}
                            {app.applicant_note ? (
                              <Text style={[styles.nestedInfoText, { marginTop: 4 }]}>
                                “{app.applicant_note}”
                              </Text>
                            ) : null}
                          </View>

                          <View style={styles.tagRow}>
                            {(app.official_domains || []).map((d) => (
                              <StatusBadge
                                key={`${app.id}-${d.domain}`}
                                label={`@${d.domain} · ${d.allowed_role}`}
                                tone="gold"
                                icon="globe-outline"
                              />
                            ))}
                          </View>

                          {(app.documents || []).length > 0 ? (
                            <View style={styles.docList}>
                              <Text style={styles.nestedInfoLabel}>
                                ENCRYPTED SUPPORTING DOCUMENTS ({app.documents.length})
                              </Text>
                              {app.documents.map((doc) => (
                                <TouchableOpacity
                                  key={doc.id}
                                  activeOpacity={0.8}
                                  style={styles.docRow}
                                  onPress={() =>
                                    void runAction(`doc:${doc.id}`, async () => {
                                      await founderApi.downloadInstitutionDocument(
                                        app.id,
                                        doc.id,
                                        doc.original_filename,
                                        doc.content_type
                                      );
                                    })
                                  }
                                >
                                  <Ionicons name="document-lock-outline" size={16} color={P.goldLight} />
                                  <View style={{ flex: 1 }}>
                                    <Text style={styles.docName} numberOfLines={1}>
                                      {doc.original_filename}
                                    </Text>
                                    <Text style={styles.docMeta}>
                                      {doc.doc_kind.replace(/_/g, ' ')} · {formatBytes(doc.byte_size)}
                                    </Text>
                                  </View>
                                  <Ionicons name="download-outline" size={16} color={P.sky} />
                                </TouchableOpacity>
                              ))}
                            </View>
                          ) : null}

                          {app.review_note ? (
                            <View style={styles.nestedInfoBox}>
                              <Text style={styles.nestedInfoLabel}>FOUNDER DECISION NOTE</Text>
                              <Text style={styles.nestedInfoText}>{app.review_note}</Text>
                            </View>
                          ) : null}

                          <Text style={styles.timestampText}>
                            Filed {formatCollegeTime(app.created_at, 'Asia/Kolkata', 'full')}
                          </Text>

                          {app.status === 'pending' ? (
                            <View style={styles.actionRow}>
                              <TouchableOpacity
                                disabled={Boolean(isBusy)}
                                activeOpacity={0.82}
                                style={[styles.actionBtn, styles.actionBtnApprove]}
                                onPress={() =>
                                  void runAction(`inst:${app.id}:approve`, async () => {
                                    await founderApi.decideInstitutionApplication(
                                      app.id,
                                      'approved',
                                      instNote.trim() || 'Approved'
                                    );
                                    setBanner({
                                      kind: 'ok',
                                      text: `Approved ${app.institution_name} and provisioned Primary College Admin.`,
                                    });
                                    await Promise.all([loadActiveTab(), loadSummary()]);
                                  })
                                }
                              >
                                <Ionicons name="checkmark-done-outline" size={15} color="#FFF" />
                                <Text style={styles.actionBtnText}>Approve & Provision Admin</Text>
                              </TouchableOpacity>
                              <TouchableOpacity
                                disabled={Boolean(isBusy)}
                                activeOpacity={0.82}
                                style={[styles.actionBtn, styles.actionBtnDanger, { flex: 0.5 }]}
                                onPress={() =>
                                  void runAction(`inst:${app.id}:reject`, async () => {
                                    await founderApi.decideInstitutionApplication(
                                      app.id,
                                      'rejected',
                                      instNote.trim() || 'Rejected'
                                    );
                                    setBanner({ kind: 'ok', text: `Rejected ${app.institution_name}.` });
                                    await Promise.all([loadActiveTab(), loadSummary()]);
                                  })
                                }
                              >
                                <Ionicons name="close-circle-outline" size={15} color="#FFF" />
                                <Text style={styles.actionBtnText}>Reject</Text>
                              </TouchableOpacity>
                            </View>
                          ) : null}
                        </CommandCard>
                      );
                    })}
                  </View>
                )}
              </View>
            )}

            {/* ============================================================
                SECTION 3: UNIFIED SAFETY REPORTS
               ============================================================ */}
            {tab === 'reports' && (
              <View style={styles.sectionStack}>
                <CommandCard style={styles.toolbarCard}>
                  <View style={[styles.toolbarLayout, isWideCards && styles.toolbarLayoutWide]}>
                    <View style={{ flex: 1 }}>
                      <FilterChipBar
                        label="Report Status"
                        value={reportFilter}
                        onChange={setReportFilter}
                        options={[
                          { key: 'open', label: 'Open', count: reportFilter === 'open' ? reports.length : undefined },
                          { key: 'reviewed', label: 'Reviewed' },
                          { key: 'actioned', label: 'Actioned' },
                          { key: 'dismissed', label: 'Dismissed' },
                          { key: 'all', label: 'All' },
                        ]}
                      />
                    </View>
                    <View style={[styles.toolbarInputCol, isWideCards && { minWidth: 320, maxWidth: 420 }]}>
                      <Text style={styles.fieldLabel}>Resolution Note (Min 3 chars, audited)</Text>
                      <TextInput
                        value={reportNote}
                        onChangeText={setReportNote}
                        placeholder="Document moderation decision before resolving…"
                        placeholderTextColor={P.textMuted}
                        style={styles.input}
                      />
                    </View>
                  </View>
                </CommandCard>

                {loading && reports.length === 0 ? (
                  <LoadingStateCard label="Loading platform safety reports…" />
                ) : reports.length === 0 ? (
                  <EmptyStateCard
                    icon="shield-checkmark-outline"
                    title={
                      reportFilter === 'open'
                        ? 'No Open Safety Reports'
                        : `No ${reportFilter} safety reports`
                    }
                    description="User, forum message, and direct-message reports escalated to Founders appear here with isolated message snapshots."
                    actionLabel="Refresh Reports"
                    onAction={handleRefreshAll}
                  />
                ) : (
                  <View style={[styles.cardGrid, isWideCards && styles.cardGridTwoCol]}>
                    {reports.map((r) => {
                      const snap = parseMessageSnapshot(r.reported_message_snapshot);
                      const isBusy = busyKey?.startsWith(`rep:${r.id}`);
                      return (
                        <CommandCard
                          key={r.id}
                          accentTone={r.status === 'open' ? 'crimson' : 'default'}
                          style={[styles.gridCardItem, isWideCards && styles.gridCardItemHalf]}
                        >
                          <View style={styles.cardHeaderRow}>
                            <View style={{ flex: 1, gap: 4 }}>
                              <View style={styles.tagRow}>
                                <StatusBadge
                                  label={r.target_type}
                                  tone={r.target_type === 'user' ? 'sky' : 'gold'}
                                  icon={r.target_type === 'user' ? 'person-outline' : 'chatbox-ellipses-outline'}
                                />
                                <StatusBadge label={r.status} />
                              </View>
                              <Text style={styles.cardTitle}>
                                {r.target_name || `Target ${r.target_id.slice(0, 8)}`}
                              </Text>
                              <Text style={styles.cardMeta}>
                                {r.target_email ? `${r.target_email} · ` : ''}
                                Reported by {r.reporter_name || 'Member'}
                              </Text>
                            </View>
                          </View>

                          <View style={styles.nestedInfoBox}>
                            <Text style={styles.nestedInfoLabel}>REPORTED REASON</Text>
                            <Text style={styles.nestedInfoStrong}>{r.reason}</Text>
                            {r.details ? (
                              <Text style={[styles.nestedInfoText, { marginTop: 4 }]}>{r.details}</Text>
                            ) : null}
                          </View>

                          {snap ? (
                            <View style={styles.snapshotBox}>
                              <View style={styles.snapshotHeader}>
                                <Ionicons name="lock-closed-outline" size={12} color={P.goldLight} />
                                <Text style={styles.snapshotLabel}>
                                  ISOLATED REPORTED MESSAGE SNAPSHOT
                                  {snap.sender ? ` · ${snap.sender}` : ''}
                                </Text>
                              </View>
                              <Text style={styles.snapshotBody}>“{snap.body}”</Text>
                            </View>
                          ) : null}

                          {r.resolution_note ? (
                            <View style={styles.nestedInfoBox}>
                              <Text style={styles.nestedInfoLabel}>RESOLUTION NOTE</Text>
                              <Text style={styles.nestedInfoText}>{r.resolution_note}</Text>
                            </View>
                          ) : null}

                          <Text style={styles.timestampText}>
                            Filed {formatCollegeTime(r.created_at, 'Asia/Kolkata', 'full')}
                            {r.resolved_at
                              ? ` · Resolved ${formatCollegeTime(r.resolved_at, 'Asia/Kolkata', 'full')}`
                              : ''}
                          </Text>

                          {r.status === 'open' ? (
                            <View style={styles.actionRow}>
                              {(
                                [
                                  { st: 'actioned', label: 'Actioned', style: styles.actionBtnDanger, icon: 'ban-outline' },
                                  { st: 'reviewed', label: 'Reviewed', style: styles.actionBtnApprove, icon: 'checkmark-outline' },
                                  { st: 'dismissed', label: 'Dismiss', style: styles.actionBtnMuted, icon: 'remove-circle-outline' },
                                ] as const
                              ).map((opt) => (
                                <TouchableOpacity
                                  key={opt.st}
                                  disabled={Boolean(isBusy)}
                                  activeOpacity={0.82}
                                  style={[styles.actionBtn, opt.style]}
                                  onPress={() =>
                                    void runAction(`rep:${r.id}:${opt.st}`, async () => {
                                      const note = reportNote.trim() || `Marked ${opt.st} by founder`;
                                      await founderApi.resolveReport(r.id, opt.st, note);
                                      setBanner({ kind: 'ok', text: `Report marked ${opt.st}.` });
                                      await Promise.all([loadActiveTab(), loadSummary()]);
                                    })
                                  }
                                >
                                  <Ionicons name={opt.icon} size={14} color="#FFF" />
                                  <Text style={styles.actionBtnText}>{opt.label}</Text>
                                </TouchableOpacity>
                              ))}
                            </View>
                          ) : null}
                        </CommandCard>
                      );
                    })}
                  </View>
                )}
              </View>
            )}

            {/* ============================================================
                SECTION 4: APPROVED DOMAINS
               ============================================================ */}
            {tab === 'domains' && (
              <View style={[styles.splitLayout, isDesktop && styles.splitLayoutWide]}>
                <CommandCard accentTone="gold" style={[styles.formPanel, isDesktop && { width: 380 }]}>
                  <Text style={styles.panelHeading}>Add Approved Domain</Text>
                  <Text style={styles.panelSubheading}>
                    Whitelist an official institutional email domain for verified student & faculty onboarding.
                  </Text>

                  <View style={styles.formField}>
                    <Text style={styles.fieldLabel}>College Name *</Text>
                    <TextInput
                      value={newColName}
                      onChangeText={(txt) => {
                        setNewColName(txt);
                        if (!newColSlug) {
                          // keep placeholder auto-slug synced without overwriting manual edits
                        }
                      }}
                      placeholder="e.g. Shiv Nadar University Chennai"
                      placeholderTextColor={P.textMuted}
                      style={styles.input}
                    />
                  </View>

                  <View style={styles.formField}>
                    <Text style={styles.fieldLabel}>Official Email Domain *</Text>
                    <TextInput
                      value={newColDomain}
                      onChangeText={setNewColDomain}
                      placeholder="e.g. snuchennai.edu.in"
                      autoCapitalize="none"
                      autoCorrect={false}
                      placeholderTextColor={P.textMuted}
                      style={styles.input}
                    />
                  </View>

                  <View style={styles.inlineInputs}>
                    <View style={[styles.formField, { flex: 1 }]}>
                      <Text style={styles.fieldLabel}>College Slug *</Text>
                      <TextInput
                        value={newColSlug}
                        onChangeText={setNewColSlug}
                        placeholder={slugifyCollege(newColName) || 'e.g. snuc'}
                        autoCapitalize="none"
                        autoCorrect={false}
                        placeholderTextColor={P.textMuted}
                        style={styles.input}
                      />
                    </View>
                    <View style={[styles.formField, { flex: 1 }]}>
                      <Text style={styles.fieldLabel}>City</Text>
                      <TextInput
                        value={newColCity}
                        onChangeText={setNewColCity}
                        placeholder="e.g. Chennai"
                        placeholderTextColor={P.textMuted}
                        style={styles.input}
                      />
                    </View>
                  </View>

                  <View style={styles.formField}>
                    <Text style={styles.fieldLabel}>College Timezone</Text>
                    <TextInput
                      value={newColTz}
                      onChangeText={setNewColTz}
                      placeholder="Asia/Kolkata"
                      autoCapitalize="none"
                      placeholderTextColor={P.textMuted}
                      style={styles.input}
                    />
                  </View>

                  <TouchableOpacity
                    disabled={busyKey === 'domain:add'}
                    activeOpacity={0.85}
                    style={styles.goldPrimaryBtn}
                    onPress={() => {
                      const domainClean = newColDomain.trim();
                      const nameClean = newColName.trim();
                      const slugClean = newColSlug.trim() || slugifyCollege(nameClean);
                      if (!domainClean || !nameClean || !slugClean) {
                        setBanner({
                          kind: 'error',
                          text: 'Enter College Name, Official Email Domain, and Slug.',
                        });
                        return;
                      }
                      void runAction('domain:add', async () => {
                        await founderApi.addDomain({
                          domain: domainClean,
                          college_name: nameClean,
                          college_slug: slugClean,
                          college_timezone: newColTz.trim() || 'Asia/Kolkata',
                          college_city: newColCity.trim() || null,
                        });
                        setNewColName('');
                        setNewColSlug('');
                        setNewColDomain('');
                        setNewColCity('');
                        setBanner({ kind: 'ok', text: `Approved domain @${domainClean}.` });
                        await Promise.all([loadActiveTab(), loadSummary()]);
                      });
                    }}
                  >
                    <Ionicons name="add-circle-outline" size={16} color={P.onGold} />
                    <Text style={styles.goldPrimaryBtnText}>Approve Domain</Text>
                  </TouchableOpacity>
                </CommandCard>

                <View style={{ flex: 1, gap: 12 }}>
                  <CommandCard style={styles.toolbarCard}>
                    <Text style={styles.fieldLabel}>Filter Approved Domains ({filteredDomains.length})</Text>
                    <TextInput
                      value={domainSearch}
                      onChangeText={setDomainSearch}
                      placeholder="Filter by college name, @domain, or city…"
                      placeholderTextColor={P.textMuted}
                      style={styles.input}
                    />
                  </CommandCard>

                  {loading && domains.length === 0 ? (
                    <LoadingStateCard label="Loading approved college domains…" />
                  ) : filteredDomains.length === 0 ? (
                    <EmptyStateCard
                      icon="globe-outline"
                      title="No matching domains"
                      description="Add an approved institutional domain on the left or clear your search filter."
                    />
                  ) : (
                    <View style={styles.listStack}>
                      {filteredDomains.map((d) => (
                        <CommandCard key={d.id} style={styles.rowCard}>
                          <View style={styles.rowCardMain}>
                            <View style={{ flex: 1, gap: 4 }}>
                              <View style={styles.rowTitleGroup}>
                                <Text style={styles.cardTitle}>{d.college_name}</Text>
                                <StatusBadge label={d.is_active ? 'active' : 'paused'} tone={d.is_active ? 'emerald' : 'slate'} />
                              </View>
                              <Text style={styles.goldMonoText}>@{d.domain}</Text>
                              <Text style={styles.cardMeta}>
                                {[d.college_city, d.college_timezone, `slug: ${d.college_slug}`]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </Text>
                            </View>
                            <TouchableOpacity
                              disabled={busyKey === `dom:${d.id}`}
                              activeOpacity={0.82}
                              style={[
                                styles.compactActionBtn,
                                d.is_active ? styles.compactActionBtnMuted : styles.compactActionBtnApprove,
                              ]}
                              onPress={() =>
                                void runAction(`dom:${d.id}`, async () => {
                                  await founderApi.toggleDomain(d.id, !d.is_active);
                                  setBanner({
                                    kind: 'ok',
                                    text: `${d.is_active ? 'Paused' : 'Activated'} @${d.domain}.`,
                                  });
                                  await Promise.all([loadActiveTab(), loadSummary()]);
                                })
                              }
                            >
                              <Text style={styles.compactActionBtnText}>
                                {d.is_active ? 'Pause' : 'Activate'}
                              </Text>
                            </TouchableOpacity>
                          </View>
                        </CommandCard>
                      ))}
                    </View>
                  )}
                </View>
              </View>
            )}

            {/* ============================================================
                SECTION 5: COLLEGE ADMINS GOVERNANCE
               ============================================================ */}
            {tab === 'college_admins' && (
              <View style={styles.sectionStack}>
                {/* 5A. Faculty Requests for College Admin Access */}
                <CommandCard style={styles.toolbarCard}>
                  <View style={[styles.toolbarLayout, isWideCards && styles.toolbarLayoutWide]}>
                    <View style={{ flex: 1 }}>
                      <FilterChipBar
                        label="Faculty Admin Requests"
                        value={adminReqFilter}
                        onChange={setAdminReqFilter}
                        options={[
                          { key: 'pending', label: 'Pending', count: adminReqFilter === 'pending' ? adminRequests.length : undefined },
                          { key: 'approved', label: 'Approved' },
                          { key: 'rejected', label: 'Rejected' },
                          { key: 'all', label: 'All' },
                        ]}
                      />
                    </View>
                    <View style={[styles.toolbarInputCol, isWideCards && { minWidth: 300, maxWidth: 420 }]}>
                      <Text style={styles.fieldLabel}>Review / Revocation Reason</Text>
                      <TextInput
                        value={adminReviewNote}
                        onChangeText={setAdminReviewNote}
                        placeholder="Optional audit note for approval, rejection, or revocation…"
                        placeholderTextColor={P.textMuted}
                        style={styles.input}
                      />
                    </View>
                  </View>
                </CommandCard>

                {loading && adminRequests.length === 0 && collegePrimaries.length === 0 ? (
                  <LoadingStateCard label="Loading college administrators & faculty requests…" />
                ) : (
                  <>
                    {adminRequests.length === 0 ? (
                      <EmptyStateCard
                        icon="ribbon-outline"
                        title={`No ${adminReqFilter} college admin requests`}
                        description="Faculty requests for delegated college verification authority appear here for Founder review."
                      />
                    ) : (
                      <View style={[styles.cardGrid, isWideCards && styles.cardGridTwoCol]}>
                        {adminRequests.map((req) => (
                          <CommandCard
                            key={req.id}
                            accentTone={req.status === 'pending' ? 'gold' : 'default'}
                            style={[styles.gridCardItem, isWideCards && styles.gridCardItemHalf]}
                          >
                            <View style={styles.cardHeaderRow}>
                              <View style={{ flex: 1, gap: 2 }}>
                                <Text style={styles.cardTitle}>{req.user_name}</Text>
                                <Text style={styles.cardMeta}>
                                  {req.user_email} · {req.college_name}
                                </Text>
                              </View>
                              <StatusBadge label={req.status} />
                            </View>
                            {req.reason ? (
                              <View style={styles.nestedInfoBox}>
                                <Text style={styles.nestedInfoLabel}>FACULTY REQUEST REASON</Text>
                                <Text style={styles.nestedInfoText}>{req.reason}</Text>
                              </View>
                            ) : null}
                            <Text style={styles.timestampText}>
                              Submitted {formatCollegeTime(req.created_at, 'Asia/Kolkata', 'full')}
                            </Text>
                            {req.status === 'pending' ? (
                              <View style={styles.actionRow}>
                                <TouchableOpacity
                                  disabled={busyKey === `careq:${req.id}`}
                                  activeOpacity={0.82}
                                  style={[styles.actionBtn, styles.actionBtnApprove]}
                                  onPress={() =>
                                    void runAction(`careq:${req.id}`, async () => {
                                      await founderApi.decideCollegeAdminRequest(
                                        req.id,
                                        'approved',
                                        adminReviewNote.trim()
                                      );
                                      setBanner({
                                        kind: 'ok',
                                        text: `Appointed ${req.user_name} as Primary College Admin for ${req.college_name}.`,
                                      });
                                      await loadActiveTab();
                                    })
                                  }
                                >
                                  <Ionicons name="checkmark-outline" size={15} color="#FFF" />
                                  <Text style={styles.actionBtnText}>Approve</Text>
                                </TouchableOpacity>
                                <TouchableOpacity
                                  disabled={busyKey === `careq:${req.id}`}
                                  activeOpacity={0.82}
                                  style={[styles.actionBtn, styles.actionBtnDanger]}
                                  onPress={() =>
                                    void runAction(`careq:${req.id}`, async () => {
                                      await founderApi.decideCollegeAdminRequest(
                                        req.id,
                                        'rejected',
                                        adminReviewNote.trim()
                                      );
                                      setBanner({ kind: 'ok', text: `Rejected request from ${req.user_name}.` });
                                      await loadActiveTab();
                                    })
                                  }
                                >
                                  <Ionicons name="close-outline" size={15} color="#FFF" />
                                  <Text style={styles.actionBtnText}>Reject</Text>
                                </TouchableOpacity>
                              </View>
                            ) : null}
                          </CommandCard>
                        ))}
                      </View>
                    )}

                    {/* 5B. Per-College Active Primary Administrators Directory */}
                    <View style={styles.sectionSubHeader}>
                      <Text style={styles.panelHeading}>
                        Colleges & Primary Administrators ({collegePrimaries.length})
                      </Text>
                      <Text style={styles.panelSubheading}>
                        Appoint or replace the single active Primary College Administrator per campus, revoke access, or toggle verification.
                      </Text>
                    </View>

                    {collegePrimaries.length === 0 ? (
                      <EmptyStateCard
                        icon="school-outline"
                        title="No colleges registered yet"
                        description="Approve an institution application or whitelist a college domain to manage its Primary Administrator."
                      />
                    ) : (
                      <View style={[styles.cardGrid, isWideCards && styles.cardGridTwoCol]}>
                        {collegePrimaries.map((col) => {
                          const isReplacing = replaceCollegeId === col.college_id;
                          return (
                            <CommandCard
                              key={col.college_id}
                              accentTone={col.verification_suspended ? 'crimson' : 'default'}
                              style={[styles.gridCardItem, isWideCards && styles.gridCardItemHalf]}
                            >
                              <View style={styles.cardHeaderRow}>
                                <View style={{ flex: 1, gap: 3 }}>
                                  <Text style={styles.cardTitle}>{col.college_name}</Text>
                                  <Text style={styles.cardMeta}>slug: {col.college_slug}</Text>
                                </View>
                                <StatusBadge
                                  label={col.verification_suspended ? 'suspended' : 'active'}
                                  tone={col.verification_suspended ? 'crimson' : 'emerald'}
                                />
                              </View>

                              {col.primary_admin ? (
                                <View style={styles.nestedInfoBox}>
                                  <View style={styles.cardHeaderRow}>
                                    <Text style={styles.nestedInfoLabel}>PRIMARY COLLEGE ADMIN</Text>
                                    <StatusBadge label={col.primary_admin.user_status} />
                                  </View>
                                  <Text style={styles.nestedInfoStrong}>{col.primary_admin.name}</Text>
                                  <Text style={styles.nestedInfoText}>{col.primary_admin.email}</Text>
                                  <Text style={styles.nestedInfoSub}>
                                    Active since {formatCollegeTime(col.primary_admin.since, 'Asia/Kolkata', 'short')}
                                  </Text>
                                </View>
                              ) : (
                                <View style={styles.nestedInfoBox}>
                                  <Text style={styles.nestedInfoLabel}>PRIMARY COLLEGE ADMIN</Text>
                                  <Text style={[styles.nestedInfoText, { color: P.amber }]}>
                                    Unassigned — appoint an active faculty member below.
                                  </Text>
                                </View>
                              )}

                              {col.additional_admins.length > 0 ? (
                                <View style={styles.tagRow}>
                                  {col.additional_admins.map((a) => (
                                    <StatusBadge
                                      key={a.appointment_id}
                                      label={`Additional: ${a.name}`}
                                      tone="slate"
                                    />
                                  ))}
                                </View>
                              ) : null}

                              <View style={styles.actionRow}>
                                <TouchableOpacity
                                  activeOpacity={0.82}
                                  style={[styles.actionBtn, styles.actionBtnGoldOutline]}
                                  onPress={() => {
                                    if (isReplacing) {
                                      setReplaceCollegeId(null);
                                    } else {
                                      setReplaceCollegeId(col.college_id);
                                      setReplaceCandidateQuery('');
                                      setReplaceTargetUserId('');
                                      setReplaceReason('');
                                    }
                                  }}
                                >
                                  <Ionicons name="swap-horizontal-outline" size={14} color={P.goldLight} />
                                  <Text style={[styles.actionBtnText, { color: P.goldLight }]}>
                                    {isReplacing
                                      ? 'Close Picker'
                                      : col.primary_admin
                                      ? 'Replace Primary'
                                      : 'Appoint Primary'}
                                  </Text>
                                </TouchableOpacity>

                                {col.primary_admin ? (
                                  <TouchableOpacity
                                    disabled={busyKey === `revoke:${col.primary_admin.user_id}`}
                                    activeOpacity={0.82}
                                    style={[styles.actionBtn, styles.actionBtnDanger, { flex: 0.65 }]}
                                    onPress={() =>
                                      void runAction(`revoke:${col.primary_admin!.user_id}`, async () => {
                                        await founderApi.revokeCollegeAdmin(
                                          col.primary_admin!.user_id,
                                          adminReviewNote.trim() || 'Revoked by platform founder'
                                        );
                                        setBanner({
                                          kind: 'ok',
                                          text: `Revoked College Admin access from ${col.primary_admin!.name}.`,
                                        });
                                        await loadActiveTab();
                                      })
                                    }
                                  >
                                    <Text style={styles.actionBtnText}>Revoke</Text>
                                  </TouchableOpacity>
                                ) : null}
                              </View>

                              {isReplacing ? (
                                <View style={styles.inlineDrawer}>
                                  <Text style={styles.nestedInfoLabel}>
                                    SELECT ACTIVE FACULTY FOR {col.college_name.toUpperCase()}
                                  </Text>
                                  <TextInput
                                    value={replaceCandidateQuery}
                                    onChangeText={setReplaceCandidateQuery}
                                    placeholder="Search active faculty by name or email…"
                                    placeholderTextColor={P.textMuted}
                                    style={styles.input}
                                  />
                                  {replaceCandidates.length > 0 ? (
                                    <View style={{ gap: 6 }}>
                                      {replaceCandidates.slice(0, 5).map((cand) => {
                                        const selected = replaceTargetUserId === cand.id;
                                        return (
                                          <TouchableOpacity
                                            key={cand.id}
                                            activeOpacity={0.8}
                                            onPress={() => setReplaceTargetUserId(cand.id)}
                                            style={[
                                              styles.candidateRow,
                                              selected && styles.candidateRowSelected,
                                            ]}
                                          >
                                            <View style={{ flex: 1 }}>
                                              <Text style={styles.candidateName}>{cand.name}</Text>
                                              <Text style={styles.candidateEmail}>{cand.email}</Text>
                                            </View>
                                            <Ionicons
                                              name={selected ? 'radio-button-on' : 'radio-button-off'}
                                              size={16}
                                              color={selected ? P.goldLight : P.textMuted}
                                            />
                                          </TouchableOpacity>
                                        );
                                      })}
                                    </View>
                                  ) : null}
                                  <TextInput
                                    value={replaceTargetUserId}
                                    onChangeText={setReplaceTargetUserId}
                                    placeholder="Or paste active Faculty User UUID *"
                                    autoCapitalize="none"
                                    placeholderTextColor={P.textMuted}
                                    style={styles.input}
                                  />
                                  <TextInput
                                    value={replaceReason}
                                    onChangeText={setReplaceReason}
                                    placeholder="Appointment / replacement audit reason"
                                    placeholderTextColor={P.textMuted}
                                    style={styles.input}
                                  />
                                  <TouchableOpacity
                                    disabled={busyKey === `appoint:${col.college_id}`}
                                    activeOpacity={0.85}
                                    style={styles.goldPrimaryBtn}
                                    onPress={() => {
                                      if (!replaceTargetUserId.trim()) {
                                        setBanner({
                                          kind: 'error',
                                          text: 'Select or enter an active Faculty User UUID first.',
                                        });
                                        return;
                                      }
                                      void runAction(`appoint:${col.college_id}`, async () => {
                                        await founderApi.appointPrimaryCollegeAdmin(
                                          col.college_id,
                                          replaceTargetUserId.trim(),
                                          replaceReason.trim() || 'Appointed by platform founder'
                                        );
                                        setBanner({
                                          kind: 'ok',
                                          text: `Updated Primary College Administrator for ${col.college_name}.`,
                                        });
                                        setReplaceCollegeId(null);
                                        setReplaceTargetUserId('');
                                        setReplaceReason('');
                                        await loadActiveTab();
                                      });
                                    }}
                                  >
                                    <Text style={styles.goldPrimaryBtnText}>
                                      Confirm Primary Appointment
                                    </Text>
                                  </TouchableOpacity>
                                </View>
                              ) : null}
                            </CommandCard>
                          );
                        })}
                      </View>
                    )}
                  </>
                )}
              </View>
            )}

            {/* ============================================================
                SECTION 6: USERS DIRECTORY
               ============================================================ */}
            {tab === 'users' && (
              <View style={styles.sectionStack}>
                <CommandCard style={styles.toolbarCard}>
                  <View style={[styles.toolbarLayout, isWideCards && styles.toolbarLayoutWide]}>
                    <View style={[styles.toolbarInputCol, { flex: 1 }]}>
                      <Text style={styles.fieldLabel}>Search Cross-College Directory (Debounced 250ms)</Text>
                      <TextInput
                        value={userSearch}
                        onChangeText={setUserSearch}
                        placeholder="Search by full name or email…"
                        autoCapitalize="none"
                        placeholderTextColor={P.textMuted}
                        style={styles.input}
                      />
                    </View>
                    <View style={[styles.toolbarInputCol, { flex: 1 }]}>
                      <Text style={styles.fieldLabel}>Audit Reason (Required for Disable & Restore, Min 3 chars)</Text>
                      <TextInput
                        value={userActionReason}
                        onChangeText={setUserActionReason}
                        placeholder="Document reason recorded in audit log…"
                        placeholderTextColor={P.textMuted}
                        style={styles.input}
                      />
                    </View>
                  </View>

                  <View style={[styles.toolbarLayout, isWideCards && styles.toolbarLayoutWide, { marginTop: 10 }]}>
                    <View style={{ flex: 1 }}>
                      <FilterChipBar
                        label="Role"
                        value={roleFilter}
                        onChange={setRoleFilter}
                        options={[
                          { key: 'all', label: 'All Roles' },
                          { key: 'student', label: 'Student' },
                          { key: 'faculty', label: 'Faculty' },
                          { key: 'college_admin', label: 'College Admin' },
                          { key: 'founder', label: 'Founder' },
                        ]}
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <FilterChipBar
                        label="Account Status"
                        value={userStatusFilter}
                        onChange={setUserStatusFilter}
                        options={[
                          { key: 'all', label: 'All Statuses' },
                          { key: 'active', label: 'Active' },
                          { key: 'pending_id', label: 'Pending ID' },
                          { key: 'disabled', label: 'Disabled' },
                          { key: 'graduated', label: 'Graduated' },
                        ]}
                      />
                    </View>
                  </View>

                  <Text style={styles.subtleHelper}>
                    Automatic graduation transitions run on Backend V1’s scheduled worker (manual graduation trigger is unsupported in V1).
                  </Text>
                </CommandCard>

                {loading && users.length === 0 ? (
                  <LoadingStateCard label="Searching CampusLine user directory…" />
                ) : users.length === 0 ? (
                  <EmptyStateCard
                    icon="people-outline"
                    title="No matching accounts"
                    description="Adjust the search query, role filter, or status filter to locate platform accounts."
                  />
                ) : (
                  <View style={styles.listStack}>
                    {users.map((u) => {
                      const isBusy = busyKey === `usr:${u.id}`;
                      return (
                        <CommandCard key={u.id} style={styles.rowCard}>
                          <View style={styles.rowCardMain}>
                            <View style={styles.userAvatar}>
                              <Text style={styles.userAvatarText}>
                                {(u.name || '?').trim().slice(0, 1).toUpperCase()}
                              </Text>
                            </View>
                            <View style={{ flex: 1, gap: 4 }}>
                              <View style={styles.rowTitleGroup}>
                                <Text style={styles.cardTitle}>{u.name}</Text>
                                <StatusBadge label={u.role} />
                                <StatusBadge label={u.status} />
                              </View>
                              <Text style={styles.cardMeta}>
                                {u.email} · {u.college?.name || 'Platform Level'}
                              </Text>
                              {u.disabled_reason ? (
                                <Text style={styles.disabledReasonText}>
                                  Disabled reason: {u.disabled_reason}
                                </Text>
                              ) : null}
                            </View>

                            {u.status === 'disabled' ? (
                              <TouchableOpacity
                                disabled={isBusy}
                                activeOpacity={0.82}
                                style={[styles.compactActionBtn, styles.compactActionBtnApprove]}
                                onPress={() =>
                                  void runAction(`usr:${u.id}`, async () => {
                                    const reason =
                                      userActionReason.trim().length >= 3
                                        ? userActionReason.trim()
                                        : 'Restored from Founder Console';
                                    await founderApi.restoreUser(u.id, reason);
                                    setBanner({ kind: 'ok', text: `Restored ${u.name}.` });
                                    setUsers((prev) =>
                                      prev.map((x) =>
                                        x.id === u.id
                                          ? { ...x, status: 'active', disabled_reason: null }
                                          : x
                                      )
                                    );
                                  })
                                }
                              >
                                <Text style={styles.compactActionBtnText}>Restore</Text>
                              </TouchableOpacity>
                            ) : u.role !== 'founder' ? (
                              <TouchableOpacity
                                disabled={isBusy}
                                activeOpacity={0.82}
                                style={[styles.compactActionBtn, styles.compactActionBtnDanger]}
                                onPress={() =>
                                  void runAction(`usr:${u.id}`, async () => {
                                    const reason =
                                      userActionReason.trim().length >= 3
                                        ? userActionReason.trim()
                                        : 'Disabled from Founder Console';
                                    await founderApi.disableUser(u.id, reason);
                                    setBanner({ kind: 'ok', text: `Disabled ${u.name}.` });
                                    setUsers((prev) =>
                                      prev.map((x) =>
                                        x.id === u.id
                                          ? { ...x, status: 'disabled', disabled_reason: reason }
                                          : x
                                      )
                                    );
                                  })
                                }
                              >
                                <Text style={styles.compactActionBtnText}>Disable</Text>
                              </TouchableOpacity>
                            ) : null}
                          </View>
                        </CommandCard>
                      );
                    })}
                  </View>
                )}
              </View>
            )}

            {/* ============================================================
                SECTION 7: FOUNDER NOTIFICATIONS
               ============================================================ */}
            {tab === 'notifications' && (
              <View style={styles.sectionStack}>
                <CommandCard style={styles.toolbarCard}>
                  <View style={styles.rowCardMain}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.panelHeading}>
                        Governance Notifications ({notifications.length})
                      </Text>
                      <Text style={styles.panelSubheading}>
                        {summaryCounts.unreadNotifs > 0
                          ? `${summaryCounts.unreadNotifs} unread alert${summaryCounts.unreadNotifs === 1 ? '' : 's'} requiring review.`
                          : 'All founder notifications are up to date.'}
                      </Text>
                    </View>
                    <TouchableOpacity
                      disabled={markingAllRead || summaryCounts.unreadNotifs === 0}
                      activeOpacity={0.82}
                      style={[
                        styles.compactActionBtn,
                        summaryCounts.unreadNotifs > 0
                          ? styles.compactActionBtnGold
                          : styles.compactActionBtnMuted,
                      ]}
                      onPress={async () => {
                        setMarkingAllRead(true);
                        try {
                          await notificationsApi.markAllRead();
                          const nowIso = new Date().toISOString();
                          setNotifications((prev) =>
                            prev.map((n) => (n.read_at ? n : { ...n, read_at: nowIso }))
                          );
                          setSummaryCounts((p) => ({ ...p, unreadNotifs: 0 }));
                          setBanner({ kind: 'ok', text: 'All founder notifications marked as read.' });
                        } catch (e: any) {
                          setBanner({ kind: 'error', text: e?.message || 'Could not mark notifications read.' });
                        } finally {
                          setMarkingAllRead(false);
                        }
                      }}
                    >
                      <Text
                        style={[
                          styles.compactActionBtnText,
                          summaryCounts.unreadNotifs > 0 && { color: P.onGold },
                        ]}
                      >
                        Mark All Read
                      </Text>
                    </TouchableOpacity>
                  </View>
                </CommandCard>

                {loading && notifications.length === 0 ? (
                  <LoadingStateCard label="Loading governance notifications…" />
                ) : notifications.length === 0 ? (
                  <EmptyStateCard
                    icon="notifications-off-outline"
                    title="No Governance Notifications"
                    description="Institution applications, college admin requests, and escalated platform alerts will arrive here in real time."
                    actionLabel="Refresh Alerts"
                    onAction={handleRefreshAll}
                  />
                ) : (
                  <View style={styles.listStack}>
                    {notifications.map((n) => {
                      const unread = !n.read_at;
                      const targetTab = resolveTabFromNotification(n);
                      return (
                        <CommandCard
                          key={n.id}
                          accentTone={unread ? 'gold' : 'default'}
                          style={styles.rowCard}
                        >
                          <View style={styles.rowCardMain}>
                            <View style={{ flex: 1, gap: 5 }}>
                              <View style={styles.rowTitleGroup}>
                                {unread ? <View style={styles.unreadPulseDot} /> : null}
                                <Text style={styles.cardTitle}>{n.title}</Text>
                                <StatusBadge label={n.category} tone={unread ? 'gold' : 'slate'} />
                              </View>
                              <Text style={styles.nestedInfoText}>{n.body}</Text>
                              <Text style={styles.timestampText}>
                                {formatCollegeTime(n.created_at, 'Asia/Kolkata', 'full')}
                              </Text>
                            </View>
                            <View style={{ gap: 8, alignItems: 'flex-end' }}>
                              {targetTab ? (
                                <TouchableOpacity
                                  activeOpacity={0.82}
                                  style={[styles.compactActionBtn, styles.compactActionBtnGold]}
                                  onPress={() => {
                                    if (unread) {
                                      void notificationsApi.markRead(n.id).then((res) => {
                                        setSummaryCounts((p) => ({ ...p, unreadNotifs: res.unread_count }));
                                      }).catch(() => {});
                                    }
                                    switchTab(targetTab);
                                  }}
                                >
                                  <Text style={[styles.compactActionBtnText, { color: P.onGold }]}>
                                    Open
                                  </Text>
                                </TouchableOpacity>
                              ) : null}
                              {unread ? (
                                <TouchableOpacity
                                  disabled={busyKey === `notif:${n.id}`}
                                  activeOpacity={0.82}
                                  style={[styles.compactActionBtn, styles.compactActionBtnMuted]}
                                  onPress={() =>
                                    void runAction(`notif:${n.id}`, async () => {
                                      const res = await notificationsApi.markRead(n.id);
                                      setNotifications((prev) =>
                                        prev.map((x) =>
                                          x.id === n.id
                                            ? { ...x, read_at: new Date().toISOString() }
                                            : x
                                        )
                                      );
                                      setSummaryCounts((p) => ({ ...p, unreadNotifs: res.unread_count }));
                                    })
                                  }
                                >
                                  <Text style={styles.compactActionBtnText}>Mark Read</Text>
                                </TouchableOpacity>
                              ) : null}
                            </View>
                          </View>
                        </CommandCard>
                      );
                    })}
                  </View>
                )}
              </View>
            )}

            {/* ============================================================
                SECTION 8: OPERATIONAL RECOVERY & KILL-SWITCH
               ============================================================ */}
            {tab === 'recovery' && (
              <View style={[styles.cardGrid, isWideCards && styles.cardGridTwoCol]}>
                {/* 8A. Stuck Club Coordinator Reassignment */}
                <CommandCard accentTone="gold" style={[styles.gridCardItem, isWideCards && styles.gridCardItemHalf]}>
                  <View style={styles.cardHeaderRow}>
                    <View style={{ flex: 1, gap: 3 }}>
                      <Text style={styles.panelHeading}>Stuck Club Coordinator Recovery</Text>
                      <Text style={styles.panelSubheading}>
                        Scoped Stage 2B recovery RLS: inserts the replacement active faculty coordinator before soft-removing the stuck role so a club is never left orphaned.
                      </Text>
                    </View>
                    <StatusBadge label="Scoped RLS" tone="gold" icon="key-outline" />
                  </View>

                  <View style={styles.formField}>
                    <Text style={styles.fieldLabel}>Club UUID *</Text>
                    <TextInput
                      value={reassignClubId}
                      onChangeText={setReassignClubId}
                      placeholder="00000000-0000-0000-0000-000000000000"
                      autoCapitalize="none"
                      autoCorrect={false}
                      placeholderTextColor={P.textMuted}
                      style={styles.input}
                    />
                  </View>

                  <View style={styles.formField}>
                    <Text style={styles.fieldLabel}>Replacement Active Faculty User UUID *</Text>
                    <TextInput
                      value={reassignNewFacultyId}
                      onChangeText={setReassignNewFacultyId}
                      placeholder="Active faculty or college_admin UUID in same college"
                      autoCapitalize="none"
                      autoCorrect={false}
                      placeholderTextColor={P.textMuted}
                      style={styles.input}
                    />
                  </View>

                  <View style={styles.formField}>
                    <Text style={styles.fieldLabel}>Existing Coordinator UUID to Remove (Optional)</Text>
                    <TextInput
                      value={reassignRemoveUserId}
                      onChangeText={setReassignRemoveUserId}
                      placeholder="Leave empty to appoint alongside existing coordinator"
                      autoCapitalize="none"
                      autoCorrect={false}
                      placeholderTextColor={P.textMuted}
                      style={styles.input}
                    />
                  </View>

                  <View style={styles.formField}>
                    <Text style={styles.fieldLabel}>Recovery Audit Reason (Min 5 chars) *</Text>
                    <TextInput
                      value={reassignReason}
                      onChangeText={setReassignReason}
                      placeholder="e.g. Former faculty coordinator left institution; dean requested handover"
                      placeholderTextColor={P.textMuted}
                      style={styles.input}
                    />
                  </View>

                  <TouchableOpacity
                    disabled={busyKey === 'rec:reassign'}
                    activeOpacity={0.85}
                    style={styles.goldPrimaryBtn}
                    onPress={() => {
                      if (
                        !reassignClubId.trim() ||
                        !reassignNewFacultyId.trim() ||
                        reassignReason.trim().length < 5
                      ) {
                        setBanner({
                          kind: 'error',
                          text: 'Club UUID, Replacement Faculty UUID, and an audit reason (5+ chars) are required.',
                        });
                        return;
                      }
                      void runAction('rec:reassign', async () => {
                        await founderApi.reassignStuckClubCoordinator(reassignClubId.trim(), {
                          new_faculty_user_id: reassignNewFacultyId.trim(),
                          remove_existing_user_id: reassignRemoveUserId.trim() || null,
                          reason: reassignReason.trim(),
                        });
                        setBanner({
                          kind: 'ok',
                          text: 'Reassigned stuck club coordinator successfully and recorded audit log.',
                        });
                        setReassignClubId('');
                        setReassignNewFacultyId('');
                        setReassignRemoveUserId('');
                        setReassignReason('');
                      });
                    }}
                  >
                    <Ionicons name="construct-outline" size={16} color={P.onGold} />
                    <Text style={styles.goldPrimaryBtnText}>Execute Coordinator Recovery</Text>
                  </TouchableOpacity>
                </CommandCard>

                {/* 8B. College Verification Kill-Switch */}
                <CommandCard accentTone="crimson" style={[styles.gridCardItem, isWideCards && styles.gridCardItemHalf]}>
                  <View style={styles.cardHeaderRow}>
                    <View style={{ flex: 1, gap: 3 }}>
                      <Text style={styles.panelHeading}>College Verification Kill-Switch</Text>
                      <Text style={styles.panelSubheading}>
                        Immediately suspend or resume delegated college-admin verification powers for an institution during security reviews.
                      </Text>
                    </View>
                    <StatusBadge label="Emergency" tone="crimson" icon="warning-outline" />
                  </View>

                  <View style={styles.formField}>
                    <Text style={styles.fieldLabel}>Select Target College</Text>
                    {recoveryColleges.length === 0 ? (
                      <Text style={styles.cardMeta}>No colleges loaded yet. Press Refresh above.</Text>
                    ) : (
                      <View style={styles.collegeWrapGrid}>
                        {recoveryColleges.map((c) => {
                          const selected = killSwitchCollegeId === c.id;
                          return (
                            <TouchableOpacity
                              key={c.id}
                              activeOpacity={0.8}
                              onPress={() => setKillSwitchCollegeId(c.id)}
                              style={[
                                styles.collegeSelectPill,
                                selected && styles.collegeSelectPillActive,
                              ]}
                            >
                              <View
                                style={[
                                  styles.statusMiniDot,
                                  { backgroundColor: c.suspended ? P.crimson : P.emerald },
                                ]}
                              />
                              <Text
                                style={[
                                  styles.collegeSelectText,
                                  selected && { color: P.goldLight },
                                ]}
                              >
                                {c.name}
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    )}
                  </View>

                  <View style={styles.formField}>
                    <Text style={styles.fieldLabel}>Suspension / Resumption Reason</Text>
                    <TextInput
                      value={killSwitchReason}
                      onChangeText={setKillSwitchReason}
                      placeholder="Document reason for suspending or resuming college verification…"
                      placeholderTextColor={P.textMuted}
                      style={styles.input}
                    />
                  </View>

                  <View style={styles.actionRow}>
                    <TouchableOpacity
                      disabled={busyKey === 'rec:suspend' || !killSwitchCollegeId}
                      activeOpacity={0.82}
                      style={[
                        styles.actionBtn,
                        styles.actionBtnDanger,
                        !killSwitchCollegeId && { opacity: 0.45 },
                      ]}
                      onPress={() =>
                        void runAction('rec:suspend', async () => {
                          await founderApi.setCollegeVerificationSuspended(
                            killSwitchCollegeId,
                            true,
                            killSwitchReason.trim() || 'Verification suspended by founder'
                          );
                          setBanner({ kind: 'ok', text: 'College verification suspended.' });
                          await loadActiveTab();
                        })
                      }
                    >
                      <Ionicons name="pause-circle-outline" size={15} color="#FFF" />
                      <Text style={styles.actionBtnText}>Suspend Verification</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      disabled={busyKey === 'rec:resume' || !killSwitchCollegeId}
                      activeOpacity={0.82}
                      style={[
                        styles.actionBtn,
                        styles.actionBtnApprove,
                        !killSwitchCollegeId && { opacity: 0.45 },
                      ]}
                      onPress={() =>
                        void runAction('rec:resume', async () => {
                          await founderApi.setCollegeVerificationSuspended(
                            killSwitchCollegeId,
                            false,
                            killSwitchReason.trim() || 'Verification resumed by founder'
                          );
                          setBanner({ kind: 'ok', text: 'College verification resumed.' });
                          await loadActiveTab();
                        })
                      }
                    >
                      <Ionicons name="play-circle-outline" size={15} color="#FFF" />
                      <Text style={styles.actionBtnText}>Resume Verification</Text>
                    </TouchableOpacity>
                  </View>
                </CommandCard>
              </View>
            )}

            {/* ============================================================
                SECTION 9: AUDIT LOG & ID FILE ACCESS TRAIL
               ============================================================ */}
            {tab === 'audit' && (
              <View style={styles.sectionStack}>
                <CommandCard style={styles.toolbarCard}>
                  <View style={[styles.toolbarLayout, isWideCards && styles.toolbarLayoutWide]}>
                    <View style={{ flex: 1 }}>
                      <FilterChipBar
                        label="Log Stream"
                        value={auditView}
                        onChange={setAuditView}
                        options={[
                          {
                            key: 'all',
                            label: 'Combined',
                            count: audit
                              ? audit.audit_logs.length + audit.id_file_access_logs.length
                              : undefined,
                          },
                          {
                            key: 'id_access',
                            label: 'Private ID Access',
                            count: audit ? audit.id_file_access_logs.length : undefined,
                          },
                          {
                            key: 'audit',
                            label: 'Platform Audit Trail',
                            count: audit ? audit.audit_logs.length : undefined,
                          },
                        ]}
                      />
                    </View>
                    <View>
                      <FilterChipBar
                        label="Row Limit"
                        value={String(auditLimit) as '50' | '100' | '200'}
                        onChange={(v) => setAuditLimit(Number(v) as 50 | 100 | 200)}
                        options={[
                          { key: '50', label: '50' },
                          { key: '100', label: '100' },
                          { key: '200', label: '200' },
                        ]}
                      />
                    </View>
                  </View>
                </CommandCard>

                {loading && !audit ? (
                  <LoadingStateCard label="Loading immutable governance & ID access logs…" />
                ) : !audit ||
                  (audit.id_file_access_logs.length === 0 && audit.audit_logs.length === 0) ? (
                  <EmptyStateCard
                    icon="document-text-outline"
                    title="No Audit Records Yet"
                    description="Every Founder decision, encrypted ID file view, domain update, and recovery action is recorded here."
                    actionLabel="Refresh Logs"
                    onAction={handleRefreshAll}
                  />
                ) : (
                  <View style={styles.sectionStack}>
                    {(auditView === 'all' || auditView === 'id_access') && (
                      <View style={styles.listStack}>
                        <Text style={styles.panelHeading}>
                          Private ID File Access Trail ({audit.id_file_access_logs.length})
                        </Text>
                        {audit.id_file_access_logs.length === 0 ? (
                          <Text style={styles.cardMeta}>No encrypted ID file access entries recorded.</Text>
                        ) : (
                          audit.id_file_access_logs.map((l) => (
                            <CommandCard key={l.id} accentTone="gold" style={styles.auditRowCard}>
                              <View style={styles.rowCardMain}>
                                <View style={{ flex: 1, gap: 4 }}>
                                  <View style={styles.rowTitleGroup}>
                                    <StatusBadge label="ID FILE VIEWED" tone="gold" icon="eye-outline" />
                                    <Text style={styles.auditActionText}>
                                      Viewer {l.viewer_user_id.slice(0, 8)} → File {l.file_id.slice(0, 8)}
                                    </Text>
                                  </View>
                                  <Text style={styles.nestedInfoText}>{l.reason}</Text>
                                </View>
                                <View style={styles.auditRightMeta}>
                                  <Text style={styles.auditIpText}>IP: {l.ip_address || '—'}</Text>
                                  <Text style={styles.timestampText}>
                                    {formatCollegeTime(l.created_at, 'Asia/Kolkata', 'full')}
                                  </Text>
                                </View>
                              </View>
                            </CommandCard>
                          ))
                        )}
                      </View>
                    )}

                    {(auditView === 'all' || auditView === 'audit') && (
                      <View style={styles.listStack}>
                        <Text style={[styles.panelHeading, auditView === 'all' && { marginTop: 8 }]}>
                          Platform Governance Audit Trail ({audit.audit_logs.length})
                        </Text>
                        {audit.audit_logs.length === 0 ? (
                          <Text style={styles.cardMeta}>No audit entries recorded.</Text>
                        ) : (
                          audit.audit_logs.map((a) => (
                            <CommandCard key={a.id} style={styles.auditRowCard}>
                              <View style={styles.rowCardMain}>
                                <View style={{ flex: 1, gap: 4 }}>
                                  <View style={styles.rowTitleGroup}>
                                    <StatusBadge label={a.action} tone="sky" />
                                    <Text style={styles.auditEntityText}>
                                      {a.entity_type}
                                      {a.entity_id ? ` · ${String(a.entity_id).slice(0, 8)}` : ''}
                                    </Text>
                                  </View>
                                  <Text style={styles.cardMeta}>
                                    Actor: {a.actor_user_id ? a.actor_user_id.slice(0, 8) : 'system'}
                                    {a.metadata && Object.keys(a.metadata).length > 0
                                      ? ` · ${Object.entries(a.metadata)
                                          .slice(0, 3)
                                          .map(([k, val]) => `${k}=${String(val)}`)
                                          .join(', ')}`
                                      : ''}
                                  </Text>
                                </View>
                                <Text style={styles.timestampText}>
                                  {formatCollegeTime(a.created_at, 'Asia/Kolkata', 'full')}
                                </Text>
                              </View>
                            </CommandCard>
                          ))
                        )}
                      </View>
                    )}
                  </View>
                )}
              </View>
            )}
          </ScrollView>
        </View>
      </View>
    </View>
  );
};

const WEB_STICKY_HEADER =
  Platform.OS === 'web'
    ? ({
        backdropFilter: 'blur(20px) saturate(140%)',
        WebkitBackdropFilter: 'blur(20px) saturate(140%)',
      } as any)
    : null;

const styles = StyleSheet.create({
  root: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    backgroundColor: P.bgBase,
  },
  shell: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    flexDirection: 'column',
  },
  shellDesktop: {
    flexDirection: 'row',
  },
  sidebar: {
    width: 256,
    minHeight: 0,
    flexShrink: 0,
    backgroundColor: P.sidebarBg,
    borderRightWidth: 1,
    borderRightColor: P.border,
    paddingTop: 22,
    paddingBottom: 18,
    ...WEB_STICKY_HEADER,
  },
  brandBlock: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 18,
    paddingBottom: 18,
    borderBottomWidth: 1,
    borderBottomColor: P.borderSubtle,
  },
  brandMonogram: {
    width: 38,
    height: 38,
    borderRadius: 11,
    backgroundColor: P.goldSoft,
    borderWidth: 1,
    borderColor: P.borderGold,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandEyebrow: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1.6,
    color: P.gold,
  },
  brandTitle: {
    fontSize: 15.5,
    fontWeight: '800',
    color: P.text,
    marginTop: 1,
  },
  sidebarNavScroll: {
    paddingVertical: 14,
    paddingHorizontal: 12,
    gap: 18,
  },
  navGroup: {
    gap: 4,
  },
  navGroupLabel: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1.2,
    textTransform: 'uppercase',
    color: P.textMuted,
    paddingHorizontal: 10,
    marginBottom: 4,
  },
  sidebarNavItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 42,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: 'transparent',
    position: 'relative',
  },
  sidebarNavItemActive: {
    backgroundColor: P.goldSoft,
    borderColor: P.borderGold,
  },
  sidebarActiveBar: {
    position: 'absolute',
    left: 0,
    top: 8,
    bottom: 8,
    width: 3,
    borderRadius: 99,
    backgroundColor: P.gold,
  },
  sidebarNavLabel: {
    flex: 1,
    fontSize: 13.5,
    fontWeight: '600',
    color: P.textSecondary,
  },
  sidebarNavLabelActive: {
    color: P.text,
    fontWeight: '800',
  },
  navBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: 'rgba(217, 167, 74, 0.22)',
    borderWidth: 1,
    borderColor: P.borderGold,
  },
  navBadgeActive: {
    backgroundColor: P.gold,
    borderColor: P.gold,
  },
  navBadgeDanger: {
    backgroundColor: P.crimsonSoft,
    borderColor: P.crimsonBorder,
  },
  navBadgeText: {
    fontSize: 10.5,
    fontWeight: '800',
    color: P.goldLight,
  },
  navBadgeTextActive: {
    color: P.onGold,
  },
  navBadgeTextDanger: {
    color: P.crimson,
  },
  sidebarFooter: {
    marginTop: 8,
    paddingTop: 14,
    paddingHorizontal: 14,
    borderTopWidth: 1,
    borderTopColor: P.borderSubtle,
    gap: 10,
  },
  founderProfileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  founderAvatar: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: P.goldSoftStrong,
    borderWidth: 1,
    borderColor: P.borderGold,
    alignItems: 'center',
    justifyContent: 'center',
  },
  founderAvatarText: {
    fontSize: 14,
    fontWeight: '800',
    color: P.goldLight,
  },
  founderName: {
    fontSize: 13,
    fontWeight: '800',
    color: P.text,
  },
  founderEmail: {
    fontSize: 11,
    color: P.textMuted,
  },
  sidebarSignOutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    minHeight: 38,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: P.crimsonBorder,
    backgroundColor: P.crimsonSoft,
  },
  sidebarSignOutText: {
    fontSize: 12.5,
    fontWeight: '800',
    color: '#FCA5A5',
  },
  mainColumn: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
  },
  mainScroll: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
  },
  topHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexShrink: 0,
    gap: 14,
    paddingHorizontal: 28,
    paddingTop: 22,
    paddingBottom: 16,
    backgroundColor: P.headerBg,
    borderBottomWidth: 1,
    borderBottomColor: P.border,
    ...WEB_STICKY_HEADER,
  },
  topHeaderCompact: {
    paddingHorizontal: 14,
    paddingTop: Platform.OS === 'web' ? 12 : 48,
    paddingBottom: 10,
  },
  headerBreadcrumbRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  headerEyebrow: {
    fontSize: 10.5,
    fontWeight: '800',
    letterSpacing: 1.3,
    color: P.gold,
  },
  compactBrandTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: P.goldSoft,
    borderWidth: 1,
    borderColor: P.borderGold,
    alignSelf: 'flex-start',
    marginBottom: 2,
  },
  compactBrandTagText: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1.1,
    color: P.goldLight,
  },
  headerTitle: {
    fontSize: 22,
    fontWeight: '800',
    color: P.text,
    letterSpacing: -0.3,
  },
  headerTitleCompact: {
    fontSize: 19,
  },
  headerSubtitle: {
    fontSize: 12.5,
    color: P.textMuted,
    lineHeight: 18,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 12,
    minWidth: 42,
    minHeight: 42,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: P.border,
    backgroundColor: P.surface,
  },
  headerBtnActive: {
    borderColor: P.borderGold,
    backgroundColor: P.goldSoft,
  },
  headerBtnDanger: {
    borderColor: P.crimsonBorder,
    backgroundColor: P.crimsonSoft,
  },
  headerBtnText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: P.textSecondary,
  },
  headerUnreadDot: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 5,
    backgroundColor: P.gold,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerUnreadText: {
    fontSize: 10,
    fontWeight: '900',
    color: P.onGold,
  },
  compactNavContainer: {
    flexShrink: 0,
    backgroundColor: 'rgba(8, 13, 27, 0.78)',
    borderBottomWidth: 1,
    borderBottomColor: P.borderSubtle,
  },
  compactNavRow: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 8,
    alignItems: 'center',
  },
  compactNavPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 13,
    paddingVertical: 9,
    minHeight: 40,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: P.border,
    backgroundColor: P.surfaceNested,
  },
  compactNavPillActive: {
    backgroundColor: P.goldSoftStrong,
    borderColor: P.borderGold,
  },
  compactNavText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: P.textSecondary,
  },
  compactNavTextActive: {
    color: P.goldLight,
    fontWeight: '800',
  },
  contentScroll: {
    padding: 16,
    paddingBottom: 72,
    gap: 16,
    maxWidth: 1220,
    width: '100%',
    alignSelf: 'center',
  },
  contentScrollMobile: {
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 128,
    gap: 14,
  },
  contentScrollDesktop: {
    paddingHorizontal: 28,
    paddingTop: 22,
    paddingBottom: 72,
    gap: 18,
  },
  metricsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  metricsGridMobile: {
    gap: 10,
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  bannerError: {
    backgroundColor: P.crimsonSoft,
    borderColor: P.crimsonBorder,
  },
  bannerOk: {
    backgroundColor: P.emeraldSoft,
    borderColor: P.emeraldBorder,
  },
  bannerText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '700',
    lineHeight: 18,
  },
  bannerClose: {
    padding: 4,
  },
  sectionStack: {
    gap: 14,
  },
  sectionSubHeader: {
    gap: 3,
    marginTop: 6,
  },
  toolbarCard: {
    padding: 15,
  },
  toolbarLayout: {
    gap: 12,
  },
  toolbarLayoutWide: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 16,
  },
  toolbarInputCol: {
    gap: 6,
  },
  fieldLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: P.textMuted,
  },
  input: {
    borderWidth: 1,
    borderColor: P.border,
    backgroundColor: P.surfaceNested,
    color: P.text,
    borderRadius: 11,
    paddingHorizontal: 13,
    paddingVertical: 10,
    minHeight: 42,
    fontSize: 13.5,
  },
  subtleHelper: {
    fontSize: 11.5,
    color: P.textMuted,
    marginTop: 10,
    lineHeight: 17,
  },
  cardGrid: {
    gap: 14,
  },
  cardGridTwoCol: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
  },
  gridCardItem: {
    gap: 12,
  },
  gridCardItemHalf: {
    width: '49%',
    flexGrow: 1,
    minWidth: 340,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
  },
  cardTitle: {
    fontSize: 15.5,
    fontWeight: '800',
    color: P.text,
  },
  cardMeta: {
    fontSize: 12,
    color: P.textMuted,
    lineHeight: 17,
  },
  panelHeading: {
    fontSize: 16,
    fontWeight: '800',
    color: P.text,
  },
  panelSubheading: {
    fontSize: 12.5,
    color: P.textMuted,
    lineHeight: 18,
  },
  tagRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  nestedInfoBox: {
    backgroundColor: P.surfaceNested,
    borderWidth: 1,
    borderColor: P.borderSubtle,
    borderRadius: 12,
    padding: 12,
    gap: 3,
  },
  nestedInfoLabel: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.9,
    color: P.textMuted,
    marginBottom: 2,
  },
  nestedInfoStrong: {
    fontSize: 13.5,
    fontWeight: '800',
    color: P.text,
  },
  nestedInfoText: {
    fontSize: 12.5,
    color: P.textSecondary,
    lineHeight: 18,
  },
  nestedInfoSub: {
    fontSize: 11.5,
    color: P.textMuted,
    marginTop: 2,
  },
  snapshotBox: {
    backgroundColor: 'rgba(217, 167, 74, 0.08)',
    borderWidth: 1,
    borderColor: P.borderGold,
    borderRadius: 12,
    padding: 12,
    gap: 6,
  },
  snapshotHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  snapshotLabel: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.8,
    color: P.goldLight,
  },
  snapshotBody: {
    fontSize: 13.5,
    color: P.text,
    lineHeight: 20,
    fontStyle: 'italic',
  },
  idPreviewRow: {
    flexDirection: 'row',
    gap: 10,
  },
  idPreviewBox: {
    flex: 1,
    gap: 5,
  },
  previewCaption: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.8,
    color: P.textMuted,
  },
  idPreview: {
    width: '100%',
    height: 164,
    borderRadius: 12,
    backgroundColor: '#070C1B',
    borderWidth: 1,
    borderColor: P.borderGold,
  },
  timestampText: {
    fontSize: 11,
    color: P.textMuted,
  },
  actionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 2,
  },
  actionBtn: {
    flex: 1,
    minWidth: 96,
    minHeight: 42,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 11,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  actionBtnApprove: {
    backgroundColor: P.emeraldSolid,
  },
  actionBtnWarn: {
    backgroundColor: P.amberSolid,
  },
  actionBtnDanger: {
    backgroundColor: P.crimsonSolid,
  },
  actionBtnMuted: {
    backgroundColor: '#475569',
  },
  actionBtnGoldOutline: {
    backgroundColor: P.goldSoft,
    borderWidth: 1,
    borderColor: P.borderGold,
  },
  actionBtnText: {
    color: '#FFFFFF',
    fontSize: 12.5,
    fontWeight: '800',
  },
  goldPrimaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 44,
    borderRadius: 11,
    backgroundColor: P.gold,
    paddingHorizontal: 16,
    marginTop: 4,
  },
  goldPrimaryBtnText: {
    fontSize: 13.5,
    fontWeight: '900',
    color: P.onGold,
  },
  splitLayout: {
    gap: 14,
  },
  splitLayoutWide: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 18,
  },
  formPanel: {
    gap: 12,
  },
  formField: {
    gap: 6,
  },
  inlineInputs: {
    flexDirection: 'row',
    gap: 10,
  },
  listStack: {
    gap: 10,
  },
  rowCard: {
    padding: 15,
  },
  rowCardMain: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flexWrap: 'wrap',
  },
  rowTitleGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  goldMonoText: {
    fontSize: 13,
    fontWeight: '800',
    color: P.goldLight,
  },
  compactActionBtn: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    minHeight: 38,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  compactActionBtnApprove: {
    backgroundColor: P.emeraldSolid,
  },
  compactActionBtnDanger: {
    backgroundColor: P.crimsonSolid,
  },
  compactActionBtnMuted: {
    backgroundColor: 'rgba(148, 163, 184, 0.22)',
    borderWidth: 1,
    borderColor: P.border,
  },
  compactActionBtnGold: {
    backgroundColor: P.gold,
  },
  compactActionBtnText: {
    fontSize: 12,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  docList: {
    gap: 6,
  },
  docRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 44,
    borderRadius: 11,
    backgroundColor: P.surfaceNested,
    borderWidth: 1,
    borderColor: P.border,
  },
  docName: {
    fontSize: 12.5,
    fontWeight: '700',
    color: P.text,
  },
  docMeta: {
    fontSize: 11,
    color: P.textMuted,
  },
  inlineDrawer: {
    marginTop: 4,
    padding: 12,
    borderRadius: 12,
    backgroundColor: P.surfaceNested,
    borderWidth: 1,
    borderColor: P.borderGold,
    gap: 8,
  },
  candidateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: P.borderSubtle,
    backgroundColor: P.surface,
  },
  candidateRowSelected: {
    borderColor: P.borderGold,
    backgroundColor: P.goldSoft,
  },
  candidateName: {
    fontSize: 12.5,
    fontWeight: '800',
    color: P.text,
  },
  candidateEmail: {
    fontSize: 11,
    color: P.textMuted,
  },
  userAvatar: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: P.surfaceNested,
    borderWidth: 1,
    borderColor: P.borderGold,
    alignItems: 'center',
    justifyContent: 'center',
  },
  userAvatarText: {
    fontSize: 15,
    fontWeight: '800',
    color: P.goldLight,
  },
  disabledReasonText: {
    fontSize: 11.5,
    color: '#FCA5A5',
    fontWeight: '600',
  },
  unreadPulseDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: P.gold,
  },
  collegeWrapGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  collegeSelectPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 12,
    paddingVertical: 9,
    minHeight: 38,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: P.border,
    backgroundColor: P.surfaceNested,
  },
  collegeSelectPillActive: {
    borderColor: P.borderGold,
    backgroundColor: P.goldSoftStrong,
  },
  statusMiniDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  collegeSelectText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: P.textSecondary,
  },
  auditRowCard: {
    paddingHorizontal: 15,
    paddingVertical: 13,
  },
  auditActionText: {
    fontSize: 13,
    fontWeight: '800',
    color: P.text,
  },
  auditEntityText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: P.textSecondary,
  },
  auditRightMeta: {
    alignItems: 'flex-end',
    gap: 2,
  },
  auditIpText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: P.goldLight,
  },
});
