import { type ReactNode, useEffect, useId, useState } from "react";
import { Link } from "react-router";
import { Pack, packLook } from "../../art/Pack";
import { storeApi } from "../../lib/api";
import { rupees } from "../../lib/format";
import { MAX_LINE_QTY, useCart } from "../cart";
import type { ProductDetail, Quote, QuoteLine } from "../types";
import { MedicineBadge } from "./bits";

/* The design's "Your cart" column on the checkout (grey panel on the right). */

export function Receipt({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`flex flex-col gap-6 ${className}`}>{children}</div>;
}

/** Checkout section heading (design: 20px semibold). */
export function DisplayH2({ children, id, className = "" }: { children: ReactNode; id?: string; className?: string }) {
  return (
    <h2 id={id} className={`m-0 text-[20px] leading-tight font-semibold text-ink ${className}`}>
      {children}
    </h2>
  );
}

/**
 * Brand / pet / category for the products in the cart, for the pack artwork. The quote has the
 * prices; this only fetches what the thumbnails need (edge-cached product pages, once per visit).
 */
const productCache = new Map<string, Promise<ProductDetail | null>>();
export function useLineProducts(slugs: string[]) {
  const key = [...new Set(slugs)].sort().join("\n");
  const [map, setMap] = useState<Record<string, ProductDetail | null>>({});
  useEffect(() => {
    let alive = true;
    for (const slug of key.split("\n").filter(Boolean)) {
      if (!productCache.has(slug)) productCache.set(slug, storeApi.get<ProductDetail>(`/products/${encodeURIComponent(slug)}`).catch(() => null));
      void productCache.get(slug)!.then((d) => {
        if (alive) setMap((m) => (slug in m ? m : { ...m, [slug]: d }));
      });
    }
    return () => {
      alive = false;
    };
  }, [key]);
  return map;
}

/** Photo when the product has one, otherwise the design's pack artwork (brand + pack size). */
function LineThumb({ line, product }: { line: QuoteLine; product: ProductDetail | null | undefined }) {
  const photo = line.image_url ?? product?.images[0]?.url ?? null;
  if (photo) return <img src={photo} alt="" width={56} height={68} loading="lazy" decoding="async" className="block aspect-[56/68] w-full object-contain" />;
  // Wait for the product so the pack doesn't change shape or colour once its details arrive.
  if (product === undefined) return <div className="aspect-[56/68] w-full" />;
  // Same inputs as the product cards, so a product keeps its pack look from listing to cart.
  const look = packLook({ id: line.product_id, name: line.product_name, category: product?.category?.name ?? null, pet: product?.pet_type ?? null, text: product?.brand ?? null });
  return <Pack {...look} brand={product?.brand ?? ""} title={line.product_name} size={line.variant_title} rx={line.medicine_class === "prescription"} />;
}

const STEP = "flex h-9 w-9 items-center justify-center rounded-[4px] border-0 bg-transparent text-[18px] leading-none text-ink hover:bg-sage disabled:cursor-not-allowed disabled:opacity-35";

