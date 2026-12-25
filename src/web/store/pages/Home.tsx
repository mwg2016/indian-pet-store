import { type ReactNode, useMemo, useState } from "react";
import { Link } from "react-router";
import { brandTone, Pack, packLook } from "../../art/Pack";
import { storeApi } from "../../lib/api";
import { rupees } from "../../lib/format";
import { Alert, ErrorState } from "../components/bits";
import { PinChecker } from "../components/PinChecker";
import { ProductCard, ProductGridSkeleton } from "../components/ProductCard";
import { useStoreData, whatsappLink } from "../config";
import { paymentMethodsText } from "../delivery";
import { useDocumentMeta, useFetch } from "../hooks";
import type { Category, Facets, Page, ProductSummary, StoreConfig } from "../types";

/*
 * Storefront home, built to the design's measurements: page text 16 px / 1.55, sections 60–72 px
 * apart, headings 28 px or 28–40 px, 6 px corners on buttons and tiles, 8 px on panels.
 */

const H2 = "m-0 text-[28px] leading-[1.2] font-semibold tracking-[-0.02em]";
const H2_BIG = "m-0 text-[clamp(28px,2.9vw,40px)] leading-[1.12] font-semibold tracking-[-0.025em] text-balance";
const CARD_GRID = "m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(max(150px,22%),1fr))] gap-x-[clamp(12px,1.6vw,24px)] gap-y-10 p-0";
/** Reminders go out this many days before a pack runs out (the server's default lead_days). */
const LEAD_DAYS = 2;
const LASTS = [7, 10, 15, 30];

const isFood = (p: ProductSummary) => /food|kibble|meal/i.test(`${p.category_slug ?? ""} ${p.category_name ?? ""}`);
const isHealth = (c: Category) => /health|vet|medic|pharma/i.test(`${c.slug} ${c.name}`);
const lookOf = (p: ProductSummary) => packLook({ id: p.id, name: p.name, category: p.category_name ?? null, pet: p.pet_type ?? null, text: p.brand });
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

function addDays(d: Date, n: number) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}
const dayMonth = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });

function usePopular() {
  return useFetch("home:popular", () => storeApi.get<Page<ProductSummary>>("/products", { sort: "popular", in_stock: 1, limit: 48 }));
}

/**
 * A product's pack (or photo), sized by its parent. `blend` is for coloured backgrounds such as the hero:
 * catalogue photos come on white, and multiplying them into the background drops that white box.
 */
function ProductArt({ p, blend = false }: { p: ProductSummary; blend?: boolean }) {
  return p.primary_image_url ? (
    <img src={p.primary_image_url} alt="" loading="lazy" decoding="async" className={`aspect-[200/260] h-auto w-full object-contain${blend ? " mix-blend-multiply" : ""}`} />
  ) : (
    <Pack {...lookOf(p)} brand={p.brand ?? ""} title={p.name} size={p.pack_title ?? ""} rx={p.medicine_class === "prescription"} />
  );
}

/* ── Hero ── */

function HeroPacks({ items }: { items: ProductSummary[] }) {
  // The design's still life: a big food bag with a second bag behind it, a bottle and a carton.
  const looks = items.map((p) => ({ p, kind: lookOf(p).kind }));
  const taken: ProductSummary[] = [];
  const pick = (...kinds: string[]) => {
    for (const k of kinds) {
      // A bag or pouch in the still life is pet food: with real catalogue photos, a stapler drawn as a "bag" looks wrong.
      const hit = looks.find((x) => x.kind === k && !taken.includes(x.p) && (k === "bag" || k === "pouch" ? isFood(x.p) : true));
      if (hit) {
        taken.push(hit.p);
        return hit.p;
      }
    }
    return null;
  };
  const big = pick("bag");
  const back = pick("bag", "pouch");
  const bottle = pick("bottle");
  const box = pick("box");
  const art = (p: ProductSummary | null, fallback: Parameters<typeof Pack>[0]) => (p ? <ProductArt p={p} blend /> : <Pack {...fallback} />);
  return (
    <div className="relative flex w-full items-end justify-center pb-[5%]" aria-hidden="true">
      <div className="mr-[-4%] mb-[3%] w-[31%]">{art(back, { kind: "bag", tone: "#4B4453" })}</div>
      <div className="relative w-[47%]">{art(big, { kind: "bag", tone: "#8C3F2E" })}</div>
      <div className="relative mb-[1%] ml-[-4%] w-[22%]">{art(bottle, { kind: "bottle", tone: "#2C6562" })}</div>
      {/* The carton stands in front of the big bag. Blended photos show through each other there, so a
          catalogue photo leaves that spot empty; drawn pack artwork is opaque and still fills it. */}
      {!box?.primary_image_url && <div className="absolute bottom-0 left-[9%] w-[27%]">{art(box, { kind: "box", tone: "#2C6562" })}</div>}
    </div>
  );
}

