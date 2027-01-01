import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link, NavLink, useLocation, useNavigate, useSearchParams } from "react-router";
import { useCart } from "../cart";
import { isPrivate } from "../clarity";
import { prettyPhone, useStoreData } from "../config";
import { paymentMethodsText, topBarText, useRememberedZone } from "../delivery";
import { POLICY_TITLES } from "../types";
import { PinChecker } from "./PinChecker";

/**
 * Storefront frame from the design: green top bar, header (wordmark, search, deliver-to, track order,
 * cart), category row and the grey footer. Checkout gets the design's minimal header and no footer.
 */
export function Layout({ children }: { children: ReactNode }) {
  const loc = useLocation();
  // Scroll to top on page change (but not on filter/query changes within a listing).
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [loc.pathname]);
  const minimal = loc.pathname === "/checkout";

  return (
    <div className="flex min-h-screen flex-col overflow-x-clip bg-white font-sans text-[15px] leading-normal text-ink">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-white focus:px-3 focus:py-2">
        Skip to content
      </a>
      {minimal ? (
        <CheckoutHeader />
      ) : (
        <>
          <TopBar />
          <Header />
        </>
      )}
      <main id="main" data-clarity-mask={minimal || isPrivate(loc.pathname) || undefined} className="flex w-full flex-1 flex-col">
        {children}
      </main>
      {!minimal && <Footer />}
    </div>
  );
}

function TopBar() {
  const { config } = useStoreData();
  const text = topBarText(config, useRememberedZone());
  if (!text) return null;
  return <div className="bg-green px-4 py-2 text-center text-[14px] leading-[1.4] font-medium text-white">{text}</div>;
}

function SearchIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true" className="shrink-0 text-muted">
      <circle cx="8.5" cy="8.5" r="6" />
      <path d="M13 13l5 5" />
    </svg>
  );
}

function BagIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
      <path d="M4 7 H18 L17 19 H5Z M7.5 7 C7.5 1.5 14.5 1.5 14.5 7" />
    </svg>
  );
}

function SearchBox({ className = "" }: { className?: string }) {
  const [params] = useSearchParams();
  const loc = useLocation();
  const navigate = useNavigate();
  const inputId = useId();
  const [q, setQ] = useState(loc.pathname === "/search" ? params.get("q") ?? "" : "");
  useEffect(() => {
    if (loc.pathname === "/search") setQ(params.get("q") ?? "");
  }, [loc.pathname, params]);
  return (
    <form
      role="search"
      className={`flex h-[46px] min-w-0 items-center gap-2.5 rounded-[6px] border border-field bg-white px-3.5 focus-within:border-green ${className}`}
      onSubmit={(e) => {
        e.preventDefault();
        const v = q.trim();
        if (!v) return;
        navigate(`/search?q=${encodeURIComponent(v)}`);
      }}
    >
      <SearchIcon />
      <label htmlFor={inputId} className="sr-only">
        Search products
      </label>
      <input
        id={inputId}
        type="search"
        className="h-[42px] min-w-0 flex-1 border-0 bg-transparent text-[16px] text-ink placeholder:text-muted focus:outline-none"
        placeholder="Search products, brands or SKU"
        value={q}
        maxLength={100}
        onChange={(e) => setQ(e.target.value)}
        enterKeyHint="search"
      />
    </form>
  );
}

/** "Deliver to <PIN>" with a small panel to check or change the PIN (remembered for checkout). */
function DeliverTo() {
  const { meta } = useCart();
  const loc = useLocation();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  useEffect(() => setOpen(false), [loc.pathname]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button ref={button} type="button" className="flex min-h-11 flex-col items-start justify-center text-left leading-[1.3]" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((o) => !o)}>
        <span className="block text-[13px] text-muted">Deliver to</span>
        <span className="font-semibold text-ink">
          {meta.pincode || "Check your PIN"}
          <span className="sr-only">, change PIN code</span>
        </span>
      </button>
      {open && (
        <div id={panelId} className="absolute right-0 top-full z-50 mt-2 w-[min(360px,calc(100vw-32px))] rounded-lg border border-line bg-white p-4 text-[15px] shadow-[0_12px_32px_rgba(27,31,29,0.14)]">
          <PinChecker compact />
        </div>
      )}
    </div>
  );
}

/** The store name in the design's wordmark style (bold, shop green). */
function Wordmark({ name, className = "" }: { name: string; className?: string }) {
  return (
    <Link to="/" className={`min-w-0 truncate text-[25px] leading-none font-bold tracking-[-0.03em] text-green no-underline ${className}`} aria-label={`${name} home`}>
      {name}
    </Link>
  );
}

function CartLink() {
  const { count } = useCart();
  return (
    <Link to="/cart" className="flex items-center gap-2 py-2.5 whitespace-nowrap font-semibold text-ink no-underline hover:text-green" aria-label={`Cart, ${count} item${count === 1 ? "" : "s"}`}>
      <BagIcon />
      <span aria-hidden="true">Cart ({count > 99 ? "99+" : count})</span>
    </Link>
  );
}

const NAV_CATEGORIES = 8;

