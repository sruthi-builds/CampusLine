import React, { useEffect, useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Banner, Card, PrimaryButton } from '@/components/UI';
import { useTheme } from '@/context/ThemeContext';

type EditableFieldType = 'text' | 'textarea' | 'number' | 'boolean' | 'select' | 'multi_select';

interface EditableField {
  key: string;
  label: string;
  type: EditableFieldType;
  required: boolean;
  optionsText: string;
}

const FIELD_TYPES: readonly EditableFieldType[] = [
  'text',
  'textarea',
  'number',
  'boolean',
  'select',
  'multi_select',
];

const MAX_FORM_FIELDS = 30;

function toEditableFields(raw: Record<string, unknown>[]): EditableField[] {
  return raw.map((entry, idx) => {
    const rawKey = entry.id ?? entry.key ?? entry.name;
    const key = typeof rawKey === 'string' && rawKey.trim() ? rawKey.trim() : `field_${idx + 1}`;
    const label = typeof entry.label === 'string' && entry.label.trim() ? entry.label.trim() : key;
    const rawType = typeof entry.type === 'string' ? entry.type.trim().toLowerCase() : 'text';
    const type: EditableFieldType =
      rawType === 'textarea' || rawType === 'long_text'
        ? 'textarea'
        : rawType === 'number'
          ? 'number'
          : rawType === 'boolean' || rawType === 'checkbox'
            ? 'boolean'
            : rawType === 'select' || rawType === 'single_select' || rawType === 'radio'
              ? 'select'
              : rawType === 'multi_select'
                ? 'multi_select'
                : 'text';
    const options = Array.isArray(entry.options)
      ? entry.options
          .map((o) =>
            typeof o === 'string'
              ? o
              : o && typeof o === 'object' && typeof (o as { value?: unknown }).value === 'string'
                ? (o as { value: string }).value
                : ''
          )
          .filter(Boolean)
      : [];
    return {
      key,
      label,
      type,
      required: entry.required === true,
      optionsText: options.join(', '),
    };
  });
}

interface ApplicationFormEditorProps {
  initialForm: Record<string, unknown>[];
  saving: boolean;
  onSave: (formJson: Record<string, unknown>[]) => Promise<void>;
}

/**
 * Shared application-form builder used by both Faculty Coordinators and Student Coordinators
 * via `PUT /api/v1/manage/clubs/{club_id}/application-form` (never requires `EDIT_CLUB`).
 */
