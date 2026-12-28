import { useEffect, useState } from "react";
import { Link } from "react-router";
import { adminApi } from "../../../lib/api";
import { istDateTime, rupees } from "../../../lib/format";
import { useSession } from "../../session";
import { Icon } from "../../icons";
import { DataTable, EmptyState, ErrorBanner, Field, Modal, Notice, PAGE_SIZE, PageHeader, Pagination, Spinner, Stat, Tabs, useAsync, useToast } from "../../ui";
import { describeError, type Page, todayIst, useUrlFilters, WarningBadge } from "../_ops/common";
import { CARD, ROW, S } from "./look";
import { loadVariant, type PickedVariant, VariantPicker } from "./VariantPicker";

type Tab = "warnings" | "movements" | "batches" | "report";

const REASONS: { value: string; label: string; dir: "in" | "out" | "both"; hint: string }[] = [
  { value: "receive", label: "Received from supplier", dir: "in", hint: "New stock arrived. Record the batch and expiry for food and medicine." },
  { value: "return", label: "Customer return (sellable)", dir: "in", hint: "Sealed, sellable goods put back on the shelf." },
  { value: "damage", label: "Damaged / broken", dir: "out", hint: "Torn bags, broken bottles, pest damage." },
  { value: "expiry", label: "Expired — removed", dir: "out", hint: "Remove expired stock. Pick the batch if you track batches." },
  { value: "correction", label: "Stock count correction", dir: "both", hint: "Physical count differs from the system." },
  { value: "adjustment", label: "Other adjustment", dir: "both", hint: "Samples, internal use, etc. Explain in the note." },
];

const REASON_LABEL: Record<string, string> = {
  receive: "Received",
  return: "Return",
  damage: "Damaged",
  expiry: "Expired",
  correction: "Correction",
  adjustment: "Adjustment",
  reserve: "Reserved (order)",
  release: "Released (order)",
  commit: "Committed (order)",
  restock: "Restocked (order)",
};

