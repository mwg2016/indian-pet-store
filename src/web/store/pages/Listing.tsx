import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router";
import { storeApi } from "../../lib/api";
import { Breadcrumbs, ErrorState } from "../components/bits";
import { ProductGrid, ProductGridSkeleton } from "../components/ProductCard";
import { useStoreData } from "../config";
import { errorMessage, useDocumentMeta, useFetch } from "../hooks";
import { type Category, type Facets, type Page, PET_LABEL, type PetType, type ProductSummary } from "../types";

/*
 * Product listing from the design. Two layouts:
 *  - "Dog food": filters on the left, three columns of products;
 *  - "Vet and health" (a category with sub-categories, or a health category): chips for the
 *    sub-categories, four columns, "Hide prescription items" and "How prescription orders work".
 * Used for /shop, /c/:slug, /search and /offers.
 */

type Mode = "shop" | "category" | "search" | "offers";

const SORTS = [
  { value: "popular", label: "Popular" },
  { value: "newest", label: "Newest" },
  { value: "price_asc", label: "Price, low to high" },
  { value: "price_desc", label: "Price, high to low" },
  { value: "name", label: "Name, A to Z" },
] as const;

const PAGE_SIZE = 24;
const PET_KEYS = Object.keys(PET_LABEL) as PetType[];
const BRANDS_SHOWN = 6;
const inr = (r: number) => "₹" + r.toLocaleString("en-IN");
const isHealth = (c: Category) => /health|vet|medic|pharma/i.test(`${c.slug} ${c.name}`);
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

