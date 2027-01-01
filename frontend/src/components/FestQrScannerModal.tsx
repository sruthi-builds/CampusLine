import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Ionicons } from '@expo/vector-icons';
import { formatCollegeTime, getUserTimezone } from '../api/http';
import { festsSocialApi } from '../api/services/festsSocialApi';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';

interface Props {
  visible: boolean;
  festId: string | null;
  festName?: string;
  onClose: () => void;
  onCheckedIn?: () => void;
}

export const FestQrScannerModal: React.FC<Props> = ({
  visible,
  festId,
  festName,
  onClose,
  onCheckedIn,
}) => {
  const { theme } = useTheme();
  const { user } = useAuth();
  const tz = getUserTimezone(user);
  const [permission, requestPermission] = useCameraPermissions();

  const [manualToken, setManualToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    ok: boolean;
    message: string;
    holderName?: string;
    holderEmail?: string;
    passName?: string;
    checkedInAt?: string;
    checkedInBy?: string;
  } | null>(null);
  const lastScannedRef = useRef<{ token: string; ts: number } | null>(null);

  useEffect(() => {
    if (!visible) {
      setResult(null);
      setManualToken('');
      setBusy(false);
    }
  }, [visible]);

  const handleVerifyToken = async (rawToken: string) => {
    const token = rawToken.trim();
    if (!festId || !token || busy) return;
    const prev = lastScannedRef.current;
    if (prev && prev.token === token && Date.now() - prev.ts < 2500) {
      return;
    }
    lastScannedRef.current = { token, ts: Date.now() };
    setBusy(true);
    setResult(null);
    try {
      const res = await festsSocialApi.scanFestPassQr(festId, token);
      setResult({
        ok: true,
        message: 'Check-in recorded successfully!',
        holderName: res.holder_name,
        holderEmail: res.holder_email,
        passName: res.pass_name,
        checkedInAt: res.checked_in_at,
        checkedInBy: res.checked_in_by,
      });
      setManualToken('');
      onCheckedIn?.();
    } catch (e: any) {
      setResult({
        ok: false,
        message: e?.message || 'Fest pass verification failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { backgroundColor: theme.bgElevated, borderColor: theme.border }]}>
          <ScrollView showsVerticalScrollIndicator={false}>
            <View style={styles.header}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 11, fontWeight: '900', color: '#7C3AED', letterSpacing: 1 }}>
                  ORGANIZER FEST GATE SCANNER
                </Text>
                <Text style={{ fontSize: 18, fontWeight: '900', color: theme.text }}>
                  {festName || 'Fest Attendance Scanner'}
                </Text>
              </View>
              <TouchableOpacity
                onPress={onClose}
                accessibilityLabel="Close fest scanner"
                style={[styles.closeBtn, { backgroundColor: theme.bg, borderColor: theme.border }]}
              >
                <Ionicons name="close" size={20} color={theme.text} />
              </TouchableOpacity>
            </View>

            {/* Camera Section */}
            <View style={[styles.cameraBox, { backgroundColor: theme.bg, borderColor: theme.border }]}>
              {permission?.granted ? (
                <View style={styles.cameraWrap}>
                  <CameraView
                    style={StyleSheet.absoluteFill}
                    facing="back"
                    barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                    onBarcodeScanned={({ data }) => {
                      if (data) void handleVerifyToken(data);
                    }}
                  />
                  <View style={styles.scanFrame} />
                </View>
              ) : (
                <View style={styles.permissionBox}>
                  <Ionicons name="camera-outline" size={32} color={theme.textMuted} />
                  <Text style={{ fontSize: 13, fontWeight: '800', color: theme.text, textAlign: 'center' }}>
                    Camera permission is needed to scan student QR passes
                  </Text>
                  <TouchableOpacity
                    onPress={() => void requestPermission()}
                    style={[styles.primaryBtn, { backgroundColor: theme.primary }]}
                  >
                    <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 13 }}>
                      Enable Camera Scanner
                    </Text>
                  </TouchableOpacity>
                </View>
              )}
            </View>

            {/* Manual Fallback for Web / Unavailable Camera */}
            <View style={[styles.manualBox, { backgroundColor: theme.bg, borderColor: theme.border }]}>
              <Text style={{ fontSize: 12, fontWeight: '900', color: theme.text }}>
                Manual Token Fallback ({Platform.OS === 'web' ? 'Web / Dead Phone' : 'Backup'})
              </Text>
              <TextInput
                value={manualToken}
                onChangeText={setManualToken}
                placeholder="Paste clfp1.<purchase_id>... QR token"
                placeholderTextColor={theme.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                style={[
                  styles.input,
                  { color: theme.text, borderColor: theme.border, backgroundColor: theme.bgElevated },
                ]}
              />
              <TouchableOpacity
                disabled={busy || !manualToken.trim()}
                onPress={() => void handleVerifyToken(manualToken)}
                style={[
                  styles.primaryBtn,
                  {
                    backgroundColor: theme.primary,
                    opacity: busy || !manualToken.trim() ? 0.5 : 1,
                  },
                ]}
              >
                {busy ? (
                  <ActivityIndicator color="#FFF" size="small" />
                ) : (
                  <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 13 }}>
                    Verify & Check In Pass
                  </Text>
                )}
              </TouchableOpacity>
            </View>

            {result && (
              <View
                style={[
                  styles.resultBox,
                  {
                    backgroundColor: result.ok ? 'rgba(5,150,105,0.12)' : 'rgba(220,38,38,0.12)',
                    borderColor: result.ok ? '#059669' : '#DC2626',
                  },
                ]}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Ionicons
                    name={result.ok ? 'checkmark-circle' : 'alert-circle'}
                    size={22}
                    color={result.ok ? '#059669' : '#DC2626'}
                  />
                  <Text
                    style={{
                      fontWeight: '900',
                      fontSize: 14,
                      color: result.ok ? '#059669' : '#DC2626',
                      flex: 1,
                    }}
                  >
                    {result.message}
                  </Text>
                </View>
                {result.ok && (
                  <View style={{ gap: 2, marginTop: 4 }}>
                    <Text style={{ color: theme.text, fontWeight: '800', fontSize: 13 }}>
                      {result.holderName} {result.holderEmail ? `(${result.holderEmail})` : ''}
                    </Text>
                    <Text style={{ color: theme.textMuted, fontSize: 12 }}>
                      Pass: {result.passName}
                    </Text>
                    {result.checkedInAt && (
                      <Text style={{ color: theme.textMuted, fontSize: 12 }}>
                        Checked in: {formatCollegeTime(result.checkedInAt, tz)} · Staff: {result.checkedInBy}
                      </Text>
                    )}
                  </View>
                )}
              </View>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
};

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
    maxWidth: 500,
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
  cameraBox: {
    marginTop: 14,
    borderRadius: 18,
    borderWidth: 1,
    overflow: 'hidden',
    minHeight: 210,
    justifyContent: 'center',
  },
  cameraWrap: {
    height: 220,
    justifyContent: 'center',
    alignItems: 'center',
  },
  scanFrame: {
    width: 150,
    height: 150,
    borderWidth: 2,
    borderColor: '#10B981',
    borderRadius: 16,
  },
  permissionBox: {
    padding: 20,
    alignItems: 'center',
    gap: 10,
  },
  manualBox: {
    marginTop: 14,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
    gap: 10,
  },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
  },
  primaryBtn: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 12,
    alignItems: 'center',
  },
  resultBox: {
    marginTop: 14,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
  },
});
