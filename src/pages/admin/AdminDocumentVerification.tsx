import { useCallback, useEffect, useState } from 'react';
import {
  ShieldCheck,
  Search,
  CheckCircle2,
  Clock,
  AlertTriangle,
  XCircle,
  Eye,
  Download,
  X,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  History,
  FileCheck,
  Sparkles,
  BadgeCheck,
  Camera,
} from 'lucide-react';
import { playTactileChime } from '../../lib/audioToneService';
import { downloadWatermarkedImage, getWatermarkPatternDataUrl } from '../../lib/watermarkService';
import { cropFaceFromDocumentImage } from '../../lib/imageCropService';

interface VerificationItem {
  id: string;
  applicant_user_id: string;
  document_type: string;
  original_filename: string;
  mime_type: string;
  file_size: number;
  version_number: number;
  verification_status: 'pending' | 'under_review' | 'approved' | 'rejected';
  uploaded_at: string;
  reviewed_at?: string;
  reviewed_by?: string;
  rejection_reason?: string;
  applicant_name?: string;
  applicant_email?: string;
  applicant_phone?: string;
  applicant_city?: string;
  applicant_photo?: string;
}

interface OverviewStats {
  total_applicants_with_docs: number;
  awaiting_review: number;
  approved_docs: number;
  rejected_docs: number;
}

interface HistoryItem {
  id: string;
  applicant_document_id: string;
  document_version_number: number;
  previous_status?: string;
  new_status: string;
  action: string;
  reason?: string;
  actor_user_id: string;
  actor_email?: string;
  created_at: string;
}

const DOCUMENT_CATEGORIES = [
  { id: '', label: 'Semua Kategori' },
  { id: 'cv', label: 'Curriculum Vitae (CV)' },
  { id: 'ktp', label: 'KTP / Identitas' },
  { id: 'photo', label: 'Pas Foto' },
  { id: 'diploma', label: 'Ijazah Terakhir' },
  { id: 'transcript', label: 'Transkrip Nilai' },
  { id: 'certificate', label: 'Sertifikat Keahlian' },
  { id: 'paklaring', label: 'Surat Pengalaman' },
  { id: 'portfolio', label: 'Portofolio' },
  { id: 'other', label: 'Lainnya' },
];

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
}

