import { ApiError, apiRequest, buildQuery, resolveV1Path } from '../http';
import {
  appendFileToFormData,
  IMAGE_UPLOAD_RULE,
  PickedUploadFile,
  uploadMultipart,
  validatePickedFile,
} from '../multipart';
import type {
  AppointableClubRole,
  ClubApplicationAnswerValue,
  ClubApplicationCreateRequest,
  ClubApplicationFormField,
  ClubApplicationOut,
  ClubDetailOut,
  ClubHandoverOut,
  ClubJoiningMode,
  ClubRoleInvitationOut,
  ClubRoleOut,
  ClubSummaryOut,
  ClubTeamOut,
  PageOut,
} from '../types';

export interface ListClubsParams {
  q?: string;
  category?: string;
  following_only?: boolean;
  member_only?: boolean;
  limit?: number;
  offset?: number;
}

export interface CreateClubPayload {
  name: string;
  slug?: string | null;
  short_tagline?: string | null;
  description?: string;
  category?: string;
  ticket_color?: string | null;
  joining_mode?: ClubJoiningMode;
  application_form_json?: ClubApplicationFormField[];
  faculty_coordinator_ids?: string[];
  faculty_advisor_ids?: string[];
  club_head_ids?: string[];
  coordinator_note?: string | null;
}

const MAX_TEXT_ANSWER_LEN = 2000;

/**
 * Matches Backend V1 `student_clubs.py:_validate_answers_against_form` exact key precedence:
 * `entry.get("id") or entry.get("key") or entry.get("name")`.
 */
export function resolveClubFormFieldKey(field: ClubApplicationFormField | null | undefined): string | null {
  if (!field || typeof field !== 'object') return null;
  const candidate = field.id || field.key || field.name;
  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Extracts normalized `{ value, label }` options matching Backend V1 `_extract_field_options`. */
export function extractClubFormOptions(
  field: ClubApplicationFormField | null | undefined
): Array<{ value: string; label: string }> {
  if (!field || !Array.isArray(field.options)) return [];
  const out: Array<{ value: string; label: string }> = [];
  for (const opt of field.options) {
    if (typeof opt === 'string') {
      out.push({ value: opt, label: opt });
    } else if (opt && typeof opt === 'object' && typeof opt.value === 'string') {
      out.push({
        value: opt.value,
        label: typeof opt.label === 'string' && opt.label.trim() ? opt.label : opt.value,
      });
    }
  }
  return out;
}

/**
 * Builds and validates the exact Backend V1 `answers_json` dictionary strictly against the club's
 * current `application_form_json`.
 *
 * - Never invents synthetic keys (such as `motivation`) when `application_form_json` is empty `[]`.
 * - Drops any stale keys not present in the club's active `application_form_json`.
 * - Resolves keys using Backend V1 precedence (`id || key || name`) so fields like
 *   `{ id: "motivation", ... }` are sent as `answers_json.motivation`, never `q_0`.
 */
export function buildClubApplicationAnswersPayload(
  formFields: ClubApplicationFormField[] | null | undefined,
  rawAnswers: Record<string, any>
): { answers_json: Record<string, ClubApplicationAnswerValue>; validationError: string | null } {
  const fields = Array.isArray(formFields) ? formFields : [];
  const answers_json: Record<string, ClubApplicationAnswerValue> = {};
  const input = rawAnswers && typeof rawAnswers === 'object' ? rawAnswers : {};

  for (const field of fields) {
    const key = resolveClubFormFieldKey(field);
    if (!key) continue;

    const label =
      typeof field.label === 'string' && field.label.trim() ? field.label.trim() : key;
    const required = Boolean(field.required);
    const fieldType = String(field.type || 'text').trim().toLowerCase();
    const rawVal = input[key];

    if (fieldType === 'boolean' || fieldType === 'checkbox') {
      const checked = rawVal === true;
      if (required && !checked) {
        return { answers_json, validationError: `Required field '${label}' must be checked.` };
      }
      if (rawVal !== undefined && rawVal !== null) {
        answers_json[key] = checked;
      }
      continue;
    }

    if (fieldType === 'number') {
      const strVal = rawVal === undefined || rawVal === null ? '' : String(rawVal).trim();
      if (!strVal) {
        if (required) {
          return { answers_json, validationError: `Required field '${label}' is missing.` };
        }
        continue;
      }
      const num = Number(strVal);
      if (!Number.isFinite(num)) {
        return { answers_json, validationError: `Field '${label}' must be a valid number.` };
      }
      answers_json[key] = num;
      continue;
    }

    if (fieldType === 'select' || fieldType === 'single_select' || fieldType === 'radio') {
      const cleaned = typeof rawVal === 'string' ? rawVal.trim() : '';
      if (!cleaned) {
        if (required) {
          return { answers_json, validationError: `Field '${label}' must be a selected option.` };
        }
        continue;
      }
      const allowed = extractClubFormOptions(field);
      if (allowed.length > 0 && !allowed.some((o) => o.value === cleaned)) {
        return {
          answers_json,
          validationError: `Field '${label}' has an invalid selection. Refresh the form and try again.`,
        };
      }
      answers_json[key] = cleaned;
      continue;
    }

    if (fieldType === 'multi_select') {
      const arr = Array.isArray(rawVal)
        ? Array.from(new Set(rawVal.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)))
        : [];
      if (arr.length === 0) {
        if (required) {
          return { answers_json, validationError: `Select at least one option for '${label}'.` };
        }
        continue;
      }
      const allowed = extractClubFormOptions(field);
      if (allowed.length > 0) {
        const invalid = arr.filter((item) => !allowed.some((o) => o.value === item));
        if (invalid.length > 0) {
          return {
            answers_json,
            validationError: `Field '${label}' contains invalid option(s): ${invalid.join(', ')}.`,
          };
        }
      }
      answers_json[key] = arr;
      continue;
    }

    // text / textarea / short_text / long_text (default)
    const cleaned = rawVal === undefined || rawVal === null ? '' : String(rawVal).trim();
    if (!cleaned) {
      if (required) {
        return { answers_json, validationError: `Required field '${label}' cannot be empty.` };
      }
      continue;
    }
    const maxLen =
      typeof field.max_length === 'number' && field.max_length > 0 && field.max_length <= MAX_TEXT_ANSWER_LEN
        ? Math.floor(field.max_length)
        : MAX_TEXT_ANSWER_LEN;
    if (cleaned.length > maxLen) {
      return {
        answers_json,
        validationError: `Field '${label}' must be at most ${maxLen} characters.`,
      };
    }
    answers_json[key] = cleaned;
  }

  return { answers_json, validationError: null };
}

