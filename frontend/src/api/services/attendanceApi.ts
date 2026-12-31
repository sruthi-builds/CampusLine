import { apiRequest, resolveV1Path } from '../http';
import type {
  AttendanceRecordOut,
  AttendanceSessionOut,
  EventOut,
  EventScannerOut,
} from '../types';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Known Backend V1 safeguard (BL-01):
 * Backend V1's `attendance_rejections` table has a PostgreSQL RLS policy referencing
 * `app.college_id` instead of `app.current_college_id`, so writing an invalid QR
 * rejection row fails with HTTP 500 under `campusline_app`.
 * Pre-validating the `cl1.<registration_uuid>.<event_uuid>...` prefix client-side
 * stops accidental non-CampusLine QR codes (URLs, UPI codes, wrong-event passes)
 * from hitting the broken V1 rejection-insert path.
 */
export function prevalidateCampusLineQr(
  rawPayload: string,
  expectedEventId?: string
): { valid: boolean; reason?: string; normalized: string } {
  const normalized = (rawPayload || '').trim();
  if (!normalized) {
    return { valid: false, reason: 'Empty QR code payload.', normalized };
  }
  const parts = normalized.split('.');
  if (parts.length < 3 || parts[0] !== 'cl1') {
    return {
      valid: false,
      reason: 'Not a valid CampusLine event ticket QR (expected cl1.<ticket>.<event> format).',
      normalized,
    };
  }
  if (!UUID_RE.test(parts[1]) || !UUID_RE.test(parts[2])) {
    return {
      valid: false,
      reason: 'Ticket QR contains an invalid identifier format.',
      normalized,
    };
  }
  if (expectedEventId && parts[2].toLowerCase() !== expectedEventId.toLowerCase()) {
    return {
      valid: false,
      reason: 'This ticket belongs to a different event — scan rejected locally.',
      normalized,
    };
  }
  return { valid: true, normalized };
}

export const attendanceApi = {
  listMyScannableEvents: () =>
    apiRequest<EventOut[]>('/events/my-scannable'),

  listScanners: (eventId: string) =>
    apiRequest<EventScannerOut[]>(`/events/${encodeURIComponent(eventId)}/scanners`),

  assignScanner: (eventId: string, userId: string) =>
    apiRequest<EventScannerOut>(`/events/${encodeURIComponent(eventId)}/scanners`, {
      method: 'POST',
      body: { user_id: userId },
    }),

  revokeScanner: (eventId: string, scannerId: string) =>
    apiRequest(`/events/${encodeURIComponent(eventId)}/scanners/${encodeURIComponent(scannerId)}`, {
      method: 'DELETE',
    }),

  listSessions: (eventId: string) =>
    apiRequest<AttendanceSessionOut[]>(`/events/${encodeURIComponent(eventId)}/attendance/sessions`),

  createSession: (eventId: string, name: string) =>
    apiRequest<AttendanceSessionOut>(`/events/${encodeURIComponent(eventId)}/attendance/sessions`, {
      method: 'POST',
      body: { name: name.trim() },
    }),

  closeSession: (eventId: string, sessionId: string) =>
    apiRequest<AttendanceSessionOut>(
      `/events/${encodeURIComponent(eventId)}/attendance/sessions/${encodeURIComponent(sessionId)}/close`,
      { method: 'PATCH' }
    ),

  scanQr: (eventId: string, sessionId: string, qrPayload: string) =>
    apiRequest<AttendanceRecordOut>(`/events/${encodeURIComponent(eventId)}/attendance/scan`, {
      method: 'POST',
      body: { session_id: sessionId, qr_payload: qrPayload.trim() },
    }),

  manualCheckIn: (eventId: string, sessionId: string, registrationId: string) =>
    apiRequest<AttendanceRecordOut>(`/events/${encodeURIComponent(eventId)}/attendance/manual`, {
      method: 'POST',
      body: { session_id: sessionId, registration_id: registrationId },
    }),

  getStudentIdImagePath: (eventId: string, registrationId: string): string =>
    resolveV1Path(
      `/events/${encodeURIComponent(eventId)}/registrations/${encodeURIComponent(registrationId)}/student-id-image`
    ),
};