function Hero({ config, popular, health }: { config: StoreConfig | null; popular: ProductSummary[]; health: Category | null }) {
  const city = config?.store.city?.trim();
  return (
    <section className="gutter overflow-hidden bg-sage" aria-labelledby="home-title">
      <div className="shell flex flex-wrap items-stretch gap-x-12">
        <div className="relative z-[1] flex flex-[1_1_420px] flex-col items-start justify-center gap-5 py-[clamp(44px,7vw,104px)]">
          <h1 id="home-title" className="m-0 text-[clamp(36px,4.3vw,60px)] leading-[1.06] font-semibold tracking-[-0.03em] text-balance">
            {health ? "Pet food and vet medicines from one local shop" : "Pet food and supplies from one local shop"}
          </h1>
          <p className="m-0 max-w-[29em] text-[19px] leading-[1.5] text-ink-soft">
            Delivered {city ? `across ${city}` : "locally"} by our own team, with an optional WhatsApp reminder before your pet’s food runs out.
          </p>
          <div className="flex flex-wrap gap-3 pt-1.5">
            <Link to="/shop" className="rounded-[6px] bg-green px-7 py-3.5 font-semibold text-white no-underline hover:bg-green-deep">
              Shop food
            </Link>
            {health && (
              <Link to={`/c/${health.slug}`} className="rounded-[6px] border border-ink px-7 py-[13px] font-semibold text-ink no-underline hover:bg-white">
                Shop {health.name.toLowerCase()}
              </Link>
            )}
          </div>
        </div>
        <div className="relative flex min-h-[clamp(330px,38vw,540px)] flex-[1_1_480px] items-end justify-center">
          <div className="absolute right-[-50vw] bottom-0 left-[-100vw] h-[21%] bg-[linear-gradient(#D3D7CF,#DDE0D9)]" aria-hidden="true" />
          <HeroPacks items={popular} />
        </div>
      </div>
    </section>
  );
}

/* ── Four promises under the hero ── */

const ICON = { width: 28, height: 28, viewBox: "0 0 28 28", fill: "none", stroke: "#1F4D3A", strokeWidth: 1.7, strokeLinejoin: "round" as const, "aria-hidden": true, className: "flex-none" };
const icons = {
  van: (
    <svg {...ICON}>
      <path d="M2 7 H17 V20 H2Z M17 12 H22 L26 16 V20 H17Z" />
      <circle cx="8" cy="21" r="2.5" fill="#fff" />
      <circle cx="21" cy="21" r="2.5" fill="#fff" />
    </svg>
  ),
  card: (
    <svg {...ICON}>
      <path d="M3 7 H25 V21 H3Z M3 12 H25 M7 17 H12" />
    </svg>
  ),
  phone: (
    <svg {...ICON}>
      <path d="M8 2 H20 V26 H8Z M12 22.5 H16" />
    </svg>
  ),
  shop: (
    <svg {...ICON}>
      <path d="M4 11 V25 H24 V11 M2 11 L5 3 H23 L26 11Z M11 25 V17 H17 V25" />
    </svg>
  ),
};

