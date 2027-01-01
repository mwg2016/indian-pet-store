import { lazy, type ReactNode, Suspense, useEffect, useRef, useState } from "react";
import { Navigate, NavLink, Route, Routes, useLocation, useNavigate, useSearchParams } from "react-router";
import { adminApi, storeApi } from "../lib/api";
import "./admin.css";
import { Icon, type IconName } from "./icons";
import { PeekPanel, peekBackground, usePeekLinks } from "./peek";
import { SessionProvider, useSession } from "./session";
import { ErrorBanner, Modal, Spinner, ToastProvider, useToast } from "./ui";

const page = (load: () => Promise<{ default: React.ComponentType }>) => lazy(load);

const Dashboard = page(() => import("./pages/Dashboard"));
const OrdersList = page(() => import("./pages/orders/OrdersList"));
const OrderCreate = page(() => import("./pages/orders/OrderCreate"));
const OrderDetail = page(() => import("./pages/orders/OrderDetail"));
const Prescriptions = page(() => import("./pages/orders/Prescriptions"));
const ProductsList = page(() => import("./pages/catalog/ProductsList"));
const ProductEditor = page(() => import("./pages/catalog/ProductEditor"));
const Categories = page(() => import("./pages/catalog/Categories"));
const Inventory = page(() => import("./pages/catalog/Inventory"));
const Discounts = page(() => import("./pages/Discounts"));
const Delivery = page(() => import("./pages/Delivery"));
const Reports = page(() => import("./pages/Reports"));
const VisitorAreas = page(() => import("./pages/VisitorAreas"));
const Approvals = page(() => import("./pages/Approvals"));
const AuditLog = page(() => import("./pages/AuditLog"));
const CustomersList = page(() => import("./pages/customers/CustomersList"));
const CustomerDetail = page(() => import("./pages/customers/CustomerDetail"));
const Reminders = page(() => import("./pages/Reminders"));
const Inbox = page(() => import("./pages/whatsapp/Inbox"));
const Templates = page(() => import("./pages/whatsapp/Templates"));
const Campaigns = page(() => import("./pages/whatsapp/Campaigns"));
const CampaignDetail = page(() => import("./pages/whatsapp/CampaignDetail"));
const CampaignNew = page(() => import("./pages/whatsapp/CampaignNew"));
const Outbox = page(() => import("./pages/whatsapp/Outbox"));
const Settings = page(() => import("./pages/Settings"));
const Users = page(() => import("./pages/Users"));
const McpAccess = page(() => import("./pages/McpAccess"));
const ImportExport = page(() => import("./pages/ImportExport"));

