/**
 * CampusLine — Integration 1 Verbatim Backend V1 TypeScript Contracts.
 *
 * Strictly mirrors `CampusLine-Sruthi-backend-audit/backend/app/schemas/` and
 * inline router response serializers. Do NOT add legacy V0 aliases here.
 */

// ---------------------------------------------------------------------------
// Global Roles, Account Statuses & Pagination
// ---------------------------------------------------------------------------

export type UserRole = 'founder' | 'college_admin' | 'faculty' | 'student';

export type UserStatus =
  | 'active'
  | 'pending_id'
  | 'id_review'
  | 'retake'
  | 'rejected'
  | 'disabled'
  | 'graduated'
  | 'pending_activation';

export type ClubRoleName =
  | 'faculty_coordinator'
  | 'faculty_advisor'
  | 'club_head'
  | 'senior_core'
  | 'junior_core'
  | 'custom'
  | 'member';

export type AppointableClubRole = Exclude<ClubRoleName, 'member'>;
export type ClubJoiningMode = 'open' | 'application';
export type ApplicationStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn';
export type HandoverStatus = 'pending' | 'accepted' | 'declined' | 'cancelled';

export type EventTimeFilter = 'all' | 'today' | 'this_week' | 'later';
export type EventDeliveryMode = 'offline' | 'online' | 'hybrid';

export type RegistrationStatus =
  | 'pending_payment'
  | 'confirmed'
  | 'waitlisted'
  | 'waitlist_offered'
  | 'cancelled'
  | 'refunded'
  | 'expired';

export type AllowedDomainRole = 'both' | 'student' | 'faculty' | 'college_admin';

export interface PageOut<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

// ---------------------------------------------------------------------------
// Auth, College, User & Responsibilities
// ---------------------------------------------------------------------------

export interface CollegeOut {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  city: string | null;
  is_active: boolean;
  verification_suspended: boolean;
  is_verified: boolean;
  verification_state: 'verified' | 'unverified' | 'suspended';
}

export interface StudentProfileOut {
  reg_number: string;
  batch: string;
  grad_year: number;
  stream: string;
  stream_other_text: string | null;
  specialization: string | null;
  class_section: string | null;
}

export interface FacultyProfileOut {
  title: string | null;
  employee_id: string;
  kind: 'faculty' | 'management' | string;
  department: string;
  designation: string;
  designation_other_text: string | null;
}

export interface UserOut {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  status: UserStatus;
  college_id: string | null;
  college: CollegeOut | null;
  email_verified_at: string | null;
  disabled_reason: string | null;
  student_profile: StudentProfileOut | null;
  faculty_profile: FacultyProfileOut | null;
  is_college_admin: boolean;
  created_at: string;
}

export interface TokenResponse {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_at: string;
  user: UserOut;
}

export interface PublicDomainOut {
  domain: string;
  college_name: string;
  timezone: string;
  allowed_role: AllowedDomainRole;
}

export interface RegisterPendingResponse {
  message: string;
  expires_in_minutes: number;
  uses_deep_link?: boolean;
  dev_verification_hint?: string | null;
}

export interface StudentRegisterRequest {
  name: string;
  email: string;
  password: string;
  reg_number: string;
  batch: string;
  grad_year: number;
  stream: string;
  stream_other_text?: string | null;
  specialization?: string | null;
  class_section?: string | null;
}

export interface FacultyRegisterRequest {
  title?: string | null;
  name: string;
  email: string;
  password: string;
  employee_id: string;
  kind: 'faculty' | 'management';
  department: string;
  designation: string;
  designation_other_text?: string | null;
}

export interface ClubResponsibilityItem {
  id: string;
  club_id: string;
  club_name: string;
  role: ClubRoleName;
  custom_title: string | null;
  delegated_permissions: Record<string, boolean>;
  effective_capabilities: string[];
}

export interface VerticalMembershipItem {
  team_id: string;
  team_name: string;
  club_id: string;
  club_name: string;
  position: string;
  forum_id: string | null;
  delegated_permissions: Record<string, boolean>;
}