export default function Listing({ mode }: { mode: Mode }) {
  const { slug } = useParams();
  const [params, setParams] = useSearchParams();
  const { hash } = useLocation();
  const { categories, loading: storeLoading } = useStoreData();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [hideRx, setHideRx] = useState(false);

  const q = mode === "search" ? (params.get("q") ?? "").trim() : "";
  const pet = PET_KEYS.includes(params.get("pet") as PetType) ? (params.get("pet") as PetType) : undefined;
  const brand = params.get("brand") ?? undefined;
  const minR = params.get("min") ? Number(params.get("min")) : undefined;
  const maxR = params.get("max") ? Number(params.get("max")) : undefined;
  const inStock = params.get("in_stock") === "1";
  const sortParam = params.get("sort");
  const sort = SORTS.some((s) => s.value === sortParam) ? (sortParam as (typeof SORTS)[number]["value"]) : "popular";
  const category = mode === "category" ? categories.find((c) => c.slug === slug) : undefined;
  const parent = category?.parent_id ? categories.find((c) => c.id === category.parent_id) : undefined;
  // The chips layout belongs to the parent when looking at one of its sub-categories.
  const family = parent ?? category;
  const children = family ? categories.filter((c) => c.parent_id === family.id) : [];
  const chips = !!family && (children.length > 0 || isHealth(family));

  const filters = useMemo(
    () => ({
      q: q || undefined,
      category: mode === "category" ? slug : undefined,
      offers: mode === "offers" ? 1 : undefined,
      pet,
      brand,
      min_price: minR !== undefined && Number.isFinite(minR) ? Math.round(minR * 100) : undefined,
      max_price: maxR !== undefined && Number.isFinite(maxR) ? Math.round(maxR * 100) : undefined,
      in_stock: inStock ? 1 : undefined,
      sort,
    }),
    [q, mode, slug, pet, brand, minR, maxR, inStock, sort],
  );
  const filterKey = JSON.stringify(filters);

  const facets = useFetch("facets", () => storeApi.get<Facets>("/facets"));

  // Paged results with "load more"; resets whenever filters change.
  const [items, setItems] = useState<ProductSummary[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [moreLoading, setMoreLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [moreError, setMoreError] = useState<string | null>(null);
  const seq = useRef(0);

  const loadFirst = () => {
    const my = ++seq.current;
    setLoading(true);
    setError(null);
    setMoreError(null);
    storeApi
      .get<Page<ProductSummary>>("/products", { ...filters, page: 1, limit: PAGE_SIZE })
      .then((r) => {
        if (my !== seq.current) return;
        setItems(r.items);
        setHasMore(r.has_more);
        setPage(1);
      })
      .catch((e) => my === seq.current && setError(e))
      .finally(() => my === seq.current && setLoading(false));
  };

  useEffect(loadFirst, [filterKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // "#prescriptions" (from the home page) scrolls to the explainer once products are in.
  useEffect(() => {
    if (!loading && hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: "start" });
  }, [loading, hash]);

  const loadMore = async () => {
    const my = seq.current;
    setMoreLoading(true);
    setMoreError(null);
    try {
      const r = await storeApi.get<Page<ProductSummary>>("/products", { ...filters, page: page + 1, limit: PAGE_SIZE });
      if (my !== seq.current) return;
      setItems((cur) => {
        const seen = new Set(cur.map((p) => p.id));
        return [...cur, ...r.items.filter((p) => !seen.has(p.id))];
      });
      setHasMore(r.has_more);
      setPage((p) => p + 1);
    } catch (e) {
      setMoreError(errorMessage(e));
    } finally {
      setMoreLoading(false);
    }
  };

  const update = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === "") next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };
  const clearAll = () => update({ pet: null, brand: null, min: null, max: null, in_stock: null });

  const missing = mode === "category" && !storeLoading && categories.length > 0 && !category;
  const title =
    mode === "search" ? (q ? `Results for “${q}”` : "Search") : mode === "offers" ? "Offers" : mode === "category" ? (category?.name ?? (missing ? "Category not found" : "")) : pet ? `Shop for ${PET_LABEL[pet].toLowerCase()}` : "All products";
  const sub = mode === "search" ? (q ? null : "Find food, treats, accessories or brands.") : mode === "offers" ? "Products priced below their MRP right now." : (category?.description ?? null);
  useDocumentMeta(title || null, category?.description ?? null);

  const rxItems = items.filter((p) => p.medicine_class === "prescription");
  const shown = hideRx ? items.filter((p) => p.medicine_class !== "prescription") : items;
  const activeCount = [pet, brand, minR !== undefined || maxR !== undefined ? 1 : undefined, inStock ? 1 : undefined].filter(Boolean).length;
  const countText = loading ? "Loading products…" : `${shown.length}${hasMore ? "+" : ""} ${shown.length === 1 && !hasMore ? "product" : "products"}`;
  const crumbs = [{ label: "Home", to: "/" }, ...(parent ? [{ label: sentence(parent.name), to: `/c/${parent.slug}` }] : []), { label: title ? sentence(title.replace(/[“”]/g, "")) : "" }];

  if (missing || (mode === "search" && !q)) {
    return (
      <Head crumbs={crumbs} title={title} sub={sub}>
        <Notice title={missing ? "This category isn't available" : "What are you looking for?"}>
          {missing ? "It may have been renamed or removed. " : "Use the search box above to find food, treats, accessories or brands. "}
          <Link to="/shop" className="font-semibold text-green underline underline-offset-2">
            Browse all products
          </Link>
          .
        </Notice>
      </Head>
    );
  }

  const results = (cols: 3 | 4) =>
    loading ? (
      <ProductGridSkeleton count={cols * 2} cols={cols} />
    ) : error ? (
      <ErrorState error={error} onRetry={loadFirst} title="Couldn't load products" />
    ) : shown.length === 0 ? (
      <Notice title={activeCount > 0 ? "Nothing matches these filters" : mode === "search" ? `Nothing matches “${q}”` : "Nothing here yet"}>
        {activeCount > 0 ? (
          <button type="button" className="font-semibold text-green underline underline-offset-2" onClick={clearAll}>
            Clear all filters
          </button>
        ) : (
          <>
            {mode === "search" ? "Try a different word or " : "New products are on their way. "}
            <Link to="/shop" className="font-semibold text-green underline underline-offset-2">
              {mode === "search" ? "browse all products" : "Browse all products"}
            </Link>
            .
          </>
        )}
      </Notice>
    ) : (
      <>
        <ProductGrid items={shown} eagerCount={cols} cols={cols} />
        {hasMore && (
          <div className="mt-10 flex flex-col items-center gap-2">
            <button type="button" className="h-11 min-w-[180px] rounded-[4px] border border-green bg-white px-6 text-[14px] font-semibold text-green hover:bg-green-soft disabled:opacity-60" onClick={() => void loadMore()} disabled={moreLoading} aria-busy={moreLoading || undefined}>
              {moreLoading ? "Loading…" : "Load more"}
            </button>
            {moreError && (
              <p className="m-0 text-[14px] font-semibold text-red-text" role="alert">
                {moreError}
              </p>
            )}
          </div>
        )}
      </>
    );

  if (chips && family) {
    return (
      <Head crumbs={crumbs} title={title} sub={sub}>
        {(children.length > 0 || rxItems.length > 0) && (
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-line py-3.5">
            <nav aria-label={`${family.name} sections`} className="flex flex-wrap gap-2">
              <Chip to={`/c/${family.slug}`} current={!parent}>
                All
              </Chip>
              {children.map((c) => (
                <Chip key={c.id} to={`/c/${c.slug}`} current={c.slug === slug}>
                  {c.name}
                </Chip>
              ))}
            </nav>
            {rxItems.length > 0 && (
              <label className="flex min-h-10 cursor-pointer items-center gap-2.5 text-[14px] text-ink">
                <input type="checkbox" className="m-0 h-[18px] w-[18px] flex-none accent-green" checked={hideRx} onChange={(e) => setHideRx(e.target.checked)} />
                Hide prescription items
              </label>
            )}
          </div>
        )}
        <div className="flex flex-col gap-6 pt-7">
          <span role="status" aria-live="polite" className="text-[14px] text-muted">
            {countText}
          </span>
          {results(4)}
        </div>
        {(rxItems.length > 0 || isHealth(family)) && !loading && <RxExplainer show={rxItems.length > 0} />}
      </Head>
    );
  }

  const pets = (facets.data?.pets ?? []).filter((p) => p.pet_type !== "all");
  const brands = facets.data?.brands ?? [];
  const topCategories = categories.filter((c) => !c.parent_id);
  const qs = params.toString() ? `?${params}` : "";

  return (
    <Head crumbs={crumbs} title={title} sub={sub}>
      <div className="grid gap-x-12 gap-y-6 pt-7 min-[1000px]:grid-cols-[212px_minmax(0,1fr)]">
        <aside aria-label="Filters" className="flex min-w-0 flex-col">
          <div className="flex items-center justify-between gap-4 pb-5">
            <h2 className="m-0 text-[17px] font-semibold">Filters</h2>
            <div className="flex items-center gap-4">
              <button
                type="button"
                className="flex h-10 items-center gap-2 rounded-[4px] border border-edge bg-white px-3.5 text-[14px] font-semibold text-ink min-[1000px]:hidden"
                aria-expanded={filtersOpen}
                aria-controls="listing-filters"
                onClick={() => setFiltersOpen((o) => !o)}
              >
                {filtersOpen ? "Hide" : "Show"}
                {activeCount > 0 && <span className="rounded-full bg-green px-2 text-[12px] leading-5 text-white">{activeCount}</span>}
              </button>
              <button type="button" onClick={clearAll} className="border-0 bg-transparent p-0 text-[14px] text-green underline underline-offset-4 hover:text-green-deep">
                Clear all
              </button>
            </div>
          </div>

          <div id="listing-filters" className={`${filtersOpen ? "flex" : "hidden"} flex-col min-[1000px]:flex`}>
            {(mode === "shop" || mode === "search" || mode === "offers") && topCategories.length > 0 && (
              <Group title="Category">
                <ul className="m-0 list-none p-0">
                  {topCategories.map((c) => (
                    <li key={c.id}>
                      <Link to={`/c/${c.slug}${qs}`} className="flex min-h-9 items-center text-[14px] text-ink no-underline hover:text-green hover:underline">
                        {c.name}
                      </Link>
                    </li>
                  ))}
                </ul>
              </Group>
            )}

            {pets.length > 1 && (
              <Group title="Pet">
                {pets.map((p) => (
                  <Check key={p.pet_type} checked={pet === p.pet_type} onChange={() => update({ pet: pet === p.pet_type ? null : p.pet_type })}>
                    {PET_LABEL[p.pet_type] ?? p.pet_type}
                  </Check>
                ))}
              </Group>
            )}

            {brands.length > 0 && <BrandGroup brands={brands} brand={brand} onPick={(b) => update({ brand: b })} />}

            {facets.data && <PriceFilter price={facets.data.price} maxR={maxR} minR={minR} onMax={(v) => update({ max: v })} onClearMin={() => update({ min: null })} />}

            <div className="pt-5">
              <Check checked={inStock} onChange={() => update({ in_stock: inStock ? null : "1" })}>
                In stock only
              </Check>
            </div>
          </div>
        </aside>

        <section aria-label="Products" className="flex min-w-0 flex-col gap-6">
          <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2.5">
            <span role="status" aria-live="polite" className="text-[14px] text-muted">
              {countText}
            </span>
            <label className="flex items-center gap-3 text-[14px] text-muted">
              Sort by
              <select
                className="h-[44px] min-w-[164px] rounded-[4px] border border-edge bg-white px-3 font-[inherit] text-[14px] text-ink focus:border-green focus:outline-none"
                value={sort}
                onChange={(e) => update({ sort: e.target.value === "popular" ? null : e.target.value })}
              >
                {SORTS.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {results(3)}
        </section>
      </div>
    </Head>
  );
}

/** Breadcrumb, title, the line under it and a rule; the page body follows. */
function Head({ crumbs, title, sub, children }: { crumbs: { label: string; to?: string }[]; title: string; sub?: string | null; children: ReactNode }) {
  return (
    <div className="gutter pt-[26px] pb-[clamp(48px,6vw,80px)]">
      <div className="shell">
        <Breadcrumbs items={crumbs} className="mb-5" />
        <h1 className="m-0 text-[clamp(32px,3.2vw,42px)] leading-tight font-semibold tracking-[-0.02em] text-ink">{title || " "}</h1>
        {sub && <p className="mt-2 mb-0 max-w-[640px] text-[15px] text-ink-soft">{sub}</p>}
        <div className="mt-7 border-t border-line">{children}</div>
      </div>
    </div>
  );
}

function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-[6px] bg-mist px-6 py-10 text-center text-[15px] text-ink-soft">
      <strong className="mb-1 block text-[17px] font-semibold text-ink">{title}</strong>
      {children}
    </div>
  );
}

