/** Shared admin UI kit. Keep pages consistent: use these instead of ad-hoc variants. */
import { createContext, type ReactNode, useCallback, useContext, useEffect, useId, useRef, useState } from "react";
import { ApiError } from "../lib/api";
import { toPaise } from "../lib/format";

export function formatError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "FORBIDDEN") return `You don't have permission for this. ${e.message}`;
    const issues = (e.details as any)?.issues ?? (e.details as any)?.fieldErrors;
    if (Array.isArray(issues) && issues.length) return `${e.message} (${issues.map((i: any) => `${i.path}: ${i.message}`).join("; ")})`;
    const errors = (e.details as any)?.errors;
    if (Array.isArray(errors) && errors.length > 1) return errors.join(" • ");
    return e.message;
  }
  return (e as Error)?.message ?? String(e);
}

/** Load data with loading/error state. `deps` re-run the loader. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const my = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const d = await fn();
      if (my === seq.current) setData(d);
    } catch (e) {
      if (my === seq.current) setError(e);
    } finally {
      if (my === seq.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, loading, reload, setData };
}

/** Wrap an action with busy state + toast on error/success. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <T,>(fn: () => Promise<T>, success?: string): Promise<T | undefined> => {
    setBusy(true);
    try {
      const r = await fn();
      if (success) toast.success(success);
      return r;
    } catch (e) {
      toast.error(formatError(e));
      return undefined;
    } finally {
      setBusy(false);
    }
  }, [toast]);
  return { busy, run };
}

export function PageHeader({ title, description, actions, back }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; back?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
      <div className="min-w-0">
        {back && <div className="font-semibold text-green [&_a]:inline-block [&_a]:py-1.5 [&_a]:text-green [&_a]:no-underline">{back}</div>}
        <h1 className="text-[26px] leading-[1.2] font-semibold tracking-[-0.02em] text-ink">{title}</h1>
        {description && <p className="mt-0.5 max-w-3xl text-[15px] text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2.5">{actions}</div>}
    </div>
  );
}

export function Spinner({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="flex items-center gap-2.5 p-6 text-muted" role="status" aria-live="polite">
      <span className="h-5 w-5 animate-spin rounded-full border-[3px] border-green border-t-transparent" aria-hidden />
      {label}
    </div>
  );
}

export function ErrorBanner({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  if (!error) return null;
  return (
    <div className="mb-4 flex items-start justify-between gap-3 rounded-2xl bg-peach px-5 py-3.5 text-[#8A2F1E]" role="alert">
      <span>{formatError(error)}</span>
      {onRetry && <button className="font-semibold underline" onClick={onRetry}>Retry</button>}
    </div>
  );
}

export function Notice({ tone = "info", children }: { tone?: "info" | "warn" | "success" | "danger"; children: ReactNode }) {
  const cls = { info: "bg-lilac-soft text-ink", warn: "bg-peach text-ink", success: "bg-green-soft text-ink", danger: "bg-peach text-[#8A2F1E]" }[tone];
  return <div className={`mb-4 rounded-2xl px-5 py-3.5 ${cls}`}>{children}</div>;
}

export function EmptyState({ title, hint, action }: { title: string; hint?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 p-10 text-center">
      <p className="font-semibold text-ink">{title}</p>
      {hint && <p className="max-w-md text-[15px] text-muted">{hint}</p>}
      {action}
    </div>
  );
}

export function Field({ label, hint, error, children, className = "" }: { label: ReactNode; hint?: ReactNode; error?: string | null; children: (id: string) => ReactNode; className?: string }) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="label">{label}</label>
      {children(id)}
      {hint && !error && <p className="mt-1 text-sm text-muted">{hint}</p>}
      {error && <p className="mt-1 text-sm font-semibold text-red-700">{error}</p>}
    </div>
  );
}

/** Rupee input that stores integer paise. */
export function MoneyInput({ value, onChange, id, placeholder, disabled }: { value: number | null | undefined; onChange: (paise: number | null) => void; id?: string; placeholder?: string; disabled?: boolean }) {
  const [text, setText] = useState(value == null ? "" : String(value / 100));
  useEffect(() => {
    const cur = text === "" ? null : toPaise(text);
    if (cur !== (value ?? null)) setText(value == null ? "" : String(value / 100));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <div className="relative">
      <span className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-muted">₹</span>
      <input
        id={id}
        className="input pl-8"
        inputMode="decimal"
        placeholder={placeholder}
        disabled={disabled}
        value={text}
        onChange={(e) => {
          const t = e.target.value.replace(/[^\d.]/g, "");
          setText(t);
          onChange(t === "" ? null : toPaise(t));
        }}
      />
    </div>
  );
}

/** Rows per page in every admin list. */
export const PAGE_SIZE = 25;

/** Previous / Next under a list; hidden while everything fits on one page. `pages`: the total, when it is known. */
export function Pagination({ page, hasMore, onPage, pages }: { page: number; hasMore: boolean; onPage: (p: number) => void; pages?: number }) {
  if (page === 1 && !hasMore) return null;
  return (
    <div className="flex items-center justify-end gap-2.5 px-5 py-3.5">
      <button className="btn-secondary" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
      <span className="text-muted tabular-nums">Page {page}{pages ? ` of ${pages}` : ""}</span>
      <button className="btn-secondary" disabled={!hasMore} onClick={() => onPage(page + 1)}>Next</button>
    </div>
  );
}

/**
 * Pages of a list that arrives whole (PAGE_SIZE rows each). Back to page 1 when `resetKey` changes (a tab or filter);
 * a page past the end (after rows went away) shows the last page instead.
 */
export function usePaged<T>(rows: readonly T[] | null | undefined, resetKey?: unknown, size = PAGE_SIZE) {
  const [page, setPage] = useState(1);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else setPage(1);
  }, [resetKey]);
  const all = rows ?? [];
  const pages = Math.max(1, Math.ceil(all.length / size));
  const current = Math.min(page, pages);
  const slice = all.slice((current - 1) * size, current * size);
  return {
    rows: slice,
    page: current,
    pages,
    total: all.length,
    /** The Previous / Next bar for this list (nothing while it fits on one page). */
    pager: <Pagination page={current} pages={pages} hasMore={current < pages} onPage={setPage} />,
  };
}

