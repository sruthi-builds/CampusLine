import { ApiError, apiRequest, buildQuery } from '../http';
import type {
  BlockedUserOut,
  DirectoryUserOut,
  DmMessageOut,
  DmRequestOut,
  DmSearchUserOut,
  DmThreadOut,
  ForumMemberOut,
  ForumMessageOut,
  ForumOut,
} from '../types';

export const forumsDmApi = {
  // ---------------- Forums ----------------
  listForums: (clubId?: string | null) =>
    apiRequest<ForumOut[]>(`/forums${buildQuery({ club_id: clubId || undefined })}`),

  createForum: (payload: {
    club_id: string;
    name: string;
    description?: string;
    visibility: 'public' | 'private_visible' | 'private_hidden';
    posting_policy: 'everyone' | 'admins_only';
  }) =>
    apiRequest<ForumOut>('/forums', { method: 'POST', body: payload }),

  joinOpenForum: (forumId: string) =>
    apiRequest(`/forums/${encodeURIComponent(forumId)}/join`, { method: 'POST' }),

  leaveOpenForum: (forumId: string) =>
    apiRequest(`/forums/${encodeURIComponent(forumId)}/leave`, { method: 'POST' }),

  markForumRead: (forumId: string) =>
    apiRequest(`/forums/${encodeURIComponent(forumId)}/read`, { method: 'POST' }),

  listForumMessages: (forumId: string) =>
    apiRequest<ForumMessageOut[]>(`/forums/${encodeURIComponent(forumId)}/messages`),

  postForumMessage: (forumId: string, body: string, clientMsgId?: string) =>
    apiRequest<ForumMessageOut>(`/forums/${encodeURIComponent(forumId)}/messages`, {
      method: 'POST',
      body: {
        body,
        ...(clientMsgId ? { client_msg_id: clientMsgId } : {}),
      },
    }),

  listForumMembers: (forumId: string) =>
    apiRequest<ForumMemberOut[]>(`/forums/${encodeURIComponent(forumId)}/members`),

  removeForumMember: (forumId: string, userId: string) =>
    apiRequest(`/forums/${encodeURIComponent(forumId)}/members/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
    }),

  /** Targeted user invitation (replaces deprecated 410 shareable invite links). */
  sendForumInvitation: (
    forumId: string,
    payload: { target_user_id: string; ttl_hours?: number; vertical_id?: string | null }
  ) =>
    apiRequest(`/forums/${encodeURIComponent(forumId)}/invitations`, {
      method: 'POST',
      body: {
        target_user_id: payload.target_user_id,
        ttl_hours: payload.ttl_hours ?? 72,
        ...(payload.vertical_id ? { vertical_id: payload.vertical_id } : {}),
      },
    }),

  listMyForumInvitations: () =>
    apiRequest<any[]>('/forums/my/invitations'),

  respondForumInvitation: (inviteId: string, decision: 'accepted' | 'declined') =>
    apiRequest(`/forums/invitations/${encodeURIComponent(inviteId)}/respond`, {
      method: 'POST',
      body: { decision },
    }),

  listForumModerators: (forumId: string) =>
    apiRequest<any[]>(`/forums/${encodeURIComponent(forumId)}/moderators`),

  grantForumModerator: (forumId: string, userId: string, reason = '') =>
    apiRequest(`/forums/${encodeURIComponent(forumId)}/moderators`, {
      method: 'POST',
      body: { user_id: userId, reason },
    }),

  /**
   * BL-03 workaround: Backend V1 commits moderator revocation before a post-commit RLS
   * notification write that can trigger HTTP 500 on PostgreSQL. If 500 is returned, we
   * re-fetch the moderator list to confirm whether the revoke actually succeeded.
   */
  revokeForumModerator: async (forumId: string, userId: string): Promise<{ revoked: boolean }> => {
    try {
      await apiRequest(`/forums/${encodeURIComponent(forumId)}/moderators/${encodeURIComponent(userId)}`, {
        method: 'DELETE',
      });
      return { revoked: true };
    } catch (err) {
      if (err instanceof ApiError && err.status >= 500) {
        const remaining = await forumsDmApi.listForumModerators(forumId);
        const stillPresent = remaining.some((m: any) => (m.user_id || m.id) === userId);
        if (!stillPresent) return { revoked: true };
      }
      throw err;
    }
  },

  listFacultyCoordinationForums: () =>
    apiRequest<any[]>('/forums/my/faculty-coordination'),

  getCollegeFacultyForum: () =>
    apiRequest<any>('/forums/college-faculty'),

  provisionClubCommunityForums: (clubId: string) =>
    apiRequest(`/clubs/${encodeURIComponent(clubId)}/forums/provision-community`, {
      method: 'POST',
    }),

  // ---------------- Consent-Based Direct Messages ----------------
  searchDmUsers: (q: string, signal?: AbortSignal) =>
    apiRequest<DmSearchUserOut[]>(`/dm/search${buildQuery({ q: q.trim() || undefined })}`, { signal }),

  sendDmRequest: (recipientUserId: string, initialMessage?: string | null) =>
    apiRequest<DmRequestOut>('/dm/requests', {
      method: 'POST',
      body: {
        recipient_user_id: recipientUserId,
        initial_message: initialMessage?.trim() || null,
      },
    }),

  listDmRequests: (direction: 'incoming' | 'outgoing' | 'all' = 'all') =>
    apiRequest<DmRequestOut[]>(`/dm/requests${buildQuery({ direction })}`),

  respondDmRequest: (requestId: string, decision: 'accepted' | 'rejected') =>
    apiRequest(`/dm/requests/${encodeURIComponent(requestId)}/respond`, {
      method: 'POST',
      body: { decision },
    }),

  cancelDmRequest: (requestId: string) =>
    apiRequest(`/dm/requests/${encodeURIComponent(requestId)}/cancel`, { method: 'POST' }),

  reportDmRequest: (requestId: string, reason: string, details?: string) =>
    apiRequest(`/dm/requests/${encodeURIComponent(requestId)}/report`, {
      method: 'POST',
      body: { reason: reason.trim(), details: details?.trim() || null },
    }),

  listDmThreads: (q?: string, signal?: AbortSignal) =>
    apiRequest<DmThreadOut[]>(`/dm/threads${buildQuery({ q: q?.trim() || undefined })}`, { signal }),

  listDmMessages: (threadId: string, limit = 100) =>
    apiRequest<DmMessageOut[]>(
      `/dm/threads/${encodeURIComponent(threadId)}/messages${buildQuery({ limit })}`
    ),

  sendDmMessage: (threadId: string, body: string, clientMsgId?: string) =>
    apiRequest<DmMessageOut>(`/dm/threads/${encodeURIComponent(threadId)}/messages`, {
      method: 'POST',
      body: {
        body,
        ...(clientMsgId ? { client_msg_id: clientMsgId } : {}),
      },
    }),

  markDmThreadRead: (threadId: string) =>
    apiRequest(`/dm/threads/${encodeURIComponent(threadId)}/read`, { method: 'POST' }),

  // ---------------- Blocks, Directory & Reports ----------------
  listBlockedUsers: () =>
    apiRequest<BlockedUserOut[]>('/social/blocks'),

  blockUser: (targetUserId: string) =>
    apiRequest(`/social/blocks/${encodeURIComponent(targetUserId)}`, { method: 'POST' }),

  unblockUser: (targetUserId: string) =>
    apiRequest(`/social/blocks/${encodeURIComponent(targetUserId)}`, { method: 'DELETE' }),

  searchDirectory: (q: string, signal?: AbortSignal) =>
    apiRequest<DirectoryUserOut[]>(`/directory${buildQuery({ q: q.trim() || undefined })}`, { signal }),

  reportAccount: (targetUserId: string, reason: string, details?: string) =>
    apiRequest('/reports', {
      method: 'POST',
      body: {
        target_user_id: targetUserId,
        reason: reason.trim(),
        details: details?.trim() || null,
      },
    }),

  reportMessage: (messageId: string, reason: string, details?: string) =>
    apiRequest('/reports/message', {
      method: 'POST',
      body: {
        message_id: messageId,
        reason: reason.trim(),
        details: details?.trim() || null,
      },
    }),
};
