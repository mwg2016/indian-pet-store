import { useEffect, useState } from "react";
import { adminApi } from "../../lib/api";
import { istDateTime, rupees } from "../../lib/format";
import { useSession } from "../session";
import { EmptyState, ErrorBanner, Field, Modal, MoneyInput, Notice, PageHeader, Spinner, StatusBadge, Tabs, useAsync, usePaged } from "../ui";
import { bpToPercent, Checkbox, ConfirmModal, describeError, isDirty, istLocalToUtc, useDebounced, useRun, utcToIstLocal } from "./_ops/common";

interface Draft {
  id?: number;
  kind: "coupon" | "automatic";
  code: string;
  name: string;
  type: "percent" | "fixed";
  percent: string;
  fixed: number | null;
  max_discount_paise: number | null;
  min_order_paise: number | null;
  starts_at: string;
  ends_at: string;
  usage_limit: string;
  per_customer_limit: string;
  stackable: boolean;
  is_active: boolean;
  category_ids: number[];
  group_ids: number[];
  products: { id: number; name: string }[];
}

const EMPTY: Draft = {
  kind: "coupon",
  code: "",
  name: "",
  type: "percent",
  percent: "10",
  fixed: null,
  max_discount_paise: null,
  min_order_paise: 0,
  starts_at: "",
  ends_at: "",
  usage_limit: "",
  per_customer_limit: "1",
  stackable: false,
  is_active: true,
  category_ids: [],
  group_ids: [],
  products: [],
};

/** What counts as a change for Save: the eligibility lists are sets, and product names load after the modal opens. */
const comparable = (d: Draft) => {
  const ids = (l: number[]) => [...l].sort((a, b) => a - b);
  return { ...d, category_ids: ids(d.category_ids), group_ids: ids(d.group_ids), products: ids(d.products.map((p) => p.id)) };
};

const parseElig = (e: unknown): { product_ids?: number[]; category_ids?: number[]; group_ids?: number[] } => {
  if (!e) return {};
  if (typeof e === "string") {
    try {
      return JSON.parse(e);
    } catch {
      return {};
    }
  }
  return e as any;
};

function status(d: any): { key: string; label: string } {
  const now = new Date().toISOString();
  if (!d.is_active) return { key: "disabled", label: "disabled" };
  if (d.ends_at && d.ends_at <= now) return { key: "expired", label: "ended" };
  if (d.starts_at && d.starts_at > now) return { key: "scheduled", label: "scheduled" };
  if (d.usage_limit && d.used_count >= d.usage_limit) return { key: "expired", label: "used up" };
  return { key: "active", label: "active" };
}

function valueLabel(d: any) {
  return d.type === "percent" ? `${bpToPercent(d.value)} off${d.max_discount_paise ? ` (max ${rupees(d.max_discount_paise)})` : ""}` : `${rupees(d.value)} off`;
}