export function ApplicationFormEditor({ initialForm, saving, onSave }: ApplicationFormEditorProps) {
  const { palette } = useTheme();
  const [fields, setFields] = useState<EditableField[]>(() => toEditableFields(initialForm));
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    setFields(toEditableFields(initialForm));
  }, [initialForm]);

  const addField = () => {
    setLocalError(null);
    if (fields.length >= MAX_FORM_FIELDS) {
      setLocalError(`Application forms can have at most ${MAX_FORM_FIELDS} fields.`);
      return;
    }
    const nextIdx = fields.length + 1;
    setFields((prev) => [
      ...prev,
      {
        key: `question_${nextIdx}`,
        label: `Question ${nextIdx}`,
        type: 'text',
        required: false,
        optionsText: '',
      },
    ]);
  };

  const updateField = (index: number, patch: Partial<EditableField>) => {
    setFields((prev) => prev.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  };

  const removeField = (index: number) => {
    setFields((prev) => prev.filter((_, i) => i !== index));
  };

  const moveField = (index: number, dir: -1 | 1) => {
    const target = index + dir;
    if (target < 0 || target >= fields.length) return;
    setFields((prev) => {
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const handleSave = async () => {
    setLocalError(null);
    const seenKeys = new Set<string>();
    const payload: Record<string, unknown>[] = [];

    for (const f of fields) {
      const cleanKey = f.key.trim();
      const cleanLabel = f.label.trim();
      if (!cleanKey) {
        setLocalError('Every field must have a non-empty field key.');
        return;
      }
      if (seenKeys.has(cleanKey)) {
        setLocalError(`Duplicate field key "${cleanKey}". Keys must be unique.`);
        return;
      }
      seenKeys.add(cleanKey);
      if (!cleanLabel) {
        setLocalError(`Field "${cleanKey}" must have a label.`);
        return;
      }

      const item: Record<string, unknown> = {
        id: cleanKey,
        label: cleanLabel,
        type: f.type,
        required: f.required,
      };
      if (f.type === 'select' || f.type === 'multi_select') {
        const opts = f.optionsText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (opts.length === 0) {
          setLocalError(`Field "${cleanLabel}" requires at least one comma-separated option.`);
          return;
        }
        item.options = Array.from(new Set(opts));
      }
      payload.push(item);
    }

    await onSave(payload);
  };

  return (
    <Card>
      <Text style={[styles.sectionTitle, { color: palette.text }]}>
        Application Form Builder ({fields.length}/{MAX_FORM_FIELDS})
      </Text>
      <Text style={{ color: palette.textMuted, fontSize: 12.5, lineHeight: 18 }}>
        Configure the questions students answer when applying to join this club.
      </Text>

      {localError ? <Banner tone="error" text={localError} /> : null}

      {fields.length === 0 ? (
        <Text style={{ color: palette.textMuted, fontSize: 13 }}>
          No custom questions yet. Students can submit a simple application without extra fields.
        </Text>
      ) : (
        fields.map((field, idx) => (
          <View
            key={`${idx}-${field.key}`}
            style={[styles.fieldCard, { backgroundColor: palette.surfaceAlt, borderColor: palette.border }]}
          >
            <View style={styles.rowBetween}>
              <Text style={{ color: palette.text, fontWeight: '700', fontSize: 13 }}>
                Field #{idx + 1}
              </Text>
              <View style={styles.rowGap}>
                <Pressable onPress={() => moveField(idx, -1)} hitSlop={6}>
                  <Text style={{ color: palette.primary, fontWeight: '700', fontSize: 12 }}>↑</Text>
                </Pressable>
                <Pressable onPress={() => moveField(idx, 1)} hitSlop={6}>
                  <Text style={{ color: palette.primary, fontWeight: '700', fontSize: 12 }}>↓</Text>
                </Pressable>
                <Pressable onPress={() => removeField(idx)} hitSlop={6}>
                  <Text style={{ color: palette.danger, fontWeight: '700', fontSize: 12 }}>Remove</Text>
                </Pressable>
              </View>
            </View>

            <TextInput
              value={field.key}
              onChangeText={(text) => updateField(idx, { key: text })}
              placeholder="Field key (e.g., why_join)"
              placeholderTextColor={palette.textMuted}
              autoCapitalize="none"
              style={[styles.input, { backgroundColor: palette.surface, borderColor: palette.border, color: palette.text }]}
            />
            <TextInput
              value={field.label}
              onChangeText={(text) => updateField(idx, { label: text })}
              placeholder="Question label"
              placeholderTextColor={palette.textMuted}
              style={[styles.input, { backgroundColor: palette.surface, borderColor: palette.border, color: palette.text }]}
            />

            <View style={styles.rowWrap}>
              {FIELD_TYPES.map((t) => {
                const active = field.type === t;
                return (
                  <Pressable
                    key={t}
                    onPress={() => updateField(idx, { type: t })}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: active ? palette.primary : palette.surface,
                        borderColor: active ? palette.primary : palette.border,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        color: active ? palette.primaryText : palette.text,
                        fontSize: 11,
                        fontWeight: '700',
                      }}
                    >
                      {t}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {field.type === 'select' || field.type === 'multi_select' ? (
              <TextInput
                value={field.optionsText}
                onChangeText={(text) => updateField(idx, { optionsText: text })}
                placeholder="Options (comma-separated, e.g., AI, Hardware, Design)"
                placeholderTextColor={palette.textMuted}
                style={[styles.input, { backgroundColor: palette.surface, borderColor: palette.border, color: palette.text }]}
              />
            ) : null}

            <Pressable
              onPress={() => updateField(idx, { required: !field.required })}
              style={styles.rowGap}
            >
              <Text style={{ color: field.required ? palette.primary : palette.textMuted, fontWeight: '800' }}>
                {field.required ? '☑' : '☐'}
              </Text>
              <Text style={{ color: palette.text, fontSize: 12.5 }}>Required question</Text>
            </Pressable>
          </View>
        ))
      )}

      <View style={styles.rowWrap}>
        <PrimaryButton title="+ Add Question" variant="secondary" onPress={addField} />
        <PrimaryButton title="Save Application Form" loading={saving} onPress={() => void handleSave()} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  sectionTitle: { fontSize: 16, fontWeight: '800' },
  fieldCard: { borderWidth: 1, borderRadius: 12, padding: 11, gap: 8 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  rowGap: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  rowWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13.5 },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 5 },
});
