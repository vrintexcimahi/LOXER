import {
  Pagination,
  SkeletonBlock,
} from '../adminShared';
import {
  useEffect,
  useMemo,
  useRef,
  useState } from 'react';
import {
  Filter,
  Search,
  } from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import { logAdminAction } from '../../../lib/adminUtils';
import { checkIsSuperAdmin } from '../../../lib/constants';
import { Company,
  JobListing } from '../../../lib/types';
import {
  PAGE_SIZE,
  classNames,
  getFirstValue,
  type ToastType,
} from '../adminHelpers';

export default function AdminJobsTab({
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
  const [loading, setLoading] = useState(true);
  const [jobs, setJobs] = useState<Array<JobListing & { companies?: Company | Company[] }>>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'closed' | 'draft'>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | JobListing['job_type']>('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const categories = useMemo(() => {
    const unique = new Set(jobs.map((job) => job.category).filter(Boolean));
    return Array.from(unique);
  }, [jobs]);

  const filteredJobs = useMemo(() => {
    const query = search.trim().toLowerCase();
    return jobs.filter((job) => {
      const company = getFirstValue(job.companies);
      const isSearchMatch =
        !query ||
        job.title.toLowerCase().includes(query) ||
        (job.location_city || '').toLowerCase().includes(query) ||
        (company?.name || '').toLowerCase().includes(query);
      const isCategoryMatch = categoryFilter === 'all' || job.category === categoryFilter;
      return isSearchMatch && isCategoryMatch;
    });
  }, [jobs, search, categoryFilter]);

  const onToastRef = useRef(onToast);
  useEffect(() => {
    onToastRef.current = onToast;
  }, [onToast]);

  useEffect(() => {
    let active = true;
    const fetchJobs = async () => {
      if (!supabase) return;
      setLoading(true);
      const from = (page - 1) * PAGE_SIZE;
      const to = from + PAGE_SIZE - 1;

      let query = supabase
        .from('job_listings')
        .select(
          'id, title, category, location_city, job_type, status, salary_min, salary_max, quota, created_at, expires_at, company_id, companies(id, name, verified, logo_url)',
          { count: 'exact' }
        )
        .order('created_at', { ascending: false });

      if (statusFilter !== 'all') query = query.eq('status', statusFilter);
      if (typeFilter !== 'all') query = query.eq('job_type', typeFilter);

      const { data, count, error } = await query.range(from, to);
      if (!active) return;
      if (error) {
        onToastRef.current('error', `Gagal memuat lowongan: ${error.message}`);
        setLoading(false);
        return;
      }

      setJobs((data || []) as Array<JobListing & { companies?: Company | Company[] }>);
      setTotal(count || 0);
      setLoading(false);
    };

    fetchJobs();
    return () => {
      active = false;
    };
  }, [page, statusFilter, typeFilter]);

  async function toggleJobStatus(job: JobListing) {
    if (!supabase) return;
    const newStatus = job.status === 'active' ? 'closed' : 'active';
    const { error } = await supabase.from('job_listings').update({ status: newStatus }).eq('id', job.id);
    if (error) {
      onToast('error', `Gagal update status: ${error.message}`);
      return;
    }
    await logAdminAction(adminId, adminEmail, 'toggle_job_status', 'job', job.id, `${job.title}: ${job.status} -> ${newStatus}`);
    onToast('success', `Status lowongan "${job.title}" diubah ke ${newStatus}.`);
    setJobs((prev) => prev.map((item) => (item.id === job.id ? { ...item, status: newStatus } : item)));
  }

  async function deleteJob(job: JobListing) {
    if (!supabase) return;
    if (!isSuperAdminUser && !window.confirm(`Hapus lowongan "${job.title}"?`)) return;

    const [deleteApplications, deleteJobRes] = await Promise.all([
      supabase.from('applications').delete().eq('job_id', job.id),
      supabase.from('job_listings').delete().eq('id', job.id),
    ]);
    if (deleteJobRes.error || deleteApplications.error) {
      onToast('error', 'Gagal menghapus lowongan.');
      return;
    }
    await logAdminAction(adminId, adminEmail, 'delete_job', 'job', job.id, `Delete job: ${job.title}`);
    onToast('success', 'Lowongan berhasil dihapus.');
    setJobs((prev) => prev.filter((item) => item.id !== job.id));
  }

  async function bulkUpdateStatus(nextStatus: 'active' | 'closed') {
    if (!supabase || selectedIds.length === 0) return;
    const { error } = await supabase.from('job_listings').update({ status: nextStatus }).in('id', selectedIds);
    if (error) {
      onToast('error', `Gagal update bulk: ${error.message}`);
      return;
    }
    await logAdminAction(
      adminId,
      adminEmail,
      'toggle_job_status',
      'job',
      selectedIds.join(','),
      `Bulk update status jobs to ${nextStatus}`
    );
    onToast('success', `${selectedIds.length} lowongan diubah ke ${nextStatus}.`);
    setJobs((prev) => prev.map((item) => (selectedIds.includes(item.id) ? { ...item, status: nextStatus } : item)));
    setSelectedIds([]);
  }

  async function bulkDelete() {
    if (!supabase || selectedIds.length === 0) return;
    if (!isSuperAdminUser && !window.confirm(`Hapus ${selectedIds.length} lowongan terpilih?`)) return;
    await supabase.from('applications').delete().in('job_id', selectedIds);
    const { error } = await supabase.from('job_listings').delete().in('id', selectedIds);
    if (error) {
      onToast('error', `Gagal hapus bulk: ${error.message}`);
      return;
    }
    await logAdminAction(adminId, adminEmail, 'delete_job', 'job', selectedIds.join(','), 'Bulk delete jobs');
    onToast('success', `${selectedIds.length} lowongan berhasil dihapus.`);
    setJobs((prev) => prev.filter((item) => !selectedIds.includes(item.id)));
    setSelectedIds([]);
  }

  return (
    <section className="space-y-4">
      <div className="rounded-xl border border-white/10 bg-slate-900 p-4">
        <div className="mb-3 flex items-center gap-2 text-sm text-slate-300">
          <Filter className="h-4 w-4" />
          Filter Lowongan
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-5">
          <div className="relative md:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari judul / kota / perusahaan"
              className="w-full rounded-lg border border-white/10 bg-slate-800 py-2 pl-9 pr-3 text-sm"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => {
              setPage(1);
              setStatusFilter(e.target.value as typeof statusFilter);
            }}
            className="rounded-lg border border-white/10 bg-slate-800 px-3 py-2 text-sm"
          >
            <option value="all">Semua Status</option>
            <option value="active">Active</option>
            <option value="closed">Closed</option>
            <option value="draft">Draft</option>
          </select>
          <select
            value={typeFilter}
            onChange={(e) => {
              setPage(1);
              setTypeFilter(e.target.value as typeof typeFilter);
            }}
            className="rounded-lg border border-white/10 bg-slate-800 px-3 py-2 text-sm"
          >
            <option value="all">Semua Tipe</option>
            <option value="full-time">Full-time</option>
            <option value="part-time">Part-time</option>
            <option value="contract">Contract</option>
            <option value="freelance">Freelance</option>
            <option value="internship">Internship</option>
          </select>
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="rounded-lg border border-white/10 bg-slate-800 px-3 py-2 text-sm"
          >
            <option value="all">Semua Kategori</option>
            {categories.map((category) => (
              <option key={category} value={category}>
                {category}
              </option>
            ))}
          </select>
        </div>
      </div>

      {selectedIds.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-cyan-400/30 bg-cyan-500/10 px-4 py-3 text-sm">
          <span className="text-cyan-100">{selectedIds.length} item dipilih</span>
          <button onClick={() => bulkUpdateStatus('active')} className="rounded-lg border border-white/20 px-2 py-1 text-xs">
            Aktifkan Semua
          </button>
          <button onClick={() => bulkUpdateStatus('closed')} className="rounded-lg border border-white/20 px-2 py-1 text-xs">
            Tutup Semua
          </button>
          <button onClick={bulkDelete} className="rounded-lg border border-red-400/40 px-2 py-1 text-xs text-red-300">
            Hapus Semua
          </button>
        </div>
      )}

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
                <th className="px-4 py-3 text-left">
                  <input
                    type="checkbox"
                    checked={filteredJobs.length > 0 && selectedIds.length === filteredJobs.length}
                    onChange={(e) => setSelectedIds(e.target.checked ? filteredJobs.map((job) => job.id) : [])}
                  />
                </th>
                <th className="px-4 py-3 text-left">Judul</th>
                <th className="px-4 py-3 text-left">Perusahaan</th>
                <th className="px-4 py-3 text-left">Kategori</th>
                <th className="px-4 py-3 text-left">Tipe</th>
                <th className="px-4 py-3 text-left">Kota</th>
                <th className="px-4 py-3 text-left">Status</th>
                <th className="px-4 py-3 text-left">Gaji</th>
                <th className="px-4 py-3 text-left">Kuota</th>
                <th className="px-4 py-3 text-left">Tgl Posting</th>
                <th className="px-4 py-3 text-left">Aksi</th>
              </tr>
            </thead>
            <tbody>
              {filteredJobs.map((job, idx) => {
                const company = getFirstValue(job.companies);
                return (
                  <tr
                    key={job.id}
                    className={`border-b border-white/5 text-slate-300 transition-colors ${
                      idx % 2 === 0 ? '!bg-[#0b1329] hover:!bg-[#1e2c4d]' : '!bg-[#162038] hover:!bg-[#1e2c4d]'
                    }`}
                  >
                    <td className="px-4 py-3">
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(job.id)}
                        onChange={(e) =>
                          setSelectedIds((prev) => (e.target.checked ? [...prev, job.id] : prev.filter((id) => id !== job.id)))
                        }
                      />
                    </td>
                    <td className="px-4 py-3 text-white">{job.title}</td>
                    <td className="px-4 py-3">{company?.name || '-'}</td>
                    <td className="px-4 py-3">{job.category || '-'}</td>
                    <td className="px-4 py-3">{job.job_type}</td>
                    <td className="px-4 py-3">{job.location_city || '-'}</td>
                    <td className="px-4 py-3">
                      <span
                        className={classNames(
                          'rounded-full px-2 py-1 text-xs',
                          job.status === 'active'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : job.status === 'closed'
                              ? 'bg-slate-500/20 text-slate-300'
                              : 'bg-yellow-500/20 text-yellow-300'
                        )}
                      >
                        {job.status}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      Rp {Number(job.salary_min || 0).toLocaleString('id-ID')} - Rp{' '}
                      {Number(job.salary_max || 0).toLocaleString('id-ID')}
                    </td>
                    <td className="px-4 py-3">{job.quota}</td>
                    <td className="px-4 py-3">{new Date(job.created_at).toLocaleDateString('id-ID')}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-2 text-xs">
                        <button
                          onClick={() => window.alert(`${job.title}\n${company?.name || '-'}`)}
                          className="rounded-md border border-white/10 px-2 py-1"
                        >
                          Preview
                        </button>
                        <button onClick={() => toggleJobStatus(job)} className="rounded-md border border-white/10 px-2 py-1">
                          {job.status === 'active' ? 'Tutup' : 'Aktifkan'}
                        </button>
                        <button onClick={() => deleteJob(job)} className="rounded-md border border-red-400/30 px-2 py-1 text-red-300">
                          Hapus
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <Pagination page={page} total={total} onChange={setPage} />
    </section>
  );
}