function formatDate(iso: string): string {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleDateString('id-ID', {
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

interface OcrResultData {
  confidence_score?: number | string;
  nik?: string;
  nama?: string;
  name_match?: boolean;
  tempat_tanggal_lahir?: string;
  alamat?: string;
  rt_rw?: string;
  kel_desa?: string;
  kecamatan?: string;
  ai_analysis?: string;
  photo_box?: number[] | [number, number, number, number] | null;
  photo_url?: string;
  [key: string]: unknown;
}

export default function AdminDocumentVerification() {
  const [loading, setLoading] = useState(true);
  const [queue, setQueue] = useState<VerificationItem[]>([]);
  const [overview, setOverview] = useState<OverviewStats>({
    total_applicants_with_docs: 0,
    awaiting_review: 0,
    approved_docs: 0,
    rejected_docs: 0,
  });
  const [totalCount, setTotalCount] = useState(0);

  // Filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [page, setPage] = useState(1);
  const limit = 15;

  // Review Modal State
  const [selectedDoc, setSelectedDoc] = useState<VerificationItem | null>(null);
  const [docHistory, setDocHistory] = useState<HistoryItem[]>([]);
  const [modalLoading, setModalLoading] = useState(false);
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);

  // Action states
  const [correctionReason, setCorrectionReason] = useState('');
  const [showCorrectionInput, setShowCorrectionInput] = useState(false);
  const [submittingAction, setSubmittingAction] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // AI OCR states
  const [isOcrLoading, setIsOcrLoading] = useState(false);
  const [ocrData, setOcrData] = useState<OcrResultData | null>(null);
  const [isSyncingProfile, setIsSyncingProfile] = useState(false);
  const [isWatermarking, setIsWatermarking] = useState(false);

  function getActiveAdminToken(): string {
    const simKeys = localStorage.getItem('loxer_sim_active_role');
    const tokenKey = simKeys ? `loxer_token_${simKeys}` : 'loxer_token';
    return (
      localStorage.getItem(tokenKey) ||
      localStorage.getItem('loxer_token') ||
      localStorage.getItem('admin_token') ||
      ''
    );
  }

  const loadQueue = useCallback(async () => {
    setLoading(true);
    try {
      const token = getActiveAdminToken();
      const params = new URLSearchParams({
        search,
        status: statusFilter,
        category: categoryFilter,
        page: String(page),
        limit: String(limit),
      });

      const res = await fetch(`/api/admin/document-verifications?${params.toString()}`, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.ok && json.data) {
        setQueue(json.data.queue || []);
        if (json.data.overview) {
          setOverview(json.data.overview);
        }
        setTotalCount(json.data.total_count || 0);
      }
    } catch (err) {
      console.error('Gagal memuat antrean verifikasi dokumen:', err);
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, categoryFilter, page, limit]);

  useEffect(() => {
    loadQueue();
  }, [loadQueue]);

  async function openReviewModal(item: VerificationItem) {
    setSelectedDoc(item);
    setModalLoading(true);
    setPreviewBlobUrl(null);
    setShowCorrectionInput(false);
    setCorrectionReason('');
    setActionError(null);
    setActionSuccess(null);
    setOcrData(null);

    const token = getActiveAdminToken();

    try {
      // 1. Fetch Detail & History
      const detailPromise = fetch(`/api/admin/document-verifications/${item.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      }).then((r) => r.json());

      // 2. Fetch File Blob for Secure Preview
      const contentPromise = fetch(`/api/admin/document-verifications/${item.id}/content`, {
        headers: { Authorization: `Bearer ${token}` },
      }).then((r) => {
        if (!r.ok) throw new Error('Gagal mengambil file berkas');
        return r.blob();
      });

      const [detailRes, blob] = await Promise.all([detailPromise, contentPromise]);

      if (detailRes.ok && detailRes.data) {
        setDocHistory(detailRes.data.history || []);
      }

      if (blob) {
        const url = URL.createObjectURL(blob);
        setPreviewBlobUrl(url);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gagal memuat pratinjau berkas.';
      setActionError(msg);
    } finally {
      setModalLoading(false);
    }
  }

  function closeReviewModal() {
    if (previewBlobUrl) {
      URL.revokeObjectURL(previewBlobUrl);
    }
    setSelectedDoc(null);
    setPreviewBlobUrl(null);
    setDocHistory([]);
    setOcrData(null);
    setIsOcrLoading(false);
  }

  async function handleRunAiOcr() {
    if (!selectedDoc) return;
    setIsOcrLoading(true);
    setActionError(null);
    try {
      const token = getActiveAdminToken();
      const res = await fetch(`/api/admin/document-verifications/${selectedDoc.id}/ocr`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.message || 'Gagal mengekstraksi data via AI OCR');
      }
      setOcrData(json.data);
      playTactileChime();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gagal ekstraksi AI OCR.';
      setActionError(msg);
    } finally {
      setIsOcrLoading(false);
    }
  }

  async function handleSyncOcrProfile() {
    if (!selectedDoc || !ocrData) return;
    setIsSyncingProfile(true);
    setActionError(null);
    try {
      const token = getActiveAdminToken();
      const res = await fetch(`/api/admin/document-verifications/${selectedDoc.id}/sync-profile`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ ocr_data: ocrData }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.message || 'Gagal menyinkronkan profil');
      }
      playTactileChime();
      setActionSuccess('Data e-KTP berhasil disinkronkan ke profil pelamar!');
      setTimeout(() => setActionSuccess(null), 3500);
      loadQueue();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gagal sinkronisasi data ke profil pelamar.';
      setActionError(msg);
    } finally {
      setIsSyncingProfile(false);
    }
  }

  async function handleAdminCropAndSetAvatar() {
    if (!previewBlobUrl || !selectedDoc || !ocrData) return;
    setIsSyncingProfile(true);
    setActionError(null);
    try {
      const box = (ocrData.photo_box as number[]) || [220, 680, 800, 970];
      const avatarDataUrl = await cropFaceFromDocumentImage(previewBlobUrl, box);
      const token = getActiveAdminToken();
      const res = await fetch(`/api/admin/document-verifications/${selectedDoc.id}/sync-profile`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          ocr_data: {
            ...ocrData,
            photo_url: avatarDataUrl,
          },
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.message || 'Gagal menyinkronkan foto profil');
      }
      setOcrData((prev) => (prev ? { ...prev, photo_url: avatarDataUrl } : null));
      playTactileChime();
      setActionSuccess('Foto wajah KTP berhasil dipotong rapi dan dijadikan avatar pelamar!');
      setTimeout(() => setActionSuccess(null), 3500);
      loadQueue();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gagal memotong foto KTP.';
      setActionError(msg);
    } finally {
      setIsSyncingProfile(false);
    }
  }

  async function handleDownloadWatermarked() {
    if (!previewBlobUrl || !selectedDoc) return;
    setIsWatermarking(true);
    try {
      await downloadWatermarkedImage({
        imageUrl: previewBlobUrl,
        originalFilename: selectedDoc.original_filename,
        applicantName: selectedDoc.applicant_name || (ocrData?.nama as string) || 'PELAMAR LOXER',
        verificationCode: selectedDoc.id.slice(0, 8),
      });
      playTactileChime();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gagal memproses watermark berkas.';
      setActionError(msg);
    } finally {
      setIsWatermarking(false);
    }
  }

  async function handleApprove() {
    if (!selectedDoc) return;
    if (!window.confirm(`Setujui dokumen "${selectedDoc.original_filename}" untuk pelamar ${selectedDoc.applicant_name || selectedDoc.applicant_email}?`)) {
      return;
    }

    setSubmittingAction(true);
    setActionError(null);

    try {
      const token = getActiveAdminToken();
      const res = await fetch(`/api/admin/document-verifications/${selectedDoc.id}/approve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          expected_version: selectedDoc.version_number,
        }),
      });

      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.message || 'Gagal menyetujui dokumen.');
      }

      setActionSuccess('Dokumen berhasil disetujui resmi!');
      setTimeout(() => {
        closeReviewModal();
        loadQueue();
      }, 1200);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Terjadi kesalahan saat menyetujui dokumen.';
      setActionError(msg);
    } finally {
      setSubmittingAction(false);
    }
  }

  async function handleRequestCorrection() {
    if (!selectedDoc) return;
    if (!correctionReason.trim()) {
      setActionError('Alasan permintaan perbaikan wajib diisi agar pelamar memahami koreksi.');
      return;
    }

    setSubmittingAction(true);
    setActionError(null);

    try {
      const token = getActiveAdminToken();
      const res = await fetch(`/api/admin/document-verifications/${selectedDoc.id}/request-correction`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          reason: correctionReason.trim(),
          expected_version: selectedDoc.version_number,
        }),
      });

      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.message || 'Gagal mengirim permintaan perbaikan.');
      }

      setActionSuccess('Permintaan perbaikan berhasil dikirim ke pelamar.');
      setTimeout(() => {
        closeReviewModal();
        loadQueue();
      }, 1200);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Terjadi kesalahan saat meminta perbaikan.';
      setActionError(msg);
    } finally {
      setSubmittingAction(false);
    }
  }

  const totalPages = Math.ceil(totalCount / limit) || 1;

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white flex items-center gap-2">
            <ShieldCheck className="w-6 h-6 text-sky-500" />
            Pusat Verifikasi Dokumen Pelamar
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Validasi berkas identitas, ijazah, CV, dan sertifikasi pelamar LOXER secara aman (Private Storage VPS).
          </p>
        </div>

        <button
          onClick={loadQueue}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-sky-500/10 text-sky-600 dark:text-sky-400 text-xs font-bold hover:bg-sky-500/20 transition self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Segarkan Data
        </button>
      </div>

      {/* Overview Stat Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="p-4 rounded-2xl border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 shadow-sm">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Pelamar Berkas
          </span>
          <p className="text-2xl font-black text-slate-900 dark:text-white mt-1">
            {overview.total_applicants_with_docs}
          </p>
          <span className="text-[10px] text-slate-400">Total pelamar dengan dokumen</span>
        </div>

        <div className="p-4 rounded-2xl border border-amber-500/30 bg-amber-50/30 dark:bg-amber-950/20 shadow-sm">
          <span className="text-[10px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400">
            Menunggu Verifikasi
          </span>
          <p className="text-2xl font-black text-amber-700 dark:text-amber-300 mt-1">
            {overview.awaiting_review}
          </p>
          <span className="text-[10px] text-amber-600/80 dark:text-amber-400/80">Antrean review aktif</span>
        </div>

        <div className="p-4 rounded-2xl border border-emerald-500/30 bg-emerald-50/30 dark:bg-emerald-950/20 shadow-sm">
          <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
            Dokumen Disetujui
          </span>
          <p className="text-2xl font-black text-emerald-700 dark:text-emerald-300 mt-1">
            {overview.approved_docs}
          </p>
          <span className="text-[10px] text-emerald-600/80 dark:text-emerald-400/80">Telah diverifikasi resmi</span>
        </div>

        <div className="p-4 rounded-2xl border border-red-500/30 bg-red-50/30 dark:bg-red-950/20 shadow-sm">
          <span className="text-[10px] font-bold uppercase tracking-wider text-red-700 dark:text-red-400">
            Perlu Perbaikan
          </span>
          <p className="text-2xl font-black text-red-700 dark:text-red-300 mt-1">
            {overview.rejected_docs}
          </p>
          <span className="text-[10px] text-red-600/80 dark:text-red-400/80">Menunggu unggah ulang</span>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="p-4 rounded-2xl border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 shadow-sm space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {/* Search */}
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="Cari nama, email, hp pelamar..."
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              className="w-full pl-9 pr-3 py-2 rounded-xl text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-white/10 focus:outline-none focus:border-sky-500"
            />
          </div>

          {/* Status Filter */}
          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 rounded-xl text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-white/10 focus:outline-none focus:border-sky-500 text-slate-700 dark:text-slate-300"
          >
            <option value="">Semua Status Antrean</option>
            <option value="pending">Menunggu Verifikasi (Pending)</option>
            <option value="approved">Disetujui (Approved)</option>
            <option value="rejected">Perlu Perbaikan (Rejected)</option>
          </select>

          {/* Category Filter */}
          <select
            value={categoryFilter}
            onChange={(e) => {
              setCategoryFilter(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 rounded-xl text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-white/10 focus:outline-none focus:border-sky-500 text-slate-700 dark:text-slate-300"
          >
            {DOCUMENT_CATEGORIES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Queue Table */}
      <div className="rounded-2xl border border-slate-200 dark:border-white/10 bg-white dark:bg-slate-900 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-100 dark:border-white/5 bg-slate-50/60 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400 uppercase text-[10px] tracking-wider font-extrabold">
                <th className="p-3.5">Pelamar</th>
                <th className="p-3.5">Dokumen</th>
                <th className="p-3.5">Ukuran / Versi</th>
                <th className="p-3.5">Waktu Unggah</th>
                <th className="p-3.5">Status</th>
                <th className="p-3.5 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-white/5">
              {loading ? (
                <tr>
                  <td colSpan={6} className="p-8 text-center text-slate-400">
                    <RefreshCw className="w-5 h-5 animate-spin mx-auto mb-2 text-sky-500" />
                    Memuat antrean dokumen...
                  </td>
                </tr>
              ) : queue.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-8 text-center text-slate-400">
                    Tidak ada berkas yang cocok dengan filter.
                  </td>
                </tr>
              ) : (
                queue.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/30 transition">
                    {/* Applicant */}
                    <td className="p-3.5">
                      <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-full bg-sky-500/10 text-sky-600 dark:text-sky-300 font-extrabold flex items-center justify-center shrink-0 overflow-hidden">
                          {item.applicant_photo ? (
                            <img src={item.applicant_photo} alt="" className="w-full h-full object-cover" />
                          ) : (
                            item.applicant_name?.[0]?.toUpperCase() || 'P'
                          )}
                        </div>
                        <div>
                          <p className="font-bold text-slate-900 dark:text-white">
                            {item.applicant_name || 'Pelamar Tanpa Nama'}
                          </p>
                          <p className="text-[10px] text-slate-500 truncate max-w-[180px]">
                            {item.applicant_email} {item.applicant_city ? `· ${item.applicant_city}` : ''}
                          </p>
                        </div>
                      </div>
                    </td>

                    {/* Document */}
                    <td className="p-3.5">
                      <span className="font-bold text-slate-800 dark:text-slate-200">
                        {DOCUMENT_CATEGORIES.find((c) => c.id === item.document_type)?.label || item.document_type}
                      </span>
                      <p className="text-[10px] text-slate-500 truncate max-w-[200px]">
                        {item.original_filename}
                      </p>
                    </td>

                    {/* Size & Version */}
                    <td className="p-3.5">
                      <span className="font-mono text-slate-700 dark:text-slate-300">
                        {formatBytes(item.file_size)}
                      </span>
                      <span className="ml-1.5 px-1.5 py-0.5 rounded text-[9px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
                        v{item.version_number}
                      </span>
                    </td>

                    {/* Uploaded */}
                    <td className="p-3.5 text-slate-500 text-[11px]">
                      {formatDate(item.uploaded_at)}
                    </td>

                    {/* Status */}
                    <td className="p-3.5">
                      {item.verification_status === 'approved' && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                          <CheckCircle2 className="w-3 h-3 text-emerald-500" /> Disetujui
                        </span>
                      )}
                      {item.verification_status === 'pending' && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                          <Clock className="w-3 h-3 text-amber-500" /> Menunggu Review
                        </span>
                      )}
                      {item.verification_status === 'rejected' && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-red-500/15 text-red-700 dark:text-red-300 border border-red-500/30" title={item.rejection_reason || ''}>
                          <XCircle className="w-3 h-3 text-red-500" /> Perlu Perbaikan
                        </span>
                      )}
                    </td>

                    {/* Actions */}
                    <td className="p-3.5 text-right">
                      <button
                        onClick={() => openReviewModal(item)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-sky-500 text-slate-950 font-bold hover:brightness-110 active:scale-95 transition shadow-sm"
                      >
                        <Eye className="w-3 h-3" />
                        Tinjau
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="p-4 border-t border-slate-100 dark:border-white/5 flex items-center justify-between text-xs text-slate-500">
            <span>
              Menampilkan {queue.length} dari {totalCount} berkas
            </span>
            <div className="flex items-center gap-1.5">
              <button
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="p-1.5 rounded-lg border border-slate-200 dark:border-white/10 disabled:opacity-40"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="px-2 font-bold text-slate-800 dark:text-slate-200">
                {page} / {totalPages}
              </span>
              <button
                disabled={page >= totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="p-1.5 rounded-lg border border-slate-200 dark:border-white/10 disabled:opacity-40"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Review Modal */}
      {selectedDoc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-slate-950/85 backdrop-blur-sm animate-fade-in">
          <div className="relative w-full max-w-4xl max-h-[92vh] flex flex-col rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-white/10 shadow-2xl overflow-hidden">
            {/* Modal Header */}
            <div className="flex items-center justify-between p-4 border-b border-slate-100 dark:border-white/10 bg-slate-50/50 dark:bg-slate-950/50">
              <div className="flex items-center gap-2 truncate">
                <FileCheck className="w-5 h-5 text-sky-500 shrink-0" />
                <div className="truncate">
                  <h3 className="font-extrabold text-sm text-slate-900 dark:text-white truncate">
                    Tinjauan Berkas: {DOCUMENT_CATEGORIES.find((c) => c.id === selectedDoc.document_type)?.label || selectedDoc.document_type}
                  </h3>
                  <p className="text-[10px] text-slate-500">
                    Pelamar: {selectedDoc.applicant_name} ({selectedDoc.applicant_email}) · Versi {selectedDoc.version_number}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleRunAiOcr}
                  disabled={isOcrLoading || modalLoading}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gradient-to-r from-sky-500 to-indigo-500 text-white text-xs font-bold shadow hover:brightness-110 active:scale-95 transition disabled:opacity-50 cursor-pointer"
                  title="Ekstrak data teks & NIK otomatis dengan AI Vision"
                >
                  <Sparkles className={`w-3.5 h-3.5 ${isOcrLoading ? 'animate-spin' : ''}`} />
                  <span>{isOcrLoading ? 'Membaca...' : 'Audit AI OCR'}</span>
                </button>

                {previewBlobUrl && !selectedDoc.mime_type.includes('pdf') && (
                  <button
                    type="button"
                    onClick={handleDownloadWatermarked}
                    disabled={isWatermarking}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-sky-500/10 text-sky-600 dark:text-sky-400 hover:bg-sky-500/20 text-xs font-bold transition border border-sky-500/30 cursor-pointer"
                    title="Unduh salinan resmi dengan cap watermark proteksi LOXER"
                  >
                    <ShieldCheck className="w-3.5 h-3.5 text-sky-500" />
                    <span>{isWatermarking ? 'Mengekspor...' : 'Unduh Ber-Watermark'}</span>
                  </button>
                )}

                {previewBlobUrl && (
                  <a
                    href={previewBlobUrl}
                    download={selectedDoc.original_filename}
                    className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:text-sky-500 transition"
                    title="Unduh Berkas Asli"
                  >
                    <Download className="w-4 h-4" />
                  </a>
                )}
                <button
                  onClick={closeReviewModal}
                  className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-400 hover:text-slate-700 dark:hover:text-white transition"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Modal Body: Split view Preview & Details */}
            <div className="flex-1 overflow-auto p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Left Column: Preview */}
              <div className="flex flex-col items-center justify-center p-2 rounded-2xl bg-slate-100/60 dark:bg-slate-950/60 border border-slate-200/80 dark:border-white/5 min-h-[380px] overflow-hidden">
                {modalLoading ? (
                  <div className="flex flex-col items-center gap-3">
                    <div className="w-8 h-8 border-3 border-sky-500/20 border-t-sky-500 rounded-full animate-spin" />
                    <p className="text-xs text-slate-500">Memuat berkas dari VPS private storage...</p>
                  </div>
                ) : previewBlobUrl ? (
                  selectedDoc.mime_type === 'application/pdf' ? (
                    <iframe
                      src={previewBlobUrl}
                      className="w-full h-[52vh] rounded-xl border border-slate-200 dark:border-white/10"
                      title={selectedDoc.original_filename}
                    />
                  ) : (
                    <div className="relative overflow-hidden rounded-xl shadow-md max-h-[52vh] flex items-center justify-center bg-slate-950">
                      <img
                        src={previewBlobUrl}
                        alt={selectedDoc.original_filename}
                        className="max-h-[52vh] w-auto object-contain rounded-xl"
                      />
                      {/* Security Watermark Overlay */}
                      <div
                        className="absolute inset-0 pointer-events-none opacity-45 mix-blend-overlay"
                        style={{
                          backgroundImage: `url("${getWatermarkPatternDataUrl()}")`,
                          backgroundRepeat: 'repeat',
                        }}
                      />
                    </div>
                  )
                ) : (
                  <div className="text-center p-6 text-slate-500 text-xs">
                    Pratinjau tidak dapat dimuat. Gunakan tombol download di atas.
                  </div>
                )}
              </div>

              {/* Right Column: Info, Audit History & Actions */}
              <div className="flex flex-col justify-between space-y-4">
                <div className="space-y-4 overflow-y-auto max-h-[46vh] pr-1">
                  {/* AI OCR Live Card */}
                  {ocrData && (
                    <div className="p-3.5 rounded-2xl border border-sky-400/30 bg-sky-500/5 dark:bg-sky-950/20 space-y-2 text-xs animate-fade-in">
                      <div className="flex items-center justify-between border-b border-sky-500/20 pb-1.5">
                        <span className="font-bold text-sky-600 dark:text-sky-300 flex items-center gap-1.5">
                          <Sparkles className="w-3.5 h-3.5 text-sky-500" />
                          Hasil Audit AI OCR (Gemini 3.8 Flash High)
                        </span>
                        <div className="flex items-center gap-1.5">
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-sky-500/20 text-sky-600 dark:text-sky-300">
                            Skor {ocrData.confidence_score}%
                          </span>
                          {!selectedDoc.mime_type.includes('pdf') && (
                            <button
                              type="button"
                              onClick={handleAdminCropAndSetAvatar}
                              disabled={isSyncingProfile}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 text-sky-600 dark:text-sky-300 font-bold text-[10px] border border-sky-500/30 active:scale-95 transition disabled:opacity-50 cursor-pointer shadow-sm"
                              title="Potong pas foto KTP dan simpan sebagai avatar profil pelamar"
                            >
                              <Camera className="w-3 h-3 text-sky-500" />
                              <span>Pas Foto</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={handleSyncOcrProfile}
                            disabled={isSyncingProfile}
                            className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white font-bold text-[10px] active:scale-95 transition disabled:opacity-50 cursor-pointer shadow-sm"
                            title="Terapkan nama & domisili KTP ke profil pelamar ini"
                          >
                            <BadgeCheck className="w-3 h-3" />
                            <span>{isSyncingProfile ? 'Sinkron...' : 'Terapkan ke Profil'}</span>
                          </button>
                        </div>
                      </div>
                      {ocrData.nik && (
                        <div className="flex justify-between items-center bg-white dark:bg-slate-900 px-2.5 py-1 rounded-lg border border-sky-500/10">
                          <span className="text-slate-500 font-medium">Nomor NIK:</span>
                          <span className="font-mono font-bold text-sky-600 dark:text-sky-400">{ocrData.nik}</span>
                        </div>
                      )}
                      {ocrData.nama && (
                        <div className="flex justify-between items-center bg-white dark:bg-slate-900 px-2.5 py-1 rounded-lg border border-sky-500/10">
                          <span className="text-slate-500 font-medium">Nama di Dokumen:</span>
                          <span className="font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1">
                            {ocrData.nama}
                            {ocrData.name_match && (
                              <span title="Nama Sesuai Profil Pelamar">
                                <BadgeCheck className="w-3.5 h-3.5 text-emerald-500" />
                              </span>
                            )}
                          </span>
                        </div>
                      )}
                      {ocrData.tempat_tanggal_lahir && (
                        <div className="flex justify-between items-center text-[11px] text-slate-600 dark:text-slate-400">
                          <span>TTL:</span>
                          <span>{ocrData.tempat_tanggal_lahir}</span>
                        </div>
                      )}
                      {ocrData.alamat && (
                        <div className="text-[11px] text-slate-600 dark:text-slate-400">
                          <span className="text-slate-500">Alamat:</span> {String(ocrData.alamat)} (RT/RW: {String(ocrData.rt_rw || '-')}, Kel: {String(ocrData.kel_desa || '-')}, Kec: {String(ocrData.kecamatan || '-')})
                        </div>
                      )}
                      {ocrData.ai_analysis && (
                        <p className="text-[11px] italic text-sky-700/80 dark:text-sky-300/80 pt-1 border-t border-sky-500/10">
                          "{ocrData.ai_analysis}"
                        </p>
                      )}
                    </div>
                  )}

                  {/* Status Banner */}
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-white/5 space-y-1 text-xs">
                    <div className="flex justify-between items-center">
                      <span className="text-slate-500">Nama File Asli:</span>
                      <span className="font-semibold text-slate-800 dark:text-slate-200 truncate max-w-[200px]">
                        {selectedDoc.original_filename}
                      </span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-slate-500">Ukuran Berkas:</span>
                      <span className="font-mono text-slate-800 dark:text-slate-200">{formatBytes(selectedDoc.file_size)}</span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-slate-500">Waktu Pengunggahan:</span>
                      <span>{formatDate(selectedDoc.uploaded_at)}</span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-slate-500">Status Saat Ini:</span>
                      <span className="font-bold uppercase tracking-wider">{selectedDoc.verification_status}</span>
                    </div>
                  </div>

                  {/* Rejection reason notice if rejected */}
                  {selectedDoc.rejection_reason && (
                    <div className="p-3 rounded-xl border border-red-500/40 bg-red-50 dark:bg-red-950/30 text-xs text-red-600 dark:text-red-400">
                      <span className="font-bold flex items-center gap-1 mb-1">
                        <AlertTriangle className="w-3.5 h-3.5" /> Catatan Perbaikan Sebelumnya:
                      </span>
                      <p className="italic">"{selectedDoc.rejection_reason}"</p>
                    </div>
                  )}

                  {/* Verification Audit History */}
                  <div className="space-y-2">
                    <h5 className="font-bold text-xs text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                      <History className="w-3.5 h-3.5 text-sky-500" />
                      Riwayat Pemeriksaan & Audit
                    </h5>
                    <div className="space-y-2 max-h-36 overflow-y-auto">
                      {docHistory.length === 0 ? (
                        <p className="text-[11px] text-slate-400 italic">Belum ada riwayat review.</p>
                      ) : (
                        docHistory.map((h) => (
                          <div
                            key={h.id}
                            className="p-2.5 rounded-xl border border-slate-200/60 dark:border-white/5 bg-slate-50/50 dark:bg-slate-800/40 text-[11px]"
                          >
                            <div className="flex items-center justify-between font-semibold">
                              <span className="text-sky-600 dark:text-sky-400 uppercase tracking-wider text-[9px]">
                                {h.action} (v{h.document_version_number})
                              </span>
                              <span className="text-slate-400 text-[10px]">{formatDate(h.created_at)}</span>
                            </div>
                            <p className="text-slate-600 dark:text-slate-300 mt-0.5">{h.reason}</p>
                            {h.actor_email && (
                              <p className="text-[9px] text-slate-400 mt-0.5">Oleh: {h.actor_email}</p>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>

                {/* Bottom Actions Area */}
                <div className="pt-3 border-t border-slate-200/80 dark:border-white/10 space-y-3">
                  {actionError && (
                    <div className="p-2.5 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-500/30 text-xs text-red-600 dark:text-red-400">
                      {actionError}
                    </div>
                  )}
                  {actionSuccess && (
                    <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-500/30 text-xs text-emerald-600 dark:text-emerald-400">
                      {actionSuccess}
                    </div>
                  )}

                  {showCorrectionInput ? (
                    <div className="space-y-2.5 p-3 rounded-2xl bg-amber-50/60 dark:bg-amber-950/20 border border-amber-500/30">
                      <label className="block text-xs font-bold text-amber-800 dark:text-amber-300">
                        Alasan Permintaan Perbaikan (Wajib Diisi):
                      </label>
                      <textarea
                        rows={3}
                        value={correctionReason}
                        onChange={(e) => setCorrectionReason(e.target.value)}
                        placeholder="Contoh: KTP terpotong dan tanggal lahir tidak terbaca. Harap unggah foto scan e-KTP utuh..."
                        className="w-full p-2.5 rounded-xl text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-white/10 focus:outline-none focus:border-amber-500 text-slate-800 dark:text-slate-200 resize-none"
                      />
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={submittingAction}
                          onClick={handleRequestCorrection}
                          className="flex-1 py-2 px-3 rounded-xl bg-amber-500 text-slate-950 text-xs font-bold hover:brightness-105 active:scale-95 transition disabled:opacity-50"
                        >
                          {submittingAction ? 'Mengirim...' : 'Kirim Perbaikan ke Pelamar'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowCorrectionInput(false)}
                          className="py-2 px-3 rounded-xl border border-slate-200 dark:border-white/10 text-xs text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          Batal
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setShowCorrectionInput(true)}
                        className="flex-1 py-2.5 px-3 rounded-xl border border-red-500/40 text-red-600 dark:text-red-400 text-xs font-bold hover:bg-red-50 dark:hover:bg-red-500/10 active:scale-95 transition"
                      >
                        Minta Perbaikan
                      </button>
                      <button
                        type="button"
                        disabled={submittingAction}
                        onClick={handleApprove}
                        className="flex-1 py-2.5 px-3 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 text-slate-950 text-xs font-extrabold hover:brightness-105 active:scale-95 transition shadow-sm disabled:opacity-50"
                      >
                        {submittingAction ? 'Memproses...' : 'Setujui Dokumen'}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
