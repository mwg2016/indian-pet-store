import type { ReactNode } from "react";
import { Link } from "react-router";
import { Pack, packLook, type PackLook } from "../../art/Pack";
import { discountPercent, rupees } from "../../lib/format";
import { errorMessage } from "../hooks";
import type { PetType } from "../types";

/* Small shared storefront pieces, in the design's language (Figtree, deep green, warm greys). */

export function Spinner({ label = "Loading…", className = "" }: { label?: string; className?: string }) {
  return (
    <div className={`flex items-center justify-center gap-3 py-10 text-[15px] text-muted ${className}`} role="status" aria-live="polite">
      <span className="h-5 w-5 animate-spin rounded-full border-[3px] border-green border-t-transparent motion-reduce:animate-none" aria-hidden />
      {label}
    </div>
  );
}

export function ErrorState({ error, onRetry, title = "Something went wrong" }: { error: unknown; onRetry?: () => void; title?: string }) {
  return (
    <div className="mx-auto my-8 flex max-w-md flex-col items-center gap-2 rounded-[6px] bg-mist px-6 py-10 text-center" role="alert">
      <strong className="text-lg font-semibold text-ink">{title}</strong>
      <p className="m-0 text-[15px] text-muted">{errorMessage(error)}</p>
      {onRetry && (
        <button type="button" className="mt-2 h-11 rounded-[4px] border border-ink bg-white px-5 text-[14px] font-semibold text-ink hover:bg-mist" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

/** Friendly empty state. `icon` is accepted for compatibility; the design uses the logo mark, not emoji. */
export function EmptyState({ title, children }: { icon?: string; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-[6px] bg-mist px-6 py-10 text-center">
      <strong className="text-lg font-semibold text-ink">{title}</strong>
      {children && <div className="max-w-md text-[16px] text-ink-soft">{children}</div>}
    </div>
  );
}

export function Alert({ tone = "info", children, className = "" }: { tone?: "info" | "warn" | "danger" | "success"; children: ReactNode; className?: string }) {
  const cls = {
    info: "border-line bg-mist text-ink",
    warn: "border-[#efc9bf] bg-peach text-ink",
    danger: "border-[#efc9bf] bg-red-50 text-red-text",
    success: "border-green-pale bg-green-soft text-green",
  }[tone];
  return (
    <div className={`rounded-[6px] border px-4 py-3 text-[14px] leading-snug font-medium ${cls} ${className}`} role={tone === "danger" ? "alert" : undefined}>
      {children}
    </div>
  );
}

export function Breadcrumbs({ items, className = "mb-3" }: { items: { label: string; to?: string }[]; className?: string }) {
  return (
    <nav aria-label="Breadcrumb" className={`text-[13px] text-muted ${className}`}>
      <ol className="m-0 flex list-none flex-wrap items-center gap-x-2 gap-y-1 p-0">
        {items.map((it, i) => (
          <li key={i} className="flex items-center gap-2">
            {i > 0 && <span aria-hidden>/</span>}
            {it.to ? (
              <Link to={it.to} className="text-ink-soft underline underline-offset-2 hover:text-green">
                {it.label}
              </Link>
            ) : (
              <span aria-current="page">{it.label}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** Selling price in Baloo 2 with the MRP struck through; the large size adds the design's "Save ₹…" pill. */
export function Price({ price, mrp, size = "md", from = false }: { price: number; mrp?: number | null; size?: "sm" | "md" | "lg"; from?: boolean }) {
  const off = mrp ? discountPercent(mrp, price) : 0;
  const big = { sm: "text-[22px]", md: "text-[27px]", lg: "text-[clamp(36px,3.4vw,46px)]" }[size];
  return (
    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
      <span className={`${big} leading-[1.1] font-semibold text-ink`}>
        {from && <span className="mr-1 font-sans text-[15px] font-medium text-muted">from</span>}
        {rupees(price)}
      </span>
      {off > 0 && mrp && (
        <>
          <span className={`${size === "lg" ? "text-[17px]" : "text-[15px]"} text-muted`}>
            {size === "lg" ? "MRP " : <span className="sr-only">MRP </span>}
            <s>{rupees(mrp)}</s>
          </span>
          <span className={`${size === "lg" ? "text-[17px]" : "text-[15px]"} font-medium text-green-mid`}>{off}% off</span>
        </>
      )}
    </div>
  );
}

const PET_EMOJI: Record<string, string> = { dog: "🐕", cat: "🐈", bird: "🦜", fish: "🐠", small_animal: "🐹", all: "🐾" };

/** Kept for older callers; the design itself uses illustrations, not emoji. */
export function petEmoji(pet: PetType | string | null | undefined) {
  return PET_EMOJI[pet ?? "all"] ?? "🐾";
}

/** Background behind pack artwork: the design's warm grey tile for every pack. */
export function packTint(_look?: Pick<PackLook, "tone" | "kind">) {
  return "#F2F2EF";
}

/**
 * Product picture: the real photo when there is one, otherwise the design's pack artwork
 * (shape and colours picked from the product's name, pet and category).
 */
export function ProductImage({
  src,
  alt,
  pet,
  className = "",
  eager = false,
  size = 600,
  brand,
  packSize,
  category,
  id,
  tinted = true,
}: {
  src: string | null | undefined;
  alt: string;
  pet?: PetType | string | null;
  className?: string;
  eager?: boolean;
  size?: number;
  brand?: string | null;
  /** Pack size shown on the artwork's label band, e.g. "3 kg". */
  packSize?: string | null;
  category?: string | null;
  id?: number | string;
  /** Put the artwork on a matching light background. */
  tinted?: boolean;
}) {
  if (!src) {
    const look = packLook({ id: id ?? alt, name: alt, pet: pet ?? null, category: category ?? null });
    return (
      <div className={`flex aspect-square w-full items-center justify-center ${className}`} style={tinted ? { background: packTint(look) } : undefined} role="img" aria-label={alt}>
        <div className="w-[62%]">
          <Pack {...look} brand={brand ?? ""} size={packSize ?? ""} />
        </div>
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={alt}
      width={size}
      height={size}
      loading={eager ? "eager" : "lazy"}
      decoding="async"
      className={`aspect-square w-full bg-white object-contain ${className}`}
    />
  );
}

export function QtyStepper({ value, onChange, max = 20, min = 1, label = "Quantity", compact = false }: { value: number; onChange: (v: number) => void; max?: number; min?: number; label?: string; compact?: boolean }) {
  const h = compact ? "h-9 w-9" : "h-11 w-11";
  return (
    <div className={`inline-flex items-center rounded-[4px] bg-white ${compact ? "" : "border border-edge"}`} role="group" aria-label={label}>
      <button type="button" className={`${h} flex items-center justify-center rounded-[4px] text-lg text-ink hover:bg-mist disabled:opacity-40`} onClick={() => onChange(value - 1)} disabled={value <= min} aria-label="Decrease quantity">
        −
      </button>
      <span className={`px-1 text-center text-[17px] font-semibold ${compact ? "min-w-7" : "min-w-9"}`} aria-live="polite" aria-label={`${label}: ${value}`}>
        {value}
      </span>
      <button type="button" className={`${h} flex items-center justify-center rounded-[4px] text-lg text-ink hover:bg-mist disabled:opacity-40`} onClick={() => onChange(value + 1)} disabled={value >= max} aria-label="Increase quantity">
        +
      </button>
    </div>
  );
}

export function MedicineBadge({ cls }: { cls: string | null | undefined }) {
  if (!cls || cls === "ordinary") return null;
  const box = "inline-flex self-start rounded-[3px] border px-2 py-[3px] text-[12px] leading-tight font-medium";
  if (cls === "prescription") return <span className={`${box} border-red-text text-red-text`}>Prescription required</span>;
  if (cls === "otc") return <span className={`${box} border-edge text-ink-soft`}>Vet medicine</span>;
  return <span className={`${box} border-red-text text-red-text`}>Not sold online</span>;
}

/** Big Shrikhand page heading with an optional line under it. */
export function PageTitle({ children, sub }: { children: ReactNode; sub?: ReactNode }) {
  return (
    <div className="mb-6">
      <h1 className="m-0 text-[clamp(32px,3.2vw,42px)] leading-tight font-semibold tracking-[-0.02em] text-ink">{children}</h1>
      {sub && <p className="mt-2 mb-0 text-[15px] text-ink-soft">{sub}</p>}
    </div>
  );
}

/** Field wrapper with label, hint and error wired to aria-describedby. */
export function FormField({ id, label, error, hint, children, optional, className = "" }: { id: string; label: ReactNode; error?: string | null; hint?: ReactNode; children: ReactNode; optional?: boolean; className?: string }) {
  return (
    <div className={className}>
      <label htmlFor={id} className="label">
        {label}
        {optional && <span className="ml-1 font-normal text-muted">(optional)</span>}
      </label>
      {children}
      {error ? (
        <p id={`${id}-err`} className="mt-1.5 mb-0 text-[14px] font-semibold text-red-text">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className="mt-1.5 mb-0 text-[14px] text-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function describedBy(id: string, error?: string | null, hint?: unknown) {
  return error ? `${id}-err` : hint ? `${id}-hint` : undefined;
}

export { errorMessage };
