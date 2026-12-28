/** Shared TypeScript contracts mirroring backend/app/schemas/stage2.py. */

export type ClubRoleName =
  | 'faculty_coordinator'
  | 'faculty_advisor'
  | 'club_head'
  | 'senior_core'
  | 'junior_core'
  | 'custom'
  | 'member';

export type ClubJoiningMode = 'open' | 'application';

export type AppointableClubRole =
  | 'faculty_coordinator'
  | 'faculty_advisor'
  | 'club_head'
  | 'senior_core'
  | 'junior_core'
  | 'custom';

export type ApplicationStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn';
export type ApplicationDecision = 'approved' | 'rejected';
export type HandoverStatus = 'pending' | 'accepted' | 'declined' | 'cancelled';
export type HandoverTargetDecision = 'accepted' | 'declined';
export type HandoverDecision = HandoverTargetDecision;

export interface PageOut<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface ClubSummary {
  id: string;
  college_id: string;
  name: string;
  slug: string;
  short_tagline: string | null;
  category: string;
  ticket_color: string | null;
  logo_file_id: string | null;
  payments_disabled: boolean;
  is_active: boolean;
  joining_mode: ClubJoiningMode;
  follower_count: number;
  member_count: number;
  is_following: boolean;
  my_roles: ClubRoleName[];
  last_visited_at: string | null;
}

export interface ClubDetail extends ClubSummary {
  description: string;
  application_form_json: Record<string, unknown>[];
  my_pending_application_id: string | null;
  created_by_user_id: string;
  created_at: string;
  updated_at: string;
}

export interface ClubApplication {
  id: string;
  college_id: string;
  club_id: string;
  club_name: string | null;
  user_id: string;
  applicant_name: string | null;
  applicant_email: string | null;
  answers_json: Record<string, unknown>;
  status: ApplicationStatus;
  reviewed_by_user_id: string | null;
  review_note: string | null;
  created_at: string;
  reviewed_at: string | null;
}

export interface ClubRole {
  id: string;
  college_id: string;
  club_id: string;
  club_name: string | null;
  user_id: string;
  user_name: string | null;
  user_email: string | null;
  user_role: string | null;
  role: ClubRoleName;
  custom_title: string | null;
  permissions_json: Record<string, never>;
  created_at: string;
  removed_at: string | null;
  removal_reason: string | null;
}

export interface ClubHandover {
  id: string;
  college_id: string;
  club_id: string;
  club_name: string | null;
  from_user_id: string;
  to_user_id: string;
  status: HandoverStatus;
  note: string | null;
  created_at: string;
  responded_at: string | null;
}
