/** Helpers shared by the CRM / messaging / settings admin pages. */
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { adminApi, ApiError } from "../../../lib/api";
import { rupees } from "../../../lib/format";
import { formatError, Modal, useToast } from "../../ui";

// ───────────────────────── Errors ─────────────────────────

/** Like formatError, but unpacks validation details: `issues: [{path, message}]` (current) or legacy `{formErrors, fieldErrors}`. */
export function describeError(e: unknown): string {
  if (e instanceof ApiError) {
    const d = e.details as any;
    const parts: string[] = [];
    if (Array.isArray(d?.issues)) {
      for (const i of d.issues as { path?: string; message?: string }[]) {
        const text = `${i.path ? `${String(i.path).replace(/_/g, " ")}: ` : ""}${i.message ?? ""}`;
        // The top-level message usually repeats the first issue already.
        if (i.message && !e.message.includes(i.message)) parts.push(text);
      }
    }
    if (d && typeof d.fieldErrors === "object" && d.fieldErrors) {
      for (const [k, v] of Object.entries(d.fieldErrors as Record<string, unknown>)) {
        if (Array.isArray(v) && v.length) parts.push(`${k.replace(/_/g, " ")}: ${v.join(", ")}`);
      }
    }
    if (Array.isArray(d?.formErrors)) parts.push(...(d.formErrors as string[]));
    if (parts.length) return `${e.message} — ${parts.join("; ")}`;
    if (Array.isArray(d?.issues)) return e.message; // every issue is already in the message
  }
  return formatError(e);
}

export function approvalFrom(e: unknown): { approval_id?: number; summary?: string } | null {
  if (e instanceof ApiError && e.code === "APPROVAL_REQUIRED") return (e.details as any) ?? {};
  return null;
}

/** Inline error box that understands validation details and approval-required errors. */
export function OpError({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  if (!error) return null;
  const approval = approvalFrom(error);
  return (
    <div className="mb-4 rounded-2xl bg-peach px-5 py-3.5 text-[#8A2F1E]" role="alert">
      <div className="flex items-start justify-between gap-3">
        <span>{describeError(error)}</span>
        {onRetry && <button className="shrink-0 font-semibold underline" onClick={onRetry}>Retry</button>}
      </div>
      {approval && (
        <p className="mt-2">
          <Link to="/admin/approvals" className="font-semibold underline">Open Approvals</Link>
          {approval.approval_id ? ` — request #${approval.approval_id}` : ""}
        </p>
      )}
    </div>
  );
}

/** Run an op with busy state; toasts success, returns undefined on failure (error kept in state). */
export function useOp() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = useCallback(
    async <T,>(fn: () => Promise<T>, success?: string, opts: { toastError?: boolean } = {}): Promise<T | undefined> => {
      setBusy(true);
      setError(null);
      try {
        const r = await fn();
        if (success) toast.success(success);
        return r;
      } catch (e) {
        setError(e);
        if (opts.toastError !== false) toast.error(describeError(e));
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [toast],
  );
  return { busy, error, setError, run };
}

// ───────────────────────── Layout bits ─────────────────────────

export function Section({ title, description, actions, children, className = "", bodyClassName = "px-[22px] pt-3.5 pb-[22px]" }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; bodyClassName?: string }) {
  return (
    <section className={`card ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-[22px] pt-5">
        <div className="min-w-0">
          <h2 className="text-[17px] leading-[1.3] font-semibold text-ink">{title}</h2>
          {description && <p className="mt-0.5 text-[15px] text-muted">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2.5 [&>a:not([class*=btn])]:py-2 [&>a:not([class*=btn])]:font-semibold [&>a:not([class*=btn])]:text-green">{actions}</div>}
      </div>
      <div className={bodyClassName}>{children}</div>
    </section>
  );
}

export function KV({ items }: { items: [ReactNode, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-4 gap-y-2">
      {items.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className="min-w-0 break-words text-ink">{v ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Chip({ children, onRemove, tone = "stone" }: { children: ReactNode; onRemove?: () => void; tone?: "stone" | "brand" | "amber" | "red" }) {
  const cls = { stone: "bg-line text-ink", brand: "bg-green-soft text-ink", amber: "bg-peach text-ink", red: "bg-peach text-[#8A2F1E]" }[tone];
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-sm leading-tight font-semibold ${cls}`}>
      {children}
      {onRemove && (
        <button type="button" onClick={onRemove} className="-mr-0.5 rounded-full px-1 leading-none hover:bg-black/10" aria-label={`Remove ${typeof children === "string" ? children : ""}`}>
          ×
        </button>
      )}
    </span>
  );
}

export function LockBadge({ title = "Owner only" }: { title?: string }) {
  return (
    <span className="badge gap-1.5 bg-peach text-ink" title="Sensitive setting: only the owner can change it; AI clients need an approval">
      <svg width="12" height="14" viewBox="0 0 12 14" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden className="shrink-0"><rect x="1" y="6" width="10" height="7" rx="1.5" /><path d="M3.5 6V4a2.5 2.5 0 0 1 5 0v2" /></svg>
      {title}
    </span>
  );
}

// ───────────────────────── Confirm modal ─────────────────────────

export function ConfirmModal({
  open, onClose, onConfirm, title, children, confirmLabel = "Confirm", tone = "primary", busy, typed, disabled,
}: {
  open: boolean; onClose: () => void; onConfirm: () => void; title: ReactNode; children?: ReactNode; confirmLabel?: string;
  tone?: "primary" | "danger"; busy?: boolean; typed?: string; disabled?: boolean;
}) {
  const [text, setText] = useState("");
  const id = useId();
  useEffect(() => {
    if (open) setText("");
  }, [open]);
  const ok = !typed || text.trim().toUpperCase() === typed.toUpperCase();
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <>
          <button className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button className={tone === "danger" ? "btn-danger" : "btn-primary"} onClick={onConfirm} disabled={busy || !ok || disabled}>
            {busy ? "Working…" : confirmLabel}
          </button>
        </>
      }
    >
      <div className="space-y-3 text-sm text-stone-700">
        {children}
        {typed && (
          <div>
            <label htmlFor={id} className="label">Type <span className="font-mono font-bold">{typed}</span> to confirm</label>
            <input id={id} className="input font-mono" autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} />
          </div>
        )}
      </div>
    </Modal>
  );
}

