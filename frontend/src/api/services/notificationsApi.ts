import { apiRequest } from '../http';
import type { NotificationOut, NotificationPreferencesOut } from '../types';

export const notificationsApi = {
  list: () => apiRequest<NotificationOut[]>('/notifications'),

  getUnreadCount: () =>
    apiRequest<{ unread_count: number }>('/notifications/unread-count'),

  /**
   * BL-03 workaround: Backend V1's `POST /notifications/{id}/read` commits before
   * recounting unread rows under PostgreSQL `SET LOCAL` RLS, so its returned count
   * can read `0`. We immediately re-fetch `GET /notifications/unread-count`.
   */
  markRead: async (notificationId: string): Promise<{ unread_count: number }> => {
    await apiRequest(`/notifications/${encodeURIComponent(notificationId)}/read`, {
      method: 'POST',
    });
    return notificationsApi.getUnreadCount();
  },

  markAllRead: () =>
    apiRequest('/notifications/read-all', { method: 'POST' }),

  getPreferences: () =>
    apiRequest<NotificationPreferencesOut>('/notifications/preferences'),

  updatePreferences: (prefs: NotificationPreferencesOut) =>
    apiRequest<NotificationPreferencesOut>('/notifications/preferences', {
      method: 'PUT',
      body: prefs,
    }),

  // NOTE (BL-11): `/notifications/push-token` is intentionally NOT invoked in Integration 1
  // because `push_service.py` is unreferenced and shared-device upsert hits PG RLS 500.
};
