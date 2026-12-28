export interface EventItem {
  id: string;
  college_id: string;
  club_id: string;
  club_name: string | null;
  title: string;
  description: string;
  category: string;
  venue: string;
  delivery_mode?: 'offline' | 'online' | 'hybrid';
  eligibility_text?: string;
  conflict_override_reason?: string | null;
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
  form_schema_json: Record<string, unknown>[];
  tags?: string[];
  external_reg_url?: string | null;
  reg_open_at?: string | null;
  reg_close_at?: string | null;
  has_poster?: boolean;
  is_bookmarked: boolean;
  my_registration_status: string | null;
  my_registration_id: string | null;
  created_at: string;
}

export interface PaymentOrder {
  id: string;
  registration_id: string;
  provider: string;
  provider_order_id: string;
  amount_paise: number;
  currency: string;
  status: string;
  razorpay_key_id: string | null;
}

export interface EventRegistration {
  id: string;
  event_id: string;
  event_title: string | null;
  user_id: string;
  user_name: string | null;
  user_email: string | null;
  team_id: string | null;
  status: string;
  answers_json: Record<string, unknown>;
  sheet_notes: string | null;
  reservation_expires_at: string | null;
  amount_paise: number;
  od_marked: boolean;
  qr_payload: string | null;
  payment_order: PaymentOrder | null;
  created_at: string;
}

export interface WalletTicket {
  registration_id: string;
  event_id: string;
  event_title: string;
  club_name: string;
  venue: string;
  start_at: string;
  end_at: string;
  status: string;
  amount_paise: number;
  currency: string;
  od_eligible: boolean;
  od_marked: boolean;
  attended: boolean;
  qr_payload: string;
  accent_color: string | null;
}

export interface TeamItem {
  id: string;
  event_id: string;
  name: string;
  leader_user_id: string;
  invite_code: string;
  member_ids: string[];
}

export function formatPrice(pricePaise: number, currency = 'INR'): string {
  if (pricePaise <= 0) return 'FREE';
  return `${currency === 'INR' ? '₹' : `${currency} `}${(pricePaise / 100).toFixed(pricePaise % 100 === 0 ? 0 : 2)}`;
}
