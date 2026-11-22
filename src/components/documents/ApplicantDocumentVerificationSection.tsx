import { useEffect, useState, useRef, useCallback } from 'react';
import {
  FileText,
  UploadCloud,
  CheckCircle2,
  Clock,
  AlertTriangle,
  XCircle,
  Eye,
  Trash2,
  RefreshCw,
  ShieldCheck,
  ShieldAlert,
  Download,
  X,
  FileCheck,
  Info,
  Sparkles,
  BadgeCheck,
  Camera,
} from 'lucide-react';
import { playVerificationSuccessChime, playTactileChime } from '../../lib/audioToneService';
import { downloadWatermarkedImage, getWatermarkPatternDataUrl } from '../../lib/watermarkService';
import { cropFaceFromDocumentImage } from '../../lib/imageCropService';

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

interface DocumentItem {
  id: string;
  document_type: string;
  original_filename: string;
  mime_type: string;
  file_size: number;
  version_number: number;
  verification_status: 'pending' | 'under_review' | 'approved' | 'rejected';
  uploaded_at: string;
  reviewed_at?: string;
  rejection_reason?: string;
}

interface RequirementItem {
  id: string;
  document_type: string;
  title: string;
  description: string;
  is_required: number;
  allowed_file_types: string;
  maximum_file_size: number;
}

