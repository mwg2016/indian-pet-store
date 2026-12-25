import { type ReactNode, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { isRichText, richTextToPlain, sanitizeRichText } from "../../../shared/richText";
import { ApiError, storeApi } from "../../lib/api";
import { istDate, rupees } from "../../lib/format";
import { Breadcrumbs, ErrorState, Spinner } from "../components/bits";
import { PinChecker } from "../components/PinChecker";
import { ProductGallery } from "../components/ProductGallery";
import { PriceLine, ProductGrid } from "../components/ProductCard";
import { RefillReminder } from "../components/RefillReminder";
import { MAX_LINE_QTY, useCart } from "../cart";
import { useStoreData } from "../config";
import { useDocumentMeta, useFetch } from "../hooks";
import { daysUntil, descriptionBlocks, formatGrams, splitDescription, unitPrice } from "../productInfo";
import { dropRx, type HeldRx, heldRx, holdRx, rxProblem } from "../rxStore";
import { PET_LABEL, type ProductDetail, type Variant } from "../types";

const NOT_ONLINE = ["restricted", "unclassified"];
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

/** Product page from the design (desktop: two columns; phones: the same page stacked). */
export default function ProductPage() {
  const { slug = "" } = useParams();
  const { data: p, error, loading, reload } = useFetch(`product:${slug}`, () => storeApi.get<ProductDetail>(`/products/${encodeURIComponent(slug)}`));

  useDocumentMeta(p ? `${p.name}${p.brand ? ` — ${p.brand}` : ""}` : null, p?.subtitle ?? (richTextToPlain(p?.description) || null));

  if (loading && !p) return <Spinner label="Loading product…" className="py-24" />;
  if (error) {
    if (error instanceof ApiError && error.status === 404)
      return (
        <div className="gutter py-16">
          <div className="shell mx-auto max-w-lg rounded-[6px] bg-mist px-6 py-10 text-center">
            <strong className="block text-lg font-semibold">This product isn’t available</strong>
            <p className="mt-1 mb-5 text-[15px] text-ink-soft">It may have been removed or is not sold online.</p>
            <Link to="/shop" className="inline-flex h-11 items-center rounded-[4px] bg-green px-6 text-[14px] font-semibold text-white no-underline hover:bg-green-deep">
              Browse products
            </Link>
          </div>
        </div>
      );
    return (
      <div className="gutter py-10">
        <ErrorState error={error} onRetry={reload} title="Couldn't load this product" />
      </div>
    );
  }
  if (!p) return null;
  return <ProductView key={p.id} p={p} />;
}

function ProductView({ p }: { p: ProductDetail }) {
  const { config } = useStoreData();
  const { add, lines, announce } = useCart();
  const maxQty = config?.checkout.max_qty_per_line ?? MAX_LINE_QTY;

  const [variantId, setVariantId] = useState<number | null>(() => (p.variants.find((v) => v.in_stock) ?? p.variants[0])?.id ?? null);
  const [qty, setQty] = useState(1);
  const [added, setAdded] = useState<{ n: number; title: string } | null>(null);
  const [rx, setRx] = useState<HeldRx | null>(null);

  const variant: Variant | undefined = useMemo(() => p.variants.find((v) => v.id === variantId), [p, variantId]);
  const inCart = lines.find((l) => l.variant_id === variantId)?.quantity ?? 0;
  const remainingQty = Math.max(0, maxQty - inCart);
  const blocked = NOT_ONLINE.includes(p.medicine_class);
  const needsRx = p.requires_prescription;
  const available = !!variant && variant.in_stock && !variant.expired && !blocked && remainingQty > 0;
  const canBuy = available && (!needsRx || !!rx);
  const gallery = useRef<HTMLDivElement>(null);
  const galleryTop = useStickyTop(gallery);
  const text = useMemo(() => splitDescription(richTextToPlain(p.description)), [p.description]);
  const expiryDays = variant?.expiry_date && !variant.expired ? daysUntil(variant.expiry_date) : null;

  useEffect(() => {
    if (!needsRx) return;
    let live = true;
    heldRx(p.id)
      .then((r) => live && setRx(r))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [needsRx, p.id]);

  const pick = (id: number) => {
    setVariantId(id);
    setQty(1);
    setAdded(null);
  };
  const changeQty = (v: number) => {
    setQty(Math.max(1, Math.min(v, Math.max(1, remainingQty))));
    setAdded(null);
  };
  const addToCart = (fromBar = false) => {
    if (!variant || !canBuy) return;
    const n = Math.min(qty, remainingQty);
    add({ variant_id: variant.id, quantity: n, snapshot: { name: p.name, slug: p.slug, title: variant.title, price_paise: variant.price_paise, image: p.images[0]?.url ?? null } }, maxQty);
    setAdded({ n, title: variant.title });
    setQty(1);
    // The confirmation is off screen when adding from the phone buy bar: use the cart toast too.
    if (fromBar) announce(`Added ${n} × ${p.name} (${variant.title}) to cart`);
  };

  // Phones: a slim buy bar appears once the main "Add to cart" button has scrolled out of view,
  // and hides again when the footer comes into view so it never covers the footer links.
  const buyRow = useRef<HTMLDivElement>(null);
  const [showBar, setShowBar] = useState(false);
  useEffect(() => {
    const el = buyRow.current;
    if (!el) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const footerTop = document.querySelector("footer")?.getBoundingClientRect().top ?? Infinity;
      setShowBar(el.getBoundingClientRect().bottom < 0 && footerTop > window.innerHeight);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [blocked, variantId]);

  const ctaLabel = !variant || variant.expired
    ? "Not available"
    : !variant.in_stock
      ? "Out of stock"
      : remainingQty === 0
        ? `${inCart} in cart, the most per order`
        : needsRx && !rx
          ? "Add a prescription first"
          : "Add to cart";

  const policy = (key: string) => config?.policies?.[key]?.trim() || null;
  const returnsKey = policy("returns") ? "returns" : policy("refund") ? "refund" : null;
  const returnsText = returnsKey ? policy(returnsKey)!.split(/\n\s*\n/)[0] : null;
  const subtitle = p.subtitle?.trim() || null;
  const ingredients = p.ingredients?.trim() || text.ingredients;
  const storage = [...new Set([text.storage, p.storage_instructions?.trim()].filter(Boolean))].join("\n");
  // The whole description sits under the title, so the sections lower down only show the product's own
  // fields (an ingredients list, a feeding guide, storage) and never repeat the description's text.
  const ownIngredients = p.ingredients?.trim() || null;
  const feeding = p.feeding_guide?.trim() || null;
  const ownStorage = p.storage_instructions?.trim() || null;
  const manufacturer = p.manufacturer?.trim() || null;
  const perUnit = variant ? unitPrice(variant) : null;

  const spec: Array<[string, ReactNode]> = [];
  if (needsRx || p.medicine_class === "otc") {
    if (p.pet_type && p.pet_type !== "all") spec.push(["For", PET_LABEL[p.pet_type] ?? p.pet_type]);
    if (ingredients) spec.push(["Active ingredient", ingredients]);
    if (p.brand) spec.push(["Brand", p.brand]);
    if (variant) spec.push(["Pack", variant.title]);
    if (variant?.expiry_date) spec.push(["Expiry", new Date(`${variant.expiry_date}T12:00:00+05:30`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "Asia/Kolkata" })]);
    if (storage) spec.push(["Storage", storage]);
    if (manufacturer) spec.push(["Manufacturer", manufacturer]);
    if (variant) spec.push(["SKU", variant.sku]);
    if (config?.store.drug_licence) spec.push(["Sold by", `${config.store.name}, drug licence ${config.store.drug_licence}`]);
  } else {
    if (p.brand) spec.push(["Brand", p.brand]);
    if (p.pet_type) spec.push(["For", PET_LABEL[p.pet_type] ?? p.pet_type]);
    if (p.category) spec.push(["Type", sentence(p.category.name)]);
    if (variant) {
      spec.push(["Pack size", variant.title]);
      if (variant.weight_grams && formatGrams(variant.weight_grams) !== variant.title.trim()) spec.push(["Net weight", formatGrams(variant.weight_grams)]);
      if (variant.pack_size && variant.pack_size > 1) spec.push(["Pack of", String(variant.pack_size)]);
      if (variant.expiry_date) spec.push(["Best before", istDate(`${variant.expiry_date}T12:00:00+05:30`)]);
    }
    if (manufacturer) spec.push(["Manufacturer", manufacturer]);
    if (variant) spec.push(["SKU", variant.sku]);
  }
  spec.push(["GST", `${(p.tax_rate_bp / 100).toFixed(p.tax_rate_bp % 100 ? 1 : 0)}%, included in the price`]);

  const related = p.related.slice(0, 4).map((r) => ({ ...r, pet_type: r.pet_type ?? p.pet_type }));
  const crumbs = [{ label: "Home", to: "/" }, ...(p.category ? [{ label: sentence(p.category.name), to: `/c/${p.category.slug}` }] : [{ label: "Shop", to: "/shop" }]), { label: p.name }];
  const regulated = p.medicine_class !== "ordinary";

  return (
    <div className="gutter pt-[26px] pb-[clamp(56px,6vw,88px)]">
      <div className="shell">
        <Breadcrumbs items={crumbs} />
        <div className="mt-6 grid grid-cols-1 gap-x-16 gap-y-8 min-[900px]:grid-cols-[minmax(0,1.07fr)_minmax(0,1fr)]">
          {/* Desktop: the pictures stay in view while the details on the right scroll (a gallery taller than the window sticks by its bottom). */}
          <div ref={gallery} className="min-w-0 min-[900px]:sticky min-[900px]:self-start" style={{ top: galleryTop }}>
            <ProductGallery p={p} packSize={variant?.title ?? null} />
          </div>

          <section aria-label="Buy" className="flex min-w-0 flex-col">
            {needsRx ? (
              <span className="self-start rounded-[3px] border border-red-text px-2.5 py-1 text-[13px] leading-tight font-medium text-red-text">Prescription required</span>
            ) : (
              p.brand && (
                <Link to={`/shop?brand=${encodeURIComponent(p.brand)}`} className="self-start text-[15px] text-ink-soft no-underline hover:text-green hover:underline">
                  {p.brand}
                  <span className="sr-only">: more from this brand</span>
                </Link>
              )
            )}
            <h1 className="mt-3 mb-0 text-[clamp(28px,2.6vw,36px)] leading-[1.15] font-semibold tracking-[-0.015em] text-balance text-ink">{p.name}</h1>
            {subtitle && <p className="mt-2.5 mb-0 text-[15px] whitespace-pre-line text-ink-soft">{subtitle}</p>}
            {variant && (
              <div className="mt-6">
                {needsRx || p.variants.length === 1 ? (
                  <div className="flex flex-wrap items-baseline gap-x-2.5">
                    <PriceLine price={variant.price_paise} mrp={variant.mrp_paise} size="lg" />
                    <span className="text-[15px] text-ink-soft">{needsRx ? `per ${variant.title.toLowerCase()}, inclusive of GST` : "Inclusive of GST"}</span>
                  </div>
                ) : (
                  <>
                    <PriceLine price={variant.price_paise} mrp={variant.mrp_paise} size="lg" />
                    <span className="mt-1 block text-[13px] text-muted">Inclusive of GST{perUnit ? ` · ${perUnit}` : ""}</span>
                  </>
                )}
              </div>
            )}

            {p.medicine_class === "otc" && <p className="mt-4 mb-0 rounded-[6px] bg-mist px-4 py-3 text-[14px] text-ink-soft">Veterinary product. Use as directed on the pack or by your vet. Speak to a vet if your pet is unwell.</p>}
            {blocked && (
              <p className="mt-4 mb-0 rounded-[6px] border border-[#efc9bf] bg-red-50 px-4 py-3 text-[14px] font-semibold text-red-text" role="alert">
                This product can’t be ordered online. Please visit or call the shop.
              </p>
            )}

            {p.variants.length > 1 && (
              <fieldset className="m-0 mt-7 min-w-0 border-0 p-0">
                <legend className="p-0 pb-3 text-[15px] font-semibold">Pack size</legend>
                <div className="grid grid-cols-3 gap-3">
                  {p.variants.map((v) => {
                    const on = v.id === variantId;
                    const unavailable = !v.in_stock || v.expired;
                    const per = unitPrice(v);
                    return (
                      <button
                        key={v.id}
                        type="button"
                        aria-pressed={on}
                        onClick={() => pick(v.id)}
                        className={`flex min-w-0 flex-col rounded-[4px] px-3 py-2.5 text-left leading-[1.4] text-ink transition-colors ${on ? "border-2 border-green bg-green-soft px-[11px] py-[9px]" : "border border-edge bg-white hover:border-green"}`}
                      >
                        <span className="text-[15px] font-medium break-words">{v.title}</span>
                        <span className="text-[15px]">{rupees(v.price_paise)}</span>
                        {unavailable ? <span className="text-[12px] font-medium text-red-text">{v.expired ? "Not available" : "Out of stock"}</span> : per && <span className="text-[12px] text-muted">{per.replace(" per ", "/")}</span>}
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            )}

            {variant && (
              <div className={`${p.variants.length > 1 ? "mt-4" : "mt-1.5"} text-[15px]`} aria-live="polite">
                {variant.expired ? (
                  <span className="text-red-text">This batch has expired and is not available.</span>
                ) : !variant.in_stock ? (
                  <span className="text-red-text">Out of stock right now. Check back soon or ask us on WhatsApp.</span>
                ) : variant.low_stock ? (
                  <span className="text-red-text">Only a few left</span>
                ) : (
                  <span className="text-green-mid">In stock</span>
                )}
                {expiryDays != null && expiryDays <= 60 && (
                  <span className="block text-[14px] text-ink-soft">
                    Best before {istDate(`${variant.expiry_date}T12:00:00+05:30`)} ({expiryDays} day{expiryDays === 1 ? "" : "s"} left)
                  </span>
                )}
              </div>
            )}

            {needsRx && available && <RxPicker productId={p.id} rx={rx} onChange={setRx} />}

            {!blocked && variant && (
              <div className="mt-6 flex flex-col gap-3">
                <div ref={buyRow} className="flex gap-3">
                  <Stepper value={qty} max={Math.max(1, remainingQty)} onChange={changeQty} disabled={!available} />
                  <button
                    type="button"
                    onClick={() => addToCart()}
                    disabled={!canBuy}
                    className="h-[52px] min-w-0 flex-1 rounded-[4px] bg-green px-5 text-[16px] font-semibold text-white transition-colors hover:bg-green-deep disabled:cursor-not-allowed disabled:bg-sage disabled:text-ink-soft"
                  >
                    {ctaLabel}
                  </button>
                </div>
                <div role="status" aria-live="polite" className="empty:hidden">
                  {added ? (
                    <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 rounded-[6px] bg-green-soft px-4 py-3 text-[14px]">
                      <span>
                        {added.n} × {added.title} added to your cart
                      </span>
                      <span className="flex flex-wrap gap-x-4">
                        <Link to="/cart" className="font-semibold text-green underline underline-offset-4">
                          View cart
                        </Link>
                        <Link to="/checkout" className="font-semibold text-green underline underline-offset-4">
                          Go to checkout
                        </Link>
                      </span>
                    </div>
                  ) : inCart > 0 ? (
                    <p className="m-0 text-[14px] text-ink-soft">
                      {inCart} of this size already in your{" "}
                      <Link to="/cart" className="font-semibold text-green underline underline-offset-4">
                        cart
                      </Link>
                      {remainingQty === 0 && ` (the most for one order is ${maxQty})`}
                    </p>
                  ) : null}
                </div>
                {needsRx && <p className="m-0 text-[14px] leading-relaxed text-ink-soft">Your order is held until an authorised person has checked the prescription. If we can’t approve it, we cancel the medicine and refund any payment for it.</p>}
              </div>
            )}

            {!needsRx && !blocked && (
              <div className="mt-6 rounded-[6px] border border-line">
                <PinChecker compact className="p-5" label="Delivery" />
                {!regulated && variant?.reminder && <RefillReminder rule={variant.reminder} />}
              </div>
            )}

            {needsRx && (
              <div className="mt-8">
                <Text title="Before you use it">Give this medicine only as your vet has directed. We can’t advise on dosage or on whether it suits your pet. If your pet seems unwell after taking it, contact your vet straight away.</Text>
              </div>
            )}

            {p.description?.trim() && <ProductDescription text={p.description} />}

            <div className="mt-8 border-t border-line">
              <Row title={needsRx || p.medicine_class === "otc" ? "Medicine details" : "Product details"}>
                <table className="w-full border-collapse text-[15px]">
                  <caption className="sr-only">{needsRx ? "Medicine details" : "Product details"}</caption>
                  <tbody>
                    {spec.map(([k, v], i) => (
                      <tr key={k} className={i < spec.length - 1 ? "border-b border-line" : ""}>
                        <th scope="row" className="w-[40%] py-3.5 pr-4 text-left align-top font-normal text-muted">
                          {k}
                        </th>
                        <td className="py-3.5 align-top break-words whitespace-pre-line text-ink">{v}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Row>
              {!needsRx && ownIngredients && (
                <Row title="Ingredients">
                  {ownIngredients}
                  {p.ingredients_note?.trim() && <span className="mt-2 block">{p.ingredients_note.trim()}</span>}
                </Row>
              )}
              {!needsRx && (feeding || ownStorage) && <Row title={feeding && ownStorage ? "Feeding and storage" : feeding ? "Feeding" : "Storage"}>{[feeding, ownStorage].filter(Boolean).join("\n")}</Row>}
              {needsRx && (
                <Row title="Your prescription stays private">
                  Only authorised review staff can open the file.{" "}
                  {policy("privacy") && (
                    <Link to="/policies/privacy" className="text-green underline underline-offset-4">
                      Read the privacy policy
                    </Link>
                  )}
                </Row>
              )}
              {returnsText && (
                <Row title="Returns">
                  {returnsText}{" "}
                  <Link to={`/policies/${returnsKey}`} className="text-green underline underline-offset-4">
                    Read the returns policy
                  </Link>
                </Row>
              )}
            </div>
          </section>
        </div>

        {related.length > 0 && (
          <section aria-labelledby="related" className="mt-14 border-t border-line pt-14">
            <h2 id="related" className="m-0 mb-7 text-[clamp(24px,2.2vw,28px)] leading-tight font-semibold tracking-[-0.01em]">
              Related products
            </h2>
            <ProductGrid items={related} cols={4} />
          </section>
        )}
      </div>

      {/* Phones: slim buy bar once the main button is off screen. */}
      {!blocked && variant && showBar && (
        <div className="fixed inset-x-0 bottom-0 z-30 flex items-center gap-3 border-t border-line bg-white px-4 py-3 shadow-[0_-6px_18px_rgba(27,31,29,0.08)] min-[900px]:hidden">
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-[14px] text-ink-soft">{variant.title}</div>
            <div className="text-[20px] font-semibold">{rupees(variant.price_paise)}</div>
          </div>
          <button type="button" onClick={() => addToCart(true)} disabled={!canBuy} className="h-12 rounded-[4px] bg-green px-6 text-[15px] font-semibold text-white hover:bg-green-deep disabled:cursor-not-allowed disabled:bg-sage disabled:text-ink-soft">
            {canBuy ? (qty > 1 ? `Add ${Math.min(qty, remainingQty)} to cart` : "Add to cart") : ctaLabel}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * The product's description in the right column, whole: the shop's rich text (cleaned again here with the
 * same rules the Worker uses), or older plain text as headings and paragraphs.
 */
function ProductDescription({ text }: { text: string }) {
  const rich = isRichText(text);
  const html = useMemo(() => (rich ? sanitizeRichText(text).replace(/<img /g, '<img loading="lazy" decoding="async" ').replace(/<iframe /g, '<iframe loading="lazy" ') : ""), [rich, text]);
  const blocks = useMemo(() => (rich ? [] : descriptionBlocks(text)), [rich, text]);
  if (!html && !blocks.length) return null;
  return (
    <div className="mt-8 text-[15px] leading-relaxed text-ink-soft">
      {rich ? (
        <div className="rich-text" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        blocks.map((b, i) =>
          b.heading ? (
            <h2 key={i} className={`${i ? "mt-4" : "mt-0"} mb-1 text-[15px] leading-snug font-semibold text-ink`}>
              {b.text}
            </h2>
          ) : (
            <p key={i} className={`${i && !blocks[i - 1].heading ? "mt-3" : "mt-0"} mb-0 whitespace-pre-line`}>
              {b.text}
            </p>
          ),
        )
      )}
    </div>
  );
}

/** A Shopify-style collapsible row under the description (closed until the shopper opens it). */
function Row({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="group border-b border-line">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-4 text-[16px] font-semibold text-ink [&::-webkit-details-marker]:hidden">
        {title}
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="flex-none transition-transform group-open:rotate-180">
          <path d="m3 5.5 4 4 4-4" />
        </svg>
      </summary>
      <div className="pb-5 text-[15px] leading-relaxed whitespace-pre-line text-ink-soft">{children}</div>
    </details>
  );
}

/** Sticky offset for the gallery: 24 px from the top, or, when it is taller than the window, so that its bottom stays in view. */
function useStickyTop(ref: React.RefObject<HTMLElement | null>, gap = 24) {
  const [top, setTop] = useState(gap);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setTop(Math.min(gap, window.innerHeight - el.offsetHeight - gap));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    window.addEventListener("resize", update);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [ref, gap]);
  return top;
}

function Text({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h2 className="m-0 mb-2.5 text-[21px] leading-tight font-semibold">{title}</h2>
      <p className="m-0 max-w-[62ch] text-[15px] leading-relaxed whitespace-pre-line text-ink-soft">{children}</p>
    </div>
  );
}

/**
 * "Your vet's prescription" (design: rx product page). The file stays in this browser until the
 * order is placed, then checkout sends it to the order; "Add to cart" waits for it.
 */
function RxPicker({ productId, rx, onChange }: { productId: number; rx: HeldRx | null; onChange: (r: HeldRx | null) => void }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);

  const take = async (file: File | undefined) => {
    if (!file) return;
    const problem = rxProblem(file);
    setErr(problem);
    if (problem) return;
    setBusy(true);
    try {
      onChange(await holdRx(productId, file));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Couldn't keep the file. You can upload it on the order page after checkout.");
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setErr(null);
    try {
      await dropRx([productId]);
    } catch {
      /* the file expires on its own */
    }
    onChange(null);
  };

  return (
    <section aria-labelledby={`${id}-h`} className="mt-6 rounded-[6px] border border-line p-5">
      <h2 id={`${id}-h`} className="m-0 text-[15px] font-semibold">
        Your vet’s prescription
      </h2>
      <p className="mt-1 mb-4 text-[14px] leading-relaxed text-ink-soft">It should show the vet’s name and registration number, your pet, the medicine and the date.</p>
      {rx ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[4px] bg-green-soft px-4 py-3 text-[14px]">
          <span className="min-w-0 break-all">
            <strong className="font-semibold text-green">Added:</strong> {rx.name} ({Math.max(1, Math.round(rx.size / 1024))} KB)
          </span>
          <span className="flex gap-4">
            <button type="button" className="border-0 bg-transparent p-0 text-green underline underline-offset-4" onClick={() => input.current?.click()}>
              Change
            </button>
            <button type="button" className="border-0 bg-transparent p-0 text-red-text underline underline-offset-4" onClick={() => void remove()}>
              Remove
            </button>
          </span>
        </div>
      ) : (
        <div
          className={`flex flex-col items-center gap-1 rounded-[4px] border border-dashed px-4 py-7 text-center text-[13px] text-muted ${over ? "border-green bg-green-soft" : "border-faint"}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            void take(e.dataTransfer.files?.[0]);
          }}
        >
          <button type="button" disabled={busy} className="border-0 bg-transparent p-0 text-[15px] font-medium text-green underline underline-offset-4 disabled:opacity-60" onClick={() => input.current?.click()}>
            {busy ? "Adding…" : "Choose a photo or PDF"}
          </button>
          JPG, PNG or PDF, up to 1.8 MB
        </div>
      )}
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp,application/pdf"
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          void take(f);
        }}
      />
      {err && (
        <p className="mt-2.5 mb-0 text-[14px] text-red-text" role="alert">
          {err}
        </p>
      )}
      <p className="mt-3 mb-0 text-[13px] text-muted">The file stays on this device until you place the order. Only our authorised review staff can open it.</p>
    </section>
  );
}

/** Quantity stepper from the design: a 52 px box with − and + buttons. */
function Stepper({ value, max, onChange, disabled }: { value: number; max: number; onChange: (v: number) => void; disabled?: boolean }) {
  return (
    <div className="box-border flex h-[52px] flex-none items-center rounded-[4px] border border-edge" role="group" aria-label="Quantity">
      <button type="button" aria-label="Decrease quantity" onClick={() => onChange(value - 1)} disabled={disabled || value <= 1} className="h-full w-10 text-[20px] text-ink hover:bg-mist disabled:cursor-not-allowed disabled:opacity-40">
        −
      </button>
      <span aria-live="polite" className="min-w-7 text-center text-[15px] font-medium">
        <span className="sr-only">Quantity </span>
        {value}
      </span>
      <button type="button" aria-label="Increase quantity" onClick={() => onChange(value + 1)} disabled={disabled || value >= max} className="h-full w-10 text-[20px] text-ink hover:bg-mist disabled:cursor-not-allowed disabled:opacity-40">
        +
      </button>
    </div>
  );
}
