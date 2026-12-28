import { useState } from "react";
import { adminApi, storeApi } from "../../lib/api";
import { rupees } from "../../lib/format";
import { useSession } from "../session";
import { EmptyState, ErrorBanner, Field, Modal, MoneyInput, Notice, PageHeader, Spinner, StatusBadge, useAsync, usePaged } from "../ui";
import { Checkbox, describeError, isDirty } from "./_ops/common";

interface Zone {
  id: number;
  name: string;
  fee_paise: number;
  free_delivery_threshold_paise: number | null;
  min_order_paise: number;
  cod_available: number;
  estimated_window: string | null;
  delivery_notes: string | null;
  is_active: number;
  pincodes: string[];
}

interface Draft {
  id?: number;
  name: string;
  pincodes: string;
  fee_paise: number | null;
  free_delivery_threshold_paise: number | null;
  min_order_paise: number | null;
  cod_available: boolean;
  estimated_window: string;
  delivery_notes: string;
  is_active: boolean;
}

const EMPTY: Draft = { name: "", pincodes: "", fee_paise: 3000, free_delivery_threshold_paise: null, min_order_paise: 0, cod_available: true, estimated_window: "", delivery_notes: "", is_active: true };

/** A full 6-digit PIN code, or its first 1 to 5 digits (covers every PIN code that starts with them). */
const PIN_ENTRY = /^[1-9]\d{0,5}$/;
const ALL_INDIA = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

function parsePins(text: string) {
  const tokens = text.split(/[\s,;]+/).map((t) => t.replace(/[x*…]+$/i, "").trim()).filter(Boolean);
  const valid = [...new Set(tokens.filter((t) => PIN_ENTRY.test(t)))];
  const invalid = tokens.filter((t) => !PIN_ENTRY.test(t));
  return { valid, invalid };
}

/** "All of India", "12 PIN codes", "PIN codes starting 40, 41"… */
function coverage(pins: string[]) {
  const exact = pins.filter((p) => p.length === 6).length;
  const starts = pins.filter((p) => p.length < 6);
  if (ALL_INDIA.every((d) => starts.includes(d))) return "All of India (every PIN code)";
  const parts: string[] = [];
  if (starts.length) parts.push(`PIN codes starting ${starts.slice(0, 6).join(", ")}${starts.length > 6 ? "…" : ""}`);
  if (exact) parts.push(`${exact} PIN code${exact === 1 ? "" : "s"}`);
  return parts.join(" + ");
}

const showPin = (p: string) => (p.length < 6 ? `${p}…` : p);

