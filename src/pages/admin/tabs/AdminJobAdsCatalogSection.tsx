import React, { useEffect, useMemo, useState } from 'react';
import {
  BadgeCheck,
  Building2,
  CheckCircle2,
  FileText,
  ListChecks,
  RefreshCw,
  Search,
  Users,
  X,
  Banknote,
  ExternalLink,
  Globe,
  MapPin,
  Megaphone,
  Eye,
  LayoutGrid,
  List,
  Trash2,
  Sparkles,
} from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import { formatFullSalaryRange as formatAdSalary } from '../../../lib/formatters';
import { logAdminAction } from '../../../lib/adminUtils';
import { checkIsSuperAdmin } from '../../../lib/constants';
import { Company, JobStatus, JobType } from '../../../lib/types';
import { SkeletonBlock } from '../adminShared';
import { type ToastType } from '../adminHelpers';
import { type JobAdWithCompany, JOB_TYPE_DISPLAY } from './useJobAdsCatalog';

export interface AdminJobAdsCatalogSectionProps {
  adminId: string;
  adminEmail: string;
  isSuperAdmin?: boolean;
  onToast: (type: ToastType, message: string) => void;
  jobAds: JobAdWithCompany[];
  setJobAds: React.Dispatch<React.SetStateAction<JobAdWithCompany[]>>;
  jobAdsLoading: boolean;
  onRefreshJobAds: () => void;
  selectedCompanyId?: string;
  onSelectCompanyId?: (id: string) => void;
  onViewApplicants?: (jobTitle: string, companyName?: string) => void;
  registeredCompanies?: Company[];
}