export function formatClubApplicationError(e: unknown): {
  message: string;
  suggestRefresh: boolean;
} {
  if (e instanceof ApiError) {
    if (e.isNetworkError || e.status === 0) {
      return {
        message: 'You appear to be offline. Reconnect and try submitting again.',
        suggestRefresh: false,
      };
    }
    if (e.status === 401) {
      return {
        message: 'Your session has expired. Please sign in again before submitting your application.',
        suggestRefresh: false,
      };
    }
    if (e.status === 403) {
      return {
        message: e.message || 'Only verified student accounts can submit club membership applications.',
        suggestRefresh: false,
      };
    }
    if (e.status === 400 || e.status === 422) {
      const msg = e.message || 'Please check your application answers and try again.';
      const suggestRefresh = /unknown or outdated form field|refresh the (club )?form/i.test(msg);
      return { message: msg, suggestRefresh };
    }
    if (e.status >= 500) {
      return {
        message: `Server error (HTTP ${e.status}) while submitting your application. Your answers were preserved — please try again.`,
        suggestRefresh: false,
      };
    }
    return {
      message: e.message || 'Could not submit application.',
      suggestRefresh: /refresh/i.test(e.message || ''),
    };
  }
  const msg = e instanceof Error && e.message ? e.message : 'Could not submit application.';
  return { message: msg, suggestRefresh: false };
}

