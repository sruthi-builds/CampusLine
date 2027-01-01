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
import { clubsApi } from '../api/services/clubsApi';
import { useTheme } from '../theme/ThemeContext';
import { AuthImage } from './AuthImage';

interface Props {
  visible: boolean;
  clubId: string | null;
  clubName?: string;
  onClose: () => void;
}

interface ScanResultState {
  ok: boolean;
  message?: string;
  studentId?: string;
  name?: string;
  regNumber?: string | null;
  batch?: string | null;
  stream?: string | null;
  specialization?: string | null;
  gradYear?: number | null;
  idVerificationStatus?: string;
  hasIdPhoto?: boolean;
  photoEndpoint?: string | null;
}

export const ClubHeadStudentQrScannerModal: React.FC<Props> = ({
  visible,
  clubId,
  clubName,
  onClose,
}) => {
  const { theme } = useTheme();
  const [permission, requestPermission] = useCameraPermissions();

  const [manualToken, setManualToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ScanResultState | null>(null);
  const lastScannedRef = useRef<{ token: string; ts: number } | null>(null);

  useEffect(() => {
    if (!visible) {
      setResult(null);
      setManualToken('');
      setBusy(false);
      lastScannedRef.current = null;
    }
  }, [visible]);

  const handleScanToken = async (rawToken: string) => {
    const token = rawToken.trim();
    if (!clubId || !token || busy) return;
    const prev = lastScannedRef.current;
    if (prev && prev.token === token && Date.now() - prev.ts < 2500) {
      return;
    }
    lastScannedRef.current = { token, ts: Date.now() };
    setBusy(true);
    setResult(null);
    try {
      const res = await clubsApi.scanStudentIdentityQr(clubId, token);
      setResult({
        ok: true,
        studentId: res.student_id,
        name: res.name,
        regNumber: res.reg_number,
        batch: res.batch,
        stream: res.stream,
        specialization: res.specialization,
        gradYear: res.grad_year,
        idVerificationStatus: res.id_verification_status,
        hasIdPhoto: res.has_id_photo,
        photoEndpoint: res.photo_endpoint,
      });
      setManualToken('');
    } catch (e: any) {
      setResult({
        ok: false,
        message: e?.message || 'Student identity QR verification failed.',
      });
    } finally {
      setBusy(false);
    }
  };

  const resetForNextScan = () => {
    setResult(null);
    setManualToken('');
    lastScannedRef.current = null;
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { backgroundColor: theme.bgElevated, borderColor: theme.border }]}>
          <ScrollView showsVerticalScrollIndicator={false}>
            <View style={styles.header}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 11, fontWeight: '900', color: '#0284C7', letterSpacing: 1 }}>
                  CLUB HEAD IDENTITY VERIFIER
                </Text>
                <Text style={{ fontSize: 18, fontWeight: '900', color: theme.text }}>
                  {clubName || 'Scan Student ID QR'}
                </Text>
              </View>
              <TouchableOpacity
                onPress={onClose}
                accessibilityLabel="Close student identity scanner"
                style={[styles.closeBtn, { backgroundColor: theme.bg, borderColor: theme.border }]}
              >
                <Ionicons name="close" size={20} color={theme.text} />
              </TouchableOpacity>
            </View>

            {/* Camera Section */}
            {!result?.ok && (
              <View style={[styles.cameraBox, { backgroundColor: theme.bg, borderColor: theme.border }]}>
                {permission?.granted ? (
                  <View style={styles.cameraWrap}>
                    <CameraView
                      style={StyleSheet.absoluteFill}
                      facing="back"
                      barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                      onBarcodeScanned={({ data }) => {
                        if (data) void handleScanToken(data);
                      }}
                    />
                    <View style={styles.scanFrame} />
                  </View>
                ) : (
                  <View style={styles.permissionBox}>
                    <Ionicons name="camera-outline" size={32} color={theme.textMuted} />
                    <Text style={{ fontSize: 13, fontWeight: '800', color: theme.text, textAlign: 'center' }}>
                      Camera permission is needed to scan student identity QR codes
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
            )}

            {/* Manual Fallback for Web / Unavailable Camera */}
            {!result?.ok && (
              <View style={[styles.manualBox, { backgroundColor: theme.bg, borderColor: theme.border }]}>
                <Text style={{ fontSize: 12, fontWeight: '900', color: theme.text }}>
                  Manual Token Fallback ({Platform.OS === 'web' ? 'Web / Backup' : 'Backup'})
                </Text>
                <TextInput
                  value={manualToken}
                  onChangeText={setManualToken}
                  placeholder="Paste clid1.<user_id>... student identity QR"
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
                  onPress={() => void handleScanToken(manualToken)}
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
                      Verify & Load Student ID Photo
                    </Text>
                  )}
                </TouchableOpacity>
              </View>
            )}

            {result && (
              <View
                style={[
                  styles.resultBox,
                  {
                    backgroundColor: result.ok ? '#05966914' : '#DC262614',
                    borderColor: result.ok ? '#059669' : '#DC2626',
                  },
                ]}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Ionicons
                    name={result.ok ? 'shield-checkmark' : 'close-circle'}
                    size={22}
                    color={result.ok ? '#059669' : '#DC2626'}
                  />
                  <Text
                    style={{
                      fontSize: 14,
                      fontWeight: '900',
                      color: result.ok ? '#059669' : '#DC2626',
                      flex: 1,
                    }}
                  >
                    {result.ok ? 'Verified CampusLine Student Identity' : result.message}
                  </Text>
                </View>

                {result.ok && (
                  <View style={{ marginTop: 12, gap: 10 }}>
                    {result.hasIdPhoto && result.photoEndpoint ? (
                      <View style={[styles.photoWrap, { borderColor: theme.border, backgroundColor: theme.bg }]}>
                        <AuthImage
                          path={result.photoEndpoint}
                          style={styles.idPhoto}
                          resizeMode="contain"
                          cacheKey={result.studentId}
                        />
                      </View>
                    ) : (
                      <View style={[styles.noPhotoBox, { borderColor: theme.border, backgroundColor: theme.bg }]}>
                        <Ionicons name="id-card-outline" size={28} color={theme.textMuted} />
                        <Text style={{ fontSize: 12, color: theme.textMuted, fontWeight: '700' }}>
                          No college ID photograph on file
                        </Text>
                      </View>
                    )}

                    <View style={{ gap: 4 }}>
                      <Text style={{ fontSize: 17, fontWeight: '900', color: theme.text }}>
                        {result.name}
                      </Text>
                      {result.regNumber && (
                        <Text style={{ fontSize: 13, fontWeight: '800', color: theme.primary }}>
                          Reg No: {result.regNumber}
                        </Text>
                      )}
                      <Text style={{ fontSize: 12.5, color: theme.textMuted }}>
                        {[
                          result.stream,
                          result.specialization,
                          result.batch ? `Batch ${result.batch}` : null,
                          result.gradYear ? `Grad ${result.gradYear}` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ') || 'Student record'}
                      </Text>
                      <Text style={{ fontSize: 11.5, fontWeight: '800', color: '#059669', marginTop: 2 }}>
                        ID Status: {(result.idVerificationStatus || 'verified').toUpperCase()}
                      </Text>
                    </View>

                    <TouchableOpacity
                      onPress={resetForNextScan}
                      style={[styles.primaryBtn, { backgroundColor: theme.primary, marginTop: 4 }]}
                    >
                      <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 13 }}>
                        Scan Next Student
                      </Text>
                    </TouchableOpacity>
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
    maxHeight: '92%',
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
    borderColor: '#0284C7',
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
  photoWrap: {
    borderRadius: 14,
    borderWidth: 1,
    overflow: 'hidden',
    height: 200,
    width: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  idPhoto: {
    width: '100%',
    height: '100%',
  },
  noPhotoBox: {
    borderRadius: 14,
    borderWidth: 1,
    height: 100,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
});