// Chip colours from the design: peach = needs attention, pink = in progress, lilac = on its way,
// green = done, grey = closed.
const PEACH = "bg-peach text-ink", ALERT = "bg-peach text-[#8A2F1E]", PINK = "bg-pink-soft text-ink", PINK2 = "bg-pink-mid text-ink";
const LILAC = "bg-lilac text-ink", DONE = "bg-[#DCEBE2] text-ink", GREY = "bg-line text-ink";
const STATUS_TONE: Record<string, string> = {
  // orders
  pending_payment: PEACH, placed: PINK, confirmed: PINK, processing: PINK2, out_for_delivery: LILAC, delivered: DONE,
  completed: DONE, cancelled: GREY, return_requested: PEACH, returned: GREY,
  // payments
  unpaid: PEACH, pending: PEACH, paid: DONE, partially_paid: PEACH, refunded: GREY, partially_refunded: PEACH, failed: ALERT, captured: DONE, collected: DONE,
  // products
  draft: GREY, published: DONE, archived: GREY,
  // reminders / messages / campaigns / approvals
  scheduled: PINK2, queued: LILAC, sent: DONE, read: DONE, delivered_msg: DONE, paused: GREY, superseded: GREY, skipped: GREY, sending: LILAC,
  approved: DONE, rejected: ALERT, executed: DONE, expired: GREY, dead: ALERT, ambiguous: PEACH, done: DONE, leased: LILAC,
  active: DONE, disabled: GREY,
  // medicine classes
  ordinary: GREY, otc: LILAC, prescription: PEACH, restricted: ALERT, unclassified: ALERT,
};

export function StatusBadge({ status, label }: { status: string | null | undefined; label?: string }) {
  if (!status) return null;
  const text = label ?? status.replace(/_/g, " ");
  return <span className={`badge ${STATUS_TONE[status] ?? GREY}`}>{text.charAt(0).toUpperCase() + text.slice(1)}</span>;
}

export interface Column<T> {
  key: string;
  header: ReactNode;
  render?: (row: T) => ReactNode;
  className?: string;
}