export const clubsApi = {
  // Student & College Member Discovery
  listClubs: (params: ListClubsParams = {}, signal?: AbortSignal) => {
    const qs = buildQuery({
      q: params.q?.trim() || undefined,
      category: params.category || undefined,
      following_only: params.following_only ? true : undefined,
      member_only: params.member_only ? true : undefined,
      limit: params.limit ?? 100,
      offset: params.offset ?? 0,
    });
    return apiRequest<PageOut<ClubSummaryOut>>(`/clubs${qs}`, { signal });
  },

  getClub: (clubId: string) =>
    apiRequest<ClubDetailOut>(`/clubs/${encodeURIComponent(clubId)}`),

  recordVisit: (clubId: string) =>
    apiRequest<{ club_id: string; last_visited_at: string }>(
      `/clubs/${encodeURIComponent(clubId)}/visit`,
      { method: 'POST' }
    ),

  followClub: (clubId: string) =>
    apiRequest<{ club_id: string; is_following: boolean }>(
      `/clubs/${encodeURIComponent(clubId)}/follow`,
      { method: 'POST' }
    ),

  unfollowClub: (clubId: string) =>
    apiRequest<{ club_id: string; is_following: boolean }>(
      `/clubs/${encodeURIComponent(clubId)}/follow`,
      { method: 'DELETE' }
    ),

  joinOpenClub: (clubId: string) =>
    apiRequest<ClubRoleOut>(`/clubs/${encodeURIComponent(clubId)}/join`, { method: 'POST' }),

  applyToClub: (clubId: string, answersJson: Record<string, ClubApplicationAnswerValue>) => {
    const payload: ClubApplicationCreateRequest = {
      answers_json:
        answersJson && typeof answersJson === 'object' && !Array.isArray(answersJson)
          ? answersJson
          : {},
    };
    return apiRequest<ClubApplicationOut>(`/clubs/${encodeURIComponent(clubId)}/applications`, {
      method: 'POST',
      body: payload,
    });
  },

  listMyApplications: (limit = 50, offset = 0) =>
    apiRequest<PageOut<ClubApplicationOut>>(`/clubs/my/applications${buildQuery({ limit, offset })}`),

  withdrawApplication: (clubId: string, appId: string) =>
    apiRequest(`/clubs/${encodeURIComponent(clubId)}/applications/${encodeURIComponent(appId)}`, {
      method: 'DELETE',
    }),

  listMyMemberships: () =>
    apiRequest<ClubRoleOut[]>('/clubs/my/memberships'),

  // Club Management (`/manage/clubs`)
  /**
   * Creates a club (strictly `college_admin` in Backend V1).
   * BL-10 workaround: Backend V1's `create_club` ignores `joining_mode: "open"` on creation,
   * so if `"open"` was requested we immediately follow up with `PATCH /manage/clubs/{id}`.
   */
  createClub: async (payload: CreateClubPayload): Promise<ClubDetailOut> => {
    const created = await apiRequest<ClubDetailOut>('/manage/clubs', {
      method: 'POST',
      body: payload,
    });
    if (payload.joining_mode === 'open' && created.joining_mode !== 'open') {
      try {
        return await apiRequest<ClubDetailOut>(`/manage/clubs/${encodeURIComponent(created.id)}`, {
          method: 'PATCH',
          body: { joining_mode: 'open' },
        });
      } catch {
        return created;
      }
    }
    return created;
  },

  updateClub: (
    clubId: string,
    payload: Partial<{
      name: string;
      short_tagline: string | null;
      description: string;
      category: string;
      ticket_color: string | null;
      joining_mode: ClubJoiningMode;
      application_form_json: Array<Record<string, any>>;
      is_active: boolean;
    }>
  ) =>
    apiRequest<ClubDetailOut>(`/manage/clubs/${encodeURIComponent(clubId)}`, {
      method: 'PATCH',
      body: payload,
    }),

  updateApplicationForm: (clubId: string, applicationFormJson: Array<Record<string, any>>) =>
    apiRequest<ClubDetailOut>(`/manage/clubs/${encodeURIComponent(clubId)}/application-form`, {
      method: 'PUT',
      body: { application_form_json: applicationFormJson },
    }),

  togglePayments: (clubId: string, paymentsDisabled: boolean) =>
    apiRequest<ClubDetailOut>(`/manage/clubs/${encodeURIComponent(clubId)}/payments`, {
      method: 'PATCH',
      body: { payments_disabled: paymentsDisabled },
    }),

  listMembers: (clubId: string, limit = 100, offset = 0) =>
    apiRequest<PageOut<ClubRoleOut>>(
      `/manage/clubs/${encodeURIComponent(clubId)}/members${buildQuery({ limit, offset })}`
    ),

  listApplications: (clubId: string, statusFilter?: string, limit = 100, offset = 0) =>
    apiRequest<PageOut<ClubApplicationOut>>(
      `/manage/clubs/${encodeURIComponent(clubId)}/applications${buildQuery({
        status_filter: statusFilter,
        limit,
        offset,
      })}`
    ),

  decideApplication: (clubId: string, appId: string, decision: 'approved' | 'rejected', reviewNote?: string) =>
    apiRequest<ClubApplicationOut>(
      `/manage/clubs/${encodeURIComponent(clubId)}/applications/${encodeURIComponent(appId)}/decision`,
      {
        method: 'POST',
        body: { decision, review_note: reviewNote?.trim() || null },
      }
    ),

  updateRole: (
    clubId: string,
    roleId: string,
    payload: { custom_title?: string | null; permissions_json?: Record<string, boolean> | null }
  ) =>
    apiRequest<ClubRoleOut>(
      `/manage/clubs/${encodeURIComponent(clubId)}/roles/${encodeURIComponent(roleId)}`,
      { method: 'PATCH', body: payload }
    ),

  /** Removes a club role (or lets current user leave a club by passing their own roleId). */
  removeRole: (clubId: string, roleId: string, removalReason?: string) =>
    apiRequest<ClubRoleOut>(
      `/manage/clubs/${encodeURIComponent(clubId)}/roles/${encodeURIComponent(roleId)}`,
      {
        method: 'DELETE',
        body: { removal_reason: removalReason?.trim() || null },
      }
    ),

  updateCoordinatorLimits: (
    clubId: string,
    payload: { max_faculty_coordinators?: number; max_student_coordinators?: number }
  ) =>
    apiRequest(`/manage/clubs/${encodeURIComponent(clubId)}/limits`, {
      method: 'PATCH',
      body: payload,
    }),

  // Consent-based Club Role Invitations (replaces deprecated 409 POST /manage/clubs/{id}/roles)
  listClubInvitations: (clubId: string) =>
    apiRequest<ClubRoleInvitationOut[]>(`/manage/clubs/${encodeURIComponent(clubId)}/invitations`),

  sendRoleInvitation: (
    clubId: string,
    payload: {
      to_user_id: string;
      role: AppointableClubRole;
      custom_title?: string | null;
      note?: string | null;
      permissions_json?: Record<string, boolean>;
    }
  ) =>
    apiRequest<ClubRoleInvitationOut>(`/manage/clubs/${encodeURIComponent(clubId)}/invitations`, {
      method: 'POST',
      body: payload,
    }),

  cancelRoleInvitation: (clubId: string, inviteId: string) =>
    apiRequest(
      `/manage/clubs/${encodeURIComponent(clubId)}/invitations/${encodeURIComponent(inviteId)}/cancel`,
      { method: 'POST' }
    ),

  resendRoleInvitation: (clubId: string, inviteId: string) =>
    apiRequest<{ id: string; status: string; expires_at: string | null }>(
      `/manage/clubs/${encodeURIComponent(clubId)}/invitations/${encodeURIComponent(inviteId)}/resend`,
      { method: 'POST' }
    ),

  listMyRoleInvitations: () =>
    apiRequest<ClubRoleInvitationOut[]>('/clubs/my/invitations'),

  respondRoleInvitation: (inviteId: string, decision: 'accepted' | 'declined') =>
    apiRequest(`/clubs/invitations/${encodeURIComponent(inviteId)}/respond`, {
      method: 'POST',
      body: { decision },
    }),

  // Handovers
  listIncomingHandovers: () =>
    apiRequest<ClubHandoverOut[]>('/manage/clubs/handovers/incoming'),

  listClubHandovers: (clubId: string) =>
    apiRequest<ClubHandoverOut[]>(`/manage/clubs/${encodeURIComponent(clubId)}/handovers`),

  createHandover: (clubId: string, toUserId: string, note?: string) =>
    apiRequest<ClubHandoverOut>(`/manage/clubs/${encodeURIComponent(clubId)}/handovers`, {
      method: 'POST',
      body: { to_user_id: toUserId, note: note?.trim() || null },
    }),

  respondHandover: (clubId: string, handoverId: string, decision: 'accepted' | 'declined', note?: string) =>
    apiRequest<ClubHandoverOut>(
      `/manage/clubs/${encodeURIComponent(clubId)}/handovers/${encodeURIComponent(handoverId)}/respond`,
      { method: 'POST', body: { decision, note: note?.trim() || null } }
    ),

  cancelHandover: (clubId: string, handoverId: string, note?: string) =>
    apiRequest<ClubHandoverOut>(
      `/manage/clubs/${encodeURIComponent(clubId)}/handovers/${encodeURIComponent(handoverId)}/cancel`,
      { method: 'POST', body: { note: note?.trim() || null } }
    ),

  // Verticals / Teams
  listTeams: (clubId: string) =>
    apiRequest<ClubTeamOut[]>(`/clubs/${encodeURIComponent(clubId)}/teams`),

  createTeam: (
    clubId: string,
    payload: { name: string; description?: string; parent_vertical_id?: string | null }
  ) =>
    apiRequest<ClubTeamOut>(`/clubs/${encodeURIComponent(clubId)}/teams`, {
      method: 'POST',
      body: payload,
    }),

  updateTeam: (
    teamId: string,
    payload: { name?: string; description?: string }
  ) =>
    apiRequest<{ id: string; name: string; description: string }>(
      `/clubs/teams/${encodeURIComponent(teamId)}`,
      { method: 'PATCH', body: payload }
    ),

  completeVerticalSetup: (clubId: string) =>
    apiRequest<{
      club_id: string;
      verticals_configured: boolean;
      verticals_configured_at: string | null;
      is_active: boolean;
      eligible_for_visibility: boolean;
    }>(`/clubs/${encodeURIComponent(clubId)}/verticals/complete`, { method: 'POST' }),

  inviteTeamMember: (
    teamId: string,
    payload: { user_id: string; position?: string; permissions_json?: Record<string, boolean> }
  ) =>
    apiRequest(`/clubs/teams/${encodeURIComponent(teamId)}/invite`, {
      method: 'POST',
      body: payload,
    }),

  listMyTeamInvitations: () =>
    apiRequest<any[]>('/clubs/my/team-invitations'),

  respondTeamInvitation: (teamId: string, decision: 'accepted' | 'declined') =>
    apiRequest(`/clubs/teams/${encodeURIComponent(teamId)}/respond`, {
      method: 'POST',
      body: { decision },
    }),

  updateTeamMember: (
    teamId: string,
    memberUserId: string,
    payload: { position?: string; permissions_json?: Record<string, boolean> }
  ) =>
    apiRequest(
      `/clubs/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(memberUserId)}`,
      { method: 'PATCH', body: payload }
    ),

  removeTeamMember: (teamId: string, memberUserId: string) =>
    apiRequest(
      `/clubs/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(memberUserId)}`,
      { method: 'DELETE' }
    ),

  // Club Logo Media
  uploadLogo: (clubId: string, file: PickedUploadFile) => {
    validatePickedFile(file, IMAGE_UPLOAD_RULE);
    const fd = new FormData();
    appendFileToFormData(fd, 'file', file);
    return uploadMultipart<{ logo_file_id: string; content_type: string }>(
      `/clubs/${encodeURIComponent(clubId)}/logo`,
      fd
    );
  },

  getLogoPath: (clubId: string): string =>
    resolveV1Path(`/clubs/${encodeURIComponent(clubId)}/logo`),

  updateDesignatedClubHeads: (clubId: string, clubHeadIds: string[]) =>
    apiRequest<{ club_id: string; designated_club_head_ids: string[] }>(
      `/manage/clubs/${encodeURIComponent(clubId)}/designated-heads`,
      { method: 'PUT', body: { club_head_ids: clubHeadIds } }
    ),

  scanEventRegistrationQr: (clubId: string, eventId: string, qrPayload: string) =>
    apiRequest<{
      verified: boolean;
      student_id: string;
      name: string;
      reg_number: string | null;
      batch: string | null;
      stream: string | null;
      specialization: string | null;
      grad_year: number | null;
      id_verification_status: string;
      has_id_photo: boolean;
      photo_endpoint: string | null;
      attendance_recorded: boolean;
      attendance_session_id: string | null;
      registration_id: string | null;
      registration_status: string | null;
      event_id: string | null;
      event_title: string | null;
      od_eligible: boolean;
      od_marked: boolean;
      od_status: string | null;
    }>(`/clubs/${encodeURIComponent(clubId)}/events/${encodeURIComponent(eventId)}/qr/scan`, {
      method: 'POST',
      body: { qr_payload: qrPayload },
    }),

  scanStudentIdentityQr: (clubId: string, qrPayload: string, eventId: string) =>
    apiRequest<{
      verified: boolean;
      student_id: string;
      name: string;
      reg_number: string | null;
      batch: string | null;
      stream: string | null;
      specialization: string | null;
      grad_year: number | null;
      id_verification_status: string;
      has_id_photo: boolean;
      photo_endpoint: string | null;
      attendance_recorded: boolean;
      attendance_session_id: string | null;
      registration_id: string | null;
      registration_status: string | null;
      event_id: string | null;
      event_title: string | null;
      od_eligible: boolean;
      od_marked: boolean;
      od_status: string | null;
    }>(`/clubs/${encodeURIComponent(clubId)}/identity/scan`, {
      method: 'POST',
      body: { qr_payload: qrPayload, event_id: eventId },
    }),
};
