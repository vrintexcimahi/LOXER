import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BadgeCheck,
  Building2,
  CheckCircle2,
  FileText,
  Link2,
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
  Upload,
  Clipboard,
  Image as ImageIcon,
  ArrowRight,
  Bot,
  Zap,
  Check,
  } from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import { formatFullSalaryRange as formatAdSalary } from '../../../lib/formatters';
import { logAdminAction,
  resolveAdminToken,
  forceRefreshAdminToken } from '../../../lib/adminUtils';
import { checkIsSuperAdmin } from '../../../lib/constants';
import { Company,
  JobStatus,
  JobType } from '../../../lib/types';
import { SkeletonBlock } from '../adminShared';
import { type ToastType } from '../adminHelpers';

import { type JobAdWithCompany } from './useJobAdsCatalog';

const JOB_TYPE_DISPLAY: Record<string, string> = {
  'full-time': 'Full Time',
  'part-time': 'Part Time',
  contract: 'Kontrak',
  freelance: 'Freelance',
  internship: 'Magang',
};

const SMART_JOB_CATEGORIES = [
  'Teknologi & IT',
  'Pemasaran & Digital',
  'Keuangan & Akuntansi',
  'Desain & Kreatif',
  'Penjualan / Sales',
  'Operasional & Logistik',
  'SDM & HRD',
  'Hukum & Legal',
  'Layanan Pelanggan (CS)',
  'Manajemen Produk',
  'Teknik & Rekayasa',
  'Analisis Data',
  'F&B & Hospitality',
  'Pendidikan & Pelatihan',
  'Kesehatan & Medis',
];

const SMART_JOB_TYPES: { value: JobType; label: string }[] = [
  { value: 'full-time', label: 'Purna Waktu (Full Time)' },
  { value: 'part-time', label: 'Paruh Waktu (Part Time)' },
  { value: 'contract', label: 'Kontrak' },
  { value: 'freelance', label: 'Lepas Waktu (Freelance)' },
  { value: 'internship', label: 'Magang (Internship)' },
];


