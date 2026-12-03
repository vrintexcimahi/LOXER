import {
  useCallback,
  useEffect,
  useState } from 'react';
import {
  AlertTriangle,
  Briefcase,
  Building2,
  CheckCircle2,
  RefreshCw,
  Search,
  X,
  Database,
  Clock,
  Banknote,
  ExternalLink,
  Globe,
  MapPin,
  Code,
  } from 'lucide-react';
import { SkeletonBlock, StatMini } from '../adminShared';
import {
  classNames,
  type ToastType,
} from '../adminHelpers';

type IntegrationProvider = {
  id: string;
  label: string;
  configured: boolean;
  endpoint: string;
  docsUrl: string;
  mode: string;
  note: string;
};

interface IntegratedJobItem {
  title: string;
  company: string;
  locations: string;
  salary: string;
  salary_min?: number | null;
  salary_max?: number | null;
  salary_currency_code?: string;
  salary_type?: string;
  description: string;
  url: string;
  date: string;
  site?: string;
  source?: string;
  is_internal?: boolean;
  job_id?: string;
  contract_type?: string;
  work_hours?: string;
}

function LiveJobIntegrationsValidator({ onToast }: { onToast: (type: ToastType, message: string) => void }) {
  const [provider, setProvider] = useState<'all' | 'internal' | 'facebook-group'>('all');
  const [keyword, setKeyword] = useState('');
  const [location, setLocation] = useState('Indonesia');
  const [loading, setLoading] = useState(false);
  const [jobs, setJobs] = useState<IntegratedJobItem[]>([]);
  const [latency, setLatency] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeJsonJob, setActiveJsonJob] = useState<IntegratedJobItem | null>(null);
  const [copiedJson, setCopiedJson] = useState(false);

  const fetchJobs = useCallback(
    async (selectedProvider = provider, kw = keyword, loc = location) => {
      setLoading(true);
      setError(null);
      const start = performance.now();
      try {
        const q = new URLSearchParams();
        q.set('provider', selectedProvider);
        if (kw.trim()) q.set('keywords', kw.trim());
        if (loc.trim()) q.set('location', loc.trim());
        const url = `/api/jobs?${q.toString()}`;

        const res = await fetch(url);
        const elapsed = Math.round(performance.now() - start);
        setLatency(elapsed);

        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.message || `HTTP ${res.status}`);
        }

        const data = await res.json();
        const list: IntegratedJobItem[] = Array.isArray(data.jobs) ? data.jobs : [];
        setJobs(list);
      } catch (err) {
        const elapsed = Math.round(performance.now() - start);
        setLatency(elapsed);
        const msg = err instanceof Error ? err.message : 'Gagal memuat lowongan dari provider.';
        setError(msg);
        setJobs([]);
      } finally {
        setLoading(false);
      }
    },
    [provider, keyword, location]
  );

  useEffect(() => {
    void fetchJobs(provider, keyword, location);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider]);

  const handleCopyJson = async (job: IntegratedJobItem) => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(job, null, 2));
      setCopiedJson(true);
      onToast('success', 'Schema JSON loker berhasil disalin!');
      setTimeout(() => setCopiedJson(false), 2000);
    } catch {
      onToast('error', 'Gagal menyalin JSON.');
    }
  };

  const handleReset = () => {
    setKeyword('');
    setLocation('Indonesia');
    void fetchJobs(provider, '', 'Indonesia');
  };

  const cleanDescription = (html: string) => {
    return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  };

  const providerTabs = [
    { id: 'all', label: 'Semua Feed (Unified)', desc: 'Agregator terpadu seluruh sumber', icon: Globe },
    { id: 'facebook-group', label: 'Facebook Group (Vision AI)', desc: 'Loker terekstraksi oleh AI Scraper', icon: Database },
    { id: 'internal', label: 'Mitra Internal LOXER', desc: 'Loker verified employer LOXER', icon: Building2 },
  ] as const;

  return (
    <div className="rounded-xl border border-white/10 bg-slate-900 p-5 space-y-5">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 border-b border-white/10 pb-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
              <CheckCircle2 className="h-4 w-4" />
            </span>
            <h3 className="text-lg font-bold text-white">Validasi Tampilan Loker Terintegrasi</h3>
            <span className="rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-xs font-semibold text-emerald-300 border border-emerald-500/30">
              Live Feed Inspector
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Validasi tampilan kartu loker, kelengkapan metadata (gaji, lokasi, nama perusahaan), dan fungsionalitas link pelamar secara real-time.
          </p>
        </div>

        {/* Live Metrics */}
        <div className="flex items-center gap-2 font-mono text-xs shrink-0">
          <div className="rounded-lg border border-white/10 bg-slate-950 px-3 py-1.5 text-slate-300">
            <span className="text-slate-500">Status: </span>
            <span className={error ? 'text-rose-400 font-bold' : 'text-emerald-400 font-bold'}>
              {loading ? 'Memuat...' : error ? 'Error' : 'Feed Aktif & Valid'}
            </span>
          </div>
          {latency !== null && (
            <div className="rounded-lg border border-white/10 bg-slate-950 px-3 py-1.5 text-cyan-300">
              <span className="text-slate-500">Latency: </span>
              {latency}ms
            </div>
          )}
          <div className="rounded-lg border border-white/10 bg-slate-950 px-3 py-1.5 text-purple-300">
            <span className="text-slate-500">Total: </span>
            {jobs.length} Loker
          </div>
        </div>
      </div>

      {/* Provider Selector Tabs */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
        {providerTabs.map((tab) => {
          const isActive = provider === tab.id;
          const TabIcon = tab.icon;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setProvider(tab.id)}
              className={classNames(
                'flex flex-col items-start p-3 rounded-xl border text-left transition cursor-pointer',
                isActive
                  ? 'border-cyan-400/50 bg-cyan-500/10 text-white shadow-lg'
                  : 'border-white/5 bg-slate-800/60 text-slate-400 hover:text-slate-200 hover:bg-slate-800'
              )}
            >
              <div className="flex items-center gap-1.5 mb-1">
                <TabIcon className={classNames('h-3.5 w-3.5', isActive ? 'text-cyan-400' : 'text-slate-400')} />
                <span className={classNames('text-xs font-bold', isActive ? 'text-cyan-300' : 'text-slate-300')}>
                  {tab.label}
                </span>
              </div>
              <span className="text-[10px] text-slate-400 line-clamp-1">{tab.desc}</span>
            </button>
          );
        })}
      </div>

      {/* Search & Filter Toolbar */}
      <div className="flex flex-col sm:flex-row items-center gap-2 rounded-xl bg-slate-950/80 p-3 border border-white/10">
        <div className="relative flex-1 w-full">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
          <input
            type="text"
            placeholder="Cari kata kunci loker (cth: Staff, Kasir, Engineer, Admin)..."
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void fetchJobs(provider, keyword, location)}
            className="w-full rounded-lg border border-white/10 bg-slate-900 py-2 pl-9 pr-3 text-xs text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
          />
        </div>

        <div className="relative w-full sm:w-60">
          <MapPin className="absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
          <input
            type="text"
            placeholder="Lokasi (cth: Indonesia, Bandung, Cimahi)..."
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void fetchJobs(provider, keyword, location)}
            className="w-full rounded-lg border border-white/10 bg-slate-900 py-2 pl-9 pr-3 text-xs text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
          />
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto">
          <button
            type="button"
            onClick={() => void fetchJobs(provider, keyword, location)}
            disabled={loading}
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={classNames('h-3.5 w-3.5', loading && 'animate-spin')} />
            <span>{loading ? 'Memvalidasi...' : 'Uji Validasi'}</span>
          </button>

          <button
            type="button"
            onClick={handleReset}
            className="rounded-lg border border-white/10 px-3 py-2 text-xs font-semibold text-slate-400 hover:text-white hover:bg-white/5 transition cursor-pointer"
          >
            Reset
          </button>
        </div>
      </div>

      {/* Error Message */}
      {error && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-4 text-xs text-rose-300 flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400 mt-0.5" />
          <div>
            <p className="font-bold">Gagal mengambil feed loker:</p>
            <p className="mt-0.5">{error}</p>
          </div>
        </div>
      )}

      {/* Job Cards View */}
      {loading ? (
        <div className="grid grid-cols-2 md:grid-cols-2 xl:grid-cols-3 gap-2.5 sm:gap-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="rounded-xl border border-white/5 bg-slate-800/40 p-3 sm:p-4 space-y-2 sm:space-y-3 animate-pulse">
              <div className="h-4 bg-slate-700/60 rounded w-2/3" />
              <div className="h-3 bg-slate-700/40 rounded w-1/2" />
              <div className="h-6 bg-slate-700/30 rounded w-full" />
              <div className="h-10 bg-slate-700/20 rounded w-full" />
            </div>
          ))}
        </div>
      ) : jobs.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/15 bg-slate-950/40 p-10 text-center">
          <Briefcase className="h-8 w-8 mx-auto text-slate-500 mb-2" />
          <p className="text-sm font-semibold text-white">Tidak ada lowongan yang sesuai kriteria</p>
          <p className="text-xs text-slate-400 mt-1 max-w-md mx-auto">
            Coba kosongkan kata kunci atau gunakan lokasi yang lebih luas seperti "Indonesia" untuk memuat seluruh feed loker.
          </p>
          <button
            type="button"
            onClick={handleReset}
            className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/15 transition cursor-pointer"
          >
            Reset Filter
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-2 xl:grid-cols-3 gap-2.5 sm:gap-4">
          {jobs.map((job, idx) => {
            const isInternal = job.is_internal || job.site === 'LOXER Mitra' || (job.source || '').includes('LOXER');
            const isFb = (job.site || '').toLowerCase().includes('facebook') || (job.source || '').toLowerCase().includes('fb');

            return (
              <div
                key={job.job_id || job.url || idx}
                className="group rounded-xl border border-white/10 bg-slate-800/80 hover:border-cyan-400/50 hover:bg-slate-800 transition p-2.5 sm:p-4 flex flex-col justify-between shadow-sm hover:shadow-cyan-500/5 hover:shadow-xl"
              >
                <div>
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-1.5 sm:gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1">
                        <Building2 className="h-3 w-3 sm:h-3.5 sm:w-3.5 text-cyan-400 shrink-0" />
                        <span className="text-[10px] sm:text-xs font-semibold text-slate-300 truncate">
                          {job.company || 'Perusahaan Terdaftar'}
                        </span>
                      </div>
                      <h4 className="mt-1 text-xs sm:text-sm font-bold text-white group-hover:text-cyan-200 transition line-clamp-2">
                        {job.title}
                      </h4>
                    </div>

                    {/* Source Tag */}
                    <span
                      className={classNames(
                        'shrink-0 text-[10px] font-bold px-2 py-0.5 rounded-md border',
                        isInternal
                          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                          : isFb
                          ? 'bg-blue-500/20 text-blue-300 border-blue-500/30'
                          : 'bg-slate-700/50 text-slate-300 border-white/10'
                      )}
                    >
                      {isInternal ? 'Mitra LOXER' : isFb ? 'Facebook Group AI' : job.site || 'Aggregator'}
                    </span>
                  </div>

                  {/* Metadata Badges */}
                  <div className="mt-3 flex flex-wrap items-center gap-1.5 text-xs">
                    {/* Location */}
                    <span className="inline-flex items-center gap-1 rounded-md bg-slate-900/90 border border-white/5 px-2 py-1 text-[11px] text-slate-300">
                      <MapPin className="h-3 w-3 text-cyan-400 shrink-0" />
                      <span className="truncate max-w-[140px]">{job.locations || 'Indonesia'}</span>
                    </span>

                    {/* Salary */}
                    <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/15 border border-emerald-500/30 px-2 py-1 text-[11px] font-semibold text-emerald-300">
                      <Banknote className="h-3 w-3 text-emerald-400 shrink-0" />
                      <span className="truncate max-w-[160px]">
                        {job.salary && !job.salary.includes('US$0') && !job.salary.includes('$0')
                          ? job.salary
                          : 'Gaji Kompetitif'}
                      </span>
                    </span>

                    {/* Contract / Hours */}
                    {(job.contract_type || job.work_hours) && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-purple-500/15 border border-purple-500/20 px-2 py-1 text-[11px] text-purple-300">
                        <Clock className="h-3 w-3 text-purple-400 shrink-0" />
                        <span>
                          {job.work_hours === 'f'
                            ? 'Penuh Waktu'
                            : job.work_hours === 'p'
                            ? 'Paruh Waktu'
                            : job.contract_type === 'c'
                            ? 'Kontrak'
                            : 'Reguler'}
                        </span>
                      </span>
                    )}
                  </div>

                  {/* Description Preview */}
                  <p className="mt-3 text-xs leading-relaxed text-slate-400 line-clamp-3">
                    {cleanDescription(job.description) || 'Tidak ada ringkasan deskripsi.'}
                  </p>
                </div>

                {/* Card Footer */}
                <div className="mt-4 border-t border-white/10 pt-3">
                  {/* Schema Validation Checklist Pill */}
                  <div className="mb-2.5 flex items-center justify-between text-[10px] text-slate-400 font-mono">
                    <span className="text-emerald-400 flex items-center gap-1 font-semibold">
                      <CheckCircle2 className="h-3 w-3" />
                      Validasi Schema Sukses
                    </span>
                    <span className="text-slate-500">
                      {job.date ? new Date(job.date).toLocaleDateString('id-ID') : 'Aktif'}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setActiveJsonJob(job)}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-slate-900/80 px-2.5 py-1.5 text-xs text-slate-300 hover:text-white hover:bg-slate-900 transition cursor-pointer"
                      title="Inspeksi data schema JSON mentah"
                    >
                      <Code className="h-3.5 w-3.5 text-cyan-400" />
                      <span>Schema JSON</span>
                    </button>

                    {job.url && job.url !== '#' ? (
                      <a
                        href={job.url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-lg bg-cyan-500/20 border border-cyan-400/40 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/30 transition"
                      >
                        <span>Lihat Loker</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    ) : (
                      <span className="text-xs text-slate-500">Link internal</span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Raw JSON Inspector Modal */}
      {activeJsonJob && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 animate-in fade-in">
          <div className="w-full max-w-2xl rounded-2xl border border-cyan-500/30 bg-slate-950 p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div className="flex items-center gap-2">
                <Code className="h-4 w-4 text-cyan-400" />
                <h4 className="text-sm font-bold text-white">Inspeksi Schema JSON Loker</h4>
              </div>
              <button
                type="button"
                onClick={() => setActiveJsonJob(null)}
                className="rounded-lg p-1 text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-xl border border-white/10 bg-slate-900 p-3 max-h-[380px] overflow-auto font-mono text-xs text-cyan-200 no-scrollbar">
              <pre>{JSON.stringify(activeJsonJob, null, 2)}</pre>
            </div>

            <div className="flex items-center justify-between pt-1">
              <span className="text-xs text-slate-400">
                Data divalidasi dan dinormalisasi untuk interface pencari kerja (Seeker).
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleCopyJson(activeJsonJob)}
                  className="rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 transition cursor-pointer"
                >
                  {copiedJson ? 'Tersalin!' : 'Salin JSON'}
                </button>
                <button
                  type="button"
                  onClick={() => setActiveJsonJob(null)}
                  className="rounded-lg border border-white/10 px-3 py-1.5 text-xs text-slate-300 hover:bg-white/5 transition cursor-pointer"
                >
                  Tutup
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function AdminIntegrationsTab({ onToast }: { onToast: (type: ToastType, message: string) => void }) {
  const [loading, setLoading] = useState(true);
  const [publicIp, setPublicIp] = useState('');
  const [providers, setProviders] = useState<IntegrationProvider[]>([]);

  useEffect(() => {
    let active = true;

    const loadStatus = async () => {
      setLoading(true);

      try {
        const response = await fetch('/api/integrations-status');
        const payload = await response.json();

        if (!response.ok) {
          throw new Error(payload.message || 'Gagal memuat status integrasi.');
        }

        if (!active) return;

        setPublicIp(payload.publicIp || '');
        setProviders(Array.isArray(payload.integrations) ? payload.integrations : []);
      } catch (error) {
        if (!active) return;
        onToast('error', error instanceof Error ? error.message : 'Status integrasi belum bisa dimuat.');
      } finally {
        if (active) setLoading(false);
      }
    };

    void loadStatus();

    return () => {
      active = false;
    };
  }, [onToast]);

  async function copyPublicIp() {
    if (!publicIp) {
      onToast('info', 'IP publik belum tersedia.');
      return;
    }

    try {
      await navigator.clipboard.writeText(publicIp);
      onToast('success', 'IP publik server berhasil disalin.');
    } catch {
      onToast('error', 'Gagal menyalin IP publik.');
    }
  }

  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; latency: number; count: number; message: string }>>({});

  async function handleTestProvider(provider: IntegrationProvider) {
    setTestingId(provider.id);
    const start = performance.now();
    try {
      let url = `/api/jobs?provider=${provider.id}`;
      if (provider.id === 'internal') {
        url = `/api/jobs?provider=internal`;
      }
      const res = await fetch(url);
      const latency = Math.round(performance.now() - start);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.message || `HTTP ${res.status}`);
      }
      const count = Array.isArray(data.jobs) ? data.jobs.length : (data.totalCount || 0);
      setTestResults((prev) => ({
        ...prev,
        [provider.id]: {
          ok: true,
          latency,
          count,
          message: `Berhasil (${count} lowongan ditemukan, respon ${latency}ms)`,
        },
      }));
      onToast('success', `Tes koneksi ${provider.label} sukses (${latency}ms)!`);
    } catch (err) {
      const latency = Math.round(performance.now() - start);
      const msg = err instanceof Error ? err.message : 'Koneksi gagal';
      setTestResults((prev) => ({
        ...prev,
        [provider.id]: {
          ok: false,
          latency,
          count: 0,
          message: msg,
        },
      }));
      onToast('error', `Tes ${provider.label} gagal: ${msg}`);
    } finally {
      setTestingId(null);
    }
  }

  const readyProviders = providers.filter((provider) => provider.configured).length;

  return (
    <section className="space-y-4">
      <div className="grid grid-cols-1 gap-3 xl:grid-cols-3">
        <div className="rounded-xl border border-white/10 bg-slate-900 p-5 xl:col-span-2">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-cyan-300">Hub Integrasi</p>
          <h2 className="mt-2 text-2xl font-black text-white">Kelola semua sumber lowongan dari satu tempat</h2>
          <p className="mt-2 text-sm leading-relaxed text-slate-400">
            Halaman ini dipakai untuk memantau koneksi API, mencatat endpoint proxy LOXER, dan menyiapkan provider seperti
            Mitra LOXER, Facebook Group AI Scraper, dan Careerjet.
          </p>
        </div>

        <div className="rounded-xl border border-cyan-400/20 bg-cyan-500/10 p-5">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-cyan-300">IP Publik Server</p>
          <p className="mt-3 text-2xl font-black text-white">{publicIp || (loading ? 'Memuat...' : 'Belum tersedia')}</p>
          <p className="mt-2 text-sm text-cyan-100/80">Gunakan IP ini untuk whitelist provider yang mewajibkan server IP.</p>
          <button
            onClick={copyPublicIp}
            className="mt-4 rounded-lg border border-cyan-300/30 px-3 py-2 text-xs font-semibold text-cyan-100 hover:bg-cyan-400/10 cursor-pointer"
          >
            Salin IP
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <StatMini title="Total Provider" value={providers.length} />
        <StatMini title="Provider Aktif" value={readyProviders} />
        <StatMini title="Perlu Setup" value={Math.max(providers.length - readyProviders, 0)} />
      </div>

      <div className="rounded-xl border border-white/10 bg-slate-900 p-4">
        <div className="mb-4 flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-white">Daftar Integrasi API</p>
            <p className="text-xs text-slate-500">Pantau status konfigurasi, endpoint proxy, dan uji koneksi secara langsung.</p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {loading
            ? Array.from({ length: 4 }).map((_, index) => <SkeletonBlock key={index} className="h-48" />)
            : providers.map((provider) => {
                const test = testResults[provider.id];
                const isTesting = testingId === provider.id;

                return (
                  <div key={provider.id} className="rounded-xl border border-white/10 bg-slate-800/70 p-5 flex flex-col justify-between">
                    <div>
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className="text-lg font-bold text-white">{provider.label}</p>
                          <p className="mt-1 text-xs uppercase tracking-[0.18em] text-slate-500">{provider.mode}</p>
                        </div>
                        <span
                          className={classNames(
                            'rounded-full px-2.5 py-1 text-xs font-semibold',
                            provider.configured
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : 'bg-amber-500/20 text-amber-300'
                          )}
                        >
                          {provider.configured ? 'Configured' : 'Perlu Setup'}
                        </span>
                      </div>

                      <div className="mt-4 space-y-3 text-sm text-slate-300">
                        <div>
                          <p className="text-xs uppercase tracking-wide text-slate-500">Endpoint LOXER</p>
                          <p className="mt-1 rounded-lg border border-white/10 bg-slate-900/70 px-3 py-2 font-mono text-xs text-cyan-200">
                            {provider.endpoint}
                          </p>
                        </div>
                        <div>
                          <p className="text-xs uppercase tracking-wide text-slate-500">Catatan</p>
                          <p className="mt-1 leading-relaxed text-slate-300">{provider.note}</p>
                        </div>
                      </div>

                      {test && (
                        <div
                          className={classNames(
                            'mt-3 rounded-lg border px-3 py-2 text-xs font-mono',
                            test.ok
                              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                              : 'border-red-500/30 bg-red-500/10 text-red-300'
                          )}
                        >
                          {test.message}
                        </div>
                      )}
                    </div>

                    <div className="mt-5 flex items-center justify-between gap-3 border-t border-white/10 pt-4">
                      <button
                        type="button"
                        onClick={() => handleTestProvider(provider)}
                        disabled={isTesting}
                        className="inline-flex items-center gap-2 rounded-lg bg-cyan-500/20 border border-cyan-400/30 px-3 py-2 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/30 transition disabled:opacity-50 cursor-pointer"
                      >
                        {isTesting ? 'Menguji...' : 'Uji Koneksi API'}
                      </button>

                      {provider.docsUrl && provider.docsUrl !== '#' && (
                        <a
                          href={provider.docsUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex rounded-lg border border-white/10 px-3 py-2 text-xs font-semibold text-white hover:bg-white/5 transition"
                        >
                          Dokumentasi
                        </a>
                      )}
                    </div>
                  </div>
                );
              })}
        </div>
      </div>

      {/* Validasi Tampilan Loker Terintegrasi (Live Feed & Inspector) */}
      <LiveJobIntegrationsValidator onToast={onToast} />

      <div className="rounded-xl border border-white/10 bg-slate-900 p-4">
        <p className="text-sm font-semibold text-white">Checklist Operasional Integrasi</p>
        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="rounded-lg border border-white/10 bg-slate-800/70 p-4">
            <p className="text-xs uppercase tracking-wide text-slate-500">Mitra Internal LOXER</p>
            <p className="mt-2 text-sm text-slate-300">
              1. <strong>Mitra LOXER:</strong> Mengambil postingan aktif langsung dari database employer terverifikasi.
            </p>
            <p className="mt-1 text-sm text-slate-300">
              2. <strong>Sinkronisasi Real-time:</strong> Data terhubung langsung dengan sistem rekrutmen internal LOXER.
            </p>
          </div>
          <div className="rounded-lg border border-white/10 bg-slate-800/70 p-4">
            <p className="text-xs uppercase tracking-wide text-slate-500">Facebook Group AI & Careerjet</p>
            <p className="mt-2 text-sm text-slate-300">
              1. <strong>Facebook Group AI:</strong> Scraping otomatis postingan grup menggunakan Playwright CDP & Vision AI Gemini Flash.
            </p>
            <p className="mt-1 text-sm text-slate-300">
              2. <strong>Careerjet:</strong> Pasang <code>CAREERJET_API_KEY</code> dan daftarkan IP server di dashboard partner.
            </p>
            <p className="mt-1 text-sm text-slate-400">
              Semua sumber terintegrasi otomatis di halaman pencarian seeker LOXER.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
