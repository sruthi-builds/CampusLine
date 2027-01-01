import React from 'react';
import {
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { formatCollegeTime, formatRupees } from '../api/http';
import type { FestPassPurchaseOut } from '../api/types';
import { useTheme } from '../theme/ThemeContext';
import { QrCodeSvg } from './QrCodeSvg';

interface Props {
  visible: boolean;
  passItem: FestPassPurchaseOut | null;
  timezone: string;
  fallbackHolderName?: string;
  fallbackHolderEmail?: string;
  onClose: () => void;
  onCheckPaymentStatus?: (purchase: FestPassPurchaseOut) => void;
  onReleasePendingHold?: (purchase: FestPassPurchaseOut) => void;
}

export function getFestPassBadge(passItem: FestPassPurchaseOut): {
  label: string;
  color: string;
} {
  const state = (passItem.pass_state || passItem.status || '').toLowerCase();
  switch (state) {
    case 'valid':
    case 'confirmed':
      return { label: 'VALID PASS', color: '#059669' };
    case 'checked_in':
      return { label: 'CHECKED IN', color: '#0284C7' };
    case 'completed':
      return { label: 'COMPLETED', color: '#475569' };
    case 'payment_pending':
    case 'pending_payment':
      return { label: 'PAYMENT PENDING', color: '#D97706' };
    case 'payment_failed':
      return { label: 'PAYMENT FAILED', color: '#DC2626' };
    case 'expired':
      return { label: 'EXPIRED', color: '#B91C1C' };
    case 'cancelled':
      return { label: 'CANCELLED', color: '#64748B' };
    case 'refunded':
      return { label: 'REFUNDED', color: '#B45309' };
    default:
      return { label: state.replace(/_/g, ' ').toUpperCase() || 'UNKNOWN', color: '#64748B' };
  }
}

export const FestPassDetailModal: React.FC<Props> = ({
  visible,
  passItem,
  timezone,
  fallbackHolderName,
  fallbackHolderEmail,
  onClose,
  onCheckPaymentStatus,
  onReleasePendingHold,
}) => {
  const { theme } = useTheme();
  if (!passItem) return null;

  const badge = getFestPassBadge(passItem);
  const state = (passItem.pass_state || passItem.status || '').toLowerCase();
  const isConfirmed = passItem.status === 'confirmed';
  const holderName = passItem.holder_name || fallbackHolderName || 'Student';
  const holderEmail = passItem.holder_email || fallbackHolderEmail || '';
  const paymentStatusLabel =
    passItem.status === 'confirmed'
      ? passItem.amount_paise === 0
        ? 'FREE PASS (CONFIRMED)'
        : 'PAID & VERIFIED'
      : passItem.status.replace(/_/g, ' ').toUpperCase();

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View
          style={[
            styles.sheet,
            { backgroundColor: theme.bgElevated, borderColor: theme.border },
          ]}
        >
          <ScrollView showsVerticalScrollIndicator={false}>
            <View style={styles.header}>
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={{ fontSize: 11, fontWeight: '900', color: '#7C3AED', letterSpacing: 1 }}>
                  DIGITAL FEST PASS
                </Text>
                <Text style={{ fontSize: 20, fontWeight: '900', color: theme.text }}>
                  {passItem.fest_name || 'College Fest'}
                </Text>
                <Text style={{ fontSize: 13.5, fontWeight: '700', color: theme.textMuted }}>
                  {passItem.pass_name || 'General Admission Pass'}
                  {passItem.pass_type ? ` · ${passItem.pass_type.replace(/_/g, ' ').toUpperCase()}` : ''}
                </Text>
              </View>
              <TouchableOpacity
                onPress={onClose}
                accessibilityLabel="Close pass details"
                style={[styles.closeBtn, { backgroundColor: theme.bg, borderColor: theme.border }]}
              >
                <Ionicons name="close" size={20} color={theme.text} />
              </TouchableOpacity>
            </View>

            <View style={[styles.statusBanner, { backgroundColor: badge.color + '1A', borderColor: badge.color + '44' }]}>
              <View style={[styles.dot, { backgroundColor: badge.color }]} />
              <Text style={{ color: badge.color, fontWeight: '900', fontSize: 12.5 }}>
                PASS STATUS: {badge.label}
              </Text>
            </View>

            {/* QR Section for Eligible Confirmed Passes */}
            {isConfirmed && passItem.qr_payload ? (
              <View style={[styles.qrCard, { backgroundColor: theme.bg, borderColor: theme.border }]}>
                <View style={styles.qrWhiteBox}>
                  <QrCodeSvg value={passItem.qr_payload} size={196} />
                </View>
                <Text style={{ fontSize: 12, fontWeight: '800', color: theme.text, marginTop: 10 }}>
                  {state === 'checked_in'
                    ? 'Already Checked In at Fest Gate'
                    : 'Show this signed QR at the Fest Entry Gate'}
                </Text>
                <Text
                  selectable
                  style={{
                    fontSize: 10,
                    color: theme.textMuted,
                    marginTop: 4,
                    fontFamily: Platform.OS === 'web' ? 'monospace' : undefined,
                    textAlign: 'center',
                  }}
                >
                  {passItem.qr_payload}
                </Text>
              </View>
            ) : (
              <View style={[styles.qrUnavailable, { backgroundColor: theme.bg, borderColor: theme.border }]}>
                <Ionicons name="qr-code-outline" size={28} color={theme.textMuted} />
                <Text style={{ fontSize: 12.5, fontWeight: '800', color: theme.text }}>
                  QR Code Unavailable
                </Text>
                <Text style={{ fontSize: 12, color: theme.textMuted, textAlign: 'center' }}>
                  {state === 'payment_pending'
                    ? 'Complete Razorpay payment verification to activate your entry QR code.'
                    : 'Only confirmed, active passes generate a scannable entry QR code.'}
                </Text>
              </View>
            )}

            {/* Structured Pass Metadata */}
            <View style={[styles.metaCard, { backgroundColor: theme.bg, borderColor: theme.border }]}>
              <MetaRow label="Pass Holder" value={holderEmail ? `${holderName} (${holderEmail})` : holderName} theme={theme} />
              <MetaRow label="Price" value={formatRupees(passItem.amount_paise)} theme={theme} />
              <MetaRow label="Payment Status" value={paymentStatusLabel} theme={theme} />
              <MetaRow
                label="Purchase Date"
                value={formatCollegeTime(passItem.paid_at || passItem.created_at, timezone)}
                theme={theme}
              />
              {passItem.fest_start_at && (
                <MetaRow
                  label="Event Dates"
                  value={
                    passItem.fest_end_at
                      ? `${formatCollegeTime(passItem.fest_start_at, timezone)} → ${formatCollegeTime(passItem.fest_end_at, timezone)}`
                      : formatCollegeTime(passItem.fest_start_at, timezone)
                  }
                  theme={theme}
                />
              )}
              {passItem.fest_venue ? <MetaRow label="Venue" value={passItem.fest_venue} theme={theme} /> : null}
              <MetaRow
                label="Attendance / Check-In"
                value={
                  passItem.checked_in_at
                    ? `Checked in at ${formatCollegeTime(passItem.checked_in_at, timezone)}`
                    : isConfirmed
                      ? 'Not yet checked in'
                      : 'Not eligible'
                }
                theme={theme}
              />
              {passItem.provider_order_id ? (
                <MetaRow label="Razorpay Order ID" value={passItem.provider_order_id} theme={theme} />
              ) : null}
              {passItem.provider_payment_id ? (
                <MetaRow label="Razorpay Payment ID" value={passItem.provider_payment_id} theme={theme} />
              ) : null}
              {passItem.refund_id ? <MetaRow label="Refund ID" value={passItem.refund_id} theme={theme} /> : null}
              {passItem.failure_reason ? (
                <MetaRow label="Failure Note" value={passItem.failure_reason} theme={theme} />
              ) : null}
            </View>

            {state === 'payment_pending' && passItem.provider_order_id && (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 12 }}>
                {onCheckPaymentStatus && (
                  <TouchableOpacity
                    onPress={() => onCheckPaymentStatus(passItem)}
                    style={[styles.actionBtn, { backgroundColor: theme.primary }]}
                  >
                    <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 13 }}>
                      Verify Payment Status
                    </Text>
                  </TouchableOpacity>
                )}
                {onReleasePendingHold && (
                  <TouchableOpacity
                    onPress={() => onReleasePendingHold(passItem)}
                    style={[styles.actionBtn, { backgroundColor: 'rgba(220,38,38,0.14)' }]}
                  >
                    <Text style={{ color: theme.danger, fontWeight: '900', fontSize: 13 }}>
                      Cancel Pending Hold
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
};

const MetaRow: React.FC<{ label: string; value: string; theme: any }> = ({ label, value, theme }) => (
  <View style={[styles.metaRow, { borderBottomColor: theme.border }]}>
    <Text style={{ fontSize: 11.5, fontWeight: '800', color: theme.textMuted, width: 128 }}>{label}</Text>
    <Text selectable style={{ fontSize: 12.5, fontWeight: '700', color: theme.text, flex: 1, textAlign: 'right' }}>
      {value}
    </Text>
  </View>
);

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.72)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 16,
  },
  sheet: {
    width: '100%',
    maxWidth: 520,
    maxHeight: '90%',
    borderRadius: 24,
    borderWidth: 1,
    padding: 18,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statusBanner: {
    marginTop: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  qrCard: {
    marginTop: 14,
    padding: 16,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
  },
  qrWhiteBox: {
    backgroundColor: '#FFFFFF',
    padding: 12,
    borderRadius: 14,
  },
  qrUnavailable: {
    marginTop: 14,
    padding: 18,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
    gap: 6,
  },
  metaCard: {
    marginTop: 14,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 12,
  },
  metaRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  actionBtn: {
    flex: 1,
    minWidth: 140,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 12,
    alignItems: 'center',
  },
});