// ───────────────────────── Inputs ─────────────────────────

/** Free-text chips (tags, variables, PIN codes). */
export function TagInput({ value, onChange, placeholder = "Type and press Enter", id, normalize, suggestions }: { value: string[]; onChange: (v: string[]) => void; placeholder?: string; id?: string; normalize?: (s: string) => string; suggestions?: string[] }) {
  const [text, setText] = useState("");
  const listId = useId();
  const add = (raw: string) => {
    const parts = raw.split(/[,\n]/).map((s) => (normalize ? normalize(s.trim()) : s.trim())).filter(Boolean);
    const next = [...value];
    for (const p of parts) if (!next.some((x) => x.toLowerCase() === p.toLowerCase())) next.push(p);
    onChange(next);
    setText("");
  };
  return (
    <div className="flex min-h-[2.5rem] flex-wrap items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-2 py-1.5 focus-within:border-brand-600 focus-within:ring-2 focus-within:ring-brand-600/20">
      {value.map((t) => (
        <Chip key={t} tone="brand" onRemove={() => onChange(value.filter((x) => x !== t))}>{t}</Chip>
      ))}
      <input
        id={id}
        list={suggestions?.length ? listId : undefined}
        className="min-w-[8rem] flex-1 border-0 bg-transparent p-0.5 text-sm outline-none focus:ring-0"
        value={text}
        placeholder={value.length ? "" : placeholder}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if ((e.key === "Enter" || e.key === ",") && text.trim()) {
            e.preventDefault();
            add(text);
          } else if (e.key === "Backspace" && !text && value.length) {
            onChange(value.slice(0, -1));
          }
        }}
        onBlur={() => text.trim() && add(text)}
      />
      {suggestions?.length ? (
        <datalist id={listId}>
          {suggestions.map((s) => <option key={s} value={s} />)}
        </datalist>
      ) : null}
    </div>
  );
}

