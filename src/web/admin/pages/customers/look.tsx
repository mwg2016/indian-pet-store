/** Design pieces shared by the customer and reminder pages (the admin canvas's .card, .t table, tab buttons, chips). */
import type { ReactNode } from "react";

/** `.t` table from the design: 12px rows, hairline rules, muted 15px headings, bold row headers. */
export const T = {
  table: "w-full border-separate border-spacing-0 text-left [&_tbody>tr:last-child>*]:border-b-0",
  th: "border-b border-line pr-3.5 pb-3 align-middle text-[15px] font-medium whitespace-nowrap text-muted",
  rowTh: "border-b border-line py-3 pr-3.5 text-left align-middle font-semibold",
  td: "border-b border-line py-3 pr-3.5 align-middle",
};

export function Card({ children, className = "", style, label }: { children: ReactNode; className?: string; style?: React.CSSProperties; label?: string }) {
  return (
    <section aria-label={label} className={`card flex min-w-0 flex-col gap-3.5 p-[22px] ${className}`} style={style}>
      {children}
    </section>
  );
}

export const H2 = "text-[17px] leading-[1.3] font-semibold";

/** The design's filter buttons: mist, or ink when pressed, with an optional count. */
export function PillTabs<V extends string>({ items, value, onChange, label }: { items: { value: V; label: string; count?: number | null }[]; value: V; onChange: (v: V) => void; label: string }) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label={label}>
      {items.map((t) => {
        const on = t.value === value;
        return (
          <button
            key={t.value}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(t.value)}
            className={`min-h-11 rounded-[6px] px-3.5 whitespace-nowrap ${on ? "bg-[#eaf1ed] font-semibold text-green" : "font-medium text-ink-soft hover:bg-mist hover:text-ink"}`}
          >
            {t.label}
            {t.count != null && <> {t.count}</>}
          </button>
        );
      })}
    </div>
  );
}

export function Pill({ children, bg = "#DFE3DF", ink = "#1B1F1D", className = "" }: { children: ReactNode; bg?: string; ink?: string; className?: string }) {
  return (
    <span className={`inline-block rounded-full px-2.5 py-1 text-sm leading-[1.3] font-semibold whitespace-nowrap ${className}`} style={{ background: bg, color: ink }}>
      {children}
    </span>
  );
}

/** "+91 98290 55501" from an E.164 number; masked numbers from the API are shown as they come. */
export function formatPhone(e164: string | null | undefined): string {
  if (!e164) return "—";
  const d = e164.replace(/\D/g, "");
  if (/^91\d{10}$/.test(d) && !e164.includes("•") && !e164.includes("*")) return `+91 ${d.slice(2, 7)} ${d.slice(7)}`;
  return e164;
}

/** List view hides the middle digits, as the design does: "98••• ••501". */
export function maskPhone(e164: string | null | undefined): string {
  if (!e164) return "—";
  const d = e164.replace(/\D/g, "");
  if (/^91\d{10}$/.test(d)) return `${d.slice(2, 4)}••• ••${d.slice(-3)}`;
  return e164;
}

const DAY = (iso: string, opts: Intl.DateTimeFormatOptions) => new Date(iso).toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata", ...opts });

/** "21 Dec" this year, "21 Dec 2025" otherwise (IST). */
export function shortDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  const sameYear = DAY(iso, { year: "numeric" }) === new Date().toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata", year: "numeric" });
  return DAY(iso, sameYear ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
}

/** Small round pet portrait (the design's dog; a cat in the same style; a paw for other pets). */
export function PetFace({ species, size = 52 }: { species: string; size?: number }) {
  if (species === "dog")
    return (
      <svg width={size} height={size} viewBox="0 0 60 60" aria-hidden="true" className="flex-none">
        <circle cx="30" cy="30" r="30" fill="#EAF1ED" />
        <path d="M12 22 C4 26 6 44 14 46 L20 28Z M48 22 C56 26 54 44 46 46 L40 28Z" fill="#4A2616" />
        <path d="M30 12 C46 12 49 24 48 38 C46 50 40 54 30 54 C20 54 14 50 12 38 C11 24 14 12 30 12Z" fill="#C97A3D" />
        <path d="M30 34 C41 34 43 54 30 54 C17 54 19 34 30 34Z" fill="#F3F4F1" />
        <circle cx="22" cy="31" r="3" fill="#1B1F1D" />
        <circle cx="38" cy="31" r="3" fill="#1B1F1D" />
        <path d="M25 39 h10 q-1 6 -5 6 t-5 -6Z" fill="#1B1F1D" />
      </svg>
    );
  if (species === "cat")
    return (
      <svg width={size} height={size} viewBox="0 0 60 60" aria-hidden="true" className="flex-none">
        <circle cx="30" cy="30" r="30" fill="#F8E6E1" />
        <path d="M13 40 L14 13 L25 22 C28 21 32 21 35 22 L46 13 L47 40 C48 50 40 55 30 55 C20 55 12 50 13 40Z" fill="#F0903C" />
        <path d="M27 21 h6 l-1.5 9 h-3Z" fill="#C9701B" />
        <path d="M19 37 q4 -5 8 0 M33 37 q4 -5 8 0" fill="none" stroke="#1B1F1D" strokeWidth="2.4" strokeLinecap="round" />
        <path d="M27 43 h6 l-3 3.5Z" fill="#A33A25" />
      </svg>
    );
  return (
    <svg width={size} height={size} viewBox="0 0 60 60" aria-hidden="true" className="flex-none">
      <circle cx="30" cy="30" r="30" fill="#E8E6EE" />
      <ellipse cx="30" cy="37" rx="10" ry="8" fill="#4B2A52" />
      <circle cx="19" cy="26" r="4.5" fill="#4B2A52" />
      <circle cx="26" cy="19" r="4.5" fill="#4B2A52" />
      <circle cx="34" cy="19" r="4.5" fill="#4B2A52" />
      <circle cx="41" cy="26" r="4.5" fill="#4B2A52" />
    </svg>
  );
}

/** A WhatsApp-style bubble on the chat-green panel (the design's "What customers get"). */
export function ChatBubble({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-2xl bg-[#EAF1ED] px-3.5 py-[18px]">
      <div className="flex flex-col gap-2.5 rounded-[4px_16px_16px_16px] bg-white px-4 py-3.5 break-words whitespace-pre-wrap">{children}</div>
    </div>
  );
}