/** A table of rows, PAGE_SIZE to a page (pass `resetKey` to go back to page 1 when a filter changes). */
export function DataTable<T>({ columns, rows: allRows, rowKey, onRowClick, empty = "Nothing here yet", resetKey }: { columns: Column<T>[]; rows: T[]; rowKey: (r: T) => string | number; onRowClick?: (r: T) => void; empty?: ReactNode; resetKey?: unknown }) {
  const { rows, pager } = usePaged(allRows, resetKey);
  if (!allRows.length) return <EmptyState title={typeof empty === "string" ? empty : ""} hint={typeof empty === "string" ? undefined : empty} />;
  return (
    <>
    <div className="relative overflow-x-auto">
      <table className="w-full border-separate border-spacing-0 text-left">
        <thead>
          <tr>{columns.map((c) => <th key={c.key} scope="col" className={`relative border-b border-line pt-[18px] pr-3.5 pb-3 text-[15px] font-medium whitespace-nowrap text-muted first:pl-[22px] last:pr-[22px] ${c.className ?? ""}`}>{c.header}</th>)}</tr>
        </thead>
        <tbody className="[&>tr:last-child>td]:border-b-0">
          {rows.map((r) => (
            <tr
              key={rowKey(r)}
              className={onRowClick ? "cursor-pointer hover:bg-mist focus-within:bg-green-soft" : ""}
              onClick={onRowClick ? () => onRowClick(r) : undefined}
              tabIndex={onRowClick ? 0 : undefined}
              onKeyDown={onRowClick ? (e) => { if (e.key === "Enter") onRowClick(r); } : undefined}
            >
              {columns.map((c) => <td key={c.key} className={`border-b border-line py-3 pr-3.5 align-middle first:pl-[22px] first:font-semibold last:pr-[22px] ${c.className ?? ""}`}>{c.render ? c.render(r) : String((r as any)[c.key] ?? "")}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    {pager}
    </>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { value: T; label: ReactNode; count?: number }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="mb-4 flex flex-wrap gap-1" role="tablist">
      {tabs.map((t) => (
        <button
          key={t.value}
          role="tab"
          aria-selected={value === t.value}
          onClick={() => onChange(t.value)}
          className={`min-h-11 rounded-[6px] px-3.5 whitespace-nowrap ${value === t.value ? "bg-[#eaf1ed] font-semibold text-green" : "font-medium text-ink-soft hover:bg-mist hover:text-ink"}`}
        >
          {t.label}
          {t.count != null && <> {t.count}</>}
        </button>
      ))}
    </div>
  );
}

export function Modal({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      className={`m-auto w-[calc(100%-2rem)] ${wide ? "max-w-3xl" : "max-w-lg"} rounded-lg border border-line p-0 text-ink shadow-xl backdrop:bg-ink/50`}
    >
      {open && (
        <div className="flex max-h-[85vh] flex-col">
          <div className="flex items-center justify-between gap-3 border-b border-line py-3 pr-3 pl-[22px]">
            <h2 className="text-[20px] leading-[1.25] font-semibold">{title}</h2>
            <button className="btn-ghost w-11 px-0" onClick={onClose} aria-label="Close">
              <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden><path d="M3 3l12 12M15 3 3 15" /></svg>
            </button>
          </div>
          <div className="overflow-y-auto px-[22px] py-5">{children}</div>
          {footer && <div className="flex flex-wrap justify-end gap-2.5 border-t border-line px-[22px] py-3.5">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}

// ── Toasts ──
type Toast = { id: number; tone: "success" | "error"; text: string };
const ToastCtx = createContext<{ success: (t: string) => void; error: (t: string) => void } | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((tone: Toast["tone"], text: string) => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x, { id, tone, text }]);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), tone === "error" ? 7000 : 3500);
  }, []);
  const api = useRef({ success: (t: string) => push("success", t), error: (t: string) => push("error", t) });
  api.current.success = (t) => push("success", t);
  api.current.error = (t) => push("error", t);
  return (
    <ToastCtx.Provider value={api.current}>
      {children}
      <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-[min(24rem,calc(100%-2rem))] flex-col gap-2" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`pointer-events-auto rounded-xl px-4 py-3 font-semibold shadow-lg ${t.tone === "success" ? "bg-green text-white" : "bg-red-text text-white"}`}>{t.text}</div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast() {
  const v = useContext(ToastCtx);
  if (!v) throw new Error("useToast outside ToastProvider");
  return v;
}

export function Stat({ label, value, hint, to }: { label: ReactNode; value: ReactNode; hint?: ReactNode; to?: string }) {
  const body = (
    <>
      <div className="font-semibold">{label}</div>
      <div className="mt-1 text-[26px] leading-none font-semibold whitespace-nowrap text-ink">{value}</div>
      {hint && <div className="mt-1.5 text-[15px] text-muted">{hint}</div>}
    </>
  );
  return to ? <a href={to} className="card block p-[22px] text-ink no-underline hover:bg-mist">{body}</a> : <div className="card p-[22px]">{body}</div>;
}
