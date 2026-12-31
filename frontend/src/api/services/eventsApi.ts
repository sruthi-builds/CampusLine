import { ApiError, apiRequest, buildQuery, resolveV1Path } from '../http';
import {
  appendFileToFormData,
  downloadAuthenticatedFile,
  IMAGE_UPLOAD_RULE,
  PickedUploadFile,
  uploadMultipart,
  validatePickedFile,
} from '../multipart';
import type {
  AdminEventOverviewOut,
  EventAnalyticsOut,
  EventConflictCheckOut,
  EventCreateRequest,
  EventOut,
  EventTimeFilter,
  EventUpdateRequest,
  FacultyActivityOverviewOut,
  RegistrationOut,
  SheetVersionOut,
  TeamOut,
} from '../types';

export interface ListEventsParams {
  q?: string;
  club_id?: string | null;
  category?: string | null;
  time_filter?: EventTimeFilter;
  bookmarked_only?: boolean;
  registered_only?: boolean;
  include_drafts?: boolean;
}

export const eventsApi = {
  listEvents: (params: ListEventsParams = {}, signal?: AbortSignal) => {
    const qs = buildQuery({
      q: params.q?.trim() || undefined,
      club_id: params.club_id || undefined,
      category: params.category || undefined,
      time_filter: params.time_filter && params.time_filter !== 'all' ? params.time_filter : undefined,
      bookmarked_only: params.bookmarked_only ? true : undefined,
      registered_only: params.registered_only ? true : undefined,
      include_drafts: params.include_drafts ? true : undefined,
    });
    return apiRequest<EventOut[]>(`/events${qs}`, { signal });
  },

  getEvent: (eventId: string) =>
    apiRequest<EventOut>(`/events/${encodeURIComponent(eventId)}`),

  checkConflicts: (
    params: {
      club_id: string;
      venue: string;
      start_at: string;
      end_at: string;
      exclude_event_id?: string | null;
      parent_event_id?: string | null;
    },
    signal?: AbortSignal
  ) => {
    const qs = buildQuery({
      club_id: params.club_id,
      venue: params.venue,
      start_at: params.start_at,
      end_at: params.end_at,
      exclude_event_id: params.exclude_event_id || undefined,
      parent_event_id: params.parent_event_id || undefined,
    });
    return apiRequest<EventConflictCheckOut>(`/events/check-conflicts${qs}`, { signal });
  },

  createEvent: (payload: EventCreateRequest) =>
    apiRequest<EventOut>('/events', { method: 'POST', body: payload }),

  updateEvent: (eventId: string, payload: EventUpdateRequest) =>
    apiRequest<EventOut>(`/events/${encodeURIComponent(eventId)}`, {
      method: 'PATCH',
      body: payload,
    }),

  deleteOrCancelEvent: (eventId: string) =>
    apiRequest<{ id: string; result: 'deleted' | 'cancelled' }>(`/events/${encodeURIComponent(eventId)}`, {
      method: 'DELETE',
    }),

  bookmarkEvent: (eventId: string) =>
    apiRequest(`/events/${encodeURIComponent(eventId)}/bookmark`, { method: 'POST' }),

  unbookmarkEvent: (eventId: string) =>
    apiRequest(`/events/${encodeURIComponent(eventId)}/bookmark`, { method: 'DELETE' }),

  /**
   * Registers the current student for an event.
   * Per Backend V1 contract, full events automatically return `status: "waitlisted"`.
   * Paid events return `status: "pending_payment"` with `payment_order` & `reservation_expires_at`.
   */
  register: (eventId: string, body: { answers_json?: Record<string, any>; team_id?: string | null } = {}) =>
    apiRequest<RegistrationOut>(`/events/${encodeURIComponent(eventId)}/register`, {
      method: 'POST',
      body: {
        answers_json: body.answers_json ?? {},
        ...(body.team_id ? { team_id: body.team_id } : {}),
      },
    }),

  cancelRegistration: (eventId: string, regId: string) =>
    apiRequest<RegistrationOut>(
      `/events/${encodeURIComponent(eventId)}/registrations/${encodeURIComponent(regId)}/cancel`,
      { method: 'POST' }
    ),

  acceptWaitlistOffer: (eventId: string) =>
    apiRequest<RegistrationOut>(`/events/${encodeURIComponent(eventId)}/waitlist/accept`, {
      method: 'POST',
    }),

  // Teams
  listTeams: (eventId: string) =>
    apiRequest<TeamOut[]>(`/events/${encodeURIComponent(eventId)}/teams`),

  createTeam: (eventId: string, name: string) =>
    apiRequest<TeamOut>(`/events/${encodeURIComponent(eventId)}/teams`, {
      method: 'POST',
      body: { name: name.trim() },
    }),

  joinTeam: (eventId: string, inviteCode: string) =>
    apiRequest<TeamOut>(`/events/${encodeURIComponent(eventId)}/teams/join`, {
      method: 'POST',
      body: { invite_code: inviteCode.trim() },
    }),

  leaveTeam: (eventId: string, teamId: string) =>
    apiRequest(`/events/${encodeURIComponent(eventId)}/teams/${encodeURIComponent(teamId)}/leave`, {
      method: 'DELETE',
    }),

  // Registration Sheet, Snapshots & Authenticated Exports
  listRegistrations: (eventId: string, q?: string, signal?: AbortSignal) => {
    const qs = buildQuery({ q: q?.trim() || undefined });
    return apiRequest<RegistrationOut[]>(`/events/${encodeURIComponent(eventId)}/registrations${qs}`, {
      signal,
    });
  },

  updateRegistrationRow: (
    eventId: string,
    regId: string,
    payload: { sheet_notes?: string | null; od_marked?: boolean }
  ) =>
    apiRequest<RegistrationOut>(
      `/events/${encodeURIComponent(eventId)}/registrations/${encodeURIComponent(regId)}`,
      { method: 'PATCH', body: payload }
    ),

  createSheetSnapshot: (eventId: string, note?: string) => {
    const qs = buildQuery({ note: note?.trim() || undefined });
    return apiRequest<SheetVersionOut>(`/events/${encodeURIComponent(eventId)}/sheet/snapshot${qs}`, {
      method: 'POST',
    });
  },

  listSheetVersions: (eventId: string) =>
    apiRequest<SheetVersionOut[]>(`/events/${encodeURIComponent(eventId)}/sheet/versions`),

  restoreSheetVersion: (eventId: string, versionId: string) =>
    apiRequest<SheetVersionOut>(
      `/events/${encodeURIComponent(eventId)}/sheet/versions/${encodeURIComponent(versionId)}/restore`,
      { method: 'POST' }
    ),

  exportRegistrationsCsv: (eventId: string, titleSlug = 'event') =>
    downloadAuthenticatedFile(
      `/events/${encodeURIComponent(eventId)}/registrations/export`,
      `${titleSlug}_registrations.csv`,
      'text/csv'
    ),

  exportRegistrationsXlsx: (eventId: string, titleSlug = 'event') =>
    downloadAuthenticatedFile(
      `/events/${encodeURIComponent(eventId)}/registrations/export.xlsx`,
      `${titleSlug}_registrations.xlsx`,
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    ),

  exportOdCsv: (eventId: string, titleSlug = 'event') =>
    downloadAuthenticatedFile(
      `/events/${encodeURIComponent(eventId)}/od/export`,
      `${titleSlug}_od_sheet.csv`,
      'text/csv'
    ),

  // Analytics & Overviews (count-only in Backend V1)
  getAnalytics: (eventId: string) =>
    apiRequest<EventAnalyticsOut>(`/events/${encodeURIComponent(eventId)}/analytics`),

  getFacultyActivityOverview: async (): Promise<FacultyActivityOverviewOut> => {
    const raw = await apiRequest<unknown>('/events/faculty/activity-overview');
    return normalizeFacultyActivityOverview(raw);
  },

  getAdminOverview: () =>
    apiRequest<AdminEventOverviewOut[]>('/events/admin/overview'),

  // Media Poster
  uploadPoster: (eventId: string, file: PickedUploadFile) => {
    validatePickedFile(file, IMAGE_UPLOAD_RULE);
    const fd = new FormData();
    appendFileToFormData(fd, 'file', file);
    return uploadMultipart<{ poster_file_id: string; content_type: string }>(
      `/events/${encodeURIComponent(eventId)}/poster`,
      fd
    );
  },

  getPosterPath: (eventId: string): string =>
    resolveV1Path(`/events/${encodeURIComponent(eventId)}/poster`),
};

