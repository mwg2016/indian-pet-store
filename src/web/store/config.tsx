import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { storeApi } from "../lib/api";
import type { Category, StoreConfig } from "./types";

interface StoreData {
  config: StoreConfig | null;
  categories: Category[];
  loading: boolean;
  error: unknown;
}

const Ctx = createContext<StoreData>({ config: null, categories: [], loading: true, error: null });

/** Store config + categories, loaded once per visit (both are edge-cached by the Worker). */
export function StoreDataProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<StoreData>({ config: null, categories: [], loading: true, error: null });
  useEffect(() => {
    let alive = true;
    Promise.all([storeApi.get<StoreConfig>("/config"), storeApi.get<Category[]>("/categories")])
      .then(([config, categories]) => alive && setState({ config, categories, loading: false, error: null }))
      .catch((error) => alive && setState((s) => ({ ...s, loading: false, error })));
    return () => {
      alive = false;
    };
  }, []);
  return <Ctx.Provider value={state}>{children}</Ctx.Provider>;
}

export function useStoreData() {
  return useContext(Ctx);
}

/** Digits only, for wa.me / tel: links. */
export function phoneDigits(e164: string | null | undefined): string {
  return String(e164 ?? "").replace(/\D/g, "");
}

export function whatsappLink(e164: string | null | undefined, text?: string): string | null {
  const d = phoneDigits(e164);
  if (!d) return null;
  return `https://wa.me/${d}${text ? `?text=${encodeURIComponent(text)}` : ""}`;
}

/** "+919800000000" → "+91 98000 00000" */
export function prettyPhone(e164: string | null | undefined): string {
  const d = phoneDigits(e164);
  if (d.length === 12 && d.startsWith("91")) return `+91 ${d.slice(2, 7)} ${d.slice(7)}`;
  return e164 ?? "";
}