/** +91 mobile input (10 digits). The backend normalizes any Indian format. */
export function PhoneInput({ value, onChange, id, required }: { value: string; onChange: (v: string) => void; id?: string; required?: boolean }) {
  return (
    <div className="flex">
      <span className="inline-flex items-center rounded-l-lg border border-r-0 border-stone-300 bg-stone-50 px-3 text-sm text-stone-600">+91</span>
      <input
        id={id}
        className="input rounded-l-none"
        inputMode="tel"
        autoComplete="tel-national"
        placeholder="98XXXXXXXX"
        required={required}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/[^\d+\s-]/g, ""))}
      />
    </div>
  );
}

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Re-run a callback every `ms` while the tab is visible. */
export function usePolling(fn: () => void, ms: number, enabled = true) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    if (!enabled) return;
    const tick = () => {
      if (document.visibilityState === "visible") ref.current();
    };
    const t = setInterval(tick, ms);
    const onVis = () => document.visibilityState === "visible" && ref.current();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [ms, enabled]);
}

/** Re-render every `ms` (for countdowns). */
export function useNow(ms = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

// ───────────────────────── Dates (IST) ─────────────────────────

/** Today's date in Asia/Kolkata as YYYY-MM-DD. */
export function todayIst(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

/** IST calendar date → UTC ISO at IST midnight. */
export function istDayStartIso(date: string): string {
  return new Date(`${date}T00:00:00+05:30`).toISOString();
}

/** UTC ISO → IST date (YYYY-MM-DD). */
export function isoToIstDate(iso: string | null | undefined): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

/** <input type="datetime-local"> value interpreted as IST → UTC ISO. */
export function istLocalToIso(local: string): string | null {
  if (!local) return null;
  const d = new Date(`${local.length === 16 ? local + ":00" : local}+05:30`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export function isoToIstLocal(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(Date.parse(iso) + 330 * 60000);
  return d.toISOString().slice(0, 16);
}

export function relativeTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "—";
  const diff = Date.parse(iso) - now;
  const abs = Math.abs(diff);
  const m = Math.round(abs / 60000);
  const text = m < 1 ? "now" : m < 60 ? `${m}m` : m < 60 * 24 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.round(m / 1440)}d`;
  if (text === "now") return "just now";
  return diff > 0 ? `in ${text}` : `${text} ago`;
}

// ───────────────────────── Money ─────────────────────────

export const millipaiseToRupees = (mp: number | null | undefined) => rupees(Math.round((mp ?? 0) / 1000), { decimals: true });

// ───────────────────────── Pickers ─────────────────────────

export interface CustomerLite { id: number; name: string; phone_e164: string; city?: string | null; order_count?: number; tags?: string[] }

export function CustomerPicker({ onPick, excludeId, autoFocus, label = "Find customer" }: { onPick: (c: CustomerLite) => void; excludeId?: number; autoFocus?: boolean; label?: string }) {
  const [q, setQ] = useState("");
  const dq = useDebounced(q, 300);
  const [rows, setRows] = useState<CustomerLite[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const id = useId();
  useEffect(() => {
    let live = true;
    if (dq.trim().length < 2) {
      setRows([]);
      return;
    }
    setLoading(true);
    setErr(null);
    adminApi
      .op<{ items: CustomerLite[] }>("list_customers", { q: dq.trim(), limit: 8 })
      .then((r) => live && setRows(r.items.filter((c) => c.id !== excludeId)))
      .catch((e) => live && setErr(e))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [dq, excludeId]);
  return (
    <div>
      <label htmlFor={id} className="label">{label}</label>
      <input id={id} className="input" autoFocus={autoFocus} placeholder="Name or mobile number" value={q} onChange={(e) => setQ(e.target.value)} />
      {err ? <p className="mt-1 text-xs text-red-600">{describeError(err)}</p> : null}
      {loading && <p className="mt-1 text-xs text-stone-500">Searching…</p>}
      {rows.length > 0 && (
        <ul className="mt-2 max-h-60 divide-y divide-stone-100 overflow-y-auto rounded-lg border border-stone-200">
          {rows.map((c) => (
            <li key={c.id}>
              <button type="button" className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-brand-50" onClick={() => onPick(c)}>
                <span>
                  <span className="font-medium">{c.name}</span> <span className="text-stone-500">#{c.id}</span>
                  <span className="block text-xs text-stone-500">{c.phone_e164}{c.city ? ` · ${c.city}` : ""}</span>
                </span>
                <span className="text-xs text-stone-500">{c.order_count ?? 0} orders</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {!loading && dq.trim().length >= 2 && rows.length === 0 && !err && <p className="mt-1 text-xs text-stone-500">No matching customers.</p>}
    </div>
  );
}

export interface ProductLite { id: number; name: string; brand: string | null; status: string; medicine_class: string; min_price_paise: number; variant_count?: number }
export interface VariantLite { id: number; sku: string; title: string; price_paise: number; is_active: number }

export function useProductSearch(q: string) {
  const dq = useDebounced(q, 300);
  const [rows, setRows] = useState<ProductLite[]>([]);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    let live = true;
    if (dq.trim().length < 2) {
      setRows([]);
      return;
    }
    setLoading(true);
    adminApi
      .op<{ items: ProductLite[] }>("list_products", { q: dq.trim(), limit: 10, status: "any" })
      .then((r) => live && setRows(r.items))
      .catch(() => live && setRows([]))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [dq]);
  return { rows, loading, active: dq.trim().length >= 2 };
}

/** Pick a product, then one of its variants (SKU). */
export function VariantPicker({ onPick }: { onPick: (v: VariantLite & { product_id: number; product_name: string; medicine_class: string }) => void }) {
  const [q, setQ] = useState("");
  const { rows, loading, active } = useProductSearch(q);
  const [product, setProduct] = useState<any | null>(null);
  const [loadingProduct, setLoadingProduct] = useState(false);
  const id = useId();
  if (product) {
    const variants: VariantLite[] = (product.variants ?? []).filter((v: VariantLite) => v.is_active);
    return (
      <div>
        <div className="mb-2 flex items-center justify-between text-sm">
          <span className="font-medium">{product.name}</span>
          <button type="button" className="text-brand-700 underline" onClick={() => setProduct(null)}>Change product</button>
        </div>
        <div className="grid gap-1.5">
          {variants.map((v) => (
            <button
              type="button"
              key={v.id}
              className="flex items-center justify-between rounded-lg border border-stone-200 px-3 py-2 text-left text-sm hover:border-brand-400 hover:bg-brand-50"
              onClick={() => onPick({ ...v, product_id: product.id, product_name: product.name, medicine_class: product.medicine_class })}
            >
              <span>{v.title} <span className="text-xs text-stone-500">{v.sku}</span></span>
              <span className="text-stone-600">{rupees(v.price_paise)}</span>
            </button>
          ))}
          {!variants.length && <p className="text-sm text-stone-500">This product has no active variants.</p>}
        </div>
      </div>
    );
  }
  return (
    <div>
      <label htmlFor={id} className="label">Product</label>
      <input id={id} className="input" placeholder="Search product name, brand or SKU" value={q} onChange={(e) => setQ(e.target.value)} />
      {(loading || loadingProduct) && <p className="mt-1 text-xs text-stone-500">Loading…</p>}
      {rows.length > 0 && (
        <ul className="mt-2 max-h-56 divide-y divide-stone-100 overflow-y-auto rounded-lg border border-stone-200">
          {rows.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                className="w-full px-3 py-2 text-left text-sm hover:bg-brand-50"
                onClick={async () => {
                  setLoadingProduct(true);
                  try {
                    setProduct(await adminApi.op("get_product", { id: p.id }));
                  } finally {
                    setLoadingProduct(false);
                  }
                }}
              >
                <span className="font-medium">{p.name}</span>
                <span className="block text-xs text-stone-500">{[p.brand, p.status, p.medicine_class !== "ordinary" ? p.medicine_class : null].filter(Boolean).join(" · ")}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {!loading && active && rows.length === 0 && <p className="mt-1 text-xs text-stone-500">No matching products.</p>}
    </div>
  );
}

export const CONSENT_LABEL: Record<string, string> = {
  order_updates: "Order updates",
  reminders: "Refill reminders",
  marketing: "Offers & promotions",
};

export const SPECIES_LABEL: Record<string, string> = { dog: "Dog", cat: "Cat", bird: "Bird", fish: "Fish", small_animal: "Small animal", other: "Other" };

/** Download text as a file in the browser. */
export function downloadText(filename: string, text: string, type = "text/csv;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