export default function Inventory() {
  const { can } = useSession();
  const { values: f, set, page } = useUrlFilters(["tab", "variant"] as const);
  const tab = (f.tab || "warnings") as Tab;
  const variantId = f.variant ? Number(f.variant) : null;
  const [variant, setVariant] = useState<PickedVariant | null>(null);
  const [adjustFor, setAdjustFor] = useState<PickedVariant | null | "pick">(null);
  const [rev, setRev] = useState(0);

  useEffect(() => {
    let cancelled = false;
    if (!variantId) {
      setVariant(null);
      return;
    }
    if (variant?.variant_id === variantId) return;
    loadVariant(variantId).then((v) => !cancelled && setVariant(v)).catch(() => !cancelled && setVariant(null));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [variantId]);

  const pickVariant = (v: PickedVariant | null) => {
    setVariant(v);
    set({ variant: v?.variant_id ?? "", tab: f.tab, page: undefined });
  };

  return (
    <div>
      <PageHeader
        title="Inventory"
        description="Stock on hand, reservations for open orders, batches and expiry. Every change is recorded."
        actions={
          <>
            <a className="btn-secondary" href={adminApi.exportUrl("stock")}>Export stock CSV</a>
            {can("inventory:write") && <button className="btn-primary" onClick={() => setAdjustFor(variant ?? "pick")}>Adjust stock</button>}
          </>
        }
      />
      <Tabs<Tab>
        value={tab}
        onChange={(v) => set({ tab: v === "warnings" ? "" : v, variant: f.variant })}
        tabs={[
          { value: "warnings", label: "Low stock & expiry" },
          { value: "movements", label: "Movements" },
          { value: "batches", label: "Batches" },
          { value: "report", label: "Summary" },
        ]}
      />

      {(tab === "movements" || tab === "batches") && (
        <div className={`${CARD} mb-5`}>
          {variant ? (
            <div className={ROW}>
              <div>
                <strong className="font-semibold">{variant.product_name}, {variant.title}</strong> <span className={S}>{variant.sku}</span>
                <div className={S}>
                  {variant.stock_on_hand} on hand, {variant.stock_reserved} reserved, <strong className="font-semibold text-ink">{variant.available} available</strong>
                  {variant.expiry_date ? `, nearest expiry ${variant.expiry_date}` : ""}
                </div>
              </div>
              <div className="flex flex-wrap gap-2.5">
                <Link to={`/admin/products/${variant.product_id}`} className="btn-secondary">Product</Link>
                {can("inventory:write") && <button className="btn-secondary" onClick={() => setAdjustFor(variant)}>Adjust</button>}
                <button className="btn-ghost" onClick={() => pickVariant(null)}>{tab === "batches" ? "Change" : "Show all"}</button>
              </div>
            </div>
          ) : tab === "batches" ? (
            <VariantPicker onPick={pickVariant} />
          ) : (
            <details className="group">
              <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-[10px] border border-green/25 bg-green-soft px-4 font-semibold text-green hover:border-green/50 hover:bg-green-pale [&::-webkit-details-marker]:hidden">
                <Icon name="filter" size={18} />
                Filter by product or SKU
                <Icon name="chevron" size={16} className="transition-transform group-open:rotate-90" />
              </summary>
              <div className="mt-3">
                <VariantPicker onPick={pickVariant} />
              </div>
            </details>
          )}
        </div>
      )}

      {tab === "warnings" && <Warnings rev={rev} onAdjust={(v) => setAdjustFor(v)} canAdjust={can("inventory:write")} />}
      {tab === "movements" && <Movements rev={rev} variantId={variantId} page={page} onPage={(p) => set({ page: p, tab: f.tab, variant: f.variant })} />}
      {tab === "batches" && (variantId ? <Batches rev={rev} variantId={variantId} /> : <EmptyState title="Choose a product to see its batches" hint="Batches are recorded when stock is received with a batch number." />)}
      {tab === "report" && <Report rev={rev} />}

      {adjustFor && (
        <AdjustModal
          initial={adjustFor === "pick" ? null : adjustFor}
          onClose={() => setAdjustFor(null)}
          onDone={(v) => {
            setAdjustFor(null);
            if (variantId && v.variant_id === variantId) setVariant(v);
            setRev((n) => n + 1);
          }}
        />
      )}
    </div>
  );
}

function Warnings({ onAdjust, canAdjust, rev }: { onAdjust: (v: PickedVariant) => void; canAdjust: boolean; rev: number }) {
  const res = useAsync(() => adminApi.op<any>("get_low_stock", { limit: 200 }), [rev]);
  const rows = (res.data?.items ?? []) as any[];
  return (
    <>
      <ErrorBanner error={res.error} onRetry={res.reload} />
      <div className="card overflow-hidden">
        {res.loading && !res.data ? (
          <Spinner />
        ) : (
          <DataTable
            rows={rows}
            rowKey={(r) => r.variant_id}
            empty="Nothing below its alert level and nothing expiring in 30 days."
            columns={[
              {
                key: "product",
                header: "Product",
                render: (r) => (
                  <div>
                    <Link to={`/admin/products/${r.product_id}`} className="font-semibold text-ink underline-offset-4 hover:underline">{r.product_name}</Link>
                    <div className={`${S} font-normal`}>{r.title}, {r.sku}{r.status !== "published" ? `, ${r.status}` : ""}</div>
                  </div>
                ),
              },
              { key: "warning", header: "Warning", render: (r) => <WarningBadge warning={r.warning} /> },
              { key: "on_hand", header: "On hand", className: "text-right tabular-nums", render: (r) => r.stock_on_hand },
              { key: "reserved", header: "Reserved", className: "text-right tabular-nums", render: (r) => r.stock_reserved },
              { key: "available", header: "Available", className: "text-right font-semibold tabular-nums", render: (r) => <span className={r.available <= r.low_stock_threshold ? "text-red-deep" : ""}>{r.available}</span> },
              { key: "threshold", header: "Alert at", className: "text-right tabular-nums", render: (r) => r.low_stock_threshold },
              { key: "expiry", header: "Best before", render: (r) => <span className={r.expiry_date && r.expiry_date < todayIst() ? "font-semibold text-red-deep" : ""}>{r.expiry_date ?? "—"}</span> },
              {
                key: "act",
                header: <span className="sr-only">Actions</span>,
                className: "relative text-right whitespace-nowrap",
                render: (r) => (
                  <>
                    <Link to={`/admin/inventory?tab=movements&variant=${r.variant_id}`} className="mr-3 inline-flex min-h-11 items-center font-semibold text-green underline underline-offset-4">History</Link>
                    {canAdjust && (
                      <button
                        className="btn-secondary"
                        onClick={() =>
                          onAdjust({ variant_id: r.variant_id, sku: r.sku, title: r.title, product_id: r.product_id, product_name: r.product_name, stock_on_hand: r.stock_on_hand, stock_reserved: r.stock_reserved, available: r.available, expiry_date: r.expiry_date })
                        }
                      >
                        Adjust
                      </button>
                    )}
                  </>
                ),
              },
            ]}
          />
        )}
      </div>
      {res.data?.as_of && <p className={`${S} mt-2.5`}>As of {istDateTime(res.data.as_of)}. Archived products are excluded.</p>}
    </>
  );
}

function Movements({ variantId, page, onPage, rev }: { variantId: number | null; page: number; onPage: (p: number) => void; rev: number }) {
  const res = useAsync(() => adminApi.op<Page<any>>("list_inventory_movements", { variant_id: variantId ?? undefined, page, limit: PAGE_SIZE }), [variantId, page, rev]);
  return (
    <>
      <ErrorBanner error={res.error} onRetry={res.reload} />
      <div className="card overflow-hidden">
        {res.loading && !res.data ? (
          <Spinner />
        ) : (
          <>
            <DataTable
              rows={res.data?.items ?? []}
              rowKey={(r) => r.id}
              empty="No stock movements yet"
              columns={[
                { key: "when", header: "When", className: "whitespace-nowrap", render: (r) => istDateTime(r.created_at) },
                ...(variantId
                  ? []
                  : [{ key: "product", header: "Product", render: (r: any) => <div><div className="font-semibold">{r.product_name}</div><div className={`${S} font-normal`}>{r.variant_title}, {r.sku}</div></div> }]),
                { key: "reason", header: "Type", render: (r) => <span className={`badge text-ink ${r.delta_on_hand > 0 ? "bg-[#DCEBE2]" : r.delta_on_hand < 0 ? "bg-peach" : "bg-lilac"}`}>{REASON_LABEL[r.reason] ?? r.reason}</span> },
                { key: "on_hand", header: "On hand Δ", className: "text-right tabular-nums", render: (r) => <Delta n={r.delta_on_hand} /> },
                { key: "reserved", header: "Reserved Δ", className: "text-right tabular-nums", render: (r) => <Delta n={r.delta_reserved} /> },
                { key: "order", header: "Order", render: (r) => (r.order_id ? <Link to={`/admin/orders/${r.order_id}`} className="font-semibold text-green underline underline-offset-4">#{r.order_id}</Link> : "—") },
                { key: "note", header: "Note and who", render: (r) => <div><div>{r.note ?? ""}</div><div className={S}>{r.actor}</div></div> },
              ]}
            />
            <Pagination page={page} hasMore={!!res.data?.has_more} onPage={onPage} />
          </>
        )}
      </div>
    </>
  );
}

function Delta({ n }: { n: number }) {
  if (!n) return <span className="text-faint">0</span>;
  return <span className={`font-semibold ${n > 0 ? "text-green" : "text-red-deep"}`}>{n > 0 ? `+${n}` : n}</span>;
}

function Batches({ variantId, rev }: { variantId: number; rev: number }) {
  const res = useAsync(() => adminApi.op<any[]>("list_batches", { variant_id: variantId }), [variantId, rev]);
  const today = todayIst();
  const soon = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  return (
    <>
      <ErrorBanner error={res.error} onRetry={res.reload} />
      <div className="card overflow-hidden">
        {res.loading && !res.data ? (
          <Spinner />
        ) : (
          <DataTable
            rows={res.data ?? []}
            resetKey={variantId}
            rowKey={(r) => r.id}
            empty="No batches recorded for this SKU. Record one when receiving stock."
            columns={[
              { key: "batch_no", header: "Batch", render: (r) => r.batch_no },
              {
                key: "expiry",
                header: "Best before",
                render: (r) =>
                  r.expiry_date ? (
                    <span className={r.expiry_date < today ? "font-semibold text-red-deep" : r.expiry_date <= soon ? "font-semibold text-red-text" : ""}>
                      {r.expiry_date}
                      {r.expiry_date < today ? " (expired)" : r.expiry_date <= soon ? " (soon)" : ""}
                    </span>
                  ) : (
                    "—"
                  ),
              },
              { key: "qty", header: "Units left", className: "text-right tabular-nums", render: (r) => r.quantity },
              { key: "received", header: "Received", className: "whitespace-nowrap", render: (r) => istDateTime(r.received_at) },
              { key: "notes", header: "Notes", render: (r) => r.notes ?? "" },
            ]}
          />
        )}
      </div>
    </>
  );
}

function Report({ rev }: { rev: number }) {
  const res = useAsync(() => adminApi.op<any>("get_inventory_report", {}), [rev]);
  const t = res.data?.totals;
  return (
    <>
      <ErrorBanner error={res.error} onRetry={res.reload} />
      {res.loading && !res.data ? (
        <Spinner />
      ) : (
        t && (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Active SKUs" value={t.active_skus ?? 0} />
            <Stat label="Units on hand" value={(t.units_on_hand ?? 0).toLocaleString("en-IN")} hint={`${t.units_reserved ?? 0} reserved for open orders`} />
            <Stat label="Retail value" value={rupees(t.retail_value_paise)} hint="On-hand × selling price" />
            <Stat label="Out / low / expired" value={`${t.out_of_stock ?? 0} / ${t.low_stock ?? 0} / ${t.expired ?? 0}`} hint="SKUs" />
          </div>
        )
      )}
    </>
  );
}

function AdjustModal({ initial, onClose, onDone }: { initial: PickedVariant | null; onClose: () => void; onDone: (v: PickedVariant) => void }) {
  const toast = useToast();
  const [variant, setVariant] = useState<PickedVariant | null>(initial);
  const [reason, setReason] = useState("receive");
  const [dir, setDir] = useState<"in" | "out">("in");
  const [qty, setQty] = useState("");
  const [note, setNote] = useState("");
  const [batchNo, setBatchNo] = useState("");
  const [expiry, setExpiry] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [batches, setBatches] = useState<any[]>([]);

  const r = REASONS.find((x) => x.value === reason)!;
  const effectiveDir = r.dir === "both" ? dir : r.dir;
  const n = Math.round(Number(qty));
  const delta = effectiveDir === "in" ? n : -n;
  const noteRequired = !["receive", "return"].includes(reason);

  useEffect(() => {
    if (!variant) return;
    adminApi.op<any[]>("list_batches", { variant_id: variant.variant_id }).then(setBatches).catch(() => setBatches([]));
  }, [variant]);

  const after = variant ? variant.stock_on_hand + (Number.isFinite(delta) ? delta : 0) : 0;
  const problem = !variant
    ? "Choose a product"
    : !(n > 0)
      ? "Enter a quantity"
      : after < 0
        ? "Stock cannot go below zero"
        : after < variant.stock_reserved
          ? `Cannot go below ${variant.stock_reserved} reserved for open orders`
          : noteRequired && note.trim().length < 3
            ? "Add a short note"
            : expiry && !/^\d{4}-\d{2}-\d{2}$/.test(expiry)
              ? "Invalid expiry date"
              : null;

  const submit = async () => {
    if (problem || !variant) return;
    setBusy(true);
    setError(null);
    try {
      const res = await adminApi.op<any>("adjust_inventory", {
        variant_id: variant.variant_id,
        delta,
        reason,
        note: note.trim() || undefined,
        batch: batchNo.trim() ? { batch_no: batchNo.trim(), expiry_date: expiry || null } : undefined,
      });
      toast.success(`${variant.sku}: ${delta > 0 ? "+" : ""}${delta} → ${res.stock_on_hand} on hand`);
      onDone({ ...variant, stock_on_hand: res.stock_on_hand, stock_reserved: res.stock_reserved, available: res.available, expiry_date: res.expiry_date });
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      wide
      title="Adjust stock"
      footer={
        <>
          <button className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn-primary" onClick={submit} disabled={busy || !!problem}>{busy ? "Saving…" : "Save adjustment"}</button>
        </>
      }
    >
      <div className="space-y-4">
        {variant ? (
          <div className="flex items-center justify-between gap-3 rounded-[14px] bg-mist px-[18px] py-3.5">
            <div>
              <div className="font-semibold">{variant.product_name}, {variant.title}</div>
              <div className={S}>{variant.sku}: {variant.stock_on_hand} on hand, {variant.stock_reserved} reserved, {variant.available} available</div>
            </div>
            {!initial && <button className="btn-secondary" onClick={() => setVariant(null)}>Change</button>}
          </div>
        ) : (
          <VariantPicker autoFocus onPick={setVariant} />
        )}

        <fieldset>
          <legend className="label">What happened?</legend>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {REASONS.map((x) => (
              <label key={x.value} className="flex cursor-pointer items-start gap-3 rounded-xl border-2 px-3.5 py-3" style={{ borderColor: reason === x.value ? "#1F4D3A" : "#DFE3DF", background: reason === x.value ? "#DCEBE2" : "#FFFFFF" }}>
                <input type="radio" name="reason" className="mt-0.5 h-5 w-5 shrink-0" checked={reason === x.value} onChange={() => setReason(x.value)} />
                <span>
                  <strong className="block leading-[1.3] font-semibold">{x.label}</strong>
                  <span className={S}>{x.hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="grid gap-3 sm:grid-cols-3">
          {r.dir === "both" && (
            <Field label="Direction">
              {(id) => (
                <select id={id} className="input" value={dir} onChange={(e) => setDir(e.target.value as any)}>
                  <option value="in">Add stock (+)</option>
                  <option value="out">Remove stock (−)</option>
                </select>
              )}
            </Field>
          )}
          <Field label={effectiveDir === "in" ? "Quantity to add" : "Quantity to remove"}>
            {(id) => <input id={id} className="input" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ""))} />}
          </Field>
          {variant && n > 0 && (
            <div className="flex items-end pb-2">
              <span>
                On hand: {variant.stock_on_hand} → <strong className={after < variant.stock_reserved ? "text-red-deep" : ""}>{after}</strong>
              </span>
            </div>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          {effectiveDir === "in" ? (
            <>
              <Field label={`Batch / lot number${reason === "receive" ? " (recommended)" : " (optional)"}`}>
                {(id) => <input id={id} className="input font-mono" maxLength={64} value={batchNo} onChange={(e) => setBatchNo(e.target.value)} />}
              </Field>
              <Field label="Expiry date" hint={batchNo ? undefined : "Needs a batch number"}>
                {(id) => <input id={id} className="input" type="date" disabled={!batchNo.trim()} value={expiry} onChange={(e) => setExpiry(e.target.value)} />}
              </Field>
            </>
          ) : (
            batches.some((b) => b.quantity > 0) && (
              <Field label="From batch (optional)" className="sm:col-span-2" hint="Reduces that batch's remaining quantity so expiry tracking stays correct.">
                {(id) => (
                  <select id={id} className="input" value={batchNo} onChange={(e) => setBatchNo(e.target.value)}>
                    <option value="">— Not batch-tracked —</option>
                    {batches.filter((b) => b.quantity > 0).map((b) => (
                      <option key={b.id} value={b.batch_no}>{b.batch_no} · {b.quantity} left{b.expiry_date ? ` · exp ${b.expiry_date}` : ""}</option>
                    ))}
                  </select>
                )}
              </Field>
            )
          )}
          <Field label={noteRequired ? "Note (required)" : "Note (optional)"} className="sm:col-span-2">
            {(id) => <input id={id} className="input" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder={reason === "receive" ? "e.g. Invoice #INV-2231 from distributor" : "Why the change?"} />}
          </Field>
        </div>
        {problem && variant && qty && <p className="font-semibold text-red-deep">{problem}</p>}
        {error && <Notice tone="danger">{error}</Notice>}
      </div>
    </Modal>
  );
}