export interface EventScannerDutyItem {
  scanner_id: string;
  event_id: string;
  event_title: string;
  club_id: string;
  club_name: string;
  venue: string;
  start_at: string;
}

export interface ResponsibilitiesOut {
  primary_role: UserRole;
  is_primary_college_admin: boolean;
  club_roles: ClubResponsibilityItem[];
  vertical_memberships: VerticalMembershipItem[];
  event_scanner_duties: EventScannerDutyItem[];
  pending_role_invitations: number;
  pending_team_invitations: number;
  can_manage_any_events: boolean;
  can_scan_any_events: boolean;
}

// ---------------------------------------------------------------------------
// Identity Verification
// ---------------------------------------------------------------------------

export interface VerificationSubmissionOut {
  id: string;
  mode: 'id_card_only' | 'id_and_selfie' | string;
  status: 'pending' | 'approved' | 'rejected' | 'retake' | string;
  auto_decision: string | null;
  review_reason: string | null;
  checks: Record<string, any> | null;
  created_at: string;
  reviewed_at: string | null;
}

export interface VerificationStatusOut {
  user_role: UserRole;
  user_status: UserStatus;
  id_submitted: boolean;
  id_photo_locked: boolean;
  can_replace_avatar: boolean;
  college_verified: boolean;
  college_verification_state: 'verified' | 'unverified' | 'suspended';
  verification_suspended: boolean;
  latest_submission: VerificationSubmissionOut | null;
}

export interface VerificationSubmitOut {
  id: string;
  mode: string;
  user_status: UserStatus;
  verification_status: string;
  has_id_image: boolean;
  id_photo_locked: boolean;
  can_replace_avatar: boolean;
  checks: Record<string, any>;
  message: string;
}

// ---------------------------------------------------------------------------
// Clubs, Roles, Applications, Handovers, Invitations & Verticals
// ---------------------------------------------------------------------------

export interface ClubSummaryOut {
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
  approval_status?: 'pending_approval' | 'approved' | 'rejected' | string;
  verticals_configured?: boolean;
  verticals_configured_at?: string | null;
  follower_count: number;
  member_count: number;
  is_following: boolean;
  my_roles: ClubRoleName[];
  last_visited_at: string | null;
}

export type ClubApplicationFormFieldType =
  | 'text'
  | 'textarea'
  | 'short_text'
  | 'long_text'
  | 'number'
  | 'boolean'
  | 'checkbox'
  | 'select'
  | 'single_select'
  | 'radio'
  | 'multi_select'
  | string;

export type ClubApplicationFormOption = string | { value: string; label?: string };

export interface ClubApplicationFormField {
  id?: string;
  key?: string;
  name?: string;
  label?: string;
  type?: ClubApplicationFormFieldType;
  required?: boolean;
  max_length?: number;
  options?: ClubApplicationFormOption[];
  placeholder?: string;
}

export type ClubApplicationAnswerValue = string | number | boolean | string[];

export interface ClubApplicationCreateRequest {
  answers_json: Record<string, ClubApplicationAnswerValue>;
}

export interface ClubDetailOut extends ClubSummaryOut {
  description: string;
  application_form_json: ClubApplicationFormField[];
  my_pending_application_id: string | null;
  created_by_user_id: string;
  created_at: string;
  updated_at: string;
}

export interface ClubRoleOut {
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
  permissions_json: Record<string, boolean>;
  created_at: string;
  removed_at: string | null;
  removal_reason: string | null;
}

export interface ClubApplicationOut {
  id: string;
  college_id: string;
  club_id: string;
  club_name: string | null;
  user_id: string;
  applicant_name: string | null;
  applicant_email: string | null;
  answers_json: Record<string, any>;
  status: ApplicationStatus;
  reviewed_by_user_id: string | null;
  review_note: string | null;
  created_at: string;
  reviewed_at: string | null;
}