interface VerificationSummary {
  total_required: number;
  required_uploaded: number;
  required_approved: number;
  total_uploaded: number;
  awaiting_review: number;
  approved_count: number;
  rejected_count: number;
  overall_status: 'incomplete' | 'pending_review' | 'needs_correction' | 'fully_verified';
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`;
}

function formatDate(iso: string): string {
  if (!iso) return '-';
  try {
    const d = new Date(iso);
    return d.toLocaleDateString('id-ID', {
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

export default function ApplicantDocumentVerificationSection() {
  const [loading, setLoading] = useState(true);
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [requirements, setRequirements] = useState<RequirementItem[]>([]);
  const [summary, setSummary] = useState<VerificationSummary | null>(null);
  const [uploadingType, setUploadingType] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Preview Modal State
  const [previewDoc, setPreviewDoc] = useState<DocumentItem | null>(null);
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [ocrData, setOcrData] = useState<OcrResultData | null>(null);
  const [isOcrLoading, setIsOcrLoading] = useState(false);
  const [isSyncingProfile, setIsSyncingProfile] = useState(false);
  const [isWatermarking, setIsWatermarking] = useState(false);

  const fileInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const prevApprovedCountRef = useRef<number>(-1);
  const prevOverallStatusRef = useRef<string>('');

  function getActiveToken(): string {
    const simKeys = localStorage.getItem('loxer_sim_active_role');
    const tokenKey = simKeys ? `loxer_token_${simKeys}` : 'loxer_token';
    return localStorage.getItem(tokenKey) || localStorage.getItem('loxer_token') || '';
  }

  const loadDocuments = useCallback(async (isPolling = false) => {
    if (!isPolling) setLoading(true);
    setErrorMsg(null);
    try {
      const token = getActiveToken();
      const res = await fetch('/api/me/documents', {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const json = await res.json();
      if (json.ok && json.data) {
        const newSummary: VerificationSummary | null = json.data.summary || null;
        const newDocs: DocumentItem[] = json.data.documents || [];

        // Real-time audio chime trigger when document approved
        if (newSummary && prevApprovedCountRef.current !== -1) {
          const approvedIncreased = newSummary.approved_count > prevApprovedCountRef.current;
          const statusBecameVerified =
            newSummary.overall_status === 'fully_verified' &&
            prevOverallStatusRef.current !== 'fully_verified';

          if (approvedIncreased || statusBecameVerified) {
            playVerificationSuccessChime();
            setSuccessMsg(
              statusBecameVerified
                ? '🎉 Selamat! Seluruh berkas Anda telah resmi terverifikasi tim LOXER.'
                : '✨ Berkas dokumen Anda telah disetujui resmi oleh admin verifikasi.'
            );
          }
        }

        if (newSummary) {
          prevApprovedCountRef.current = newSummary.approved_count;
          prevOverallStatusRef.current = newSummary.overall_status;
        }

        setDocuments(newDocs);
        setRequirements(json.data.requirements || []);
        setSummary(newSummary);
      }
    } catch (err: unknown) {
      if (!isPolling) {
        console.warn('Gagal memuat dokumen pelamar:', err);
        setErrorMsg('Gagal memuat daftar dokumen verifikasi.');
      }
    } finally {
      if (!isPolling) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDocuments();
  }, [loadDocuments]);

  // Real-time background polling when documents are awaiting review
  useEffect(() => {
    const hasAwaitingReview = documents.some((d) =>
      ['pending', 'under_review'].includes(d.verification_status)
    );
    if (!hasAwaitingReview) return;

    const timer = setInterval(() => {
      loadDocuments(true);
    }, 12000);

    return () => clearInterval(timer);
  }, [documents, loadDocuments]);

  async function handleFileSelect(reqItem: RequirementItem, file: File) {
    if (!file) return;

    if (file.size > reqItem.maximum_file_size) {
      const mb = (reqItem.maximum_file_size / (1024 * 1024)).toFixed(0);
      setErrorMsg(`Ukuran file "${file.name}" melebihi batas maksimal ${mb} MB.`);
      return;
    }

    const ext = file.name.split('.').pop()?.toLowerCase();
    const allowedExts = reqItem.allowed_file_types.split(',').map((e) => e.trim().toLowerCase());
    if (ext && !allowedExts.includes(ext)) {
      setErrorMsg(`Format berkas .${ext} tidak diizinkan. Harap unggah: ${reqItem.allowed_file_types}`);
      return;
    }

    setUploadingType(reqItem.document_type);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const reader = new FileReader();
      const base64Promise = new Promise<string>((resolve, reject) => {
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = (e) => reject(e);
      });
      reader.readAsDataURL(file);
      const base64Data = await base64Promise;

      const token = getActiveToken();
      const res = await fetch('/api/me/documents', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          document_type: reqItem.document_type,
          file_name: file.name,
          mime_type: file.type || (ext === 'pdf' ? 'application/pdf' : 'image/jpeg'),
          base64: base64Data,
        }),
      });

      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.message || 'Gagal mengunggah berkas.');
      }

      setSuccessMsg(`Dokumen ${reqItem.title} berhasil diunggah dan masuk antrean verifikasi!`);
      setTimeout(() => setSuccessMsg(null), 4000);
      await loadDocuments();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Terjadi kesalahan saat mengunggah berkas.';
      setErrorMsg(msg);
    } finally {
      setUploadingType(null);
    }
  }

  async function handleDelete(docId: string, title: string) {
    if (!window.confirm(`Yakin ingin menghapus dokumen "${title}"? Status verifikasi dokumen ini akan direset.`)) {
      return;
    }

    try {
      const token = getActiveToken();
      const res = await fetch(`/api/me/documents/${docId}`, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      if (!res.ok) {
        const json = await res.json();
        throw new Error(json.message || 'Gagal menghapus dokumen');
      }

      setSuccessMsg(`Dokumen ${title} berhasil dihapus.`);
      setTimeout(() => setSuccessMsg(null), 3000);
      await loadDocuments();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gagal menghapus dokumen.';
      setErrorMsg(msg);
    }
  }

  async function handleOpenPreview(doc: DocumentItem) {
    setPreviewDoc(doc);
    setPreviewLoading(true);
    setPreviewBlobUrl(null);

    try {
      const token = getActiveToken();
      const res = await fetch(`/api/me/documents/${doc.id}/content`, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      if (!res.ok) throw new Error('Gagal mengambil berkas dari server');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      setPreviewBlobUrl(url);
    } catch (err: unknown) {
      console.error('Preview error:', err);
      setErrorMsg('Gagal memuat pratinjau dokumen.');
    } finally {
      setPreviewLoading(false);
    }
  }

  function handleClosePreview() {
    if (previewBlobUrl) {
      URL.revokeObjectURL(previewBlobUrl);
    }
    setPreviewDoc(null);
    setPreviewBlobUrl(null);
    setOcrData(null);
  }

  async function handleRunMyOcr(docId: string) {
    setIsOcrLoading(true);
    setErrorMsg(null);
    try {
      const token = getActiveToken();
      const res = await fetch(`/api/me/documents/${docId}/ocr`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.message || `Gagal menjalankan ekstraksi AI (HTTP ${res.status})`);
      }

      const json = await res.json();
      if (json.ok && json.data) {
        setOcrData(json.data);
        playTactileChime();
        setSuccessMsg('✨ Data KTP berhasil diekstrak dengan AI Gemini 3.8.');
        setTimeout(() => setSuccessMsg(null), 3000);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gagal mengekstrak data KTP.';
      setErrorMsg(msg);
    } finally {
      setIsOcrLoading(false);
    }
  }

  async function handleSyncProfile(docId: string) {
    if (!ocrData) return;
    setIsSyncingProfile(true);
    setErrorMsg(null);
    try {
      const token = getActiveToken();
      const res = await fetch(`/api/me/documents/${docId}/sync-profile`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ ocr_data: ocrData }),
      });

      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.message || `Gagal sinkronisasi profil (HTTP ${res.status})`);
      }

      playTactileChime();
      setSuccessMsg('✅ Nama dan domisili KTP berhasil disinkronkan ke Profil Anda!');
      setTimeout(() => setSuccessMsg(null), 4000);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gagal menyinkronkan data ke profil.';
      setErrorMsg(msg);
    } finally {
      setIsSyncingProfile(false);
    }
  }

  async function handleCropAndSetAvatar(docId: string) {
    if (!previewBlobUrl || !ocrData) return;
    setIsSyncingProfile(true);
    setErrorMsg(null);
    try {
      const box = (ocrData.photo_box as number[]) || [220, 680, 800, 970];
      const avatarDataUrl = await cropFaceFromDocumentImage(previewBlobUrl, box);
      const token = getActiveToken();
      const res = await fetch(`/api/me/documents/${docId}/sync-profile`, {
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

      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.message || `Gagal memperbarui foto profil (HTTP ${res.status})`);
      }

      setOcrData((prev) => (prev ? { ...prev, photo_url: avatarDataUrl } : null));
      playVerificationSuccessChime();
      setSuccessMsg('📸 Pas foto KTP berhasil dipotong rapi dan dijadikan foto profil resmi!');
      setTimeout(() => setSuccessMsg(null), 4000);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gagal memotong foto KTP.';
      setErrorMsg(msg);
    } finally {
      setIsSyncingProfile(false);
    }
  }

  async function handleDownloadWatermarked() {
    if (!previewBlobUrl || !previewDoc) return;
    setIsWatermarking(true);
    try {
      await downloadWatermarkedImage({
        imageUrl: previewBlobUrl,
        originalFilename: previewDoc.original_filename,
        applicantName: (ocrData?.nama as string) || 'PELAMAR LOXER',
      });
      playTactileChime();
    } catch (err: unknown) {
      console.error('Watermark error:', err);
      setErrorMsg('Gagal membubuhkan watermark ke gambar.');
    } finally {
      setIsWatermarking(false);
    }
  }

  const docMap = new Map<string, DocumentItem>();
  documents.forEach((d) => docMap.set(d.document_type, d));

  return (
    <div className="card space-y-6 border border-slate-200 dark:border-white/10 p-4 sm:p-6 rounded-2xl bg-white dark:bg-slate-900/90 shadow-sm">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100 dark:border-white/5">
        <div>
          <div className="flex items-center gap-2">
            <div className="p-2 rounded-xl bg-sky-500/10 text-sky-600 dark:text-sky-400">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-extrabold text-base sm:text-lg text-slate-900 dark:text-white">
                Dokumen & Verifikasi Berkas
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Unggah dokumen pendukung untuk memvalidasi keabsahan profil pelamar LOXER Anda.
              </p>
            </div>
          </div>
        </div>

        <button
          onClick={() => loadDocuments()}
          disabled={loading}
          className="self-start sm:self-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-white/10 text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Segarkan
        </button>
      </div>

      {/* Alerts */}
      {errorMsg && (
        <div className="rounded-xl border border-red-500/30 bg-red-50 dark:bg-red-950/30 p-3.5 text-xs text-red-600 dark:text-red-400 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <div className="flex-1">{errorMsg}</div>
          <button onClick={() => setErrorMsg(null)} className="text-red-400 hover:text-red-600">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {successMsg && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-50 dark:bg-emerald-950/30 p-3.5 text-xs text-emerald-700 dark:text-emerald-300 flex items-start gap-2.5">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          <div className="flex-1 font-semibold">{successMsg}</div>
        </div>
      )}

      {/* Verification Summary Card */}
      {summary && (
        <div className="rounded-2xl border border-sky-500/20 bg-gradient-to-br from-sky-50/50 via-white to-blue-50/30 dark:from-sky-950/30 dark:via-slate-900 dark:to-slate-900 p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Status Verifikasi Profil
              </span>
              <div className="flex items-center gap-2 mt-1">
                {summary.overall_status === 'fully_verified' && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-black bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                    <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                    Profil Terverifikasi Penuh
                  </span>
                )}
                {summary.overall_status === 'pending_review' && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-black bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                    <Clock className="w-4 h-4 text-amber-500" />
                    Menunggu Verifikasi Tim
                  </span>
                )}
                {summary.overall_status === 'needs_correction' && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-black bg-red-500/15 text-red-700 dark:text-red-300 border border-red-500/30">
                    <ShieldAlert className="w-4 h-4 text-red-500" />
                    Perlu Perbaikan Berkas
                  </span>
                )}
                {summary.overall_status === 'incomplete' && (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-black bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-white/10">
                    <AlertTriangle className="w-4 h-4 text-slate-400" />
                    Dokumen Wajib Belum Lengkap
                  </span>
                )}
              </div>
            </div>

            {/* Progress Bar */}
            <div className="sm:text-right">
              <span className="text-xs font-bold text-slate-700 dark:text-slate-200">
                Kelengkapan Dokumen Wajib: {summary.required_approved} / {summary.total_required} Disetujui
              </span>
              <div className="w-full sm:w-48 h-2 bg-slate-200 dark:bg-slate-800 rounded-full mt-1.5 overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-sky-500 to-cyan-400 transition-all duration-500"
                  style={{
                    width: `${summary.total_required > 0 ? (summary.required_approved / summary.total_required) * 100 : 0}%`,
                  }}
                />
              </div>
            </div>
          </div>

          {/* Quick Counter Badges */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-200/60 dark:border-white/5 text-center">
            <div className="bg-white/80 dark:bg-slate-800/60 p-2.5 rounded-xl border border-slate-200/60 dark:border-white/5">
              <span className="text-[10px] text-slate-500 dark:text-slate-400">Dokumen Wajib</span>
              <p className="text-base font-extrabold text-slate-900 dark:text-white mt-0.5">
                {summary.required_uploaded} / {summary.total_required}
              </p>
            </div>
            <div className="bg-white/80 dark:bg-slate-800/60 p-2.5 rounded-xl border border-slate-200/60 dark:border-white/5">
              <span className="text-[10px] text-emerald-600 dark:text-emerald-400">Disetujui</span>
              <p className="text-base font-extrabold text-emerald-600 dark:text-emerald-400 mt-0.5">
                {summary.approved_count}
              </p>
            </div>
            <div className="bg-white/80 dark:bg-slate-800/60 p-2.5 rounded-xl border border-slate-200/60 dark:border-white/5">
              <span className="text-[10px] text-amber-600 dark:text-amber-400">Menunggu Review</span>
              <p className="text-base font-extrabold text-amber-600 dark:text-amber-400 mt-0.5">
                {summary.awaiting_review}
              </p>
            </div>
            <div className="bg-white/80 dark:bg-slate-800/60 p-2.5 rounded-xl border border-slate-200/60 dark:border-white/5">
              <span className="text-[10px] text-red-600 dark:text-red-400">Perlu Perbaikan</span>
              <p className="text-base font-extrabold text-red-600 dark:text-red-400 mt-0.5">
                {summary.rejected_count}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 italic">
            <Info className="w-3.5 h-3.5 text-sky-500 shrink-0" />
            <span>
              Verifikasi dokumen memastikan keabsahan identitas dan kualifikasi profil Anda. Verifikasi terpisah dari proses lamaran kerja dan tidak menjamin penerimaan kerja.
            </span>
          </div>
        </div>
      )}

      {/* Documents Grid / List */}
      <div className="space-y-3.5">
        <h4 className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider">
          Daftar Berkas & Persyaratan
        </h4>

        {loading ? (
          <div className="space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-24 rounded-2xl bg-slate-100 dark:bg-slate-800/40 animate-pulse" />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {requirements.map((req) => {
              const doc = docMap.get(req.document_type);
              const isUploading = uploadingType === req.document_type;

              return (
                <div
                  key={req.id}
                  className={`relative flex flex-col justify-between p-4 rounded-2xl border transition-all ${
                    doc?.verification_status === 'approved'
                      ? 'border-emerald-500/30 bg-emerald-50/20 dark:bg-emerald-950/10'
                      : doc?.verification_status === 'rejected'
                      ? 'border-red-500/40 bg-red-50/20 dark:bg-red-950/20'
                      : doc?.verification_status === 'pending'
                      ? 'border-amber-500/30 bg-amber-50/20 dark:bg-amber-950/10'
                      : 'border-slate-200 dark:border-white/10 bg-slate-50/50 dark:bg-slate-800/30'
                  }`}
                >
                  {/* Category Header */}
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-extrabold text-sm text-slate-900 dark:text-white">
                          {req.title}
                        </span>
                        {req.is_required === 1 ? (
                          <span className="px-1.5 py-0.5 rounded text-[9px] font-black uppercase tracking-wider bg-red-500/15 text-red-600 dark:text-red-300 border border-red-500/30">
                            Wajib
                          </span>
                        ) : (
                          <span className="px-1.5 py-0.5 rounded text-[9px] font-bold text-slate-500 dark:text-slate-400 bg-slate-200/60 dark:bg-slate-700/60">
                            Opsional
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {req.description}
                      </p>
                    </div>

                    {/* Status Pill */}
                    <div className="shrink-0">
                      {doc?.verification_status === 'approved' && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-black bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/40">
                          <CheckCircle2 className="w-3 h-3 text-emerald-500" />
                          Disetujui
                        </span>
                      )}
                      {doc?.verification_status === 'pending' && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-black bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/40">
                          <Clock className="w-3 h-3 text-amber-500" />
                          Menunggu Review
                        </span>
                      )}
                      {doc?.verification_status === 'rejected' && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-black bg-red-500/20 text-red-700 dark:text-red-300 border border-red-500/40">
                          <XCircle className="w-3 h-3 text-red-500" />
                          Perlu Perbaikan
                        </span>
                      )}
                      {!doc && (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-slate-200/80 dark:bg-slate-800 text-slate-600 dark:text-slate-400">
                          Belum Diunggah
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Rejection Reason Notice */}
                  {doc?.verification_status === 'rejected' && doc.rejection_reason && (
                    <div className="my-2 p-2.5 rounded-xl border border-red-500/40 bg-red-100/60 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300">
                      <span className="font-bold flex items-center gap-1 mb-0.5">
                        <AlertTriangle className="w-3.5 h-3.5 text-red-500" /> Catatan Koreksi Tim Verifikasi:
                      </span>
                      <p className="italic text-[11px] leading-relaxed">"{doc.rejection_reason}"</p>
                    </div>
                  )}

                  {/* Uploaded File Info */}
                  {doc ? (
                    <div className="mt-2 p-2.5 rounded-xl bg-white/80 dark:bg-slate-900/60 border border-slate-200/60 dark:border-white/5 flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 truncate">
                        <FileText className="w-4 h-4 text-sky-500 shrink-0" />
                        <div className="truncate">
                          <p className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                            {doc.original_filename}
                          </p>
                          <p className="text-[10px] text-slate-500 dark:text-slate-400">
                            {formatBytes(doc.file_size)} · v{doc.version_number} · {formatDate(doc.uploaded_at)}
                          </p>
                        </div>
                      </div>

                      {/* Action buttons */}
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleOpenPreview(doc)}
                          className="p-1.5 rounded-lg border border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-300 hover:text-sky-500 hover:bg-sky-50 dark:hover:bg-slate-800 transition"
                          title="Lihat Pratinjau Dokumen"
                        >
                          <Eye className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(doc.id, req.title)}
                          className="p-1.5 rounded-lg border border-slate-200 dark:border-white/10 text-slate-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-slate-800 transition"
                          title="Hapus Dokumen"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {/* Upload / Replace Trigger Area */}
                  <div className="mt-3 pt-2 border-t border-slate-200/40 dark:border-white/5 flex items-center justify-between gap-2">
                    <input
                      type="file"
                      ref={(el) => (fileInputRefs.current[req.document_type] = el)}
                      className="hidden"
                      accept=".pdf,.jpg,.jpeg,.png"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleFileSelect(req, file);
                        e.target.value = '';
                      }}
                    />

                    <span className="text-[10px] text-slate-400 dark:text-slate-500">
                      Maks. {(req.maximum_file_size / (1024 * 1024)).toFixed(0)}MB ({req.allowed_file_types})
                    </span>

                    <button
                      type="button"
                      disabled={isUploading}
                      onClick={() => fileInputRefs.current[req.document_type]?.click()}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition active:scale-95 ${
                        doc
                          ? 'border border-sky-500/30 text-sky-600 dark:text-sky-400 hover:bg-sky-50 dark:hover:bg-sky-500/10'
                          : 'bg-gradient-to-r from-sky-500 to-cyan-400 text-slate-950 shadow-sm hover:brightness-105'
                      } disabled:opacity-50`}
                    >
                      {isUploading ? (
                        <>
                          <RefreshCw className="w-3 h-3 animate-spin" />
                          <span>Mengunggah...</span>
                        </>
                      ) : (
                        <>
                          <UploadCloud className="w-3.5 h-3.5" />
                          <span>{doc ? 'Ganti Berkas' : 'Unggah Berkas'}</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Secure Document Preview Modal */}
      {previewDoc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-slate-950/80 backdrop-blur-sm animate-fade-in">
          <div className="relative w-full max-w-3xl max-h-[90vh] flex flex-col rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-white/10 shadow-2xl overflow-hidden">
            {/* Modal Header */}
            <div className="flex flex-wrap items-center justify-between gap-2 p-4 border-b border-slate-100 dark:border-white/10 bg-slate-50/50 dark:bg-slate-950/50">
              <div className="flex items-center gap-2 truncate">
                <FileCheck className="w-5 h-5 text-sky-500 shrink-0" />
                <div className="truncate">
                  <h4 className="font-extrabold text-sm text-slate-900 dark:text-white truncate">
                    {previewDoc.original_filename}
                  </h4>
                  <p className="text-[10px] text-slate-500 dark:text-slate-400">
                    Versi {previewDoc.version_number} · {formatBytes(previewDoc.file_size)} · Status: {previewDoc.verification_status}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {previewDoc.document_type === 'ktp' && (
                  <button
                    type="button"
                    onClick={() => handleRunMyOcr(previewDoc.id)}
                    disabled={isOcrLoading}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gradient-to-r from-sky-500 to-indigo-500 text-white text-xs font-bold shadow hover:brightness-110 active:scale-95 transition disabled:opacity-50 cursor-pointer"
                    title="Ekstrak data teks & NIK otomatis dengan AI Vision"
                  >
                    <Sparkles className={`w-3.5 h-3.5 ${isOcrLoading ? 'animate-spin' : ''}`} />
                    <span>{isOcrLoading ? 'Membaca...' : 'Ekstrak AI KTP'}</span>
                  </button>
                )}

                {previewBlobUrl && !previewDoc.mime_type.includes('pdf') && (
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
                    download={previewDoc.original_filename}
                    className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:text-sky-500 transition"
                    title="Unduh Berkas Asli"
                  >
                    <Download className="w-4 h-4" />
                  </a>
                )}
                <button
                  onClick={handleClosePreview}
                  className="p-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-400 hover:text-slate-700 dark:hover:text-white transition"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Modal Content */}
            <div className="flex-1 overflow-auto p-4 flex flex-col items-center justify-center bg-slate-100/50 dark:bg-slate-950/60 min-h-[360px] space-y-4">
              {/* AI OCR Live Card in Seeker Preview */}
              {ocrData && (
                <div className="w-full max-w-xl p-3.5 rounded-2xl border border-sky-400/30 bg-sky-500/5 dark:bg-sky-950/40 space-y-2 text-xs animate-fade-in shadow-sm">
                  <div className="flex items-center justify-between border-b border-sky-500/20 pb-1.5">
                    <span className="font-bold text-sky-600 dark:text-sky-300 flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-sky-500" />
                      Hasil Ekstraksi AI KTP
                    </span>
                    <div className="flex items-center gap-2">
                      {!previewDoc.mime_type.includes('pdf') && (
                        <button
                          type="button"
                          onClick={() => handleCropAndSetAvatar(previewDoc.id)}
                          disabled={isSyncingProfile}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-sky-500/15 hover:bg-sky-500/25 text-sky-600 dark:text-sky-300 font-bold text-[11px] border border-sky-500/30 active:scale-95 transition disabled:opacity-50 cursor-pointer"
                          title="Potong pas foto KTP otomatis dan pasang sebagai foto profil resmi"
                        >
                          <Camera className="w-3.5 h-3.5 text-sky-500" />
                          <span>Jadikan Foto Profil</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleSyncProfile(previewDoc.id)}
                        disabled={isSyncingProfile}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-white font-bold text-[11px] shadow active:scale-95 transition disabled:opacity-50 cursor-pointer"
                      >
                        <BadgeCheck className="w-3.5 h-3.5" />
                        <span>{isSyncingProfile ? 'Menyinkronkan...' : 'Terapkan ke Profil'}</span>
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                    {ocrData.nik && (
                      <div className="p-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/60 dark:border-white/5 flex justify-between">
                        <span className="text-slate-500">NIK:</span>
                        <span className="font-mono font-bold text-sky-600 dark:text-sky-400">{String(ocrData.nik)}</span>
                      </div>
                    )}
                    {ocrData.nama && (
                      <div className="p-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/60 dark:border-white/5 flex justify-between">
                        <span className="text-slate-500">Nama:</span>
                        <span className="font-bold text-slate-800 dark:text-slate-200">{String(ocrData.nama)}</span>
                      </div>
                    )}
                    {ocrData.tempat_tanggal_lahir && (
                      <div className="p-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/60 dark:border-white/5 flex justify-between sm:col-span-2">
                        <span className="text-slate-500">TTL:</span>
                        <span className="font-medium text-slate-700 dark:text-slate-300">{String(ocrData.tempat_tanggal_lahir)}</span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {previewLoading ? (
                <div className="flex flex-col items-center gap-3">
                  <div className="w-8 h-8 border-3 border-sky-500/20 border-t-sky-500 rounded-full animate-spin" />
                  <p className="text-xs text-slate-500">Mendekripsi berkas privat...</p>
                </div>
              ) : previewBlobUrl ? (
                previewDoc.mime_type === 'application/pdf' ? (
                  <iframe
                    src={previewBlobUrl}
                    className="w-full h-[65vh] rounded-xl border border-slate-200 dark:border-white/10"
                    title={previewDoc.original_filename}
                  />
                ) : (
                  <div className="relative overflow-hidden rounded-xl shadow-md max-h-[65vh] flex items-center justify-center bg-slate-950">
                    <img
                      src={previewBlobUrl}
                      alt={previewDoc.original_filename}
                      className="max-h-[65vh] w-auto object-contain rounded-xl"
                    />
                    {/* Semi-transparent Security Watermark Overlay */}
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
                  Pratinjau tidak dapat dimuat. Silakan unduh dokumen untuk melihatnya.
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