function Promises({ config }: { config: StoreConfig | null }) {
  const city = config?.store.city?.trim();
  const pay = paymentMethodsText(config);
  const online = !!config?.checkout.razorpay_enabled;
  const cod = !!config?.checkout.cod_enabled;
  const items: { icon: ReactNode; title: string; text: string }[] = [];
  if (config?.delivery?.zones) items.push({ icon: icons.van, title: "Local delivery", text: `Our own team${city ? `, across ${city}` : ""}` });
  if (pay) items.push({ icon: icons.card, title: online && cod ? "Pay your way" : online ? "Pay online" : "Cash on delivery", text: online ? pay.replace(/ and cash/, " or cash") : config?.delivery?.cod === "some" ? "In the areas where it’s available" : "Pay when your order arrives" });
  items.push({ icon: icons.phone, title: "No account needed", text: "Check out with your mobile number" });
  if (config?.checkout.pickup_enabled) items.push({ icon: icons.shop, title: "Shop pickup", text: "Order online and collect it yourself" });
  return (
    <section className="gutter border-b border-rule py-[26px]" aria-label="How ordering works">
      <ul className="shell m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(min(240px,100%),1fr))] gap-x-10 gap-y-7 p-0">
        {items.map((it) => (
          <li key={it.title} className="flex gap-4">
            {it.icon}
            <span>
              <strong className="block font-semibold">{it.title}</strong>
              <span className="text-muted">{it.text}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ── Shop by category ── */

function Categories({ categories, popular }: { categories: Category[]; popular: ProductSummary[] }) {
  const top = categories.filter((c) => !c.parent_id).slice(0, 6);
  if (!top.length) return null;
  // Each tile shows the category's best seller's pack, as in the design; a plain pack when it has none.
  const childOf = new Map(categories.map((c) => [c.slug, c.parent_id ? categories.find((x) => x.id === c.parent_id)?.slug ?? c.slug : c.slug]));
  const lead = (slug: string) => popular.find((p) => p.category_slug && (p.category_slug === slug || childOf.get(p.category_slug) === slug));
  return (
    <section className="gutter pt-[60px]" aria-labelledby="home-cats">
      <div className="shell flex flex-col gap-[22px]">
        <h2 id="home-cats" className={H2}>
          Shop by category
        </h2>
        <ul className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(min(150px,100%),1fr))] gap-4 p-0">
          {top.map((c) => {
            const p = lead(c.slug);
            return (
              <li key={c.id}>
                <Link to={`/c/${c.slug}`} className="group flex h-full flex-col items-center gap-3 rounded-[6px] border border-rule px-3 pt-5 pb-4 text-center font-medium text-ink no-underline hover:border-green">
                  <span className="w-[92px]">
                    {c.image_url ? (
                      <img src={c.image_url} alt="" width={92} height={120} loading="lazy" className="aspect-[200/260] h-auto w-full object-contain" />
                    ) : p ? (
                      <ProductArt p={p} />
                    ) : (
                      <Pack {...packLook({ id: c.slug, name: c.name, category: c.name, text: c.name })} title={c.name} brand="" />
                    )}
                  </span>
                  <span className="group-hover:underline">{c.name}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

/* ── Find the right food (three questions, one suggestion) ── */

type Pet = "dog" | "cat";
type Age = "young" | "adult" | "senior";
type Form = "dry" | "wet";

function Chips<T extends string>({ id, label, value, options, onChange }: { id: string; label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="flex flex-col gap-2.5" role="group" aria-labelledby={id}>
      <span id={id} className="font-semibold">
        {label}
      </span>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            aria-pressed={value === o.value}
            onClick={() => onChange(o.value)}
            className={`min-h-[46px] rounded-[6px] border px-5 font-medium transition-colors motion-reduce:transition-none ${value === o.value ? "border-green bg-green-soft text-green" : "border-field bg-white text-ink hover:border-green"}`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function traits(p: ProductSummary) {
  const t = `${p.name} ${p.category_name ?? ""}`.toLowerCase();
  const young = /\b(puppy|puppies|kitten|kittens|starter|junior)\b/.test(t);
  const senior = /\b(senior|mature|ageing|aging|7\+)\b/.test(t);
  const wet = /\b(wet|gravy|jelly|pouch|pouches|can|mousse|loaf)\b/.test(t);
  return { young, senior, wet, adult: /\badult\b/.test(t), dry: /\b(dry|kibble)\b/.test(t) };
}

function score(p: ProductSummary, age: Age, form: Form) {
  const x = traits(p);
  let s = 0;
  if (age === "young") s += x.young ? 4 : x.senior ? -4 : 0;
  if (age === "senior") s += x.senior ? 4 : x.young ? -4 : 0;
  if (age === "adult") s += x.young || x.senior ? -3 : x.adult ? 3 : 1;
  s += form === "wet" ? (x.wet ? 3 : -2) : x.wet ? -2 : x.dry ? 2 : 1;
  return s;
}

/** Whether a suggestion really is what was asked for (otherwise it is shown as the closest match). */
function matches(p: ProductSummary, age: Age, form: Form) {
  const x = traits(p);
  const ageOk = age === "young" ? x.young : age === "senior" ? x.senior : !x.young && !x.senior;
  return ageOk && (form === "wet" ? x.wet : !x.wet);
}

function FoodFinder() {
  const [pet, setPet] = useState<Pet>("dog");
  const [age, setAge] = useState<Age>("adult");
  const [form, setForm] = useState<Form>("dry");
  const list = useFetch(`home:finder:${pet}`, () => storeApi.get<Page<ProductSummary>>("/products", { pet, in_stock: 1, sort: "popular", limit: 48 }));
  const pick = useMemo(() => {
    const foods = (list.data?.items ?? []).filter((p) => isFood(p) && p.medicine_class !== "prescription");
    return [...foods].sort((a, b) => score(b, age, form) - score(a, age, form))[0] ?? null;
  }, [list.data, age, form]);

  return (
    <section className="gutter pt-[72px]" aria-labelledby="home-finder">
      <div className="shell flex flex-wrap overflow-hidden rounded-[8px] border border-rule">
        <div className="flex flex-[1_1_460px] flex-col gap-[26px] p-[clamp(24px,4.2vw,60px)]">
          <div>
            <h2 id="home-finder" className={H2_BIG}>
              Find the right food
            </h2>
            <p className="mt-2.5 mb-0 text-[17px] text-ink-soft">Three quick answers and we’ll show you what we stock.</p>
          </div>
          <Chips id="ff-pet" label="Who is it for?" value={pet} onChange={setPet} options={[{ value: "dog", label: "Dog" }, { value: "cat", label: "Cat" }]} />
          <Chips id="ff-age" label="How old?" value={age} onChange={setAge} options={[{ value: "young", label: pet === "cat" ? "Kitten" : "Puppy" }, { value: "adult", label: "Adult" }, { value: "senior", label: "Senior" }]} />
          <Chips id="ff-form" label="Dry or wet food?" value={form} onChange={setForm} options={[{ value: "dry", label: "Dry" }, { value: "wet", label: "Wet" }]} />
        </div>
        <div className="flex flex-[1_1_420px] flex-wrap items-center justify-center gap-x-8 gap-y-5 bg-sage p-[clamp(24px,3.4vw,48px)]" aria-live="polite">
          {list.loading && !list.data ? (
            <p className="m-0 text-ink-soft">Looking at what we stock…</p>
          ) : pick ? (
            <>
              <div className="min-w-[150px] flex-[0_1_230px]">
                <ProductArt p={pick} />
              </div>
              <div className="flex flex-[1_1_200px] flex-col items-start gap-1.5">
                <span className="text-ink-soft">{matches(pick, age, form) ? "We’d show you" : `No ${form} food for this age yet. Closest match:`}</span>
                <strong className="text-[24px] leading-[1.2] font-semibold tracking-[-0.015em]">{pick.name}</strong>
                <span className="text-ink-soft">{[pick.brand, pick.pack_title].filter(Boolean).join(", ")}</span>
                <span className="pt-1.5 pb-2 text-[22px] font-semibold">{rupees(pick.min_price_paise)}</span>
                <Link to={`/p/${pick.slug}`} className="rounded-[6px] bg-green px-[22px] py-3 font-semibold text-white no-underline hover:bg-green-deep">
                  View product
                </Link>
              </div>
            </>
          ) : (
            <p className="m-0 text-ink-soft">
              We don’t have a match for that right now.{" "}
              <Link to={`/shop?pet=${pet}`} className="font-semibold text-green underline underline-offset-4">
                See everything for {pet}s
              </Link>
              .
            </p>
          )}
        </div>
      </div>
    </section>
  );
}

/* ── Product row ── */

function FoodRow({ popular, loading, error, reload }: { popular: ProductSummary[]; loading: boolean; error: unknown; reload: () => void }) {
  const foods = popular.filter(isFood);
  const items = (foods.length >= 2 ? foods : popular).slice(0, 4);
  const pets = new Set(items.map((p) => p.pet_type));
  const title = foods.length >= 2 ? (pets.has("dog") && pets.has("cat") ? "Food for dogs and cats" : pets.has("cat") ? "Food for cats" : pets.has("dog") ? "Food for dogs" : "Pet food") : "Popular right now";
  return (
    <section className="gutter py-16" aria-labelledby="home-food">
      <div className="shell flex flex-col gap-[22px]">
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1.5">
          <h2 id="home-food" className={H2}>
            {title}
          </h2>
          <Link to="/shop" className="py-2.5 font-semibold text-green underline underline-offset-4">
            View all
          </Link>
        </div>
        {loading && !popular.length ? (
          <ProductGridSkeleton count={4} />
        ) : error ? (
          <ErrorState error={error} onRetry={reload} title="Couldn't load products" />
        ) : items.length ? (
          <ul className={CARD_GRID}>
            {items.map((p, i) => (
              <li key={p.id} className="flex min-w-0 flex-col">
                <ProductCard p={p} eager={i < 2} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="m-0 text-ink-soft">New products are on their way.</p>
        )}
      </div>
    </section>
  );
}

/* ── Offer band (only the coupon the owner chose, while it is active) ── */

function OfferBand({ offer }: { offer: NonNullable<StoreConfig["offer"]> }) {
  const [copied, setCopied] = useState(false);
  const amount = offer.type === "percent" ? `${offer.value / 100}% off` : `${rupees(offer.value)} off`;
  // "Up to ₹150 off food and supplies on orders above ₹499" (only what the coupon really does).
  const detail = [
    offer.type === "percent" && offer.max_discount_paise ? `Up to ${rupees(offer.max_discount_paise)} off` : amount,
    offer.food_and_supplies ? "food and supplies" : null,
    offer.min_order_paise > 0 ? `on orders above ${rupees(offer.min_order_paise)}` : null,
  ]
    .filter(Boolean)
    .join(" ");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(offer.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* the code stays visible to type in */
    }
  };
  return (
    <section className="gutter bg-rust py-10 text-white" aria-labelledby="home-offer">
      <div className="shell flex flex-wrap items-center justify-between gap-x-12 gap-y-5">
        <div className="flex-[1_1_380px]">
          <h2 id="home-offer" className={H2_BIG}>
            {offer.name}
          </h2>
          <p className="mt-2 mb-0 text-[17px] text-rust-soft">{detail}. Enter the code at checkout.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="rounded-[6px] border border-dashed border-rust-line px-[22px] py-[11px] text-[20px] font-bold tracking-[0.04em]">{offer.code}</span>
          <button type="button" onClick={() => void copy()} className="min-h-[52px] rounded-[6px] bg-white px-6 font-semibold text-rust hover:bg-white/90">
            {copied ? "Copied" : "Copy code"}
          </button>
          <span className="sr-only" role="status">
            {copied ? `Code ${offer.code} copied` : ""}
          </span>
        </div>
      </div>
    </section>
  );
}

/* ── Vet and health ── */

function Arrow() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="flex-none">
      <path d="M4 10 H16 M11 5 L16 10 L11 15" />
    </svg>
  );
}

function VetRow({ to, title, sub }: { to: string; title: string; sub?: string | null }) {
  return (
    <li>
      <Link to={to} className="flex items-center justify-between gap-4 border-t border-forest-line py-[15px] text-white no-underline hover:underline">
        <span>
          <strong className="block text-[18px] font-semibold">{title}</strong>
          {sub && <span className="text-forest-soft">{sub}</span>}
        </span>
        <Arrow />
      </Link>
    </li>
  );
}

function VetHealth({ health, categories, list }: { health: Category; categories: Category[]; list: { data: Page<ProductSummary> | null; loading: boolean } }) {
  const items = list.data?.items ?? [];
  const children = categories.filter((c) => c.parent_id === health.id).slice(0, 4);
  const rx = items.some((p) => p.medicine_class === "prescription");
  if (list.data && !items.length) return null;
  return (
    <section className="gutter py-[72px]" aria-labelledby="home-health">
      <div className="shell flex flex-wrap items-stretch gap-x-[clamp(20px,2.6vw,36px)] gap-y-6">
        <div className="flex flex-[1_1_460px] flex-col gap-[22px] rounded-[8px] bg-forest p-[clamp(26px,3.8vw,52px)] text-white">
          <div>
            <h2 id="home-health" className={H2_BIG}>
              {health.name}
            </h2>
            <p className="mt-2.5 mb-0 max-w-[32em] text-[17px] text-forest-soft">
              {rx ? "Everyday health products, and prescription medicines checked by an authorised person before they ship." : "Everyday health and care products for your pet."}
            </p>
          </div>
          {(children.length > 0 || rx) && (
            <ul className="m-0 list-none p-0">
              {children.map((c) => (
                <VetRow key={c.id} to={`/c/${c.slug}`} title={c.name} sub={c.description} />
              ))}
              {rx && <VetRow to={`/c/${health.slug}#prescriptions`} title="Prescription medicines" sub="Upload your vet’s prescription" />}
            </ul>
          )}
          <Link to={rx ? `/c/${health.slug}#prescriptions` : `/c/${health.slug}`} className="mt-auto self-start rounded-[6px] bg-white px-6 py-[13px] font-semibold text-forest no-underline hover:bg-white/90">
            {rx ? "Upload a prescription" : `Shop ${health.name.toLowerCase()}`}
          </Link>
        </div>
        <div className="flex-[1_1_460px] self-center">
          {list.loading && !list.data ? (
            <ProductGridSkeleton count={2} cols={4} />
          ) : (
            <ul className="m-0 grid list-none grid-cols-2 gap-x-[clamp(12px,1.6vw,24px)] gap-y-8 p-0">
              {items.slice(0, 2).map((p) => (
                <li key={p.id} className="flex min-w-0 flex-col">
                  <ProductCard p={p} />
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}

/* ── Know before the food runs out ── */

function ReminderExplainer({ target, spaced }: { target: string; spaced: boolean }) {
  const [days, setDays] = useState(10);
  const delivered = new Date();
  const reminder = addDays(delivered, Math.max(0, days - LEAD_DAYS));
  const finish = addDays(delivered, days);
  const pos = `${((days - LEAD_DAYS) / days) * 100}%`;
  return (
    <section className={`gutter ${spaced ? "pt-[72px]" : ""}`} aria-labelledby="home-remind">
      <div className="shell flex flex-wrap items-center gap-x-[72px] gap-y-9 rounded-[8px] bg-tile p-[clamp(28px,4.5vw,64px)]">
        <div className="flex flex-[1_1_340px] flex-col items-start gap-3.5">
          <h2 id="home-remind" className={H2_BIG}>
            Know before the food runs out
          </h2>
          <p className="m-0 max-w-[32em] text-[17px] text-ink-soft">
            Tell us how long a pack lasts and we’ll send one WhatsApp message two days before it’s finished. It’s only a reminder. Nothing is ordered or charged automatically, and you can stop it any time.
          </p>
          <Link to={target} className="py-2 font-semibold text-green underline underline-offset-4">
            Set a reminder on a product
          </Link>
        </div>
        <div className="flex flex-[1_1_420px] flex-col gap-[26px] rounded-[8px] border border-rule bg-white p-[clamp(18px,2.4vw,32px)]">
          <div className="flex flex-col gap-2.5">
            <span className="font-semibold" id="home-lasts">
              This pack lasts about
            </span>
            <div className="grid grid-cols-4 overflow-hidden rounded-[6px] border border-field" role="group" aria-labelledby="home-lasts">
              {LASTS.map((n) => (
                <button key={n} type="button" aria-pressed={days === n} onClick={() => setDays(n)} className={`h-[46px] border-0 text-[15px] font-semibold ${days === n ? "bg-green text-white" : "bg-white text-ink hover:bg-tile"}`}>
                  {n} days
                </button>
              ))}
            </div>
          </div>
          <div className="relative h-3" aria-hidden="true">
            <span className="absolute top-[5px] right-0 left-0 h-[2px] bg-field" />
            <span className="absolute top-[5px] left-0 h-[2px] bg-green" style={{ width: pos }} />
            <span className="absolute top-0 left-0 h-3 w-3 rounded-full bg-green" />
            <span className="absolute top-0 right-0 h-3 w-3 rounded-full bg-field" />
            <span className="absolute top-[-3px] ml-[-9px] h-[18px] w-[18px] rounded-full border-[5px] border-green bg-white" style={{ left: pos }} />
          </div>
          <div className="mt-[-10px] grid grid-cols-3 gap-3" aria-live="polite">
            <span>
              <strong className="block text-[18px] font-semibold">{dayMonth(delivered)}</strong>
              <span className="text-muted">Delivered</span>
            </span>
            <span className="text-center">
              <strong className="block text-[18px] font-semibold text-green">{dayMonth(reminder)}</strong>
              <span className="text-muted">Reminder sent</span>
            </span>
            <span className="text-right">
              <strong className="block text-[18px] font-semibold">{dayMonth(finish)}</strong>
              <span className="text-muted">Pack finishes</span>
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ── Shop by brand ── */

/** "Dog food", "Dog and cat food", "Litter and grooming": what a brand sells, from its products. */
function brandLine(brand: string, popular: ProductSummary[], n: number) {
  const cats = [...new Set(popular.filter((p) => p.brand === brand && p.category_name).map((p) => sentence(p.category_name!.replace(/&/g, "and"))))];
  if (cats.length === 1) return cats[0]!;
  if (cats.length === 2) {
    const [a, b] = cats as [string, string];
    const last = a.split(" ").pop()!;
    if (a.includes(" ") && b.endsWith(` ${last}`)) return `${a.slice(0, -last.length - 1)} and ${b.toLowerCase()}`;
    return `${a} and ${b.toLowerCase()}`;
  }
  return `${n} product${n === 1 ? "" : "s"}`;
}

function Brands({ popular }: { popular: ProductSummary[] }) {
  const { data } = useFetch("facets", () => storeApi.get<Facets>("/facets"));
  const brands = [...(data?.brands ?? [])].sort((a, b) => b.n - a.n).slice(0, 5);
  if (!brands.length) return null;
  return (
    <section className="gutter pt-[72px]" aria-labelledby="home-brands">
      <div className="shell flex flex-col gap-[22px]">
        <h2 id="home-brands" className={H2}>
          Shop by brand
        </h2>
        <ul className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(min(150px,100%),1fr))] border-t border-l border-rule p-0">
          {brands.map((b) => (
            <li key={b.brand} className="border-r border-b border-rule">
              <Link to={`/shop?brand=${encodeURIComponent(b.brand)}`} className="flex h-full flex-col items-center px-3.5 pt-[30px] pb-[26px] text-center no-underline hover:bg-tile">
                <span className="text-[30px] leading-[1.1] font-bold tracking-[-0.03em]" style={{ color: brandTone(b.brand)[0] }}>
                  {b.brand}
                </span>
                <span className="text-[15px] text-muted">{brandLine(b.brand, popular, b.n)}</span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

/* ── Your neighbourhood pet shop ── */

function ShopFront() {
  return (
    <svg viewBox="0 0 320 220" className="h-auto w-[min(60%,300px)] text-[#9aa39d]" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" aria-hidden="true">
      <path d="M30 80v120h260V80" />
      <path d="M20 80l20-50h240l20 50z" />
      <path d="M20 80q20 22 40 0 20 22 40 0 20 22 40 0 20 22 40 0 20 22 40 0 20 22 40 0 20 22 40 0" />
      <path d="M60 200v-80h60v80M160 120h100v50H160z" />
    </svg>
  );
}

function Neighbourhood({ config }: { config: StoreConfig | null }) {
  const s = config?.store;
  const pickup = !!config?.checkout.pickup_enabled;
  return (
    <section className="gutter py-[72px]" aria-labelledby="home-shop">
      <div className="shell flex flex-wrap items-stretch gap-x-[clamp(28px,4.5vw,64px)] gap-y-8">
        <div className="flex min-h-[380px] flex-[1_1_480px] items-center justify-center rounded-[8px] bg-sage text-ink-soft">
          <ShopFront />
        </div>
        <div className="flex flex-[1_1_420px] flex-col justify-center gap-6">
          <div>
            <h2 id="home-shop" className={H2_BIG}>
              Your neighbourhood pet shop
            </h2>
            <p className="mt-2.5 mb-0 max-w-[34em] text-[17px] text-ink-soft">{pickup ? "Order online for delivery, or come in and talk to us about what your pet eats." : "Order online for delivery, or call us about what your pet eats."}</p>
          </div>
          {(s?.address || s?.support_hours) && (
            <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(min(170px,100%),1fr))] gap-x-7 gap-y-[18px] border-t border-rule pt-5">
              {s?.address && (
                <div>
                  <dt className="font-semibold">Visit</dt>
                  <dd className="m-0 text-ink-soft">{s.address}</dd>
                </div>
              )}
              {s?.support_hours && (
                <div>
                  <dt className="font-semibold">Open</dt>
                  <dd className="m-0 text-ink-soft">{s.support_hours}</dd>
                </div>
              )}
            </dl>
          )}
          <div className="border-t border-rule pt-5">
            <PinChecker compact solid big label="Do we deliver to you?" />
          </div>
        </div>
      </div>
    </section>
  );
}

/* ── Questions, answered ── */

function Faq({ config, hasRx }: { config: StoreConfig | null; hasRx: boolean }) {
  const wa = whatsappLink(config?.store.whatsapp_number, "Hi! I have a question.");
  const pickup = !!config?.checkout.pickup_enabled;
  const cod = !!config?.checkout.cod_enabled && config?.delivery?.cod !== "none";
  const online = !!config?.checkout.razorpay_enabled;
  const qa: Array<[string, string]> = [
    ["How soon will my order arrive?", `It depends on your area. Enter your PIN code under “Deliver to” at the top, or at checkout, to see the delivery time for it.${pickup ? " You can also collect your order from the shop." : ""}`],
    ["Do I need an account?", "No. You check out with your mobile number, and email is optional. Your order link shows its status, and you can see older orders by verifying your number on WhatsApp."],
    ["How do WhatsApp reminders work?", "At checkout, tick “Refill reminders”. We send one message a couple of days before a pack is likely to run out. Nothing is ordered or charged automatically, and you can reply STOP at any time."],
  ];
  if (hasRx) qa.push(["How do I order a prescription medicine?", "Add a photo or PDF of your vet’s prescription on the medicine’s page, or on your order page after you order. An authorised person checks it before the order ships. If it can’t be approved, we cancel the medicine and refund any payment for it."]);
  qa.push(["Can I pay cash on delivery?", cod ? `Yes, in areas where cash on delivery is available. Checkout tells you for your PIN code.${online ? " You can also pay online with UPI, cards or net banking." : ""}` : online ? "Not at the moment. You can pay online with UPI, cards or net banking." : "Please message us to arrange payment."]);
  return (
    <section className="gutter border-b border-rule-deep bg-tile py-[72px]" aria-labelledby="home-faq">
      <div className="shell flex flex-wrap gap-x-[72px] gap-y-7">
        <div className="flex flex-[1_1_300px] flex-col items-start gap-3">
          <h2 id="home-faq" className={H2_BIG}>
            Questions, answered
          </h2>
          <p className="m-0 text-ink-soft">Something else? Message us and a person from the shop will reply.</p>
          {wa && (
            <a href={wa} target="_blank" rel="noopener noreferrer" className="mt-1.5 rounded-[6px] border border-ink px-5 py-[11px] font-semibold text-ink no-underline hover:bg-white">
              Message on WhatsApp
            </a>
          )}
        </div>
        <div className="flex-[2_1_520px] border-t border-field">
          {qa.map(([q, a], i) => (
            <details key={q} open={i === 0} className="border-b border-field">
              <summary className="cursor-pointer py-[17px] text-[18px] font-semibold">{q}</summary>
              <p className="m-0 max-w-[62ch] pb-5 text-ink-soft">{a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

export default function Home() {
  const { config, categories, error } = useStoreData();
  const s = config?.store;
  const popular = usePopular();
  const items = popular.data?.items ?? [];
  const healthCat = categories.find((c) => !c.parent_id && isHealth(c)) ?? null;
  const healthList = useFetch(healthCat ? `home:health:${healthCat.slug}` : null, () => storeApi.get<Page<ProductSummary>>("/products", { category: healthCat!.slug, sort: "popular", limit: 12 }));
  // "Vet medicines" only when that category has products on sale.
  const health = healthCat && (healthList.data?.items.length ?? 0) > 0 ? healthCat : null;
  const reminderTarget = items.find(isFood) ? `/p/${items.find(isFood)!.slug}` : "/shop";
  useDocumentMeta(s ? `${s.name} — ${s.tagline}` : null, s ? `${s.tagline}. Order pet food and supplies online with local delivery.` : null);

  return (
    <div className="text-[16px] leading-[1.55] text-ink">
      {error ? (
        <div className="gutter pt-3">
          <Alert tone="warn" className="shell">
            Some store details could not be loaded. You can still browse products.
          </Alert>
        </div>
      ) : null}
      <Hero config={config} popular={items} health={health} />
      <Promises config={config} />
      <Categories categories={categories} popular={items} />
      <FoodFinder />
      <FoodRow popular={items} loading={popular.loading} error={popular.error} reload={() => void popular.reload()} />
      {config?.offer && <OfferBand offer={config.offer} />}
      {health && <VetHealth health={health} categories={categories} list={healthList} />}
      <ReminderExplainer target={reminderTarget} spaced={!!config?.offer && !health} />
      <Brands popular={items} />
      <Neighbourhood config={config} />
      <Faq config={config} hasRx={[...items, ...(healthList.data?.items ?? [])].some((p) => p.medicine_class === "prescription")} />
    </div>
  );
}