type Badge = "open_orders" | "pending_prescriptions" | "due_reminders" | "unread_messages" | "pending_approvals";
interface NavItem { to: string; label: string; perm: string; icon: IconName; end?: boolean; badge?: Badge }
interface NavGroup { title?: string; items: NavItem[] }
/** The menu: daily work first, then WhatsApp, store set-up and team pages in their own sections. */
const NAV: NavGroup[] = [
  {
    items: [
      { to: "/admin", label: "Home", perm: "reports:read", icon: "home", end: true },
      { to: "/admin/orders", label: "Orders", perm: "orders:read", icon: "orders", badge: "open_orders" },
      { to: "/admin/prescriptions", label: "Prescriptions", perm: "orders:read", icon: "prescription", badge: "pending_prescriptions" },
      { to: "/admin/products", label: "Products", perm: "catalog:read", icon: "products" },
      { to: "/admin/customers", label: "Customers", perm: "customers:read", icon: "customers" },
      { to: "/admin/reminders", label: "Reminders", perm: "reminders:read", icon: "reminders", badge: "due_reminders" },
      { to: "/admin/discounts", label: "Discounts", perm: "discounts:read", icon: "discounts" },
      { to: "/admin/reports", label: "Reports", perm: "reports:read", icon: "reports" },
      { to: "/admin/visitor-areas", label: "Visitor areas", perm: "reports:read", icon: "areas" },
    ],
  },
  {
    title: "WhatsApp",
    items: [
      { to: "/admin/inbox", label: "Inbox", perm: "messages:read", icon: "inbox", badge: "unread_messages" },
      { to: "/admin/campaigns", label: "Campaigns", perm: "campaigns:read", icon: "campaigns" },
      { to: "/admin/templates", label: "Templates", perm: "messages:read", icon: "templates" },
      { to: "/admin/outbox", label: "Message queue", perm: "messages:read", icon: "outbox" },
    ],
  },
  {
    title: "Store",
    items: [
      { to: "/admin/inventory", label: "Inventory", perm: "catalog:read", icon: "inventory" },
      { to: "/admin/categories", label: "Categories", perm: "catalog:read", icon: "categories" },
      { to: "/admin/delivery", label: "Delivery zones", perm: "delivery:read", icon: "delivery" },
      { to: "/admin/import-export", label: "Import / export", perm: "catalog:read", icon: "importExport" },
    ],
  },
  {
    title: "Team",
    items: [
      { to: "/admin/approvals", label: "Approvals", perm: "orders:read", icon: "approvals", badge: "pending_approvals" },
      { to: "/admin/mcp", label: "AI access", perm: "settings:read", icon: "ai" },
      { to: "/admin/users", label: "Staff users", perm: "users:manage", icon: "users" },
      { to: "/admin/audit", label: "Audit log", perm: "audit:read", icon: "audit" },
    ],
  },
];
const SETTINGS: NavItem = { to: "/admin/settings", label: "Settings", perm: "settings:read", icon: "settings" };
/** What the bell lists, from the same counters as the menu. */
const WAITING: { badge: Badge; label: string; to: string }[] = [
  { badge: "open_orders", label: "Orders to handle", to: "/admin/orders" },
  { badge: "pending_prescriptions", label: "Prescriptions to check", to: "/admin/prescriptions" },
  { badge: "due_reminders", label: "Reminders due", to: "/admin/reminders" },
  { badge: "unread_messages", label: "Unread WhatsApp chats", to: "/admin/inbox" },
  { badge: "pending_approvals", label: "Approvals waiting", to: "/admin/approvals" },
];
const ROLE_LABEL: Record<string, string> = { owner: "owner", admin: "admin", operations: "operations", marketing: "marketing" };

export default function AdminApp() {
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex, nofollow";
    document.head.appendChild(meta);
    document.title = "Store admin";
    return () => meta.remove();
  }, []);
  return (
    <ToastProvider>
      <SessionProvider>
        <Routes>
          <Route path="login" element={<Login />} />
          <Route path="*" element={<Gate />} />
        </Routes>
      </SessionProvider>
    </ToastProvider>
  );
}

