import { apiRequest } from '@/api/client';

export interface NotificationItem {
  id: string;
  category: string;
  title: string;
  body: string;
  data?: Record<string, unknown> | null;
  read_at: string | null;
  created_at: string;
}

export type FounderTab =
  | 'ID Queue'
  | 'Institutions'
  | 'Reports'
  | 'Domains'
  | 'College Admins'
  | 'Users'
  | 'Notifications'
  | 'Recovery'
  | 'Audit Log';

export interface NotificationTarget {
  pathname: string;
  params?: Record<string, string>;
  label: string;
  checkEndpoint?: string;
  founderTab?: FounderTab;
  highlightId?: string;
  missingMessage?: string;
}

function asId(val: unknown): string | null {
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
}

/**
 * Resolve a notification to its most specific CampusLine destination using its
 * actual backend category and `data` entity IDs. Never fabricates IDs.
 */
export function resolveNotificationTarget(
  note: NotificationItem,
  userRole?: string | null
): NotificationTarget | null {
  const d = note.data && typeof note.data === 'object' ? note.data : {};
  const category = (note.category || '').toLowerCase();
  const isFaculty = userRole === 'faculty' || userRole === 'college_admin';
  const isFounder = userRole === 'founder';

  const eventId = asId(d.event_id);
  const clubId = asId(d.club_id);
  const forumId = asId(d.forum_id);
  const festId = asId(d.fest_id);
  const registrationId = asId(d.registration_id);
  const purchaseId = asId(d.purchase_id);
  const reportId = asId(d.report_id);
  const idVerificationId = asId(d.id_verification_id);
  const requestId = asId(d.request_id);
  const statusStr = typeof d.status === 'string' ? d.status.toLowerCase() : '';

  // Founder dashboard destinations
  if (isFounder || category === 'id_review' || category === 'account_report' || category === 'message_report' || category === 'college_admin_request' || category === 'institution_application') {
    if (category === 'institution_application') {
      const applicationId = asId(d.application_id);
      return {
        pathname: '/founder',
        params: { tab: 'Institutions', ...(applicationId ? { requestId: applicationId } : {}) },
        label: 'Review Institution Application',
        founderTab: 'Institutions',
        highlightId: applicationId || undefined,
      };
    }
    if (category === 'id_review') {
      return {
        pathname: '/founder',
        params: { tab: 'ID Queue', ...(idVerificationId ? { id: idVerificationId } : {}) },
        label: 'Open ID Queue',
        founderTab: 'ID Queue',
        highlightId: idVerificationId || undefined,
      };
    }
    if (category === 'account_report' || category === 'message_report') {
      return {
        pathname: '/founder',
        params: { tab: 'Reports', ...(reportId ? { reportId } : {}) },
        label: 'Open Report',
        founderTab: 'Reports',
        highlightId: reportId || undefined,
      };
    }
    if (category === 'college_admin_request') {
      return {
        pathname: '/founder',
        params: { tab: 'College Admins', ...(requestId ? { requestId } : {}) },
        label: 'Open College Admin Request',
        founderTab: 'College Admins',
        highlightId: requestId || undefined,
      };
    }
  }

  // Direct messaging notifications
  if (category === 'dm_request' || category === 'dm_message') {
    return {
      pathname: '/(student)/messages',
      label: category === 'dm_request' ? 'View Message Request' : 'Open Conversation',
    };
  }

  // Event & fest registration / payment notifications
  if (category === 'event_booking') {
    if (festId || purchaseId) {
      return {
        pathname: '/(student)/fests',
        label: 'Open Fest Passes',
      };
    }
    if (eventId) {
      return {
        pathname: '/(student)/event/[eventId]',
        params: { eventId },
        label: 'Open Event',
        checkEndpoint: `/events/${encodeURIComponent(eventId)}`,
        missingMessage: 'This event is no longer available or has been removed.',
      };
    }
    if (registrationId) {
      return {
        pathname: '/(student)/wallet',
        label: 'Open Ticket Wallet',
      };
    }
  }

  if (category === 'event_waitlist' || category === 'event_reminder') {
    if (eventId) {
      return {
        pathname: '/(student)/event/[eventId]',
        params: { eventId },
        label: 'Open Event',
        checkEndpoint: `/events/${encodeURIComponent(eventId)}`,
        missingMessage: 'This event is no longer available or has been removed.',
      };
    }
    return { pathname: '/(student)/events', label: 'Open Events' };
  }

  // Club notifications
  if (category === 'club_application') {
    if (clubId) {
      return {
        pathname: '/(student)/club/[clubId]',
        params: { clubId },
        label: 'Open Club',
        checkEndpoint: `/clubs/${encodeURIComponent(clubId)}`,
        missingMessage: 'This club is no longer available.',
      };
    }
    return { pathname: '/(student)/my-applications', label: 'Open My Applications' };
  }

  if (category === 'club_recovery' || category === 'club_handover') {
    if (clubId) {
      return {
        pathname: '/(manage)/manage-club/[clubId]',
        params: { clubId },
        label: 'Manage Club',
        checkEndpoint: `/clubs/${encodeURIComponent(clubId)}`,
        missingMessage: 'This club is unavailable or you no longer have access.',
      };
    }
    return { pathname: '/(manage)/manage-clubs', label: 'Manage Clubs' };
  }

  if (category === 'club_role_invite') {
    if (!isFaculty && (!statusStr || statusStr === 'pending')) {
      return { pathname: '/(student)/my-memberships', label: 'View Invitation' };
    }
    if (clubId) {
      return isFaculty
        ? {
            pathname: '/(manage)/manage-club/[clubId]',
            params: { clubId },
            label: 'Manage Club',
            checkEndpoint: `/clubs/${encodeURIComponent(clubId)}`,
            missingMessage: 'This club is unavailable or you no longer have access.',
          }
        : {
            pathname: '/(student)/club/[clubId]',
            params: { clubId },
            label: 'Open Club',
            checkEndpoint: `/clubs/${encodeURIComponent(clubId)}`,
            missingMessage: 'This club is no longer available.',
          };
    }
    return {
      pathname: isFaculty ? '/(manage)/manage-clubs' : '/(student)/my-memberships',
      label: isFaculty ? 'Manage Clubs' : 'My Memberships',
    };
  }

  // Organizing team & forum notifications
  if (category === 'team_invite') {
    if (forumId) {
      return {
        pathname: '/(student)/chat/[forumId]',
        params: { forumId },
        label: 'Open Team Forum',
        checkEndpoint: `/forums/${encodeURIComponent(forumId)}/messages`,
        missingMessage: 'This forum is unavailable or your access was removed.',
      };
    }
    if (!isFaculty && (!statusStr || statusStr === 'pending')) {
      return { pathname: '/(student)/my-memberships', label: 'View Team Invitation' };
    }
    if (clubId) {
      return {
        pathname: '/(student)/forums/[clubId]',
        params: { clubId },
        label: 'Open Club Forums',
        checkEndpoint: `/clubs/${encodeURIComponent(clubId)}`,
        missingMessage: 'This club forum is no longer accessible.',
      };
    }
    return { pathname: '/(student)/my-memberships', label: 'My Memberships' };
  }

  if (category === 'forum' || category === 'forum_mention' || category === 'forum_invite') {
    if (forumId) {
      return {
        pathname: '/(student)/chat/[forumId]',
        params: { forumId },
        label: 'Open Forum',
        checkEndpoint: `/forums/${encodeURIComponent(forumId)}/messages`,
        missingMessage: 'This forum is unavailable or your access was removed.',
      };
    }
    if (clubId) {
      return {
        pathname: '/(student)/forums/[clubId]',
        params: { clubId },
        label: 'Open Club Forums',
        checkEndpoint: `/clubs/${encodeURIComponent(clubId)}`,
        missingMessage: 'This club forum is no longer accessible.',
      };
    }
  }

  // Verification & college admin decisions
  if (category === 'id_decision') {
    return { pathname: '/status', label: 'View Verification Status' };
  }
  if (category === 'college_admin_decision') {
    return { pathname: '/college-admin', label: 'Open College Admin' };
  }

  // Generic entity fallbacks if payload contains IDs with a custom category
  if (forumId) {
    return {
      pathname: '/(student)/chat/[forumId]',
      params: { forumId },
      label: 'Open Forum',
      checkEndpoint: `/forums/${encodeURIComponent(forumId)}/messages`,
      missingMessage: 'This forum is unavailable or your access was removed.',
    };
  }
  if (eventId) {
    return {
      pathname: '/(student)/event/[eventId]',
      params: { eventId },
      label: 'Open Event',
      checkEndpoint: `/events/${encodeURIComponent(eventId)}`,
      missingMessage: 'This event is no longer available.',
    };
  }
  if (clubId) {
    return {
      pathname: isFaculty ? '/(manage)/manage-club/[clubId]' : '/(student)/club/[clubId]',
      params: { clubId },
      label: isFaculty ? 'Manage Club' : 'Open Club',
      checkEndpoint: `/clubs/${encodeURIComponent(clubId)}`,
      missingMessage: 'This club is no longer available.',
    };
  }

  return null;
}

/**
 * Lightweight pre-flight check so deleted or inaccessible destinations show an inline
 * message instead of navigating into a broken screen.
 */
export async function verifyNotificationTargetAccessible(
  target: NotificationTarget,
  accessToken: string | null
): Promise<{ ok: boolean; reason?: string }> {
  if (!target.checkEndpoint || !accessToken) return { ok: true };
  try {
    await apiRequest(target.checkEndpoint, { token: accessToken });
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.toLowerCase().includes('not found') || msg.toLowerCase().includes('404')) {
      return { ok: false, reason: target.missingMessage || 'That item has been deleted or is no longer available.' };
    }
    if (msg.toLowerCase().includes('denied') || msg.toLowerCase().includes('forbidden') || msg.toLowerCase().includes('403')) {
      return { ok: false, reason: target.missingMessage || 'You no longer have permission to view that item.' };
    }
    // Fail open on transient network hiccups so real navigation isn't blocked.
    return { ok: true };
  }
}
