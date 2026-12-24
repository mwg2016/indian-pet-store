/** Small pieces shared by the WhatsApp pages, in the admin design's language (.card, .t tables, Baloo figures). */
import type { CSSProperties, ReactNode } from "react";

/** The design's `.card`: white, radius 18, padding 22, 14px between children, Baloo 23px heading. */
export function Card({ title, actions, children, className = "", style, label }: { title?: ReactNode; actions?: ReactNode; children?: ReactNode; className?: string; style?: CSSProperties; label?: string }) {
  return (
    <section className={`card flex min-w-0 flex-col gap-3.5 p-[22px] ${className}`} style={style} aria-label={label}>
      {(title || actions) && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
          {title && <h2 className="text-[17px] leading-[1.3] font-semibold text-ink">{title}</h2>}
          {actions && <div className="flex flex-wrap items-center gap-2.5">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

/** The design's `.t` table cells. */
export const T = {
  box: "overflow-x-auto",
  table: "w-full border-separate border-spacing-0 text-left",
  head: "border-b border-line pr-3.5 pb-3 text-[15px] font-medium whitespace-nowrap text-muted",
  rowHead: "border-b border-line py-3 pr-3.5 align-middle font-semibold",
  cell: "border-b border-line py-3 pr-3.5 align-middle",
  body: "[&>tr:last-child>*]:border-b-0",
};

/** Green underlined link, as the design's in-table links. */
export const LINK = "font-semibold text-green underline underline-offset-4";

/** A figure tile on mist: Baloo number over a label (the design's customer-stats strip). */
export function Figure({ value, label, hint }: { value: ReactNode; label: ReactNode; hint?: ReactNode }) {
  return (
    <div className="min-w-0 rounded-[14px] bg-mist px-4 py-3.5">
      <strong className="block text-[22px] leading-[1.15] font-semibold whitespace-nowrap">{value}</strong>
      <span>{label}</span>
      {hint && <span className="block text-[15px] text-muted">{hint}</span>}
    </div>
  );
}

/** Label over a read-only value, in the design's `.f` label weight. */
export function Fact({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <span className="block text-[15px] font-semibold">{label}</span>
      <span className="block break-words">{children}</span>
    </div>
  );
}

/** Indicative per-message rate, kept to four decimals (₹0.8631). Rates are stored in millipaise. */
export function rateText(millipaise: number | null | undefined): string {
  if (millipaise == null) return "—";
  return "₹" + (millipaise / 100000).toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
}

/** Short IST date like the design's "14 Dec". */
export function shortDate(iso: string | null | undefined): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" });
}

/** Split bar: who will get the message (green) and who is left out (grey). */
export function SplitBar({ ok, no }: { ok: number; no: number }) {
  return (
    <div role="img" aria-label={`${ok} will get the message, ${no} left out`} className="flex h-[26px] gap-0.5">
      <div className="rounded-l-[6px] bg-green" style={{ flex: `${ok} 1 0`, borderRadius: no ? undefined : 6 }} />
      {no > 0 && <div className="rounded-r-[6px] bg-[#C6CCC7]" style={{ flex: `${no} 1 0`, borderRadius: ok ? undefined : 6 }} />}
    </div>
  );
}