function Gate() {
  const { session, loading } = useSession();
  const loc = useLocation();
  const onLinkClick = usePeekLinks();
  if (loading && !session) return <Spinner label="Checking your session…" />;
  if (!session) return <Navigate to={`/admin/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  // With a record open in the side panel, the page underneath keeps showing where you were.
  const background = peekBackground(loc);
  return (
    <div className="contents" onClickCapture={onLinkClick}>
    <Shell>
      <Suspense fallback={<Spinner />}>
        <Routes location={background ?? loc}>
          <Route index element={<Dashboard />} />
          <Route path="orders" element={<OrdersList />} />
          <Route path="orders/new" element={<OrderCreate />} />
          <Route path="orders/:id" element={<OrderDetail />} />
          <Route path="prescriptions" element={<Prescriptions />} />
          <Route path="prescriptions/:id" element={<Prescriptions />} />
          <Route path="products" element={<ProductsList />} />
          <Route path="products/new" element={<ProductEditor />} />
          <Route path="products/:id" element={<ProductEditor />} />
          <Route path="categories" element={<Categories />} />
          <Route path="inventory" element={<Inventory />} />
          <Route path="discounts" element={<Discounts />} />
          <Route path="delivery" element={<Delivery />} />
          <Route path="reports" element={<Reports />} />
          <Route path="visitor-areas" element={<VisitorAreas />} />
          <Route path="approvals" element={<Approvals />} />
          <Route path="audit" element={<AuditLog />} />
          <Route path="customers" element={<CustomersList />} />
          <Route path="customers/:id" element={<CustomerDetail />} />
          <Route path="reminders" element={<Reminders />} />
          <Route path="inbox" element={<Inbox />} />
          <Route path="inbox/:id" element={<Inbox />} />
          <Route path="templates" element={<Templates />} />
          <Route path="campaigns" element={<Campaigns />} />
          <Route path="campaigns/new" element={<CampaignNew />} />
          <Route path="campaigns/:id" element={<CampaignDetail />} />
          <Route path="outbox" element={<Outbox />} />
          <Route path="settings" element={<Settings />} />
          <Route path="users" element={<Users />} />
          <Route path="mcp" element={<McpAccess />} />
          <Route path="import-export" element={<ImportExport />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </Suspense>
      {background && (
        <PeekPanel>
          <Suspense fallback={<Spinner />}>
            <Routes>
              <Route path="campaigns/:id" element={<CampaignDetail />} />
            </Routes>
          </Suspense>
        </PeekPanel>
      )}
    </Shell>
    </div>
  );
}

function NotFound() {
  return (
    <div className="card p-8 text-center">
      <p className="text-[17px] font-semibold">Page not found</p>
      <NavLink to="/admin" className="mt-2 inline-block py-2 font-semibold text-green">Back to home</NavLink>
    </div>
  );
}

/** Menu counters; refreshed on navigation at most once a minute (one small indexed query). */
function useBadges(pathname: string) {
  const [badges, setBadges] = useState<Partial<Record<Badge, number>>>({});
  const last = useRef(0);
  useEffect(() => {
    if (Date.now() - last.current < 60_000) return;
    last.current = Date.now();
    adminApi.op<Partial<Record<Badge, number>>>("get_admin_badges", {}).then(setBadges, () => undefined);
  }, [pathname]);
  return badges;
}

function useStoreName() {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    storeApi.get<{ store?: { name?: string } }>("/config").then((c) => setName(c.store?.name ?? null), () => undefined);
  }, []);
  return name;
}

/* Dark menu colours. */
const SIDE_BG = "#0c0d0c";
const HOVER = "hover:bg-[#1e1f1e] hover:text-white";
const POPOVER = "absolute z-50 rounded-[8px] border border-line bg-white p-2 text-ink shadow-[0_10px_30px_rgba(0,0,0,0.22)]";
const POP_ROW = "flex min-h-10 w-full items-center gap-2.5 rounded-[6px] px-2.5 text-left text-[15px] text-ink no-underline hover:bg-mist";

function NavRow({ item, n }: { item: NavItem; n?: number }) {
  return (
    <NavLink
      to={item.to}
      end={item.end}
      className={({ isActive }) =>
        `flex min-h-8 items-center gap-2.5 rounded-[8px] border px-2.5 py-1 text-[14px] no-underline max-[847px]:min-h-11 ${isActive ? "border-[#3a3b3a] bg-[#2b2c2b] font-semibold text-white" : `border-transparent font-medium text-[#e3e3e3] ${HOVER}`}`
      }
    >
      {({ isActive }) => (
        <>
          <Icon name={item.icon} className={`shrink-0 ${isActive ? "text-white" : "text-[#b5b5b5]"}`} />
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
          {!!n && (
            <span className={`rounded-full px-2 text-[12px] leading-5 font-semibold text-[#e3e3e3] ${isActive ? "bg-[#3a3b3a]" : "bg-[#2b2c2b]"}`}>
              {n}
              <span className="sr-only"> waiting</span>
            </span>
          )}
        </>
      )}
    </NavLink>
  );
}