function Header() {
  const { config, categories } = useStoreData();
  // The first eight top-level categories (the shop's order) fit on one line beside "Offers";
  // the rest are in the category filter on /shop.
  const topCats = categories.filter((c) => !c.parent_id).slice(0, NAV_CATEGORIES);
  const name = config?.store.name ?? "";
  const navLink = ({ isActive }: { isActive: boolean }) => `pt-2.5 pb-3.5 font-medium no-underline hover:text-green ${isActive ? "text-green underline decoration-2 underline-offset-[14px]" : "text-ink"}`;

  return (
    <header className="border-b border-rule bg-white text-[15px] leading-[1.4] text-ink">
      <div className="gutter py-3.5">
        <div className="shell flex flex-wrap items-center gap-x-8 gap-y-3">
          <Wordmark name={name} className="mr-auto max-[899px]:flex-1" />
          <SearchBox className="order-3 basis-full min-[900px]:order-none min-[900px]:flex-[999_1_280px]" />
          <div className="flex items-center gap-x-[22px]">
            <div className="hidden min-[900px]:block">
              <DeliverTo />
            </div>
            <Link to="/account" className="hidden py-3 font-medium text-ink no-underline hover:text-green min-[900px]:block">
              Track order
            </Link>
            <CartLink />
          </div>
        </div>
      </div>
      <div className="gutter">
        <nav aria-label="Shop" className="shell flex gap-[30px] overflow-x-auto whitespace-nowrap [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {topCats.map((c) => (
            <NavLink key={c.id} to={`/c/${c.slug}`} className={navLink}>
              {c.name}
            </NavLink>
          ))}
          <NavLink to="/offers" className={navLink}>
            Offers
          </NavLink>
        </nav>
      </div>
    </header>
  );
}

/** Checkout: wordmark and a way back, nothing else to distract (design: Checkout). */
function CheckoutHeader() {
  const { config } = useStoreData();
  return (
    <header className="gutter border-b border-line py-[22px] text-ink">
      <div className="shell flex items-center justify-between gap-4">
        <Wordmark name={config?.store.name ?? ""} />
        <Link to="/shop" className="shrink-0 py-2 text-[15px] font-medium text-ink underline underline-offset-4 hover:text-green">
          Keep shopping
        </Link>
      </div>
    </header>
  );
}

/** Footer policy labels in the design's order; any other policy falls back to its page title. */
const POLICY_LINKS: Array<[string, string]> = [
  ["shipping", "Shipping"],
  ["returns", "Returns and refunds"],
  ["refund", "Refunds"],
  ["privacy", "Privacy"],
  ["terms", "Terms"],
];

function Footer() {
  const { config, categories } = useStoreData();
  const s = config?.store;
  const available = Object.keys(config?.policies ?? {}).filter((k) => config?.policies[k]);
  const known = new Set(POLICY_LINKS.map(([k]) => k));
  const policies: Array<[string, string]> = [
    ...POLICY_LINKS.filter(([k]) => available.includes(k)),
    ...available.filter((k) => !known.has(k)).map((k): [string, string] => [k, POLICY_TITLES[k] ?? k.replace(/_/g, " ")]),
  ];
  const link = "block py-1.5 text-white/80 no-underline hover:text-white hover:underline";
  const head = "m-0 pb-1.5 text-[15px] leading-[1.5] font-semibold text-white";
  const legal = [s?.gstin && `GSTIN ${s.gstin}.`, s?.drug_licence && `Drug licence ${s.drug_licence}.`, "Prices include GST."].filter(Boolean).join(" ");
  const pay = paymentMethodsText(config);

  return (
    <footer className="gutter bg-green pt-[52px] pb-7 text-[15px] leading-[1.5] text-white/80 [&_:focus-visible]:outline-white">
      <div className="shell flex flex-col gap-9">
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(150px,100%),1fr))] gap-x-10 gap-y-7">
          <div className="flex flex-col items-start gap-2.5">
            <Link to="/" className="text-[23px] leading-none font-bold tracking-[-0.03em] text-white no-underline">
              {s?.name}
            </Link>
            {(s?.address || s?.support_hours) && (
              <p className="m-0">
                {s?.address}
                {s?.address && s?.support_hours && <br />}
                {s?.support_hours}
              </p>
            )}
            {s?.phone && (
              <a href={`tel:${s.phone}`} className="text-white/80 no-underline hover:text-white hover:underline">
                {prettyPhone(s.phone)}
              </a>
            )}
            {s?.email && (
              <a href={`mailto:${s.email}`} className="break-all text-white/80 no-underline hover:text-white hover:underline">
                {s.email}
              </a>
            )}
          </div>
          <nav aria-label="Shop">
            <h2 className={head}>Shop</h2>
            {categories
              .filter((c) => !c.parent_id)
              .slice(0, 4)
              .map((c) => (
                <Link key={c.id} to={`/c/${c.slug}`} className={link}>
                  {c.name}
                </Link>
              ))}
          </nav>
          <nav aria-label="Orders">
            <h2 className={head}>Orders</h2>
            <Link to="/account" className={link}>
              Track an order
            </Link>
            <Link to="/preferences" className={link}>
              Message preferences
            </Link>
            <Link to="/contact" className={link}>
              Contact us
            </Link>
          </nav>
          {policies.length > 0 && (
            <nav aria-label="Policies">
              <h2 className={head}>Policies</h2>
              {policies.map(([k, label]) => (
                <Link key={k} to={`/policies/${k}`} className={link}>
                  {label}
                </Link>
              ))}
            </nav>
          )}
        </div>
        <div className="flex flex-wrap justify-between gap-x-7 gap-y-1.5 border-t border-white/20 pt-[18px] text-[14px]">
          <p className="m-0">{legal}</p>
          {pay && <p className="m-0">{pay}</p>}
        </div>
      </div>
    </footer>
  );
}
