const SALARY_TYPE_LABELS: Record<string, string> = {
  Y: '/ tahun',
  M: '/ bulan',
  W: '/ minggu',
  D: '/ hari',
  H: '/ jam',
};

const IDR_CURRENCY_FORMATTER = new Intl.NumberFormat('id-ID', {
  style: 'currency',
  currency: 'IDR',
  maximumFractionDigits: 0,
});

const RELATIVE_TIME_FORMATTER =
  typeof Intl !== 'undefined' && typeof Intl.RelativeTimeFormat === 'function'
    ? new Intl.RelativeTimeFormat('id-ID', { numeric: 'auto' })
    : null;

const PLACEHOLDER_SALARY_EXACT = new Set([
  '0',
  'gaji tidak dicantumkan',
  'null',
  'undefined',
  '-',
]);

/**
 * Checks whether a raw salary string represents a missing/zero placeholder value.
 */
export function isPlaceholderSalaryText(text?: string | null): boolean {
  if (!text || typeof text !== 'string') return true;
  const lower = text.trim().toLowerCase();
  if (!lower) return true;
  return (
    PLACEHOLDER_SALARY_EXACT.has(lower) ||
    lower.includes('us$0') ||
    lower.includes('$0') ||
    lower.includes('rp 0') ||
    lower.includes('rp0')
  );
}

/**
 * Normalizes foreign currency tokens in free-form salary text into Indonesian Rupiah display strings.
 */
export function cleanSalaryText(raw: string): string {
  return raw
    .replace(/US\$\s*0(\.00)?/gi, '')
    .replace(/\$\s*0(\.00)?/g, '')
    .replace(/USD/gi, 'Rp')
    .replace(/\$/g, 'Rp ')
    .trim();
}

/**
 * Formats a positive number into a zero-decimal IDR currency string.
 */
export function formatRupiah(value?: number | string | null): string | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  return IDR_CURRENCY_FORMATTER.format(num);
}

/**
 * Normalizes foreign salary figures (USD/EUR < 100k) to approximate IDR equivalents for local display.
 */
export function normalizeSalaryToIdr(
  rawAmount?: number | string | null,
  currencyCode = 'IDR',
): number | null {
  if (rawAmount === null || rawAmount === undefined || rawAmount === '') return null;
  const num = Number(rawAmount);
  if (!Number.isFinite(num) || num <= 0) return null;

  const code = (currencyCode || 'IDR').toUpperCase();
  if ((code === 'USD' || code === '$') && num < 100000) {
    return num * 16000;
  }
  if ((code === 'EUR' || code === '€') && num < 100000) {
    return num * 17500;
  }
  return num;
}

export interface JobCardSalaryInput {
  salary_min?: number | string | null;
  salary_max?: number | string | null;
  salary_currency_code?: string | null;
  salary_type?: string | null;
  salary?: string | null;
}

/**
 * Formats job card salary ranges with currency normalization, period suffix, and placeholder sanitization.
 */
export function formatJobCardSalary(job: JobCardSalaryInput): string {
  const min = normalizeSalaryToIdr(job.salary_min, job.salary_currency_code || 'IDR');
  const max = normalizeSalaryToIdr(job.salary_max, job.salary_currency_code || 'IDR');
  const salaryLabel = job.salary_type ? SALARY_TYPE_LABELS[job.salary_type] || '' : '';
  const suffix = salaryLabel ? ` ${salaryLabel}` : '';

  if (min && max) {
    return `${formatRupiah(min)} - ${formatRupiah(max)}${suffix}`.trim();
  }
  if (min) {
    return `Mulai ${formatRupiah(min)}${suffix}`.trim();
  }
  if (max) {
    return `s/d ${formatRupiah(max)}${suffix}`.trim();
  }

  if (job.salary && typeof job.salary === 'string') {
    if (isPlaceholderSalaryText(job.salary)) {
      return 'Kompetitif / Sesuai Pengalaman';
    }
    const cleaned = cleanSalaryText(job.salary.trim());
    if (!cleaned || cleaned === '-' || cleaned === 'Rp 0' || cleaned === 'Rp') {
      return 'Kompetitif / Sesuai Pengalaman';
    }
    return `${cleaned}${suffix}`.trim();
  }

  return 'Kompetitif / Sesuai Pengalaman';
}

export type CompactSalaryVariant = 'modal' | 'employer_listings' | 'employer_applicants';

/**
 * Formats numeric min/max salary ranges into compact Indonesian labels across modals and employer views.
 */
