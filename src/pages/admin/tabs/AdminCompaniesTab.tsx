import {
  Pagination,
  SkeletonBlock,
  StatMini,
} from '../adminShared';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  lazy,
  Suspense,
} from 'react';
import {
  BadgeCheck,
  Building2,
  ChevronRight,
  RefreshCw,
  Search,
  Megaphone,
  } from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import { logAdminAction } from '../../../lib/adminUtils';
import { checkIsSuperAdmin } from '../../../lib/constants';
import { Company } from '../../../lib/types';
import {
  PAGE_SIZE,
  type ToastType,
} from '../adminHelpers';
import { type CompanyWithStats, useJobAdsCatalog } from './useJobAdsCatalog';

const AdminJobAdsCatalogSection = lazy(() => import('./AdminJobAdsCatalogSection'));
const SmartAddJobSection = lazy(() => import('./SmartAddJobSection'));

export default function AdminCompaniesTab({
  adminId,
  adminEmail,
  isSuperAdmin,
  onToast,
}: {
  adminId: string;
  adminEmail: string;
  isSuperAdmin?: boolean;
  onToast: (type: ToastType, message: string) => void;
}) {
  const isSuperAdminUser = Boolean(isSuperAdmin || checkIsSuperAdmin(null, adminEmail));
  // Sub-tab selection: 'companies' = Daftar Perusahaan, 'ads' = Katalog Iklan Loker, 'smart-add' = Smart Add Iklan (AI)
  const [activeSubTab, setActiveSubTab] = useState<'companies' | 'ads' | 'smart-add'>(() => {
    if (typeof window !== 'undefined') {
      const p = new URLSearchParams(window.location.search);
      if (p.get('view') === 'smart-add' || p.get('sub') === 'smart-add') return 'smart-add';
      if (p.get('view') === 'iklan' || p.get('sub') === 'iklan') return 'ads';
    }
    return 'companies';
  });

  const handleSubTabChange = (tab: 'companies' | 'ads' | 'smart-add') => {
    setActiveSubTab(tab);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (tab === 'companies') {
        url.searchParams.delete('view');
        url.searchParams.delete('sub');
      } else if (tab === 'ads') {
        url.searchParams.set('view', 'iklan');
      } else if (tab === 'smart-add') {
        url.searchParams.set('view', 'smart-add');
      }
      window.history.replaceState({}, '', url.toString());
    }
  };

  // Shared Job ads catalog hook
  const { jobAds, setJobAds, jobAdsLoading, fetchJobAds } = useJobAdsCatalog(onToast);

  // Companies Directory State
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<CompanyWithStats[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [verifiedFilter, setVerifiedFilter] = useState<'all' | 'verified' | 'pending'>('all');
  const [selectedCompanyId, setSelectedCompanyId] = useState<string>('all');

  const onToastRef = useRef(onToast);
  useEffect(() => {
    onToastRef.current = onToast;
  }, [onToast]);

  // Fetch Companies & compute stats
  const fetchCompanies = useCallback(async () => {
    if (!supabase) return;
    setLoading(true);
    const from = (page - 1) * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;

    const { data, count, error } = await supabase
      .from('companies')
      .select('*', { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(from, to);

    if (error) {
      onToastRef.current('error', `Gagal memuat perusahaan: ${error.message}`);
      setLoading(false);
      return;
    }

    const companies = (data || []) as Company[];
    const ownerIds = companies.map((item) => item.user_id);
    const companyIds = companies.map((item) => item.id);

    const [ownerRes, jobsRes] = await Promise.all([
      ownerIds.length
        ? supabase.from('users_meta').select('id, email').in('id', ownerIds)
        : Promise.resolve({ data: [], error: null } as { data: Array<{ id: string; email: string }>; error: null }),
      companyIds.length
        ? supabase.from('job_listings').select('company_id, status').in('company_id', companyIds)
        : Promise.resolve({ data: [], error: null } as { data: Array<{ company_id: string; status: string }>; error: null }),
    ]);

    const ownerMap = new Map((ownerRes.data || []).map((owner) => [owner.id, owner.email]));
    const activeMap = new Map<string, number>();
    const totalJobsMap = new Map<string, number>();

    (jobsRes.data || []).forEach((item) => {
      totalJobsMap.set(item.company_id, (totalJobsMap.get(item.company_id) || 0) + 1);
      if (item.status === 'active') {
        activeMap.set(item.company_id, (activeMap.get(item.company_id) || 0) + 1);
      }
    });

    setRows(
      companies.map((company) => ({
        ...company,
        owner_email: ownerMap.get(company.user_id),
        active_jobs: activeMap.get(company.id) || 0,
        total_jobs: totalJobsMap.get(company.id) || 0,
      }))
    );
    setTotal(count || 0);
    setLoading(false);
  }, [page]);

  useEffect(() => {
    fetchCompanies();
  }, [fetchCompanies]);

  const refreshAll = () => {
    fetchCompanies();
    fetchJobAds();
  };

  // Company verification toggle
  async function toggleVerify(company: Company & { owner_email?: string }) {
    if (!supabase) return;
    const next = !company.verified;
    const { error } = await supabase.from('companies').update({ verified: next }).eq('id', company.id);
    if (error) {
      onToast('error', `Gagal update verifikasi: ${error.message}`);
      return;
    }
    await logAdminAction(
      adminId,
      adminEmail,
      next ? 'verify_company' : 'unverify_company',
      'company',
      company.id,
      `${next ? 'Verify' : 'Unverify'}: ${company.name}`
    );
    setRows((prev) => prev.map((item) => (item.id === company.id ? { ...item, verified: next } : item)));
    onToast('success', next ? 'Perusahaan berhasil diverifikasi.' : 'Verifikasi perusahaan dicabut.');
  }

  // Delete company
  async function deleteCompany(company: Company) {
    if (!supabase) return;
    if (!isSuperAdminUser && !window.confirm(`Hapus perusahaan "${company.name}"? Semua lowongan terkait perusahaan ini juga akan terhapus.`)) return;
    const { error } = await supabase.from('companies').delete().eq('id', company.id);
    if (error) {
      onToast('error', `Gagal hapus perusahaan: ${error.message}`);
      return;
    }
    await logAdminAction(adminId, adminEmail, 'delete_company', 'company', company.id, `Delete company ${company.name}`);
    setRows((prev) => prev.filter((item) => item.id !== company.id));
    setJobAds((prev) => prev.filter((j) => j.company_id !== company.id));
    onToast('success', 'Perusahaan dan seluruh data terkait berhasil dihapus.');
  }

  const handleViewCompanyAds = (companyId: string) => {
    setSelectedCompanyId(companyId);
    handleSubTabChange('ads');
  };

  const companyStats = useMemo(() => {
    const totalCompanies = rows.length;
    const verified = rows.filter((c) => c.verified).length;
    const pending = rows.filter((c) => !c.verified).length;
    const active = rows.filter((c) => (c.active_jobs || 0) > 0).length;
    const totalAds = jobAds.length;
    return { totalCompanies, verified, pending, active, totalAds };
  }, [rows, jobAds]);

  const filteredRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    return rows.filter((row) => {
      const match =
        !query ||
        row.name.toLowerCase().includes(query) ||
        (row.city || '').toLowerCase().includes(query) ||
        (row.owner_email || '').toLowerCase().includes(query);
      const verifiedMatch =
        verifiedFilter === 'all' || (verifiedFilter === 'verified' ? row.verified : !row.verified);
      return match && verifiedMatch;
    });
  }, [rows, search, verifiedFilter]);

  return (
    <section className="space-y-5">
      {/* Sub-Feature Tab Navigator: Data Perusahaan vs Katalog Iklan Loker */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-2xl border border-white/10 bg-slate-900/90 p-2.5 backdrop-blur-md">
        <div className="flex items-center gap-1.5 p-1 rounded-xl bg-slate-950/60 border border-white/5 overflow-x-auto max-w-full">
          <button
            onClick={() => handleSubTabChange('companies')}
            className={`flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-all whitespace-nowrap ${
              activeSubTab === 'companies'
                ? 'bg-gradient-to-r from-sky-500 to-cyan-500 text-white shadow-md shadow-cyan-500/25'
                : 'text-slate-400 hover:text-white hover:bg-white/5'
            }`}
          >
            <Building2 className="w-4 h-4" />
            <span>Data Perusahaan</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                activeSubTab === 'companies' ? 'bg-white/20 text-white' : 'bg-slate-800 text-slate-400'
              }`}
            >
              {rows.length}
            </span>
          </button>

          <button
            onClick={() => handleSubTabChange('ads')}
            className={`flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-all whitespace-nowrap ${
              activeSubTab === 'ads'
                ? 'bg-gradient-to-r from-sky-500 to-cyan-500 text-white shadow-md shadow-cyan-500/25'
                : 'text-slate-400 hover:text-white hover:bg-white/5'
            }`}
          >
            <Megaphone className="w-4 h-4" />
            <span>Katalog Iklan Loker</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                activeSubTab === 'ads' ? 'bg-white/20 text-white' : 'bg-cyan-500/20 text-cyan-300'
              }`}
            >
              {jobAds.length}
            </span>
          </button>

          <button
            onClick={() => handleSubTabChange('smart-add')}
            className={`flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-all whitespace-nowrap ${
              activeSubTab === 'smart-add'
                ? 'bg-gradient-to-r from-emerald-500 via-teal-500 to-cyan-500 text-white shadow-md shadow-emerald-500/25 ring-1 ring-white/20'
                : 'text-amber-400 hover:text-white hover:bg-white/5 border border-amber-500/30 bg-amber-500/10'
            }`}
          >
            {/* Google Gemini Logo SVG */}
            <svg className="w-4 h-4 flex-shrink-0" viewBox="0 0 28 28" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M14 28C14 26.0633 13.6267 24.2433 12.88 22.54C12.1567 20.8367 11.165 19.355 9.905 18.095C8.645 16.835 7.16333 15.8433 5.46 15.12C3.75667 14.3733 1.93667 14 0 14C1.93667 14 3.75667 13.6383 5.46 12.915C7.16333 12.1683 8.645 11.165 9.905 9.905C11.165 8.645 12.1567 7.16333 12.88 5.46C13.6267 3.75667 14 1.93667 14 0C14 1.93667 14.3617 3.75667 15.085 5.46C15.8317 7.16333 16.835 8.645 18.095 9.905C19.355 11.165 20.8367 12.1683 22.54 12.915C24.2433 13.6383 26.0633 14 28 14C26.0633 14 24.2433 14.3733 22.54 15.12C20.8367 15.8433 19.355 16.835 18.095 18.095C16.835 19.355 15.8317 20.8367 15.085 22.54C14.3617 24.2433 14 26.0633 14 28Z" fill="url(#gemini-tab-iklan-grad)"/>
              <defs>
                <linearGradient id="gemini-tab-iklan-grad" x1="0" y1="0" x2="28" y2="28" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#4285F4"/>
                  <stop offset="50%" stopColor="#9B72CB"/>
                  <stop offset="100%" stopColor="#D96570"/>
                </linearGradient>
              </defs>
            </svg>
            <span>Smart Add Iklan</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[9px] font-bold tracking-wider uppercase ${
                activeSubTab === 'smart-add'
                  ? 'bg-white/20 text-white'
                  : 'bg-amber-400/20 text-amber-300 border border-amber-400/30'
              }`}
            >
              Gemini 3.8
            </span>
          </button>
        </div>

        <div className="flex items-center gap-2 px-1">
          <button
            onClick={refreshAll}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-slate-800 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-700 hover:text-white transition"
            title="Segarkan data"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading || jobAdsLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* SUB-TAB 1: DAFTAR PERUSAHAAN (DIRECTORY & LEGALITAS) */}
      {activeSubTab === 'companies' && (
        <div className="space-y-4 animate-fade-in">
          {/* Stats Bar */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <StatMini title="Total Perusahaan" value={companyStats.totalCompanies} />
            <StatMini title="Verified" value={companyStats.verified} />
            <div
              onClick={() => handleSubTabChange('ads')}
              className="cursor-pointer rounded-xl border border-cyan-500/20 bg-slate-900 p-4 transition hover:border-cyan-500/50 hover:bg-slate-800/80 group"
              title="Klik untuk membuka Katalog Iklan Loker"
            >
              <div className="flex items-center justify-between">
                <p className="text-xs uppercase tracking-wide text-cyan-400 font-semibold flex items-center gap-1.5">
                  <Megaphone className="w-3.5 h-3.5" /> Total Iklan Loker
                </p>
                <ChevronRight className="w-4 h-4 text-cyan-400 opacity-60 group-hover:opacity-100 group-hover:translate-x-0.5 transition" />
              </div>
              <p className="mt-1 text-2xl font-bold text-white group-hover:text-cyan-300 transition">
                {companyStats.totalAds.toLocaleString('id-ID')}
              </p>
            </div>
            <StatMini title="Perusahaan Aktif (Punya Iklan)" value={companyStats.active} />
          </div>

          {/* Filter Bar */}
          <div className="rounded-xl border border-white/10 bg-slate-900 p-4">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div className="relative md:col-span-2">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Cari nama perusahaan / kota / email owner..."
                  className="w-full rounded-lg border border-white/10 bg-slate-800 py-2 pl-9 pr-3 text-sm text-white placeholder-slate-400 focus:outline-none focus:border-cyan-500"
                />
              </div>

              <select
                value={verifiedFilter}
                onChange={(e) => {
                  setPage(1);
                  setVerifiedFilter(e.target.value as 'all' | 'verified' | 'pending');
                }}
                className="rounded-lg border border-white/10 bg-slate-800 px-3 py-2 text-sm text-white focus:outline-none focus:border-cyan-500"
              >
                <option value="all">Semua Status Verifikasi</option>
                <option value="verified">Verified Saja</option>
                <option value="pending">Pending Saja</option>
              </select>
            </div>
          </div>

          {/* Companies Table */}
          <div className="overflow-x-auto rounded-xl border border-white/10 bg-slate-900">
            {loading ? (
              <div className="space-y-3 p-4">
                <SkeletonBlock className="h-10" />
                <SkeletonBlock className="h-10" />
                <SkeletonBlock className="h-10" />
              </div>
            ) : (
              <table className="w-full text-sm">
                <thead className="bg-slate-800/80 text-xs uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-4 py-3 text-left">Logo</th>
                    <th className="px-4 py-3 text-left">Nama</th>
                    <th className="px-4 py-3 text-left">Industri</th>
                    <th className="px-4 py-3 text-left">Kota</th>
                    <th className="px-4 py-3 text-left">Owner Email</th>
                    <th className="px-4 py-3 text-left">Karyawan</th>
                    <th className="px-4 py-3 text-left">Status</th>
                    <th className="px-4 py-3 text-left">Iklan Loker</th>
                    <th className="px-4 py-3 text-left">Dibuat</th>
                    <th className="px-4 py-3 text-left">Aksi</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="px-4 py-8 text-center text-slate-400">
                        Tidak ada perusahaan yang ditemukan.
                      </td>
                    </tr>
                  ) : (
                    filteredRows.map((company, idx) => (
                      <tr
                        key={company.id}
                        className={`border-b border-white/5 transition-colors ${
                          idx % 2 === 0 ? '!bg-[#0b1329] hover:!bg-[#1e2c4d]' : '!bg-[#162038] hover:!bg-[#1e2c4d]'
                        }`}
                      >
                        <td className="px-4 py-3">
                          {company.logo_url ? (
                            <img
                              src={company.logo_url}
                              alt={company.name}
                              className="h-8 w-8 rounded-lg object-cover border border-white/10"
                            />
                          ) : (
                            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-800 text-xs font-bold text-slate-300">
                              {company.name.charAt(0).toUpperCase()}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 font-semibold text-white">
                          <div className="flex items-center gap-1.5">
                            <span>{company.name}</span>
                            {company.verified && (
                              <span title="Verified">
                                <BadgeCheck className="h-4 w-4 text-cyan-400 shrink-0" />
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-slate-300">{company.industry || '-'}</td>
                        <td className="px-4 py-3 text-slate-300">{company.city || '-'}</td>
                        <td className="px-4 py-3 text-slate-400 text-xs">{company.owner_email || '-'}</td>
                        <td className="px-4 py-3 text-slate-300">{company.employee_count || '-'}</td>
                        <td className="px-4 py-3">
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                              company.verified
                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                                : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                            }`}
                          >
                            {company.verified ? '✓ Verified' : '⌛ Pending'}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <button
                            onClick={() => handleViewCompanyAds(company.id)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2 py-1 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20 transition"
                            title="Buka katalog iklan perusahaan ini"
                          >
                            <Megaphone className="w-3 h-3" />
                            <span>{company.total_jobs || 0} Loker</span>
                            {(company.active_jobs || 0) > 0 && (
                              <span className="rounded-full bg-emerald-500/30 text-emerald-300 text-[10px] px-1 font-bold">
                                {company.active_jobs} Aktif
                              </span>
                            )}
                          </button>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-400">
                          {new Date(company.created_at).toLocaleDateString('id-ID')}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap gap-1.5 text-xs">
                            <button
                              onClick={() => toggleVerify(company)}
                              className={`rounded-md border px-2 py-1 transition ${
                                company.verified
                                  ? 'border-yellow-500/30 text-yellow-300 hover:bg-yellow-500/10'
                                  : 'border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/10'
                              }`}
                            >
                              {company.verified ? 'Cabut' : 'Verifikasi'}
                            </button>
                            <button
                              onClick={() => handleViewCompanyAds(company.id)}
                              className="rounded-md border border-cyan-500/30 bg-cyan-500/10 px-2 py-1 text-cyan-300 hover:bg-cyan-500/20 transition flex items-center gap-1"
                              title="Lihat katalog iklan perusahaan ini"
                            >
                              <Megaphone className="w-3 h-3" />
                              <span>Iklan</span>
                            </button>
                            <button
                              onClick={() =>
                                window.alert(
                                  `Nama Perusahaan: ${company.name}\nIndustri: ${company.industry || '-'}\nKota: ${company.city || '-'}\nWebsite: ${company.website || '-'}\nJumlah Karyawan: ${company.employee_count || '-'}\nDeskripsi:\n${company.description || '-'}`
                                )
                              }
                              className="rounded-md border border-white/10 px-2 py-1 text-slate-300 hover:bg-white/10 transition"
                            >
                              Detail
                            </button>
                            <button
                              onClick={() => deleteCompany(company)}
                              className="rounded-md border border-red-400/30 px-2 py-1 text-red-300 hover:bg-red-500/10 transition"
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
        </div>
      )}

      {/* SUB-TAB 2: KATALOG IKLAN LOKER PERUSAHAAN */}
      {activeSubTab === 'ads' && (
        <Suspense fallback={<SkeletonBlock className="h-80 w-full" />}>
          <AdminJobAdsCatalogSection
            adminId={adminId}
            adminEmail={adminEmail}
            isSuperAdmin={isSuperAdminUser}
            onToast={onToast}
            jobAds={jobAds}
            setJobAds={setJobAds}
            jobAdsLoading={jobAdsLoading}
            onRefreshJobAds={fetchJobAds}
            selectedCompanyId={selectedCompanyId}
            onSelectCompanyId={setSelectedCompanyId}
            registeredCompanies={rows}
          />
        </Suspense>
      )}

      {/* SUB-TAB 3: SMART ADD IKLAN (GEMINI 3.8 AI VISION & POST STRUCTURING) */}
      {activeSubTab === 'smart-add' && (
        <Suspense fallback={<SkeletonBlock className="h-80 w-full" />}>
          <SmartAddJobSection
            adminId={adminId}
            adminEmail={adminEmail}
            onToast={onToast}
            onJobCreated={() => {
              fetchJobAds();
              fetchCompanies();
              handleSubTabChange('ads');
            }}
          />
        </Suspense>
      )}
    </section>
  );
}
