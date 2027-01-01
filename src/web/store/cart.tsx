import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

/**
 * Cart lives in localStorage, keyed by variant_id. The snapshot (name/price/image) is display-only
 * for the mini-cart badge and optimistic rendering; every price, fee and error shown at cart and
 * checkout comes from POST /api/store/cart/quote.
 */
export interface CartLine {
  variant_id: number;
  quantity: number;
  snapshot?: { name: string; slug: string; title: string; price_paise: number; image: string | null };
}

interface CartMeta {
  pincode: string;
  coupon: string;
  fulfillment: "delivery" | "pickup";
  /** Ticked "Remind me on WhatsApp before it runs out" on a product page: pre-ticks refill reminders at checkout. */
  refill?: boolean;
}

interface CartState {
  lines: CartLine[];
  meta: CartMeta;
  count: number;
  /** Adds to the cart and opens the side cart. */
  add: (line: CartLine, maxQty?: number) => void;
  setQty: (variantId: number, qty: number) => void;
  remove: (variantId: number) => void;
  clear: () => void;
  setMeta: (patch: Partial<CartMeta>) => void;
  announce: (message: string) => void;
  message: string;
  drawerOpen: boolean;
  closeDrawer: () => void;
}

const CART_KEY = "ps_cart_v1";
const META_KEY = "ps_cart_meta_v1";
export const MAX_LINE_QTY = 20;

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function sanitize(lines: unknown): CartLine[] {
  if (!Array.isArray(lines)) return [];
  return lines
    .filter((l) => l && Number.isInteger(l.variant_id) && l.variant_id > 0 && Number.isInteger(l.quantity) && l.quantity > 0)
    .slice(0, 50)
    .map((l) => ({ variant_id: l.variant_id, quantity: Math.min(l.quantity, 100), snapshot: l.snapshot }));
}

const Ctx = createContext<CartState | null>(null);

export function CartProvider({ children }: { children: ReactNode }) {
  const [lines, setLines] = useState<CartLine[]>(() => sanitize(read(CART_KEY, [])));
  const [meta, setMetaState] = useState<CartMeta>(() => ({ pincode: "", coupon: "", fulfillment: "delivery", ...read<Partial<CartMeta>>(META_KEY, {}) }));
  const [message, setMessage] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const msgTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    try {
      localStorage.setItem(CART_KEY, JSON.stringify(lines));
    } catch {
      /* storage full / private mode: cart still works for this tab */
    }
  }, [lines]);
  useEffect(() => {
    try {
      localStorage.setItem(META_KEY, JSON.stringify(meta));
    } catch {
      /* ignore */
    }
  }, [meta]);

  // Keep tabs in sync.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === CART_KEY) setLines(sanitize(read(CART_KEY, [])));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const announce = useCallback((m: string) => {
    setMessage(m);
    clearTimeout(msgTimer.current);
    msgTimer.current = setTimeout(() => setMessage(""), 4000);
  }, []);

  const add = useCallback((line: CartLine, maxQty = MAX_LINE_QTY) => {
    setLines((cur) => {
      const i = cur.findIndex((l) => l.variant_id === line.variant_id);
      if (i === -1) return [...cur, { ...line, quantity: Math.min(line.quantity, maxQty) }];
      const next = [...cur];
      next[i] = { ...next[i], quantity: Math.min(next[i].quantity + line.quantity, maxQty), snapshot: line.snapshot ?? next[i].snapshot };
      return next;
    });
    setDrawerOpen(true);
  }, []);
  const closeDrawer = useCallback(() => setDrawerOpen(false), []);

  const setQty = useCallback((variantId: number, qty: number) => {
    setLines((cur) => (qty <= 0 ? cur.filter((l) => l.variant_id !== variantId) : cur.map((l) => (l.variant_id === variantId ? { ...l, quantity: Math.min(qty, 100) } : l))));
  }, []);

  const remove = useCallback((variantId: number) => setLines((cur) => cur.filter((l) => l.variant_id !== variantId)), []);
  const clear = useCallback(() => {
    setLines([]);
    setMetaState((m) => ({ ...m, coupon: "" }));
  }, []);
  const setMeta = useCallback((patch: Partial<CartMeta>) => setMetaState((m) => ({ ...m, ...patch })), []);

  const count = useMemo(() => lines.reduce((s, l) => s + l.quantity, 0), [lines]);

  return (
    <Ctx.Provider value={{ lines, meta, count, add, setQty, remove, clear, setMeta, announce, message, drawerOpen, closeDrawer }}>
      {children}
      <div className="sr-only" role="status" aria-live="polite">{message}</div>
      {message && (
        <div className="pointer-events-none fixed inset-x-0 bottom-20 z-50 flex justify-center px-4 sm:bottom-6" aria-hidden>
          <div className="rounded-full bg-stone-900/90 px-4 py-2 text-sm font-medium text-white shadow-lg">{message}</div>
        </div>
      )}
    </Ctx.Provider>
  );
}

export function useCart() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useCart outside CartProvider");
  return v;
}
