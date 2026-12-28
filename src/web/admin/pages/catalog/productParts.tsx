/**
 * Cards for the product page in the design's language: pack sizes and stock, photos, batches, refill
 * reminders. Photos, sizes and reminders hold their changes for the page's single Save (ProductEditor);
 * only stock adjustments, which need a reason, save on their own.
 */
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { adminApi } from "../../../lib/api";
import { rupees } from "../../../lib/format";
import { useSession } from "../../session";
import { Field, Modal, MoneyInput, Notice, useAsync } from "../../ui";
import { Checkbox, describeError, isDirty, todayIst, useRun } from "../_ops/common";
import { compressImage } from "./imageCompress";
import { CARD, F, FI, H2, ROW, S, TABLE, TD, TH, TR, TRH } from "./look";

export type Product = Record<string, any>;

// ── Variants ──
export interface VariantDraft {
  sku: string;
  title: string;
  barcode: string;
  weight_grams: string;
  pack_size: string;
  mrp_paise: number | null;
  price_paise: number | null;
  low_stock_threshold: string;
  sort_order: string;
  is_active: boolean;
  stock_on_hand: string; // create only
}

export const EMPTY_VARIANT: VariantDraft = { sku: "", title: "", barcode: "", weight_grams: "", pack_size: "", mrp_paise: null, price_paise: null, low_stock_threshold: "5", sort_order: "0", is_active: true, stock_on_hand: "" };

export function variantErrors(v: VariantDraft): string[] {
  const e: string[] = [];
  if (!v.sku.trim()) e.push("SKU is required");
  else if (!/^[A-Za-z0-9._-]+$/.test(v.sku.trim())) e.push("SKU may contain letters, digits, . _ -");
  if (!v.title.trim()) e.push("Pack/size label is required");
  if (v.mrp_paise == null) e.push("MRP is required");
  if (v.price_paise == null) e.push("Price is required");
  if (v.mrp_paise != null && v.price_paise != null && v.price_paise > v.mrp_paise) e.push("Price cannot exceed MRP (legal maximum)");
  return e;
}

const intOrNull = (s: string) => (s.trim() === "" ? null : Math.max(0, Math.round(Number(s)) || 0));

/** Payload for VariantInput (create) — stock only on create. */
export function variantPayload(v: VariantDraft, mode: "create" | "update") {
  const out: Record<string, unknown> = {
    sku: v.sku.trim(),
    title: v.title.trim(),
    barcode: v.barcode.trim() || null,
    weight_grams: intOrNull(v.weight_grams),
    pack_size: v.pack_size.trim() ? Math.max(1, intOrNull(v.pack_size) ?? 1) : null,
    mrp_paise: v.mrp_paise,
    price_paise: v.price_paise,
    low_stock_threshold: intOrNull(v.low_stock_threshold) ?? 5,
    sort_order: Number(v.sort_order) || 0,
    is_active: v.is_active,
  };
  if (mode === "create" && intOrNull(v.stock_on_hand)) out.stock_on_hand = intOrNull(v.stock_on_hand);
  return out;
}

export function toDraft(v: any): VariantDraft {
  return {
    sku: v.sku ?? "",
    title: v.title ?? "",
    barcode: v.barcode ?? "",
    weight_grams: v.weight_grams != null ? String(v.weight_grams) : "",
    pack_size: v.pack_size != null ? String(v.pack_size) : "",
    mrp_paise: v.mrp_paise ?? null,
    price_paise: v.price_paise ?? null,
    low_stock_threshold: String(v.low_stock_threshold ?? 5),
    sort_order: String(v.sort_order ?? 0),
    is_active: !!v.is_active,
    stock_on_hand: "",
  };
}

