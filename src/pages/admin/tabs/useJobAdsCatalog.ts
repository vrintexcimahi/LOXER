import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../../../lib/supabase';
import { fetchUnifiedJobs } from '../../../services/careerjetService';
import { Company, JobStatus, JobType } from '../../../lib/types';
import { getFirstValue, type ToastType } from '../adminHelpers';

export type CompanyWithStats = Company & {
  owner_email?: string;
  active_jobs?: number;
  total_jobs?: number;
};

export type JobAdWithCompany = {
  id: string;
  title: string;
  category?: string;
  location_city?: string;
  job_type?: JobType | string;
  salary_min?: number | null;
  salary_max?: number | null;
  salary_text?: string;
  description?: string;
  requirements?: string;
  benefits?: string;
  quota?: number;
  status: JobStatus | string;
  created_at: string;
  expires_at?: string;
  updated_at?: string;
  company_id?: string;
  company_name?: string;
  companies?: Company | null;
  applicant_count?: number;
  is_internal?: boolean;
  site?: string;
  source?: string;
  external_url?: string;
  poster_url?: string;
  application_url?: string;
};


export interface PartnerFeedJobItem {
  title?: string;
  company?: string;
  category?: string;
  locations?: string;
  salary?: string;
  salary_min?: number;
  salary_max?: number;
  description?: string;
  date?: string;
  url?: string;
  site?: string;
  source?: string;
  is_internal?: boolean;
  job_id?: string;
}

