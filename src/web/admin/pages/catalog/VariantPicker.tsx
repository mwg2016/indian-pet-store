import { useEffect, useState } from "react";
import { adminApi } from "../../../lib/api";
import { rupees } from "../../../lib/format";
import { Spinner } from "../../ui";
import { useDebounced } from "../_ops/common";
import { ProductThumb, S } from "./look";

export interface PickedVariant {
  variant_id: number;
  sku: string;
  title: string;
  product_id: number;
  product_name: string;
  stock_on_hand: number;
  stock_reserved: number;
  available: number;
  expiry_date: string | null;
}

export function toPicked(product: any, v: any): PickedVariant {
  return {
    variant_id: v.id,
    sku: v.sku,
    title: v.title,
    product_id: product.id,
    product_name: product.name,
    stock_on_hand: v.stock_on_hand,
    stock_reserved: v.stock_reserved,
    available: v.available ?? v.stock_on_hand - v.stock_reserved,
    expiry_date: v.expiry_date ?? null,
  };
}

/** Resolve a variant id to full details (no direct op exists: movement → SKU → product). */
export async function loadVariant(variantId: number): Promise<PickedVariant | null> {
  const mv = await adminApi.op<any>("list_inventory_movements", { variant_id: variantId, limit: 1 });
  const sku = mv.items?.[0]?.sku;
  if (!sku) return null;
  const p = await adminApi.op<any>("get_product", { sku });
  const v = (p.variants as any[]).find((x) => x.id === variantId);
  return v ? toPicked(p, v) : null;
}

/** Search products (name/brand/SKU/barcode) then choose a pack size. Includes drafts and archived items. */
export function VariantPicker({ onPick, autoFocus }: { onPick: (v: PickedVariant) => void; autoFocus?: boolean }) {
  const [q, setQ] = useState("");
  const dq = useDebounced(q, 300);
  const [results, setResults] = useState<any[] | null>(null);
  const [product, setProduct] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (dq.trim().length < 2) {
      setResults(null);
      return;
    }
    let cancelled = false;
    adminApi
      .op<any>("list_products", { q: dq.trim(), status: "any", limit: 8 })
      .then((r) => !cancelled && setResults(r.items))
      .catch(() => !cancelled && setResults([]));
    return () => {
      cancelled = true;
    };
  }, [dq]);

  const open = async (id: number) => {
    setLoading(true);
    try {
      const p = await adminApi.op<any>("get_product", { id });
      if ((p.variants as any[]).length === 1) onPick(toPicked(p, p.variants[0]));
      else setProduct(p);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <label className="text-[15px] font-semibold" htmlFor="vp-q">Product or SKU</label>
      <input id="vp-q" autoFocus={autoFocus} className="input" type="search" autoComplete="off" placeholder="Type a name, SKU or barcode" value={q} onChange={(e) => { setQ(e.target.value); setProduct(null); }} />
      {loading && <Spinner />}
      {product ? (
        <div className="overflow-hidden rounded-[14px] border-2 border-line">
          <div className="flex items-center justify-between gap-3 border-b border-line py-1 pr-1.5 pl-3.5 font-semibold">
            {product.name}
            <button type="button" className="btn-ghost" onClick={() => setProduct(null)}>Back</button>
          </div>
          <ul className="divide-y divide-line">
            {(product.variants as any[]).map((v) => (
              <li key={v.id}>
                <button type="button" className="flex min-h-11 w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left hover:bg-mist" onClick={() => onPick(toPicked(product, v))}>
                  <span>
                    <span className="font-semibold">{v.title}</span> <span className={S}>{v.sku}</span>
                    {!v.is_active && <span className="badge ml-1.5 bg-line text-ink">Off</span>}
                  </span>
                  <span className={S}>{v.stock_on_hand} on hand, {v.available} available</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        results && (
          <ul className="divide-y divide-line overflow-hidden rounded-[14px] border-2 border-line">
            {results.length === 0 && <li className={`${S} px-3.5 py-3`}>No product matches.</li>}
            {results.map((p) => (
              <li key={p.id}>
                <button type="button" className="flex min-h-11 w-full items-center gap-3 px-3.5 py-2.5 text-left hover:bg-mist" onClick={() => open(p.id)}>
                  <ProductThumb id={p.id} name={p.name} brand={p.brand} category={p.category_name} pet={p.pet_type} photo={p.primary_image_url} px={40} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{p.name}</span>
                    <span className={`${S} block`}>{p.variant_count} pack size{p.variant_count === 1 ? "" : "s"}, from {rupees(p.min_price_paise)}, {p.status === "published" ? "live" : p.status}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )
      )}
    </div>
  );
}