export default function Discounts() {
  const { can } = useSession();
  const writable = can("discounts:write");
  const [tab, setTab] = useState<"active" | "all">("active");
  const list = useAsync(() => adminApi.op<any[]>("list_discounts", { active_only: tab === "active" }), [tab]);
  const cats = useAsync(() => adminApi.op<any[]>("list_categories", { include_inactive: true }), []);
  const groups = useAsync(() => (can("customers:read") ? adminApi.op<any[]>("manage_groups", { action: "list" }) : Promise.resolve([])), []);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [initial, setInitial] = useState<Draft | null>(null);
  const [disable, setDisable] = useState<any>(null);
  const { busy, run } = useRun();

  const openEdit = async (d?: any) => {
    if (!d) {
      setInitial({ ...EMPTY });
      return setDraft({ ...EMPTY });
    }
    const el = parseElig(d.eligibility);
    let products: { id: number; name: string }[] = (el.product_ids ?? []).map((id) => ({ id, name: `Product #${id}` }));
    const next: Draft = {
      id: d.id,
      kind: d.is_automatic ? "automatic" : "coupon",
      code: d.code ?? "",
      name: d.name,
      type: d.type,
      percent: d.type === "percent" ? String(d.value / 100) : "10",
      fixed: d.type === "fixed" ? d.value : null,
      max_discount_paise: d.max_discount_paise,
      min_order_paise: d.min_order_paise,
      starts_at: utcToIstLocal(d.starts_at),
      ends_at: utcToIstLocal(d.ends_at),
      usage_limit: d.usage_limit ? String(d.usage_limit) : "",
      per_customer_limit: d.per_customer_limit ? String(d.per_customer_limit) : "",
      stackable: !!d.stackable,
      is_active: !!d.is_active,
      category_ids: el.category_ids ?? [],
      group_ids: el.group_ids ?? [],
      products,
    };
    setInitial(next);
    setDraft(next);
    // Resolve product names for the eligibility chips.
    if (products.length) {
      products = await Promise.all(products.map((p) => adminApi.op<any>("get_product", { id: p.id }).then((r) => ({ id: p.id, name: r.name })).catch(() => p)));
      setDraft((cur) => (cur && cur.id === d.id ? { ...cur, products } : cur));
    }
  };

  const rows = list.data ?? [];
  const paged = usePaged(rows, tab);
  const catName = (id: number) => cats.data?.find((c) => c.id === id)?.name ?? `#${id}`;
  const groupName = (id: number) => groups.data?.find((g) => g.id === id)?.name ?? `#${id}`;

  return (
    <div>
      <PageHeader
        title="Discounts"
        description="Coupon codes and automatic offers. Prices are checked on the server at checkout."
        actions={writable && <button className="btn-primary" onClick={() => openEdit()}>New discount</button>}
      />
      <Notice tone="info">Regulated (medicine) items are always excluded from discounts, whatever the offer says.</Notice>
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { value: "active", label: "Enabled" },
          { value: "all", label: "All (incl. disabled)" },
        ]}
      />
      <ErrorBanner error={list.error} onRetry={list.reload} />
      <div className="card overflow-hidden">
        {list.loading && !list.data ? (
          <Spinner />
        ) : rows.length === 0 ? (
          <EmptyState title="No discounts yet" hint="Create a coupon like WELCOME10, or an automatic offer that applies on its own." action={writable && <button className="btn-primary" onClick={() => openEdit()}>New discount</button>} />
        ) : (
          <div className="overflow-x-auto">
            <table className="admin-t">
              <thead className="text-muted">
                <tr>
                  <th scope="col" className="px-3 py-2">Discount</th>
                  <th scope="col" className="px-3 py-2">Value</th>
                  <th scope="col" className="px-3 py-2">Conditions</th>
                  <th scope="col" className="px-3 py-2">Valid (IST)</th>
                  <th scope="col" className="px-3 py-2 text-right">Used</th>
                  <th scope="col" className="px-3 py-2">Status</th>
                  <th scope="col" className="px-3 py-2"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {paged.rows.map((d) => {
                  const el = parseElig(d.eligibility);
                  const st = status(d);
                  return (
                    <tr key={d.id}>
                      <td className="px-3 py-2">
                        {d.code ? <span className="rounded bg-stone-100 px-1.5 py-0.5 font-mono text-xs font-semibold">{d.code}</span> : <span className="badge bg-violet-100 text-violet-800">Automatic</span>}
                        <div className="mt-0.5 font-medium">{d.name}</div>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">{valueLabel(d)}</td>
                      <td className="text-[15px] text-muted">
                        {d.min_order_paise ? <div>Min order {rupees(d.min_order_paise)}</div> : null}
                        {el.category_ids?.length ? <div>Categories: {el.category_ids.map(catName).join(", ")}</div> : null}
                        {el.product_ids?.length ? <div>{el.product_ids.length} specific product(s)</div> : null}
                        {el.group_ids?.length ? <div>Groups: {el.group_ids.map(groupName).join(", ")}</div> : null}
                        {d.per_customer_limit ? <div>{d.per_customer_limit} per customer</div> : null}
                        {d.stackable ? <div>Stacks with others</div> : null}
                        {!d.min_order_paise && !el.category_ids?.length && !el.product_ids?.length && !el.group_ids?.length && !d.per_customer_limit ? "Everyone, any order" : null}
                      </td>
                      <td className="text-[15px] whitespace-nowrap text-muted">
                        {d.starts_at ? istDateTime(d.starts_at) : "Now"} →<br />
                        {d.ends_at ? istDateTime(d.ends_at) : "No end"}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">{d.used_count}{d.usage_limit ? ` / ${d.usage_limit}` : ""}</td>
                      <td className="px-3 py-2"><StatusBadge status={st.key} label={st.label} /></td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        {writable && (
                          <>
                            <button className="btn-ghost px-3" onClick={() => openEdit(d)}>Edit</button>
                            {d.is_active ? (
                              <button className="btn-ghost px-3 text-red-deep" onClick={() => setDisable(d)}>Disable</button>
                            ) : null}
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {paged.pager}
      </div>

      {draft && initial && (
        <DiscountModal
          draft={draft}
          initial={initial}
          setDraft={setDraft}
          categories={cats.data ?? []}
          groups={groups.data ?? []}
          onSaved={() => {
            setDraft(null);
            void list.reload();
          }}
        />
      )}

      <ConfirmModal
        open={!!disable}
        onClose={() => setDisable(null)}
        title="Disable discount?"
        danger
        busy={busy}
        confirmLabel="Disable now"
        onConfirm={async () => {
          const r = await run(() => adminApi.op("disable_discount", { discount_id: disable.id }), "Discount disabled");
          setDisable(null);
          if (r) void list.reload();
        }}
      >
        <p className="text-sm">
          <strong>{disable?.code ?? disable?.name}</strong> stops applying immediately, including for carts that already have it. Orders already placed keep their discount.
        </p>
      </ConfirmModal>
    </div>
  );
}

function DiscountModal({ draft, initial, setDraft, categories, groups, onSaved }: { draft: Draft; initial: Draft; setDraft: (d: Draft | null) => void; categories: any[]; groups: any[]; onSaved: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft({ ...draft, [k]: v });
  const dirty = isDirty(comparable(initial), comparable(draft));

  const pct = Number(draft.percent);
  const problems: string[] = [];
  if (draft.name.trim().length < 2) problems.push("Name is required");
  if (draft.kind === "coupon" && !/^[A-Z0-9_-]{3,30}$/.test(draft.code)) problems.push("Code: 3–30 capital letters, digits, - or _");
  if (draft.type === "percent" && !(pct > 0 && pct <= 100)) problems.push("Percent must be more than 0 and at most 100");
  if (draft.type === "fixed" && !(draft.fixed && draft.fixed > 0)) problems.push("Enter the amount off");
  const sUtc = istLocalToUtc(draft.starts_at);
  const eUtc = istLocalToUtc(draft.ends_at);
  if (sUtc && eUtc && sUtc >= eUtc) problems.push("End must be after start");

  const save = async () => {
    if (problems.length) return setError(problems.join(" • "));
    setError(null);
    setSaving(true);
    const intOrNull = (s: string) => (s.trim() ? Math.max(1, Math.round(Number(s)) || 1) : null);
    const eligibility: Record<string, number[]> = {};
    if (draft.category_ids.length) eligibility.category_ids = draft.category_ids;
    if (draft.products.length) eligibility.product_ids = draft.products.map((p) => p.id);
    if (draft.group_ids.length) eligibility.group_ids = draft.group_ids;
    // Full record on update too: the server's patch schema resets omitted fields to defaults.
    const payload = {
      code: draft.kind === "coupon" ? draft.code : null,
      name: draft.name.trim(),
      type: draft.type,
      value: draft.type === "percent" ? Math.round(pct * 100) : draft.fixed!,
      max_discount_paise: draft.type === "percent" && draft.max_discount_paise ? draft.max_discount_paise : null,
      min_order_paise: draft.min_order_paise ?? 0,
      starts_at: sUtc,
      ends_at: eUtc,
      is_automatic: draft.kind === "automatic",
      is_active: draft.is_active,
      stackable: draft.stackable,
      usage_limit: intOrNull(draft.usage_limit),
      per_customer_limit: intOrNull(draft.per_customer_limit),
      eligibility,
      exclude_regulated: true,
    };
    try {
      if (draft.id) await adminApi.op("update_discount", { discount_id: draft.id, patch: payload });
      else await adminApi.op("create_discount", payload);
      onSaved();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  };

  const toggleId = (list: number[], id: number) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  return (
    <Modal
      open
      wide
      onClose={() => setDraft(null)}
      title={draft.id ? "Edit discount" : "New discount"}
      footer={
        <>
          <button className="btn-secondary" onClick={() => setDraft(null)} disabled={saving}>Cancel</button>
          <button className="btn-primary" onClick={save} disabled={saving || !dirty}>{saving ? "Saving…" : draft.id ? "Save changes" : "Create discount"}</button>
        </>
      }
    >
      <div className="space-y-5">
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Discount kind">
          {(["coupon", "automatic"] as const).map((k) => (
            <button key={k} role="radio" aria-checked={draft.kind === k} onClick={() => set("kind", k)} className={`rounded-lg border px-3 py-2 text-left text-sm ${draft.kind === k ? "border-brand-700 bg-brand-50" : "border-stone-300 bg-white"}`}>
              <span className="block font-semibold">{k === "coupon" ? "Coupon code" : "Automatic offer"}</span>
              <span className="block text-[15px] text-muted">{k === "coupon" ? "Customer types a code at checkout" : "Applies by itself when conditions match"}</span>
            </button>
          ))}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          {draft.kind === "coupon" && (
            <Field label="Code" hint="What customers type, e.g. DIWALI15">
              {(id) => <input id={id} className="input font-mono uppercase" maxLength={30} value={draft.code} onChange={(e) => set("code", e.target.value.toUpperCase().replace(/\s/g, ""))} />}
            </Field>
          )}
          <Field label="Name" hint="Shown on the cart and in reports" className={draft.kind === "coupon" ? "" : "sm:col-span-2"}>
            {(id) => <input id={id} className="input" maxLength={100} value={draft.name} onChange={(e) => set("name", e.target.value)} />}
          </Field>
          <Field label="Type">
            {(id) => (
              <select id={id} className="input" value={draft.type} onChange={(e) => set("type", e.target.value as Draft["type"])}>
                <option value="percent">Percentage off</option>
                <option value="fixed">Fixed amount off</option>
              </select>
            )}
          </Field>
          {draft.type === "percent" ? (
            <Field label="Percent off">
              {(id) => (
                <div className="relative">
                  <input id={id} className="input pr-8" inputMode="decimal" value={draft.percent} onChange={(e) => set("percent", e.target.value.replace(/[^\d.]/g, ""))} />
                  <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-[15px] text-muted">%</span>
                </div>
              )}
            </Field>
          ) : (
            <Field label="Amount off">{(id) => <MoneyInput id={id} value={draft.fixed} onChange={(v) => set("fixed", v)} />}</Field>
          )}
          {draft.type === "percent" && (
            <Field label="Maximum discount (optional)" hint="Caps the rupee value, e.g. 10% up to ₹150">
              {(id) => <MoneyInput id={id} value={draft.max_discount_paise} onChange={(v) => set("max_discount_paise", v)} />}
            </Field>
          )}
          <Field label="Minimum order value" hint="After other discounts, before delivery fee">
            {(id) => <MoneyInput id={id} value={draft.min_order_paise} onChange={(v) => set("min_order_paise", v)} />}
          </Field>
          <Field label="Starts (IST, optional)">{(id) => <input id={id} className="input" type="datetime-local" value={draft.starts_at} onChange={(e) => set("starts_at", e.target.value)} />}</Field>
          <Field label="Ends (IST, optional)">{(id) => <input id={id} className="input" type="datetime-local" value={draft.ends_at} min={draft.starts_at || undefined} onChange={(e) => set("ends_at", e.target.value)} />}</Field>
          <Field label="Total uses allowed (optional)" hint="Blank = unlimited">
            {(id) => <input id={id} className="input" inputMode="numeric" value={draft.usage_limit} onChange={(e) => set("usage_limit", e.target.value.replace(/\D/g, ""))} />}
          </Field>
          <Field label="Uses per customer (optional)" hint="Counted by mobile number">
            {(id) => <input id={id} className="input" inputMode="numeric" value={draft.per_customer_limit} onChange={(e) => set("per_customer_limit", e.target.value.replace(/\D/g, ""))} />}
          </Field>
        </div>

        <fieldset className="space-y-3 rounded-[14px] border-2 border-line p-4">
          <legend className="px-1 text-sm font-semibold">Who and what it applies to</legend>
          <p className="text-[15px] text-muted">Leave everything unticked to apply to all (non-medicine) products and all customers.</p>
          {categories.length > 0 && (
            <div>
              <span className="label">Categories</span>
              <div className="flex flex-wrap gap-2">
                {categories.map((c) => (
                  <label key={c.id} className={`cursor-pointer rounded-full border px-3 py-1 text-xs ${draft.category_ids.includes(c.id) ? "border-brand-700 bg-brand-700 text-white" : "border-stone-300"}`}>
                    <input type="checkbox" className="sr-only" checked={draft.category_ids.includes(c.id)} onChange={() => set("category_ids", toggleId(draft.category_ids, c.id))} />
                    {c.name}
                  </label>
                ))}
              </div>
            </div>
          )}
          <ProductChips value={draft.products} onChange={(v) => set("products", v)} />
          {groups.length > 0 && (
            <div>
              <span className="label">Customer groups only</span>
              <div className="flex flex-wrap gap-2">
                {groups.map((g) => (
                  <label key={g.id} className={`cursor-pointer rounded-full border px-3 py-1 text-xs ${draft.group_ids.includes(g.id) ? "border-brand-700 bg-brand-700 text-white" : "border-stone-300"}`}>
                    <input type="checkbox" className="sr-only" checked={draft.group_ids.includes(g.id)} onChange={() => set("group_ids", toggleId(draft.group_ids, g.id))} />
                    {g.name} <span className="opacity-70">({g.member_count})</span>
                  </label>
                ))}
              </div>
            </div>
          )}
        </fieldset>

        <div className="flex flex-wrap gap-6">
          <Checkbox checked={draft.stackable} onChange={(b) => set("stackable", b)} label="Can combine with other discounts" hint="Otherwise only the best single offer applies" />
          <Checkbox checked={draft.is_active} onChange={(b) => set("is_active", b)} label="Enabled" />
        </div>
        <p className="text-[15px] text-muted">Medicine and other regulated items are never discounted.</p>
        {error && <Notice tone="danger">{error}</Notice>}
      </div>
    </Modal>
  );
}

function ProductChips({ value, onChange }: { value: { id: number; name: string }[]; onChange: (v: { id: number; name: string }[]) => void }) {
  const [q, setQ] = useState("");
  const dq = useDebounced(q, 300);
  const [results, setResults] = useState<any[]>([]);
  useEffect(() => {
    if (dq.trim().length < 2) {
      setResults([]);
      return;
    }
    let cancelled = false;
    adminApi
      .op<any>("list_products", { q: dq.trim(), status: "published", limit: 6 })
      .then((r) => !cancelled && setResults(r.items))
      .catch(() => !cancelled && setResults([]));
    return () => {
      cancelled = true;
    };
  }, [dq]);
  return (
    <div>
      <label className="label" htmlFor="disc-prod">Specific products</label>
      {value.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-2">
          {value.map((p) => (
            <span key={p.id} className="inline-flex items-center gap-1 rounded-full bg-brand-100 px-3 py-1 text-xs text-brand-900">
              {p.name}
              <button type="button" className="font-bold" aria-label={`Remove ${p.name}`} onClick={() => onChange(value.filter((x) => x.id !== p.id))}>×</button>
            </span>
          ))}
        </div>
      )}
      <input id="disc-prod" className="input" type="search" placeholder="Search products to add" value={q} onChange={(e) => setQ(e.target.value)} />
      {results.length > 0 && (
        <ul className="mt-1 divide-y divide-stone-100 rounded-lg border border-stone-200">
          {results.filter((r) => !value.some((v) => v.id === r.id)).map((r) => (
            <li key={r.id}>
              <button
                type="button"
                className="w-full px-3 py-1.5 text-left text-sm hover:bg-stone-50"
                onClick={() => {
                  onChange([...value, { id: r.id, name: r.name }]);
                  setQ("");
                }}
              >
                {r.name} <span className="text-[15px] text-muted">{r.medicine_class !== "ordinary" ? "(medicine — never discounted)" : ""}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
