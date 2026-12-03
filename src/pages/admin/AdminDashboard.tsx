import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Building2,
  ChevronLeft,
  ChevronRight,
  Database,
  Home,
  Link2,
  ListChecks,
  LogOut,
  Menu,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Smartphone,
  Sparkles,
  Terminal,
  Users,
  X,
  } from 'lucide-react';
import AppLogo from '../../components/ui/AppLogo';
import ThemeToggle from '../../components/ui/ThemeToggle';
import NotificationBell from '../../components/ui/NotificationBell';
import usePersistentSidebar from '../../components/layout/usePersistentSidebar';
import DashboardGuideAssistant from '../../components/ui/DashboardGuideAssistant';
import { useAuth } from '../../contexts/useAuth';
import { adminGuideContent } from '../../lib/dashboardGuideContent';
import { checkIsSuperAdmin,
  normalizeComparableEmail } from '../../lib/constants';
import { supabase } from '../../lib/supabase';
import { navigateTo } from '../../lib/navigation';
import { AdminToast, SkeletonBlock } from './adminShared';
import {
  classNames,
  normalizeRoleByEmail,
  type AdminDashboardProps,
  type AdminMenuItem,
  type AdminTab,
  type ToastState,
  type ToastType,
} from './adminHelpers';

const AdminOverview = lazy(() => import('./tabs/AdminOverviewTab'));
const AdminUsersManagement = lazy(() => import('./tabs/AdminUsersTab'));
const AdminJobs = lazy(() => import('./tabs/AdminJobsTab'));
const AdminApplicationsTab = lazy(() => import('./tabs/AdminApplicationsTab'));
const AdminCompanies = lazy(() => import('./tabs/AdminCompaniesTab'));
const AdminIntegrations = lazy(() => import('./tabs/AdminIntegrationsTab'));
const AdminAuditLogs = lazy(() => import('./tabs/AdminAuditLogsTab'));
const AdminDocumentVerification = lazy(() => import('./AdminDocumentVerification'));
const RealtimeTrafficTracker = lazy(() => import('../../components/admin/RealtimeTrafficTracker'));
const AdminTalentCatalogSection = lazy(() =>
  import('./AdminTalentComponents').then((m) => ({ default: m.AdminTalentCatalogSection }))
);
const SmartAddCvSection = lazy(() =>
  import('./AdminTalentComponents').then((m) => ({ default: m.SmartAddCvSection }))
);

function AdminTabFallback() {
  return (
    <div className="space-y-4 py-4">
      <SkeletonBlock className="h-24 w-full" />
      <SkeletonBlock className="h-80 w-full" />
    </div>
  );
}

