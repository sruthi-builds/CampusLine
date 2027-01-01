import { apiRequest, buildQuery, resolveV1Path } from '../http';
import {
  appendFileToFormData,
  downloadAuthenticatedFile,
  IMAGE_UPLOAD_RULE,
  INSTITUTION_DOC_RULE,
  PickedUploadFile,
  uploadMultipart,
  validatePickedFile,
} from '../multipart';
import type { FestPassPurchaseOut, InstitutionApplicationOut } from '../types';

// ---------------------------------------------------------------------------
// P1 DTOs (verbatim from Backend V1 `social_fests.py` / `events.py`)
// ---------------------------------------------------------------------------
export type CalendarScope = 'personal' | 'bookmarked' | 'college' | 'fests' | 'responsibilities';

export interface CalendarItemOut {
  id: string;
  title: string;
  club_name: string;
  venue: string;
  location?: string;
  category?: string;
  description?: string;
  start_at: string;
  end_at: string;
  od_eligible: boolean;
  item_type: 'event' | 'fest' | 'responsibility' | 'admin_entry' | 'personal_entry';
  reg_close_at: string | null;
}

export interface AdminCalendarEntryPayload {
  title: string;
  description?: string;
  location?: string | null;
  category?: string;
  start_at: string;
  end_at: string;
}

export interface ProfileUpdatePayload {
  headline: string;
  bio: string;
  skills: string[];
  certifications: string[];
  experience: string[];
  internships: string[];
}

export interface ProfileMeOut {
  user_id: string;
  name: string;
  email: string;
  role: string;
  primary_role: string;
  college: { id: string; name: string; slug: string } | null;
  active_appointments: { id: string; position: string; status: string; permissions: Record<string, any> }[];
  historical_appointments: { id: string; position: string; status: string; revoked_at: string | null; reason: string | null }[];
  club_positions: {
    club_id: string;
    club_name: string;
    role: string;
    custom_title: string | null;
    permissions: string[];
    delegated_permissions: string[];
    appointed_at: string;
  }[];
  historical_club_positions: {
    club_id: string;
    club_name: string;
    role: string;
    custom_title: string | null;
    created_at: string;
    removed_at: string | null;
    removal_reason: string | null;
  }[];
  vertical_memberships: { vertical_id: string; vertical_name: string; club_id: string; club_name: string; position: string }[];
  historical_vertical_memberships: {
    vertical_id: string;
    vertical_name: string;
    club_id: string;
    club_name: string;
    position: string;
    status: string;
    ended_at: string | null;
  }[];
  headline: string;
  bio: string;
  skills: string[];
  certifications: string[];
  experience: string[];
  internships: string[];
  has_avatar: boolean;
  id_photo_locked: boolean;
  can_replace_avatar: boolean;
  events_participated: number;
}

export interface TeammatePostOut {
  id: string;
  user_id: string;
  author_name: string;
  title: string;
  looking_for: string;
  skills: string[];
  max_team_size: number | null;
  event_id: string | null;
}

export interface TeammateRequestsOut {
  incoming: {
    id: string;
    post_id: string;
    post_title: string;
    requester_user_id: string;
    requester_name: string;
    note: string;
    status: string;
  }[];
  outgoing: {
    id: string;
    post_id: string;
    post_title: string;
    owner_name: string;
    note: string;
    status: string;
  }[];
}

export interface FestPassOut {
  id: string;
  name: string;
  pass_type: string;
  tier: string | null;
  max_choices: number | null;
  price_paise: number;
  capacity: number;
  sold_count: number;
  seats_remaining: number;
}

export interface FestOut {
  id: string;
  name: string;
  description: string;
  venue?: string;
  start_at: string;
  end_at: string;
  reg_close_at: string | null;
  od_per_day: boolean;
  is_paid: boolean;
  pass_price_paise: number;
  pass_capacity: number;
  is_published: boolean;
  can_manage?: boolean;
  passes: FestPassOut[];
  sub_events: { id: string; title: string; tier: string | null; start_at: string; end_at: string }[];
}

export interface FestCreatePayload {
  name: string;
  description?: string;
  start_at: string;
  end_at: string;
  reg_close_at?: string | null;
  od_per_day: boolean;
  max_sub_events_per_club?: number | null;
  is_paid: boolean;
  pass_price_paise: number;
  pass_capacity: number;
  is_published: boolean;
}