export default function Delivery() {
  const { can } = useSession();
  const writable = can("delivery:write");
  const zones = useAsync(() => adminApi.op<Zone[]>("list_delivery_zones", {}), []);
  const settings = useAsync(() => adminApi.op<any>("get_store_settings", {}).catch(() => null), []);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [initial, setInitial] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [pinCheck, setPinCheck] = useState("");
  const [pinResult, setPinResult] = useState<any>(null);

  const open = (z?: Zone) => {
    setError(null);
    const next: Draft = z
      ? {
          id: z.id,
          name: z.name,
          pincodes: z.pincodes.join(", "),
          fee_paise: z.fee_paise,
          free_delivery_threshold_paise: z.free_delivery_threshold_paise,
          min_order_paise: z.min_order_paise,
          cod_available: !!z.cod_available,
          estimated_window: z.estimated_window ?? "",
          delivery_notes: z.delivery_notes ?? "",
          is_active: !!z.is_active,
        }
      : { ...EMPTY };
    setInitial(next);
    setDraft(next);
  };
  const dirty = !!draft && isDirty(initial, draft);

  const pins = draft ? parsePins(draft.pincodes) : { valid: [], invalid: [] };
  const save = async () => {
    if (!draft) return;
    const problems: string[] = [];
    if (draft.name.trim().length < 2) problems.push("Zone name is required");
    if (!pins.valid.length) problems.push("Add at least one PIN code");
    if (pins.invalid.length) problems.push(`Not valid PIN codes: ${pins.invalid.slice(0, 8).join(", ")}`);
    if (pins.valid.length > 500) problems.push("At most 500 entries per zone; use leading digits (like 40) to cover a whole area");
    if (draft.fee_paise == null) problems.push("Enter the delivery fee (₹0 for free)");
    if (problems.length) return setError(problems.join(" • "));
    setError(null);
    setSaving(true);
    try {
      await adminApi.op("update_delivery_zone", {
        id: draft.id,
        name: draft.name.trim(),
        pincodes: pins.valid,
        fee_paise: draft.fee_paise,
        free_delivery_threshold_paise: draft.free_delivery_threshold_paise,
        min_order_paise: draft.min_order_paise ?? 0,
        cod_available: draft.cod_available,
        estimated_window: draft.estimated_window.trim() || null,
        delivery_notes: draft.delivery_notes.trim() || null,
        is_active: draft.is_active,
      });
      setDraft(null);
      void zones.reload();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  };

  const list = zones.data ?? [];
  const paged = usePaged(list);
  const checkout = settings.data?.checkout;

  return (
    <div>
      <PageHeader
        title="Delivery zones"
        description="Which PIN codes you deliver to, at what fee, and whether cash on delivery is allowed."
        actions={writable && <button className="btn-primary" onClick={() => open()}>New zone</button>}
      />
      {checkout && (
        <Notice tone="info">
          Store-wide: cash on delivery is <strong>{checkout.cod_enabled ? "on" : "off"}</strong>, store pickup is <strong>{checkout.pickup_enabled ? "on" : "off"}</strong>
          {checkout.pickup_enabled && checkout.pickup_address ? ` (${checkout.pickup_address})` : ""}. Change these in Settings → Checkout.
        </Notice>
      )}

      <div className="card mb-4 flex flex-wrap items-end gap-3 p-[22px]">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!/^[1-9]\d{5}$/.test(pinCheck)) return setPinResult({ error: "Enter a 6-digit PIN code" });
            try {
              setPinResult(await storeApi.get(`/pincode/${pinCheck}`));
            } catch (err) {
              setPinResult({ error: describeError(err) });
            }
          }}
        >
          <div>
            <label className="label" htmlFor="pin-check">Check a PIN code</label>
            <input id="pin-check" className="input w-36" inputMode="numeric" maxLength={6} value={pinCheck} onChange={(e) => { setPinCheck(e.target.value.replace(/\D/g, "")); setPinResult(null); }} />
          </div>
          <button className="btn-secondary">Check</button>
        </form>
        {pinResult && (
          <p className="pb-2 text-sm" role="status">
            {pinResult.error ? (
              <span className="text-red-700">{pinResult.error}</span>
            ) : pinResult.serviceable ? (
              <span className="text-emerald-700">
                ✓ Delivered — {pinResult.zone.name}, fee {rupees(pinResult.zone.fee_paise)}
                {pinResult.zone.cod_available ? ", COD available" : ", no COD"}
              </span>
            ) : (
              <span className="text-amber-700">Not serviceable (no active zone includes {pinCheck}).</span>
            )}
          </p>
        )}
      </div>

      <ErrorBanner error={zones.error} onRetry={zones.reload} />
      {zones.loading && !zones.data ? (
        <Spinner />
      ) : list.length === 0 ? (
        <div className="card">
          <EmptyState title="No delivery zones yet" hint="Customers can only check out for delivery to PIN codes in an active zone." action={writable && <button className="btn-primary" onClick={() => open()}>Create the first zone</button>} />
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {paged.rows.map((z) => (
            <div key={z.id} className={`card p-[22px] ${z.is_active ? "" : "opacity-70"}`}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="font-semibold">{z.name}</h2>
                  <div className="mt-1 flex flex-wrap gap-1">
                    <StatusBadge status={z.is_active ? "active" : "disabled"} label={z.is_active ? "active" : "inactive"} />
                    <span className={`badge ${z.cod_available ? "bg-emerald-50 text-emerald-700" : "bg-stone-100 text-stone-600"}`}>{z.cod_available ? "COD allowed" : "Prepaid only"}</span>
                  </div>
                </div>
                {writable && <button className="btn-secondary px-3 py-1 text-sm" onClick={() => open(z)}>Edit</button>}
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-2">
                <div><dt className="text-[15px] text-muted">Delivery fee</dt><dd className="font-medium">{z.fee_paise ? rupees(z.fee_paise) : "Free"}</dd></div>
                <div><dt className="text-[15px] text-muted">Free above</dt><dd className="font-medium">{z.free_delivery_threshold_paise != null ? rupees(z.free_delivery_threshold_paise) : "—"}</dd></div>
                <div><dt className="text-[15px] text-muted">Minimum order</dt><dd className="font-medium">{z.min_order_paise ? rupees(z.min_order_paise) : "None"}</dd></div>
                <div><dt className="text-[15px] text-muted">Window</dt><dd className="font-medium">{z.estimated_window || "—"}</dd></div>
              </dl>
              {z.delivery_notes && <p className="mt-2 text-xs text-stone-600">{z.delivery_notes}</p>}
              <details className="mt-3">
                <summary className="cursor-pointer text-sm text-stone-700">{coverage(z.pincodes)}</summary>
                <p className="mt-2 font-mono text-xs leading-relaxed text-stone-600">{z.pincodes.map(showPin).join(", ")}</p>
              </details>
            </div>
          ))}
        </div>
      )}
      {paged.pager}

      <Modal
        open={!!draft}
        onClose={() => setDraft(null)}
        wide
        title={draft?.id ? "Edit delivery zone" : "New delivery zone"}
        footer={
          <>
            <button className="btn-secondary" onClick={() => setDraft(null)} disabled={saving}>Cancel</button>
            <button className="btn-primary" onClick={save} disabled={saving || !dirty}>{saving ? "Saving…" : "Save zone"}</button>
          </>
        }
      >
        {draft && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Zone name" className="sm:col-span-2">{(id) => <input id={id} className="input" maxLength={80} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="e.g. Central Delhi" />}</Field>
            <Field
              label="PIN codes"
              className="sm:col-span-2"
              hint={
                <>
                  {pins.valid.length ? `${coverage(pins.valid)}. ` : ""}
                  Full PIN codes, or their first digits to cover every PIN code that starts with them: 40 covers all PIN codes starting 40, and 1 to 9 covers all of India.
                  Separate with commas, spaces or new lines. When a PIN code matches two zones, the longer entry wins, so a city can have its own fee inside an all-India zone.
                </>
              }
              error={pins.invalid.length ? `Not valid: ${pins.invalid.slice(0, 6).join(", ")}${pins.invalid.length > 6 ? "…" : ""}` : null}
            >
              {(id) => (
                <div>
                  <textarea id={id} className="input min-h-24 font-mono" value={draft.pincodes} onChange={(e) => setDraft({ ...draft, pincodes: e.target.value })} placeholder="110001, 110002, 40" />
                  <button type="button" className="btn-secondary mt-2 px-3 py-1 text-sm" onClick={() => setDraft({ ...draft, pincodes: ALL_INDIA.join(", ") })}>
                    Whole of India
                  </button>
                </div>
              )}
            </Field>
            <Field label="Delivery fee">{(id) => <MoneyInput id={id} value={draft.fee_paise} onChange={(v) => setDraft({ ...draft, fee_paise: v })} />}</Field>
            <Field label="Free delivery above (optional)">{(id) => <MoneyInput id={id} value={draft.free_delivery_threshold_paise} onChange={(v) => setDraft({ ...draft, free_delivery_threshold_paise: v })} />}</Field>
            <Field label="Minimum order (optional)">{(id) => <MoneyInput id={id} value={draft.min_order_paise} onChange={(v) => setDraft({ ...draft, min_order_paise: v })} />}</Field>
            <Field label="Delivery window" hint="Shown at checkout">{(id) => <input id={id} className="input" maxLength={120} value={draft.estimated_window} onChange={(e) => setDraft({ ...draft, estimated_window: e.target.value })} placeholder="Same day if ordered before 4 pm" />}</Field>
            <Field label="Notes for customers (optional)" className="sm:col-span-2">{(id) => <input id={id} className="input" maxLength={500} value={draft.delivery_notes} onChange={(e) => setDraft({ ...draft, delivery_notes: e.target.value })} />}</Field>
            <div className="flex flex-wrap gap-6 sm:col-span-2">
              <Checkbox checked={draft.cod_available} onChange={(b) => setDraft({ ...draft, cod_available: b })} label="Allow cash on delivery" />
              <Checkbox checked={draft.is_active} onChange={(b) => setDraft({ ...draft, is_active: b })} label="Active" hint="Inactive zones stop accepting new orders" />
            </div>
            {error && <div className="sm:col-span-2"><Notice tone="danger">{error}</Notice></div>}
          </div>
        )}
      </Modal>
    </div>
  );
}
