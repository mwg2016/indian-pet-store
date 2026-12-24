/** Helpers shared by the ops pages (orders, catalog, inventory, discounts, delivery, reports, approvals, audit). */
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useBeforeUnload, useBlocker, useSearchParams } from "react-router";
import { ApiError } from "../../../lib/api";
import { Modal, useToast } from "../../ui";
import { Pack, packLook } from "../../../art/Pack";

export interface Page<T> {
  items: T[];
  page: number;
  limit: number;
  has_more: boolean;
}

/** Human-readable error, including zod field errors ({formErrors, fieldErrors}) and quote error lists. */
export function describeError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "FORBIDDEN") return `You don't have permission for this. ${e.message}`;
    const d = e.details as any;
    if (d?.fieldErrors && typeof d.fieldErrors === "object") {
      const parts = Object.entries(d.fieldErrors as Record<string, string[]>)
        .filter(([, v]) => v?.length)
        .map(([k, v]) => `${k.replace(/_/g, " ")}: ${v.join(", ")}`);
      const form = (d.formErrors as string[] | undefined) ?? [];
      const all = [...form, ...parts];
      if (all.length) return `Please check: ${all.join(" • ")}`;
    }
    if (Array.isArray(d?.issues) && d.issues.length) return `${e.message} (${d.issues.map((i: any) => `${i.path}: ${i.message}`).join("; ")})`;
    if (Array.isArray(d?.errors) && d.errors.length > 1) return d.errors.join(" • ");
    return e.message;
  }
  return (e as Error)?.message ?? String(e);
}

export function isApprovalRequired(e: unknown): e is ApiError {
  return e instanceof ApiError && e.code === "APPROVAL_REQUIRED";
}

/** Busy flag + toasts with field-aware error messages. Returns undefined on failure. */
export function useRun() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(
    async <T,>(fn: () => Promise<T>, success?: string | ((r: T) => string)): Promise<T | undefined> => {
      setBusy(true);
      try {
        const r = await fn();
        if (success) toast.success(typeof success === "function" ? success(r) : success);
        return r;
      } catch (e) {
        toast.error(describeError(e));
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [toast],
  );
  return { busy, run };
}

/** URL-synced filters. Empty values are removed from the query string; changing a filter resets page. */
export function useUrlFilters<K extends string>(keys: readonly K[]) {
  const [params, setParams] = useSearchParams();
  const values = useMemo(() => {
    const o = {} as Record<K | "page", string>;
    for (const k of keys) o[k] = params.get(k) ?? "";
    o.page = params.get("page") ?? "";
    return o;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);
  // Two changes in the same tick (e.g. "Clear filters" then a tab) must both land: build on the
  // last params we asked for, not on the (not yet re-rendered) current ones.
  const pending = useRef<URLSearchParams | null>(null);
  const set = useCallback(
    (patch: Partial<Record<K | "page", string | number | null | undefined>>) => {
      const next = new URLSearchParams(pending.current ?? window.location.search);
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined || v === null || v === "") next.delete(k);
        else next.set(k, String(v));
      }
      if (!("page" in patch)) next.delete("page");
      pending.current = next;
      queueMicrotask(() => {
        pending.current = null;
      });
      setParams(next, { replace: true });
    },
    [setParams],
  );
  const page = Math.max(1, Number(values.page) || 1);
  return { values, set, page };
}

/** Debounced value for search boxes. */
export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

