import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { formatCollegeTime, getUserTimezone } from '../api/http';
import { pickLocalFile } from '../api/multipart';
import { collegeAdminApi } from '../api/services/collegeAdminApi';
import type { BulkImportBatchOut } from '../api/types';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';

/**
 * 2D Liquid Glass Bulk Student CSV / XLSX Import Panel (College Admin — I1-C2).
 * Uses Expo SDK 58 `File.pickFileAsync` on iOS/Android & `<input type="file">` on Web.
 */
export const BulkImportPanel: React.FC = () => {
  const { theme } = useTheme();
  const { user } = useAuth();
  const tz = getUserTimezone(user);

  const [batches, setBatches] = useState<BulkImportBatchOut[]>([]);
  const [activeBatch, setActiveBatch] = useState<BulkImportBatchOut | null>(null);
  const [busy, setBusy] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const loadBatches = useCallback(async () => {
    try {
      const list = await collegeAdminApi.listImports();
      setBatches(list);
    } catch {}
  }, []);

  useEffect(() => {
    void loadBatches();
  }, [loadBatches]);

  const handleUploadPreview = async () => {
    setMsg(null);
    try {
      const picked = await pickLocalFile({
        acceptWeb: '.csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        mimeTypesNative: [
          'text/csv',
          'text/comma-separated-values',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'application/vnd.ms-excel',
        ],
      });
      if (!picked) return;
      setBusy(true);
      const preview = await collegeAdminApi.previewImport(picked);
      setActiveBatch(preview);
      setMsg({
        kind: 'ok',
        text: `Validated ${preview.total_rows} rows: ${preview.valid_rows} valid, ${preview.invalid_rows} invalid.`,
      });
      await loadBatches();
    } catch (e: any) {
      setMsg({ kind: 'error', text: e.message || 'Import preview failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleCommit = async () => {
    if (!activeBatch) return;
    setCommitting(true);
    setMsg(null);
    try {
      const committed = await collegeAdminApi.commitImport(activeBatch.id);
      setActiveBatch(committed);
      setMsg({
        kind: 'ok',
        text: `Committed batch: ${committed.provisioned_rows} student(s) provisioned & activation emails queued.`,
      });
      await loadBatches();
    } catch (e: any) {
      setMsg({ kind: 'error', text: e.message || 'Commit failed.' });
    } finally {
      setCommitting(false);
    }
  };

  const handleOpenBatch = async (batchId: string) => {
    setBusy(true);
    setMsg(null);
    try {
      const detail = await collegeAdminApi.getImportDetail(batchId);
      setActiveBatch(detail);
    } catch (e: any) {
      setMsg({ kind: 'error', text: e.message || 'Could not load batch details.' });
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadErrors = async (format: 'csv' | 'xlsx') => {
    if (!activeBatch) return;
    try {
      await collegeAdminApi.downloadImportErrors(activeBatch.id, format);
      setMsg({ kind: 'ok', text: `Downloaded error report (${format.toUpperCase()}).` });
    } catch (e: any) {
      setMsg({ kind: 'error', text: e.message || 'Could not download error report.' });
    }
  };

  return (
    <View style={{ gap: 12 }}>
      <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 10 }]}>
        <Text style={{ fontWeight: '900', fontSize: 16, color: theme.text }}>
          Bulk Student Onboarding (CSV / XLSX)
        </Text>
        <Text style={{ fontSize: 12, color: theme.textMuted, lineHeight: 18 }}>
          Upload a `.csv` or `.xlsx` roster (max 5 MB; recommended ≤ 150 rows per batch in Backend V1). Columns: `email`, `reg_number`, `name`, `batch`, `grad_year`, `stream`, optional `specialization`, `class_section`.
        </Text>

        <TouchableOpacity
          style={[styles.primaryBtn, { backgroundColor: theme.primary }]}
          onPress={() => void handleUploadPreview()}
          disabled={busy}
        >
          {busy ? (
            <ActivityIndicator color="#FFF" />
          ) : (
            <>
              <Ionicons name="cloud-upload-outline" size={18} color="#FFF" />
              <Text style={styles.primaryBtnText}>Upload & Validate CSV / XLSX</Text>
            </>
          )}
        </TouchableOpacity>

        {msg && (
          <View
            style={{
              padding: 10,
              borderRadius: 12,
              backgroundColor: msg.kind === 'error' ? 'rgba(220,38,38,0.12)' : 'rgba(5,150,105,0.14)',
            }}
          >
            <Text style={{ color: msg.kind === 'error' ? '#DC2626' : '#059669', fontWeight: '800', fontSize: 12.5 }}>
              {msg.text}
            </Text>
          </View>
        )}
      </View>

      {/* Active Batch Preview & Row Validation Table */}
      {activeBatch && (
        <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.primary, gap: 10 }]}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontWeight: '900', color: theme.text, fontSize: 15 }} numberOfLines={1}>
                {activeBatch.filename}
              </Text>
              <Text style={{ fontSize: 11.5, color: theme.textMuted }}>
                Status: {activeBatch.status.toUpperCase()} · {formatCollegeTime(activeBatch.created_at, tz)}
              </Text>
            </View>
            <TouchableOpacity onPress={() => setActiveBatch(null)}>
              <Ionicons name="close" size={20} color={theme.textMuted} />
            </TouchableOpacity>
          </View>

          <View style={{ flexDirection: 'row', gap: 8 }}>
            {[
              { l: 'Total', v: activeBatch.total_rows, c: theme.text },
              { l: 'Valid', v: activeBatch.valid_rows, c: '#10B981' },
              { l: 'Invalid', v: activeBatch.invalid_rows, c: '#EF4444' },
              { l: 'Provisioned', v: activeBatch.provisioned_rows, c: '#0284C7' },
            ].map((s) => (
              <View key={s.l} style={[styles.statPill, { backgroundColor: theme.bgElevated, borderColor: theme.border }]}>
                <Text style={{ fontSize: 16, fontWeight: '900', color: s.c }}>{s.v}</Text>
                <Text style={{ fontSize: 10, color: theme.textMuted, fontWeight: '700' }}>{s.l}</Text>
              </View>
            ))}
          </View>

          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {activeBatch.status !== 'committed' && activeBatch.valid_rows > 0 && (
              <TouchableOpacity
                style={[styles.miniBtn, { backgroundColor: '#059669' }]}
                onPress={() => void handleCommit()}
                disabled={committing}
              >
                <Text style={{ color: '#FFF', fontWeight: '900', fontSize: 12 }}>
                  {committing ? 'Committing...' : `Commit ${activeBatch.valid_rows} Valid Student(s)`}
                </Text>
              </TouchableOpacity>
            )}
            {activeBatch.invalid_rows > 0 && (
              <>
                <TouchableOpacity
                  style={[styles.miniBtn, { backgroundColor: '#D97706' }]}
                  onPress={() => void handleDownloadErrors('csv')}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11.5 }}>Errors CSV</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.miniBtn, { backgroundColor: '#0284C7' }]}
                  onPress={() => void handleDownloadErrors('xlsx')}
                >
                  <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 11.5 }}>Errors XLSX</Text>
                </TouchableOpacity>
              </>
            )}
          </View>

          {Array.isArray(activeBatch.rows) && activeBatch.rows.length > 0 && (
            <ScrollView style={{ maxHeight: 300 }}>
              {activeBatch.rows.map((row) => (
                <View key={row.id} style={[styles.rowItem, { borderColor: theme.border }]}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text style={{ fontWeight: '800', color: theme.text, fontSize: 12.5 }}>
                      #{row.row_number} {row.name || '—'} ({row.reg_number || '—'})
                    </Text>
                    <Text
                      style={{
                        fontSize: 10.5,
                        fontWeight: '900',
                        color: row.is_valid ? '#10B981' : '#EF4444',
                      }}
                    >
                      {row.status.toUpperCase()}
                    </Text>
                  </View>
                  <Text style={{ fontSize: 11.5, color: theme.textMuted }}>
                    {row.email || '—'} · {row.stream || '—'} · {row.grad_year || '—'}
                  </Text>
                  {row.errors.length > 0 && (
                    <Text style={{ fontSize: 11.5, color: '#EF4444', fontWeight: '700', marginTop: 2 }}>
                      {row.errors.join(' · ')}
                    </Text>
                  )}
                  {row.provisioned_user_id && (
                    <TouchableOpacity
                      style={{ alignSelf: 'flex-start', marginTop: 4 }}
                      onPress={async () => {
                        try {
                          await collegeAdminApi.resendImportRowInvite(activeBatch.id, row.id);
                          setMsg({ kind: 'ok', text: `Resent activation email to ${row.email}.` });
                        } catch (e: any) {
                          setMsg({ kind: 'error', text: e.message });
                        }
                      }}
                    >
                      <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 11.5 }}>
                        Resend Activation Email
                      </Text>
                    </TouchableOpacity>
                  )}
                </View>
              ))}
            </ScrollView>
          )}
        </View>
      )}

      {/* Past Import Batches */}
      <View style={[styles.card, { backgroundColor: theme.card, borderColor: theme.border, gap: 8 }]}>
        <Text style={{ fontWeight: '900', color: theme.text }}>Recent Import Batches ({batches.length})</Text>
        {batches.length === 0 ? (
          <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>No student import batches uploaded yet.</Text>
        ) : (
          batches.map((b) => (
            <TouchableOpacity
              key={b.id}
              onPress={() => void handleOpenBatch(b.id)}
              style={[styles.rowItem, { borderColor: theme.border, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }]}
            >
              <View style={{ flex: 1 }}>
                <Text style={{ fontWeight: '800', color: theme.text, fontSize: 13 }} numberOfLines={1}>
                  {b.filename}
                </Text>
                <Text style={{ fontSize: 11.5, color: theme.textMuted }}>
                  {b.status} · {b.provisioned_rows}/{b.total_rows} provisioned · {b.invalid_rows} invalid
                </Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />
            </TouchableOpacity>
          ))
        )}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  card: { borderRadius: 20, padding: 15, borderWidth: 1.2 },
  primaryBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 13, borderRadius: 13 },
  primaryBtnText: { color: '#FFF', fontWeight: '900', fontSize: 14 },
  statPill: { flex: 1, padding: 8, borderRadius: 12, borderWidth: 1, alignItems: 'center' },
  miniBtn: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10 },
  rowItem: { borderTopWidth: 1, paddingTop: 9, marginTop: 6 },
});