export function VariantFields({ value, onChange, mode }: { value: VariantDraft; onChange: (v: VariantDraft) => void; mode: "create" | "update" }) {
  const set = (k: keyof VariantDraft) => (e: React.ChangeEvent<HTMLInputElement>) => onChange({ ...value, [k]: e.target.value });
  const pct = value.mrp_paise && value.price_paise != null && value.price_paise < value.mrp_paise ? Math.round(((value.mrp_paise - value.price_paise) / value.mrp_paise) * 100) : 0;
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-3.5">
      <Field label="SKU" hint="Unique stock code, e.g. PED-AD-3000">{(id) => <input id={id} className="input font-mono uppercase" maxLength={64} value={value.sku} onChange={set("sku")} />}</Field>
      <Field label="Pack / size label" hint='Shown to customers, e.g. "3 kg", "Pack of 6"'>{(id) => <input id={id} className="input" maxLength={80} value={value.title} onChange={set("title")} />}</Field>
      <Field label="MRP (incl. GST)">{(id) => <MoneyInput id={id} value={value.mrp_paise} onChange={(p) => onChange({ ...value, mrp_paise: p })} />}</Field>
      <Field label="Selling price (incl. GST)" hint={pct ? `${pct}% off MRP` : undefined} error={value.mrp_paise != null && value.price_paise != null && value.price_paise > value.mrp_paise ? "Cannot exceed MRP" : null}>
        {(id) => <MoneyInput id={id} value={value.price_paise} onChange={(p) => onChange({ ...value, price_paise: p })} />}
      </Field>
      {mode === "create" && (
        <Field label="Opening stock" hint="Recorded as a ‘receive’ movement. Later changes go through stock adjustments.">{(id) => <input id={id} className="input" inputMode="numeric" value={value.stock_on_hand} onChange={set("stock_on_hand")} />}</Field>
      )}
      <Field label="Alert at" hint="Warn when available stock falls to this number">{(id) => <input id={id} className="input" inputMode="numeric" value={value.low_stock_threshold} onChange={set("low_stock_threshold")} />}</Field>
      <Field label="Weight (grams)">{(id) => <input id={id} className="input" inputMode="numeric" value={value.weight_grams} onChange={set("weight_grams")} />}</Field>
      <Field label="Units per pack">{(id) => <input id={id} className="input" inputMode="numeric" value={value.pack_size} onChange={set("pack_size")} />}</Field>
      <Field label="Barcode / EAN (optional)">{(id) => <input id={id} className="input" maxLength={64} value={value.barcode} onChange={set("barcode")} />}</Field>
      <Field label="Display order">{(id) => <input id={id} className="input" inputMode="numeric" value={value.sort_order} onChange={set("sort_order")} />}</Field>
      {mode === "update" && (
        <div className="flex items-end pb-2">
          <Checkbox checked={value.is_active} onChange={(b) => onChange({ ...value, is_active: b })} label="Active (sellable)" />
        </div>
      )}
    </div>
  );
}

const STOCK_REASONS: { value: string; label: string; dir: "in" | "out" | "both" }[] = [
  { value: "receive", label: "New delivery received", dir: "in" },
  { value: "return", label: "Customer return (sellable)", dir: "in" },
  { value: "damage", label: "Damaged", dir: "out" },
  { value: "expiry", label: "Expired", dir: "out" },
  { value: "correction", label: "Stock count correction", dir: "both" },
  { value: "adjustment", label: "Other adjustment", dir: "both" },
];