/** Open/close state for a small menu that closes on an outside click, Escape or navigation. */
function usePopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return { open, setOpen, ref };
}

/** The bell: what is waiting (orders, prescriptions, reminders, chats, approvals), each a link. */
function Bell({ badges, placement }: { badges: Partial<Record<Badge, number>>; placement: "side" | "down" }) {
  const pop = usePopover();
  const rows = WAITING.filter((w) => (badges[w.badge] ?? 0) > 0);
  return (
    <div ref={pop.ref} className="relative shrink-0">
      <button
        type="button"
        className={`relative flex h-10 w-10 items-center justify-center rounded-[8px] text-[#b5b5b5] ${HOVER} max-[847px]:h-11 max-[847px]:w-11`}
        aria-expanded={pop.open}
        aria-haspopup="true"
        onClick={() => pop.setOpen(!pop.open)}
      >
        <Icon name="bell" />
        {rows.length > 0 && <span className="absolute top-2 right-2 h-2 w-2 rounded-full bg-[#e9a23b]" aria-hidden />}
        <span className="sr-only">{rows.length ? `Waiting for you: ${rows.length} kinds of work` : "Waiting for you: nothing"}</span>
      </button>
      {pop.open && (
        <div className={`${POPOVER} w-[270px] ${placement === "side" ? "bottom-0 left-full ml-3" : "top-full right-0 mt-2"}`}>
          <p className="px-2.5 pt-1.5 pb-2 text-[15px] font-semibold">Waiting for you</p>
          {rows.length ? (
            <ul>
              {rows.map((w) => (
                <li key={w.badge}>
                  <NavLink to={w.to} className={`${POP_ROW} justify-between`}>
                    {w.label}
                    <strong className="font-semibold">{badges[w.badge]}</strong>
                  </NavLink>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-2.5 pb-2 text-[15px] text-muted">Nothing waiting right now.</p>
          )}
        </div>
      )}
    </div>
  );
}

function envLabel(env: string) {
  return env.charAt(0).toUpperCase() + env.slice(1);
}

/** "dev" chip: this copy of the store does not send real WhatsApp messages or take real payments. */
function EnvChip({ env }: { env: string }) {
  if (env === "production") return null;
  return (
    <span className="shrink-0 rounded-full bg-[#2b2c2b] px-2.5 text-[13px] leading-6 font-medium text-[#c9c9c9]" title={`${envLabel(env)} environment: WhatsApp and payments are not live`}>
      {env === "development" ? "dev" : env}
      <span className="sr-only"> environment: WhatsApp and payments are not live</span>
    </span>
  );
}

/** Store avatar and name; opens the account menu (who is signed in, view store, sign out). */
function Account({ storeName, env, onSignOut }: { storeName: string | null; env: string; onSignOut: () => void }) {
  const { session } = useSession();
  const user = session!.user;
  const pop = usePopover();
  const [pwOpen, setPwOpen] = useState(false);
  const name = storeName || "Store admin";
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 3).map((w) => w[0]).join("").toUpperCase();
  return (
    <div ref={pop.ref} className="relative min-w-0 flex-1">
      <button
        type="button"
        className={`flex min-h-10 w-full min-w-0 items-center gap-2.5 rounded-[8px] px-1.5 text-left ${HOVER} max-[847px]:min-h-11`}
        aria-expanded={pop.open}
        aria-haspopup="true"
        onClick={() => pop.setOpen(!pop.open)}
      >
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[6px] bg-[#3f7d62] text-[10px] font-bold tracking-[0.02em] text-white" aria-hidden>
          {initials}
        </span>
        <span className="min-w-0 flex-1 truncate text-[14px] font-semibold text-white">
          <span className="sr-only">Account menu, </span>
          {name}
        </span>
      </button>
      {pop.open && (
        <div className={`${POPOVER} bottom-full left-0 mb-2 w-[260px]`}>
          <div className="px-2.5 pt-1.5 pb-2">
            <strong className="block truncate text-[15px] font-semibold">{user.name || user.email}</strong>
            <span className="block truncate text-[14px] text-muted">
              {ROLE_LABEL[user.role] ?? user.role}
              {user.name ? `, ${user.email}` : ""}
            </span>
          </div>
          {env !== "production" && <p className="mx-1 mb-1.5 rounded-[6px] bg-mist px-2.5 py-2 text-[14px] text-ink-soft">{envLabel(env)} environment: WhatsApp and payments are not live.</p>}
          <a href="/" target="_blank" rel="noreferrer" className={POP_ROW}>
            <Icon name="external" size={18} className="text-muted" />
            View store
          </a>
          <button
            type="button"
            className={POP_ROW}
            onClick={() => {
              pop.setOpen(false);
              setPwOpen(true);
            }}
          >
            <Icon name="lock" size={18} className="text-muted" />
            {user.has_password ? "Change password" : "Set a password"}
          </button>
          <button type="button" className={POP_ROW} onClick={onSignOut}>
            <Icon name="signOut" size={18} className="text-muted" />
            Sign out
          </button>
        </div>
      )}
      <PasswordModal open={pwOpen} hasPassword={!!user.has_password} email={user.email} onClose={() => setPwOpen(false)} />
    </div>
  );
}

/** Change your own password. Other devices are signed out; this one stays signed in. */
function PasswordModal({ open, hasPassword, email, onClose }: { open: boolean; hasPassword: boolean; email: string; onClose: () => void }) {
  const { refresh } = useSession();
  const toast = useToast();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (!open) return;
    setCurrent("");
    setNext("");
    setAgain("");
    setError(null);
  }, [open]);
  const mismatch = !!again && next !== again;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={hasPassword ? "Change your password" : "Set a password"}
      footer={
        <>
          <button className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" form="own-password" disabled={busy}>{busy ? "Saving…" : "Save password"}</button>
        </>
      }
    >
      <form
        id="own-password"
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          if (next !== again) return setError(new Error("The two new passwords don't match"));
          setBusy(true);
          setError(null);
          try {
            await adminApi.post("/auth/password", { current: hasPassword ? current : undefined, password: next });
            toast.success("Password saved. Other devices are signed out.");
            await refresh();
            onClose();
          } catch (err) {
            setError(err);
          } finally {
            setBusy(false);
          }
        }}
      >
        <ErrorBanner error={error} />
        <input type="email" className="sr-only" tabIndex={-1} aria-hidden autoComplete="username" value={email} readOnly />
        {hasPassword && (
          <div>
            <label className="label" htmlFor="pw-current">Current password</label>
            <input id="pw-current" className="input" type="password" required autoComplete="current-password" maxLength={128} value={current} onChange={(e) => setCurrent(e.target.value)} />
          </div>
        )}
        <div>
          <label className="label" htmlFor="pw-new">New password</label>
          <input id="pw-new" className="input" type="password" required minLength={10} maxLength={128} autoComplete="new-password" aria-describedby="pw-new-hint" value={next} onChange={(e) => setNext(e.target.value)} />
          <p id="pw-new-hint" className="mt-1 text-[15px] text-muted">At least 10 characters. A few unrelated words are easy to remember and hard to guess.</p>
        </div>
        <div>
          <label className="label" htmlFor="pw-again">New password again</label>
          <input id="pw-again" className="input" type="password" required maxLength={128} autoComplete="new-password" aria-invalid={mismatch} value={again} onChange={(e) => setAgain(e.target.value)} />
          {mismatch && <p className="mt-1 text-[15px] text-[#8A2F1E]">The two new passwords don't match.</p>}
        </div>
      </form>
    </Modal>
  );
}