export interface FestPassPurchaseCreatedOut {
  id: string;
  pass_id: string;
  status: string;
  amount_paise: number;
  reservation_expires_at?: string | null;
  qr_payload?: string | null;
  resumed?: boolean;
  payment_order: {
    provider: string;
    provider_order_id: string;
    amount_paise: number;
    currency: string;
    razorpay_key_id: string | null;
    is_mock: boolean;
  } | null;
  time_clashes: string[];
}

export interface FestAnalyticsOut {
  fest_id: string;
  fest_name: string;
  total_registrations: number;
  confirmed_passes: number;
  pending_payments: number;
  refunded_count: number;
}

export interface FestConflictsOut {
  has_conflicts: boolean;
  conflicts: { id: string; kind: 'fest' | 'event'; title: string; start_at: string; end_at: string; reason: string }[];
}

export const festsSocialApi = {
  // ---------------- Profile & Avatar ----------------
  getMyProfile: () => apiRequest<ProfileMeOut>('/profile/me'),

  /** PUT replaces ALL five lists; callers must always send the full set. */
  updateMyProfile: (payload: ProfileUpdatePayload) =>
    apiRequest<{ updated: boolean }>('/profile/me', { method: 'PUT', body: payload }),

  uploadMyAvatar: (file: PickedUploadFile) => {
    validatePickedFile(file, IMAGE_UPLOAD_RULE);
    const fd = new FormData();
    appendFileToFormData(fd, 'file', file);
    return uploadMultipart<{ avatar_file_id: string; content_type: string }>('/profile/avatar', fd);
  },

  /** Backend V1 only exposes `GET /profile/avatar/{user_id}` (no bare `/profile/avatar` GET). */
  getAvatarPath: (userId: string): string => resolveV1Path(`/profile/avatar/${encodeURIComponent(userId)}`),

  // ---------------- Calendar ----------------
  getCalendar: (scope: CalendarScope = 'college') =>
    apiRequest<CalendarItemOut[]>(`/calendar${buildQuery({ scope })}`),

  listAdminCalendar: () => apiRequest<CalendarItemOut[]>('/admin/calendar'),

  createAdminCalendarEntry: (payload: AdminCalendarEntryPayload) =>
    apiRequest<CalendarItemOut>('/admin/calendar', { method: 'POST', body: payload }),

  updateAdminCalendarEntry: (entryId: string, payload: Partial<AdminCalendarEntryPayload>) =>
    apiRequest<CalendarItemOut>(`/admin/calendar/${encodeURIComponent(entryId)}`, {
      method: 'PATCH',
      body: payload,
    }),

  deleteAdminCalendarEntry: (entryId: string) =>
    apiRequest<{ deleted: boolean; id: string }>(`/admin/calendar/${encodeURIComponent(entryId)}`, {
      method: 'DELETE',
    }),

  listPersonalCalendar: () => apiRequest<CalendarItemOut[]>('/calendar/personal'),

  createPersonalCalendarEntry: (payload: AdminCalendarEntryPayload) =>
    apiRequest<CalendarItemOut>('/calendar/personal', { method: 'POST', body: payload }),

  updatePersonalCalendarEntry: (entryId: string, payload: Partial<AdminCalendarEntryPayload>) =>
    apiRequest<CalendarItemOut>(`/calendar/personal/${encodeURIComponent(entryId)}`, {
      method: 'PATCH',
      body: payload,
    }),

  deletePersonalCalendarEntry: (entryId: string) =>
    apiRequest<{ deleted: boolean; id: string }>(`/calendar/personal/${encodeURIComponent(entryId)}`, {
      method: 'DELETE',
    }),

  // ---------------- Teammate Finder (students create/request; all college members list) ----------------
  /** Backend V1 `GET /teammates` takes NO query params; event filtering is client-side. */
  listTeammates: () => apiRequest<TeammatePostOut[]>('/teammates'),

  createTeammatePost: (payload: {
    event_id?: string | null;
    title: string;
    looking_for: string;
    skills: string[];
    max_team_size?: number | null;
  }) => apiRequest<{ id: string; title: string }>('/teammates', { method: 'POST', body: payload }),

  closeTeammatePost: (postId: string) =>
    apiRequest<{ id: string; is_open: boolean }>(`/teammates/${encodeURIComponent(postId)}/close`, {
      method: 'PATCH',
    }),

  listMyTeammateRequests: () => apiRequest<TeammateRequestsOut>('/teammates/requests'),

  sendTeammateRequest: (postId: string, note: string) =>
    apiRequest<{ id: string; status: string }>(`/teammates/${encodeURIComponent(postId)}/requests`, {
      method: 'POST',
      body: { note },
    }),

  decideTeammateRequest: (requestId: string, decision: 'accepted' | 'declined') =>
    apiRequest<{ id: string; status: string }>(
      `/teammates/requests/${encodeURIComponent(requestId)}/decision`,
      { method: 'POST', body: { decision } }
    ),

  // ---------------- Fests (excludes /coordinators due to BL-01 PG RLS bug; multi-pass creation is 409 in V1) ----------------
  listFests: () => apiRequest<FestOut[]>('/fests'),

  createFest: (payload: FestCreatePayload) =>
    apiRequest<{
      id: string;
      name: string;
      start_at: string;
      end_at: string;
      reg_close_at: string | null;
      pass_id: string;
      is_paid: boolean;
      pass_price_paise: number;
    }>('/fests', { method: 'POST', body: payload }),

  updateFest: (
    festId: string,
    payload: {
      name?: string;
      description?: string;
      start_at?: string;
      end_at?: string;
      reg_close_at?: string;
      clear_reg_close_at?: boolean;
      od_per_day?: boolean;
      is_published?: boolean;
    }
  ) => apiRequest<any>(`/fests/${encodeURIComponent(festId)}`, { method: 'PATCH', body: payload }),

  checkFestConflicts: (params: { start_at: string; end_at: string; exclude_fest_id?: string }) =>
    apiRequest<FestConflictsOut>(`/fests/check-conflicts${buildQuery(params)}`),

  getFestAnalytics: (festId: string) =>
    apiRequest<FestAnalyticsOut>(`/fests/${encodeURIComponent(festId)}/analytics`),

  linkFestSubEvent: (festId: string, eventId: string) =>
    apiRequest<{ linked: boolean }>(
      `/fests/${encodeURIComponent(festId)}/sub-events/${encodeURIComponent(eventId)}`,
      { method: 'POST' }
    ),

  exportFestOdCsv: (festId: string, slug = 'fest') =>
    downloadAuthenticatedFile(
      `/fests/${encodeURIComponent(festId)}/od/export`,
      `${slug}_od_sheet.csv`,
      'text/csv'
    ),

  listMyFestPasses: () => apiRequest<FestPassPurchaseOut[]>('/fests/my-passes'),

  getMyFestPassDetail: (purchaseId: string) =>
    apiRequest<FestPassPurchaseOut>(`/fests/my-passes/${encodeURIComponent(purchaseId)}`),

  purchaseFestPass: (
    passId: string,
    selectedEventIds: string[] = [],
    idempotencyKey?: string
  ) =>
    apiRequest<FestPassPurchaseCreatedOut>(`/fests/passes/${encodeURIComponent(passId)}/purchase`, {
      method: 'POST',
      body: {
        selected_event_ids: selectedEventIds,
        ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
      },
    }),

  scanFestPassQr: (festId: string, qrPayload: string) =>
    apiRequest<{
      status: string;
      purchase_id: string;
      fest_id: string;
      fest_name: string;
      pass_name: string;
      holder_name: string;
      holder_email: string;
      checked_in_at: string;
      checked_in_by: string;
    }>(`/fests/${encodeURIComponent(festId)}/attendance/scan`, {
      method: 'POST',
      body: { qr_payload: qrPayload },
    }),

  cancelFestPassPurchase: (purchaseId: string) =>
    apiRequest<{ id: string; status: string; refund_id: string | null }>(
      `/fests/passes/purchases/${encodeURIComponent(purchaseId)}/cancel`,
      { method: 'POST' }
    ),

  // ---------------- Public Institution Onboarding (uses X-Status-Token header) ----------------
  submitInstitutionApplication: (payload: Record<string, any>) =>
    apiRequest<{ application: InstitutionApplicationOut; status_token: string }>(
      '/institutions/applications',
      { method: 'POST', auth: false, body: payload }
    ),

  uploadInstitutionDocument: (
    appId: string,
    statusToken: string,
    docKind: string,
    file: PickedUploadFile
  ) => {
    validatePickedFile(file, INSTITUTION_DOC_RULE);
    const fd = new FormData();
    appendFileToFormData(fd, 'file', file);
    fd.append('doc_kind', docKind);
    return uploadMultipart(`/institutions/applications/${encodeURIComponent(appId)}/documents`, fd, {
      auth: false,
      headers: { 'X-Status-Token': statusToken.trim() },
    });
  },

  getInstitutionApplicationStatus: (statusToken: string) =>
    apiRequest<InstitutionApplicationOut>('/institutions/applications/status', {
      auth: false,
      headers: { 'X-Status-Token': statusToken.trim() },
    }),
};
