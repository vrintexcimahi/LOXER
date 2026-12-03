import {
  useEffect,
  useState } from 'react';
import {
  BadgeCheck,
  Briefcase,
  Building,
  Building2,
  CheckCircle2,
  FileText,
  RefreshCw,
  UserCheck,
  Users,
  Clock,
  } from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import { formatDayLabel,
  formatRelativeTime,
  toISODateOnly } from '../../../lib/adminUtils';
import { AdminStats,
  ChartDataPoint,
  UserRole } from '../../../lib/types';
import { SkeletonBlock } from '../adminShared';
import {
  STATUS_COLORS,
  classNames,
  getDateNDaysAgo,
  type ToastType,
} from '../adminHelpers';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Funnel,
  FunnelChart,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

export default function AdminOverviewTab({
  adminId,
  adminEmail,
  onToast,
}: {
  adminId: string;
  adminEmail: string;
  onToast: (type: ToastType, message: string) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [period, setPeriod] = useState<7 | 30 | 90>(30);
  const [stats, setStats] = useState<AdminStats>({
    totalUsers: 0,
    totalSeekers: 0,
    totalEmployers: 0,
    totalJobs: 0,
    activeJobs: 0,
    totalApplications: 0,
    pendingApplications: 0,
    totalCompanies: 0,
    verifiedCompanies: 0,
    newUsersToday: 0,
    newJobsToday: 0,
    newApplicationsToday: 0,
  });
  const [trendData, setTrendData] = useState<ChartDataPoint[]>([]);
  const [applicationStatus, setApplicationStatus] = useState<Array<{ name: string; value: number; color: string }>>([]);
  const [topCategories, setTopCategories] = useState<Array<{ category: string; total: number }>>([]);
  const [recentActivities, setRecentActivities] = useState<Array<{ type: string; description: string; at: string }>>([]);
  const [heatMapData, setHeatMapData] = useState<Array<{ date: string; value: number }>>([]);
  const [funnelData, setFunnelData] = useState<Array<{ name: string; value: number; fill: string }>>([]);
  const [hiredRejectedData, setHiredRejectedData] = useState<Array<{ week: string; hired: number; rejected: number }>>([]);

  useEffect(() => {
    let active = true;
    const fetchData = async () => {
      if (!supabase) {
        setLoading(false);
        setError('Supabase belum dikonfigurasi.');
        return;
      }

      setLoading(true);
      setError('');
      const startDate = getDateNDaysAgo(period - 1).toISOString();

      const [usersRes, jobsRes, appsRes, companiesRes, recentUsersRes, recentJobsRes, recentAppsRes] = await Promise.all([
        supabase.from('users_meta').select('id, role, created_at').gte('created_at', startDate),
        supabase.from('job_listings').select('id, status, created_at, category, title, company_id').gte('created_at', startDate),
        supabase.from('applications').select('id, status, applied_at, job_id').gte('applied_at', startDate),
        supabase.from('companies').select('id, verified, created_at'),
        supabase.from('users_meta').select('id, email, role, created_at').order('created_at', { ascending: false }).limit(5),
        supabase.from('job_listings').select('id, title, created_at, company_id').order('created_at', { ascending: false }).limit(5),
        supabase.from('applications').select('id, applied_at, job_id').order('applied_at', { ascending: false }).limit(5),
      ]);

      if (!active) return;

      if (usersRes.error || jobsRes.error || appsRes.error || companiesRes.error) {
        setError('Gagal memuat data overview admin.');
        setLoading(false);
        return;
      }

      const usersRows = (usersRes.data || []) as Array<{ id: string; role: UserRole; created_at: string }>;
      const jobsRows = (jobsRes.data || []) as Array<{
        id: string;
        status: string;
        created_at: string;
        category?: string | null;
        title?: string | null;
        company_id?: string | null;
      }>;
      const appRows = (appsRes.data || []) as Array<{ id: string; status: string; applied_at: string; job_id?: string | null }>;
      const companiesRows = (companiesRes.data || []) as Array<{ id: string; verified: boolean; created_at: string }>;

      const today = toISODateOnly(new Date());
      const totalUsers = usersRows.length;
      const totalSeekers = usersRows.filter((u) => u.role === 'seeker').length;
      const totalEmployers = usersRows.filter((u) => u.role === 'employer').length;
      const totalJobs = jobsRows.length;
      const activeJobs = jobsRows.filter((j) => j.status === 'active').length;
      const totalApplications = appRows.length;
      const pendingApplications = appRows.filter((a) => a.status === 'applied' || a.status === 'reviewed').length;
      const totalCompanies = companiesRows.length;
      const verifiedCompanies = companiesRows.filter((c) => c.verified).length;

      const newUsersToday = usersRows.filter((u) => toISODateOnly(u.created_at) === today).length;
      const newJobsToday = jobsRows.filter((j) => toISODateOnly(j.created_at) === today).length;
      const newApplicationsToday = appRows.filter((a) => toISODateOnly(a.applied_at) === today).length;

      setStats({
        totalUsers,
        totalSeekers,
        totalEmployers,
        totalJobs,
        activeJobs,
        totalApplications,
        pendingApplications,
        totalCompanies,
        verifiedCompanies,
        newUsersToday,
        newJobsToday,
        newApplicationsToday,
      });

      const series: ChartDataPoint[] = Array.from({ length: period }, (_, idx) => {
        const date = getDateNDaysAgo(period - idx - 1);
        return {
          date: formatDayLabel(date),
          seekers: 0,
          employers: 0,
          jobs: 0,
          applications: 0,
        };
      });

      const dateIndexMap = new Map(series.map((item, idx) => [item.date, idx]));

      usersRows.forEach((row) => {
        const key = formatDayLabel(row.created_at);
        const idx = dateIndexMap.get(key);
        if (idx === undefined) return;
        if (row.role === 'seeker') series[idx].seekers += 1;
        if (row.role === 'employer') series[idx].employers += 1;
      });

      jobsRows.forEach((row) => {
        const key = formatDayLabel(row.created_at);
        const idx = dateIndexMap.get(key);
        if (idx === undefined) return;
        series[idx].jobs += 1;
      });

      appRows.forEach((row) => {
        const key = formatDayLabel(row.applied_at);
        const idx = dateIndexMap.get(key);
        if (idx === undefined) return;
        series[idx].applications += 1;
      });

      setTrendData(series);

      const statusMap = new Map<string, number>();
      appRows.forEach((row) => statusMap.set(row.status, (statusMap.get(row.status) || 0) + 1));
      setApplicationStatus(
        Object.entries(STATUS_COLORS).map(([status, color]) => ({
          name: status,
          value: statusMap.get(status) || 0,
          color,
        }))
      );

      const categoryMap = new Map<string, number>();
      jobsRows.forEach((job) => {
        const category = (job.category || 'Lainnya').trim() || 'Lainnya';
        categoryMap.set(category, (categoryMap.get(category) || 0) + 1);
      });
      setTopCategories(
        Array.from(categoryMap.entries())
          .map(([category, total]) => ({ category, total }))
          .sort((a, b) => b.total - a.total)
          .slice(0, 5)
      );

      const companyIds = (recentJobsRes.data || [])
        .map((row) => row.company_id)
        .filter((id): id is string => typeof id === 'string');
      const jobIds = (recentAppsRes.data || [])
        .map((row) => row.job_id)
        .filter((id): id is string => typeof id === 'string');

      const [companyNameRes, recentJobNameRes] = await Promise.all([
        companyIds.length
          ? supabase.from('companies').select('id, name').in('id', companyIds)
          : Promise.resolve({ data: [], error: null } as { data: Array<{ id: string; name: string }>; error: null }),
        jobIds.length
          ? supabase.from('job_listings').select('id, title').in('id', jobIds)
          : Promise.resolve({ data: [], error: null } as { data: Array<{ id: string; title: string }>; error: null }),
      ]);

      const companyMap = new Map((companyNameRes.data || []).map((row) => [row.id, row.name]));
      const jobMap = new Map((recentJobNameRes.data || []).map((row) => [row.id, row.title]));

      const activities = [
        ...(recentUsersRes.data || []).map((row) => ({
          type: 'user',
          description: `User baru: ${row.email}`,
          at: row.created_at,
        })),
        ...(recentJobsRes.data || []).map((row) => ({
          type: 'job',
          description: `Lowongan baru: ${row.title || '-'} — ${companyMap.get(row.company_id || '') || 'Perusahaan'}`,
          at: row.created_at,
        })),
        ...(recentAppsRes.data || []).map((row) => ({
          type: 'application',
          description: `Lamaran baru ke: ${jobMap.get(row.job_id || '') || 'Lowongan'}`,
          at: row.applied_at,
        })),
      ]
        .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
        .slice(0, 10);
      setRecentActivities(activities);

      const heatData = series.map((item) => ({
        date: item.date,
        value: item.seekers + item.employers + item.jobs + item.applications,
      }));
      setHeatMapData(heatData);

      const reviewed = statusMap.get('reviewed') || 0;
      const shortlisted = statusMap.get('shortlisted') || 0;
      const interview = statusMap.get('interview_scheduled') || 0;
      const hired = statusMap.get('hired') || 0;
      setFunnelData([
        { name: 'Lamaran Masuk', value: totalApplications, fill: '#06b6d4' },
        { name: 'Ditinjau', value: reviewed, fill: '#3b82f6' },
        { name: 'Shortlisted', value: shortlisted, fill: '#8b5cf6' },
        { name: 'Interview', value: interview, fill: '#f59e0b' },
        { name: 'Hired', value: hired, fill: '#10b981' },
      ]);

      const weeklyMap = new Map<string, { hired: number; rejected: number }>();
      appRows.forEach((row) => {
        const date = new Date(row.applied_at);
        const monday = new Date(date);
        monday.setDate(date.getDate() - ((date.getDay() + 6) % 7));
        monday.setHours(0, 0, 0, 0);
        const key = monday.toLocaleDateString('id-ID', { day: '2-digit', month: 'short' });
        if (!weeklyMap.has(key)) weeklyMap.set(key, { hired: 0, rejected: 0 });
        if (row.status === 'hired') weeklyMap.get(key)!.hired += 1;
        if (row.status === 'rejected') weeklyMap.get(key)!.rejected += 1;
      });
      setHiredRejectedData(Array.from(weeklyMap.entries()).map(([week, data]) => ({ week, ...data })));

      setLoading(false);
    };

    fetchData();

    if (!supabase) return;
    const channel = supabase
      .channel('admin-monitor')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'applications' }, fetchData)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'job_listings' }, fetchData)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'users_meta' }, fetchData)
      .subscribe();

    return () => {
      active = false;
      channel.unsubscribe();
    };
  }, [period, adminId, adminEmail, onToast]);

  const statCards = [
    { label: 'Total User', value: stats.totalUsers, today: stats.newUsersToday, Icon: Users, color: 'text-sky-400' },
    { label: 'Seeker', value: stats.totalSeekers, today: stats.newUsersToday, Icon: UserCheck, color: 'text-cyan-400' },
    { label: 'Employer (Perusahaan)', value: stats.totalEmployers, today: stats.newUsersToday, Icon: Building2, color: 'text-teal-400' },
    { label: 'Total Lowongan', value: stats.totalJobs, today: stats.newJobsToday, Icon: Briefcase, color: 'text-sky-400' },
    { label: 'Lowongan Aktif', value: stats.activeJobs, today: stats.newJobsToday, Icon: CheckCircle2, color: 'text-emerald-400' },
    { label: 'Total Lamaran', value: stats.totalApplications, today: stats.newApplicationsToday, Icon: FileText, color: 'text-cyan-400' },
    { label: 'Total Perusahaan', value: stats.totalCompanies, today: 0, Icon: Building, color: 'text-sky-400' },
    { label: 'Perusahaan Verified', value: stats.verifiedCompanies, today: 0, Icon: BadgeCheck, color: 'text-emerald-400' },
    { label: 'Lamaran Menunggu', value: stats.pendingApplications, today: 0, Icon: Clock, color: 'text-amber-400' },
  ];

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-bold">Monitoring Platform</h2>
        <div className="rounded-lg border border-white/10 bg-slate-900 p-1 text-xs">
          {[7, 30, 90].map((value) => (
            <button
              key={value}
              onClick={() => setPeriod(value as 7 | 30 | 90)}
              className={classNames(
                'rounded-md px-3 py-1.5 transition-colors',
                period === value ? 'bg-cyan-500/20 text-cyan-300 font-bold border border-cyan-500/30' : 'text-slate-400 hover:text-white'
              )}
            >
              {value} hari
            </button>
          ))}
        </div>
      </div>

      {error ? (
        <div className="rounded-xl border border-red-400/30 bg-red-500/10 p-4 text-sm text-red-200">{error}</div>
      ) : null}

      <div className="grid grid-cols-3 gap-2 sm:gap-3.5 lg:gap-4">
        {loading
          ? Array.from({ length: 9 }).map((_, idx) => <SkeletonBlock key={idx} className="h-[92px] sm:h-[110px] rounded-xl" />)
          : statCards.map(({ label, value, today, Icon, color }) => (
              <div
                key={label}
                className="group relative overflow-hidden rounded-xl border border-sky-500/20 bg-slate-900/90 p-2.5 sm:p-4 hover:border-sky-500/40 hover:bg-slate-900 transition-all shadow-md shadow-slate-950/40 flex flex-col justify-between"
              >
                <div className="flex items-center justify-between gap-1 mb-1 sm:mb-2">
                  <span className="text-[10px] sm:text-xs font-semibold text-slate-300 truncate" title={label}>
                    {label}
                  </span>
                  <div className="flex h-5 w-5 sm:h-7 sm:w-7 items-center justify-center rounded-lg bg-sky-500/10 border border-sky-500/20 shrink-0">
                    <Icon className={classNames('h-3 w-3 sm:h-4 sm:w-4', color)} />
                  </div>
                </div>
                <div>
                  <p className="text-base sm:text-2xl lg:text-3xl font-bold text-white tracking-tight">
                    {value.toLocaleString('id-ID')}
                  </p>
                  <p className="mt-0.5 sm:mt-1 text-[9px] sm:text-xs text-sky-300/70 truncate">
                    +{today.toLocaleString('id-ID')} hari ini
                  </p>
                </div>
              </div>
            ))}
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-5">
        <div className="rounded-xl border border-white/10 bg-slate-900 p-4 xl:col-span-3">
          <p className="mb-3 text-sm font-semibold text-slate-200">Tren Pendaftaran User</p>
          {loading ? (
            <SkeletonBlock className="h-[300px]" />
          ) : (
            <div className="h-[300px]">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={trendData}>
                  <defs>
                    <linearGradient id="seekerGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#06b6d4" stopOpacity={0.6} />
                      <stop offset="95%" stopColor="#06b6d4" stopOpacity={0.05} />
                    </linearGradient>
                    <linearGradient id="employerGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#8b5cf6" stopOpacity={0.55} />
                      <stop offset="95%" stopColor="#8b5cf6" stopOpacity={0.05} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="#334155" strokeDasharray="3 3" />
                  <XAxis dataKey="date" stroke="#94a3b8" />
                  <YAxis stroke="#94a3b8" />
                  <Tooltip />
                  <Legend />
                  <Area type="monotone" dataKey="seekers" stroke="#06b6d4" fill="url(#seekerGradient)" name="Seeker" />
                  <Area type="monotone" dataKey="employers" stroke="#8b5cf6" fill="url(#employerGradient)" name="Employer" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-white/10 bg-slate-900 p-4 xl:col-span-2">
          <p className="mb-3 text-sm font-semibold text-slate-200">Lowongan vs Lamaran Harian</p>
          {loading ? (
            <SkeletonBlock className="h-[300px]" />
          ) : (
            <div className="h-[300px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={trendData}>
                  <CartesianGrid stroke="#334155" strokeDasharray="3 3" />
                  <XAxis dataKey="date" stroke="#94a3b8" />
                  <YAxis stroke="#94a3b8" />
                  <Tooltip />
                  <Legend />
                  <Bar dataKey="jobs" fill="#22c55e" name="Lowongan" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="applications" fill="#f97316" name="Lamaran" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-white/10 bg-slate-900 p-4">
          <p className="mb-3 text-sm font-semibold text-slate-200">Distribusi Status Lamaran</p>
          {loading ? (
            <SkeletonBlock className="h-[300px]" />
          ) : (
            <div className="h-[300px]">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={applicationStatus} dataKey="value" nameKey="name" outerRadius={100} label>
                    {applicationStatus.map((entry) => (
                      <Cell key={entry.name} fill={entry.color} />
                    ))}
                  </Pie>
                  <Tooltip />
                  <Legend />
                </PieChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-white/10 bg-slate-900 p-4">
          <p className="mb-3 text-sm font-semibold text-slate-200">Top 5 Kategori Lowongan</p>
          {loading ? (
            <SkeletonBlock className="h-[300px]" />
          ) : (
            <div className="h-[300px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={topCategories} layout="vertical">
                  <CartesianGrid stroke="#334155" strokeDasharray="3 3" />
                  <XAxis type="number" stroke="#94a3b8" />
                  <YAxis dataKey="category" type="category" stroke="#94a3b8" width={130} />
                  <Tooltip />
                  <Bar dataKey="total" fill="#06b6d4" radius={[0, 6, 6, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <div className="rounded-xl border border-white/10 bg-slate-900 p-4 xl:col-span-2">
          <div className="mb-3 flex items-center justify-between">
            <p className="text-sm font-semibold text-slate-200">Aktivitas Terbaru</p>
            <button
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2 py-1 text-xs text-slate-300 hover:text-white"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              refresh
            </button>
          </div>
          {loading ? (
            <SkeletonBlock className="h-[240px]" />
          ) : (
            <div className="overflow-x-auto rounded-lg border border-white/10">
              <table className="w-full text-sm">
                <thead className="bg-slate-800/70 text-slate-400">
                  <tr>
                    <th className="px-4 py-2 text-left">Aktivitas</th>
                    <th className="px-4 py-2 text-left">Waktu</th>
                  </tr>
                </thead>
                <tbody>
                  {recentActivities.map((item, idx) => (
                    <tr
                      key={`${item.type}-${idx}`}
                      className={`border-t border-white/5 text-slate-200 transition-colors ${
                        idx % 2 === 0 ? '!bg-[#0b1329] hover:!bg-[#1e2c4d]' : '!bg-[#162038] hover:!bg-[#1e2c4d]'
                      }`}
                    >
                      <td className="px-4 py-2">{item.description}</td>
                      <td className="px-4 py-2 text-slate-400">{formatRelativeTime(item.at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="space-y-4 rounded-xl border border-white/10 bg-slate-900 p-4">
          <p className="text-sm font-semibold text-slate-200">Monitoring Real-time</p>
          {loading ? (
            <SkeletonBlock className="h-[240px]" />
          ) : (
            <div className="grid grid-cols-10 gap-1">
              {heatMapData.map((item) => (
                <div
                  key={item.date}
                  title={`${item.date}: ${item.value} aktivitas`}
                  className={classNames(
                    'h-4 rounded',
                    item.value === 0
                      ? 'bg-slate-800'
                      : item.value <= 5
                        ? 'bg-cyan-900'
                        : item.value <= 20
                          ? 'bg-cyan-700'
                          : 'bg-cyan-500'
                  )}
                />
              ))}
            </div>
          )}

          <div className="h-[200px]">
            <ResponsiveContainer width="100%" height="100%">
              <FunnelChart>
                <Tooltip />
                <Funnel dataKey="value" data={funnelData} isAnimationActive />
              </FunnelChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-white/10 bg-slate-900 p-4">
        <p className="mb-3 text-sm font-semibold text-slate-200">Rasio Hired vs Rejected per Minggu</p>
        {loading ? (
          <SkeletonBlock className="h-[250px]" />
        ) : (
          <div className="h-[250px]">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={hiredRejectedData}>
                <CartesianGrid stroke="#334155" strokeDasharray="3 3" />
                <XAxis dataKey="week" stroke="#94a3b8" />
                <YAxis stroke="#94a3b8" />
                <Tooltip />
                <Legend />
                <Line dataKey="hired" stroke="#10b981" name="Hired" strokeWidth={2} />
                <Line dataKey="rejected" stroke="#ef4444" name="Rejected" strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </section>
  );
}