export function formatCompactSalaryRange(
  min?: number | null,
  max?: number | null,
  fallbackText?: string | null,
  variant: CompactSalaryVariant = 'modal',
): string {
  if (variant === 'modal' && fallbackText && typeof fallbackText === 'string') {
    if (!isPlaceholderSalaryText(fallbackText)) {
      return fallbackText.replace(/US\$/gi, 'Rp ').replace(/\$/g, 'Rp ');
    }
  }

  const numMin = Number(min) || 0;
  const numMax = Number(max) || 0;

  if (numMin <= 0 && numMax <= 0) {
    return variant === 'modal' ? 'Kompetitif / Sesuai Pengalaman' : 'Nego / Kompetitif';
  }

  if (variant === 'employer_applicants') {
    const fmt = (n: number) => `${Math.round(n / 1000000)}jt`;
    if (numMin > 0 && numMax > 0) return `Rp ${fmt(numMin)} - ${fmt(numMax)}`;
    return numMin > 0 ? `Rp ${fmt(numMin)}+` : '';
  }

  if (variant === 'employer_listings') {
    const fmt = (n: number) => (n >= 1000000 ? `${(n / 1000000).toFixed(0)}jt` : `${(n / 1000).toFixed(0)}rb`);
    if (numMin > 0 && numMax > 0) return `Rp ${fmt(numMin)} - ${fmt(numMax)}`;
    return numMin > 0 ? `Rp ${fmt(numMin)}+` : `s/d Rp ${fmt(numMax)}`;
  }

  const fmtModal = (n: number) => {
    if (n >= 1000000) {
      const millions = n / 1000000;
      return millions % 1 === 0 ? `${millions} Juta` : `${millions.toFixed(1)} Juta`;
    }
    if (n >= 1000) return `${(n / 1000).toFixed(0)} Ribu`;
    return n.toLocaleString('id-ID');
  };

  if (numMin > 0 && numMax > 0) return `Rp ${fmtModal(numMin)} - Rp ${fmtModal(numMax)} / bulan`;
  if (numMin > 0) return `Mulai Rp ${fmtModal(numMin)} / bulan`;
  return `s/d Rp ${fmtModal(numMax)} / bulan`;
}

/**
 * Formats an exact Rupiah numeric range for admin ads and structured job forms.
 */
export function formatFullSalaryRange(
  min?: number | null,
  max?: number | null,
  fallbackText?: string,
): string {
  const nMin = Number(min || 0);
  const nMax = Number(max || 0);
  if (nMin <= 0 && nMax <= 0) {
    return fallbackText || 'Kompetitif / Sesuai Pengalaman';
  }
  if (nMin > 0 && nMax > 0) {
    return `Rp ${nMin.toLocaleString('id-ID')} - Rp ${nMax.toLocaleString('id-ID')}`;
  }
  if (nMin > 0) return `Mulai Rp ${nMin.toLocaleString('id-ID')}`;
  return `Hingga Rp ${nMax.toLocaleString('id-ID')}`;
}

/**
 * Formats an ISO/timestamp into a localized Indonesian relative string using native Intl.RelativeTimeFormat.
 */
export function formatPublishedRelative(value?: string | Date | number | null): string {
  if (!value) return 'Baru saja';
  const date = value instanceof Date ? value : new Date(value);
  const timeMs = date.getTime();
  if (!Number.isFinite(timeMs)) return 'Baru saja';

  const diffSeconds = Math.round((timeMs - Date.now()) / 1000);
  if (Math.abs(diffSeconds) < 45) return 'baru saja';

  if (RELATIVE_TIME_FORMATTER) {
    const abs = Math.abs(diffSeconds);
    if (abs < 3600) return RELATIVE_TIME_FORMATTER.format(Math.round(diffSeconds / 60), 'minute');
    if (abs < 86400) return RELATIVE_TIME_FORMATTER.format(Math.round(diffSeconds / 3600), 'hour');
    if (abs < 2592000) return RELATIVE_TIME_FORMATTER.format(Math.round(diffSeconds / 86400), 'day');
    if (abs < 31536000) return RELATIVE_TIME_FORMATTER.format(Math.round(diffSeconds / 2592000), 'month');
    return RELATIVE_TIME_FORMATTER.format(Math.round(diffSeconds / 31536000), 'year');
  }

  return date.toLocaleDateString('id-ID');
}

/**
 * Formats byte counts into compact human-readable size strings.
 */
export function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
}

/**
 * Formats an ISO timestamp with date and time in Indonesian locale.
 */
export function formatDateTimeId(iso?: string | null): string {
  if (!iso) return '-';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString('id-ID', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