function toSafeCount(val: unknown): number {
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

/**
 * Validates and normalizes `GET /api/v1/events/faculty/activity-overview` against Backend V1's
 * exact contract (`coordinated_clubs`, `totals`, `events`, `fests`).
 * Throws an `ApiError` if the payload is null/non-object so callers surface an error state
 * rather than crashing React rendering.
 */
export function normalizeFacultyActivityOverview(raw: unknown): FacultyActivityOverviewOut {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ApiError(502, 'Unexpected response format from Faculty Activity Overview.');
  }
  const data = raw as Record<string, unknown>;

  const rawClubs = Array.isArray(data.coordinated_clubs) ? data.coordinated_clubs : [];
  const coordinated_clubs: FacultyActivityOverviewOut['coordinated_clubs'] = rawClubs
    .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object' && !Array.isArray(c)))
    .map((c) => ({
      id: String(c.id ?? ''),
      name: String(c.name ?? 'Unnamed Club'),
      category: String(c.category ?? 'General'),
      roles: Array.isArray(c.roles) ? c.roles.map((r) => String(r)) : [],
      event_count: toSafeCount(c.event_count),
      upcoming_event_count: toSafeCount(c.upcoming_event_count),
      confirmed_registrations: toSafeCount(c.confirmed_registrations),
    }));

  const rawEvents = Array.isArray(data.events) ? data.events : [];
  const events: FacultyActivityOverviewOut['events'] = rawEvents
    .filter((ev): ev is Record<string, unknown> => Boolean(ev && typeof ev === 'object' && !Array.isArray(ev)))
    .map((ev) => ({
      id: String(ev.id ?? ''),
      title: String(ev.title ?? 'Untitled Event'),
      category: String(ev.category ?? 'General'),
      club_id: String(ev.club_id ?? ''),
      club_name: String(ev.club_name ?? 'Club'),
      venue: String(ev.venue ?? ''),
      start_at: String(ev.start_at ?? ''),
      end_at: String(ev.end_at ?? ''),
      is_upcoming: Boolean(ev.is_upcoming),
      is_published: Boolean(ev.is_published),
      is_paid: Boolean(ev.is_paid),
      capacity: toSafeCount(ev.capacity),
      confirmed_registrations: toSafeCount(ev.confirmed_registrations),
      attended_count: toSafeCount(ev.attended_count),
      pending_payment_registrations: toSafeCount(ev.pending_payment_registrations),
      waitlist_offered_registrations: toSafeCount(ev.waitlist_offered_registrations),
      waitlisted_registrations: toSafeCount(ev.waitlisted_registrations),
      cancelled_registrations: toSafeCount(ev.cancelled_registrations),
      refunded_registrations: toSafeCount(ev.refunded_registrations),
      total_registration_records: toSafeCount(ev.total_registration_records),
    }));

  const rawFests = Array.isArray(data.fests) ? data.fests : [];
  const fests: FacultyActivityOverviewOut['fests'] = rawFests
    .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === 'object' && !Array.isArray(f)))
    .map((f) => ({
      id: String(f.id ?? ''),
      name: String(f.name ?? 'Fest'),
      start_at: String(f.start_at ?? ''),
      end_at: String(f.end_at ?? ''),
      reg_close_at: f.reg_close_at ? String(f.reg_close_at) : null,
      is_upcoming: Boolean(f.is_upcoming),
      is_published: Boolean(f.is_published),
      sub_event_count: toSafeCount(f.sub_event_count),
      pass_confirmed: toSafeCount(f.pass_confirmed),
      pass_pending_payment: toSafeCount(f.pass_pending_payment),
      pass_cancelled: toSafeCount(f.pass_cancelled),
      pass_refunded: toSafeCount(f.pass_refunded),
    }));

  const rawTotals =
    data.totals && typeof data.totals === 'object' && !Array.isArray(data.totals)
      ? (data.totals as Record<string, unknown>)
      : {};

  const totals: FacultyActivityOverviewOut['totals'] = {
    clubs_count: rawTotals.clubs_count !== undefined ? toSafeCount(rawTotals.clubs_count) : coordinated_clubs.length,
    events_count: rawTotals.events_count !== undefined ? toSafeCount(rawTotals.events_count) : events.length,
    upcoming_events_count:
      rawTotals.upcoming_events_count !== undefined
        ? toSafeCount(rawTotals.upcoming_events_count)
        : events.filter((e) => e.is_upcoming).length,
    fests_count: rawTotals.fests_count !== undefined ? toSafeCount(rawTotals.fests_count) : fests.length,
    confirmed_registrations: toSafeCount(rawTotals.confirmed_registrations),
    pending_payment_registrations: toSafeCount(rawTotals.pending_payment_registrations),
    waitlist_offered_registrations: toSafeCount(rawTotals.waitlist_offered_registrations),
    waitlisted_registrations: toSafeCount(rawTotals.waitlisted_registrations),
    cancelled_registrations: toSafeCount(rawTotals.cancelled_registrations),
    refunded_registrations: toSafeCount(rawTotals.refunded_registrations),
    attended_count: toSafeCount(rawTotals.attended_count),
    total_registration_records: toSafeCount(rawTotals.total_registration_records),
  };

  return {
    coordinated_clubs,
    totals,
    events,
    fests,
  };
}