function Chip({ to, current, children }: { to: string; current: boolean; children: ReactNode }) {
  return (
    <Link
      to={to}
      aria-current={current ? "page" : undefined}
      className={`flex h-11 items-center rounded-[4px] border px-4 text-[14px] no-underline ${current ? "border-green bg-green-soft font-medium text-green" : "border-edge bg-white text-ink hover:border-green"}`}
    >
      {children}
    </Link>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="m-0 min-w-0 border-0 border-t border-line p-0 py-5">
      <legend className="float-left w-full p-0 pb-2.5 text-[14px] font-semibold">{title}</legend>
      <div className="clear-both">{children}</div>
    </fieldset>
  );
}

function Check({ checked, onChange, children }: { checked: boolean; onChange: () => void; children: ReactNode }) {
  return (
    <label className="flex min-h-9 cursor-pointer items-center gap-2.5 text-[14px]">
      <input type="checkbox" className="m-0 h-[18px] w-[18px] flex-none accent-green" checked={checked} onChange={onChange} />
      <span className="flex-1">{children}</span>
    </label>
  );
}

/** The API filters on one brand at a time: ticking a brand replaces the previous one. */
function BrandGroup({ brands, brand, onPick }: { brands: Facets["brands"]; brand: string | undefined; onPick: (b: string | null) => void }) {
  const [all, setAll] = useState(false);
  const pickedAt = brands.findIndex((b) => b.brand === brand);
  const shown = all || brands.length <= BRANDS_SHOWN + 1 ? brands : brands.filter((b, i) => i < BRANDS_SHOWN || i === pickedAt);
  return (
    <Group title="Brand">
      {shown.map((b) => (
        <Check key={b.brand} checked={brand === b.brand} onChange={() => onPick(brand === b.brand ? null : b.brand)}>
          {b.brand}
        </Check>
      ))}
      {brands.length > BRANDS_SHOWN + 1 && (
        <button type="button" className="mt-1 border-0 bg-transparent p-0 text-[14px] text-green underline underline-offset-4" onClick={() => setAll((a) => !a)} aria-expanded={all}>
          {all ? "Show fewer brands" : `Show all ${brands.length} brands`}
        </button>
      )}
    </Group>
  );
}

