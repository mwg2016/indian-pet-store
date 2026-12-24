import { useEffect, useState } from "react";
import { adminApi } from "../../../lib/api";
import { rupees } from "../../../lib/format";
import { Field, MoneyInput } from "../../ui";
import { Chip, CONSENT_LABEL, SPECIES_LABEL, TagInput, useProductSearch } from "./kit";

/** Mirrors SegmentFilter in src/worker/services/customers.ts. */
export interface Segment {
  tags_any?: string[];
  group_ids?: number[];
  pet_species?: string[];
  purchased_category_ids?: number[];
  purchased_product_ids?: number[];
  last_order_after?: string;
  last_order_before?: string;
  min_order_count?: number;
  min_total_spent_paise?: number;
  pincodes?: string[];
  city?: string;
  consent?: "order_updates" | "reminders" | "marketing";
}

export interface Group { id: number; name: string; description?: string | null; member_count?: number }
export interface Category { id: number; name: string }

/** Drop empty values so saved filters and audit logs stay tidy. */
export function cleanSegment(s: Segment): Segment {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(s)) {
    if (v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0)) continue;
    if (typeof v === "number" && !Number.isFinite(v)) continue;
    out[k] = v;
  }
  return out as Segment;
}

export function isEmptySegment(s: Segment) {
  return Object.keys(cleanSegment(s)).length === 0;
}

