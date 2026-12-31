import { apiRequest, buildQuery, resolveV1Path } from '../http';
import { downloadAuthenticatedFile } from '../multipart';
import type {
  FounderAuditLogsOut,
  FounderCollegeAdminRequestOut,
  FounderCollegePrimaryAdminRowOut,
  FounderDomainOut,
  FounderIdQueueItemOut,
  FounderReportOut,
  InstitutionApplicationOut,
  UserOut,
} from '../types';

export const founderApi = {
  // ---------------- Domains ----------------
  listDomains: () =>
    apiRequest<FounderDomainOut[]>('/founder/domains'),

  addDomain: (payload: {
    domain: string;
    college_name?: string | null;
    college_slug?: string | null;
    college_timezone?: string;
    college_city?: string | null;
    college_id?: string | null;
  }) =>
    apiRequest('/founder/domains', {
      method: 'POST',
      body: {
        ...payload,
        domain: payload.domain.trim().toLowerCase(),
        college_timezone: payload.college_timezone || 'Asia/Kolkata',
      },
    }),

  toggleDomain: (domainId: string, isActive: boolean) =>
    apiRequest(`/founder/domains/${encodeURIComponent(domainId)}`, {
      method: 'PATCH',
      body: { is_active: isActive },
    }),

  // ---------------- ID Review Queue ----------------
  listIdQueue: (statusFilter: 'pending' | 'approved' | 'rejected' | 'retake' | 'all' = 'pending') =>
    apiRequest<FounderIdQueueItemOut[]>(
      `/founder/id-queue${buildQuery({ status_filter: statusFilter })}`
    ),

  getIdFilePath: (verificationId: string, kind: 'id_card' | 'selfie'): string =>
    resolveV1Path(`/founder/id-queue/${encodeURIComponent(verificationId)}/files/${kind}`),

  decideId: (verificationId: string, decision: 'approve' | 'reject' | 'retake', reason?: string) =>
    apiRequest(`/founder/id-queue/${encodeURIComponent(verificationId)}/decision`, {
      method: 'POST',
      body: { decision, reason: reason?.trim() || null },
    }),

  // ---------------- Users ----------------
  searchUsers: (
    q: string,
    signal?: AbortSignal,
    filters?: {
      role?: string;
      status_filter?: string;
      college_id?: string;
    }
  ) =>
    apiRequest<UserOut[]>(
      `/founder/users${buildQuery({
        q: q.trim() || undefined,
        role: filters?.role && filters.role !== 'all' ? filters.role : undefined,
        status_filter:
          filters?.status_filter && filters.status_filter !== 'all'
            ? filters.status_filter
            : undefined,
        college_id: filters?.college_id || undefined,
      })}`,
      { signal }
    ),

  disableUser: (userId: string, reason: string) =>
    apiRequest(`/founder/users/${encodeURIComponent(userId)}/disable`, {
      method: 'POST',
      body: { reason: reason.trim() },
    }),

  /** Backend V1 strictly requires `{ reason }` (min 3 chars) on restore as well! */
  restoreUser: (userId: string, reason: string) =>
    apiRequest(`/founder/users/${encodeURIComponent(userId)}/restore`, {
      method: 'POST',
      body: { reason: reason.trim() },
    }),

  // ---------------- Unified Reports ----------------
  listReports: (statusFilter: 'open' | 'reviewed' | 'actioned' | 'dismissed' | 'all' = 'all') =>
    apiRequest<FounderReportOut[]>(`/founder/reports${buildQuery({ status_filter: statusFilter })}`),

  resolveReport: (
    reportId: string,
    status: 'reviewed' | 'actioned' | 'dismissed',
    resolutionNote: string
  ) =>
    apiRequest(`/founder/reports/${encodeURIComponent(reportId)}/resolve`, {
      method: 'POST',
      body: { status, resolution_note: resolutionNote.trim() },
    }),

  // ---------------- Audit Logs ----------------
  getAuditLogs: (limit = 100) =>
    apiRequest<FounderAuditLogsOut>(`/founder/audit-logs${buildQuery({ limit })}`),

  // ---------------- Stuck Club Coordinator Reassignment ----------------
  reassignStuckClubCoordinator: (
    clubId: string,
    payload: { new_faculty_user_id: string; remove_existing_user_id?: string | null; reason: string }
  ) =>
    apiRequest<{ club_id: string; appointed_role_id: string; removed_role_id: string | null }>(
      `/founder/clubs/${encodeURIComponent(clubId)}/reassign-coordinator`,
      { method: 'POST', body: payload }
    ),

  // ---------------- Institution Onboarding Applications ----------------
  listInstitutionApplications: (statusFilter?: 'all' | 'pending' | 'approved' | 'rejected') =>
    apiRequest<InstitutionApplicationOut[]>(
      `/institutions/founder/applications${buildQuery({ status_filter: statusFilter })}`
    ),

  getInstitutionApplication: (appId: string) =>
    apiRequest<InstitutionApplicationOut>(
      `/institutions/founder/applications/${encodeURIComponent(appId)}`
    ),

  getInstitutionDocumentPath: (appId: string, docId: string): string =>
    resolveV1Path(
      `/institutions/founder/applications/${encodeURIComponent(appId)}/documents/${encodeURIComponent(docId)}`
    ),

  downloadInstitutionDocument: (appId: string, docId: string, filename: string, mimeType: string) =>
    downloadAuthenticatedFile(
      `/institutions/founder/applications/${encodeURIComponent(appId)}/documents/${encodeURIComponent(docId)}`,
      filename,
      mimeType
    ),

  decideInstitutionApplication: (appId: string, decision: 'approved' | 'rejected', reviewNote?: string) =>
    apiRequest(
      `/institutions/founder/applications/${encodeURIComponent(appId)}/decision`,
      {
        method: 'POST',
        body: { decision, review_note: reviewNote?.trim() || null },
      }
    ),

  // ---------------- College Verification Kill-Switch & College Admins Governance ----------------
  setCollegeVerificationSuspended: (collegeId: string, suspended: boolean, reason: string) =>
    apiRequest<{ college_id: string; verification_suspended: boolean }>(
      `/founder/colleges/${encodeURIComponent(collegeId)}/verification-suspended`,
      {
        method: 'POST',
        body: { suspended, reason: reason.trim() },
      }
    ),

  listCollegeAdminRequests: (statusFilter: 'all' | 'pending' | 'approved' | 'rejected' = 'all') =>
    apiRequest<FounderCollegeAdminRequestOut[]>(
      `/founder/college-admin-requests${buildQuery({ status_filter: statusFilter })}`
    ),

  decideCollegeAdminRequest: (
    reqId: string,
    decision: 'approved' | 'rejected',
    reviewNote = ''
  ) =>
    apiRequest<{ id: string; status: string; is_college_admin: boolean }>(
      `/founder/college-admin-requests/${encodeURIComponent(reqId)}/decision`,
      {
        method: 'POST',
        body: { decision, review_note: reviewNote.trim() },
      }
    ),

  listCollegePrimaryAdmins: () =>
    apiRequest<FounderCollegePrimaryAdminRowOut[]>('/founder/colleges/admins'),

  appointPrimaryCollegeAdmin: (collegeId: string, userId: string, reason = '') =>
    apiRequest<{ appointment_id: string; college_id: string; user_id: string; position: string }>(
      `/founder/colleges/${encodeURIComponent(collegeId)}/primary-admin`,
      {
        method: 'POST',
        body: { user_id: userId.trim(), reason: reason.trim() },
      }
    ),

  revokeCollegeAdmin: (targetUserId: string, reason = '') =>
    apiRequest<{ user_id: string; is_college_admin: boolean }>(
      `/founder/college-admins/${encodeURIComponent(targetUserId)}/revoke`,
      {
        method: 'POST',
        body: { suspended: false, reason: reason.trim() },
      }
    ),
};