/** "Price up to" slider over the store's real price range; commits to the URL after the thumb settles. */
function PriceFilter({ price, maxR, minR, onMax, onClearMin }: { price: Facets["price"]; maxR?: number; minR?: number; onMax: (v: string | null) => void; onClearMin: () => void }) {
  const loR = price.min != null ? price.min / 100 : null;
  const hiR = price.max != null ? price.max / 100 : null;
  const span = loR != null && hiR != null ? hiR - loR : 0;
  const step = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000].find((s) => s >= span / 40) ?? 10000;
  const lo = loR != null ? Math.floor(loR / step) * step : 0;
  const hi = hiR != null ? Math.ceil(hiR / step) * step : 0;
  const current = maxR !== undefined && Number.isFinite(maxR) ? Math.min(Math.max(maxR, lo), hi) : hi;
  const [v, setV] = useState(current);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => setV(current), [current]);
  useEffect(() => () => clearTimeout(timer.current), []);

  if (loR == null || hiR == null || hi <= lo) return null;
  const change = (n: number) => {
    setV(n);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => onMax(n >= hi ? null : String(n)), 350);
  };
  return (
    <div className="border-t border-line pt-5">
      <label htmlFor="price-max" className="flex justify-between text-[14px] font-semibold">
        <span>Price up to</span>
        <span>{inr(v)}</span>
      </label>
      <input id="price-max" type="range" min={lo} max={hi} step={step} value={v} onChange={(e) => change(Number(e.target.value))} aria-valuetext={inr(v)} className="m-0 mt-2 h-8 w-full accent-green" />
      {minR !== undefined && Number.isFinite(minR) && (
        <p className="m-0 flex items-center justify-between text-[14px] text-ink-soft">
          From {inr(minR)}
          <button type="button" className="border-0 bg-transparent p-0 text-green underline underline-offset-4" onClick={onClearMin}>
            Remove
          </button>
        </p>
      )}
    </div>
  );
}

