import { ChevronLeft, ChevronRight } from 'lucide-react';
import { classNames, pageCount, type ToastState } from './adminHelpers';

export function SkeletonBlock({ className }: { className: string }) {
  return <div className={classNames('animate-pulse rounded-xl bg-slate-800/80', className)} />;
}

export function AdminToast({ toast, onClose }: { toast: ToastState | null; onClose: () => void }) {
  if (!toast) return null;
  const palette =
    toast.type === 'success'
      ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-200'
      : toast.type === 'error'
        ? 'bg-red-500/20 border-red-400/40 text-red-200'
        : 'bg-cyan-500/20 border-cyan-400/40 text-cyan-100';

  return (
    <div className="fixed top-4 right-4 z-[130]">
      <div className={classNames('rounded-xl border px-4 py-3 text-sm shadow-xl backdrop-blur-sm', palette)}>
        <div className="flex items-start gap-3">
          <p>{toast.message}</p>
          <button onClick={onClose} className="text-slate-300 hover:text-white text-xs">
            tutup
          </button>
        </div>
      </div>
    </div>
  );
}

export function Pagination({
  page,
  total,
  onChange,
}: {
  page: number;
  total: number;
  onChange: (next: number) => void;
}) {
  const totalPage = pageCount(total);
  return (
    <div className="mt-4 flex items-center justify-between rounded-xl border border-white/10 bg-slate-900/70 px-4 py-3 text-sm">
      <p className="text-slate-400">
        Halaman <span className="text-white">{page}</span> / <span className="text-white">{totalPage}</span>
      </p>
      <div className="flex items-center gap-2">
        <button
          onClick={() => onChange(Math.max(1, page - 1))}
          disabled={page <= 1}
          className="rounded-lg border border-white/10 px-2 py-1 text-slate-300 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <button
          onClick={() => onChange(Math.min(totalPage, page + 1))}
          disabled={page >= totalPage}
          className="rounded-lg border border-white/10 px-2 py-1 text-slate-300 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

export function StatMini({ title, value }: { title: string; value: number }) {
  return (
    <div className="rounded-xl border border-slate-200/90 dark:border-white/10 bg-white/95 dark:bg-slate-900 p-4 shadow-sm">
      <p className="text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400 font-semibold">{title}</p>
      <p className="mt-1 text-2xl font-bold text-slate-900 dark:text-white">{value.toLocaleString('id-ID')}</p>
    </div>
  );
}
