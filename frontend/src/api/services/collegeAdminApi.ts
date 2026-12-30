import { apiRequest, buildQuery } from '../http';
import {
  appendFileToFormData,
  BULK_IMPORT_FILE_RULE,
  downloadAuthenticatedFile,
  PickedUploadFile,
  uploadMultipart,
  validatePickedFile,
} from '../multipart';
import type {
  AllowedDomainRole,
  BulkImportBatchOut,
  CollegeAdminDomainOut,
  CollegeAdminFacultyOut,
  CollegeAdminStudentOut,
  CollegePolicyOut,
  CollegeReviewQueueItemOut,
} from '../types';

export const collegeAdminApi = {
  // ---------------- Bulk Student CSV / XLSX Imports ----------------
  previewImport: (file: PickedUploadFile): Promise<BulkImportBatchOut> => {
    validatePickedFile(file, BULK_IMPORT_FILE_RULE);
    const fd = new FormData();
    appendFileToFormData(fd, 'file', file);
    return uploadMultipart<BulkImportBatchOut>('/college-admin/imports/preview', fd);
  },

  commitImport: (batchId: string) =>
    apiRequest<BulkImportBatchOut>(`/college-admin/imports/${encodeURIComponent(batchId)}/commit`, {
      method: 'POST',
    }),

  listImports: () =>
    apiRequest<BulkImportBatchOut[]>('/college-admin/imports'),

  getImportDetail: (batchId: string) =>
    apiRequest<BulkImportBatchOut>(`/college-admin/imports/${encodeURIComponent(batchId)}`),

  downloadImportErrors: (batchId: string, format: 'csv' | 'xlsx' = 'csv') =>
    downloadAuthenticatedFile(
      `/college-admin/imports/${encodeURIComponent(batchId)}/errors${buildQuery({ format })}`,
      `import_errors_${batchId.slice(0, 8)}.${format}`,
      format === 'xlsx'
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : 'text/csv'
    ),

  resendImportRowInvite: (batchId: string, rowId: string) =>
    apiRequest(
      `/college-admin/imports/${encodeURIComponent(batchId)}/rows/${encodeURIComponent(rowId)}/resend`,
      { method: 'POST' }
    ),

  // ---------------- Students & Faculty Lifecycle ----------------
  listStudents: (params: { q?: string; status_filter?: string } = {}, signal?: AbortSignal) => {
    const qs = buildQuery({
      q: params.q?.trim() || undefined,
      status_filter: params.status_filter && params.status_filter !== 'all' ? params.status_filter : 'all',
    });
    return apiRequest<CollegeAdminStudentOut[]>(`/college-admin/students${qs}`, { signal });
  },

  suspendStudent: (studentId: string, reason: string) =>
    apiRequest(`/college-admin/students/${encodeURIComponent(studentId)}/suspend`, {
      method: 'POST',
      body: { reason: reason.trim() },
    }),

  restoreStudent: (studentId: string) =>
    apiRequest(`/college-admin/students/${encodeURIComponent(studentId)}/restore`, {
      method: 'POST',
    }),

  updateStudentGradYear: (studentId: string, gradYear: number, reason = '') =>
    apiRequest(`/college-admin/students/${encodeURIComponent(studentId)}/grad-year`, {
      method: 'PATCH',
      body: { grad_year: gradYear, reason: reason.trim() },
    }),

  listFaculty: (q?: string, signal?: AbortSignal) =>
    apiRequest<CollegeAdminFacultyOut[]>(
      `/college-admin/faculty${buildQuery({ q: q?.trim() || undefined })}`,
      { signal }
    ),

  deactivateFaculty: (facultyUserId: string, reason: string) =>
    apiRequest(`/college-admin/faculty/${encodeURIComponent(facultyUserId)}/deactivate`, {
      method: 'POST',
      body: { reason: reason.trim() },
    }),

  // ---------------- Verification Policy & College Review Queue ----------------
  getPolicy: () =>
    apiRequest<CollegePolicyOut>('/college-admin/policy'),

  updatePolicy: (payload: Omit<CollegePolicyOut, 'college_id'>) =>
    apiRequest<CollegePolicyOut>('/college-admin/policy', {
      method: 'PUT',
      body: {
        ...payload,
        // Backend V1 rejects auto_approve_enabled: true with 422
        auto_approve_enabled: false,
      },
    }),

  listReviewQueue: (statusFilter: 'pending' | 'approved' | 'rejected' | 'retake' | 'all' = 'pending') =>
    apiRequest<CollegeReviewQueueItemOut[]>(
      `/college-admin/review-queue${buildQuery({ status_filter: statusFilter })}`
    ),

  /**
   * BL-09 safeguard: UI must only invoke this on rows where `row.status === "pending"`,
   * because Backend V1 lacks an idempotency guard on already-reviewed rows.
   */
  decideReviewId: (verificationId: string, decision: 'approve' | 'reject' | 'retake', reason?: string) =>
    apiRequest<{ id: string; verification_status: string; user_status: string }>(
      `/college-admin/review-queue/${encodeURIComponent(verificationId)}/decision`,
      {
        method: 'POST',
        body: { decision, reason: reason?.trim() || null },
      }
    ),

  // ---------------- College Domains ----------------
  listDomains: () =>
    apiRequest<CollegeAdminDomainOut[]>('/college-admin/domains'),

  addDomain: (domain: string, allowedRole: AllowedDomainRole = 'both') =>
    apiRequest<CollegeAdminDomainOut>('/college-admin/domains', {
      method: 'POST',
      body: { domain: domain.trim().toLowerCase(), allowed_role: allowedRole },
    }),

  updateDomain: (
    domainId: string,
    payload: { is_active?: boolean; allowed_role?: AllowedDomainRole }
  ) =>
    apiRequest<CollegeAdminDomainOut>(`/college-admin/domains/${encodeURIComponent(domainId)}`, {
      method: 'PATCH',
      body: payload,
    }),

  // ---------------- Admin Governance & Private Admin Calendar ----------------
  requestCollegeAdminRole: (reason: string) =>
    apiRequest('/college-admin/requests', {
      method: 'POST',
      body: { reason: reason.trim() },
    }),

  listMyPendingAdminInvites: () =>
    apiRequest<any[]>('/college-admin/admins/my-pending'),

  listCollegeAdmins: () =>
    apiRequest<any[]>('/college-admin/admins'),

  respondAdminInvite: (apptId: string, decision: 'accepted' | 'declined') =>
    apiRequest(`/college-admin/admins/${encodeURIComponent(apptId)}/respond`, {
      method: 'POST',
      body: { decision },
    }),

  listAdminCalendar: () =>
    apiRequest<any[]>('/admin/calendar'),

  createAdminCalendarEntry: (payload: {
    title: string;
    category?: string;
    location?: string;
    description?: string;
    start_at: string;
    end_at: string;
  }) =>
    apiRequest('/admin/calendar', { method: 'POST', body: payload }),

  updateAdminCalendarEntry: (entryId: string, payload: Record<string, any>) =>
    apiRequest(`/admin/calendar/${encodeURIComponent(entryId)}`, {
      method: 'PATCH',
      body: payload,
    }),

  deleteAdminCalendarEntry: (entryId: string) =>
    apiRequest(`/admin/calendar/${encodeURIComponent(entryId)}`, { method: 'DELETE' }),
};