export default function AdminJobAdsCatalogSection({
  adminId,
  adminEmail,
  isSuperAdmin,
  onToast,
  jobAds,
  setJobAds,
  jobAdsLoading,
  onRefreshJobAds,
  selectedCompanyId: propCompanyId,
  onSelectCompanyId,
  onViewApplicants,
  registeredCompanies = [],
}: AdminJobAdsCatalogSectionProps) {
  const isSuperAdminUser = Boolean(isSuperAdmin || checkIsSuperAdmin(null, adminEmail));
  const [localCompanyId, setLocalCompanyId] = useState('all');
  const activeCompanyId = propCompanyId !== undefined ? propCompanyId : localCompanyId;
  const setCompanyFilter = (id: string) => {
    if (onSelectCompanyId) onSelectCompanyId(id);
    else setLocalCompanyId(id);
  };

  const [adSearch, setAdSearch] = useState('');
  const [adSourceFilter, setAdSourceFilter] = useState<'all' | 'internal' | 'external'>('all');
  const [adStatusFilter, setAdStatusFilter] = useState<'all' | 'active' | 'closed' | 'draft'>('all');
  const [adTypeFilter, setAdTypeFilter] = useState<'all' | JobType>('all');
  const [adCategoryFilter, setAdCategoryFilter] = useState('all');
  const [adViewMode, setAdViewMode] = useState<'grid' | 'table'>('grid');
  const [adPage, setAdPage] = useState(1);
  const AD_PAGE_SIZE = 18;
  const [previewJob, setPreviewJob] = useState<JobAdWithCompany | null>(null);
  const [adActionLoadingId, setAdActionLoadingId] = useState<string | null>(null);

  // Toggle Job Ad Status (active / closed)
  async function toggleAdStatus(ad: JobAdWithCompany) {
    if (!supabase) return;
    if (!ad.is_internal) {
      onToast('info', 'Status lowongan dari mitra global disinkronkan langsung dari feed agregator.');
      return;
    }
    setAdActionLoadingId(ad.id);
    const nextStatus: JobStatus = ad.status === 'active' ? 'closed' : 'active';
    const { error } = await supabase.from('job_listings').update({ status: nextStatus }).eq('id', ad.id);
    setAdActionLoadingId(null);
    if (error) {
      onToast('error', `Gagal mengubah status iklan: ${error.message}`);
      return;
    }
    await logAdminAction(
      adminId,
      adminEmail,
      'update_job_status',
      'job_listing',
      ad.id,
      `Status iklan diubah ke ${nextStatus} untuk ${ad.title}`
    );
    setJobAds((prev) =>
      prev.map((item) => (item.id === ad.id ? { ...item, status: nextStatus } : item))
    );
    if (previewJob?.id === ad.id) {
      setPreviewJob((prev) => (prev ? { ...prev, status: nextStatus } : null));
    }
    onToast('success', `Status iklan "${ad.title}" diubah menjadi ${nextStatus === 'active' ? 'Aktif (Tayang)' : 'Ditutup'}.`);
  }

  // Delete Job Ad
  async function deleteAd(ad: JobAdWithCompany) {
    if (!supabase) return;
    if (!ad.is_internal) {
      onToast('info', 'Lowongan mitra global dikelola melalui konfigurasi sumber integrasi API.');
      return;
    }
    if (!isSuperAdminUser && !window.confirm(`Hapus iklan lowongan "${ad.title}" dari perusahaan "${ad.companies?.name || ad.company_name || 'Perusahaan'}"? Seluruh berkas pelamar pada iklan ini juga akan dihapus.`)) {
      return;
    }
    setAdActionLoadingId(ad.id);
    const [delApps, delJob] = await Promise.all([
      supabase.from('applications').delete().eq('job_id', ad.id),
      supabase.from('job_listings').delete().eq('id', ad.id),
    ]);
    setAdActionLoadingId(null);
    if (delApps.error) {
      console.warn('[deleteAd] Gagal menghapus relasi lamaran:', delApps.error.message);
    }
    if (delJob.error) {
      onToast('error', `Gagal menghapus iklan: ${delJob.error.message}`);
      return;
    }
    await logAdminAction(
      adminId,
      adminEmail,
      'delete_job',
      'job_listing',
      ad.id,
      `Hapus iklan lowongan ${ad.title} (${ad.companies?.name || 'N/A'})`
    );
    setJobAds((prev) => prev.filter((item) => item.id !== ad.id));
    if (previewJob?.id === ad.id) {
      setPreviewJob(null);
    }
    onToast('success', `Iklan "${ad.title}" berhasil dihapus.`);
  }

  const adStats = useMemo(() => {
    const totalAds = jobAds.length;
    const activeAds = jobAds.filter((j) => j.status === 'active').length;
    const closedAds = jobAds.filter((j) => j.status === 'closed').length;
    const internalAds = jobAds.filter((j) => j.is_internal).length;
    const externalAds = jobAds.filter((j) => !j.is_internal).length;
    const uniqueCompanies = new Set(jobAds.map((j) => j.company_id)).size;
    const totalApplicants = jobAds.reduce((sum, j) => sum + (j.applicant_count || 0), 0);
    return { totalAds, activeAds, closedAds, internalAds, externalAds, uniqueCompanies, totalApplicants };
  }, [jobAds]);

  const companyOptions = useMemo(() => {
    const map = new Map<string, { id: string; name: string; count: number; is_internal: boolean }>();
    jobAds.forEach((j) => {
      const cId = j.company_id || (j.companies?.name ? `partner-${j.companies.name.toLowerCase().replace(/[^a-z0-9]/g, '-')}` : 'unknown');
      const cName = j.companies?.name || j.company_name || 'Perusahaan';
      const existing = map.get(cId);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(cId, {
          id: cId,
          name: cName,
          count: 1,
          is_internal: Boolean(j.is_internal),
        });
      }
    });

    (registeredCompanies || []).forEach((r) => {
      if (!map.has(r.id)) {
        map.set(r.id, {
          id: r.id,
          name: r.name,
          count: 0,
          is_internal: true,
        });
      }
    });

    return Array.from(map.values()).sort((a, b) => {
      if (a.is_internal && !b.is_internal) return -1;
      if (!a.is_internal && b.is_internal) return 1;
      return a.name.localeCompare(b.name);
    });
  }, [jobAds, registeredCompanies]);

  const adCategories = useMemo(() => {
    const unique = new Set(jobAds.map((j) => j.category).filter(Boolean));
    return Array.from(unique).sort();
  }, [jobAds]);

  const filteredAds = useMemo(() => {
    const q = adSearch.trim().toLowerCase();
    return jobAds.filter((job) => {
      const company = job.companies;
      const compName = company?.name || job.company_name || '';
      const matchSearch =
        !q ||
        job.title.toLowerCase().includes(q) ||
        (job.category || '').toLowerCase().includes(q) ||
        (job.location_city || '').toLowerCase().includes(q) ||
        compName.toLowerCase().includes(q) ||
        (job.description || '').toLowerCase().includes(q);

      const matchSource =
        adSourceFilter === 'all' ||
        (adSourceFilter === 'internal' && job.is_internal) ||
        (adSourceFilter === 'external' && !job.is_internal);

      const matchCompany = activeCompanyId === 'all' || job.company_id === activeCompanyId;
      const matchStatus = adStatusFilter === 'all' || job.status === adStatusFilter;
      const matchType = adTypeFilter === 'all' || job.job_type === adTypeFilter;
      const matchCategory = adCategoryFilter === 'all' || job.category === adCategoryFilter;

      return matchSearch && matchSource && matchCompany && matchStatus && matchType && matchCategory;
    });
  }, [jobAds, adSearch, adSourceFilter, activeCompanyId, adStatusFilter, adTypeFilter, adCategoryFilter]);

  useEffect(() => {
    setAdPage(1);
  }, [adSearch, adSourceFilter, activeCompanyId, adStatusFilter, adTypeFilter, adCategoryFilter]);

  const totalAdPages = Math.max(1, Math.ceil(filteredAds.length / AD_PAGE_SIZE));
  const paginatedAds = useMemo(() => {
    const start = (adPage - 1) * AD_PAGE_SIZE;
    return filteredAds.slice(start, start + AD_PAGE_SIZE);
  }, [filteredAds, adPage]);

  const filteredCompanyObj = useMemo(() => {
    if (activeCompanyId === 'all') return null;
    return (
      companyOptions.find((c) => c.id === activeCompanyId) ||
      jobAds.find((j) => j.company_id === activeCompanyId)?.companies ||
      null
    );
  }, [activeCompanyId, companyOptions, jobAds]);

  return (
    <div className="space-y-4 animate-fade-in">
      {/* Top Controls: View Mode & Refresh */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-slate-900/80 p-0.5">
          <button
            onClick={() => setAdViewMode('grid')}
            className={`p-1.5 rounded-md text-xs transition ${
              adViewMode === 'grid' ? 'bg-cyan-500 text-white' : 'text-slate-400 hover:text-white'
            }`}
            title="Tampilan Grid Katalog"
          >
            <LayoutGrid className="w-4 h-4" />
          </button>
          <button
            onClick={() => setAdViewMode('table')}
            className={`p-1.5 rounded-md text-xs transition ${
              adViewMode === 'table' ? 'bg-cyan-500 text-white' : 'text-slate-400 hover:text-white'
            }`}
            title="Tampilan Tabel Data"
          >
            <List className="w-4 h-4" />
          </button>
        </div>

        <button
          onClick={onRefreshJobAds}
          className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-slate-800 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-700 hover:text-white transition"
          title="Segarkan data lowongan"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${jobAdsLoading ? 'animate-spin' : ''}`} />
          <span>Segarkan Iklan</span>
        </button>
      </div>

      {/* Ad Stats Bar */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-cyan-500/20 bg-slate-900 p-4">
          <p className="text-xs uppercase tracking-wide text-cyan-400 font-semibold flex items-center gap-1.5">
            <Megaphone className="w-3.5 h-3.5" /> Total Iklan Loker
          </p>
          <p className="mt-1 text-2xl font-bold text-white">{adStats.totalAds.toLocaleString('id-ID')}</p>
          <p className="mt-1 text-[11px] text-slate-400">Tersinkronisasi portal publik</p>
        </div>

        <div className="rounded-xl border border-emerald-500/20 bg-slate-900 p-4">
          <p className="text-xs uppercase tracking-wide text-emerald-400 font-semibold flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5" /> Iklan Aktif (Tayang)
          </p>
          <p className="mt-1 text-2xl font-bold text-emerald-300">{adStats.activeAds.toLocaleString('id-ID')}</p>
          <p className="mt-1 text-[11px] text-slate-400">Siap dilamar kandidat</p>
        </div>

        <div className="rounded-xl border border-sky-500/20 bg-slate-900 p-4">
          <p className="text-xs uppercase tracking-wide text-sky-400 font-semibold flex items-center gap-1.5">
            <Building2 className="w-3.5 h-3.5" /> Mitra LOXER Internal
          </p>
          <p className="mt-1 text-2xl font-bold text-sky-300">{adStats.internalAds.toLocaleString('id-ID')}</p>
          <p className="mt-1 text-[11px] text-slate-400">{adStats.totalApplicants} pelamar masuk</p>
        </div>

        <div className="rounded-xl border border-purple-500/20 bg-slate-900 p-4">
          <p className="text-xs uppercase tracking-wide text-purple-400 font-semibold flex items-center gap-1.5">
            <Globe className="w-3.5 h-3.5" /> Global Partner Feed
          </p>
          <p className="mt-1 text-2xl font-bold text-purple-300">{adStats.externalAds.toLocaleString('id-ID')}</p>
          <p className="mt-1 text-[11px] text-slate-400">Partner & Aggregator Feed</p>
        </div>
      </div>

      {/* Source Tabs Filter */}
      <div className="flex flex-wrap items-center gap-2 p-2 rounded-xl bg-slate-900/60 border border-white/5">
        <span className="text-xs text-slate-400 font-medium px-1">Sumber Lowongan:</span>
        <button
          onClick={() => setAdSourceFilter('all')}
          className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
            adSourceFilter === 'all'
              ? 'bg-cyan-500 text-white shadow-md shadow-cyan-500/20'
              : 'bg-slate-800 text-slate-300 hover:text-white hover:bg-slate-700'
          }`}
        >
          <span>Semua Sumber</span>
          <span className="rounded-full bg-white/20 px-1.5 py-0.2 text-[10px]">{adStats.totalAds}</span>
        </button>

        <button
          onClick={() => setAdSourceFilter('internal')}
          className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
            adSourceFilter === 'internal'
              ? 'bg-gradient-to-r from-sky-500 to-cyan-500 text-white shadow-md shadow-cyan-500/20'
              : 'bg-slate-800 text-slate-300 hover:text-white hover:bg-slate-700'
          }`}
        >
          <span>⭐ Mitra LOXER Internal</span>
          <span className="rounded-full bg-white/20 px-1.5 py-0.2 text-[10px]">{adStats.internalAds}</span>
        </button>

        <button
          onClick={() => setAdSourceFilter('external')}
          className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
            adSourceFilter === 'external'
              ? 'bg-purple-600 text-white shadow-md shadow-purple-600/20'
              : 'bg-slate-800 text-slate-300 hover:text-white hover:bg-slate-700'
          }`}
        >
          <span>🌐 Partner / Eksternal</span>
          <span className="rounded-full bg-white/20 px-1.5 py-0.2 text-[10px]">{adStats.externalAds}</span>
        </button>
      </div>

      {/* Active Company Filter Notification Banner */}
      {activeCompanyId !== 'all' && filteredCompanyObj && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-500/30 bg-cyan-950/40 p-3 text-xs text-cyan-200 shadow-sm">
          <div className="flex items-center gap-2">
            <Building2 className="w-4 h-4 text-cyan-400 shrink-0" />
            <span>
              Menampilkan katalog iklan khusus perusahaan: <strong className="text-white text-sm">{filteredCompanyObj.name}</strong> ({filteredAds.length} iklan)
            </span>
          </div>
          <button
            onClick={() => setCompanyFilter('all')}
            className="rounded-lg border border-cyan-400/40 bg-cyan-500/20 px-2.5 py-1 text-xs font-semibold text-white hover:bg-cyan-500/30 transition"
          >
            ✕ Tampilkan Seluruh Perusahaan
          </button>
        </div>
      )}

      {/* Search & Advanced Filters */}
      <div className="rounded-xl border border-white/10 bg-slate-900 p-4 space-y-3">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="relative md:col-span-2">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              value={adSearch}
              onChange={(e) => setAdSearch(e.target.value)}
              placeholder="Cari judul loker, keahlian, kota, atau nama perusahaan..."
              className="w-full rounded-lg border border-white/10 bg-slate-800 py-2 pl-9 pr-3 text-sm text-white placeholder-slate-400 focus:outline-none focus:border-cyan-500"
            />
          </div>

          <select
            value={activeCompanyId}
            onChange={(e) => setCompanyFilter(e.target.value)}
            className="rounded-lg border border-white/10 bg-slate-800 px-3 py-2 text-sm text-slate-200 focus:outline-none focus:border-cyan-500"
          >
            <option value="all">Semua Perusahaan ({jobAds.length} Loker)</option>
            {companyOptions.map((c) => (
              <option key={c.id} value={c.id}>
                {c.is_internal ? '⭐ ' : ''}{c.name} ({c.count} loker)
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1 border-t border-white/5">
          <select
            value={adStatusFilter}
            onChange={(e) => setAdStatusFilter(e.target.value as 'all' | 'active' | 'closed' | 'draft')}
            className="rounded-lg border border-white/10 bg-slate-800 px-3 py-1.5 text-xs text-slate-300 focus:outline-none focus:border-cyan-500"
          >
            <option value="all">Semua Status Iklan</option>
            <option value="active">Tayang (Aktif)</option>
            <option value="closed">Ditutup</option>
          </select>

          <select
            value={adTypeFilter}
            onChange={(e) => setAdTypeFilter(e.target.value as 'all' | JobType)}
            className="rounded-lg border border-white/10 bg-slate-800 px-3 py-1.5 text-xs text-slate-300 focus:outline-none focus:border-cyan-500"
          >
            <option value="all">Semua Tipe Pekerjaan</option>
            <option value="full-time">Full-time (Purna Waktu)</option>
            <option value="part-time">Part-time (Paruh Waktu)</option>
            <option value="contract">Kontrak</option>
            <option value="freelance">Freelance (Lepas Waktu)</option>
            <option value="internship">Magang</option>
          </select>

          <select
            value={adCategoryFilter}
            onChange={(e) => setAdCategoryFilter(e.target.value)}
            className="rounded-lg border border-white/10 bg-slate-800 px-3 py-1.5 text-xs text-slate-300 focus:outline-none focus:border-cyan-500"
          >
            <option value="all">Semua Kategori</option>
            {adCategories.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* CATALOG DISPLAY (Grid vs Table) */}
      {jobAdsLoading ? (
        <div className="grid grid-cols-2 md:grid-cols-2 lg:grid-cols-3 gap-2.5 sm:gap-4">
          <SkeletonBlock className="h-48" />
          <SkeletonBlock className="h-48" />
          <SkeletonBlock className="h-48" />
        </div>
      ) : filteredAds.length === 0 ? (
        <div className="rounded-2xl border border-white/10 bg-slate-900 p-12 text-center">
          <Megaphone className="w-12 h-12 text-slate-600 mx-auto mb-3" />
          <h3 className="text-base font-semibold text-white">Tidak ada iklan loker yang ditemukan</h3>
          <p className="text-xs text-slate-400 mt-1">Coba sesuaikan kata kunci pencarian atau reset filter perusahaan/sumber.</p>
          {(activeCompanyId !== 'all' || adSourceFilter !== 'all') && (
            <button
              onClick={() => {
                setCompanyFilter('all');
                setAdSourceFilter('all');
              }}
              className="mt-4 rounded-xl border border-cyan-500/40 bg-cyan-500/10 px-4 py-2 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20 transition"
            >
              Tampilkan Semua Loker & Sumber
            </button>
          )}
        </div>
      ) : adViewMode === 'grid' ? (
        /* GRID VIEW: KATALOG VISUAL IKLAN LOKER (FLYER CARD) */
        <div className="grid grid-cols-2 md:grid-cols-2 lg:grid-cols-3 gap-2.5 sm:gap-4">
          {paginatedAds.map((job) => {
            const company = job.companies;
            const isAktif = job.status === 'active';
            const isActionLoading = adActionLoadingId === job.id;
            const isInternal = Boolean(job.is_internal);
            const compName = company?.name || job.company_name || 'Perusahaan';

            return (
              <div
                key={job.id}
                className={`flex flex-col justify-between rounded-2xl border p-3 sm:p-5 shadow-lg transition-all duration-200 group relative ${
                  isInternal
                    ? 'border-cyan-500/30 bg-slate-900/95 hover:border-cyan-400 hover:shadow-cyan-500/10'
                    : 'border-purple-500/20 bg-slate-900/90 hover:border-purple-400/50 hover:shadow-purple-500/10'
                }`}
              >
                <div>
                  {/* Top Bar: Company Monogram & Source/Status Badge */}
                  <div className="flex items-center justify-between gap-3 mb-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      {company?.logo_url ? (
                        <img
                          src={company.logo_url}
                          alt={compName}
                          className="w-9 h-9 rounded-xl border border-white/10 object-cover shrink-0"
                        />
                      ) : (
                        <div
                          className={`w-9 h-9 rounded-xl flex items-center justify-center font-bold text-white text-xs shrink-0 ${
                            isInternal
                              ? 'bg-gradient-to-br from-sky-500 to-cyan-500 text-white'
                              : 'bg-gradient-to-br from-purple-600 to-indigo-600 text-white'
                          }`}
                        >
                          {(compName[0] || 'C').toUpperCase()}
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-white truncate flex items-center gap-1" title={compName}>
                          {compName}
                          {company?.verified && (
                            <span title="Verified">
                              <BadgeCheck className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                            </span>
                          )}
                        </p>
                        <p className="text-[10px] text-slate-400 truncate">
                          {job.location_city || 'Remote / Global'}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-col items-end gap-1 shrink-0">
                      {isInternal ? (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold border ${
                            isAktif
                              ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                              : 'bg-slate-800 border-white/10 text-slate-400'
                          }`}
                        >
                          {isAktif ? '● Tayang' : 'Tutup'}
                        </span>
                      ) : (
                        <span className="rounded-full bg-purple-500/20 border border-purple-500/30 px-2 py-0.5 text-[10px] font-bold text-purple-300">
                          {job.site || 'Global'}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Badges: Category & Job Type */}
                  <div className="flex flex-wrap items-center gap-1.5 mb-2">
                    <span className="rounded-md bg-white/5 border border-white/5 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                      {job.category || 'Umum'}
                    </span>
                    <span className="rounded-md bg-white/5 border border-white/5 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                      {JOB_TYPE_DISPLAY[job.job_type || ''] || job.job_type || 'Full Time'}
                    </span>
                  </div>

                  {/* Job Title */}
                  <h3
                    className="text-sm font-bold text-white group-hover:text-cyan-300 transition-colors line-clamp-2 leading-snug mb-2"
                    title={job.title}
                  >
                    {job.title}
                  </h3>

                  {/* Salary Display */}
                  <p className="text-xs font-bold text-emerald-300 mb-3 flex items-center gap-1">
                    <Banknote className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    <span className="truncate">
                      {job.salary_text || formatAdSalary(job.salary_min, job.salary_max)}
                    </span>
                  </p>

                  {/* Brief Description */}
                  {job.description && (
                    <p className="text-[11px] text-slate-400 line-clamp-2 leading-relaxed mb-3">
                      {job.description.replace(/<[^>]*>/g, '').trim()}
                    </p>
                  )}

                  {/* Key Indicators */}
                  <div className="flex items-center justify-between text-[11px] text-slate-400 border-t border-white/5 pt-2.5 mb-3">
                    {isInternal ? (
                      <span className="flex items-center gap-1 font-medium text-slate-300">
                        <Users className="w-3.5 h-3.5 text-cyan-400" />
                        <strong>{job.applicant_count || 0}</strong> Pelamar
                      </span>
                    ) : (
                      <span className="text-purple-300/90 font-medium flex items-center gap-1">
                        <Globe className="w-3.5 h-3.5 text-purple-400" /> Partner Feed
                      </span>
                    )}

                    {job.quota && job.quota > 0 ? (
                      <span className="text-slate-400">Kuota: {job.quota}</span>
                    ) : null}

                    <span className="text-slate-500 text-[10px]">
                      {new Date(job.created_at).toLocaleDateString('id-ID')}
                    </span>
                  </div>
                </div>

                {/* Bottom Action Bar */}
                <div className="border-t border-white/10 pt-3 flex flex-wrap items-center justify-between gap-1.5">
                  <button
                    onClick={() => setPreviewJob(job)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl border border-cyan-500/30 bg-cyan-500/10 py-1.5 px-2 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20 hover:border-cyan-400 transition"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>Pratinjau</span>
                  </button>

                  {onViewApplicants && isInternal && (
                    <button
                      onClick={() => onViewApplicants(job.title, compName)}
                      className="inline-flex items-center justify-center gap-1 rounded-xl border border-sky-500/30 bg-sky-500/10 py-1.5 px-2 text-xs font-semibold text-sky-300 hover:bg-sky-500/20 transition"
                      title="Lihat pelamar untuk lowongan ini"
                    >
                      <Users className="w-3.5 h-3.5" />
                      <span>Pelamar ({job.applicant_count || 0})</span>
                    </button>
                  )}

                  {isInternal ? (
                    <>
                      <button
                        onClick={() => toggleAdStatus(job)}
                        disabled={isActionLoading}
                        className={`rounded-xl border py-1.5 px-2.5 text-xs font-semibold transition ${
                          isAktif
                            ? 'border-yellow-500/30 text-yellow-300 hover:bg-yellow-500/10'
                            : 'border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/10'
                        }`}
                        title={isAktif ? 'Tutup lowongan' : 'Tayangkan lowongan'}
                      >
                        {isActionLoading ? '...' : isAktif ? 'Tutup' : 'Tayangkan'}
                      </button>

                      <a
                        href={`/seeker/browse?job_id=${job.id}`}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-xl border border-white/10 p-2 text-slate-400 hover:text-white hover:bg-white/5 transition"
                        title="Buka lowongan di halaman publik"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>

                      <button
                        onClick={() => deleteAd(job)}
                        disabled={isActionLoading}
                        className="rounded-xl border border-red-500/20 p-2 text-red-400 hover:bg-red-500/10 transition"
                        title="Hapus iklan lowongan ini"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </>
                  ) : (
                    <a
                      href={job.external_url || `/browse?search=${encodeURIComponent(job.title)}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded-xl border border-purple-500/30 bg-purple-950/40 py-1.5 px-2.5 text-xs font-semibold text-purple-300 hover:bg-purple-900/50 hover:text-white transition"
                      title="Kunjungi sumber resmi lowongan"
                    >
                      <span>Sumber</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* TABLE VIEW: TABEL DATA RINCI KATALOG IKLAN LOKER */
        <div className="overflow-x-auto rounded-xl border border-white/10 bg-slate-900">
          <table className="w-full text-sm">
            <thead className="bg-slate-800/80 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3 text-left">Perusahaan</th>
                <th className="px-4 py-3 text-left">Judul Iklan Loker</th>
                <th className="px-4 py-3 text-left">Sumber</th>
                <th className="px-4 py-3 text-left">Kategori & Tipe</th>
                <th className="px-4 py-3 text-left">Lokasi</th>
                <th className="px-4 py-3 text-left">Kisaran Gaji</th>
                <th className="px-4 py-3 text-left">Pelamar</th>
                <th className="px-4 py-3 text-left">Status</th>
                <th className="px-4 py-3 text-left">Aksi</th>
              </tr>
            </thead>
            <tbody>
              {paginatedAds.map((job, idx) => {
                const company = job.companies;
                const isInternal = Boolean(job.is_internal);
                const isAktif = job.status === 'active';
                const compName = company?.name || job.company_name || 'Perusahaan';

                return (
                  <tr
                    key={job.id}
                    className={`border-b border-white/5 transition ${
                      idx % 2 === 0 ? '!bg-[#0b1329] hover:!bg-[#1e2c4d]' : '!bg-[#162038] hover:!bg-[#1e2c4d]'
                    }`}
                  >
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        {company?.logo_url ? (
                          <img src={company.logo_url} alt="" className="w-6 h-6 rounded-md object-cover" />
                        ) : (
                          <div className="w-6 h-6 rounded-md bg-slate-800 text-[10px] font-bold text-cyan-400 flex items-center justify-center">
                            {(compName[0] || 'C').toUpperCase()}
                          </div>
                        )}
                        <span className="font-semibold text-white truncate max-w-[140px]" title={compName}>
                          {compName}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <p className="font-medium text-white truncate max-w-[200px]" title={job.title}>
                        {job.title}
                      </p>
                      <span className="text-[10px] text-slate-500">
                        {new Date(job.created_at).toLocaleDateString('id-ID')}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {isInternal ? (
                        <span className="rounded-full bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 px-2 py-0.5 text-[10px] font-bold">
                          Mitra LOXER
                        </span>
                      ) : (
                        <span className="rounded-full bg-purple-500/20 text-purple-300 border border-purple-500/30 px-2 py-0.5 text-[10px] font-bold">
                          {job.site || 'Global'}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-300">
                      <div>{job.category || 'Umum'}</div>
                      <span className="text-[10px] text-slate-400">
                        {JOB_TYPE_DISPLAY[job.job_type || ''] || job.job_type || 'Full Time'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-400">{job.location_city || 'Remote'}</td>
                    <td className="px-4 py-3 text-xs text-emerald-300 font-medium">
                      {job.salary_text || formatAdSalary(job.salary_min, job.salary_max)}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {isInternal ? (
                        <span className="font-bold text-white">{job.applicant_count || 0}</span>
                      ) : (
                        <span className="text-slate-500 text-[11px]">-</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          isAktif ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {isAktif ? 'Tayang' : 'Tutup'}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1 text-xs">
                        <button
                          onClick={() => setPreviewJob(job)}
                          className="rounded-md border border-cyan-500/30 bg-cyan-500/10 px-2 py-1 text-cyan-300 hover:bg-cyan-500/20 transition flex items-center gap-1"
                          title="Lihat Pratinjau Iklan"
                        >
                          <Eye className="w-3 h-3" />
                          <span>Pratinjau</span>
                        </button>
                        {onViewApplicants && isInternal && (
                          <button
                            onClick={() => onViewApplicants(job.title, compName)}
                            className="rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-1 text-sky-300 hover:bg-sky-500/20 transition flex items-center gap-1"
                            title="Lihat Pelamar Lowongan Ini"
                          >
                            <Users className="w-3 h-3" />
                            <span>Pelamar</span>
                          </button>
                        )}
                        {isInternal ? (
                          <>
                            <button
                              onClick={() => toggleAdStatus(job)}
                              className="rounded-md border border-white/10 px-2 py-1 text-slate-300 hover:bg-white/10 transition"
                            >
                              {isAktif ? 'Tutup' : 'Tayang'}
                            </button>
                            <button
                              onClick={() => deleteAd(job)}
                              className="rounded-md border border-red-500/20 px-2 py-1 text-red-300 hover:bg-red-500/10 transition"
                            >
                              Hapus
                            </button>
                          </>
                        ) : (
                          <a
                            href={job.external_url || '#'}
                            target="_blank"
                            rel="noreferrer"
                            className="rounded-md border border-purple-500/30 bg-purple-950/40 px-2 py-1 text-purple-300 hover:bg-purple-900/50 hover:text-white transition flex items-center gap-1"
                          >
                            <span>Lamar</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Pagination */}
      {filteredAds.length > AD_PAGE_SIZE && (
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 rounded-xl border border-white/10 bg-slate-900/80 px-4 py-3 text-xs text-slate-300">
          <div>
            Menampilkan <strong className="text-white">{(adPage - 1) * AD_PAGE_SIZE + 1}</strong> - <strong className="text-white">{Math.min(filteredAds.length, adPage * AD_PAGE_SIZE)}</strong> dari <strong className="text-cyan-300">{filteredAds.length}</strong> iklan loker
          </div>
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => setAdPage((p) => Math.max(1, p - 1))}
              disabled={adPage <= 1}
              className="rounded-lg border border-white/10 bg-slate-800 px-3 py-1.5 text-xs text-slate-300 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-700 hover:text-white transition"
            >
              Sebelumnya
            </button>
            <span className="px-2 font-medium text-slate-400">
              Halaman <span className="text-white font-bold">{adPage}</span> / {totalAdPages}
            </span>
            <button
              onClick={() => setAdPage((p) => Math.min(totalAdPages, p + 1))}
              disabled={adPage >= totalAdPages}
              className="rounded-lg border border-white/10 bg-slate-800 px-3 py-1.5 text-xs text-slate-300 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-700 hover:text-white transition"
            >
              Selanjutnya
            </button>
          </div>
        </div>
      )}

      {/* FLYER PREVIEW MODAL */}
      {previewJob && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm animate-fade-in">
          <div className="relative max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-cyan-500/30 bg-slate-900 p-6 shadow-2xl">
            <button
              onClick={() => setPreviewJob(null)}
              className="absolute right-4 top-4 rounded-xl border border-white/10 bg-slate-800 p-2 text-slate-400 hover:text-white hover:bg-slate-700 transition"
            >
              <X className="w-5 h-5" />
            </button>

            {/* Poster image if available */}
            {previewJob.poster_url && (
              <div className="mb-4 rounded-xl overflow-hidden border border-white/10 bg-slate-950 flex justify-center max-h-72">
                <img
                  src={previewJob.poster_url}
                  alt={previewJob.title}
                  className="object-contain max-h-72 w-full"
                />
              </div>
            )}

            {/* Company Header */}
            <div className="flex items-center gap-3 border-b border-white/10 pb-4 mb-4 pr-10">
              {previewJob.companies?.logo_url ? (
                <img
                  src={previewJob.companies.logo_url}
                  alt={previewJob.companies.name}
                  className="w-12 h-12 rounded-xl border border-white/20 object-cover"
                />
              ) : (
                <div
                  className={`w-12 h-12 rounded-xl flex items-center justify-center text-white font-bold text-lg shadow-md ${
                    previewJob.is_internal
                      ? 'bg-gradient-to-br from-sky-500 to-cyan-500 shadow-cyan-500/30'
                      : 'bg-gradient-to-br from-purple-600 to-indigo-600 shadow-purple-500/30'
                  }`}
                >
                  {((previewJob.companies?.name || previewJob.company_name || 'C')[0]).toUpperCase()}
                </div>
              )}
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <h3 className="text-white font-bold text-base truncate">
                    {previewJob.companies?.name || previewJob.company_name || 'Perusahaan'}
                  </h3>
                  {previewJob.companies?.verified && (
                    <span title="Verified Company">
                      <BadgeCheck className="w-4 h-4 text-cyan-400 shrink-0" />
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-400">
                  {previewJob.is_internal ? '⭐ Mitra Resmi Terverifikasi LOXER' : `🌍 Sumber: ${previewJob.site || 'Mitra Eksternal'}`} • {previewJob.location_city || 'Indonesia'}
                </p>
                {previewJob.companies?.website && (
                  <a
                    href={previewJob.companies.website}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[11px] text-cyan-400 hover:underline flex items-center gap-1 mt-0.5"
                  >
                    <Globe className="w-3 h-3" /> {previewJob.companies.website}
                  </a>
                )}
              </div>
            </div>

            {/* Job Title & Badges */}
            <div className="mb-4">
              <div className="flex flex-wrap items-center gap-2 mb-2">
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-bold border ${
                    previewJob.status === 'active'
                      ? 'bg-emerald-500/20 border-emerald-500/30 text-emerald-300'
                      : 'bg-slate-800 border-white/10 text-slate-400'
                  }`}
                >
                  {previewJob.status === 'active' ? '● Sedang Tayang' : 'Ditutup'}
                </span>
                {previewJob.is_internal ? (
                  <span className="rounded-lg bg-cyan-500/10 border border-cyan-500/30 px-2 py-0.5 text-xs font-semibold text-cyan-300">
                    Mitra LOXER
                  </span>
                ) : (
                  <span className="rounded-lg bg-purple-500/10 border border-purple-500/30 px-2 py-0.5 text-xs font-semibold text-purple-300">
                    {previewJob.site || 'Partner Feed'}
                  </span>
                )}
                <span className="rounded-lg bg-sky-500/10 border border-sky-500/30 px-2 py-0.5 text-xs font-semibold text-sky-300">
                  {previewJob.category || 'Umum'}
                </span>
                <span className="rounded-lg bg-cyan-500/10 border border-cyan-500/30 px-2 py-0.5 text-xs font-semibold text-cyan-300">
                  {JOB_TYPE_DISPLAY[previewJob.job_type || ''] || previewJob.job_type || 'Full Time'}
                </span>
              </div>
              <h2 className="text-xl font-bold text-white leading-tight">{previewJob.title}</h2>
            </div>

            {/* Highlights Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-xl border border-white/10 bg-slate-950/60 p-3.5 mb-5 text-xs">
              <div>
                <p className="text-slate-400 flex items-center gap-1 mb-1">
                  <Banknote className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Kisaran Gaji</span>
                </p>
                <p className="font-bold text-emerald-300 text-sm">
                  {previewJob.salary_text || formatAdSalary(previewJob.salary_min, previewJob.salary_max)}
                </p>
              </div>

              <div>
                <p className="text-slate-400 flex items-center gap-1 mb-1">
                  <MapPin className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Lokasi Penempatan</span>
                </p>
                <p className="font-semibold text-white">
                  {previewJob.location_city || 'Sesuai Lokasi Perusahaan'}
                </p>
              </div>

              <div>
                <p className="text-slate-400 flex items-center gap-1 mb-1">
                  <Users className="w-3.5 h-3.5 text-sky-400" />
                  <span>Pelamar / Kuota</span>
                </p>
                <p className="font-semibold text-white">
                  {previewJob.is_internal ? (
                    <>
                      <strong className="text-cyan-300">{previewJob.applicant_count || 0}</strong> Pelamar
                      {previewJob.quota && previewJob.quota > 0 ? ` (Kuota: ${previewJob.quota})` : ''}
                    </>
                  ) : (
                    <span className="text-purple-300">Global Direct Apply</span>
                  )}
                </p>
              </div>
            </div>

            {/* Job Description */}
            <div className="space-y-4 text-xs text-slate-300 leading-relaxed">
              <div>
                <h4 className="font-bold text-white text-sm mb-2 flex items-center gap-1.5">
                  <FileText className="w-4 h-4 text-cyan-400" />
                  <span>Deskripsi Pekerjaan</span>
                </h4>
                <div className="rounded-xl border border-white/5 bg-slate-800/60 p-3.5 whitespace-pre-line text-slate-300">
                  {previewJob.description || 'Tidak ada deskripsi pekerjaan khusus.'}
                </div>
              </div>

              {previewJob.requirements && (
                <div>
                  <h4 className="font-bold text-white text-sm mb-2 flex items-center gap-1.5">
                    <ListChecks className="w-4 h-4 text-sky-400" />
                    <span>Persyaratan & Kualifikasi</span>
                  </h4>
                  <div className="rounded-xl border border-white/5 bg-slate-800/60 p-3.5 whitespace-pre-line text-slate-300">
                    {previewJob.requirements}
                  </div>
                </div>
              )}

              {previewJob.benefits && (
                <div>
                  <h4 className="font-bold text-white text-sm mb-2 flex items-center gap-1.5">
                    <Sparkles className="w-4 h-4 text-yellow-400" />
                    <span>Benefit & Fasilitas</span>
                  </h4>
                  <div className="rounded-xl border border-white/5 bg-slate-800/60 p-3.5 whitespace-pre-line text-slate-300">
                    {previewJob.benefits}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-3 text-[11px] text-slate-500">
                <span>ID Lowongan: <code className="text-slate-400 font-mono">{previewJob.id}</code></span>
                <span>Diposting: {new Date(previewJob.created_at).toLocaleString('id-ID')}</span>
                {previewJob.expires_at && (
                  <span>Kadaluarsa: {new Date(previewJob.expires_at).toLocaleDateString('id-ID')}</span>
                )}
              </div>
            </div>

            {/* Modal Actions */}
            <div className="mt-6 flex flex-wrap items-center justify-end gap-2 border-t border-white/10 pt-4">
              {onViewApplicants && previewJob.is_internal && (
                <button
                  onClick={() => {
                    const title = previewJob.title;
                    const comp = previewJob.companies?.name || previewJob.company_name;
                    setPreviewJob(null);
                    onViewApplicants(title, comp);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3.5 py-2 text-xs font-semibold text-sky-300 hover:bg-sky-500/20 hover:border-sky-400 transition"
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>Lihat Pelamar ({previewJob.applicant_count || 0})</span>
                </button>
              )}

              {previewJob.is_internal ? (
                <>
                  <button
                    onClick={() => toggleAdStatus(previewJob)}
                    className={`rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                      previewJob.status === 'active'
                        ? 'border-yellow-500/30 text-yellow-300 hover:bg-yellow-500/10'
                        : 'border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/10'
                    }`}
                  >
                    {previewJob.status === 'active' ? 'Tutup Iklan' : 'Aktifkan Iklan'}
                  </button>

                  <a
                    href={`/seeker/browse?job_id=${previewJob.id}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-700 transition"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Buka di Portal Publik</span>
                  </a>

                  <button
                    onClick={() => deleteAd(previewJob)}
                    className="rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2 text-xs font-semibold text-red-300 hover:bg-red-500/20 transition"
                  >
                    Hapus Iklan
                  </button>
                </>
              ) : (
                <>
                  <a
                    href={previewJob.external_url || '#'}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-purple-600 to-indigo-600 px-5 py-2 text-xs font-bold text-white shadow-lg shadow-purple-600/30 hover:brightness-110 transition"
                  >
                    <span>Lamar di Sumber Resmi ({previewJob.site || 'Eksternal'})</span>
                    <ExternalLink className="w-4 h-4" />
                  </a>

                  <a
                    href={`/browse?search=${encodeURIComponent(previewJob.title)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-slate-800 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-700 transition"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Cari di Portal Publik</span>
                  </a>
                </>
              )}

              <button
                onClick={() => setPreviewJob(null)}
                className="rounded-xl bg-slate-800 px-4 py-2 text-xs font-semibold text-slate-300 hover:text-white transition"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}


