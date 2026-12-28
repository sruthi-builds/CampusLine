import type { ApplicationStatus, ClubRoleName } from '@/types/clubs';

export interface FormOptionObject {
  label?: string;
  value: string;
}

export interface NormalizedFormField {
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'number' | 'boolean' | 'select' | 'multi_select';
  required: boolean;
  placeholder?: string;
  maxLength?: number;
  hasOptionsList: boolean;
  options: { label: string; value: string }[];
}

export function formatRoleLabel(role: ClubRoleName): string {
  switch (role) {
    case 'faculty_coordinator':
      return 'Faculty Coordinator';
    case 'faculty_advisor':
      return 'Faculty Advisor';
    case 'club_head':
      return 'Club Head';
    case 'senior_core':
      return 'Senior Core';
    case 'junior_core':
      return 'Junior Core';
    case 'custom':
      return 'Custom Role';
    case 'member':
      return 'Member';
    default:
      return role;
  }
}

export function formatStatusLabel(status: ApplicationStatus): string {
  switch (status) {
    case 'pending':
      return 'Pending Review';
    case 'approved':
      return 'Approved';
    case 'rejected':
      return 'Rejected';
    case 'withdrawn':
      return 'Withdrawn';
    default:
      return status;
  }
}

export function formatTimestampInCollegeTz(isoUtc: string | null, timeZone?: string | null): string {
  if (!isoUtc) return '';
  try {
    const date = new Date(isoUtc);
    if (Number.isNaN(date.getTime())) return isoUtc;
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: timeZone || 'Asia/Kolkata',
    }).format(date);
  } catch {
    return new Date(isoUtc).toLocaleString();
  }
}

export function normalizeApplicationForm(raw: Record<string, unknown>[]): {
  fields: NormalizedFormField[];
  error: string | null;
} {
  const fields: NormalizedFormField[] = [];
  const seen = new Set<string>();

  for (const entry of raw) {
    const rawKey = entry.id ?? entry.key ?? entry.name;
    if (typeof rawKey !== 'string' || !rawKey.trim()) {
      return {
        fields: [],
        error: 'This club application form is misconfigured. Please try again later.',
      };
    }
    const key = rawKey.trim();
    if (seen.has(key)) {
      return {
        fields: [],
        error: 'This club application form has duplicate fields. Please try again later.',
      };
    }
    seen.add(key);

    const rawType = typeof entry.type === 'string' ? entry.type.trim().toLowerCase() : 'text';
    let type: NormalizedFormField['type'] = 'text';
    if (rawType === 'textarea' || rawType === 'long_text') type = 'textarea';
    else if (rawType === 'number') type = 'number';
    else if (rawType === 'boolean' || rawType === 'checkbox') type = 'boolean';
    else if (rawType === 'select' || rawType === 'single_select' || rawType === 'radio') {
      type = 'select';
    } else if (rawType === 'multi_select') type = 'multi_select';
    else if (rawType !== 'text' && rawType !== 'short_text') {
      return {
        fields: [],
        error: `This club form uses an unsupported field type (${rawType}).`,
      };
    }

    const hasOptionsList = Array.isArray(entry.options);
    const options: { label: string; value: string }[] = [];
    if (hasOptionsList) {
      for (const opt of entry.options as unknown[]) {
        if (typeof opt === 'string') {
          options.push({ label: opt, value: opt });
        } else if (opt && typeof opt === 'object' && typeof (opt as FormOptionObject).value === 'string') {
          const obj = opt as FormOptionObject;
          options.push({ label: typeof obj.label === 'string' ? obj.label : obj.value, value: obj.value });
        } else {
          return {
            fields: [],
            error: 'This club application form contains invalid select options.',
          };
        }
      }
    }

    const maxLength =
      typeof entry.max_length === 'number' && entry.max_length > 0 && entry.max_length <= 2000
        ? Math.floor(entry.max_length)
        : undefined;

    fields.push({
      key,
      label: typeof entry.label === 'string' && entry.label.trim() ? entry.label.trim() : key,
      type,
      required: entry.required === true,
      placeholder: typeof entry.placeholder === 'string' ? entry.placeholder : undefined,
      maxLength,
      hasOptionsList,
      options,
    });
  }

  return { fields, error: null };
}