/** Shared lookups for filter editors and summaries. */
export function useSegmentLookups() {
  const [groups, setGroups] = useState<Group[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  useEffect(() => {
    let live = true;
    adminApi.op<Group[]>("manage_groups", { action: "list" }).then((g) => live && setGroups(g)).catch(() => undefined);
    adminApi.op<Category[]>("list_categories", {}).then((c) => live && setCategories(c)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return { groups, categories, reloadGroups: () => adminApi.op<Group[]>("manage_groups", { action: "list" }).then(setGroups) };
}

export function segmentSummary(s: Segment, lookups: { groups: Group[]; categories: Category[] }): string[] {
  const out: string[] = [];
  const seg = cleanSegment(s);
  if (seg.tags_any) out.push(`Tag: ${seg.tags_any.join(" or ")}`);
  if (seg.group_ids) out.push(`Group: ${seg.group_ids.map((id) => lookups.groups.find((g) => g.id === id)?.name ?? `#${id}`).join(" or ")}`);
  if (seg.pet_species) out.push(`Pet: ${seg.pet_species.map((p) => SPECIES_LABEL[p] ?? p).join(" or ")}`);
  if (seg.purchased_category_ids) out.push(`Bought from: ${seg.purchased_category_ids.map((id) => lookups.categories.find((c) => c.id === id)?.name ?? `#${id}`).join(" or ")}`);
  if (seg.purchased_product_ids) out.push(`Bought product #${seg.purchased_product_ids.join(", #")}`);
  if (seg.last_order_after) out.push(`Last order on/after ${seg.last_order_after.slice(0, 10)}`);
  if (seg.last_order_before) out.push(`Last order before ${seg.last_order_before.slice(0, 10)}`);
  if (seg.min_order_count) out.push(`≥ ${seg.min_order_count} orders`);
  if (seg.min_total_spent_paise) out.push(`Spent ≥ ${rupees(seg.min_total_spent_paise)}`);
  if (seg.city) out.push(`City: ${seg.city}`);
  if (seg.pincodes) out.push(`PIN: ${seg.pincodes.join(", ")}`);
  if (seg.consent) out.push(`Opted in: ${CONSENT_LABEL[seg.consent]}`);
  return out;
}

/** Choice buttons in the design's selected style (green rule on mint) — a checkbox underneath for keyboards and screen readers. */
const PICK = "flex min-h-11 cursor-pointer items-center gap-1.5 rounded-xl border-2 px-3.5 font-semibold has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-green";
const PICK_ON = "border-green bg-green-soft text-ink";
const PICK_OFF = "border-edge bg-white text-ink hover:bg-mist";

function toggle<T>(list: T[] | undefined, v: T): T[] {
  const l = list ?? [];
  return l.includes(v) ? l.filter((x) => x !== v) : [...l, v];
}

export function SegmentEditor({ value, onChange, groups, categories, hideConsent }: { value: Segment; onChange: (s: Segment) => void; groups: Group[]; categories: Category[]; hideConsent?: boolean }) {
  const set = <K extends keyof Segment>(k: K, v: Segment[K]) => onChange({ ...value, [k]: v });
  const [productQ, setProductQ] = useState("");
  const products = useProductSearch(productQ);
  const [productNames, setProductNames] = useState<Record<number, string>>({});

  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Field label="Has any of these tags">
        {(id) => <TagInput id={id} value={value.tags_any ?? []} onChange={(v) => set("tags_any", v)} placeholder="e.g. vip, staff" />}
      </Field>
      <Field label="City">{(id) => <input id={id} className="input" value={value.city ?? ""} onChange={(e) => set("city", e.target.value || undefined)} placeholder="e.g. New Delhi" />}</Field>

      <fieldset className="md:col-span-2">
        <legend className="label">In any of these groups</legend>
        {groups.length === 0 ? (
          <p className="text-[15px] text-muted">No groups yet.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {groups.map((g) => (
              <label key={g.id} className={`${PICK} ${value.group_ids?.includes(g.id) ? PICK_ON : PICK_OFF}`}>
                <input type="checkbox" className="sr-only" checked={!!value.group_ids?.includes(g.id)} onChange={() => set("group_ids", toggle(value.group_ids, g.id))} />
                {g.name}
                {g.member_count != null && <span className="font-normal text-muted">({g.member_count})</span>}
              </label>
            ))}
          </div>
        )}
      </fieldset>

      <fieldset className="md:col-span-2">
        <legend className="label">Has a pet profile</legend>
        <div className="flex flex-wrap gap-2">
          {Object.entries(SPECIES_LABEL).map(([k, label]) => (
            <label key={k} className={`${PICK} ${value.pet_species?.includes(k) ? PICK_ON : PICK_OFF}`}>
              <input type="checkbox" className="sr-only" checked={!!value.pet_species?.includes(k)} onChange={() => set("pet_species", toggle(value.pet_species, k))} />
              {label}
            </label>
          ))}
        </div>
      </fieldset>

      {categories.length > 0 && (
        <fieldset className="md:col-span-2">
          <legend className="label">Bought from category (delivered orders)</legend>
          <div className="flex flex-wrap gap-2">
            {categories.map((c) => (
              <label key={c.id} className={`${PICK} ${value.purchased_category_ids?.includes(c.id) ? PICK_ON : PICK_OFF}`}>
                <input type="checkbox" className="sr-only" checked={!!value.purchased_category_ids?.includes(c.id)} onChange={() => set("purchased_category_ids", toggle(value.purchased_category_ids, c.id))} />
                {c.name}
              </label>
            ))}
          </div>
        </fieldset>
      )}

      <div className="md:col-span-2">
        <Field label="Bought a specific product (delivered orders)">
          {(id) => <input id={id} className="input" placeholder="Search products to add" value={productQ} onChange={(e) => setProductQ(e.target.value)} />}
        </Field>
        {products.rows.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2">
            {products.rows.slice(0, 8).map((p) => (
              <button
                type="button"
                key={p.id}
                className="min-h-9 rounded-xl border-2 border-edge bg-white px-3 text-[15px] font-semibold hover:border-green hover:bg-green-soft"
                onClick={() => {
                  setProductNames((m) => ({ ...m, [p.id]: p.name }));
                  if (!value.purchased_product_ids?.includes(p.id)) set("purchased_product_ids", [...(value.purchased_product_ids ?? []), p.id]);
                  setProductQ("");
                }}
              >
                + {p.name}
              </button>
            ))}
          </div>
        )}
        {!!value.purchased_product_ids?.length && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {value.purchased_product_ids.map((pid) => (
              <Chip key={pid} tone="brand" onRemove={() => set("purchased_product_ids", value.purchased_product_ids!.filter((x) => x !== pid))}>
                {productNames[pid] ?? `Product #${pid}`}
              </Chip>
            ))}
          </div>
        )}
      </div>

      <Field label="Last order on or after" hint="IST date">
        {(id) => <input id={id} type="date" className="input" value={value.last_order_after?.slice(0, 10) ?? ""} onChange={(e) => set("last_order_after", e.target.value || undefined)} />}
      </Field>
      <Field label="Last order before" hint="Use for win-back audiences">
        {(id) => <input id={id} type="date" className="input" value={value.last_order_before?.slice(0, 10) ?? ""} onChange={(e) => set("last_order_before", e.target.value || undefined)} />}
      </Field>
      <Field label="Minimum number of orders">
        {(id) => (
          <input
            id={id}
            type="number"
            min={1}
            className="input"
            value={value.min_order_count ?? ""}
            onChange={(e) => set("min_order_count", e.target.value ? Math.max(1, Math.floor(Number(e.target.value))) : undefined)}
          />
        )}
      </Field>
      <Field label="Minimum total spend">
        {(id) => <MoneyInput id={id} value={value.min_total_spent_paise ?? null} onChange={(p) => set("min_total_spent_paise", p ?? undefined)} />}
      </Field>
      <Field label="PIN codes" hint="6-digit PIN codes; any match">
        {(id) => <TagInput id={id} value={value.pincodes ?? []} onChange={(v) => set("pincodes", v.filter((p) => /^[1-9]\d{5}$/.test(p)))} placeholder="110001" />}
      </Field>
      {!hideConsent && (
        <Field label="Currently opted in to">
          {(id) => (
            <select id={id} className="input" value={value.consent ?? ""} onChange={(e) => set("consent", (e.target.value || undefined) as Segment["consent"])}>
              <option value="">Any (no consent filter)</option>
              {Object.entries(CONSENT_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          )}
        </Field>
      )}
    </div>
  );
}