export function useJobAdsCatalog(onToast: (type: ToastType, message: string) => void) {
  const [jobAds, setJobAds] = useState<JobAdWithCompany[]>([]);
  const [jobAdsLoading, setJobAdsLoading] = useState(false);
  const onToastRef = useRef(onToast);
  useEffect(() => {
    onToastRef.current = onToast;
  }, [onToast]);

  const fetchJobAds = useCallback(async () => {
    if (!supabase) return;
    setJobAdsLoading(true);
    try {
      const [adsRes, appsRes, unifiedPayload] = await Promise.all([
        supabase
          .from('job_listings')
          .select(
            'id, title, category, location_city, job_type, status, salary_min, salary_max, quota, description, requirements, benefits, poster_url, application_url, created_at, expires_at, company_id, companies(*)'
          )
          .order('created_at', { ascending: false }),
        supabase.from('applications').select('job_id'),
        fetchUnifiedJobs({ provider: 'all', limit: 500 }).catch((err) => {
          console.warn('[useJobAdsCatalog] fetchUnifiedJobs fallback:', err);
          return { jobs: [], hits: 0 };
        }),
      ]);

      if (adsRes.error) {
        onToastRef.current('error', `Gagal memuat katalog iklan loker: ${adsRes.error.message}`);
        setJobAdsLoading(false);
        return;
      }

      const appCounts: Record<string, number> = {};
      (appsRes.data || []).forEach((a) => {
        if (a.job_id) {
          appCounts[a.job_id] = (appCounts[a.job_id] || 0) + 1;
        }
      });

      // Internal jobs with DB linkage & management capabilities
      const internalJobMap = new Map<string, JobAdWithCompany>();
      const rawAds = (adsRes.data || []) as unknown as (Omit<JobAdWithCompany, 'companies'> & { companies?: Company | Company[] | null })[];
      const internalJobsList: JobAdWithCompany[] = rawAds.map((j) => {
        const comp = getFirstValue(j.companies) || null;
        const mapped: JobAdWithCompany = {
          ...j,
          companies: comp,
          company_name: comp?.name || 'Mitra LOXER',
          applicant_count: appCounts[j.id] || 0,
          is_internal: true,
          site: 'LOXER Mitra',
          source: 'LOXER Verified Employer',
          external_url: `/seeker/browse?job_id=${j.id}`,
        };
        internalJobMap.set(j.id, mapped);
        return mapped;
      });

      // External / Partner feed jobs (Careerjet Regional, Facebook Group, etc.)
      const unifiedJobs = (Array.isArray(unifiedPayload?.jobs) ? unifiedPayload.jobs : []) as PartnerFeedJobItem[];
      const externalJobsList: JobAdWithCompany[] = [];

      unifiedJobs.forEach((uj: PartnerFeedJobItem, idx: number) => {
        if (uj.is_internal && uj.job_id && internalJobMap.has(uj.job_id)) {
          return;
        }

        const compName = uj.company || 'Perusahaan Global';
        let inferredCategory = 'Teknologi & IT';
        const titleLower = (uj.title || '').toLowerCase();
        if (titleLower.includes('design') || titleLower.includes('ui/ux') || titleLower.includes('art') || titleLower.includes('grafis')) {
          inferredCategory = 'Desain & Kreatif';
        } else if (titleLower.includes('marketing') || titleLower.includes('seo') || titleLower.includes('sales') || titleLower.includes('growth') || titleLower.includes('pemasaran')) {
          inferredCategory = 'Pemasaran & Digital';
        } else if (titleLower.includes('hr') || titleLower.includes('recruiter') || titleLower.includes('people') || titleLower.includes('talent') || titleLower.includes('admin')) {
          inferredCategory = 'Admin & Operasional';
        } else if (titleLower.includes('manager') || titleLower.includes('lead') || titleLower.includes('director') || titleLower.includes('leiter')) {
          inferredCategory = 'Manajemen & Bisnis';
        } else if (titleLower.includes('engineer') || titleLower.includes('developer') || titleLower.includes('tech') || titleLower.includes('informatik') || titleLower.includes('software')) {
          inferredCategory = 'Teknologi & IT';
        } else {
          inferredCategory = 'Umum';
        }

        const extCompId = `partner-${compName.toLowerCase().replace(/[^a-z0-9]/g, '-')}`;
        const extJobId = uj.job_id || `ext-${idx}-${(uj.url || uj.title || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 16)}`;

        const extJob: JobAdWithCompany = {
          id: extJobId,
          company_id: extCompId,
          company_name: compName,
          title: uj.title || 'Lowongan Pekerjaan',
          category: inferredCategory,
          location_city: uj.locations || 'Remote / Global',
          job_type: 'full-time',
          salary_min: uj.salary_min || null,
          salary_max: uj.salary_max || null,
          salary_text: uj.salary || 'Kompetitif / Sesuai Pengalaman',
          description: uj.description || '',
          requirements: 'Kualifikasi lengkap dan tata cara pendaftaran dapat dilihat langsung di tautan sumber resmi mitra.',
          benefits: '',
          quota: 0,
          status: 'active',
          created_at: uj.date || new Date().toISOString(),
          companies: {
            id: extCompId,
            user_id: '',
            name: compName,
            industry: inferredCategory,
            city: uj.locations || 'Global',
            logo_url: '',
            description: `Perusahaan mitra LOXER: ${compName}`,
            website: uj.url || '',
            employee_count: '10-50',
            verified: true,
            created_at: uj.date || new Date().toISOString(),
            updated_at: uj.date || new Date().toISOString(),
          },
          applicant_count: 0,
          is_internal: false,
          site: uj.site || 'Mitra Eksternal',
          source: uj.source || 'Partner Feed',
          external_url: uj.url,
        };

        externalJobsList.push(extJob);
      });

      const combined = [...internalJobsList, ...externalJobsList];
      setJobAds(combined);
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : 'Terjadi kesalahan';
      onToastRef.current('error', `Terjadi kesalahan saat memuat iklan: ${errMsg}`);
    } finally {
      setJobAdsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchJobAds();
  }, [fetchJobAds]);

  return { jobAds, setJobAds, jobAdsLoading, fetchJobAds };
}

export const JOB_TYPE_DISPLAY: Record<string, string> = {
  'full-time': 'Full Time',
  'part-time': 'Part Time',
  contract: 'Kontrak',
  freelance: 'Freelance',
  internship: 'Magang',
};

export const SMART_JOB_CATEGORIES = [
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

export const SMART_JOB_TYPES: { value: JobType; label: string }[] = [
  { value: 'full-time', label: 'Purna Waktu (Full Time)' },
  { value: 'part-time', label: 'Paruh Waktu (Part Time)' },
  { value: 'contract', label: 'Kontrak' },
  { value: 'freelance', label: 'Lepas Waktu (Freelance)' },
  { value: 'internship', label: 'Magang (Internship)' },
];