/** "How prescription orders work" (design: the vet and health listing). */
function RxExplainer({ show }: { show: boolean }) {
  const steps: Array<[string, string]> = [
    ["Upload the prescription", "A clear photo or PDF from your vet. Only our review staff can open it."],
    ["We check it", "Your order is held until an authorised person has reviewed it."],
    ["We confirm or cancel", "If we can’t approve it, the medicine is cancelled and any payment for it is refunded."],
  ];
  return (
    <section id="prescriptions" aria-labelledby="rx-how" className="mt-14 scroll-mt-6 rounded-[6px] bg-mist p-[clamp(22px,3.6vw,52px)]">
      <h2 id="rx-how" className="m-0 text-[clamp(22px,2.2vw,28px)] leading-tight font-semibold tracking-[-0.01em]">
        How prescription orders work
      </h2>
      {show ? (
        <ol className="m-0 mt-7 grid list-none gap-x-9 gap-y-6 p-0 min-[800px]:grid-cols-3">
          {steps.map(([t, d]) => (
            <li key={t} className="border-t-2 border-green pt-4">
              <strong className="block text-[15px] font-semibold">{t}</strong>
              <span className="text-[14px] text-ink-soft">{d}</span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="mt-3 mb-0 text-[14px] text-ink-soft">Prescription medicines aren’t sold online yet. Please ask us at the shop.</p>
      )}
      <p className="mt-7 mb-0 text-[14px] text-ink-soft">We don’t give dosage or treatment advice. For anything about your pet’s health, speak to your vet.</p>
    </section>
  );
}
