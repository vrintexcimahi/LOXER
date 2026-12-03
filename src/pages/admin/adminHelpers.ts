import { type ComponentType } from 'react';
import { isDefaultAdminEmail } from '../../lib/constants';
import { UserRole } from '../../lib/types';

export type AdminTab = 'overview' | 'user-data' | 'devices' | 'users' | 'jobs' | 'applications' | 'documents' | 'companies' | 'logs' | 'integrations';
export type ToastType = 'success' | 'error' | 'info';

export interface AdminDashboardProps {
  tab?: AdminTab;
  subTab?: 'accounts' | 'intelligence' | 'devices' | 'rbac' | 'traffic' | 'live';
}

export interface ToastState {
  type: ToastType;
  message: string;
}

export interface AdminMenuItem {
  key: string;
  label: string;
  description: string;
  href: string;
  icon: ComponentType<{ className?: string; strokeWidth?: string | number }>;
}


export const STATUS_COLORS: Record<string, string> = {
  applied: '#64748b',
  reviewed: '#3b82f6',
  shortlisted: '#06b6d4',
  interview_scheduled: '#8b5cf6',
  hired: '#10b981',
  rejected: '#ef4444',
};

export const ACTION_COLORS: Record<string, string> = {
  ban_user: 'bg-red-500/20 text-red-300',
  delete_user: 'bg-red-700/20 text-red-400',
  change_role: 'bg-purple-500/20 text-purple-300',
  verify_company: 'bg-green-500/20 text-green-300',
  unverify_company: 'bg-yellow-500/20 text-yellow-300',
  delete_job: 'bg-orange-500/20 text-orange-300',
  delete_application: 'bg-rose-500/20 text-rose-300',
  toggle_job_status: 'bg-blue-500/20 text-blue-300',
  force_update_status: 'bg-cyan-500/20 text-cyan-300',
};

export const PAGE_SIZE = 20;
export function classNames(...values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(' ');
}

export function badgeRoleClass(role: UserRole | string) {
  if (role === 'superadmin') return 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300 border border-rose-200 dark:border-rose-500/30 font-semibold';
  if (role === 'admin') return 'bg-cyan-100 text-cyan-800 dark:bg-cyan-500/20 dark:text-cyan-300 border border-cyan-200 dark:border-cyan-500/30 font-semibold';
  if (role === 'marketing') return 'bg-orange-100 text-orange-800 dark:bg-orange-500/20 dark:text-orange-300 border border-orange-200 dark:border-orange-500/30 font-semibold';
  if (role === 'customer_service') return 'bg-teal-100 text-teal-800 dark:bg-teal-500/20 dark:text-teal-300 border border-teal-200 dark:border-teal-500/30 font-semibold';
  if (role === 'employer') return 'bg-purple-100 text-purple-800 dark:bg-purple-500/20 dark:text-purple-300 border border-purple-200 dark:border-purple-500/30 font-semibold';
  if (role === 'jasa') return 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300 border border-amber-200 dark:border-amber-500/30 font-semibold';
  return 'bg-blue-100 text-blue-800 dark:bg-blue-500/20 dark:text-blue-300 border border-blue-200 dark:border-blue-500/30 font-semibold';
}

export function roleLabel(role: UserRole | string) {
  if (role === 'seeker') return 'Pencari Kerja';
  if (role === 'employer') return 'Perusahaan';
  if (role === 'jasa') return 'Jasa';
  if (role === 'superadmin') return 'Super Admin';
  if (role === 'admin') return 'Admin';
  if (role === 'marketing') return 'Marketing';
  if (role === 'customer_service') return 'Customer Service';
  return 'Admin';
}

export const INTERNAL_ROLES = ['superadmin', 'admin', 'marketing', 'customer_service'];
export const USER_ROLES = ['seeker', 'employer', 'jasa'];

export function normalizeRoleByEmail(email: string | undefined, role: UserRole): UserRole {
  if (role === 'superadmin' || isDefaultAdminEmail(email)) return 'superadmin';
  return role;
}



export function getDateNDaysAgo(days: number) {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - days);
  return date;
}

export function getFirstValue<T>(value: T | T[] | null | undefined): T | undefined {
  if (Array.isArray(value)) return value[0];
  return value ?? undefined;
}

export function pageCount(total: number) {
  return Math.max(1, Math.ceil(total / PAGE_SIZE));
}