export function SmartAddJobSection({
  adminId,
  adminEmail,
  onToast,
  onJobCreated,
}: {
  adminId: string;
  adminEmail: string;
  onToast: (type: ToastType, message: string) => void;
  onJobCreated: () => void;
}) {
  const [inputMode, setInputMode] = useState<'poster' | 'link'>('poster');
  const [posterBase64, setPosterBase64] = useState<string>('');
  const [posterFileName, setPosterFileName] = useState<string>('');
  const [postUrl, setPostUrl] = useState<string>('');
  const [postText, setPostText] = useState<string>('');
  const [isExtracting, setIsExtracting] = useState<boolean>(false);
  const [extractStep, setExtractStep] = useState<number>(0);
  const [extractError, setExtractError] = useState<string | null>(null);

  const [formData, setFormData] = useState({
    title: '',
    company_name: '',
    category: 'Teknik & Rekayasa',
    location_city: 'Kabupaten Bandung',
    job_type: 'full-time' as JobType,
    salary_min: 0,
    salary_max: 0,
    description: '',
    requirements: '',
    benefits: '',
    quota: 1,
    application_url: '',
    contact_phone: '',
    ai_notes: '',
    confidence_score: 95,
    contact_boxes: [] as number[][],
  });

  const [hasExtracted, setHasExtracted] = useState<boolean>(false);
  const [isPublishing, setIsPublishing] = useState<boolean>(false);
  const [showOriginalPoster, setShowOriginalPoster] = useState<boolean>(true);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleLoadSampleStaffinc = async () => {
    try {
      setIsExtracting(true);
      setExtractError(null);
      setExtractStep(1);
      const res = await fetch('/samples/staffinc-poster.png');
      const blob = await res.blob();
      const reader = new FileReader();
      reader.onloadend = () => {
        const base64data = reader.result as string;
        setPosterBase64(base64data);
        setPosterFileName('staffinc-poster-sample.png');
        setPostUrl('https://loker.staffinc.co/lJTDZ');
        setPostText('Lowongan Kerja Technician Staffinc Kab. Bandung. Seluruh proses rekrutmen gratis tidak dipungut biaya.');
        setIsExtracting(false);
        setExtractStep(0);
        onToast('info', 'Poster contoh Staffinc berhasil dimuat. Silakan klik tombol Ekstrak AI.');
      };
      reader.readAsDataURL(blob);
    } catch {
      setIsExtracting(false);
      setExtractStep(0);
      onToast('error', 'Gagal memuat file contoh poster.');
    }
  };

  const processPosterFile = (file: File, source: 'file' | 'drop' | 'paste' = 'file') => {
    if (!file.type.startsWith('image/')) {
      onToast('error', 'Harap gunakan berkas gambar (PNG, JPG, JPEG, WEBP).');
      return;
    }
    const reader = new FileReader();
    reader.onloadend = () => {
      setPosterBase64(reader.result as string);
      const name = file.name && file.name !== 'image.png' ? file.name : `clipboard-poster-${Date.now()}.png`;
      setPosterFileName(name);
      setInputMode('poster');
      setExtractError(null);
      if (source === 'paste') {
        onToast('success', 'Gambar poster loker berhasil ditempel dari clipboard!');
      }
    };
    reader.readAsDataURL(file);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) processPosterFile(file, 'file');
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (file) processPosterFile(file, 'drop');
  };

  const handlePasteImageFromClipboard = async () => {
    try {
      if (navigator.clipboard && navigator.clipboard.read) {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          const imageType = item.types.find((t) => t.startsWith('image/'));
          if (imageType) {
            const blob = await item.getType(imageType);
            const ext = imageType.split('/')[1]?.replace('+xml', '') || 'png';
            const file = new File([blob], `clipboard-poster-${Date.now()}.${ext}`, { type: imageType });
            processPosterFile(file, 'paste');
            return;
          }
        }
        onToast('info', 'Tidak ditemukan gambar di clipboard. Silakan salin gambar atau screenshot (Win+Shift+S) terlebih dahulu.');
      } else {
        onToast('info', 'Silakan gunakan shortcut keyboard Ctrl + V untuk menempelkan gambar dari clipboard.');
      }
    } catch (err: unknown) {
      console.warn('Clipboard read error:', err);
      onToast('info', 'Tekan shortcut keyboard Ctrl + V untuk menempelkan gambar dari clipboard.');
    }
  };

  const handleDropzonePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    if (!e.clipboardData) return;
    const items = e.clipboardData.items;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          e.stopPropagation();
          const ext = file.type.split('/')[1]?.replace('+xml', '') || 'png';
          const renamed = new File(
            [file],
            file.name && file.name !== 'image.png' ? file.name : `screenshot-poster-${Date.now()}.${ext}`,
            { type: file.type }
          );
          processPosterFile(renamed, 'paste');
          return;
        }
      }
    }
  };

  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      if (!e.clipboardData) return;
      const items = e.clipboardData.items;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            const ext = file.type.split('/')[1]?.replace('+xml', '') || 'png';
            const renamed = new File(
              [file],
              file.name && file.name !== 'image.png' ? file.name : `screenshot-poster-${Date.now()}.${ext}`,
              { type: file.type }
            );
            processPosterFile(renamed, 'paste');
            return;
          }
        }
      }
    };

    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSmartExtract = async () => {
    if (!posterBase64 && !postUrl.trim() && !postText.trim()) {
      onToast('error', 'Harap upload gambar poster atau isi link postingan FB / teks caption.');
      return;
    }

    setIsExtracting(true);
    setExtractError(null);
    setExtractStep(1);

    try {
      const stepTimer1 = setTimeout(() => setExtractStep(2), 1200);
      const stepTimer2 = setTimeout(() => setExtractStep(3), 3200);

      const token = await resolveAdminToken();

      let resp = await fetch('/api/admin/smart-job-extract', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          imageBase64: posterBase64,
          postUrl: postUrl.trim(),
          postText: postText.trim(),
        }),
      });

      if (resp.status === 401) {
        const freshToken = await forceRefreshAdminToken();
        resp = await fetch('/api/admin/smart-job-extract', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(freshToken ? { Authorization: `Bearer ${freshToken}` } : {}),
          },
          body: JSON.stringify({
            imageBase64: posterBase64,
            postUrl: postUrl.trim(),
            postText: postText.trim(),
          }),
        });
      }

      clearTimeout(stepTimer1);
      clearTimeout(stepTimer2);

      if (!resp.ok) {
        const errJson = await resp.json().catch(() => ({}));
        throw new Error(errJson.message || `HTTP ${resp.status} dari 9Router Gemini 3.8`);
      }

      const resData = await resp.json();
      const job = resData.job;
      if (!job) throw new Error('Data loker tidak ditemukan dalam respon AI.');

      setFormData({
        title: job.title || '',
        company_name: job.company_name || '',
        category: job.category || 'Teknik & Rekayasa',
        location_city: job.location_city || 'Kabupaten Bandung',
        job_type: (job.job_type as JobType) || 'full-time',
        salary_min: Number(job.salary_min) || 0,
        salary_max: Number(job.salary_max) || 0,
        description: job.description || '',
        requirements: job.requirements || '',
        benefits: job.benefits || '',
        quota: Number(job.quota) || 1,
        application_url: job.application_url || postUrl || '',
        contact_phone: job.contact_phone || '',
        ai_notes: job.ai_notes || '',
        confidence_score: job.confidence_score || 95,
        contact_boxes: Array.isArray((job as Record<string, unknown>).contact_boxes) ? ((job as Record<string, unknown>).contact_boxes as number[][]) : [],
      });

      setHasExtracted(true);
      setIsExtracting(false);
      setExtractStep(0);
      onToast('success', `✨ AI Gemini 3.8 berhasil mengekstrak: "${job.title}" oleh ${job.company_name}`);

      setTimeout(() => {
        document.getElementById('smart-job-review-section')?.scrollIntoView({ behavior: 'smooth' });
      }, 150);
    } catch (err: unknown) {
      setIsExtracting(false);
      setExtractStep(0);
      const errMsg = err instanceof Error ? err.message : 'Gagal mengekstrak data';
      setExtractError(errMsg);
      onToast('error', `Ekstraksi gagal: ${errMsg}`);
    }
  };

  const handlePublish = async () => {
    if (!formData.title.trim()) {
      onToast('error', 'Judul posisi lowongan wajib diisi.');
      return;
    }
    if (!formData.company_name.trim()) {
      onToast('error', 'Nama perusahaan wajib diisi.');
      return;
    }

    setIsPublishing(true);

    try {
      let token = await resolveAdminToken();

      let resp = await fetch('/api/admin/publish-smart-job', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          ...formData,
          poster_url: posterBase64 || '',
          contact_boxes: formData.contact_boxes || [],
        }),
      });

      if (resp.status === 401) {
        token = await forceRefreshAdminToken();
        resp = await fetch('/api/admin/publish-smart-job', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({
            ...formData,
            poster_url: posterBase64 || '',
            contact_boxes: formData.contact_boxes || [],
          }),
        });
      }

      if (!resp.ok) {
        const errJson = await resp.json().catch(() => ({}));
        throw new Error(errJson.message || `Gagal publikasi (HTTP ${resp.status})`);
      }

      if (adminId && adminEmail) {
        await logAdminAction(
          adminId,
          adminEmail,
          'create_job',
          'job_listing',
          formData.title,
          `Smart Add Job (Gemini 3.8): ${formData.title} - ${formData.company_name}`
        );
      }

      setIsPublishing(false);
      onToast('success', `🚀 Iklan loker "${formData.title}" resmi tayang di portal LOXER!`);
      onJobCreated();
    } catch (err: unknown) {
      setIsPublishing(false);
      const errMsg = err instanceof Error ? err.message : 'Terjadi kesalahan saat mempublikasikan loker';
      onToast('error', `Gagal menerbitkan loker: ${errMsg}`);
    }
  };

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Top Banner: AI Smart Add Engine */}
      <div className="relative overflow-hidden rounded-2xl border border-cyan-500/30 bg-gradient-to-r from-slate-950 via-slate-900 to-cyan-950/40 p-6 shadow-xl backdrop-blur-md">
        <div className="absolute right-0 top-0 -mr-16 -mt-16 h-64 w-64 rounded-full bg-cyan-500/10 blur-3xl pointer-events-none" />
        <div className="absolute left-1/3 bottom-0 -mb-16 h-48 w-48 rounded-full bg-emerald-500/10 blur-3xl pointer-events-none" />

        <div className="relative z-10 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 rounded-full border border-amber-500/30 bg-amber-500/10 px-3 py-1 text-xs font-semibold text-amber-300">
              {/* Google Gemini Logo SVG */}
              <svg className="w-3.5 h-3.5 flex-shrink-0" viewBox="0 0 28 28" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M14 28C14 26.0633 13.6267 24.2433 12.88 22.54C12.1567 20.8367 11.165 19.355 9.905 18.095C8.645 16.835 7.16333 15.8433 5.46 15.12C3.75667 14.3733 1.93667 14 0 14C1.93667 14 3.75667 13.6383 5.46 12.915C7.16333 12.1683 8.645 11.165 9.905 9.905C11.165 8.645 12.1567 7.16333 12.88 5.46C13.6267 3.75667 14 1.93667 14 0C14 1.93667 14.3617 3.75667 15.085 5.46C15.8317 7.16333 16.835 8.645 18.095 9.905C19.355 11.165 20.8367 12.1683 22.54 12.915C24.2433 13.6383 26.0633 14 28 14C26.0633 14 24.2433 14.3733 22.54 15.12C20.8367 15.8433 19.355 16.835 18.095 18.095C16.835 19.355 15.8317 20.8367 15.085 22.54C14.3617 24.2433 14 26.0633 14 28Z" fill="url(#gemini-banner-iklan-grad)"/>
                <defs>
                  <linearGradient id="gemini-banner-iklan-grad" x1="0" y1="0" x2="28" y2="28" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#4285F4"/>
                    <stop offset="50%" stopColor="#9B72CB"/>
                    <stop offset="100%" stopColor="#D96570"/>
                  </linearGradient>
                </defs>
              </svg>
              <span>Smart Add Iklan Loker • 9Router Gemini 3.8</span>
              <span className="rounded-full bg-amber-500/20 px-1.5 py-0.2 text-[9px] font-bold text-amber-200">
                OCR Multimodal
              </span>
            </div>
            <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-white flex items-center gap-2.5">
              <span>Buat Iklan Loker Instan dari Poster & Postingan Facebook</span>
            </h2>
            <p className="text-xs sm:text-sm text-slate-300 max-w-2xl leading-relaxed">
              Upload flyer poster loker atau tempel tautan postingan FB. Agen AI Gemini 3.8 membaca visual secara mendalam, mengekstrak kualifikasi, gaji, dan syarat kerja, lalu secara otomatis menyesuaikannya ke dalam struktur standar portal LOXER.
            </p>
          </div>

          <button
            onClick={handleLoadSampleStaffinc}
            disabled={isExtracting}
            className="flex items-center gap-2 self-start md:self-center whitespace-nowrap rounded-xl border border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/20 px-4 py-2.5 text-xs font-bold text-amber-300 transition-all shadow-sm shadow-amber-500/10 hover:scale-[1.02] active:scale-[0.98]"
            title="Klik untuk mencoba otomatis dengan contoh poster Staffinc Technician"
          >
            <Zap className="w-4 h-4 text-amber-400" />
            <span>⚡ Muat Contoh Poster Staffinc</span>
          </button>
        </div>
      </div>

      {/* Input Source Selector Card */}
      <div className="rounded-2xl border border-white/10 bg-slate-900/90 p-5 backdrop-blur-md shadow-lg space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-white/10">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Upload className="w-4 h-4 text-cyan-400" />
              <span>Langkah 1: Masukkan Sumber Informasi Loker</span>
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">Pilih metode input yang paling praktis: upload file gambar poster atau masukkan tautan link FB</p>
          </div>

          <div className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-slate-950/80 p-1">
            <button
              onClick={() => setInputMode('poster')}
              className={`flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                inputMode === 'poster'
                  ? 'bg-gradient-to-r from-sky-500 to-cyan-500 text-white shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <ImageIcon className="w-3.5 h-3.5" />
              <span>Upload / Paste Poster</span>
            </button>
            <button
              onClick={() => setInputMode('link')}
              className={`flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                inputMode === 'link'
                  ? 'bg-gradient-to-r from-sky-500 to-cyan-500 text-white shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              <Link2 className="w-3.5 h-3.5" />
              <span>Link Facebook / Teks</span>
            </button>
          </div>
        </div>

        {/* Mode: Poster Image Upload */}
        {inputMode === 'poster' && (
          <div className="space-y-4">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleFileChange}
              className="hidden"
            />

            {!posterBase64 ? (
              <div
                tabIndex={0}
                onDragOver={(e) => e.preventDefault()}
                onDrop={handleDrop}
                onPaste={handleDropzonePaste}
                onClick={() => fileInputRef.current?.click()}
                className="group cursor-pointer rounded-2xl border-2 border-dashed border-cyan-500/30 hover:border-cyan-400 focus:border-cyan-400 focus:ring-4 focus:ring-cyan-500/20 bg-slate-950/50 hover:bg-slate-950/80 p-8 sm:p-10 text-center transition-all duration-300 focus:outline-none"
              >
                {/* Rounded Icon Badge like Image 1 */}
                <div className="mx-auto w-14 h-14 rounded-2xl bg-cyan-500/15 border border-cyan-400/30 flex items-center justify-center text-cyan-300 group-hover:scale-110 group-hover:border-cyan-400 group-hover:shadow-lg group-hover:shadow-cyan-500/20 transition-all duration-300">
                  <Clipboard className="w-7 h-7" />
                </div>

                {/* Primary Action Text matching Image 1: 📋 Tekan Ctrl + V untuk Paste Screenshot */}
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2 text-base sm:text-lg font-bold text-white">
                  <span className="flex items-center gap-1.5">
                    <span>📋 Tekan</span>
                    <kbd className="px-2.5 py-0.5 rounded-lg bg-cyan-500/20 border border-cyan-400/50 text-cyan-300 font-mono text-xs sm:text-sm font-black shadow-inner tracking-wider">
                      Ctrl + V
                    </kbd>
                    <span>untuk Paste Screenshot / Flyer Loker</span>
                  </span>
                </div>

                {/* Subtitle matching Image 1 */}
                <p className="mt-2 text-xs sm:text-sm text-slate-300">
                  Atau klik di sini untuk memilih file berkas poster dari perangkat (drag & drop didukung)
                </p>

                {/* Feature Pills */}
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-cyan-500/10 text-cyan-300 border border-cyan-500/20">
                    <Sparkles className="w-3 h-3 text-cyan-400" />
                    Copy Image &gt; Paste di tempat
                  </span>
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-emerald-500/10 text-emerald-300 border border-emerald-500/20">
                    <Check className="w-3 h-3 text-emerald-400" />
                    Screenshot (Win+Shift+S) &gt; Paste
                  </span>
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-slate-800 text-slate-400 border border-white/10">
                    Format: PNG, JPG, JPEG, WEBP (Maks 10MB)
                  </span>
                </div>

                {/* Direct Button for Clipboard Click */}
                <div className="mt-5">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handlePasteImageFromClipboard();
                    }}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-300 border border-cyan-500/40 shadow-sm hover:scale-[1.02] active:scale-[0.98] transition-all"
                  >
                    <Clipboard className="w-3.5 h-3.5" />
                    <span>Tempel dari Clipboard Sekarang</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-cyan-500/40 bg-slate-950/80 p-4 shadow-lg flex flex-col sm:flex-row items-center justify-between gap-4">
                <div className="flex items-center gap-3.5">
                  <div className="h-16 w-16 overflow-hidden rounded-xl border border-cyan-500/30 bg-black/40 flex-shrink-0">
                    <img src={posterBase64} alt="Poster loker" className="h-full w-full object-cover" />
                  </div>
                  <div>
                    <p className="text-xs font-bold text-white truncate max-w-xs sm:max-w-md">
                      {posterFileName || 'Poster Loker Terunggah'}
                    </p>
                    <p className="text-[11px] text-emerald-400 font-medium flex items-center gap-1 mt-0.5">
                      <CheckCircle2 className="w-3 h-3" /> Berkas gambar siap dianalisis oleh Gemini 3.8 Flash
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 self-end sm:self-center">
                  <button
                    type="button"
                    onClick={handlePasteImageFromClipboard}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/10 hover:bg-cyan-500/20 px-3 py-1.5 text-xs text-cyan-300 transition"
                    title="Tempel gambar / screenshot baru dari clipboard (Ctrl+V)"
                  >
                    <Clipboard className="w-3.5 h-3.5" />
                    <span>Paste Baru (Ctrl+V)</span>
                  </button>
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    className="rounded-lg border border-white/10 bg-slate-800 px-3 py-1.5 text-xs text-slate-300 hover:text-white hover:bg-slate-700 transition"
                  >
                    Ganti Gambar
                  </button>
                  <button
                    onClick={() => {
                      setPosterBase64('');
                      setPosterFileName('');
                    }}
                    className="rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-1.5 text-xs text-red-400 hover:bg-red-500/20 transition"
                  >
                    Hapus
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Mode: Link FB or Text Caption */}
        {inputMode === 'link' && (
          <div className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Link Postingan Facebook / Tautan Karir Web
              </label>
              <div className="relative">
                <Globe className="absolute left-3.5 top-3 w-4 h-4 text-slate-500" />
                <input
                  type="url"
                  value={postUrl}
                  onChange={(e) => setPostUrl(e.target.value)}
                  placeholder="Contoh: https://facebook.com/groups/lokercimahi/posts/123456... atau https://loker.staffinc.co/..."
                  className="w-full rounded-xl border border-white/10 bg-slate-950/80 pl-10 pr-4 py-2.5 text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none focus:ring-1 focus:ring-cyan-500"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-300 mb-1.5">
                Teks Caption Postingan FB / Keterangan Tambahan (Opsional)
              </label>
              <textarea
                value={postText}
                onChange={(e) => setPostText(e.target.value)}
                rows={3}
                placeholder="Tempel teks caption postingan Facebook atau deskripsi syarat loker di sini jika ada..."
                className="w-full rounded-xl border border-white/10 bg-slate-950/80 p-3 text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none focus:ring-1 focus:ring-cyan-500 resize-none"
              />
            </div>
          </div>
        )}

        {/* Action Button: Trigger AI Extraction */}
        <div className="pt-2 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="text-xs text-slate-400">
            {isExtracting ? (
              <div className="flex items-center gap-2 text-cyan-300">
                <RefreshCw className="w-4 h-4 animate-spin text-cyan-400" />
                <span>
                  {extractStep === 1 && 'Fase 1/3: Menghubungi 9Router AI Gateway...'}
                  {extractStep === 2 && 'Fase 2/3: Menjalankan OCR visual & ekstraksi multimodal poster...'}
                  {extractStep === 3 && 'Fase 3/3: Menyesuaikan struktur standar portal LOXER...'}
                  {extractStep === 0 && 'Sedang memproses...'}
                </span>
              </div>
            ) : extractError ? (
              <span className="text-red-400 font-medium flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" /> {extractError}
              </span>
            ) : (
              <span>Tekan tombol di samping untuk mengekstrak dan menyesuaikan konten secara otomatis.</span>
            )}
          </div>

          <button
            onClick={handleSmartExtract}
            disabled={isExtracting || (!posterBase64 && !postUrl.trim() && !postText.trim())}
            className="flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 via-teal-500 to-cyan-500 px-6 py-3 text-xs font-bold text-white shadow-lg shadow-cyan-500/25 transition-all hover:scale-[1.02] active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:scale-100"
          >
            {isExtracting ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin" />
                <span>Mengekstrak dengan Gemini 3.8...</span>
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4 text-amber-300 animate-pulse" />
                <span>Mulai Ekstraksi AI dengan Gemini 3.8</span>
                <ArrowRight className="w-4 h-4" />
              </>
            )}
          </button>
        </div>
      </div>

      {/* Review Form & Live LOXER Flyer Preview */}
      {hasExtracted && (
        <div id="smart-job-review-section" className="space-y-5 animate-fade-in">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-2xl border border-emerald-500/30 bg-emerald-950/20 p-4">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-400">
                <Check className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <span>Langkah 2: Review & Finalisasi Iklan Loker</span>
                  <span className="rounded-full bg-emerald-500/20 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                    Akurasi {formData.confidence_score}%
                  </span>
                </h3>
                <p className="text-xs text-slate-300">
                  Data telah disesuaikan dengan struktur LOXER. Anda dapat mengedit setiap field di bawah ini sebelum menerbitkannya.
                </p>
              </div>
            </div>

            <button
              onClick={() => setShowOriginalPoster(!showOriginalPoster)}
              className="text-xs text-cyan-300 hover:text-white underline underline-offset-2 flex items-center gap-1 self-start sm:self-center"
            >
              <Eye className="w-3.5 h-3.5" />
              <span>{showOriginalPoster ? 'Sembunyikan Gambar Asli' : 'Bandingkan dengan Poster Asli'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Left Column: Form Editor (7 cols) */}
            <div className="lg:col-span-7 space-y-4 rounded-2xl border border-white/10 bg-slate-900/90 p-5 shadow-xl backdrop-blur-md">
              <div className="flex items-center justify-between pb-3 border-b border-white/10">
                <h4 className="text-xs font-bold uppercase tracking-wider text-cyan-400 flex items-center gap-2">
                  <FileText className="w-4 h-4" /> Formulir Data Iklan LOXER
                </h4>
                <span className="text-[11px] text-slate-400">Semua perubahan langsung ter-update di live preview</span>
              </div>

              {/* Title & Company */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Judul Posisi Lowongan <span className="text-red-400">*</span>
                  </label>
                  <input
                    type="text"
                    value={formData.title}
                    onChange={(e) => setFormData({ ...formData, title: e.target.value })}
                    placeholder="Contoh: Technician Maintenance"
                    className="w-full rounded-xl border border-white/10 bg-slate-950/80 px-3.5 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none focus:ring-1 focus:ring-cyan-500 font-semibold"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Nama Perusahaan / Usaha <span className="text-red-400">*</span>
                  </label>
                  <input
                    type="text"
                    value={formData.company_name}
                    onChange={(e) => setFormData({ ...formData, company_name: e.target.value })}
                    placeholder="Contoh: Staffinc"
                    className="w-full rounded-xl border border-white/10 bg-slate-950/80 px-3.5 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none focus:ring-1 focus:ring-cyan-500 font-semibold"
                  />
                </div>
              </div>

              {/* Category & City */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Kategori Loker
                  </label>
                  <select
                    value={formData.category}
                    onChange={(e) => setFormData({ ...formData, category: e.target.value })}
                    className="w-full rounded-xl border border-white/10 bg-slate-950 px-3.5 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none focus:ring-1 focus:ring-cyan-500"
                  >
                    {SMART_JOB_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Kota / Wilayah Penempatan
                  </label>
                  <input
                    type="text"
                    value={formData.location_city}
                    onChange={(e) => setFormData({ ...formData, location_city: e.target.value })}
                    placeholder="Contoh: Kabupaten Bandung"
                    className="w-full rounded-xl border border-white/10 bg-slate-950/80 px-3.5 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none focus:ring-1 focus:ring-cyan-500"
                  />
                </div>
              </div>

              {/* Job Type & Quota */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Tipe Pekerjaan
                  </label>
                  <select
                    value={formData.job_type}
                    onChange={(e) => setFormData({ ...formData, job_type: e.target.value as JobType })}
                    className="w-full rounded-xl border border-white/10 bg-slate-950 px-3.5 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none focus:ring-1 focus:ring-cyan-500"
                  >
                    {SMART_JOB_TYPES.map((t) => (
                      <option key={t.value} value={t.value}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Estimasi Kuota (Orang)
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={formData.quota}
                    onChange={(e) => setFormData({ ...formData, quota: Math.max(1, parseInt(e.target.value || '1', 10)) })}
                    className="w-full rounded-xl border border-white/10 bg-slate-950/80 px-3.5 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none focus:ring-1 focus:ring-cyan-500"
                  />
                </div>
              </div>

              {/* Salary Min & Max */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Gaji Minimal (Rp) <span className="text-[10px] text-slate-400 font-normal">(0 = Dirahasiakan)</span>
                  </label>
                  <input
                    type="number"
                    step={100000}
                    value={formData.salary_min}
                    onChange={(e) => setFormData({ ...formData, salary_min: Math.max(0, parseInt(e.target.value || '0', 10)) })}
                    className="w-full rounded-xl border border-white/10 bg-slate-950/80 px-3.5 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none focus:ring-1 focus:ring-cyan-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Gaji Maksimal (Rp)
                  </label>
                  <input
                    type="number"
                    step={100000}
                    value={formData.salary_max}
                    onChange={(e) => setFormData({ ...formData, salary_max: Math.max(0, parseInt(e.target.value || '0', 10)) })}
                    className="w-full rounded-xl border border-white/10 bg-slate-950/80 px-3.5 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none focus:ring-1 focus:ring-cyan-500"
                  />
                </div>
              </div>

              {/* Apply URL & Contact Phone */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Link Pendaftaran Online
                  </label>
                  <input
                    type="text"
                    value={formData.application_url}
                    onChange={(e) => setFormData({ ...formData, application_url: e.target.value })}
                    placeholder="https://loker.staffinc.co/..."
                    className="w-full rounded-xl border border-white/10 bg-slate-950/80 px-3.5 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none focus:ring-1 focus:ring-cyan-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">
                    Nomor WhatsApp / Kontak HRD
                  </label>
                  <input
                    type="text"
                    value={formData.contact_phone}
                    onChange={(e) => setFormData({ ...formData, contact_phone: e.target.value })}
                    placeholder="+62 8111..."
                    className="w-full rounded-xl border border-white/10 bg-slate-950/80 px-3.5 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none focus:ring-1 focus:ring-cyan-500"
                  />
                </div>
              </div>

              {/* Description */}
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Deskripsi Pekerjaan (LOXER Tone)
                </label>
                <textarea
                  value={formData.description}
                  onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                  rows={4}
                  className="w-full rounded-xl border border-white/10 bg-slate-950/80 p-3 text-xs text-white focus:border-cyan-500 focus:outline-none focus:ring-1 focus:ring-cyan-500 leading-relaxed"
                />
              </div>

              {/* Requirements */}
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Kualifikasi & Persyaratan (Poin-poin)
                </label>
                <textarea
                  value={formData.requirements}
                  onChange={(e) => setFormData({ ...formData, requirements: e.target.value })}
                  rows={4}
                  className="w-full rounded-xl border border-white/10 bg-slate-950/80 p-3 text-xs text-white focus:border-cyan-500 focus:outline-none focus:ring-1 focus:ring-cyan-500 leading-relaxed font-mono text-[11px]"
                />
              </div>

              {/* Benefits */}
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Benefit & Fasilitas yang Ditawarkan
                </label>
                <textarea
                  value={formData.benefits}
                  onChange={(e) => setFormData({ ...formData, benefits: e.target.value })}
                  rows={3}
                  placeholder="BPJS Kesehatan, THR, dsb..."
                  className="w-full rounded-xl border border-white/10 bg-slate-950/80 p-3 text-xs text-white focus:border-cyan-500 focus:outline-none focus:ring-1 focus:ring-cyan-500 leading-relaxed"
                />
              </div>

              {/* AI Insight Box */}
              {formData.ai_notes && (
                <div className="rounded-xl border border-amber-500/20 bg-amber-500/10 p-3 text-xs text-amber-300 flex items-start gap-2.5">
                  <Bot className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <span className="font-bold">Catatan Analisis AI Gemini 3.8:</span>
                    <p className="text-[11px] text-amber-200/90 leading-relaxed">{formData.ai_notes}</p>
                  </div>
                </div>
              )}
            </div>

            {/* Right Column: Live LOXER Flyer Card Preview (5 cols) */}
            <div className="lg:col-span-5 space-y-4">
              <div className="rounded-2xl border border-cyan-500/30 bg-slate-900/90 p-5 shadow-2xl backdrop-blur-md sticky top-6 space-y-4">
                <div className="flex items-center justify-between pb-3 border-b border-white/10">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-cyan-400 flex items-center gap-1.5">
                    <Eye className="w-3.5 h-3.5" /> Live Card Preview di LOXER
                  </h4>
                  <span className="rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 px-2 py-0.5 text-[9px] font-bold">
                    Siap Tayang
                  </span>
                </div>

                {/* The Live Render Card */}
                <div className="relative overflow-hidden rounded-2xl border border-cyan-500/40 bg-gradient-to-b from-slate-900 to-slate-950 p-5 shadow-xl hover:border-cyan-400 transition-all duration-300 space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-500 to-blue-600 text-base font-black text-white shadow-md shadow-cyan-500/20">
                        {formData.company_name.slice(0, 2).toUpperCase() || 'LX'}
                      </div>
                      <div>
                        <div className="flex items-center gap-1.5">
                          <h4 className="text-xs font-bold text-white">
                            {formData.company_name || 'Nama Perusahaan'}
                          </h4>
                          <BadgeCheck className="w-3.5 h-3.5 text-cyan-400" />
                        </div>
                        <p className="text-[11px] text-slate-400 flex items-center gap-1 mt-0.5">
                          <MapPin className="w-3 h-3 text-cyan-400" />
                          <span>{formData.location_city || 'Lokasi Kerja'}</span>
                        </p>
                      </div>
                    </div>

                    <span className="rounded-full bg-cyan-500/20 border border-cyan-500/30 px-2.5 py-0.5 text-[10px] font-bold text-cyan-300">
                      ⭐ Mitra LOXER
                    </span>
                  </div>

                  {/* Title & Tags */}
                  <div>
                    <h3 className="text-base font-bold text-white hover:text-cyan-300 transition">
                      {formData.title || 'Judul Posisi Lowongan'}
                    </h3>
                    <div className="flex flex-wrap items-center gap-1.5 mt-2">
                      <span className="rounded-md bg-slate-800 border border-white/10 px-2 py-0.5 text-[10px] font-semibold text-sky-300">
                        {formData.category}
                      </span>
                      <span className="rounded-md bg-slate-800 border border-white/10 px-2 py-0.5 text-[10px] font-semibold text-cyan-300">
                        {JOB_TYPE_DISPLAY[formData.job_type] || formData.job_type}
                      </span>
                      <span className="rounded-md bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                        {formatAdSalary(formData.salary_min, formData.salary_max)}
                      </span>
                    </div>
                  </div>

                  {/* Description snippet */}
                  <p className="text-xs text-slate-300 line-clamp-3 leading-relaxed">
                    {formData.description || 'Deskripsi pekerjaan akan tampil di sini...'}
                  </p>

                  {/* Requirements Snippet */}
                  {formData.requirements && (
                    <div className="rounded-xl border border-white/5 bg-slate-950/60 p-3 space-y-1.5">
                      <p className="text-[11px] font-bold text-slate-300 flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5 text-cyan-400" /> Kualifikasi Utama:
                      </p>
                      <p className="text-[11px] text-slate-400 font-mono whitespace-pre-line line-clamp-4">
                        {formData.requirements}
                      </p>
                    </div>
                  )}

                  {/* Benefits Snippet */}
                  {formData.benefits && (
                    <div className="rounded-xl border border-white/5 bg-slate-950/60 p-2.5 text-[11px] text-emerald-300">
                      <strong className="text-white">Benefit: </strong>
                      <span className="whitespace-pre-line">{formData.benefits}</span>
                    </div>
                  )}

                  {/* Apply Actions */}
                  <div className="pt-2 flex items-center gap-2">
                    <button
                      type="button"
                      className="flex-1 rounded-xl bg-gradient-to-r from-sky-500 to-cyan-500 py-2 text-center text-xs font-bold text-white shadow-md shadow-cyan-500/20"
                    >
                      Lamar Sekarang
                    </button>
                    {formData.application_url && (
                      <a
                        href={formData.application_url}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded-xl border border-white/10 bg-slate-800 p-2 text-slate-300 hover:text-white"
                        title="Buka link pendaftaran"
                      >
                        <ExternalLink className="w-4 h-4" />
                      </a>
                    )}
                  </div>
                </div>

                {/* Original Flyer Image Preview */}
                {posterBase64 && showOriginalPoster && (
                  <div className="rounded-xl border border-white/10 bg-slate-950/60 p-3 space-y-2">
                    <p className="text-[11px] font-bold text-slate-400 flex items-center justify-between">
                      <span>Gambar Poster Asli (Input Visual):</span>
                      <span className="text-[10px] text-cyan-400 font-mono">OCR Visual Active</span>
                    </p>
                    <div className="max-h-72 overflow-y-auto rounded-lg border border-white/10 bg-black/50">
                      <img src={posterBase64} alt="Flyer Asli" className="w-full object-contain" />
                    </div>
                  </div>
                )}

                {/* Final Publish CTA */}
                <button
                  onClick={handlePublish}
                  disabled={isPublishing}
                  className="w-full flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 via-teal-500 to-cyan-500 py-3 text-xs font-bold text-white shadow-lg shadow-emerald-500/25 transition-all hover:scale-[1.01] active:scale-[0.99] disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  {isPublishing ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      <span>Mempublikasikan ke Portal LOXER...</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-4 h-4 text-amber-300 animate-pulse" />
                      <span>🚀 Publikasikan Iklan ke LOXER Sekarang</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}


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

export function AdminJobAdsCatalogSection({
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