/** "Pack sizes and stock": the sizes table and the size form. Edits wait for the page's Save; stock adjustments save at once. */
export function VariantsPanel({
  product,
  edits,
  added,
  writable,
  onEdit,
  onAdded,
  onStockChanged,
}: {
  product: Product;
  /** Unsaved changes to existing sizes, by variant id. */
  edits: Record<number, VariantDraft>;
  /** New sizes, created when the page is saved. */
  added: VariantDraft[];
  writable: boolean;
  /** null = put the size back as it is saved. */
  onEdit: (id: number, draft: VariantDraft | null) => void;
  onAdded: (list: VariantDraft[]) => void;
  onStockChanged: () => void;
}) {
  const { can } = useSession();
  const canStock = can("inventory:write");
  const [edit, setEdit] = useState<{ id: number | null; index: number | null; start: VariantDraft; draft: VariantDraft } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const variants = (product.variants ?? []) as any[];

  const open = (id: number | null, index: number | null, draft: VariantDraft) => {
    setError(null);
    setEdit({ id, index, start: draft, draft });
  };
  const apply = () => {
    if (!edit) return;
    const errs = variantErrors(edit.draft);
    const sku = edit.draft.sku.trim().toLowerCase();
    const clash = [
      ...variants.filter((v) => v.id !== edit.id).map((v) => (edits[v.id]?.sku ?? v.sku) as string),
      ...added.filter((_, j) => j !== edit.index).map((d) => d.sku),
    ].some((s) => s.trim().toLowerCase() === sku);
    if (sku && clash) errs.push("Another size on this product already uses this SKU");
    if (errs.length) {
      setError(errs.join(" • "));
      return;
    }
    if (edit.id != null) onEdit(edit.id, edit.draft);
    else if (edit.index != null) onAdded(added.map((d, j) => (j === edit.index ? edit.draft : d)));
    else onAdded([...added, edit.draft]);
    setEdit(null);
  };
  const editing = edit?.id != null ? variants.find((v) => v.id === edit.id) : null;
  const adding = !!edit && edit.id == null && edit.index == null;
  const LINK = "min-h-11 px-1 font-semibold text-green underline underline-offset-4";

  return (
    <section className={CARD}>
      <div className={ROW}>
        <h2 className={H2}>Pack sizes and stock</h2>
        {writable && (
          <button type="button" className="btn-secondary" onClick={() => open(null, null, { ...EMPTY_VARIANT })}>Add a size</button>
        )}
      </div>
      {variants.length === 0 && added.length === 0 ? (
        <Notice tone="warn">No pack sizes yet. Add at least one size with a price before publishing.</Notice>
      ) : (
        <div className="relative overflow-x-auto">
          <table className={`${TABLE} min-w-[660px]`}>
            <thead>
              <tr>
                <th scope="col" className={TH} style={{ width: "15%" }}>Size</th>
                <th scope="col" className={TH} style={{ width: "25%" }}>SKU</th>
                <th scope="col" className={TH} style={{ width: "13%" }}>MRP</th>
                <th scope="col" className={TH} style={{ width: "13%" }}>Price</th>
                <th scope="col" className={TH} style={{ width: "14%" }}>Available</th>
                <th scope="col" className={TH} style={{ width: "10%" }}>Alert at</th>
                <th scope="col" className={TH}><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {variants.map((v) => {
                const changed = edits[v.id];
                const d = changed ?? toDraft(v);
                const out = v.available <= 0;
                const low = !out && v.available <= v.low_stock_threshold;
                return (
                  <tr key={v.id} className={`${TR} ${d.is_active ? "" : "text-muted"}`}>
                    <th scope="row" className={TRH}>
                      {d.title}
                      {!d.is_active && <span className="badge ml-1.5 bg-line font-semibold text-ink">Off</span>}
                      {changed && <span className="badge ml-1.5 bg-peach font-semibold text-ink">Changed, not saved</span>}
                    </th>
                    <td className={`${TD} break-all`}>{d.sku}{d.barcode ? <span className={`${S} block`}>{d.barcode}</span> : null}</td>
                    <td className={`${TD} tabular-nums`}>{rupees(d.mrp_paise ?? 0)}</td>
                    <td className={`${TD} tabular-nums`}>{rupees(d.price_paise ?? 0)}</td>
                    <td className={`${TD} tabular-nums ${out || low ? "font-semibold text-red-deep" : ""}`}>
                      {out ? "0, out" : low ? `${v.available}, low` : v.available}
                      {v.stock_reserved ? <span className={`${S} block font-normal`}>{v.stock_reserved} reserved</span> : null}
                    </td>
                    <td className={`${TD} tabular-nums`}>{d.low_stock_threshold}</td>
                    <td className={`${TD} text-right whitespace-nowrap`}>
                      {writable && (
                        <button type="button" className={LINK} onClick={() => open(v.id, null, d)} aria-label={`Edit ${d.title}`}>
                          Edit
                        </button>
                      )}
                      {writable && changed && (
                        <button type="button" className={`ml-2 ${LINK}`} onClick={() => onEdit(v.id, null)} aria-label={`Undo changes to ${v.title}`}>
                          Undo
                        </button>
                      )}
                      <Link to={`/admin/inventory?tab=movements&variant=${v.id}`} className="ml-2 inline-flex min-h-11 items-center px-1 font-semibold text-green underline underline-offset-4" aria-label={`Stock history for ${v.title}`}>
                        History
                      </Link>
                    </td>
                  </tr>
                );
              })}
              {added.map((d, i) => (
                <tr key={`new-${i}`} className={TR}>
                  <th scope="row" className={TRH}>
                    {d.title}
                    <span className="badge ml-1.5 bg-peach font-semibold text-ink">New, not saved</span>
                  </th>
                  <td className={`${TD} break-all`}>{d.sku}</td>
                  <td className={`${TD} tabular-nums`}>{rupees(d.mrp_paise ?? 0)}</td>
                  <td className={`${TD} tabular-nums`}>{rupees(d.price_paise ?? 0)}</td>
                  <td className={`${TD} tabular-nums`}>{d.stock_on_hand.trim() ? `${d.stock_on_hand} to start` : "0"}</td>
                  <td className={`${TD} tabular-nums`}>{d.low_stock_threshold}</td>
                  <td className={`${TD} text-right whitespace-nowrap`}>
                    <button type="button" className={LINK} onClick={() => open(null, i, d)} aria-label={`Edit new size ${d.title}`}>Edit</button>
                    <button type="button" className={`ml-2 ${LINK} text-red-deep`} onClick={() => onAdded(added.filter((_, j) => j !== i))} aria-label={`Remove new size ${d.title}`}>
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {canStock && variants.length > 0 ? <StockStrip variants={variants} onDone={onStockChanged} /> : (
        <p className={S}>Stock changes only through stock adjustments, so every change keeps a movement history.</p>
      )}
      <Modal
        open={!!edit}
        onClose={() => setEdit(null)}
        wide
        title={adding ? "Add a size" : editing ? `Edit ${editing.title}` : "Edit new size"}
        footer={
          <>
            <button className="btn-secondary" onClick={() => setEdit(null)}>Cancel</button>
            <button className="btn-primary" disabled={!edit || !isDirty(edit.start, edit.draft)} onClick={apply}>{adding ? "Add size" : "Done"}</button>
          </>
        }
      >
        {edit && <VariantFields value={edit.draft} onChange={(d) => setEdit({ ...edit, draft: d })} mode={edit.id == null ? "create" : "update"} />}
        <p className={`${S} mt-3`}>Nothing is saved until you save the product.</p>
        {error && <p className="mt-3 font-semibold text-red-text" role="alert">{error}</p>}
      </Modal>
    </section>
  );
}

/** The design's mist strip: pick a size, change by ±n, give a reason. Batches can be recorded on deliveries. */
function StockStrip({ variants, onDone }: { variants: any[]; onDone: () => void }) {
  const [variantId, setVariantId] = useState<number>(() => (variants.find((v) => v.is_active) ?? variants[0]).id);
  const [change, setChange] = useState("");
  const [reason, setReason] = useState("receive");
  const [note, setNote] = useState("");
  const [batchNo, setBatchNo] = useState("");
  const [expiry, setExpiry] = useState("");
  const [withBatch, setWithBatch] = useState(false);
  const { busy, run } = useRun();
  const v = variants.find((x) => x.id === variantId) ?? variants[0];
  const r = STOCK_REASONS.find((x) => x.value === reason)!;
  const raw = change.replace(/\s/g, "");
  const n = /^[+-]?\d+$/.test(raw) ? Number(raw) : NaN;
  const delta = r.dir === "in" ? Math.abs(n) : r.dir === "out" ? -Math.abs(n) : n;
  const after = v.stock_on_hand + (Number.isFinite(delta) ? delta : 0);
  const noteRequired = !["receive", "return"].includes(reason);
  const problem = !Number.isFinite(delta) || delta === 0
    ? null
    : r.dir === "both" && !/^[+-]/.test(raw)
      ? "Start with + to add or − to remove"
      : after < 0
        ? "Stock can’t go below zero"
        : after < v.stock_reserved
          ? `Can’t go below the ${v.stock_reserved} reserved for open orders`
          : noteRequired && note.trim().length < 3
            ? "Add a short note"
            : null;
  const ready = Number.isFinite(delta) && delta !== 0 && !problem;

  return (
    <form
      className="flex flex-col gap-3 rounded-[14px] bg-mist px-[18px] py-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!ready) return;
        const res = await run(
          () => adminApi.op<any>("adjust_inventory", { variant_id: v.id, delta, reason, note: note.trim() || undefined, batch: delta > 0 && withBatch && batchNo.trim() ? { batch_no: batchNo.trim(), expiry_date: expiry || null } : undefined }),
          (x: any) => `${v.title}: ${delta > 0 ? "+" : ""}${delta}, now ${x.stock_on_hand} on hand`,
        );
        if (res) {
          setChange("");
          setNote("");
          setBatchNo("");
          setExpiry("");
          setWithBatch(false);
          onDone();
        }
      }}
    >
      <div className="flex flex-wrap items-end gap-3">
        <label className={`${F} flex-[1_1_110px]`}>
          Size
          <select className={FI} value={variantId} onChange={(e) => setVariantId(Number(e.target.value))}>
            {variants.map((x) => <option key={x.id} value={x.id}>{x.title}{x.is_active ? "" : " (off)"}</option>)}
          </select>
        </label>
        <label className={`${F} flex-[1_1_100px]`}>
          Change by
          <input className={FI} inputMode="numeric" value={change} placeholder={r.dir === "out" ? "−3" : "+12"} onChange={(e) => setChange(e.target.value.replace(/[^\d+\-\s−]/g, "").replace("−", "-"))} />
        </label>
        <label className={`${F} flex-[2_1_180px]`}>
          Reason
          <select className={FI} value={reason} onChange={(e) => setReason(e.target.value)}>
            {STOCK_REASONS.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
          </select>
        </label>
        <button className="btn-primary" disabled={busy || !ready}>{busy ? "Saving…" : "Adjust stock"}</button>
      </div>
      {(noteRequired || withBatch) && (
        <div className="flex flex-wrap items-end gap-3">
          {withBatch && (
            <>
              <label className={`${F} flex-[1_1_140px]`}>
                Batch
                <input className={`${FI} font-mono`} maxLength={64} value={batchNo} onChange={(e) => setBatchNo(e.target.value)} />
              </label>
              <label className={`${F} flex-[1_1_140px]`}>
                Best before
                <input className={FI} type="date" disabled={!batchNo.trim()} value={expiry} onChange={(e) => setExpiry(e.target.value)} />
              </label>
            </>
          )}
          <label className={`${F} flex-[2_1_200px]`}>
            {noteRequired ? "Note" : "Note (optional)"}
            <input className={FI} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder={reason === "receive" ? "e.g. supplier invoice number" : "Why the change?"} />
          </label>
        </div>
      )}
      {r.dir === "in" && !withBatch && (
        <button type="button" className="-my-2 min-h-11 self-start font-semibold text-green underline underline-offset-4" onClick={() => setWithBatch(true)}>Add a batch, best-before date or note</button>
      )}
      {(problem || (Number.isFinite(delta) && delta !== 0)) && (
        <span className={problem ? "font-semibold text-red-deep" : S} aria-live="polite">
          {problem ?? `${v.title}: ${v.stock_on_hand} on hand now, ${after} after this change.`}
        </span>
      )}
    </form>
  );
}

/** Batches with units left, across the product's sizes (shown only when some exist). */
export function BatchesCard({ product, rev }: { product: Product; rev: string }) {
  const variants = (product.variants ?? []) as any[];
  const res = useAsync(
    () => Promise.all(variants.map((v) => adminApi.op<any[]>("list_batches", { variant_id: v.id }).then((bs) => (bs ?? []).map((b) => ({ ...b, size: v.title }))).catch(() => []))).then((x) => x.flat()),
    [product.id, rev],
  );
  const rows = (res.data ?? []).filter((b: any) => b.quantity > 0).sort((a: any, b: any) => String(a.expiry_date ?? "9999").localeCompare(String(b.expiry_date ?? "9999")));
  if (!rows.length) return null;
  const today = todayIst();
  return (
    <section className={CARD}>
      <h2 className={H2}>Batches</h2>
      <div className="relative overflow-x-auto">
        <table className={TABLE}>
          <thead>
            <tr>
              <th scope="col" className={TH} style={{ width: "30%" }}>Batch</th>
              <th scope="col" className={TH} style={{ width: "20%" }}>Size</th>
              <th scope="col" className={TH} style={{ width: "28%" }}>Best before</th>
              <th scope="col" className={TH} style={{ width: "22%" }}>Units</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((b: any) => (
              <tr key={b.id} className={TR}>
                <th scope="row" className={`${TRH} break-all`}>{b.batch_no}</th>
                <td className={TD}>{b.size}</td>
                <td className={`${TD} ${b.expiry_date && b.expiry_date < today ? "font-semibold text-red-deep" : ""}`}>
                  {b.expiry_date ? new Date(`${b.expiry_date}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "Not recorded"}
                  {b.expiry_date && b.expiry_date < today ? ", expired" : ""}
                </td>
                <td className={`${TD} tabular-nums`}>{b.quantity}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ── Images ──
/** A photo picked on this page, compressed in the browser and uploaded when the page is saved. */
export interface PendingPhoto {
  key: string;
  file: Blob;
  url: string; // object URL for the preview
  name: string;
  /** Alt text typed before saving; empty = the product name. */
  alt?: string;
}

/** One photo's alt text box, under the photo. */
function AltInput({ value, placeholder, label, disabled, changed, onChange }: { value: string; placeholder: string; label: string; disabled?: boolean; changed?: boolean; onChange: (v: string) => void }) {
  return (
    <input
      className={`input min-h-10 py-1.5 text-[14px] ${changed ? "border-green" : ""}`}
      aria-label={label}
      title={label}
      placeholder={placeholder ? `Alt text: ${placeholder}` : "Alt text"}
      maxLength={200}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/** Photos: adding or removing one, or changing its alt text, waits for the page's Save (nothing is uploaded or deleted before). */
export function ImagesPanel({
  images,
  removed,
  added,
  alts,
  uploading,
  writable,
  productName,
  onAdd,
  onToggleRemove,
  onDiscard,
  onAlt,
  onAddedAlt,
}: {
  images: any[];
  removed: number[];
  added: PendingPhoto[];
  /** Unsaved alt text of saved photos, by photo id. */
  alts: Record<number, string>;
  /** While the page saves its photos: "Uploading 2 of 5…". */
  uploading?: string | null;
  writable: boolean;
  productName: string;
  onAdd: (photos: PendingPhoto[]) => void;
  onToggleRemove: (id: number) => void;
  onDiscard: (key: string) => void;
  onAlt: (id: number, alt: string) => void;
  onAddedAlt: (key: string, alt: string) => void;
}) {
  const [progress, setProgress] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();

  const pick = async (files: FileList | null) => {
    if (!files?.length) return;
    const list = [...files];
    const errs: string[] = [];
    const out: PendingPhoto[] = [];
    for (const [i, f] of list.entries()) {
      try {
        setProgress(`Preparing ${i + 1} of ${list.length}…`);
        const small = await compressImage(f);
        out.push({ key: `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 8)}`, file: small, url: URL.createObjectURL(small), name: f.name });
      } catch (e) {
        errs.push(`${f.name}: ${describeError(e)}`);
      }
    }
    setProgress(null);
    setErrors(errs);
    if (inputRef.current) inputRef.current.value = "";
    if (out.length) onAdd(out);
  };
  const kept = images.filter((im) => !removed.includes(im.id));
  const mainKey = kept[0] ? `s${kept[0].id}` : added[0] ? `n${added[0].key}` : null;
  const TAG = "badge absolute bottom-2 left-2 bg-white font-semibold";
  const CORNER = "absolute top-1 right-1 min-h-9 rounded-[10px] bg-white/95 px-2.5 text-[15px] font-semibold";

  return (
    <section className={CARD}>
      <div className={ROW}>
        <h2 className={H2}>Photos</h2>
        <span className={S}>The first photo shows in listings</span>
      </div>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(130px,100%),1fr))] gap-3">
        {images.map((img, i) => {
          const gone = removed.includes(img.id);
          const main = mainKey === `s${img.id}`;
          const alt = alts[img.id] ?? img.alt ?? "";
          return (
            <li key={img.id} className="flex flex-col gap-1.5">
              <div className={`relative aspect-square overflow-hidden rounded-[14px] ${main ? "bg-pink" : "bg-mist"}`}>
                <img src={img.url} alt={alt || productName} className={`h-full w-full object-contain ${gone ? "opacity-25" : ""}`} loading="lazy" />
                {main && <span className="badge absolute top-2 left-2 bg-white text-ink">Main</span>}
                {gone && <span className={`${TAG} text-red-deep`}>Removed when you save</span>}
                {writable && (
                  <button type="button" className={`${CORNER} ${gone ? "text-green" : "text-red-deep"}`} onClick={() => onToggleRemove(img.id)} aria-label={gone ? `Keep photo ${i + 1}` : `Remove photo ${i + 1}`}>
                    {gone ? "Undo" : "Remove"}
                  </button>
                )}
              </div>
              {!gone && (
                <AltInput value={alt} placeholder={productName} disabled={!writable} label={`Alt text for photo ${i + 1}`} changed={img.id in alts} onChange={(v) => onAlt(img.id, v)} />
              )}
            </li>
          );
        })}
        {added.map((ph, i) => (
          <li key={ph.key} className="flex flex-col gap-1.5">
            <div className={`relative aspect-square overflow-hidden rounded-[14px] outline-2 outline-offset-[-2px] outline-green outline-dashed ${mainKey === `n${ph.key}` ? "bg-pink" : "bg-mist"}`}>
              <img src={ph.url} alt={ph.alt || productName} className="h-full w-full object-contain" />
              {mainKey === `n${ph.key}` && <span className="badge absolute top-2 left-2 bg-white text-ink">Main</span>}
              <span className={`${TAG} text-green`}>{uploading ? "Uploading…" : "New, not saved"}</span>
              {!uploading && (
                <button type="button" className={`${CORNER} text-red-deep`} onClick={() => onDiscard(ph.key)} aria-label={`Remove new photo ${ph.name}`}>
                  Remove
                </button>
              )}
            </div>
            <AltInput value={ph.alt ?? ""} placeholder={productName} label={`Alt text for new photo ${i + 1}`} onChange={(v) => onAddedAlt(ph.key, v)} />
          </li>
        ))}
        <li>
          {writable ? (
            <label
              htmlFor={inputId}
              className={`flex aspect-square cursor-pointer items-center justify-center rounded-[14px] border-2 border-dashed border-faint p-3 text-center font-semibold text-green hover:bg-mist focus-within:outline-2 focus-within:outline-green ${progress ? "cursor-wait" : ""}`}
            >
              {progress ?? "Add photos"}
              <input ref={inputRef} id={inputId} type="file" accept="image/jpeg,image/png,image/webp,image/avif" multiple className="sr-only" disabled={!!progress} onChange={(e) => pick(e.target.files)} />
            </label>
          ) : (
            <div className="flex aspect-square items-center justify-center rounded-[14px] border-2 border-dashed border-line p-3 text-center text-[15px] text-muted">Your role can’t change photos</div>
          )}
        </li>
      </ul>
      {uploading && (
        <p className="font-semibold text-green" role="status">
          {uploading}
        </p>
      )}
      {writable && (
        <p className={S}>
          JPEG, PNG or WebP. Photos are resized to 1600 px in your browser and uploaded only when you save the product. Until there is a photo, the store shows the pack artwork.
          Alt text describes the photo for people who can’t see it and for search engines; left empty, the product name is used.
        </p>
      )}
      {errors.length > 0 && (
        <ul className="list-disc pl-5 font-semibold text-red-text" role="alert">
          {errors.map((e) => <li key={e}>{e}</li>)}
        </ul>
      )}
    </section>
  );
}

function dayMonth(offset: number) {
  return new Date(`${todayIst()}T00:00:00Z`).getTime() + offset * 86400000;
}
const fmtDay = (t: number) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

export interface RuleForm {
  is_enabled: boolean;
  duration_days: string;
  lead_days: string;
  repeat_allowed: boolean;
  template_name: string;
}

export function fromRule(r: any): RuleForm {
  return { is_enabled: r ? !!r.is_enabled : false, duration_days: r ? String(r.duration_days) : "30", lead_days: r ? String(r.lead_days) : "3", repeat_allowed: r ? !!r.repeat_allowed : false, template_name: (r?.template_name as string | null) ?? "" };
}

/** The saved rule for a scope: "product" (all sizes) or a variant id. */
export function ruleFor(rules: any[], scope: string) {
  return rules.find((r) => (scope === "product" ? r.variant_id == null : String(r.variant_id) === scope));
}

export function ruleProblem(f: RuleForm): string | null {
  const dur = Number(f.duration_days);
  const lead = Number(f.lead_days);
  return !(dur >= 1 && dur <= 365) ? "Pack lasts must be 1 to 365 days" : !(lead >= 0 && lead <= 30) ? "Remind before must be 0 to 30 days" : lead >= dur ? "Remind before must be less than how long the pack lasts" : null;
}

/** Refill reminders for this product or one size. Changes wait for the page's Save. */
export function ReminderRulesPanel({ product, edits, writable, onChange }: { product: Product; edits: Record<string, RuleForm>; writable: boolean; onChange: (scope: string, form: RuleForm) => void }) {
  const { can } = useSession();
  const rules = (product.reminder_rules ?? []) as any[];
  const variants = (product.variants ?? []) as any[];
  const [scope, setScope] = useState<string>("product");
  const current = ruleFor(rules, scope);
  const form = edits[scope] ?? fromRule(current);
  const setForm = (f: RuleForm) => onChange(scope, f);
  const regulated = product.medicine_class !== "ordinary";
  const [templates, setTemplates] = useState<{ name: string; language: string; status: string }[]>([]);
  useEffect(() => {
    if (!can("messages:read")) return;
    adminApi
      .op<any[]>("list_templates", {})
      .then((t) => setTemplates((t ?? []).filter((x) => x.purpose === "reminder" && x.status === "approved")))
      .catch(() => setTemplates([]));
  }, [can]);

  const dur = Number(form.duration_days);
  const lead = Number(form.lead_days);
  const invalid = ruleProblem(form);
  const on = form.is_enabled;
  const saved = current ? !!current.is_enabled : null;
  const scopeName = (s: string) => (s === "product" ? "All pack sizes" : (variants.find((v) => String(v.id) === s)?.title ?? `Size #${s}`));
  const otherEdits = Object.keys(edits).filter((s) => s !== scope);

  return (
    <section className={`${CARD} ${on ? "bg-pink" : ""}`}>
      <div className="flex flex-col gap-3.5">
        <div className="flex items-center justify-between gap-3.5">
          <h2 className={H2}>Refill reminders</h2>
          <label className="flex min-h-11 items-center gap-2.5 font-semibold">
            <input type="checkbox" className="h-5 w-5" checked={on} disabled={!writable} onChange={(e) => setForm({ ...form, is_enabled: e.target.checked })} />
            {on ? "On" : "Off"}
          </label>
        </div>
        {(variants.length > 1 || rules.some((r) => r.variant_id != null)) && (
          <label className={F}>
            Applies to
            <select className={FI} value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="product">All pack sizes{edits.product ? " (changed)" : ""}</option>
              {variants.map((v) => <option key={v.id} value={v.id}>{v.title}, {v.sku} (own rule){edits[String(v.id)] ? " (changed)" : ""}</option>)}
            </select>
          </label>
        )}
        {on && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <label className={F}>
                Pack lasts (days)
                <input className={FI} type="number" min={1} max={365} disabled={!writable} value={form.duration_days} onChange={(e) => setForm({ ...form, duration_days: e.target.value })} />
              </label>
              <label className={F}>
                Remind before (days)
                <input className={FI} type="number" min={0} max={30} disabled={!writable} value={form.lead_days} onChange={(e) => setForm({ ...form, lead_days: e.target.value })} />
              </label>
            </div>
            {!invalid ? (
              <div>
                <strong className="font-semibold">Delivered {fmtDay(dayMonth(0))}, reminder on {fmtDay(dayMonth(dur - lead))}.</strong>
                <br />
                Sent only to customers who turned on refill reminders.
              </div>
            ) : (
              <p className="font-semibold text-red-deep">{invalid}</p>
            )}
            <label className="flex min-h-11 items-center gap-2.5">
              <input type="checkbox" className="h-5 w-5" checked={form.repeat_allowed} disabled={!writable} onChange={(e) => setForm({ ...form, repeat_allowed: e.target.checked })} />
              Repeat if not reordered (max 3)
            </label>
            {can("messages:read") && (
              <label className={F}>
                WhatsApp template
                <select className={FI} value={form.template_name} disabled={!writable} onChange={(e) => setForm({ ...form, template_name: e.target.value })}>
                  <option value="">Store default</option>
                  {templates.map((t) => <option key={`${t.name}-${t.language}`} value={t.name}>{t.name} ({t.language})</option>)}
                  {form.template_name && !templates.some((t) => t.name === form.template_name) && <option value={form.template_name}>{form.template_name} (not approved)</option>}
                </select>
              </label>
            )}
          </>
        )}
        {regulated && <span>Medicine: reminders are kept for staff review only and are never sent on WhatsApp unless compliance clears it.</span>}
        <p className={on ? "m-0 text-ink-soft" : `m-0 ${S}`} aria-live="polite">
          {edits[scope] ? <strong className="font-semibold">Changed, not saved yet.</strong> : saved == null ? "Not set up yet." : saved ? "Saved as on." : "Saved as off."}
          {otherEdits.length > 0 && ` Also changed: ${otherEdits.map(scopeName).join(", ")}.`}
        </p>
      </div>
      {rules.length > 1 && (
        <ul className={`flex flex-col gap-1 border-t pt-3 ${on ? "border-pink-shadow" : "border-line"}`}>
          {rules.map((r) => {
            const v = variants.find((x) => x.id === r.variant_id);
            return (
              <li key={r.id} className="text-[15px]">
                <strong className="font-semibold">{r.variant_id == null ? "All pack sizes" : v ? v.title : `Size #${r.variant_id}`}</strong>: {r.is_enabled ? `lasts ${r.duration_days} days, reminder ${r.lead_days} days before${r.repeat_allowed ? ", repeats" : ""}` : "off"}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
