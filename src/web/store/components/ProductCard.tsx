import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { Pack, packLook } from "../../art/Pack";
import { storeApi } from "../../lib/api";
import { discountPercent, rupees } from "../../lib/format";
import { MAX_LINE_QTY, useCart } from "../cart";
import { useStoreData } from "../config";
import { errorMessage } from "../hooks";
import type { ProductDetail, ProductSummary } from "../types";

/**
 * Product card from the design: pack (or photo) on a grey tile, brand, name, pack size, price with
 * MRP and "% off", and an outlined "Add to cart". Corner badges: "Only a few left", "Prescription".
 */

/* Product details are fetched lazily (on hover/focus/click) to learn the variants; cached briefly. */
const details = new Map<string, { at: number; p: Promise<ProductDetail> }>();
export function loadDetail(slug: string) {
  const hit = details.get(slug);
  if (hit && Date.now() - hit.at < 60_000) return hit.p;
  const p = storeApi.get<ProductDetail>(`/products/${encodeURIComponent(slug)}`);
  details.set(slug, { at: Date.now(), p });
  p.catch(() => details.delete(slug));
  return p;
}

const NOT_ONLINE = ["restricted", "unclassified"];

/** Pack artwork or the product photo, centred on the design's grey tile. */
export function ProductTile({ p, eager = false, className = "", art = "w-[46%]" }: { p: ProductSummary; eager?: boolean; className?: string; art?: string }) {
  const out = !p.in_stock;
  const look = packLook({ id: p.id, name: p.name, category: p.category_name ?? null, pet: p.pet_type ?? null, text: p.brand });
  return (
    <div className={`flex items-center justify-center overflow-hidden rounded-[6px] bg-tile ${className}`}>
      {p.primary_image_url ? (
        <img src={p.primary_image_url} alt="" width={260} height={210} loading={eager ? "eager" : "lazy"} decoding="async" className={`h-[80%] w-[80%] object-contain ${out ? "opacity-45" : ""}`} />
      ) : (
        <div className={`${art} ${out ? "opacity-45" : ""}`}>
          <Pack {...look} brand={p.brand ?? ""} title={p.name} size={p.pack_title ?? ""} rx={p.medicine_class === "prescription"} />
        </div>
      )}
    </div>
  );
}

/** The card's tile from the design: padding 26 / 20 around a pack 58% wide (at most 170 px). */
function CardTile({ p, eager }: { p: ProductSummary; eager: boolean }) {
  const out = !p.in_stock;
  const look = packLook({ id: p.id, name: p.name, category: p.category_name ?? null, pet: p.pet_type ?? null, text: p.brand });
  return (
    <div className="flex justify-center rounded-[6px] bg-tile pt-[26px] pb-5">
      <div className={`aspect-[200/260] w-[58%] max-w-[170px] ${out ? "opacity-45" : ""}`}>
        {p.primary_image_url ? (
          <img src={p.primary_image_url} alt="" width={170} height={221} loading={eager ? "eager" : "lazy"} decoding="async" className="h-full w-full object-contain" />
        ) : (
          <Pack {...look} brand={p.brand ?? ""} title={p.name} size={p.pack_title ?? ""} rx={p.medicine_class === "prescription"} />
        )}
      </div>
    </div>
  );
}

/** "₹975  MRP ₹1,150  15% off" */
export function PriceLine({ price, mrp, size = "md" }: { price: number; mrp?: number | null; size?: "md" | "lg" }) {
  const off = mrp ? discountPercent(mrp, price) : 0;
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <strong className={`${size === "lg" ? "text-[32px] leading-tight" : "text-[18px]"} font-semibold text-ink`}>{rupees(price)}</strong>
      {off > 0 && mrp ? (
        <>
          <span className={`${size === "lg" ? "text-[15px]" : "text-[14px]"} text-muted`}>
            MRP <s>{rupees(mrp)}</s>
          </span>
          <span className={`${size === "lg" ? "text-[15px] text-green-mid" : "text-[14px] text-off"} font-medium`}>{off}% off</span>
        </>
      ) : null}
    </div>
  );
}

export function CornerBadge({ children }: { children: React.ReactNode }) {
  return <span className="absolute top-2.5 left-2.5 rounded-[4px] border border-rule bg-white px-2 py-[3px] text-[13px] font-medium text-ink">{children}</span>;
}