const CLOSED_KEY = "admin.nav.closed";

/**
 * The admin frame: a dark menu column (240px, sticky) beside the page. On a phone the menu is a
 * drawer opened from a dark top bar that also carries the store name, the environment chip and the bell.
 */
function Shell({ children }: { children: ReactNode }) {
  const { session, can, refresh } = useSession();
  const loc = useLocation();
  const badges = useBadges(loc.pathname);
  const storeName = useStoreName();
  const env = session!.environment;
  const [drawer, setDrawer] = useState(false);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const [closed, setClosed] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(CLOSED_KEY) ?? "[]");
    } catch {
      return [];
    }
  });

  const closeDrawer = () => {
    setDrawer(false);
    menuBtn.current?.focus();
  };
  useEffect(() => setDrawer(false), [loc.pathname]);
  useEffect(() => {
    if (!drawer) return;
    closeBtn.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeDrawer();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawer]);

  const toggle = (title: string) =>
    setClosed((c) => {
      const next = c.includes(title) ? c.filter((x) => x !== title) : [...c, title];
      try {
        localStorage.setItem(CLOSED_KEY, JSON.stringify(next));
      } catch {
        /* private mode: keep it for this visit only */
      }
      return next;
    });
  const here = (i: NavItem) => (i.end ? loc.pathname === i.to : loc.pathname === i.to || loc.pathname.startsWith(i.to + "/"));
  const groups = NAV.map((g) => ({ ...g, items: g.items.filter((i) => can(i.perm)) })).filter((g) => g.items.length);
  const signOut = async () => {
    await adminApi.logout();
    await refresh();
  };

  return (
    <div className="admin-theme min-h-screen bg-mist text-ink min-[848px]:flex">
      {/* Phone: dark top bar with the menu button. */}
      <header className="admin-side sticky top-0 z-30 flex min-h-14 items-center gap-1.5 px-2 min-[848px]:hidden" style={{ background: SIDE_BG }}>
        <button ref={menuBtn} type="button" className={`flex h-11 w-11 items-center justify-center rounded-[8px] text-[#e3e3e3] ${HOVER}`} aria-expanded={drawer} aria-controls="admin-sidebar" onClick={() => setDrawer(true)}>
          <Icon name="menu" />
          <span className="sr-only">Menu</span>
        </button>
        <NavLink to="/admin" end className="min-w-0 flex-1 truncate py-2 text-[16px] font-semibold text-white no-underline">
          {storeName || "Store admin"}
        </NavLink>
        <EnvChip env={env} />
        <Bell badges={badges} placement="down" />
      </header>
      {drawer && <div className="fixed inset-0 z-40 bg-black/50 min-[848px]:hidden" onClick={closeDrawer} aria-hidden />}

      <div
        id="admin-sidebar"
        className={`admin-side fixed inset-y-0 left-0 z-50 flex w-[280px] max-w-[86vw] flex-col transition-[transform,visibility] duration-200 min-[848px]:sticky min-[848px]:top-0 min-[848px]:z-auto min-[848px]:h-screen min-[848px]:w-[240px] min-[848px]:max-w-none min-[848px]:shrink-0 min-[848px]:translate-x-0 ${drawer ? "translate-x-0" : "max-[847px]:invisible max-[847px]:-translate-x-full"}`}
        style={{ background: SIDE_BG }}
      >
        <div className="flex items-center justify-between gap-2 px-3 pt-2 min-[848px]:hidden">
          <span className="text-[15px] font-semibold text-white">Menu</span>
          <button ref={closeBtn} type="button" className={`flex h-11 w-11 items-center justify-center rounded-[8px] text-[#e3e3e3] ${HOVER}`} onClick={closeDrawer}>
            <Icon name="close" />
            <span className="sr-only">Close menu</span>
          </button>
        </div>
        <nav aria-label="Admin" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2.5 pt-3 pb-3">
          {groups.map((g) => {
            const rows = g.items.map((i) => <NavRow key={i.to} item={i} n={i.badge ? badges[i.badge] : 0} />);
            if (!g.title) return <div key="main" className="flex flex-col gap-px">{rows}</div>;
            const shut = closed.includes(g.title) && !g.items.some(here);
            const id = `admin-nav-${g.title.toLowerCase()}`;
            return (
              <div key={g.title} className="mt-4 flex flex-col gap-px">
                <button
                  type="button"
                  className="flex min-h-8 items-center gap-1 self-start rounded-[8px] px-2.5 text-[13px] font-medium text-[#a6a6a6] hover:text-white max-[847px]:min-h-11"
                  aria-expanded={!shut}
                  aria-controls={id}
                  onClick={() => toggle(g.title!)}
                >
                  {g.title}
                  <Icon name="chevron" size={14} className={`transition-transform ${shut ? "" : "rotate-90"}`} />
                </button>
                <div id={id} className={shut ? "hidden" : "flex flex-col gap-px"}>
                  {rows}
                </div>
              </div>
            );
          })}
        </nav>
        <div className="flex flex-col gap-1 px-2.5 pt-2 pb-3">
          {can(SETTINGS.perm) && <NavRow item={SETTINGS} />}
          <div className="flex items-center gap-1">
            <Account storeName={storeName} env={env} onSignOut={signOut} />
            <EnvChip env={env} />
            <span className="max-[847px]:hidden">
              <Bell badges={badges} placement="side" />
            </span>
          </div>
        </div>
      </div>

      <main className="flex min-w-0 flex-1 flex-col px-[clamp(16px,2.6vw,36px)] pt-7 pb-11">{children}</main>
    </div>
  );
}

