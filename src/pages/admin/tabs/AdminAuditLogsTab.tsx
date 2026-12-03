import {
  Pagination,
  SkeletonBlock,
} from '../adminShared';
import {
  useEffect,
  useState } from 'react';
import {
  FileText,
  Filter,
  } from 'lucide-react';
import { supabase } from '../../../lib/supabase';
import { AuditLog } from '../../../lib/types';
import {
  ACTION_COLORS,
  PAGE_SIZE,
  classNames,
} from '../adminHelpers';

export default function AdminAuditLogsTab() {
  const [loading, setLoading] = useState(true);
  const [rows, setRows] = useState<AuditLog[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [actionFilter, setActionFilter] = useState('all');
  const [targetFilter, setTargetFilter] = useState('all');
  const [adminFilter, setAdminFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  useEffect(() => {
    const fetchLogs = async () => {
      if (!supabase) return;
      setLoading(true);
      const from = (page - 1) * PAGE_SIZE;
      const to = from + PAGE_SIZE - 1;

      let query = supabase.from('audit_logs').select('*', { count: 'exact' }).order('created_at', { ascending: false });

      if (actionFilter !== 'all') query = query.eq('action', actionFilter);
      if (targetFilter !== 'all') query = query.eq('target_type', targetFilter);
      if (adminFilter.trim()) query = query.ilike('admin_email', `%${adminFilter.trim()}%`);
      if (dateFrom) query = query.gte('created_at', `${dateFrom}T00:00:00`);
      if (dateTo) query = query.lte('created_at', `${dateTo}T23:59:59`);

      const { data, count, error } = await query.range(from, to);
      if (error) {
        setRows([]);
        setTotal(0);
        setLoading(false);
        return;
      }

      setRows((data || []) as AuditLog[]);
      setTotal(count || 0);
      setLoading(false);
    };
    fetchLogs();
  }, [page, actionFilter, targetFilter, adminFilter, dateFrom, dateTo]);

  const hasActiveFilters = actionFilter !== 'all' || targetFilter !== 'all' || adminFilter || dateFrom || dateTo;

  return (
    <section className="space-y-4">
      {/* Filter Card */}
      <div className="rounded-2xl border border-white/10 bg-slate-900/90 backdrop-blur-xl p-4 sm:p-5 shadow-lg">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <span className="p-1.5 rounded-lg bg-cyan-500/10 text-cyan-400 border border-cyan-500/20">
              <Filter className="w-4 h-4" />
            </span>
            <p className="text-sm font-semibold text-white">Filter Audit Log</p>
            <span className="text-xs text-slate-500">({total} total record)</span>
          </div>
          {hasActiveFilters && (
            <button
              type="button"
              onClick={() => {
                setActionFilter('all');
                setTargetFilter('all');
                setAdminFilter('');
                setDateFrom('');
                setDateTo('');
                setPage(1);
              }}
              className="text-xs text-cyan-400 hover:text-cyan-300 font-medium underline cursor-pointer"
            >
              Reset Filter
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 text-xs">
          <div>
            <label className="block text-[11px] font-medium text-slate-400 mb-1">Aksi Admin</label>
            <select
              value={actionFilter}
              onChange={(e) => {
                setActionFilter(e.target.value);
                setPage(1);
              }}
              className="w-full rounded-xl border border-white/10 bg-slate-950 px-3 py-2 text-slate-200 focus:outline-none focus:border-cyan-500 cursor-pointer"
            >
              <option value="all">Semua Aksi</option>
              {Object.keys(ACTION_COLORS).map((key) => (
                <option key={key} value={key}>
                  {key}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-400 mb-1">Target Entitas</label>
            <select
              value={targetFilter}
              onChange={(e) => {
                setTargetFilter(e.target.value);
                setPage(1);
              }}
              className="w-full rounded-xl border border-white/10 bg-slate-950 px-3 py-2 text-slate-200 focus:outline-none focus:border-cyan-500 cursor-pointer"
            >
              <option value="all">Semua Target</option>
              <option value="user">User</option>
              <option value="job">Job</option>
              <option value="company">Company</option>
              <option value="application">Application</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-400 mb-1">Email Admin</label>
            <input
              value={adminFilter}
              onChange={(e) => {
                setAdminFilter(e.target.value);
                setPage(1);
              }}
              placeholder="Cari email admin..."
              className="w-full rounded-xl border border-white/10 bg-slate-950 px-3 py-2 text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
            />
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-400 mb-1">Dari Tanggal</label>
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(1);
              }}
              className="w-full rounded-xl border border-white/10 bg-slate-950 px-3 py-2 text-slate-200 focus:outline-none focus:border-cyan-500"
            />
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-400 mb-1">Sampai Tanggal</label>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setPage(1);
              }}
              className="w-full rounded-xl border border-white/10 bg-slate-950 px-3 py-2 text-slate-200 focus:outline-none focus:border-cyan-500"
            />
          </div>
        </div>
      </div>

      {/* Table Container with Horizontal Scroll */}
      <div className="overflow-x-auto rounded-2xl border border-white/10 bg-slate-900/90 shadow-xl scrollbar-thin scrollbar-thumb-slate-700">
        {loading ? (
          <div className="space-y-3 p-4 sm:p-6">
            <SkeletonBlock className="h-10" />
            <SkeletonBlock className="h-10" />
            <SkeletonBlock className="h-10" />
          </div>
        ) : rows.length === 0 ? (
          <div className="py-14 px-4 text-center">
            <FileText className="w-10 h-10 mx-auto mb-2 opacity-30 text-cyan-400" />
            <p className="font-semibold text-slate-300 text-sm">Tidak ada riwayat audit log yang cocok</p>
            <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
              {hasActiveFilters
                ? 'Coba sesuaikan filter atau reset untuk melihat semua riwayat aktivitas.'
                : 'Aktivitas administratif seperti penyesuaian role, moderasi, atau perubahan entitas akan otomatis tercatat di sini.'}
            </p>
          </div>
        ) : (
          <table className="w-full text-sm min-w-[760px]">
            <thead className="bg-slate-950/80 text-[11px] font-semibold uppercase tracking-wider text-slate-400 border-b border-white/10">
              <tr>
                <th className="px-4 py-3 text-left w-44">Waktu</th>
                <th className="px-4 py-3 text-left w-52">Admin</th>
                <th className="px-4 py-3 text-left w-44">Aksi</th>
                <th className="px-4 py-3 text-left w-32">Target</th>
                <th className="px-4 py-3 text-left">Detail Payload</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {rows.map((row, idx) => (
                <tr
                  key={row.id}
                  className={`text-slate-300 transition-colors ${
                    idx % 2 === 0 ? '!bg-[#0b1329] hover:!bg-[#1e2c4d]' : '!bg-[#162038] hover:!bg-[#1e2c4d]'
                  }`}
                >
                  <td className="px-4 py-3 text-xs text-slate-400 whitespace-nowrap font-mono">
                    {new Date(row.created_at).toLocaleString('id-ID', {
                      year: 'numeric',
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}
                  </td>
                  <td className="px-4 py-3 text-xs font-medium text-slate-200 truncate max-w-[200px]" title={row.admin_email || row.admin_id}>
                    {row.admin_email || row.admin_id}
                  </td>
                  <td className="px-4 py-3">
                    <span className={classNames('inline-block rounded-md px-2.5 py-1 text-[11px] font-semibold border border-current/20', ACTION_COLORS[row.action] || 'bg-slate-500/20 text-slate-200')}>
                      {row.action}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs capitalize text-slate-300">
                    <span className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 font-medium">
                      {row.target_type}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-400 font-mono truncate max-w-[280px]" title={row.detail || '-'}>
                    {row.detail || '-'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <Pagination page={page} total={total} onChange={setPage} />
    </section>
  );
}