export default function AdminDashboard({ tab = 'overview', subTab }: AdminDashboardProps) {
  const { user, userMeta, signOut } = useAuth();
  const [activeTab, setActiveTab] = useState<AdminTab>(tab);
  const [toast, setToast] = useState<ToastState | null>(null);
  const { isCollapsed, isMobileOpen, toggleCollapsed, toggleMobile, closeMobile } = usePersistentSidebar('loxer-admin-sidebar');
  const effectiveRole = user ? normalizeRoleByEmail(user.email || userMeta?.email, userMeta?.role || 'seeker') : null;
  const adminEmail = normalizeComparableEmail(userMeta?.email || user?.email) || userMeta?.email || user?.email || '';
  const isSuperAdmin = checkIsSuperAdmin(effectiveRole, adminEmail);

  useEffect(() => {
    if (tab === 'logs') {
      navigateTo('/admin/monitoring?tab=audit', true);
      return;
    }
    setActiveTab(tab);
  }, [tab]);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(null), 3500);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  useEffect(() => {
    if (activeTab === 'jobs' || (activeTab as string) === 'jasa') {
      navigateTo('/admin/dashboard', true);
    }
  }, [activeTab]);

  useEffect(() => {
    if (!user || (effectiveRole !== 'admin' && effectiveRole !== 'superadmin')) {
      if (effectiveRole === 'employer') {
        navigateTo('/employer/dashboard', true);
      } else if (effectiveRole === 'seeker') {
        navigateTo('/seeker/dashboard', true);
      }
    }
  }, [user, effectiveRole]);

  const menuItems: AdminMenuItem[] = useMemo(
    () => [
      { key: 'overview', label: 'Dashboard Admin', description: 'Pantau statistik dan kesehatan platform', href: '/admin/dashboard', icon: Home },
      { key: 'users', label: 'Manajemen Users', description: 'Kelola akun, role, device intelligence & akses', href: '/admin/users', icon: Users },
      { key: 'applications', label: 'Pelamar', description: 'Monitor semua kandidat lintas perusahaan', href: '/admin/applications', icon: ListChecks },
      { key: 'documents', label: 'Verifikasi Dokumen', description: 'Audit berkas KTP, Ijazah, CV & paklaring pelamar', href: '/admin/documents', icon: ShieldCheck },
      { key: 'companies', label: 'Perusahaan', description: 'Verifikasi profil dan aktivitas bisnis', href: '/admin/companies', icon: Building2 },
      { key: 'integrations', label: 'Integrasi API', description: 'Atur sumber lowongan dan status koneksi', href: '/admin/integrations', icon: Link2 },
      ...(effectiveRole === 'superadmin' ? [
        { key: 'monitoring', label: 'Log & Monitoring', description: 'Real-time live tail & error tracker', href: '/admin/monitoring', icon: Terminal },
        { key: 'backup', label: 'Backup Database', description: 'Ekspor, restore & Telegram bot harian', href: '/admin/backup', icon: Database },
        { key: 'dev-workbench', label: 'Developer Mode', description: 'Dual-view workbench (mobile & desktop)', href: '/admin/dev-workbench', icon: Smartphone },
        { key: 'settings', label: 'Pengaturan Sistem', description: 'Warna manual, aset media & kontrol sistem', href: '/admin/settings', icon: Sliders },
      ] : []),
    ],
    [effectiveRole]
  );
  const assistantGuides = useMemo(
    () =>
      menuItems.flatMap((item) => {
        const guide = adminGuideContent[item.href];
        if (!guide) return [];

        return [
          {
            id: item.href,
            label: item.label,
            description: item.description,
            href: item.href,
            ...guide,
          },
        ];
      }),
    [menuItems]
  );
  const currentGuideId = useMemo(() => {
    const pathname = window.location.pathname;
    return menuItems.find((item) => item.href === pathname)?.href || menuItems.find((item) => item.key === activeTab)?.href || menuItems[0]?.href;
  }, [activeTab, menuItems]);

  const showToast = useCallback((type: ToastType, message: string) => {
    setToast({ type, message });
  }, []);
  const handleSignOut = async () => {
    closeMobile();
    await signOut();
    navigateTo('/superadmin');
  };

  if (!user || (effectiveRole !== 'admin' && effectiveRole !== 'superadmin')) {
    if (effectiveRole === 'employer' || effectiveRole === 'seeker') {
      return null;
    }
    return (
      <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center px-6">
        <div className="max-w-md rounded-2xl border border-red-400/30 bg-red-500/10 p-6 text-center">
          <AlertTriangle className="mx-auto mb-3 h-8 w-8 text-red-300" />
          <p className="text-lg font-semibold">Akses admin ditolak</p>
          <p className="mt-2 text-sm text-red-200/80">Hanya akun dengan role admin yang bisa membuka halaman ini.</p>
          <a href="/" className="mt-4 inline-flex rounded-lg border border-white/20 px-4 py-2 text-sm text-white hover:bg-white/10">
            Kembali ke beranda
          </a>
        </div>
      </div>
    );
  }

  const tabTitle =
    activeTab === 'overview'
      ? 'Dashboard Admin'
      : activeTab === 'users' || activeTab === 'user-data' || activeTab === 'devices'
        ? 'Manajemen Users'
        : activeTab === 'jobs'
          ? 'Manajemen Jobs'
          : activeTab === 'applications'
            ? 'Manajemen Lamaran'
            : activeTab === 'documents'
              ? 'Verifikasi Dokumen Pelamar'
              : activeTab === 'companies'
              ? 'Manajemen Perusahaan'
              : activeTab === 'integrations'
                ? 'Integrasi API'
                : 'Audit Log';

  return (
    <div className="loxer-workspace min-h-screen bg-slate-950 text-white">
      <AdminToast toast={toast} onClose={() => setToast(null)} />

      <div className="flex min-h-screen">
        {isMobileOpen && (
          <button
            className="fixed inset-0 z-30 bg-slate-950/55 backdrop-blur-sm lg:hidden"
            onClick={closeMobile}
            aria-label="Close sidebar overlay"
          />
        )}

        <aside
          className={classNames(
            'fixed inset-y-0 left-0 z-40 flex min-h-0 w-64 flex-col overflow-hidden border-r border-cyan-500/20 gradient-sidebar transition-all duration-300',
            isMobileOpen ? 'translate-x-0' : '-translate-x-full',
            isCollapsed ? 'lg:w-20' : 'lg:w-64',
            'lg:translate-x-0'
          )}
        >
          <div className={classNames('flex h-16 items-center border-b border-white/10', isCollapsed ? 'justify-center px-3' : 'gap-2 px-5')}>
            <AppLogo variant="sidebar" showText={!isCollapsed} textClassName="text-lg font-black" />
            {!isCollapsed && (
              <span className="ml-auto rounded-full bg-rose-500/20 border border-rose-500/40 px-2 py-0.5 text-[10px] font-bold text-rose-300 shadow-sm shadow-rose-500/20">
                {effectiveRole === 'superadmin' ? 'Super Admin' : 'Admin'}
              </span>
            )}
            <button onClick={closeMobile} className="ml-auto rounded-lg p-2 text-slate-300 hover:bg-white/10 lg:hidden">
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="dashboard-sidebar-scroll min-h-0 flex-1 overflow-y-auto p-3">
            {menuItems.map((item) => {
              const Icon = item.icon;
              const isActive =
                item.href === window.location.pathname ||
                item.key === activeTab ||
                (item.key === 'users' &&
                  (activeTab === 'user-data' ||
                    activeTab === 'devices' ||
                    window.location.pathname === '/admin/user-data' ||
                    window.location.pathname === '/admin/devices'));
              return (
                <a
                  key={item.key}
                  href={item.href}
                  onClick={closeMobile}
                  title={isCollapsed ? `${item.label} - ${item.description}` : undefined}
                  className={classNames(
                    'group mb-1 flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition-all',
                    isActive
                      ? 'border border-cyan-400/30 bg-cyan-500/10 text-white shadow-lg shadow-cyan-500/10'
                      : 'border border-transparent text-slate-300 hover:border-white/10 hover:bg-slate-900/80 hover:text-white',
                    isCollapsed ? 'lg:justify-center lg:px-2' : ''
                  )}
                >
                  <Icon
                    className={classNames(
                      'h-5 w-5 shrink-0 transition-colors',
                      isActive ? 'text-cyan-400' : 'text-slate-400 group-hover:text-slate-200'
                    )}
                    strokeWidth={1.8}
                  />
                  <div className={classNames('min-w-0 flex-1', isCollapsed ? 'lg:hidden' : '')}>
                    <p className={classNames('truncate font-medium', isActive ? 'text-white font-semibold' : 'text-slate-200')}>
                      {item.label}
                    </p>
                    <p className="truncate text-[11px] text-slate-400">
                      {item.description}
                    </p>
                  </div>
                </a>
              );
            })}
          </div>

          <div className="border-t border-rose-500/20 p-3 mt-auto">
            <div className={classNames('flex items-center gap-2.5 rounded-xl border border-white/10 bg-slate-950/40 p-2.5', isCollapsed ? 'lg:justify-center lg:p-2' : '')}>
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-rose-500/20 border border-rose-500/30 text-xs font-bold text-rose-300 shrink-0">
                {(adminEmail || 'A')[0].toUpperCase()}
              </div>
              <div className={classNames('min-w-0 flex-1', isCollapsed ? 'lg:hidden' : '')}>
                <p className="truncate text-xs font-medium text-white">{adminEmail || 'admin@loxer.id'}</p>
                <p className="truncate text-[10px] text-rose-400 font-semibold">{effectiveRole === 'superadmin' ? 'Super Admin' : 'Admin'}</p>
              </div>
              <button
                onClick={handleSignOut}
                title="Logout"
                className={classNames('p-1.5 text-slate-400 hover:text-red-400 transition cursor-pointer', isCollapsed ? 'lg:hidden' : '')}
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          </div>
        </aside>

        <div className={classNames('flex min-w-0 w-full flex-col transition-all duration-300', isCollapsed ? 'lg:pl-20' : 'lg:pl-64')}>
          <header className="sticky top-0 z-30 border-b border-white/10 gradient-sidebar px-3 sm:px-4 py-3 backdrop-blur md:px-6 pt-safe">
            <div className="flex items-center justify-between gap-2 sm:gap-4">
              <div className="flex items-center gap-2 sm:gap-3 min-w-0">
                <button
                  onClick={() => {
                    if (window.innerWidth >= 1024) {
                      toggleCollapsed();
                      return;
                    }
                    toggleMobile();
                  }}
                  className="rounded-lg border border-white/10 bg-slate-950/40 p-2 text-slate-100 transition hover:bg-white/10 hover:text-cyan-200 active-press shrink-0"
                  aria-label={isCollapsed ? 'Open sidebar' : 'Close sidebar'}
                  title={isCollapsed ? 'Open sidebar' : 'Close sidebar'}
                >
                  <span className="hidden lg:block">
                    {isCollapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
                  </span>
                  <span className="lg:hidden">
                    <Menu className="h-4 w-4" />
                  </span>
                </button>
                <div className="flex items-center gap-1.5 lg:hidden shrink-0">
                  <AppLogo variant="compact" height={24} textClassName="text-base font-black shrink-0" />
                  <span className="whitespace-nowrap rounded-full bg-rose-500/20 border border-rose-500/40 px-2 py-0.5 text-[10px] font-bold text-rose-300 shadow-sm shadow-rose-500/20 shrink-0">
                    {effectiveRole === 'superadmin' ? 'Super Admin' : 'Admin'}
                  </span>
                </div>
                <div className="min-w-0 hidden md:block">
                  <p className="text-xs uppercase tracking-wider text-cyan-300 truncate">Admin / {tabTitle}</p>
                  <p className="text-sm font-semibold text-slate-100 truncate hidden sm:block">Pusat kendali data dan monitoring LOXER</p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <ThemeToggle compact variant="dark" />
                <span className="hidden sm:inline-flex whitespace-nowrap rounded-full border border-rose-400/30 bg-rose-500/20 px-3 py-1 text-xs font-semibold text-rose-200 shadow-sm shadow-rose-500/20">
                  {effectiveRole === 'superadmin' ? 'Super Admin' : 'Admin'}
                </span>
                <NotificationBell variant="dark" compact />
                <div className="hidden items-center gap-2 rounded-lg border border-white/10 bg-slate-950/35 px-3 py-1.5 lg:flex">
                  <div className="flex h-7 w-7 items-center justify-center rounded-full bg-cyan-500/20 text-xs font-bold text-cyan-300">
                    {(adminEmail || 'A')[0].toUpperCase()}
                  </div>
                  <p className="max-w-[180px] truncate text-xs text-slate-200">{adminEmail}</p>
                </div>
                <button
                  onClick={handleSignOut}
                  title="Logout"
                  className="hidden sm:inline-flex items-center gap-1 rounded-lg border border-red-400/30 bg-red-500/10 px-3 py-1.5 text-xs font-medium text-red-300 hover:bg-red-500/20 shrink-0 cursor-pointer"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>Logout</span>
                </button>
              </div>
            </div>
          </header>

          <main className="flex-1 min-w-0 w-full max-w-[min(100%,1920px)] mx-auto px-4 sm:px-6 py-5 pb-24 lg:pb-6">
            <Suspense fallback={<AdminTabFallback />}>
              {activeTab === 'overview' && (
                <AdminOverview adminId={user.id} adminEmail={adminEmail} onToast={showToast} />
              )}
              {(activeTab === 'users' || activeTab === 'user-data' || activeTab === 'devices') && (
                <AdminUsersManagement
                  adminId={user.id}
                  adminEmail={adminEmail}
                  isSuperAdmin={isSuperAdmin}
                  onToast={showToast}
                  initialSubTab={
                    subTab === 'accounts' || subTab === 'intelligence' || subTab === 'devices' || subTab === 'rbac'
                      ? subTab
                      : (activeTab === 'user-data' ? 'intelligence' : activeTab === 'devices' ? 'devices' : 'accounts')
                  }
                />
              )}
              {activeTab === 'jobs' && (
                <AdminJobs adminId={user.id} adminEmail={adminEmail} isSuperAdmin={isSuperAdmin} onToast={showToast} />
              )}
              {activeTab === 'applications' && (
                <AdminApplications
                  adminId={user.id}
                  adminEmail={adminEmail}
                  isSuperAdmin={isSuperAdmin}
                  onToast={showToast}
                  initialSubTab={subTab === 'traffic' || subTab === 'live' ? 'traffic' : undefined}
                />
              )}
              {activeTab === 'companies' && (
                <AdminCompanies adminId={user.id} adminEmail={adminEmail} isSuperAdmin={isSuperAdmin} onToast={showToast} />
              )}
              {activeTab === 'documents' && <AdminDocumentVerification />}
              {activeTab === 'integrations' && <AdminIntegrations onToast={showToast} />}
              {activeTab === 'logs' && <AdminAuditLogs />}
            </Suspense>
          </main>

          {/* Mobile Bottom Navigation Bar - Material 3 Android Native Style */}
          <nav
            aria-label="Admin Mobile Navigation"
            className="lg:hidden fixed bottom-0 left-0 right-0 z-40 border-t border-white/10 bg-slate-950/95 backdrop-blur-xl px-1 pt-1.5 pb-[max(0.6rem,env(safe-area-inset-bottom))] shadow-2xl"
          >
            <div className="flex items-center justify-around">
              {[
                { href: '/admin/dashboard', label: 'Dashboard', icon: Home, key: 'overview' },
                { href: '/admin/users', label: 'Users', icon: Users, key: 'users' },
                { href: '/admin/applications', label: 'Pelamar', icon: ListChecks, key: 'applications' },
                { href: '/admin/companies', label: 'Perusahaan', icon: Building2, key: 'companies' },
              ].map((item) => {
                const active = activeTab === item.key || window.location.pathname === item.href;
                const Icon = item.icon;
                return (
                  <a
                    key={item.key}
                    href={item.href}
                    className="flex flex-1 flex-col items-center justify-center min-h-[48px] py-1 active-press transition-transform"
                  >
                    <div
                      className={classNames(
                        'flex items-center justify-center px-3 py-1 rounded-full transition-all duration-200',
                        active
                          ? 'bg-cyan-500/20 text-cyan-300 shadow-sm border border-cyan-500/30'
                          : 'text-slate-400 hover:text-slate-200'
                      )}
                    >
                      <Icon className="h-5 w-5" strokeWidth={active ? 2.2 : 1.8} />
                    </div>
                    <span
                      className={classNames(
                        'text-[10px] tracking-tight mt-0.5 truncate max-w-[58px]',
                        active ? 'text-cyan-300 font-bold' : 'text-slate-400 font-medium'
                      )}
                    >
                      {item.label}
                    </span>
                  </a>
                );
              })}
              <button
                type="button"
                onClick={toggleMobile}
                className="flex flex-1 flex-col items-center justify-center min-h-[48px] py-1 active-press transition-transform cursor-pointer"
                aria-label="Menu Lengkap"
              >
                <div
                  className={classNames(
                    'flex items-center justify-center px-3 py-1 rounded-full transition-all duration-200',
                    isMobileOpen
                      ? 'bg-cyan-500/20 text-cyan-300 shadow-sm border border-cyan-500/30'
                      : 'text-slate-400 hover:text-slate-200'
                  )}
                >
                  <Menu className="h-5 w-5" strokeWidth={isMobileOpen ? 2.2 : 1.8} />
                </div>
                <span
                  className={classNames(
                    'text-[10px] tracking-tight mt-0.5',
                    isMobileOpen ? 'text-cyan-300 font-bold' : 'text-slate-400 font-medium'
                  )}
                >
                  Menu
                </span>
              </button>
            </div>
          </nav>

          <DashboardGuideAssistant
            workspaceLabel="Panduan Admin LOXER"
            workspaceDescription="Pilih modul admin untuk melihat ringkasan fungsi, detail operasional, dan langkah penggunaan yang paling relevan."
            storageKey="loxer-guide-admin"
            currentGuideId={currentGuideId}
            guides={assistantGuides}
          />
        </div>
      </div>
    </div>
  );
}

