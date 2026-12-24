import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, storeApi } from "../lib/api";
import type { CartLine } from "./cart";
import type { Quote } from "./types";

/** Fetch with loading/error state; re-runs when `key` changes. Pass key=null to skip. */
export function useFetch<T>(key: string | null, fn: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(key !== null);
  const seq = useRef(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;

  const load = useCallback(async () => {
    const my = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const d = await fnRef.current();
      if (my === seq.current) setData(d);
    } catch (e) {
      if (my === seq.current) setError(e);
    } finally {
      if (my === seq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (key === null) {
      setLoading(false);
      return;
    }
    void load();
  }, [key, load]);

  return { data, error, loading, reload: load, setData };
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 0 || e.code === "HTTP_502" || e.code === "HTTP_503") return "We couldn't reach the store. Check your connection and try again.";
    return e.message;
  }
  if (e instanceof TypeError) return "We couldn't reach the store. Check your connection and try again.";
  return (e as Error)?.message ?? "Something went wrong";
}

export const PIN_RE = /^[1-9]\d{5}$/;

/**
 * Server-side cart quote. Debounced; stale responses are dropped. The quote is the only source
 * of truth for prices, fees, discounts and availability.
 */
export function useQuote(lines: CartLine[], opts: { pincode: string; coupon: string; fulfillment: "delivery" | "pickup" }, delay = 300) {
  const [quote, setQuote] = useState<Quote | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  /** The request body the current quote answers (to tell a quote that's catching up from a current one). */
  const [pricedFor, setPricedFor] = useState<string | null>(null);
  const seq = useRef(0);
  const body = JSON.stringify({
    items: lines.map((l) => ({ variant_id: l.variant_id, quantity: l.quantity })),
    pincode: opts.fulfillment === "delivery" && PIN_RE.test(opts.pincode) ? opts.pincode : null,
    fulfillment: opts.fulfillment,
    coupon_code: opts.coupon.trim() || null,
  });

  const run = useCallback(async (payload: string) => {
    const my = ++seq.current;
    setLoading(true);
    try {
      const q = await storeApi.post<Quote>("/cart/quote", JSON.parse(payload));
      if (my === seq.current) {
        setQuote(q);
        setPricedFor(payload);
        setError(null);
      }
      return q;
    } catch (e) {
      if (my === seq.current) setError(e);
      return null;
    } finally {
      if (my === seq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!lines.length) {
      seq.current++;
      setQuote(null);
      setLoading(false);
      return;
    }
    const t = setTimeout(() => void run(body), delay);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [body, run, delay]);

  const refresh = useCallback(() => run(body), [run, body]);
  /** Coupon code the current quote was priced with (null = none). */
  const pricedCoupon = pricedFor ? ((JSON.parse(pricedFor) as { coupon_code: string | null }).coupon_code ?? null) : undefined;
  return { quote, error, loading, refresh, setQuote, fresh: pricedFor === body, pricedCoupon };
}

/** Errors from the quote that are prompts rather than problems (we show them as inline hints). */
export function isPinPrompt(msg: string) {
  return msg === "Enter your delivery PIN code";
}

export function useDocumentMeta(title: string | null | undefined, description?: string | null) {
  useEffect(() => {
    if (!title) return;
    const prev = document.title;
    document.title = title;
    let meta = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    const prevDesc = meta?.content;
    if (description) {
      if (!meta) {
        meta = document.createElement("meta");
        meta.name = "description";
        document.head.appendChild(meta);
      }
      meta.content = description.slice(0, 160);
    }
    return () => {
      document.title = prev;
      if (meta && prevDesc !== undefined) meta.content = prevDesc;
    };
  }, [title, description]);
}

/** sessionStorage-backed value (survives reloads within the tab, not across tabs). */
export function sessionValue(key: string, create: () => string): string {
  try {
    const v = sessionStorage.getItem(key);
    if (v) return v;
    const n = create();
    sessionStorage.setItem(key, n);
    return n;
  } catch {
    return create();
  }
}

export function clearSessionValue(key: string) {
  try {
    sessionStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}