/** Cart lines with thumbnails, quantity steppers and remove, priced by the quote. */
export function ReceiptLines({ quote, maxQty = MAX_LINE_QTY, locked = false, stale = false }: { quote: Quote; maxQty?: number; locked?: boolean; stale?: boolean }) {
  const { lines, setQty, remove, announce } = useCart();
  const products = useLineProducts(quote.lines.map((l) => l.product_slug));
  // Quantities follow the cart at once; prices follow when the new quote arrives. Once the order is
  // placed (locked) the cart is empty, so the placed quote is shown as it was.
  const qtyOf = (l: QuoteLine) => (locked ? l.quantity : (lines.find((c) => c.variant_id === l.variant_id)?.quantity ?? 0));
  const shown = quote.lines.filter((l) => qtyOf(l) > 0);
  // Cart lines the server no longer knows about (deleted variants).
  const missing = locked || stale ? [] : lines.filter((l) => !quote.lines.some((q) => q.variant_id === l.variant_id));

  const change = (l: QuoteLine, v: number) => {
    setQty(l.variant_id, v);
    announce(v <= 0 ? `Removed ${l.product_name} from your cart` : `${l.product_name}: quantity ${v}`);
  };

  return (
    <ul className="m-0 flex list-none flex-col gap-5 p-0" aria-label="Items in your cart">
      {shown.map((l) => (
        <li key={l.variant_id} className="flex items-start gap-4">
          <Link to={`/product/${l.product_slug}`} tabIndex={-1} aria-hidden className="box-border flex aspect-[72/88] w-[72px] flex-none items-center justify-center rounded-[4px] border border-line bg-white p-2">
            <LineThumb line={l} product={products[l.product_slug]} />
          </Link>
          <div className="min-w-0 flex-1 leading-[1.4]">
            <Link to={`/product/${l.product_slug}`} className="text-[15px] font-medium text-ink no-underline hover:underline">
              {l.product_name}
            </Link>
            <div className="text-[14px] text-muted">{l.variant_title}</div>
            {l.medicine_class !== "ordinary" && (
              <div className="mt-1 flex">
                <MedicineBadge cls={l.medicine_class} />
              </div>
            )}
            {l.error && (
              <p className="mt-1 mb-0 text-[15px] font-semibold text-red-text" role="alert">
                {l.error}
              </p>
            )}
            <div className="mt-1 -ml-2 flex items-center gap-1.5">
              <button type="button" className={STEP} disabled={locked} aria-label={qtyOf(l) <= 1 ? `Remove ${l.product_name}` : `One less ${l.product_name}`} onClick={() => change(l, qtyOf(l) - 1)}>
                −
              </button>
              <span className="min-w-5 text-center text-[15px]" aria-label={`Quantity ${qtyOf(l)}`}>
                {qtyOf(l)}
              </span>
              <button type="button" className={STEP} disabled={locked || qtyOf(l) >= maxQty} aria-label={`One more ${l.product_name}`} onClick={() => change(l, qtyOf(l) + 1)}>
                +
              </button>
            </div>
          </div>
          <div className="flex flex-col items-end justify-between self-stretch">
            <strong className={`text-[15px] font-semibold whitespace-nowrap ${l.error ? "text-muted line-through" : ""}`}>{rupees(l.line_subtotal_paise)}</strong>
            <button
              type="button"
              className="-mr-1 min-h-9 border-0 bg-transparent px-1 text-[13px] text-muted underline underline-offset-2 hover:text-red-text disabled:opacity-40"
              disabled={locked}
              onClick={() => {
                remove(l.variant_id);
                announce(`Removed ${l.product_name} from your cart`);
              }}
            >
              Remove<span className="sr-only"> {l.product_name}</span>
            </button>
          </div>
        </li>
      ))}
      {missing.map((l) => (
        <li key={l.variant_id} className="flex items-center gap-4">
          <div className="box-border flex aspect-[72/88] w-[72px] flex-none items-center justify-center rounded-[4px] border border-line bg-white p-2 text-[13px] text-muted" aria-hidden>
            —
          </div>
          <div className="min-w-0 flex-1 leading-[1.35]">
            <strong className="font-semibold">{l.snapshot?.name ?? "An item"}</strong>
            {l.snapshot?.title && <div className="text-[14px] text-muted">{l.snapshot.title}</div>}
            <p className="mt-1 mb-0 text-[15px] font-semibold text-red-text" role="alert">
              No longer available
            </p>
            <button type="button" className="-ml-2 min-h-9 border-0 bg-transparent px-2 text-[13px] text-muted underline underline-offset-2 hover:text-red-text" disabled={locked} onClick={() => remove(l.variant_id)}>
              Remove<span className="sr-only"> {l.snapshot?.name ?? "this item"}</span>
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Coupon code + Apply, with the applied / invalid message under it (design: receipt coupon row). */
export function CouponForm({ quote, pricedCoupon, locked = false }: { quote: Quote | null; /** Coupon the quote was priced with. */ pricedCoupon: string | null | undefined; locked?: boolean }) {
  const { meta, setMeta } = useCart();
  const [code, setCode] = useState(meta.coupon);
  const statusId = useId();
  useEffect(() => setCode(meta.coupon), [meta.coupon]);

  const applied = meta.coupon && quote ? quote.discounts.find((d) => d.code?.toUpperCase() === meta.coupon.toUpperCase()) : undefined;
  const removeCoupon = (
    <button
      type="button"
      className="ml-1 border-0 bg-transparent p-0 text-ink underline underline-offset-2 hover:text-red-text"
      disabled={locked}
      onClick={() => {
        setMeta({ coupon: "" });
        setCode("");
      }}
    >
      Remove<span className="sr-only"> coupon {meta.coupon}</span>
    </button>
  );

  return (
    <form
      className="flex flex-col gap-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        const c = code.trim().toUpperCase();
        if (c) setMeta({ coupon: c });
      }}
    >
      <div className="flex gap-2.5">
        <input
          aria-label="Coupon code"
          aria-describedby={statusId}
          placeholder="Coupon code"
          autoComplete="off"
          maxLength={30}
          value={code}
          disabled={locked}
          onChange={(e) => setCode(e.target.value)}
          className="box-border h-[50px] min-w-0 flex-1 rounded-[4px] border border-edge bg-white px-4 text-[15px] text-ink uppercase placeholder:text-faint placeholder:normal-case focus:border-green focus:outline-none"
        />
        <button type="submit" disabled={locked || !code.trim()} className="min-h-[50px] rounded-[4px] border border-ink bg-white px-5 text-[15px] font-medium text-ink hover:bg-sage disabled:cursor-not-allowed disabled:opacity-50">
          Apply
        </button>
      </div>
      <span id={statusId} role="status" className="text-[15px] leading-snug">
        {!meta.coupon ? null : !quote || (!locked && pricedCoupon !== meta.coupon) ? (
          <span className="text-muted">Checking {meta.coupon}…</span>
        ) : quote.coupon_error ? (
          <span className="text-red-deep">
            {quote.coupon_error.replace(/[.\s]+$/, "")}. {removeCoupon}
          </span>
        ) : (
          <span className="text-green-mid">
            {meta.coupon} applied{applied && applied.name && applied.name.toUpperCase() !== meta.coupon ? `: ${applied.name}` : ""}. {removeCoupon}
          </span>
        )}
      </span>
    </form>
  );
}

/** Empty cart: a short note and a way back to the shop. */
export function EmptyCart() {
  return (
    <div className="gutter flex flex-1 items-start justify-center pt-16 pb-20">
      <div className="flex w-full max-w-[480px] flex-col items-center gap-4 rounded-[6px] bg-mist px-6 py-12 text-center">
        <h1 className="m-0 text-[28px] leading-tight font-semibold">Your cart is empty</h1>
        <p className="m-0 text-[15px] text-ink-soft">Find what your pet needs, then come back here to check out.</p>
        <Link to="/shop" className="mt-1 inline-flex h-12 items-center rounded-[4px] bg-green px-8 text-[15px] font-semibold text-white no-underline hover:bg-green-deep">
          Start shopping
        </Link>
      </div>
    </div>
  );
}