function AdminApplications({
  adminId,
  adminEmail,
  isSuperAdmin,
  onToast,
  initialSubTab,
}: {
  adminId: string;
  adminEmail: string;
  isSuperAdmin?: boolean;
  onToast: (type: ToastType, message: string) => void;
  initialSubTab?: 'applications' | 'talents' | 'smart-cv' | 'traffic';
}) {
  const [activeSubTab, setActiveSubTab] = useState<'applications' | 'talents' | 'smart-cv' | 'traffic'>(() => {
    if (initialSubTab) return initialSubTab;
    if (typeof window !== 'undefined') {
      const p = new URLSearchParams(window.location.search);
      if (
        p.get('view') === 'traffic' ||
        p.get('sub') === 'traffic' ||
        p.get('view') === 'live' ||
        p.get('sub') === 'live' ||
        p.get('view') === 'pengunjung' ||
        p.get('sub') === 'pengunjung'
      ) return 'traffic';
      if (p.get('view') === 'smart-cv' || p.get('sub') === 'smart-cv' || p.get('view') === 'smart-add' || p.get('sub') === 'smart-add') return 'smart-cv';
      if (
        p.get('view') === 'talents' ||
        p.get('view') === 'pelamar' ||
        p.get('sub') === 'talents' ||
        p.get('sub') === 'pelamar' ||
        p.get('view') === 'iklan' ||
        p.get('view') === 'ads'
      ) return 'talents';
    }
    return 'applications';
  });

  const [applicationsTotal, setApplicationsTotal] = useState(0);
  const [talentsCount, setTalentsCount] = useState<number | null>(null);
  const [refreshSignal, setRefreshSignal] = useState(0);

  const loadTalentsCount = useCallback(async () => {
    if (!supabase) return;
    try {
      const { count } = await supabase
        .from('talent_marketplace_posts')
        .select('id', { count: 'exact', head: true });
      if (typeof count === 'number') setTalentsCount(count);
    } catch {
      // Non-fatal badge count fallback
    }
  }, []);

  useEffect(() => {
    void loadTalentsCount();
  }, [loadTalentsCount, refreshSignal]);

  const handleSubTabChange = (tab: 'applications' | 'talents' | 'smart-cv' | 'traffic') => {
    setActiveSubTab(tab);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (tab === 'applications') {
        url.searchParams.delete('view');
        url.searchParams.delete('sub');
      } else if (tab === 'talents') {
        url.searchParams.set('view', 'talents');
      } else if (tab === 'smart-cv') {
        url.searchParams.set('view', 'smart-cv');
      } else if (tab === 'traffic') {
        url.searchParams.set('view', 'traffic');
      }
      window.history.replaceState({}, '', url.toString());
    }
  };

  const refreshAll = () => {
    setRefreshSignal((prev) => prev + 1);
  };

  return (
    <section className="space-y-5">
      {/* Sub-Feature Tab Navigator: Data Lamaran vs Katalog Pelamar Kerja vs Smart Add CV */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-2xl border border-slate-200/90 dark:border-white/10 bg-white/95 dark:bg-slate-900/90 p-2.5 backdrop-blur-md shadow-sm">
        <div className="flex items-center gap-1.5 p-1 rounded-xl bg-slate-100 dark:bg-slate-950/60 border border-slate-200/80 dark:border-white/5 overflow-x-auto max-w-full">
          <button
            onClick={() => handleSubTabChange('applications')}
            className={`flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-all whitespace-nowrap ${
              activeSubTab === 'applications'
                ? 'bg-gradient-to-r from-sky-500 to-cyan-500 text-white shadow-md shadow-cyan-500/25'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-white dark:hover:bg-white/5'
            }`}
          >
            <ListChecks className="w-4 h-4" />
            <span>Data Lamaran Masuk</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                activeSubTab === 'applications' ? 'bg-white/20 text-white' : 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-400'
              }`}
            >
              {applicationsTotal}
            </span>
          </button>

          <button
            onClick={() => handleSubTabChange('talents')}
            className={`flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-all whitespace-nowrap ${
              activeSubTab === 'talents'
                ? 'bg-gradient-to-r from-sky-500 to-cyan-500 text-white shadow-md shadow-cyan-500/25'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-white dark:hover:bg-white/5'
            }`}
          >
            <Users className="w-4 h-4" />
            <span>Katalog Pelamar Kerja</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                activeSubTab === 'talents' ? 'bg-white/20 text-white' : 'bg-cyan-500/10 dark:bg-cyan-500/20 text-cyan-700 dark:text-cyan-300'
              }`}
            >
              {talentsCount ?? '...'}
            </span>
          </button>

          <button
            onClick={() => handleSubTabChange('smart-cv')}
            className={`flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-all whitespace-nowrap ${
              activeSubTab === 'smart-cv'
                ? 'bg-gradient-to-r from-emerald-500 via-teal-500 to-cyan-500 text-white shadow-md shadow-emerald-500/25 ring-1 ring-white/20'
                : 'text-amber-700 dark:text-amber-400 hover:text-amber-900 dark:hover:text-white hover:bg-amber-100/60 dark:hover:bg-white/5 border border-amber-500/30 bg-amber-500/10'
            }`}
          >
            <Sparkles className="w-4 h-4 text-amber-500 dark:text-amber-300 animate-pulse" />
            <span>Smart Add CV</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[9px] font-bold tracking-wider uppercase ${
                activeSubTab === 'smart-cv'
                  ? 'bg-white/20 text-white'
                  : 'bg-amber-400/20 text-amber-700 dark:text-amber-300 border border-amber-400/30'
              }`}
            >
              Gemini 3.8
            </span>
          </button>

          <button
            onClick={() => handleSubTabChange('traffic')}
            className={`flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-all whitespace-nowrap ${
              activeSubTab === 'traffic'
                ? 'bg-gradient-to-r from-rose-500 via-pink-500 to-purple-600 text-white shadow-md shadow-rose-500/25 ring-1 ring-white/20'
                : 'text-rose-700 dark:text-rose-400 hover:text-rose-900 dark:hover:text-white hover:bg-rose-100/60 dark:hover:bg-white/5 border border-rose-500/30 bg-rose-500/10'
            }`}
          >
            <Activity className="w-4 h-4 text-rose-500 dark:text-rose-300 animate-pulse" />
            <span>Deteksi Trafik Real-time</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[9px] font-bold tracking-wider uppercase ${
                activeSubTab === 'traffic'
                  ? 'bg-white/20 text-white'
                  : 'bg-rose-400/20 text-rose-700 dark:text-rose-300 border border-rose-400/30'
              }`}
            >
              Live
            </span>
          </button>
        </div>

        <div className="flex items-center gap-2 px-1">
          <button
            onClick={refreshAll}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-white/10 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 px-3 py-1.5 text-xs text-slate-700 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition shadow-sm"
            title="Segarkan data"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      <Suspense fallback={<AdminTabFallback />}>
        {activeSubTab === 'applications' && (
          <AdminApplicationsTab
            adminId={adminId}
            adminEmail={adminEmail}
            isSuperAdmin={isSuperAdmin}
            onToast={onToast}
            talentsCount={talentsCount}
            refreshSignal={refreshSignal}
            onOpenTalents={() => handleSubTabChange('talents')}
            onOpenTraffic={() => handleSubTabChange('traffic')}
            onTotalChange={setApplicationsTotal}
          />
        )}

        {activeSubTab === 'talents' && (
          <AdminTalentCatalogSection
            key={refreshSignal}
            onToast={onToast}
            onNavigateToSmartAdd={() => handleSubTabChange('smart-cv')}
          />
        )}

        {activeSubTab === 'smart-cv' && (
          <SmartAddCvSection
            onToast={onToast}
            onSaved={() => {
              setRefreshSignal((prev) => prev + 1);
              handleSubTabChange('talents');
            }}
          />
        )}

        {activeSubTab === 'traffic' && (
          <div className="animate-fade-in">
            <RealtimeTrafficTracker onToast={onToast} />
          </div>
        )}
      </Suspense>
    </section>
  );
}