// ── IST date helpers (the store runs on Asia/Kolkata) ──
const IST_MS = 330 * 60_000;
export function todayIst(): string {
  return new Date(Date.now() + IST_MS).toISOString().slice(0, 10);
}
export function addDaysToDate(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
/** "YYYY-MM-DD" (IST calendar day) → UTC ISO instant at the start of that day. */
export function istDayStartUtc(date: string): string {
  return new Date(`${date}T00:00:00+05:30`).toISOString();
}
/** `<input type="datetime-local">` value (IST wall clock) → UTC ISO. */
export function istLocalToUtc(local: string): string | null {
  if (!local) return null;
  const d = new Date(`${local.length === 16 ? local + ":00" : local}+05:30`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
/** UTC ISO → `<input type="datetime-local">` value in IST. */
export function utcToIstLocal(iso: string | null | undefined): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  return new Date(t + IST_MS).toISOString().slice(0, 16);
}
export function istDayLabel(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
}

export function bpToPercent(bp: number | null | undefined): string {
  if (bp == null) return "—";
  const v = bp / 100;
  return `${Number.isInteger(v) ? v : v.toFixed(2)}%`;
}

export function num(v: string): number | null {
  if (v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export const MEDICINE_CLASS_INFO: Record<string, { label: string; gate: string }> = {
  ordinary: { label: "Ordinary (food / supplies)", gate: "No restrictions. Can be published, discounted and promoted." },
  otc: { label: "OTC pet medicine", gate: "Regulated. Sellable only after the owner approves regulated sales in Settings → Compliance. Never discounted or featured in WhatsApp marketing." },
  prescription: { label: "Prescription medicine", gate: "Regulated. Requires owner approval of regulated sales, and every order is held until an authorised person reviews the prescription." },
  restricted: { label: "Restricted", gate: "Cannot be sold online. The product can never be published." },
  unclassified: { label: "Unclassified medicine", gate: "Blocked until a compliance professional classifies it. Cannot be published or ordered." },
};

export const PET_TYPE_LABEL: Record<string, string> = { all: "All pets", dog: "Dog", cat: "Cat", bird: "Bird", fish: "Fish", small_animal: "Small animal" };

export const PAYMENT_METHOD_LABEL: Record<string, string> = {
  cod: "Cash on delivery",
  cash: "Cash (counter)",
  upi_manual: "UPI (manual)",
  card_manual: "Card (manual)",
  razorpay: "Online (Razorpay)",
};

export const SOURCE_LABEL: Record<string, string> = { web: "Website", phone: "Phone", walkin: "Walk-in", admin: "Admin", mcp: "AI assistant" };

// ── Small UI pieces ──
export function Section({ title, description, actions, children, className = "" }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-[22px] pt-5">
        <div className="min-w-0">
          <h2 className="text-[17px] leading-[1.3] font-semibold text-ink">{title}</h2>
          {description && <p className="mt-0.5 text-[15px] text-muted">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2.5 [&>a:not([class*=btn])]:py-2 [&>a:not([class*=btn])]:font-semibold [&>a:not([class*=btn])]:text-green">{actions}</div>}
      </div>
      <div className="px-[22px] pt-3.5 pb-[22px]">{children}</div>
    </section>
  );
}

export function KeyValue({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
      {rows.map(([k, v], i) => (
        <div key={i} className="contents">
          <dt className="text-muted">{k}</dt>
          <dd className="min-w-0 break-words text-ink">{v ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Checkbox({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="flex items-start gap-3">
      <input id={id} type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-green" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <label htmlFor={id}>
        <span className="font-semibold text-ink">{label}</span>
        {hint && <span className="block text-[15px] text-muted">{hint}</span>}
      </label>
    </div>
  );
}

export function ConfirmModal({
  open,
  onClose,
  title,
  children,
  confirmLabel = "Confirm",
  danger,
  busy,
  onConfirm,
  disabled,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  busy?: boolean;
  disabled?: boolean;
  onConfirm: () => void;
}) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      footer={
        <>
          <button className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button className={danger ? "btn-danger" : "btn-primary"} onClick={onConfirm} disabled={busy || disabled}>{busy ? "Working…" : confirmLabel}</button>
        </>
      }
    >
      {children}
    </Modal>
  );
}

/** Stable JSON for "has anything changed?" checks: object keys sorted, undefined dropped. */
export function snapshot(value: unknown): string {
  return JSON.stringify(value, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v,
  ) ?? "";
}

/**
 * True when `current` differs from `initial` (deep; key order ignored). Undoing every edit makes it
 * false again, so a Save button with `disabled={!isDirty(...)}` turns off when the form is back to how it
 * was. Take `initial` from the record as loaded (or the empty draft for a new one), never from the form.
 */
export function isDirty(initial: unknown, current: unknown): boolean {
  return snapshot(initial) !== snapshot(current);
}

/** Warn before leaving a page with unsaved edits (in-app navigation and tab close). */
export function useUnsavedGuard(dirty: boolean) {
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  useBeforeUnload(
    useCallback(
      (e: BeforeUnloadEvent) => {
        if (dirty) e.preventDefault();
      },
      [dirty],
    ),
  );
  useEffect(() => {
    if (blocker.state === "blocked") {
      if (window.confirm("You have unsaved changes. Leave this page and discard them?")) blocker.proceed();
      else blocker.reset();
    }
  }, [blocker]);
}

/** Product thumbnail: the photo, or the design's pack artwork when there is none. */
export function Thumb({ src, alt, brand, size }: { src: string | null | undefined; alt: string; brand?: string | null; size?: string | null }) {
  if (src) return <img src={src} alt={alt} className="h-[46px] w-[46px] shrink-0 rounded-[10px] bg-mist object-cover" loading="lazy" />;
  const look = packLook({ name: alt, text: brand });
  return (
    <span className="block w-[46px] shrink-0 rounded-[10px] p-[5px]" style={{ background: PACK_TILE[look.tone] ?? "#F3F4F1" }} aria-hidden>
      <Pack {...look} brand={brand ?? ""} size={size ?? ""} />
    </span>
  );
}

/** Light tile behind a pack, per pack colour (from the design's product list). */
export const PACK_TILE: Record<string, string> = { "#D3331C": "#F3F4F1", "#4B2A52": "#F3F4F1", "#127143": "#F3F4F1", "#E8472F": "#F3F4F1", "#0E5A41": "#F3F4F1", "#A32613": "#F3F4F1" };

/** Pretty-print a JSON string or object for audit/approval detail. */
export function prettyJson(v: unknown): string {
  if (v == null || v === "") return "";
  try {
    return JSON.stringify(typeof v === "string" ? JSON.parse(v) : v, null, 2);
  } catch {
    return String(v);
  }
}

export function WarningBadge({ warning }: { warning: string }) {
  const map: Record<string, [string, string]> = {
    out_of_stock: ["Out of stock", "bg-peach text-[#8A2F1E]"],
    expired: ["Expired", "bg-peach text-[#8A2F1E]"],
    low_stock: ["Low stock", "bg-pink-mid text-ink"],
    expiring_soon: ["Expiring soon", "bg-peach text-ink"],
  };
  const [label, cls] = map[warning] ?? [warning, "bg-line text-ink"];
  return <span className={`badge ${cls}`}>{label}</span>;
}
