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
  useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ChevronRight,
  Filter,
  RefreshCw,
  Search,
  Users,
  X,
  Clock,
  } from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import { useAuth } from '../../../contexts/useAuth';
import ApplicationStatusBadge from '../../../components/ui/ApplicationStatusBadge';
import { logAdminAction } from '../../../lib/adminUtils';
import { checkIsSuperAdmin } from '../../../lib/constants';
import { ApplicationStatus } from '../../../lib/types';
import {
  PAGE_SIZE,
  getFirstValue,
  type ToastType,
} from '../adminHelpers';

export default function AdminApplicationsTab({
  adminId,
  adminEmail,
  isSuperAdmin,
  onToast,
  talentsCount,
  refreshSignal,
  onOpenTalents,
  onOpenTraffic,
  onTotalChange,
}: {
  adminId: string;
  adminEmail: string;
  isSuperAdmin?: boolean;
  onToast: (type: ToastType, message: string) => void;
  talentsCount: number | null;
  refreshSignal: number;
  onOpenTalents: () => void;
  onOpenTraffic: () => void;
  onTotalChange: (total: number) => void;
}) {
  const isSuperAdminUser = Boolean(isSuperAdmin || checkIsSuperAdmin(null, adminEmail));
  const { session } = useAuth();

  // Sub-tabs: 'applications' | 'talents' | 'smart-cv' | 'traffic'
      // Applications table state
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | ApplicationStatus>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [voidLoading, setVoidLoading] = useState(false);
  const [voidModalOpen, setVoidModalOpen] = useState(false);
  const [voidDays, setVoidDays] = useState(30);
  const [voidPreview, setVoidPreview] = useState<{ stale_count: number; cutoff_date: string } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  const filteredRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return rows;
    return rows.filter((item) => {
      const seeker = getFirstValue(item.seeker_profiles as Record<string, unknown> | Array<Record<string, unknown>> | undefined);
      const job = getFirstValue(item.job_listings as Record<string, unknown> | Array<Record<string, unknown>> | undefined);
      const company = getFirstValue(job?.companies as Record<string, unknown> | Array<Record<string, unknown>> | undefined);
      return (
        String(seeker?.full_name || '')
          .toLowerCase()
          .includes(query) ||
        String(job?.title || '')
          .toLowerCase()
          .includes(query) ||
        String(company?.name || '')
          .toLowerCase()
          .includes(query)
      );
    });
  }, [rows, search]);

  const onToastRef = useRef(onToast);
  useEffect(() => {
    onToastRef.current = onToast;
  }, [onToast]);

  const fetchApplications = useCallback(async () => {
    if (!supabase) return;
    setLoading(true);
    const from = (page - 1) * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;
    let query = supabase
      .from('applications')
      .select(
        'id, status, applied_at, updated_at, seeker_profiles(full_name, domicile_city), job_listings(id, title, companies(name))',
        { count: 'exact' }
      )
      .order('applied_at', { ascending: false });

    if (statusFilter !== 'all') query = query.eq('status', statusFilter);
    if (dateFrom) query = query.gte('applied_at', `${dateFrom}T00:00:00`);
    if (dateTo) query = query.lte('applied_at', `${dateTo}T23:59:59`);

    const { data, count, error } = await query.range(from, to);
    if (error) {
      onToastRef.current('error', `Gagal memuat lamaran: ${error.message}`);
      setLoading(false);
      return;
    }
    setRows((data || []) as Array<Record<string, unknown>>);
    setTotal(count || 0);
    setLoading(false);
  }, [page, statusFilter, dateFrom, dateTo]);

  useEffect(() => {
    fetchApplications();
  }, [fetchApplications]);

  

  async function forceUpdateStatus(row: Record<string, unknown>) {
    if (!supabase) return;
    const current = String(row.status || 'applied') as ApplicationStatus;
    const next = window.prompt(
      'Status baru (applied/reviewed/shortlisted/interview_scheduled/hired/rejected/expired)',
      current
    ) as ApplicationStatus | null;
    if (!next || !['applied', 'reviewed', 'shortlisted', 'interview_scheduled', 'hired', 'rejected', 'expired'].includes(next)) return;

    const { error } = await supabase
      .from('applications')
      .update({ status: next, updated_at: new Date().toISOString() })
      .eq('id', String(row.id));
    if (error) {
      onToast('error', `Gagal update status: ${error.message}`);
      return;
    }
    await logAdminAction(adminId, adminEmail, 'force_update_status', 'application', String(row.id), `${current} -> ${next}`);
    setRows((prev) =>
      prev.map((item) =>
        String(item.id) === String(row.id) ? { ...item, status: next, updated_at: new Date().toISOString() } : item
      )
    );
    onToast('success', 'Status lamaran berhasil diperbarui.');
  }

  async function deleteApplication(row: Record<string, unknown>) {
    if (!supabase) return;
    if (!isSuperAdminUser && !window.confirm('Hapus lamaran ini?')) return;
    const { error } = await supabase.from('applications').delete().eq('id', String(row.id));
    if (error) {
      onToast('error', `Gagal hapus lamaran: ${error.message}`);
      return;
    }
    await logAdminAction(adminId, adminEmail, 'delete_application', 'application', String(row.id), 'Delete application');
    setRows((prev) => prev.filter((item) => String(item.id) !== String(row.id)));
    onToast('success', 'Lamaran berhasil dihapus.');
  }

  function exportCSV() {
    const headers = ['ID', 'Seeker', 'Lowongan', 'Perusahaan', 'Status', 'Tgl Lamar'];
    const csvRows = filteredRows.map((item) => {
      const seeker = getFirstValue(item.seeker_profiles as Record<string, unknown> | Array<Record<string, unknown>> | undefined);
      const job = getFirstValue(item.job_listings as Record<string, unknown> | Array<Record<string, unknown>> | undefined);
      const company = getFirstValue(job?.companies as Record<string, unknown> | Array<Record<string, unknown>> | undefined);
      return [
        String(item.id || ''),
        String(seeker?.full_name || ''),
        String(job?.title || ''),
        String(company?.name || ''),
        String(item.status || ''),
        new Date(String(item.applied_at || '')).toLocaleDateString('id-ID'),
      ];
    });

    const csv = '\uFEFF' + [headers, ...csvRows]
      .map((row) => row.map((value) => `"${String(value).split('"').join('""')}"`).join(','))
      .join('\n');

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lamaran_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    onToast('success', 'CSV berhasil diekspor.');
  }

  const fetchVoidPreview = async (days: number) => {
    setPreviewLoading(true);
    try {
      const token = session?.access_token || localStorage.getItem('loxer_local_auth_token') || '';
      const resp = await fetch('/api/admin/applications/void-stale', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ days_threshold: days, dry_run: true }),
      });
      const result = await resp.json();
      if (resp.ok && result.ok) {
        setVoidPreview({ stale_count: result.stale_count, cutoff_date: result.cutoff_date });
      } else {
        onToast('error', result.message || 'Gagal memeriksa pratinjau lamaran.');
      }
    } catch {
      onToast('error', 'Gagal terhubung ke server.');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleOpenVoidModal = () => {
    setVoidModalOpen(true);
    void fetchVoidPreview(voidDays);
  };

  const executeVoidStale = async () => {
    setVoidLoading(true);
    try {
      const token = session?.access_token || localStorage.getItem('loxer_local_auth_token') || '';
      const resp = await fetch('/api/admin/applications/void-stale', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ days_threshold: voidDays, dry_run: false }),
      });
      const result = await resp.json();
      if (resp.ok && result.ok) {
        onToast('success', `${result.voided} lamaran telah ditandai kadaluarsa.`);
        setVoidModalOpen(false);
        setPage(1);
        fetchApplications();
      } else {
        onToast('error', result.message || 'Gagal membatalkan lamaran kadaluarsa.');
      }
    } catch {
      onToast('error', 'Gagal terhubung ke server.');
    } finally {
      setVoidLoading(false);
    }
  };

  const reviewCount = useMemo(() => {
    return rows.filter((r) => r.status === 'applied' || r.status === 'reviewed').length;
  }, [rows]);

  const shortlistedCount = useMemo(() => {
    return rows.filter((r) => r.status === 'shortlisted' || r.status === 'interview_scheduled').length;
  }, [rows]);

  useEffect(() => {
    onTotalChange(total);
  }, [total, onTotalChange]);

  useEffect(() => {
    if (refreshSignal > 0) {
      void fetchApplications();
    }
  }, [refreshSignal, fetchApplications]);

  return (
    <>
      
        <div className="space-y-4 animate-fade-in">
          {/* Mini Stats Bar */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <StatMini title="Total Lamaran Masuk" value={total} />
            <StatMini title="Menunggu Review" value={reviewCount} />
            <StatMini title="Shortlist & Interview" value={shortlistedCount} />
            <div
              onClick={() => onOpenTalents()}
              className="cursor-pointer rounded-xl border border-cyan-500/30 bg-white/95 dark:bg-slate-900 p-4 transition hover:border-cyan-500/50 hover:bg-cyan-50/50 dark:hover:bg-slate-800/80 group shadow-sm"
              title="Klik untuk membuka Katalog Pelamar Kerja"
            >
              <div className="flex items-center justify-between">
                <p className="text-xs uppercase tracking-wide text-cyan-700 dark:text-cyan-400 font-semibold flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5" /> Total Talent
                </p>
                <ChevronRight className="w-4 h-4 text-cyan-600 dark:text-cyan-400 opacity-60 group-hover:opacity-100 group-hover:translate-x-0.5 transition" />
              </div>
              <p className="mt-1 text-2xl font-bold text-slate-900 dark:text-white group-hover:text-cyan-600 dark:group-hover:text-cyan-300 transition">
                {(talentsCount ?? 0).toLocaleString('id-ID')}
              </p>
            </div>
            <div
              onClick={() => onOpenTraffic()}
              className="cursor-pointer rounded-xl border border-rose-500/30 bg-gradient-to-br from-rose-500/10 via-rose-500/5 to-white/95 dark:to-slate-900 p-4 transition hover:border-rose-500/60 hover:bg-rose-50/50 dark:hover:bg-slate-800/80 group shadow-sm"
              title="Klik untuk membuka Deteksi Trafik Real-time"
            >
              <div className="flex items-center justify-between">
                <p className="text-xs uppercase tracking-wide text-rose-700 dark:text-rose-400 font-semibold flex items-center gap-1.5">
                  <Activity className="w-3.5 h-3.5 text-rose-500 animate-pulse" /> Deteksi Trafik
                </p>
                <span className="flex h-2 w-2 relative">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                </span>
              </div>
              <p className="mt-1 text-xs font-semibold text-rose-600 dark:text-rose-300 group-hover:translate-x-0.5 transition flex items-center gap-1">
                <span>Pantau Pengunjung</span> &rarr;
              </p>
            </div>
          </div>

          {/* Active Job / Search Filter Notification Banner */}
          {search && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-500/30 bg-cyan-50/90 dark:bg-cyan-950/40 p-3 text-xs text-cyan-800 dark:text-cyan-200 shadow-sm">
              <div className="flex items-center gap-2">
                <Filter className="w-4 h-4 text-cyan-600 dark:text-cyan-400 shrink-0" />
                <span>
                  Memfilter pelamar untuk kata kunci / lowongan: <strong className="text-cyan-950 dark:text-white">{search}</strong> ({filteredRows.length} pelamar)
                </span>
              </div>
              <button
                onClick={() => setSearch('')}
                className="rounded-lg border border-cyan-400/40 bg-cyan-500/20 px-2.5 py-1 text-xs font-semibold text-cyan-900 dark:text-white hover:bg-cyan-500/30 transition"
              >
                ✕ Tampilkan Semua Pelamar
              </button>
            </div>
          )}

          {/* Action & Filter Bar */}
          <div className="rounded-xl border border-slate-200/90 dark:border-white/10 bg-white/95 dark:bg-slate-900 p-4 shadow-sm">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-semibold text-slate-900 dark:text-white">Monitoring Lamaran</p>
              <div className="flex items-center gap-2">
                <button
                  onClick={handleOpenVoidModal}
                  className="rounded-lg border border-orange-400/40 bg-orange-500/10 px-3 py-1.5 text-xs text-orange-700 dark:text-orange-200 hover:bg-orange-500/20 transition flex items-center gap-1.5 font-semibold"
                >
                  <Clock className="w-3.5 h-3.5 text-orange-500 dark:text-orange-400" />
                  <span>Void Kadaluarsa</span>
                </button>
                <button
                  onClick={exportCSV}
                  className="rounded-lg border border-cyan-400/40 bg-cyan-500/10 px-3 py-1.5 text-xs text-cyan-700 dark:text-cyan-200 hover:bg-cyan-500/20 transition font-semibold"
                >
                  Export CSV
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-5">
              <div className="relative md:col-span-2">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400 dark:text-slate-500" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Cari seeker / lowongan / perusahaan..."
                  className="w-full rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 py-2 pl-9 pr-3 text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:border-cyan-500"
                />
              </div>
              <select
                value={statusFilter}
                onChange={(e) => {
                  setPage(1);
                  setStatusFilter(e.target.value as 'all' | ApplicationStatus);
                }}
                className="rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm text-slate-800 dark:text-slate-200 focus:outline-none focus:border-cyan-500"
              >
                <option value="all">Semua Status</option>
                <option value="applied">Applied</option>
                <option value="reviewed">Reviewed</option>
                <option value="shortlisted">Shortlisted</option>
                <option value="interview_scheduled">Interview</option>
                <option value="hired">Hired</option>
                <option value="rejected">Rejected</option>
                <option value="expired">Expired (Kadaluarsa)</option>
              </select>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm text-slate-800 dark:text-slate-300 focus:outline-none focus:border-cyan-500"
              />
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="rounded-lg border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm text-slate-800 dark:text-slate-300 focus:outline-none focus:border-cyan-500"
              />
            </div>
          </div>

          {/* Table */}
          <div className="overflow-x-auto rounded-xl border border-slate-200/90 dark:border-white/10 bg-white dark:bg-slate-900 shadow-sm">
            {loading ? (
              <div className="space-y-3 p-4">
                <SkeletonBlock className="h-10" />
                <SkeletonBlock className="h-10" />
                <SkeletonBlock className="h-10" />
              </div>
            ) : (
              <table className="w-full text-sm">
                <thead className="bg-slate-100 dark:bg-slate-800/80 text-xs uppercase tracking-wide text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-white/10">
                  <tr>
                    <th className="px-4 py-3 text-left">#</th>
                    <th className="px-4 py-3 text-left">Seeker</th>
                    <th className="px-4 py-3 text-left">Lowongan</th>
                    <th className="px-4 py-3 text-left">Perusahaan</th>
                    <th className="px-4 py-3 text-left">Status</th>
                    <th className="px-4 py-3 text-left">Tgl Lamar</th>
                    <th className="px-4 py-3 text-left">Tgl Update</th>
                    <th className="px-4 py-3 text-left">Aksi</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">
                        Tidak ada berkas lamaran yang cocok dengan kriteria pencarian.
                      </td>
                    </tr>
                  ) : (
                    filteredRows.map((row, idx) => {
                      const seeker = getFirstValue(
                        row.seeker_profiles as Record<string, unknown> | Array<Record<string, unknown>> | undefined
                      );
                      const job = getFirstValue(row.job_listings as Record<string, unknown> | Array<Record<string, unknown>> | undefined);
                      const company = getFirstValue(job?.companies as Record<string, unknown> | Array<Record<string, unknown>> | undefined);
                      return (
                        <tr
                          key={String(row.id)}
                          className={`border-b border-slate-200/80 dark:border-white/5 text-slate-700 dark:text-slate-300 transition-colors ${
                            idx % 2 === 0
                              ? 'bg-slate-50/70 hover:bg-cyan-50/70 dark:!bg-[#0b1329] dark:hover:!bg-[#1e2c4d]'
                              : 'bg-white hover:bg-cyan-50/70 dark:!bg-[#162038] dark:hover:!bg-[#1e2c4d]'
                          }`}
                        >
                          <td className="px-4 py-3">{(page - 1) * PAGE_SIZE + idx + 1}</td>
                          <td className="px-4 py-3 font-medium text-slate-900 dark:text-white">{String(seeker?.full_name || '-')}</td>
                          <td className="px-4 py-3 text-cyan-700 dark:text-cyan-300">{String(job?.title || '-')}</td>
                          <td className="px-4 py-3">{String(company?.name || '-')}</td>
                          <td className="px-4 py-3">
                            <ApplicationStatusBadge status={String(row.status || 'applied') as ApplicationStatus} />
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400">{new Date(String(row.applied_at || '')).toLocaleDateString('id-ID')}</td>
                          <td className="px-4 py-3 text-xs text-slate-500 dark:text-slate-400">{new Date(String(row.updated_at || '')).toLocaleDateString('id-ID')}</td>
                          <td className="px-4 py-3">
                            <div className="flex flex-wrap gap-2 text-xs">
                              <button
                                onClick={() =>
                                  window.alert(
                                    `Lamaran ${String(row.id)}\nSeeker: ${String(seeker?.full_name || '-')}\nJob: ${String(job?.title || '-')}`
                                  )
                                }
                                className="rounded-md border border-slate-200 dark:border-white/10 bg-slate-100 dark:bg-transparent text-slate-700 dark:text-slate-300 px-2 py-1 hover:bg-slate-200 dark:hover:bg-white/10 transition"
                              >
                                Detail
                              </button>
                              <button
                                onClick={() => forceUpdateStatus(row)}
                                className="rounded-md border border-slate-200 dark:border-white/10 bg-slate-100 dark:bg-transparent text-slate-700 dark:text-slate-300 px-2 py-1 hover:bg-slate-200 dark:hover:bg-white/10 transition"
                              >
                                Ubah Status
                              </button>
                              <button
                                onClick={() => deleteApplication(row)}
                                className="rounded-md border border-red-500/30 px-2 py-1 text-red-600 dark:text-red-300 hover:bg-red-500/10 transition"
                              >
                                Hapus
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            )}
          </div>

          <Pagination page={page} total={total} onChange={setPage} />
        </div>
      {/* Interactive Auto-Void Stale Applications Modal */}
      {voidModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm animate-fade-in">
          <div className="w-full max-w-md rounded-2xl border border-white/10 bg-slate-900 p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div className="flex items-center gap-2 text-orange-400 font-bold text-sm">
                <Clock className="w-4 h-4" />
                <span>Auto-Void Lamaran Kadaluarsa</span>
              </div>
              <button
                onClick={() => setVoidModalOpen(false)}
                className="text-slate-400 hover:text-white transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="text-xs text-slate-300 font-medium">Batas Waktu Tanpa Tindakan:</label>
                <div className="mt-1.5 flex gap-2">
                  {[14, 30, 60, 90].map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => {
                        setVoidDays(d);
                        void fetchVoidPreview(d);
                      }}
                      className={`flex-1 rounded-lg py-1.5 text-xs font-semibold border transition ${
                        voidDays === d
                          ? 'border-orange-500 bg-orange-500/20 text-orange-300'
                          : 'border-white/10 bg-slate-800 text-slate-400 hover:text-white'
                      }`}
                    >
                      {d} Hari
                    </button>
                  ))}
                </div>
              </div>

              {/* Preview Status Box */}
              <div className="rounded-xl border border-white/10 bg-slate-950/60 p-3.5 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">Status Pratinjau:</span>
                  {previewLoading ? (
                    <span className="text-cyan-400 animate-pulse flex items-center gap-1">
                      <RefreshCw className="w-3 h-3 animate-spin" /> Memeriksa...
                    </span>
                  ) : voidPreview ? (
                    <span className="text-orange-400 font-bold">
                      {voidPreview.stale_count} Lamaran Terdeteksi
                    </span>
                  ) : (
                    <span className="text-slate-500">Belum diperiksa</span>
                  )}
                </div>

                {voidPreview && (
                  <p className="text-slate-300 leading-relaxed">
                    Lamaran dengan status <strong className="text-white">applied</strong> atau <strong className="text-white">reviewed</strong> yang masuk sebelum{' '}
                    <strong className="text-white">
                      {new Date(voidPreview.cutoff_date).toLocaleDateString('id-ID', {
                        day: 'numeric',
                        month: 'long',
                        year: 'numeric',
                      })}
                    </strong>{' '}
                    akan diubah statusnya menjadi <strong className="text-red-400">expired</strong>.
                  </p>
                )}

                <div className="flex items-start gap-1.5 text-[11px] text-amber-300/80 bg-amber-500/10 p-2 rounded-lg border border-amber-500/20">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-400 mt-0.5" />
                  <span>Aksi ini permanen dan akan mencatat log audit sistem secara transparan.</span>
                </div>
              </div>
            </div>

            <div className="flex gap-2 pt-2 border-t border-white/10">
              <button
                type="button"
                onClick={() => setVoidModalOpen(false)}
                disabled={voidLoading}
                className="flex-1 rounded-xl border border-white/10 bg-slate-800 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-700 transition"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={executeVoidStale}
                disabled={voidLoading || previewLoading || !voidPreview || voidPreview.stale_count === 0}
                className="flex-1 rounded-xl bg-orange-600 hover:bg-orange-500 disabled:opacity-50 py-2 text-xs font-semibold text-white transition flex items-center justify-center gap-1.5 shadow-lg shadow-orange-600/30"
              >
                {voidLoading ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Memproses...</span>
                  </>
                ) : (
                  <span>Tandai ({voidPreview?.stale_count ?? 0}) Kadaluarsa</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