export interface ClubHandoverOut {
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

export interface ClubRoleInvitationOut {
  id: string;
  club_id: string;
  club_name?: string | null;
  to_user_id?: string;
  to_user_name?: string | null;
  to_user_email?: string | null;
  from_user_id?: string | null;
  from_user_name?: string | null;
  from_name?: string | null;
  role: AppointableClubRole;
  custom_title: string | null;
  note: string | null;
  permissions_json?: Record<string, boolean>;
  status: 'pending' | 'accepted' | 'declined' | 'cancelled' | string;
  created_at: string;
  responded_at?: string | null;
}

export interface ClubTeamOut {
  id: string;
  club_id: string;
  name: string;
  description: string;
  parent_vertical_id: string | null;
  forum_id: string | null;
  members?: Array<{
    user_id: string;
    user_name?: string;
    user_email?: string;
    position: string;
    status: string;
    permissions_json: Record<string, boolean>;
  }>;
  created_at?: string;
}

// ---------------------------------------------------------------------------
// Events, Registrations, Teams, Sheets, Attendance & Payments
// ---------------------------------------------------------------------------

export interface EventOut {
  id: string;
  college_id: string;
  club_id: string;
  club_name: string | null;
  parent_event_id: string | null;
  title: string;
  description: string;
  category: string;
  venue: string;
  delivery_mode: EventDeliveryMode;
  eligibility_text: string;
  conflict_override_reason: string | null;
  start_at: string;
  end_at: string;
  capacity: number;
  seats_taken: number;
  seats_remaining: number;
  waitlist_count: number;
  price_paise: number;
  currency: string;
  is_team_event: boolean;
  team_min_size: number;
  team_max_size: number;
  waitlist_enabled: boolean;
  od_eligible: boolean;
  refund_allowed: boolean;
  refund_cutoff_hours: number;
  is_published: boolean;
  is_cancelled: boolean;
  accent_color: string | null;
  form_schema_json: Array<Record<string, any>>;
  tags: string[];
  external_reg_url: string | null;
  reg_open_at: string | null;
  reg_close_at: string | null;
  has_poster: boolean;
  is_bookmarked: boolean;
  my_registration_status: RegistrationStatus | null;
  my_registration_id: string | null;
  created_at: string;
}

export interface EventCreateRequest {
  club_id: string;
  parent_event_id?: string | null;
  title: string;
  description?: string;
  category?: string;
  venue?: string;
  delivery_mode?: EventDeliveryMode;
  eligibility_text?: string;
  conflict_override_reason?: string | null;
  start_at: string;
  end_at: string;
  capacity: number;
  price_paise?: number;
  currency?: string;
  is_team_event?: boolean;
  team_min_size?: number;
  team_max_size?: number;
  waitlist_enabled?: boolean;
  od_eligible?: boolean;
  refund_allowed?: boolean;
  refund_cutoff_hours?: number;
  is_published?: boolean;
  accent_color?: string | null;
  form_schema_json?: Array<Record<string, any>>;
  tags?: string[];
  external_reg_url?: string | null;
  reg_open_at?: string | null;
  reg_close_at?: string | null;
}

export interface EventUpdateRequest {
  parent_event_id?: string | null;
  title?: string | null;
  description?: string | null;
  category?: string | null;
  venue?: string | null;
  delivery_mode?: EventDeliveryMode | null;
  eligibility_text?: string | null;
  conflict_override_reason?: string | null;
  start_at?: string | null;
  end_at?: string | null;
  capacity?: number | null;
  price_paise?: number | null;
  waitlist_enabled?: boolean | null;
  od_eligible?: boolean | null;
  refund_allowed?: boolean | null;
  refund_cutoff_hours?: number | null;
  is_published?: boolean | null;
  is_cancelled?: boolean | null;
  accent_color?: string | null;
  tags?: string[] | null;
  external_reg_url?: string | null;
  reg_open_at?: string | null;
  reg_close_at?: string | null;
}

export interface EventConflictItem {
  type?: string;
  kind?: string;
  event_id?: string;
  fest_id?: string;
  title?: string;
  name?: string;
  venue?: string;
  start_at?: string;
  end_at?: string;
  message?: string;
}

export interface EventConflictCheckOut {
  has_conflicts: boolean;
  conflicts: EventConflictItem[];
}

export interface TeamOut {
  id: string;
  event_id: string;
  name: string;
  leader_user_id: string;
  invite_code: string;
  member_ids: string[];
}

export interface PaymentOrderOut {
  id: string;
  registration_id: string;
  provider: string;
  provider_order_id: string;
  amount_paise: number;
  currency: string;
  status: string;
  razorpay_key_id: string | null;
}

export interface RegistrationOut {
  id: string;
  event_id: string;
  event_title: string | null;
  user_id: string;
  user_name: string | null;
  user_email: string | null;
  team_id: string | null;
  status: RegistrationStatus;
  answers_json: Record<string, any>;
  sheet_notes: string | null;
  reservation_expires_at: string | null;
  amount_paise: number;
  od_marked: boolean;
  qr_payload: string | null;
  payment_order: PaymentOrderOut | null;
  created_at: string;
}

export interface SheetVersionOut {
  id: string;
  event_id: string;
  version_number: number;
  note: string | null;
  created_at: string;
}

export interface EventAnalyticsOut {
  event_id: string;
  title: string;
  capacity: number;
  is_paid: boolean;
  total_applications: number;
  total_registration_records: number;
  pending_payment_registrations: number;
  waitlist_offered_registrations: number;
  pending_applications: number;
  confirmed_registrations: number;
  attended_count: number;
  cancelled_registrations: number;
  waitlisted_registrations: number;
  refunded_registrations: number;
}

export interface AdminEventOverviewOut {
  id: string;
  title: string;
  club_id: string;
  club_name: string;
  venue: string;
  start_at: string;
  end_at: string;
  capacity: number;
  is_paid: boolean;
  is_published: boolean;
  od_eligible?: boolean;
  confirmed_registrations: number;
  attended_count: number;
  od_marked_count?: number;
  pending_payment_registrations: number;
  waitlist_offered_registrations: number;
  pending_registrations: number;
  waitlisted_registrations: number;
  cancelled_registrations: number;
  refunded_registrations: number;
  total_registration_records: number;
  total_registrations: number;
}

export interface FacultyCoordinatedClubOut {
  id: string;
  name: string;
  category: string;
  roles: string[];
  event_count: number;
  upcoming_event_count: number;
  confirmed_registrations: number;
}

export interface FacultyActivityTotalsOut {
  clubs_count: number;
  events_count: number;
  upcoming_events_count: number;
  fests_count: number;
  confirmed_registrations: number;
  pending_payment_registrations: number;
  waitlist_offered_registrations: number;
  waitlisted_registrations: number;
  cancelled_registrations: number;
  refunded_registrations: number;
  attended_count: number;
  od_marked_count?: number;
  total_registration_records: number;
}

export interface FacultyOverviewEventOut {
  id: string;
  title: string;
  category: string;
  club_id: string;
  club_name: string;
  venue: string;
  start_at: string;
  end_at: string;
  is_upcoming: boolean;
  is_published: boolean;
  is_paid: boolean;
  od_eligible?: boolean;
  capacity: number;
  confirmed_registrations: number;
  attended_count: number;
  od_marked_count?: number;
  pending_payment_registrations: number;
  waitlist_offered_registrations: number;
  waitlisted_registrations: number;
  cancelled_registrations: number;
  refunded_registrations: number;
  total_registration_records: number;
}

export interface FacultyOverviewFestOut {
  id: string;
  name: string;
  start_at: string;
  end_at: string;
  reg_close_at: string | null;
  is_upcoming: boolean;
  is_published: boolean;
  sub_event_count: number;
  pass_confirmed: number;
  pass_pending_payment: number;
  pass_cancelled: number;
  pass_refunded: number;
}

export interface FacultyActivityOverviewOut {
  coordinated_clubs: FacultyCoordinatedClubOut[];
  totals: FacultyActivityTotalsOut;
  events: FacultyOverviewEventOut[];
  fests: FacultyOverviewFestOut[];
}

export interface AttendanceSessionOut {
  id: string;
  event_id: string;
  name: string;
  is_open: boolean;
  created_at: string;
}

export interface AttendanceRecordOut {
  id: string;
  session_id: string;
  registration_id: string;
  user_name: string | null;
  user_email: string | null;
  student_reg_number: string | null;
  student_stream: string | null;
  student_batch: string | null;
  has_id_image: boolean;
  id_image_path: string | null;
  method: string;
  scanned_at: string;
}

export interface EventScannerOut {
  id: string;
  event_id: string;
  user_id: string;
  user_name: string;
  user_email: string;
  user_role: string;
  assigned_by_user_id: string | null;
  created_at: string;
}

export interface PaymentConfirmResponse {
  status: 'confirmed';
  registration_id?: string;
  event_id?: string;
  qr_payload?: string;
  purchase_id?: string;
}

export interface PaymentStatusOut {
  kind: 'event' | 'fest';
  provider_order_id: string;
  status: string;
  confirmed: boolean;
  registration_id?: string;
  registration_status?: RegistrationStatus | null;
  event_id?: string | null;
  purchase_id?: string;
  pass_id?: string;
  amount_paise: number;
  currency: string;
}

// ---------------------------------------------------------------------------
// Wallet & Transactions
// ---------------------------------------------------------------------------

export interface WalletTicketOut {
  registration_id: string;
  event_id: string;
  event_title: string;
  club_name: string;
  venue: string;
  start_at: string;
  end_at: string;
  status: string;
  ticket_state: 'valid' | 'used' | 'cancelled' | 'refunded' | string;
  amount_paise: number;
  currency: string;
  od_eligible: boolean;
  od_marked: boolean;
  attended: boolean;
  qr_payload: string;
  accent_color: string | null;
}

export interface PaymentTransactionOut {
  id: string;
  registration_id: string;
  event_id: string;
  event_title: string;
  provider: string;
  provider_order_id: string;
  provider_payment_id: string | null;
  amount_paise: number;
  currency: string;
  status: string;
  refund_id: string | null;
  paid_at: string | null;
  refunded_at: string | null;
  created_at: string;
}

// ---------------------------------------------------------------------------
// Forums, Consent DMs, Social Blocks, Directory & Notifications
// ---------------------------------------------------------------------------

export type ForumType =
  | 'general'
  | 'club_members'
  | 'organizing'
  | 'vertical'
  | 'student_coordinators'
  | 'faculty_coordinators'
  | 'college_faculty'
  | string;

export interface ForumOut {
  id: string;
  club_id: string | null;
  name: string;
  description: string;
  visibility: 'public' | 'private_visible' | 'private_hidden';
  posting_policy: 'everyone' | 'admins_only';
  forum_type: ForumType;
  is_member: boolean;
  is_admin: boolean;
  can_join_open: boolean;
  unread_count: number;
}

export interface ForumMessageOut {
  id: string;
  forum_id?: string;
  sender_user_id: string;
  sender_name: string;
  body: string;
  created_at: string;
  deduplicated?: boolean;
}

export interface ForumMemberOut {
  user_id: string;
  name: string;
  email: string;
  role: string;
  joined_at?: string;
}

export interface DmSearchUserOut {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  has_avatar: boolean;
  dm_status: 'none' | 'pending_sent' | 'pending_received' | 'accepted' | 'blocked';
  thread_id: string | null;
  request_id: string | null;
}

export interface DmRequestOut {
  id: string;
  direction?: 'incoming' | 'outgoing';
  peer_id?: string;
  peer_name?: string;
  peer_email?: string;
  peer_role?: string;
  peer_active?: boolean;
  sender_user_id?: string;
  sender_name?: string;
  sender_email?: string;
  sender_role?: string;
  recipient_user_id?: string;
  recipient_name?: string;
  recipient_email?: string;
  recipient_role?: string;
  initial_message: string | null;
  status: 'pending' | 'accepted' | 'rejected' | 'cancelled' | string;
  thread_id: string | null;
  created_at: string;
  responded_at: string | null;
}

export interface DmThreadOut {
  id: string;
  peer_id: string;
  peer_name: string;
  peer_email: string;
  peer_role: string;
  peer_active: boolean;
  has_avatar: boolean;
  is_blocked: boolean;
  last_message: string | null;
  last_message_at: string;
  last_sender_id: string | null;
  unread_count: number;
}

export interface DmMessageOut {
  id: string;
  thread_id?: string;
  dm_thread_id?: string;
  sender_user_id: string;
  sender_name: string;
  body: string;
  attachments?: Array<Record<string, any>>;
  is_read?: boolean;
  created_at: string;
}

export interface BlockedUserOut {
  user_id: string;
  name: string;
  email?: string;
  role?: string;
  created_at?: string;
}

export interface DirectoryUserOut {
  id: string;
  name: string;
  role: UserRole;
  email: string;
}

export interface NotificationOut {
  id: string;
  category: string;
  title: string;
  body: string;
  data: Record<string, any> | null;
  read_at: string | null;
  created_at: string;
}

export interface NotificationPreferencesOut {
  in_app_enabled: boolean;
  email_enabled: boolean;
  event_reminders_enabled: boolean;
  club_updates_enabled: boolean;
  forum_mentions_enabled: boolean;
}

// ---------------------------------------------------------------------------
// College Admin Workspace (Bulk Import, Students, Faculty, Policy, Review Queue, Domains)
// ---------------------------------------------------------------------------

export interface BulkImportRowOut {
  id: string;
  row_number: number;
  email: string | null;
  reg_number: string | null;
  name: string | null;
  batch: string | null;
  grad_year: number | null;
  stream: string | null;
  specialization: string | null;
  class_section: string | null;
  is_valid: boolean;
  status: string;
  errors: string[];
  provisioned_user_id: string | null;
  activation_sent_at: string | null;
}

export interface BulkImportBatchOut {
  id: string;
  filename: string;
  file_format: string;
  status: string;
  total_rows: number;
  valid_rows: number;
  invalid_rows: number;
  provisioned_rows: number;
  created_at: string;
  committed_at: string | null;
  rows?: BulkImportRowOut[];
}

export interface CollegeAdminStudentOut {
  id: string;
  name: string;
  email: string;
  status: UserStatus;
  reg_number: string | null;
  batch: string | null;
  grad_year: number | null;
  stream: string | null;
  email_verified_at: string | null;
  disabled_reason: string | null;
}

export interface CollegeAdminFacultyOut {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  status: UserStatus;
  disabled_reason: string | null;
}

export interface CollegePolicyOut {
  college_id: string;
  student_reg_regex: string | null;
  faculty_emp_regex: string | null;
  student_id_prefix: string | null;
  faculty_id_prefix: string | null;
  eligible_grad_year_min: number | null;
  eligible_grad_year_max: number | null;
  require_id_verification_self_reg: boolean;
  require_id_verification_bulk: boolean;
  auto_approve_enabled: boolean;
}

export interface CollegeReviewQueueItemOut {
  id: string;
  status: 'pending' | 'approved' | 'rejected' | 'retake' | string;
  auto_decision: string | null;
  review_reason: string | null;
  user_id: string;
  user_name: string;
  user_email: string;
  user_role: string;
  created_at: string;
}

export interface CollegeAdminDomainOut {
  id: string;
  domain: string;
  is_active: boolean;
  allowed_role: AllowedDomainRole;
}

// ---------------------------------------------------------------------------
// Founder Console & Institution Applications
// ---------------------------------------------------------------------------

export interface FounderDomainOut {
  id: string;
  domain: string;
  is_active: boolean;
  college_id: string;
  college_name: string;
  college_slug: string;
  college_timezone: string;
  college_city: string | null;
}

export interface FounderIdQueueItemOut {
  id: string;
  mode: string;
  status: 'pending' | 'approved' | 'rejected' | 'retake' | string;
  auto_decision: string | null;
  capture_source: string | null;
  liveness_prompt: string | null;
  liveness_confirmed: boolean;
  checks: Record<string, any> | null;
  review_reason: string | null;
  created_at: string;
  reviewed_at: string | null;
  user: {
    id: string;
    name: string;
    email: string;
    role: UserRole;
    status: UserStatus;
    college_name: string;
  };
  id_card_file_id: string;
  selfie_file_id: string | null;
}

export interface FounderReportOut {
  id: string;
  target_type: string;
  target_id: string;
  target_name: string | null;
  target_email: string | null;
  reporter_name: string | null;
  reason: string;
  details: string | null;
  reported_message_snapshot:
    | string
    | {
        message_id?: string;
        sender_user_id?: string;
        sender_name?: string;
        body?: string;
        forum_id?: string | null;
        dm_thread_id?: string | null;
        created_at?: string;
        [key: string]: any;
      }
    | null;
  status: 'open' | 'reviewed' | 'actioned' | 'dismissed' | string;
  resolution_note: string | null;
  created_at: string;
  resolved_at: string | null;
}

export interface FounderAuditLogsOut {
  audit_logs: Array<{
    id: string;
    action: string;
    entity_type: string;
    entity_id: string | null;
    actor_user_id: string | null;
    college_id: string | null;
    metadata: Record<string, any> | null;
    created_at: string;
  }>;
  id_file_access_logs: Array<{
    id: string;
    file_id: string;
    viewer_user_id: string;
    reason: string;
    ip_address: string | null;
    created_at: string;
  }>;
}

export interface InstitutionOnboardingDocumentOut {
  id: string;
  doc_kind: string;
  original_filename: string;
  content_type: string;
  byte_size: number;
  created_at: string;
}

export interface InstitutionApplicationOut {
  id: string;
  institution_name: string;
  college_slug: string | null;
  city: string;
  state_region: string | null;
  country: string;
  timezone: string;
  website_url: string | null;
  official_domains: Array<{ domain: string; allowed_role: AllowedDomainRole }>;
  applicant_name: string;
  applicant_email: string;
  applicant_department: string;
  applicant_designation: string;
  status: 'pending' | 'approved' | 'rejected' | string;
  review_note: string | null;
  documents: InstitutionOnboardingDocumentOut[];
  created_at: string;
  reviewed_at: string | null;
  // Founder-only fields
  applicant_title?: string | null;
  applicant_employee_id?: string | null;
  applicant_phone?: string | null;
  applicant_note?: string | null;
  approved_college_id?: string | null;
  approved_admin_user_id?: string | null;
  document_count?: number;
}

export interface FounderCollegePrimaryAdminRowOut {
  college_id: string;
  college_name: string;
  college_slug: string;
  is_active: boolean;
  verification_suspended: boolean;
  primary_admin: {
    appointment_id: string;
    user_id: string;
    name: string;
    email: string;
    user_status: string;
    reason: string | null;
    since: string;
  } | null;
  additional_admins: Array<{
    appointment_id: string;
    user_id: string;
    name: string;
    email: string;
    user_status: string;
  }>;
}

export interface FounderCollegeAdminRequestOut {
  id: string;
  college_id: string;
  college_name: string;
  user_id: string;
  user_name: string;
  user_email: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected' | string;
  review_note: string | null;
  created_at: string;
  verification_suspended: boolean;
}

export interface FestPassPurchaseOut {
  id: string;
  pass_id: string;
  pass_name?: string;
  fest_id?: string;
  fest_name?: string;
  fest_start_at?: string;
  fest_end_at?: string;
  fest_venue?: string;
  holder_name?: string;
  holder_email?: string;
  status: RegistrationStatus | string;
  pass_state?:
    | 'payment_pending'
    | 'payment_failed'
    | 'valid'
    | 'checked_in'
    | 'completed'
    | 'expired'
    | 'cancelled'
    | 'refunded'
    | string;
  amount_paise: number;
  selected_event_ids?: string[];
  qr_payload?: string | null;
  provider?: string | null;
  provider_order_id?: string | null;
  provider_payment_id?: string | null;
  pass_type?: string;
  refund_id?: string | null;
  failure_reason?: string | null;
  reservation_expires_at?: string | null;
  paid_at?: string | null;
  checked_in_at?: string | null;
  created_at: string;
}

// ---------------------------------------------------------------------------
// Sync WebSocket Domains
// ---------------------------------------------------------------------------

export type SyncDomain =
  | 'clubs'
  | 'events'
  | 'forums'
  | 'dm'
  | 'wallet'
  | 'notifications'
  | 'responsibilities'
  | 'fests';

export interface SyncEventFrame {
  type: 'ready' | 'pong' | 'sync';
  domains?: SyncDomain[];
  club_id?: string | null;
  event_id?: string | null;
}