export function ProductCard({ p, eager = false }: { p: ProductSummary; eager?: boolean }) {
  const { lines, add, announce } = useCart();
  const { config } = useStoreData();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);

  const href = `/product/${p.slug}`;
  const out = !p.in_stock;
  const notOnline = NOT_ONLINE.includes(p.medicine_class ?? "");
  const needsRx = p.medicine_class === "prescription";
  const inCart = lines.reduce((n, l) => (l.snapshot?.slug === p.slug ? n + l.quantity : n), 0);
  const fewLeft = !out && !!p.few_left;

  const prefetch = () => {
    if (!out && !needsRx && !notOnline) void loadDetail(p.slug).catch(() => undefined);
  };

  // Adds straight to the cart only when there is exactly one size to buy and nothing to check
  // (no prescription, sold online); anything else goes to the product page to choose.
  const onAdd = async () => {
    if (busy) return;
    if (needsRx || notOnline) return navigate(href);
    setBusy(true);
    try {
      const d = await loadDetail(p.slug);
      const buyable = d.variants.filter((v) => v.in_stock && !v.expired);
      if (d.variants.length !== 1 || buyable.length !== 1 || d.requires_prescription || NOT_ONLINE.includes(d.medicine_class)) return navigate(href);
      const v = buyable[0]!;
      const maxQty = config?.checkout.max_qty_per_line ?? MAX_LINE_QTY;
      const have = lines.find((l) => l.variant_id === v.id)?.quantity ?? 0;
      if (have >= maxQty) return announce(`You already have ${have} × ${d.name} in your cart, the most for one order`);
      add({ variant_id: v.id, quantity: 1, snapshot: { name: d.name, slug: d.slug, title: v.title, price_paise: v.price_paise, image: d.images[0]?.url ?? null } }, maxQty);
      announce(`Added 1 × ${d.name} (${v.title}) to cart`);
    } catch (e) {
      announce(`Couldn't add to cart. ${errorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const label = needsRx ? "Add prescription" : notOnline ? "See details" : busy ? "Adding…" : inCart ? `Added (${inCart})` : "Add to cart";

  return (
    <article className="flex h-full flex-col gap-3.5 text-[15px] leading-[1.45] text-ink">
      {/* Same link as the title, so it is hidden from keyboard and screen readers. */}
      <Link to={href} tabIndex={-1} aria-hidden="true" className="relative block">
        <CardTile p={p} eager={eager} />
        {needsRx ? <CornerBadge>Prescription</CornerBadge> : fewLeft ? <CornerBadge>Only a few left</CornerBadge> : null}
      </Link>
      <div className="flex flex-1 flex-col gap-0.5">
        {p.brand && <span className="text-[14px] text-muted">{p.brand}</span>}
        <Link to={href} className="text-[16px] leading-[1.35] font-medium text-ink no-underline hover:underline hover:underline-offset-2" onPointerEnter={prefetch} onFocus={prefetch}>
          {p.name}
        </Link>
        {p.pack_title && (
          <span className="text-[14px] text-muted">
            {p.pack_title}
            {p.variant_count && p.variant_count > 1 ? ` · ${p.variant_count} sizes` : ""}
          </span>
        )}
      </div>
      <PriceLine price={p.min_price_paise} mrp={p.mrp_paise} />
      {out ? (
        <span className="flex h-11 items-center justify-center rounded-[6px] border border-tile bg-tile font-semibold text-muted">Out of stock</span>
      ) : (
        <button
          type="button"
          onClick={() => void onAdd()}
          onPointerEnter={prefetch}
          onFocus={prefetch}
          aria-busy={busy || undefined}
          className={`h-11 rounded-[6px] border px-3 font-semibold transition-colors motion-reduce:transition-none ${inCart ? "border-green bg-green text-white hover:bg-green-deep" : "border-green bg-white text-green hover:bg-green-soft"} ${busy ? "cursor-progress opacity-70" : ""}`}
        >
          {label}
          <span className="sr-only">: {p.name}</span>
        </button>
      )}
    </article>
  );
}

/** Desktop columns: 4 on home and vet pages, 3 beside the listing filters. Phones get 2. */
const COLS = {
  3: "grid-cols-2 min-[1000px]:grid-cols-3",
  4: "grid-cols-2 min-[900px]:grid-cols-4",
} as const;

export function ProductGrid({ items, eagerCount = 0, cols = 4 }: { items: ProductSummary[]; eagerCount?: number; cols?: keyof typeof COLS }) {
  return (
    <ul className={`m-0 grid list-none gap-x-[clamp(12px,1.7vw,24px)] gap-y-11 p-0 ${COLS[cols]}`}>
      {items.map((p, i) => (
        <li key={p.id} className="flex min-w-0 flex-col">
          <ProductCard p={p} eager={i < eagerCount} />
        </li>
      ))}
    </ul>
  );
}

export function ProductGridSkeleton({ count = 8, cols = 4 }: { count?: number; cols?: keyof typeof COLS }) {
  return (
    <ul className={`m-0 grid list-none gap-x-[clamp(12px,1.7vw,24px)] gap-y-11 p-0 ${COLS[cols]}`} aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <li key={i} className="flex min-w-0 flex-col gap-2.5">
          <div className="aspect-[5/4] animate-pulse rounded-[6px] bg-tile motion-reduce:animate-none" />
          <div className="h-3.5 w-1/4 rounded bg-mist" />
          <div className="h-4 w-4/5 rounded bg-mist" />
          <div className="h-4 w-1/3 rounded bg-mist" />
          <div className="mt-2 h-11 rounded-[6px] border border-rule" />
        </li>
      ))}
    </ul>
  );
}
