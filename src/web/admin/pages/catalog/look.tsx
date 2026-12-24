/**
 * The design's admin building blocks for the catalog pages (.card, .row, .t, .c, .s, tab buttons),
 * plus product artwork: a photo when there is one, otherwise the Pack illustration the storefront uses.
 */
import type { ReactNode } from "react";
import { Pack, packLook } from "../../../art/Pack";

/** `.card` */
export const CARD = "card flex min-w-0 flex-col gap-3.5 p-[22px]";
/** `.a h2` */
export const H2 = "text-[17px] leading-[1.3] font-semibold text-ink";
/** `.row` */
export const ROW = "flex flex-wrap items-center justify-between gap-x-4 gap-y-3";
/** `.s` */
export const S = "text-[15px] text-muted";
/** `.f` label wrapping its control */
export const F = "flex min-w-0 flex-col gap-[5px] text-[15px] font-semibold text-ink";
/** `.f input` (the label carries weight 600; the control is regular) */
export const FI = "input font-normal";

/** `.t` table: cells, header cells and row headers. */
export const TABLE = "w-full border-separate border-spacing-0 text-left";
export const TH = "border-b border-line pt-0 pr-3.5 pb-3 text-left align-middle text-[15px] font-medium whitespace-nowrap text-muted";
export const TD = "border-b border-line py-3 pr-3.5 text-left align-middle group-last/row:border-b-0";
export const TRH = `${TD} font-semibold`;
export const TR = "group/row";

/** Light tile behind each pack colour (the design's product list). */
const TILE: Record<string, string> = { "#D3331C": "#F3F4F1", "#4B2A52": "#F3F4F1", "#127143": "#F3F4F1", "#E8472F": "#F3F4F1", "#0E5A41": "#F3F4F1", "#A32613": "#F3F4F1" };

export interface ArtInput {
  id?: number | string;
  name: string;
  brand?: string | null;
  category?: string | null;
  pet?: string | null;
  size?: string | null;
  photo?: string | null;
}

export function lookFor(p: ArtInput) {
  return packLook({ id: p.id, name: p.name, category: p.category ?? null, pet: p.pet ?? null, text: p.brand ?? null });
}

/** 46 px list thumbnail: photo, or the pack on its tinted tile. */
export function ProductThumb(p: ArtInput & { px?: number }) {
  const w = p.px ?? 46;
  if (p.photo) return <img src={p.photo} alt="" className="shrink-0 rounded-[10px] bg-mist object-cover" style={{ width: w, height: w }} loading="lazy" />;
  const look = lookFor(p);
  return (
    <span className="block shrink-0 rounded-[10px] p-[5px]" style={{ width: w, background: TILE[look.tone] ?? "#F3F4F1" }} aria-hidden>
      <Pack {...look} brand={p.brand ?? ""} size={p.size ?? ""} />
    </span>
  );
}

/** The large pack artwork on pink (product editor photo slot). */
export function PackHero(p: ArtInput) {
  const look = lookFor(p);
  return (
    <div className="flex aspect-square items-center justify-center rounded-[14px] bg-pink" role="img" aria-label={`Pack artwork for ${p.name || "this product"} (shown while there is no photo)`}>
      <div className="w-[66%]">
        <Pack {...look} brand={p.brand ?? ""} size={p.size ?? ""} />
      </div>
    </div>
  );
}

/** Product kind (medicine class) in the design's words. */
export const KIND: Record<string, { label: string; sub: string }> = {
  ordinary: { label: "Ordinary goods", sub: "Food, toys, grooming and accessories" },
  otc: { label: "Approved non-prescription", sub: "Cleared by your compliance adviser" },
  prescription: { label: "Prescription required", sub: "Orders are held until staff review" },
  restricted: { label: "Restricted", sub: "Can’t be bought online" },
  unclassified: { label: "Not sure yet", sub: "Blocked until a compliance professional classifies it" },
};
export const KIND_SHORT: Record<string, string> = { ordinary: "Ordinary goods", otc: "Approved non-prescription", prescription: "Prescription required", restricted: "Restricted", unclassified: "Unclassified" };

/** Status chip in the design's colours. */
export function StatusChip({ status, blocked, className = "" }: { status: string; blocked?: boolean; className?: string }) {
  const [label, bg] = blocked && status !== "archived"
    ? ["Blocked", "#F8E6E1"]
    : ({ published: ["Live", "#DCEBE2"], draft: ["Draft", "#DFE3DF"], archived: ["Archived", "#DFE3DF"] } as Record<string, [string, string]>)[status] ?? [status, "#DFE3DF"];
  return <span className={`badge text-ink ${className}`} style={{ background: bg }}>{label}</span>;
}

/** The design's filter tab buttons (aria-pressed, ink when on). */
export function TabButtons<T extends string>({ tabs, value, onChange, label }: { tabs: { value: T; label: ReactNode; n?: number | string | null }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label={label}>
      {tabs.map((t) => {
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
            {t.n != null && <> {t.n}</>}
          </button>
        );
      })}
    </div>
  );
}

/** "Royal Canin Maxi Adult" without repeating a brand the name already starts with. */
export function brandedName(name: string, brand?: string | null) {
  if (!brand) return name;
  return name.toLowerCase().startsWith(brand.toLowerCase()) ? name : `${brand} ${name}`;
}
