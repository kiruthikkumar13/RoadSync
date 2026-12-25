import type { AssetCondition, Severity, SurveyStatus, UserRole } from '../shared/types';

export function labelize(raw: string): string {
  return raw
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function pciMeta(pci: number): { label: string; color: string; textClass: string } {
  if (pci >= 70) {
    return { label: 'Good', color: '#10B981', textClass: 'text-emerald-700' };
  }
  if (pci >= 45) {
    return { label: 'Moderate', color: '#F59E0B', textClass: 'text-amber-700' };
  }
  return { label: 'Critical', color: '#EF4444', textClass: 'text-red-700' };
}

export function severityTextClass(sev: Severity): string {
  switch (sev) {
    case 'critical':
      return 'text-red-700 font-semibold';
    case 'high':
      return 'text-red-600 font-medium';
    case 'moderate':
      return 'text-amber-700 font-medium';
    default:
      return 'text-emerald-700';
  }
}

export function severityColor(sev: Severity): string {
  switch (sev) {
    case 'critical':
      return '#DC2626';
    case 'high':
      return '#EF4444';
    case 'moderate':
      return '#F59E0B';
    default:
      return '#10B981';
  }
}

export function conditionTextClass(cond: AssetCondition): string {
  switch (cond) {
    case 'good':
      return 'text-emerald-700';
    case 'fair':
      return 'text-teal-700';
    case 'poor':
      return 'text-amber-700 font-medium';
    case 'damaged':
      return 'text-red-700 font-semibold';
  }
}

export function statusLabel(status: SurveyStatus): string {
  switch (status) {
    case 'verified':
      return 'Verified';
    case 'completed':
      return 'Pending Review';
    case 'processing':
      return 'Processing';
    default:
      return 'Draft';
  }
}

export function roleLabel(role: UserRole): string {
  switch (role) {
    case 'drda_admin':
      return 'DRDA Project Director';
    case 'ae_engineer':
      return 'Assistant Engineer';
    default:
      return 'Field Officer';
  }
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export const KANNIYAKUMARI_BLOCKS = [
  'Agastheeswaram',
  'Kalkulam',
  'Thovalai',
  'Melpuram',
  'Kurunthencode',
  'Killiyoor',
  'Munchirai',
  'Rajakkamangalam',
  'Thiruvattar',
];

export function haversineKmClient(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371.0088 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