export function buildValidatedAnswersPayload(
  fields: NormalizedFormField[],
  drafts: Record<string, string | boolean | string[]>
): { payload: Record<string, unknown> | null; error: string | null } {
  const payload: Record<string, unknown> = {};

  for (const field of fields) {
    const raw = drafts[field.key];

    if (field.type === 'text' || field.type === 'textarea') {
      const str = typeof raw === 'string' ? raw.trim() : '';
      if (field.required && !str) {
        return { payload: null, error: `Please fill in required field "${field.label}".` };
      }
      if (str) {
        const limit = field.maxLength ?? 2000;
        if (str.length > limit) {
          return {
            payload: null,
            error: `"${field.label}" must be at most ${limit} characters.`,
          };
        }
        payload[field.key] = str;
      }
    } else if (field.type === 'number') {
      const str = typeof raw === 'string' ? raw.trim() : '';
      if (!str) {
        if (field.required) {
          return { payload: null, error: `Please enter a number for "${field.label}".` };
        }
        continue;
      }
      const parsed = Number(str);
      if (!Number.isFinite(parsed)) {
        return { payload: null, error: `"${field.label}" must be a valid number.` };
      }
      payload[field.key] = parsed;
    } else if (field.type === 'boolean') {
      const val = raw === true;
      if (field.required && !val) {
        return { payload: null, error: `Please check "${field.label}" to continue.` };
      }
      if (raw !== undefined) {
        payload[field.key] = val;
      }
    } else if (field.type === 'select') {
      const str = typeof raw === 'string' ? raw.trim() : '';
      if (!str) {
        if (field.required) {
          return { payload: null, error: `Please select an option for "${field.label}".` };
        }
        continue;
      }
      if (field.hasOptionsList && !field.options.some((o) => o.value === str)) {
        return {
          payload: null,
          error:
            field.options.length === 0
              ? `No valid options are currently available for "${field.label}".`
              : `Invalid selection for "${field.label}".`,
        };
      }
      payload[field.key] = str;
    } else if (field.type === 'multi_select') {
      const list = Array.isArray(raw) ? raw : [];
      if (field.required && list.length === 0) {
        return {
          payload: null,
          error:
            field.hasOptionsList && field.options.length === 0
              ? `No valid options are currently available for "${field.label}".`
              : `Please select at least one option for "${field.label}".`,
        };
      }
      if (list.length > 0) {
        const allowed = new Set(field.options.map((o) => o.value));
        if (field.hasOptionsList && list.some((v) => !allowed.has(v))) {
          return {
            payload: null,
            error:
              field.options.length === 0
                ? `No valid options are currently available for "${field.label}".`
                : `Invalid option selected for "${field.label}".`,
          };
        }
        payload[field.key] = Array.from(new Set(list));
      }
    }
  }

  return { payload, error: null };
}

export function isValidHexColor(color: string | null | undefined): color is string {
  return typeof color === 'string' && /^#[0-9A-Fa-f]{6}$/.test(color);
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.slice(1);
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance(r: number, g: number, b: number): number {
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(lumA: number, lumB: number): number {
  const hi = Math.max(lumA, lumB);
  const lo = Math.min(lumA, lumB);
  return (hi + 0.05) / (lo + 0.05);
}

function mixRgb(
  base: [number, number, number],
  target: [number, number, number],
  t: number
): [number, number, number] {
  return [
    Math.round(base[0] + (target[0] - base[0]) * t),
    Math.round(base[1] + (target[1] - base[1]) * t),
    Math.round(base[2] + (target[2] - base[2]) * t),
  ];
}

function toHex(rgb: [number, number, number]): string {
  return (
    '#' +
    rgb
      .map((ch) => Math.max(0, Math.min(255, ch)).toString(16).padStart(2, '0'))
      .join('')
  );
}

/**
 * Preserves the configured club accent color when it already passes WCAG AA text contrast
 * against the ticket/card surface (accounting for subtle translucent tint washes), and
 * otherwise shifts it toward white (dark theme) or black (light theme) until contrast >= 4.5.
 */
export function getAccessibleAccentTextColor(
  accentHex: string,
  surfaceHex: string,
  isDark: boolean,
  minContrast = 4.8
): string {
  if (!isValidHexColor(accentHex) || !isValidHexColor(surfaceHex)) {
    return isDark ? '#F1F5F9' : '#0F172A';
  }
  const baseRgb = parseHexRgb(accentHex);
  const surfaceLum = relativeLuminance(...parseHexRgb(surfaceHex));
  if (contrastRatio(relativeLuminance(...baseRgb), surfaceLum) >= minContrast) {
    return accentHex;
  }
  const target: [number, number, number] = isDark ? [255, 255, 255] : [0, 0, 0];
  for (let step = 1; step <= 20; step += 1) {
    const blended = mixRgb(baseRgb, target, step / 20);
    if (contrastRatio(relativeLuminance(...blended), surfaceLum) >= minContrast) {
      return toHex(blended);
    }
  }
  return toHex(target);
}

/**
 * Picks dark or white foreground text to maximize WCAG contrast on top of a solid `accentHex` fill.
 */
export function getAccessibleOnAccentTextColor(accentHex: string): string {
  if (!isValidHexColor(accentHex)) return '#FFFFFF';
  const lum = relativeLuminance(...parseHexRgb(accentHex));
  const whiteContrast = contrastRatio(lum, 1);
  const darkContrast = contrastRatio(lum, relativeLuminance(15, 23, 42));
  return whiteContrast >= darkContrast ? '#FFFFFF' : '#0F172A';
}