function safeNext(next: string | null): string {
  if (!next || !next.startsWith("/") || next.startsWith("//")) return "/admin";
  return next;
}

function Login() {
  const { session, login, loading, refresh } = useSession();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const next = safeNext(params.get("next"));
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const go = () => {
    // OAuth consent (/authorize) is served by the Worker, not the SPA.
    if (next.startsWith("/admin")) navigate(next, { replace: true });
    else window.location.assign(next);
  };

  useEffect(() => {
    if (session) go();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);

  if (loading && !login) return <Spinner label="Checking your session…" />;

  return (
    <div className="admin-theme flex min-h-screen items-center justify-center bg-ink p-4 text-ink">
      <div className="card w-full max-w-sm p-[22px]">
        <div className="mb-5 flex items-center gap-3">
          <img src="/favicon.svg" alt="" className="h-10 w-10" />
          <h1 className="text-[26px] leading-[1.1] font-semibold">Store admin sign in</h1>
        </div>
        <ErrorBanner error={error} />
        {login?.cloudflare_access && (
          <>
            <p className="mb-3 text-muted">Sign in through your organisation's identity provider with multi-factor authentication.</p>
            <button className="btn-primary w-full" onClick={() => window.location.assign(`/admin?next=${encodeURIComponent(next)}`)}>
              Continue with company sign-in
            </button>
          </>
        )}
        {login?.password && (
          <form
            className={`space-y-3 ${login.cloudflare_access ? "mt-5 border-t border-line pt-5" : ""}`}
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              setError(null);
              try {
                await adminApi.login(email.trim(), password);
                setPassword("");
                await refresh();
              } catch (err) {
                setError(err);
              } finally {
                setBusy(false);
              }
            }}
          >
            <div>
              <label className="label" htmlFor="login-email">Email</label>
              <input id="login-email" className="input" type="email" required autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="login-password">Password</label>
              <input id="login-password" className="input" type={show ? "text" : "password"} required autoComplete="current-password" maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} />
              <label className="mt-2 flex items-center gap-2 text-[15px] text-muted">
                <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} />
                Show password
              </label>
            </div>
            <button className="btn-primary w-full" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
            <p className="text-[15px] text-muted">Forgot your password? Ask the store owner to set a new one in Staff users.</p>
          </form>
        )}
      </div>
    </div>
  );
}
