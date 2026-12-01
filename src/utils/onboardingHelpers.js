/**
 * Shared onboarding helpers for tokenized sign-up and manual account provisioning.
 * Kept aligned with backend institutional rules in backend/app/auth.py.
 */

export const UNIVERSITY_TITLES = [
  'None',
  'Engr.',
  'Dr.',
  'Prof.',
  'Assoc. Prof.',
  'Asst. Prof.',
  'Instr.',
  'Atty.',
  'Arch.',
];

export const getTodayIsoDate = () => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const TITLE_PREFIX_TOKENS = new Set(['engr', 'dr', 'prof', 'assoc', 'asst', 'instr', 'atty', 'arch']);
const SUFFIX_DOT_TOKENS = new Set(['jr', 'sr']);
const ROMAN_SUFFIX_RE = /^(?:ii|iii|iv|vi|vii|viii|ix|x)$/i;

function titleCaseSegment(segment) {
  let seenAlpha = false;
  return Array.from(segment)
    .map((ch) => {
      if (/[a-zA-ZÀ-ÖØ-öø-ÿ]/.test(ch)) {
        const next = seenAlpha ? ch.toLowerCase() : ch.toUpperCase();
        seenAlpha = true;
        return next;
      }
      return ch;
    })
    .join('');
}

function normalizeNameToken(token) {
  const hasDot = token.endsWith('.');
  const core = token.replace(/\.+$/, '');
  const coreLower = core.toLowerCase();
  if (!core) return token;

  if (TITLE_PREFIX_TOKENS.has(coreLower)) {
    return `${coreLower.charAt(0).toUpperCase()}${coreLower.slice(1)}${hasDot ? '.' : ''}`;
  }
  if (SUFFIX_DOT_TOKENS.has(coreLower)) {
    return `${coreLower.charAt(0).toUpperCase()}${coreLower.slice(1)}.`;
  }
  if (ROMAN_SUFFIX_RE.test(coreLower)) {
    return `${coreLower.toUpperCase()}${hasDot ? '.' : ''}`;
  }
  if (core.length === 1 && /[a-zA-Z]/.test(core)) {
    return `${core.toUpperCase()}${hasDot ? '.' : ''}`;
  }

  const letters = core.match(/[a-zA-ZÀ-ÖØ-öø-ÿ]/g) || [];
  const allUpper = letters.length > 0 && letters.every((ch) => ch === ch.toUpperCase() && ch !== ch.toLowerCase());
  const allLower = letters.length > 0 && letters.every((ch) => ch === ch.toLowerCase() && ch !== ch.toUpperCase());

  if (allUpper || allLower) {
    const rebuilt = core.replace(/[^-']+/g, (seg) => titleCaseSegment(seg));
    return `${rebuilt}${hasDot ? '.' : ''}`;
  }
  return token;
}

export function normalizePersonName(value = '') {
  const collapsed = String(value || '').trim().replace(/\s+/g, ' ');
  if (!collapsed) return '';
  return collapsed.split(' ').map(normalizeNameToken).join(' ');
}

export function normalizeMiddleInitial(value = '') {
  const cleaned = String(value || '').trim().replace(/\s+/g, ' ').replace(/\.$/, '');
  if (!cleaned) return '';
  if (cleaned.length === 1 && /[a-zA-Z]/.test(cleaned)) {
    return cleaned.toUpperCase();
  }
  return normalizePersonName(cleaned);
}

export function formatFullLegalName({
  titlePrefix = 'None',
  firstName = '',
  middleInitial = '',
  lastName = '',
}) {
  const prefix = titlePrefix && titlePrefix !== 'None' ? `${titlePrefix.trim()} ` : '';
  const cleanFirst = normalizePersonName(firstName);
  const cleanMiddle = normalizeMiddleInitial(middleInitial);
  const middlePart = cleanMiddle ? `${cleanMiddle}. ` : '';
  const cleanLast = normalizePersonName(lastName);
  return `${prefix}${cleanFirst} ${middlePart}${cleanLast}`.replace(/\s+/g, ' ').trim();
}

export function evaluatePasswordComplexity(password = '') {
  const value = password || '';
  const hasMinLength = value.length >= 8;
  const hasUpper = /[A-Z]/.test(value);
  const hasLower = /[a-z]/.test(value);
  const hasNumber = /[0-9]/.test(value);
  const hasSpecial = /[^A-Za-z0-9]/.test(value);
  return {
    hasMinLength,
    hasUpper,
    hasLower,
    hasNumber,
    hasSpecial,
    isValid: hasMinLength && hasUpper && hasLower && hasNumber && hasSpecial,
  };
}

export function calculateContractEndDate(startDateStr, durationMonths = 6) {
  if (!startDateStr || typeof startDateStr !== 'string') return '';
  const parts = startDateStr.split('-').map((n) => parseInt(n, 10));
  if (parts.length !== 3 || parts.some(Number.isNaN)) return '';
  const [y, m, d] = parts;
  const targetZeroMonth = m - 1 + Number(durationMonths || 6);
  const targetYear = y + Math.floor(targetZeroMonth / 12);
  const targetMonthIndex = ((targetZeroMonth % 12) + 12) % 12;
  const maxDay = new Date(targetYear, targetMonthIndex + 1, 0).getDate();
  const endDate = new Date(targetYear, targetMonthIndex, Math.min(d, maxDay));
  endDate.setDate(endDate.getDate() - 1);
  const yy = endDate.getFullYear();
  const mm = String(endDate.getMonth() + 1).padStart(2, '0');
  const dd = String(endDate.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function calculateSixMonthContractEnd(startDateStr) {
  return calculateContractEndDate(startDateStr, 6);
}

export function formatReadableDate(isoDate) {
  if (!isoDate || typeof isoDate !== 'string') return '';
  const parts = isoDate.split('-').map((n) => parseInt(n, 10));
  if (parts.length !== 3 || parts.some(Number.isNaN)) return isoDate;
  const [y, m, d] = parts;
  return new Date(y, m - 1, d).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function splitEmergencyContact(combined = '') {
  const raw = String(combined || '').trim();
  if (!raw) return { person: '', phone: '' };
  const sepMatch = raw.match(/^(.+?)\s*(?:-|\||\/)\s*(\+?[\d\s()-]{6,})$/);
  if (sepMatch) {
    return { person: sepMatch[1].trim(), phone: sepMatch[2].trim() };
  }
  const trailingDigits = raw.match(/^(.*?)\s+(\+?\d[\d\s()-]{6,})$/);
  if (trailingDigits && trailingDigits[1].trim()) {
    return { person: trailingDigits[1].trim(), phone: trailingDigits[2].trim() };
  }
  if (/^\+?[\d\s()-]{6,}$/.test(raw)) {
    return { person: '', phone: raw };
  }
  return { person: raw, phone: '' };
}

export function combineEmergencyContact(person = '', phone = '') {
  const cleanPerson = String(person || '').trim();
  const cleanPhone = String(phone || '').trim();
  if (cleanPerson && cleanPhone) return `${cleanPerson} - ${cleanPhone}`;
  return cleanPerson || cleanPhone;
}

export function generateTemporaryPassword(length = 12) {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnpqrstuvwxyz';
  const digits = '23456789';
  const special = '@!#$%&*';
  const all = upper + lower + digits + special;

  const pick = (pool) => pool[Math.floor(Math.random() * pool.length)];
  const chars = [pick(upper), pick(lower), pick(digits), pick(special)];
  while (chars.length < length) {
    chars.push(pick(all));
  }
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}
