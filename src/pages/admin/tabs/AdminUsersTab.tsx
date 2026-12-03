import {
  Pagination,
  SkeletonBlock,
} from '../adminShared';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  lazy,
  Suspense } from 'react';
import {
  Search,
  ShieldCheck,
  ShieldX,
  Users,
  X,
  Smartphone,
  Layers,
  Key,
  } from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import { useAuth } from '../../../contexts/useAuth';
import { formatRelativeTime,
  logAdminAction } from '../../../lib/adminUtils';
import { checkIsSuperAdmin,
  isDefaultAdminEmail } from '../../../lib/constants';
import { AdminUserRow,
  AuditLog,
  UserRole } from '../../../lib/types';
import {
  INTERNAL_ROLES,
  PAGE_SIZE,
  USER_ROLES,
  badgeRoleClass,
  classNames,
  normalizeRoleByEmail,
  roleLabel,
  type ToastType,
} from '../adminHelpers';
const AdminUserDataCenter = lazy(() => import('../AdminUserDataCenter'));
const AdminDeviceManagement = lazy(() => import('../AdminDeviceManagement'));
const AdminRbacMatrix = lazy(() => import('../AdminRbacMatrix'));

function AdminUsers({
  adminId,
  adminEmail,
  isSuperAdmin,
  onToast,
  onOpenRbac,
}: {
  adminId: string;
  adminEmail: string;
  isSuperAdmin?: boolean;
  onToast: (type: ToastType, message: string) => void;
  onOpenRbac?: () => void;
}) {
  const { user, userMeta } = useAuth();
  const currentAdminEmail = adminEmail || user?.email || userMeta?.email || '';
  const currentRole = userMeta?.role || (user ? normalizeRoleByEmail(currentAdminEmail, 'seeker') : null);
  const isSuperAdminUser = Boolean(
    isSuperAdmin ||
    checkIsSuperAdmin(currentRole, currentAdminEmail) ||
    isDefaultAdminEmail(currentAdminEmail) ||
    checkIsSuperAdmin()
  );
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<AdminUserRow[]>([]);
  const [total, setTotal] = useState(0);
  const [internalCount, setInternalCount] = useState(0);
  const [userCount, setUserCount] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | UserRole>('all');
  const [sortBy, setSortBy] = useState<'newest' | 'oldest' | 'email'>('newest');
  // 'internal' = akun pengelola web | 'user' = akun perusahaan/seeker/jasa
  const [accountCategory, setAccountCategory] = useState<'internal' | 'user'>('internal');
  const [selected, setSelected] = useState<AdminUserRow | null>(null);
  const limitedModeWarnedRef = useRef(false);
  const [detailLoading, setDetailLoading] = useState(false);
  // Add Internal Account modal state
  const [showAddInternal, setShowAddInternal] = useState(false);
  const [addInternalForm, setAddInternalForm] = useState({ email: '', role: 'admin', name: '' });
  const [addInternalLoading, setAddInternalLoading] = useState(false);
  const [detailData, setDetailData] = useState<{
    seeker?: Record<string, unknown> | null;
    employer?: Record<string, unknown> | null;
    skills: Array<{ skill_name: string }>;
    experiences: Array<{ company_name: string; position: string }>;
    applications: Array<{ id: string; status: string; applied_at: string }>;
    jobs: Array<{ id: string; title: string; status: string }>;
    logs: AuditLog[];
  }>({
    seeker: null,
    employer: null,
    skills: [],
    experiences: [],
    applications: [],
    jobs: [],
    logs: [],
  });

  // Filter rows based on search query (category and role are already filtered on server/DB)
  const filteredRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return rows;
    return rows.filter(
      (row) =>
        row.email.toLowerCase().includes(query) ||
        (row.full_name || '').toLowerCase().includes(query) ||
        (row.company_name || '').toLowerCase().includes(query)
    );
  }, [rows, search]);

  const loadUsersPage = useCallback(async (options?: { silent?: boolean }) => {
    if (!supabase) return;
    const silent = options?.silent ?? false;
    if (!silent) setLoading(true);
    let proxyFailed = false;

    // Prefer server-side admin proxy (uses service role + verifies access token) to avoid RLS/permission issues on client.
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (token) {
        const url = new URL('/api/admin/users', window.location.origin);
        url.searchParams.set('page', String(page));
        url.searchParams.set('page_size', String(PAGE_SIZE));
        url.searchParams.set('role', roleFilter);
        url.searchParams.set('category', accountCategory);
        url.searchParams.set('sort', sortBy);

        const res = await fetch(url.toString(), {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });

        if (res.ok) {
          const payload = (await res.json()) as {
            rows: AdminUserRow[];
            total: number;
            internalTotal?: number;
            userTotal?: number;
          };
          setRows(payload.rows || []);
          setTotal(payload.total || 0);
          if (typeof payload.internalTotal === 'number') {
            setInternalCount(payload.internalTotal);
          }
          if (typeof payload.userTotal === 'number') {
            setUserCount(payload.userTotal);
          }
          setLoading(false);
          return;
        }

        const errPayload = (await res.json().catch(() => null)) as { message?: string } | null;
        const message = errPayload?.message || `HTTP ${res.status}`;
        console.warn('[AdminUsers] /api/admin/users failed, falling back to direct Supabase query:', message);
        proxyFailed = true;
      }
    } catch (e) {
      console.warn('[AdminUsers] /api/admin/users call failed, falling back to direct Supabase query:', e);
      proxyFailed = true;
    }

    const from = (page - 1) * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;

    const baseSelectWithBan = 'id, email, role, created_at, is_banned';
    const baseSelectNoBan = 'id, email, role, created_at';

    let query = supabase.from('users_meta').select(baseSelectWithBan, { count: 'exact' });

    if (roleFilter !== 'all') {
      query = query.eq('role', roleFilter);
    } else if (accountCategory === 'internal') {
      query = query.in('role', INTERNAL_ROLES);
    } else {
      query = query.in('role', USER_ROLES);
    }

    if (sortBy === 'newest') query = query.order('created_at', { ascending: false });
    if (sortBy === 'oldest') query = query.order('created_at', { ascending: true });
    if (sortBy === 'email') query = query.order('email', { ascending: true });

    let { data, count, error } = await query.range(from, to);

    // Backward-compatible fallback if DB migration that adds users_meta.is_banned hasn't been applied yet.
    if (error && /is_banned/i.test(error.message)) {
      console.warn('[AdminUsers] users_meta.is_banned missing, retrying without column');
      query = supabase.from('users_meta').select(baseSelectNoBan, { count: 'exact' });
      if (roleFilter !== 'all') {
        query = query.eq('role', roleFilter);
      } else if (accountCategory === 'internal') {
        query = query.in('role', INTERNAL_ROLES);
      } else {
        query = query.in('role', USER_ROLES);
      }
      if (sortBy === 'newest') query = query.order('created_at', { ascending: false });
      if (sortBy === 'oldest') query = query.order('created_at', { ascending: true });
      if (sortBy === 'email') query = query.order('email', { ascending: true });
      ({ data, count, error } = await query.range(from, to));
      if (!error) {
        data = ((data || []) as AdminUserRow[]).map((row) => ({ ...row, is_banned: false }));
      }
    }

    if (error) {
      console.error('[AdminUsers] fetch users_meta failed:', error);
      onToast('error', `Gagal memuat data users: ${error.message}`);
      setLoading(false);
      return;
    }

    // Query global category counts in direct supabase fallback
    try {
      const [intCountRes, usrCountRes] = await Promise.all([
        supabase.from('users_meta').select('*', { count: 'exact', head: true }).in('role', INTERNAL_ROLES),
        supabase.from('users_meta').select('*', { count: 'exact', head: true }).in('role', USER_ROLES),
      ]);
      if (typeof intCountRes.count === 'number') setInternalCount(intCountRes.count);
      if (typeof usrCountRes.count === 'number') setUserCount(usrCountRes.count);
    } catch {
      // ignore
    }

    const users = (data || []) as Array<AdminUserRow>;
    const userIds = users.map((u) => u.id);

    const [seekerRes, companyRes] = await Promise.all([
      userIds.length
        ? supabase.from('seeker_profiles').select('user_id, full_name').in('user_id', userIds)
        : Promise.resolve({ data: [], error: null } as { data: Array<{ user_id: string; full_name: string }>; error: null }),
      userIds.length
        ? supabase.from('companies').select('user_id, name').in('user_id', userIds)
        : Promise.resolve({ data: [], error: null } as { data: Array<{ user_id: string; name: string }>; error: null }),
    ]);

    if (seekerRes.error) console.warn('[AdminUsers] fetch seeker_profiles failed:', seekerRes.error);
    if (companyRes.error) console.warn('[AdminUsers] fetch companies failed:', companyRes.error);

    const seekerMap = new Map((seekerRes.data || []).map((s) => [s.user_id, s.full_name]));
    const companyMap = new Map((companyRes.data || []).map((s) => [s.user_id, s.name]));

    setRows(
      users.map((row) => ({
        ...row,
        role: normalizeRoleByEmail(row.email, row.role),
        full_name: seekerMap.get(row.id),
        company_name: companyMap.get(row.id),
      }))
    );
    setTotal(count || 0);

    if (proxyFailed && !limitedModeWarnedRef.current) {
      onToast('info', 'Data admin masih mode terbatas. Isi SUPABASE_SERVICE_ROLE_KEY agar sinkronisasi lintas semua user berjalan penuh.');
      limitedModeWarnedRef.current = true;
    }

    setLoading(false);
  }, [onToast, page, roleFilter, sortBy, accountCategory]);

  useEffect(() => {
    loadUsersPage();
  }, [loadUsersPage]);

  useEffect(() => {
    if (!supabase) return;

    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const queueRefresh = () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        loadUsersPage({ silent: true });
      }, 250);
    };

    const channel = supabase
      .channel(`admin-users-live-${page}-${roleFilter}-${sortBy}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'users_meta' }, queueRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'seeker_profiles' }, queueRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'companies' }, queueRefresh)
      .subscribe();

    return () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      channel.unsubscribe();
    };
  }, [loadUsersPage, page, roleFilter, sortBy]);

  async function refreshCurrentPage() {
    await loadUsersPage({ silent: true });
  }

  async function handleChangeRole(row: AdminUserRow) {
    if (!supabase) return;
    const nextRole = window.prompt(`Ganti role untuk ${row.email} (seeker/employer/admin):`, row.role);
    if (!nextRole || !['seeker', 'employer', 'admin'].includes(nextRole)) return;
    if (nextRole === row.role) return;

    const { error } = await supabase.from('users_meta').update({ role: nextRole }).eq('id', row.id);
    if (error) {
      onToast('error', `Gagal ubah role: ${error.message}`);
      return;
    }

    await logAdminAction(adminId, adminEmail, 'change_role', 'user', row.id, `${row.email}: ${row.role} -> ${nextRole}`);
    onToast('success', `Role ${row.email} berhasil diubah ke ${nextRole}.`);
    refreshCurrentPage();
  }

  async function handleBanUser(row: AdminUserRow) {
    if (!supabase) return;
    const nextBan = !row.is_banned;
    const { error } = await supabase.from('users_meta').update({ is_banned: nextBan }).eq('id', row.id);
    if (error) {
      if (/is_banned/i.test(error.message)) {
        onToast('error', 'Fitur suspend belum aktif: jalankan migration Supabase untuk menambah kolom users_meta.is_banned.');
        return;
      }
      onToast('error', `Gagal update status suspend: ${error.message}`);
      return;
    }

    await logAdminAction(
      adminId,
      adminEmail,
      'ban_user',
      'user',
      row.id,
      `${nextBan ? 'Suspend' : 'Unsuspend'} user: ${row.email}`
    );
    onToast('success', nextBan ? 'User berhasil di-suspend.' : 'Suspend user dibuka kembali.');
    refreshCurrentPage();
  }

  async function handleDeleteUser(row: AdminUserRow) {
    if (!supabase) return;

    if (row.id === adminId || isDefaultAdminEmail(row.email)) {
      onToast('error', 'Tidak dapat menghapus akun Super Admin utama.');
      return;
    }

    const isSuper = Boolean(
      isSuperAdmin ||
      isSuperAdminUser ||
      checkIsSuperAdmin(userMeta?.role, currentAdminEmail) ||
      isDefaultAdminEmail(currentAdminEmail) ||
      checkIsSuperAdmin()
    );

    // Khusus Super Admin: Langsung hapus permanen tanpa perlu konfirmasi / ketik email
    if (!isSuper) {
      const confirmation = window.prompt(`Ketik email user untuk konfirmasi hapus permanen: ${row.email}`);
      if (confirmation !== row.email) return;
    }

    const [deleteMeta] = await Promise.all([
      supabase.from('users_meta').delete().eq('id', row.id),
      supabase.from('seeker_profiles').delete().eq('user_id', row.id),
      supabase.from('companies').delete().eq('user_id', row.id),
    ]);

    if (deleteMeta.error) {
      onToast('error', `Gagal hapus user: ${deleteMeta.error.message}`);
      return;
    }

    await logAdminAction(
      adminId,
      currentAdminEmail || adminEmail,
      'delete_user',
      'user',
      row.id,
      `Delete user profile: ${row.email}${isSuper ? ' (Super Admin Bypass Konfirmasi)' : ''}`
    );
    onToast(
      'success',
      isSuper
        ? `[Super Admin] User ${row.email} berhasil dihapus permanen.`
        : 'Data user berhasil dihapus.'
    );
    refreshCurrentPage();
  }

  async function handleViewDetail(row: AdminUserRow) {
    if (!supabase) return;
    setSelected(row);
    setDetailLoading(true);

    const [seekerRes, employerRes, logRes] = await Promise.all([
      supabase.from('seeker_profiles').select('*').eq('user_id', row.id).maybeSingle(),
      supabase.from('companies').select('*').eq('user_id', row.id).maybeSingle(),
      supabase.from('audit_logs').select('*').eq('target_id', row.id).order('created_at', { ascending: false }).limit(5),
    ]);

    const seekerId = seekerRes.data?.id as string | undefined;
    const employerId = employerRes.data?.id as string | undefined;

    const [skillRes, expRes, appRes, jobsRes] = await Promise.all([
      seekerId
        ? supabase.from('seeker_skills').select('skill_name').eq('seeker_id', seekerId).limit(20)
        : Promise.resolve({ data: [], error: null } as { data: Array<{ skill_name: string }>; error: null }),
      seekerId
        ? supabase.from('seeker_experience').select('company_name, position').eq('seeker_id', seekerId).limit(20)
        : Promise.resolve({ data: [], error: null } as { data: Array<{ company_name: string; position: string }>; error: null }),
      seekerId
        ? supabase.from('applications').select('id, status, applied_at').eq('seeker_id', seekerId).order('applied_at', { ascending: false }).limit(5)
        : Promise.resolve({ data: [], error: null } as { data: Array<{ id: string; status: string; applied_at: string }>; error: null }),
      employerId
        ? supabase.from('job_listings').select('id, title, status').eq('company_id', employerId).order('created_at', { ascending: false }).limit(5)
        : Promise.resolve({ data: [], error: null } as { data: Array<{ id: string; title: string; status: string }>; error: null }),
    ]);

    setDetailData({
      seeker: seekerRes.data as Record<string, unknown> | null,
      employer: employerRes.data as Record<string, unknown> | null,
      skills: (skillRes.data || []) as Array<{ skill_name: string }>,
      experiences: (expRes.data || []) as Array<{ company_name: string; position: string }>,
      applications: (appRes.data || []) as Array<{ id: string; status: string; applied_at: string }>,
      jobs: (jobsRes.data || []) as Array<{ id: string; title: string; status: string }>,
      logs: (logRes.data || []) as AuditLog[],
    });
    setDetailLoading(false);
  }

  async function handleAddInternalAccount() {
    if (!supabase) return;
    const { email, role } = addInternalForm;
    if (!email || !role) return;
    setAddInternalLoading(true);
    try {
      // Check if user already exists in users_meta by email
      const { data: existing } = await supabase.from('users_meta').select('id').eq('email', email).maybeSingle();
      if (existing) {
        // Update role of existing user
        const { error } = await supabase.from('users_meta').update({ role }).eq('email', email);
        if (error) throw error;
        onToast('success', `Role ${email} berhasil diubah ke ${role}.`);
      } else {
        // Insert new internal account entry (without auth — link later)
        const { error } = await supabase.from('users_meta').insert({ email, role, id: crypto.randomUUID(), created_at: new Date().toISOString() });
        if (error) throw error;
        onToast('success', `Akun internal ${email} (${role}) berhasil ditambahkan.`);
      }
      await logAdminAction(adminId, adminEmail, 'add_internal_user', 'user', email, `Added internal account: ${email} as ${role}`);
      setShowAddInternal(false);
      setAddInternalForm({ email: '', role: 'admin', name: '' });
      refreshCurrentPage();
    } catch (err: unknown) {
      onToast('error', `Gagal tambah akun internal: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setAddInternalLoading(false);
    }
  }

  return (
    <section className="space-y-4">
      {/* ── Category Tab: Akun Internal vs Akun User ── */}
      <div className="rounded-2xl border border-slate-200/80 dark:border-white/10 bg-slate-100/90 dark:bg-slate-900/90 backdrop-blur-md p-1.5 flex gap-1.5 shadow-md shadow-slate-200/50 dark:shadow-xl dark:shadow-black/20">
        <button
          type="button"
          onClick={() => { setAccountCategory('internal'); setPage(1); setRoleFilter('all'); }}
          className={classNames(
            'flex-1 flex items-center justify-center gap-2.5 px-4 py-3 rounded-xl text-sm font-bold transition-all cursor-pointer',
            accountCategory === 'internal'
              ? 'bg-gradient-to-r from-rose-600 to-pink-600 text-white shadow-lg shadow-rose-600/30 border border-rose-400/30'
              : 'text-slate-600 hover:text-slate-900 hover:bg-white/80 dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/5'
          )}
        >
          <ShieldCheck className="h-4 w-4" />
          <span>Akun Internal</span>
          <span className={classNames(
            'rounded-full px-2.5 py-0.5 text-[11px] font-bold transition-colors',
            accountCategory === 'internal'
              ? 'bg-white/25 text-white shadow-sm'
              : 'bg-slate-200/90 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
          )}>{internalCount}</span>
        </button>
        <button
          type="button"
          onClick={() => { setAccountCategory('user'); setPage(1); setRoleFilter('all'); }}
          className={classNames(
            'flex-1 flex items-center justify-center gap-2.5 px-4 py-3 rounded-xl text-sm font-bold transition-all cursor-pointer',
            accountCategory === 'user'
              ? 'bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-lg shadow-indigo-600/30 border border-indigo-400/30'
              : 'text-slate-600 hover:text-slate-900 hover:bg-white/80 dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/5'
          )}
        >
          <Users className="h-4 w-4" />
          <span>Akun User</span>
          <span className={classNames(
            'rounded-full px-2.5 py-0.5 text-[11px] font-bold transition-colors',
            accountCategory === 'user'
              ? 'bg-white/25 text-white shadow-sm'
              : 'bg-slate-200/90 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
          )}>{userCount}</span>
        </button>
      </div>

      {/* ── Category Description Banner ── */}
      {accountCategory === 'internal' ? (
        <div className="rounded-xl border border-rose-200 dark:border-rose-500/20 bg-rose-50/80 dark:bg-rose-500/5 px-4 py-3 flex items-start gap-3">
          <ShieldCheck className="h-5 w-5 text-rose-600 dark:text-rose-400 mt-0.5 shrink-0" />
          <div>
            <p className="text-sm font-semibold text-rose-900 dark:text-rose-300">Akun Internal — Pengelola Web</p>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">Daftar akun khusus pengelolaan platform: Super Admin, Admin, Marketing, dan Customer Service.</p>
          </div>
          <div className="ml-auto flex items-center gap-2 shrink-0">
            {onOpenRbac && (
              <button
                type="button"
                onClick={onOpenRbac}
                className="rounded-lg border border-amber-300 dark:border-amber-500/30 bg-amber-100/80 dark:bg-amber-500/10 px-3 py-1.5 text-xs font-bold text-amber-900 dark:text-amber-300 hover:bg-amber-200/80 dark:hover:bg-amber-500/20 hover:border-amber-400/50 transition-all flex items-center gap-1.5 shadow-sm shadow-amber-950/10 cursor-pointer"
                title="Kelola hak akses modul operasional untuk setiap peran"
              >
                <Key className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                <span>Kelola Hak Akses (RBAC)</span>
              </button>
            )}
            {isSuperAdminUser && (
              <button
                type="button"
                onClick={() => setShowAddInternal(true)}
                className="rounded-lg border border-rose-300 dark:border-rose-400/30 bg-rose-100/80 dark:bg-rose-500/15 px-3 py-1.5 text-xs font-bold text-rose-900 dark:text-rose-300 hover:bg-rose-200/80 dark:hover:bg-rose-500/25 transition-colors cursor-pointer"
              >
                + Tambah Akun Internal
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-indigo-200 dark:border-indigo-500/20 bg-indigo-50/80 dark:bg-indigo-500/5 px-4 py-3 flex items-start gap-3">
          <Users className="h-5 w-5 text-indigo-600 dark:text-indigo-400 mt-0.5 shrink-0" />
          <div>
            <p className="text-sm font-semibold text-indigo-900 dark:text-indigo-300">Akun User — Pengguna Platform</p>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">Daftar akun pengguna terdaftar: Perusahaan (Employer), Pencari Kerja (Seeker), dan Penyedia Jasa.</p>
          </div>
        </div>
      )}

      <div className="rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 p-4 shadow-sm">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
          <div className="relative md:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400 dark:text-slate-500" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={accountCategory === 'internal' ? 'Cari email admin / nama...' : 'Cari email / nama / perusahaan...'}
              className="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 py-2 pl-9 pr-3 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-rose-500/30"
            />
          </div>
          <select
            value={roleFilter}
            onChange={(e) => {
              setPage(1);
              setRoleFilter(e.target.value as 'all' | UserRole);
            }}
            className="rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-rose-500/30"
          >
            <option value="all">Semua Role</option>
            {accountCategory === 'internal' ? (
              <>
                <option value="superadmin">Super Admin</option>
                <option value="admin">Admin</option>
                <option value="marketing">Marketing</option>
                <option value="customer_service">Customer Service</option>
              </>
            ) : (
              <>
                <option value="employer">Perusahaan (Employer)</option>
                <option value="seeker">Pencari Kerja (Seeker)</option>
                <option value="jasa">Penyedia Jasa</option>
              </>
            )}
          </select>
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as 'newest' | 'oldest' | 'email')}
            className="rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-rose-500/30"
          >
            <option value="newest">Terbaru</option>
            <option value="oldest">Terlama</option>
            <option value="email">A-Z Email</option>
          </select>
        </div>
      </div>

      {/* ── Add Internal Account Modal ── */}
      {showAddInternal && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-rose-300 dark:border-rose-500/20 bg-white dark:bg-slate-900 p-6 shadow-2xl shadow-rose-900/20 text-slate-900 dark:text-white">
            <div className="mb-5 flex items-center justify-between">
              <div>
                <h3 className="text-lg font-black text-slate-900 dark:text-white">Tambah Akun Internal</h3>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Tambah akun pengelola platform (Admin, Marketing, CS)</p>
              </div>
              <button onClick={() => setShowAddInternal(false)} className="text-slate-400 hover:text-slate-600 dark:hover:text-white cursor-pointer"><X className="h-5 w-5" /></button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-700 dark:text-slate-300">Email Akun</label>
                <input
                  type="email"
                  value={addInternalForm.email}
                  onChange={(e) => setAddInternalForm(f => ({ ...f, email: e.target.value }))}
                  placeholder="contoh@loxer.web.id"
                  className="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2.5 text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-rose-500/50 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-700 dark:text-slate-300">Role</label>
                <select
                  value={addInternalForm.role}
                  onChange={(e) => setAddInternalForm(f => ({ ...f, role: e.target.value }))}
                  className="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2.5 text-sm text-slate-900 dark:text-slate-200 focus:border-rose-500/50 focus:outline-none"
                >
                  {isSuperAdminUser && <option value="superadmin">Super Admin (Pemilik)</option>}
                  <option value="admin">Admin</option>
                  <option value="marketing">Marketing</option>
                  <option value="customer_service">Customer Service</option>
                </select>
              </div>
            </div>
            <div className="mt-5 flex gap-2">
              <button
                onClick={() => setShowAddInternal(false)}
                className="flex-1 rounded-lg border border-slate-200 dark:border-white/10 px-4 py-2.5 text-sm text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/5 cursor-pointer"
              >
                Batal
              </button>
              <button
                onClick={handleAddInternalAccount}
                disabled={addInternalLoading || !addInternalForm.email}
                className="flex-1 rounded-lg bg-gradient-to-r from-rose-600 to-pink-600 px-4 py-2.5 text-sm font-bold text-white shadow-lg shadow-rose-600/25 hover:from-rose-500 hover:to-pink-500 disabled:opacity-50 transition-all cursor-pointer"
              >
                {addInternalLoading ? 'Menyimpan...' : 'Simpan Akun'}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 shadow-sm">
        {loading ? (
          <div className="space-y-3 p-4">
            <SkeletonBlock className="h-10" />
            <SkeletonBlock className="h-10" />
            <SkeletonBlock className="h-10" />
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800/80 text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-white/10">
              <tr>
                <th className="px-4 py-3 text-left">#</th>
                <th className="px-4 py-3 text-left">User</th>
                <th className="px-4 py-3 text-left">Email</th>
                <th className="px-4 py-3 text-left">Role</th>
                <th className="px-4 py-3 text-left">Bergabung</th>
                <th className="px-4 py-3 text-left">Status</th>
                <th className="px-4 py-3 text-left">Aksi</th>
              </tr>
            </thead>
            <tbody>
              {filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-12 text-center text-slate-500 dark:text-slate-400">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <Users className="h-8 w-8 text-slate-400 dark:text-slate-500 opacity-60" />
                      <p className="font-semibold text-sm text-slate-800 dark:text-slate-200">
                        Tidak ada akun {accountCategory === 'internal' ? 'internal' : 'pengguna'} ditemukan
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {search ? 'Coba ubah kata kunci pencarian Anda' : 'Belum ada data pada kategori ini'}
                      </p>
                    </div>
                  </td>
                </tr>
              ) : (
                filteredRows.map((row, idx) => (
                  <tr
                    key={row.id}
                    className={`border-b border-slate-100 dark:border-white/5 text-slate-700 dark:text-slate-300 transition-colors ${
                      idx % 2 === 0
                        ? 'bg-white hover:bg-slate-50/80 dark:bg-[#0b1329] dark:hover:bg-[#1e2c4d]'
                        : 'bg-slate-50/40 hover:bg-slate-50/80 dark:bg-[#162038] dark:hover:bg-[#1e2c4d]'
                    }`}
                  >
                    <td className="px-4 py-3 text-slate-500 dark:text-slate-400">{(page - 1) * PAGE_SIZE + idx + 1}</td>
                    <td className="px-4 py-3">
                      <p className="font-medium text-slate-900 dark:text-white">{row.full_name || row.company_name || '-'}</p>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-700 dark:text-slate-300">{row.email}</td>
                    <td className="px-4 py-3">
                      <span className={classNames('rounded-full px-2.5 py-0.5 text-xs', badgeRoleClass(row.role))}>{roleLabel(row.role)}</span>
                    </td>
                    <td className="px-4 py-3 text-slate-600 dark:text-slate-400">{new Date(row.created_at).toLocaleDateString('id-ID')}</td>
                    <td className="px-4 py-3">
                      {row.is_banned ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-red-100 dark:bg-red-500/20 border border-red-200 dark:border-red-500/30 px-2.5 py-0.5 text-xs font-semibold text-red-700 dark:text-red-300">
                          <ShieldX className="h-3.5 w-3.5" /> Suspended
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 dark:bg-emerald-500/20 border border-emerald-200 dark:border-emerald-500/30 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                          <ShieldCheck className="h-3.5 w-3.5" /> Aktif
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1.5 text-xs">
                        <button
                          onClick={() => handleViewDetail(row)}
                          className="rounded-md border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-white/5 px-2.5 py-1 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10 transition-colors cursor-pointer"
                        >
                          Detail
                        </button>
                        <button
                          onClick={() => handleChangeRole(row)}
                          className="rounded-md border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-white/5 px-2.5 py-1 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10 transition-colors cursor-pointer"
                        >
                          Ganti Role
                        </button>
                        <button
                          onClick={() => handleBanUser(row)}
                          className="rounded-md border border-red-200 dark:border-red-400/30 bg-red-50/50 dark:bg-red-500/10 px-2.5 py-1 text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-500/20 transition-colors cursor-pointer"
                        >
                          {row.is_banned ? 'Buka Suspend' : 'Suspend'}
                        </button>
                        <button
                          onClick={() => handleDeleteUser(row)}
                          className="rounded-md border border-red-300 dark:border-red-500/40 bg-red-50/50 dark:bg-red-500/10 px-2.5 py-1 text-red-700 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-600/20 transition-colors cursor-pointer"
                        >
                          Hapus
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}
      </div>

      <Pagination page={page} total={total} onChange={setPage} />

      {selected && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm">
          <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 p-5 shadow-2xl text-slate-900 dark:text-white">
            <div className="mb-4 flex items-start justify-between">
              <div>
                <h3 className="text-lg font-semibold text-slate-900 dark:text-white">Detail User</h3>
                <p className="text-sm text-slate-500 dark:text-slate-400">{selected.email}</p>
              </div>
              <button onClick={() => setSelected(null)} className="text-slate-400 hover:text-slate-600 dark:hover:text-white font-medium text-sm cursor-pointer">
                tutup
              </button>
            </div>

            {detailLoading ? (
              <div className="space-y-3">
                <SkeletonBlock className="h-20" />
                <SkeletonBlock className="h-20" />
                <SkeletonBlock className="h-20" />
              </div>
            ) : (
              <div className="space-y-4 text-sm">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <div className="rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 p-3">
                    <p className="text-xs uppercase tracking-wide text-slate-500">Info Dasar</p>
                    <p className="mt-2 text-slate-800 dark:text-slate-200">Role: {roleLabel(selected.role)}</p>
                    <p className="text-slate-800 dark:text-slate-200">Bergabung: {new Date(selected.created_at).toLocaleString('id-ID')}</p>
                    <p className="text-slate-800 dark:text-slate-200">Status: {selected.is_banned ? 'Suspended' : 'Aktif'}</p>
                  </div>
                  <div className="rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 p-3">
                    <p className="text-xs uppercase tracking-wide text-slate-500">Profil</p>
                    {selected.role === 'seeker' ? (
                      <div className="mt-2 space-y-1 text-slate-800 dark:text-slate-200">
                        <p>Nama: {(detailData.seeker?.full_name as string) || '-'}</p>
                        <p>Kota: {(detailData.seeker?.domicile_city as string) || '-'}</p>
                        <p>Skill: {detailData.skills.map((s) => s.skill_name).join(', ') || '-'}</p>
                      </div>
                    ) : (
                      <div className="mt-2 space-y-1 text-slate-800 dark:text-slate-200">
                        <p>Perusahaan: {(detailData.employer?.name as string) || '-'}</p>
                        <p>Verified: {(detailData.employer?.verified as boolean) ? 'Ya' : 'Belum'}</p>
                      </div>
                    )}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 p-3">
                  <p className="mb-2 text-xs uppercase tracking-wide text-slate-500">Riwayat Ringkas</p>
                  {selected.role === 'seeker' ? (
                    <ul className="space-y-1 text-slate-700 dark:text-slate-300">
                      {detailData.applications.slice(0, 5).map((item) => (
                        <li key={item.id}>
                          Lamaran {item.status} - {new Date(item.applied_at).toLocaleDateString('id-ID')}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <ul className="space-y-1 text-slate-700 dark:text-slate-300">
                      {detailData.jobs.slice(0, 5).map((item) => (
                        <li key={item.id}>
                          {item.title} ({item.status})
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 p-3">
                  <p className="mb-2 text-xs uppercase tracking-wide text-slate-500">Timeline Audit (5 terakhir)</p>
                  <ul className="space-y-2 text-slate-700 dark:text-slate-300">
                    {detailData.logs.map((log) => (
                      <li key={log.id} className="rounded-lg bg-slate-100 dark:bg-slate-900 p-2">
                        <p>{log.action}</p>
                        <p className="text-xs text-slate-500">{formatRelativeTime(log.created_at)}</p>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

export default function AdminUsersTab({
  adminId,
  adminEmail,
  isSuperAdmin,
  onToast,
  initialSubTab = 'accounts',
}: {
  adminId: string;
  adminEmail: string;
  isSuperAdmin?: boolean;
  onToast: (type: ToastType, message: string) => void;
  initialSubTab?: 'accounts' | 'intelligence' | 'devices' | 'rbac';
}) {
  const [subTab, setSubTab] = useState<'accounts' | 'intelligence' | 'devices' | 'rbac'>(() => {
    if (initialSubTab) return initialSubTab;
    const urlParams = new URLSearchParams(window.location.search);
    const tabParam = urlParams.get('subTab') || urlParams.get('tab');
    if (tabParam === 'rbac' || tabParam === 'hak-akses') return 'rbac';
    if (tabParam === 'intelligence' || tabParam === 'user-data') return 'intelligence';
    if (tabParam === 'devices' || tabParam === 'perangkat') return 'devices';
    if (window.location.pathname === '/admin/user-data') return 'intelligence';
    if (window.location.pathname === '/admin/devices') return 'devices';
    return 'accounts';
  });

  const handleSubTabChange = (newTab: 'accounts' | 'intelligence' | 'devices' | 'rbac') => {
    setSubTab(newTab);
    const targetUrl =
      newTab === 'accounts'
        ? '/admin/users'
        : newTab === 'rbac'
        ? '/admin/users?subTab=rbac'
        : newTab === 'intelligence'
        ? '/admin/users?subTab=intelligence'
        : '/admin/users?subTab=devices';
    window.history.replaceState({}, '', targetUrl);
  };

  return (
    <div className="space-y-5">
      {/* Unified Header & SubTab Switcher */}
      <div className="rounded-xl border border-slate-200/80 dark:border-white/10 bg-white/90 dark:bg-slate-900/90 backdrop-blur-md p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 shadow-md shadow-slate-200/50 dark:shadow-xl dark:shadow-black/20">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-tr from-rose-500/20 to-pink-500/20 text-rose-500 dark:text-rose-400 border border-rose-500/30 shadow-inner shrink-0">
            <Users className="h-5 w-5" />
          </span>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white tracking-tight">Manajemen Users</h2>
              <span className="rounded-full bg-rose-500/10 dark:bg-rose-500/20 px-2.5 py-0.5 text-[11px] font-bold text-rose-600 dark:text-rose-300 border border-rose-500/30">
                Pusat Kendali Pengguna
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-600 dark:text-slate-400 max-w-2xl leading-relaxed">
              Manajemen akun terpadu: kelola hak akses role, suspensi, monitoring kapabilitas & device intelligence, serta audit keamanan sesi perangkat.
            </p>
          </div>
        </div>

        {/* Sub-tab Switcher Pills */}
        <div className="flex items-center gap-1.5 p-1.5 rounded-xl bg-slate-100 dark:bg-slate-950/80 border border-slate-200 dark:border-white/10 shrink-0 overflow-x-auto max-w-full">
          <button
            type="button"
            onClick={() => handleSubTabChange('accounts')}
            className={classNames(
              'flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap',
              subTab === 'accounts'
                ? 'bg-rose-500 text-white shadow-lg shadow-rose-500/25 border border-rose-400/40'
                : 'text-slate-600 hover:text-slate-900 hover:bg-white dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/5 border border-transparent'
            )}
          >
            <Users className="h-4 w-4" />
            <span>Akun & Role</span>
          </button>

          <button
            type="button"
            onClick={() => handleSubTabChange('rbac')}
            className={classNames(
              'flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap',
              subTab === 'rbac'
                ? 'bg-gradient-to-r from-amber-500 to-orange-500 text-white shadow-lg shadow-amber-500/25 border border-amber-400/40'
                : 'text-slate-600 hover:text-slate-900 hover:bg-white dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/5 border border-transparent'
            )}
          >
            <ShieldCheck className="h-4 w-4 text-amber-500 dark:text-amber-400" />
            <span>Hak Akses Modul (RBAC)</span>
          </button>

          <button
            type="button"
            onClick={() => handleSubTabChange('intelligence')}
            className={classNames(
              'flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap',
              subTab === 'intelligence'
                ? 'bg-cyan-500 text-slate-950 shadow-lg shadow-cyan-500/25 border border-cyan-400/40'
                : 'text-slate-600 hover:text-slate-900 hover:bg-white dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/5 border border-transparent'
            )}
          >
            <Layers className="h-4 w-4" />
            <span>Data & Device Intelligence</span>
          </button>

          <button
            type="button"
            onClick={() => handleSubTabChange('devices')}
            className={classNames(
              'flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap',
              subTab === 'devices'
                ? 'bg-indigo-500 text-white shadow-lg shadow-indigo-500/25 border border-indigo-400/40'
                : 'text-slate-600 hover:text-slate-900 hover:bg-white dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/5 border border-transparent'
            )}
          >
            <Smartphone className="h-4 w-4" />
            <span>Registry Perangkat</span>
          </button>
        </div>
      </div>

      {/* Active SubTab View */}
      <div className="transition-all">
        {subTab === 'accounts' && (
          <AdminUsers
            adminId={adminId}
            adminEmail={adminEmail}
            isSuperAdmin={isSuperAdmin}
            onToast={onToast}
            onOpenRbac={() => handleSubTabChange('rbac')}
          />
        )}
        <Suspense fallback={<SkeletonBlock className="h-80" />}>
        {subTab === 'rbac' && (
          <AdminRbacMatrix
            adminId={adminId}
            adminEmail={adminEmail}
            isSuperAdmin={isSuperAdmin}
            onToast={onToast}
            onBackToAccounts={() => handleSubTabChange('accounts')}
          />
        )}
        {subTab === 'intelligence' && <AdminUserDataCenter />}
        {subTab === 'devices' && <AdminDeviceManagement />}
        </Suspense>
      </div>
    </div>
  );
}
