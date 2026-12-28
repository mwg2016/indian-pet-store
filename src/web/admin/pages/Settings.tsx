import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { adminApi } from "../../lib/api";
import { useSession } from "../session";
import { Field, Modal, Notice, PageHeader, Spinner, Tabs, useAsync } from "../ui";
import { LockBadge, OpError, Section, useOp } from "./_crm/kit";

type Settings = Record<string, Record<string, any>>;
type GroupKey = "store" | "policies" | "checkout" | "compliance" | "messaging" | "reminders";

interface FieldDef {
  key: string;
  label: string;
  type: "text" | "textarea" | "bool" | "number" | "select" | "hour" | "notify" | "rates";
  hint?: string;
  options?: { value: string; label: string }[];
  sensitive?: boolean;
  /** Turning this ON needs typed confirmation. */
  dangerOn?: string;
}

/** Mirrors DEFAULT_SETTINGS, SENSITIVE_GROUPS and SENSITIVE_KEYS in src/worker/services/settings.ts. */
const GROUPS: { key: GroupKey; title: string; description: string; sensitiveGroup?: boolean; fields: FieldDef[] }[] = [
  {
    key: "store",
    title: "Store profile",
    description: "Shown on the storefront, invoices and messages.",
    fields: [
      { key: "name", label: "Store name", type: "text" },
      { key: "tagline", label: "Tagline", type: "text" },
      { key: "phone", label: "Phone", type: "text", hint: "+91…" },
      { key: "whatsapp_number", label: "WhatsApp number", type: "text", hint: "Used for the contact button and campaign test messages" },
      { key: "email", label: "Email", type: "text" },
      { key: "address", label: "Address", type: "text" },
      { key: "city", label: "City", type: "text" },
      { key: "state", label: "State", type: "text" },
      { key: "gstin", label: "GSTIN", type: "text", hint: "Printed on invoices" },
      { key: "support_hours", label: "Support hours", type: "text" },
      { key: "drug_licence", label: "Drug licence number", type: "text", hint: "Shown in the storefront footer. Leave blank if you don't sell medicines." },
      { key: "featured_coupon", label: "Coupon shown on the home page", type: "text", hint: "A coupon code from Discounts. The home page shows it only while it is active. Leave blank to hide the offer." },
    ],
  },
  {
    key: "policies",
    title: "Policies",
    description: "Customer-facing policy pages. Plain text, with line breaks kept.",
    fields: [
      { key: "privacy", label: "Privacy policy", type: "textarea" },
      { key: "terms", label: "Terms of sale", type: "textarea" },
      { key: "shipping", label: "Shipping & delivery", type: "textarea" },
      { key: "returns", label: "Returns & refunds", type: "textarea" },
    ],
  },
  {
    key: "checkout",
    title: "Checkout & payments",
    description: "Payment methods and order rules. Razorpay keys are server secrets and are never stored here.",
    fields: [
      { key: "cod_enabled", label: "Cash on delivery", type: "bool", hint: "Only in delivery zones that allow COD" },
      { key: "razorpay_enabled", label: "Online payment (Razorpay)", type: "bool", sensitive: true, hint: "Needs the Razorpay keys set as Worker secrets" },
      { key: "pickup_enabled", label: "Store pickup", type: "bool" },
      { key: "pickup_address", label: "Pickup address", type: "text" },
      { key: "payment_hold_minutes", label: "Hold stock for online payment (minutes)", type: "number", hint: "Unpaid online orders are released after this" },
      { key: "order_number_prefix", label: "Order number prefix", type: "text" },
      { key: "max_qty_per_line", label: "Max quantity per item", type: "number" },
    ],
  },
  {
    key: "compliance",
    title: "Compliance & launch gates",
    description: "Controls for veterinary medicines and healthcare messaging. Owner only, and every change is audited.",
    sensitiveGroup: true,
    fields: [
      { key: "regulated_sales_approved", label: "Allow selling regulated medicines", type: "bool", dangerOn: "ENABLE", hint: "Turn on only after your licences and legal review are complete. OTC, prescription and restricted products stay unpublishable until then." },
      { key: "medicine_whatsapp_cleared", label: "Allow medicine-related WhatsApp messages", type: "bool", dangerOn: "ENABLE", hint: "Turn on only with written eligibility from Meta and your legal adviser. Otherwise medicine orders get no WhatsApp updates and medicine reminders stay internal-only." },
      {
        key: "rx_review_gate",
        label: "Prescription review required before",
        type: "select",
        options: [
          { value: "fulfillment", label: "Packing / fulfilment (customer can pay first)" },
          { value: "payment", label: "Payment (review before taking money)" },
        ],
      },
      { key: "policy_version", label: "Consent policy version", type: "text", hint: "Stored with every consent record. Change it when your privacy or consent wording changes." },
    ],
  },
  {
    key: "messaging",
    title: "WhatsApp messaging",
    description: "Send window, notifications, cost estimates and how AI-requested actions are approved.",
    fields: [
      { key: "send_window_start_hour", label: "Send window starts (IST hour)", type: "hour", hint: "Reminders and campaigns are only sent inside this window" },
      { key: "send_window_end_hour", label: "Send window ends (IST hour)", type: "hour" },
      { key: "notify_on", label: "Order updates sent on WhatsApp", type: "notify", hint: "Only to customers who opted in to order updates" },
      { key: "daily_send_cap", label: "Daily message cap", type: "number", hint: "Safety limit across all outgoing messages" },
      { key: "rates_millipaise", label: "Indicative price per message (₹)", type: "rates", sensitive: true, hint: "Used for estimates and budget caps. Meta's invoice is the final amount." },
      {
        key: "mcp_confirm_mode",
        label: "Approving AI assistant actions",
        type: "select",
        sensitive: true,
        options: [
          { value: "admin_ui", label: "A person approves in this admin panel (recommended)" },
          { value: "client", label: "The AI client's own confirmation prompt is enough" },
        ],
        hint: "Covers refunds, campaign sends and customer merges requested over MCP",
      },
    ],
  },
  {
    key: "reminders",
    title: "Refill reminders",
    description: "Reminders only. They never place orders or take payments.",
    fields: [
      { key: "enabled", label: "Send refill reminders", type: "bool", hint: "When off, due reminders are skipped" },
      { key: "default_template", label: "Default reminder template", type: "text", hint: "Template name used when the product rule doesn't set one" },
    ],
  },
];

const NOTIFY_LABEL: Record<string, string> = {
  placed: "Order placed",
  confirmed: "Confirmed",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  cancelled: "Cancelled",
  payment_received: "Payment received",
};

const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function display(v: unknown): string {
  if (typeof v === "boolean") return v ? "On" : "Off";
  if (v && typeof v === "object") return Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k}: ${typeof x === "boolean" ? (x ? "on" : "off") : String(x)}`).join(", ");
  const s = String(v ?? "");
  return s.length > 80 ? `${s.slice(0, 80)}…` : s || "(empty)";
}

export default function SettingsPage() {
  const { can } = useSession();
  const settings = useAsync(() => adminApi.op<Settings>("get_store_settings", {}), []);
  const [tab, setTab] = useState<GroupKey>("store");
  if (settings.loading && !settings.data) return <Spinner />;
  if (!settings.data) return <OpError error={settings.error} onRetry={settings.reload} />;
  const group = GROUPS.find((g) => g.key === tab)!;
  return (
    <div>
      <PageHeader title="Settings" description="Store settings that aren't secret. API keys and tokens live only in Cloudflare Worker secrets and never appear here." />
      {!can("settings:write") && <Notice tone="info">You can view settings but not change them.</Notice>}
      <Tabs<GroupKey> value={tab} onChange={setTab} tabs={GROUPS.map((g) => ({ value: g.key, label: g.title }))} />
      <GroupForm key={tab} group={group} values={settings.data[group.key] ?? {}} onSaved={(s) => settings.setData(s)} />
    </div>
  );
}

function GroupForm({ group, values, onSaved }: { group: (typeof GROUPS)[number]; values: Record<string, any>; onSaved: (s: Settings) => void }) {
  const { can } = useSession();
  const isOwner = can("users:manage");
  const canWrite = can("settings:write");
  const [draft, setDraft] = useState<Record<string, any>>(values);
  const [review, setReview] = useState(false);
  useEffect(() => setDraft(values), [values]);
  const changed = useMemo(() => group.fields.filter((f) => !eq(draft[f.key], values[f.key])), [draft, values, group.fields]);
  const locked = (f: FieldDef): boolean => !canWrite || (!!(group.sensitiveGroup || f.sensitive) && !isOwner);
  const set = (k: string, v: unknown) => setDraft((d) => ({ ...d, [k]: v }));

  return (
    <Section
      title={<span className="flex flex-wrap items-center gap-2">{group.title} {group.sensitiveGroup && <LockBadge />}</span>}
      description={group.description}
      actions={
        canWrite ? (
          <>
            <button className="btn-ghost" disabled={!changed.length} onClick={() => setDraft(values)}>Discard</button>
            <button className="btn-primary" disabled={!changed.length} onClick={() => setReview(true)}>Review & save{changed.length ? ` (${changed.length})` : ""}</button>
          </>
        ) : undefined
      }
    >
      {group.sensitiveGroup && (
        <Notice tone="warn">
          Only the owner can change these settings. If an AI assistant requests a change over MCP, it creates an approval request that the owner must approve in{" "}
          <Link to="/admin/approvals" className="font-semibold underline">Approvals</Link>.
        </Notice>
      )}
      <div className={`grid gap-4 ${group.key === "policies" ? "" : "md:grid-cols-2"}`}>
        {group.fields.map((f) => (
          <FieldInput key={f.key} f={f} value={draft[f.key]} onChange={(v) => set(f.key, v)} disabled={locked(f)} showLock={!!f.sensitive && !group.sensitiveGroup} changed={changed.includes(f)} />
        ))}
      </div>
      <ReviewModal open={review} onClose={() => setReview(false)} group={group} values={values} draft={draft} changed={changed} onSaved={onSaved} />
    </Section>
  );
}

function FieldInput({ f, value, onChange, disabled, showLock, changed }: { f: FieldDef; value: any; onChange: (v: unknown) => void; disabled: boolean; showLock: boolean; changed: boolean }) {
  const label = (
    <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
      {f.label}
      {showLock && <LockBadge />}
      {changed && <span className="badge bg-sky-100 text-sky-800">Edited</span>}
    </span>
  );
  const wide = f.type === "textarea" || f.type === "notify" || f.type === "rates";
  if (f.type === "bool") {
    return (
      <div className={`rounded-lg border p-3 ${value && f.dangerOn ? "border-red-200 bg-red-50/50" : "border-stone-200"}`}>
        <label className="flex items-start gap-3">
          <input type="checkbox" className="mt-1 h-4 w-4" checked={!!value} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
          <span>
            <span className="text-sm font-medium">{label}</span>
            {f.hint && <span className="mt-0.5 block text-[15px] text-muted">{f.hint}</span>}
          </span>
        </label>
      </div>
    );
  }
  if (f.type === "notify") {
    const v = (value ?? {}) as Record<string, boolean>;
    return (
      <fieldset className="md:col-span-2">
        <legend className="label">{label}</legend>
        <div className="flex flex-wrap gap-2">
          {Object.keys(NOTIFY_LABEL).map((k) => (
            <label key={k} className={`flex items-center gap-1.5 rounded-xl border-2 px-3.5 min-h-11 font-semibold ${v[k] ? "border-brand-600 bg-brand-50 text-brand-800" : "border-stone-300"}`}>
              <input type="checkbox" checked={!!v[k]} disabled={disabled} onChange={(e) => onChange({ ...v, [k]: e.target.checked })} />
              {NOTIFY_LABEL[k]}
            </label>
          ))}
        </div>
        {f.hint && <p className="mt-1 text-[15px] text-muted">{f.hint}</p>}
      </fieldset>
    );
  }
  if (f.type === "rates") {
    const v = (value ?? {}) as Record<string, number>;
    return (
      <fieldset className="md:col-span-2">
        <legend className="label">{label}</legend>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {Object.keys(v).map((k) => (
            <Field key={k} label={<span className="capitalize">{k}</span>}>
              {(id) => (
                <div className="relative">
                  <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-[15px] text-muted">₹</span>
                  <input
                    id={id}
                    type="number"
                    step="0.0001"
                    min={0}
                    className="input pl-7"
                    disabled={disabled}
                    value={(v[k] ?? 0) / 100000}
                    onChange={(e) => onChange({ ...v, [k]: Math.max(0, Math.round(Number(e.target.value || 0) * 100000)) })}
                  />
                </div>
              )}
            </Field>
          ))}
        </div>
        {f.hint && <p className="mt-1 text-[15px] text-muted">{f.hint}</p>}
      </fieldset>
    );
  }
  return (
    <Field label={label} hint={f.hint} className={wide ? "md:col-span-2" : ""}>
      {(id) =>
        f.type === "textarea" ? (
          <textarea id={id} className="input" rows={6} disabled={disabled} value={value ?? ""} onChange={(e) => onChange(e.target.value)} />
        ) : f.type === "select" ? (
          <select id={id} className="input" disabled={disabled} value={value ?? ""} onChange={(e) => onChange(e.target.value)}>
            {f.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        ) : f.type === "hour" ? (
          <select id={id} className="input" disabled={disabled} value={value ?? 0} onChange={(e) => onChange(Number(e.target.value))}>
            {Array.from({ length: 25 }, (_, h) => (
              <option key={h} value={h}>{h === 0 ? "00:00 (midnight)" : h === 24 ? "24:00 (midnight)" : `${String(h).padStart(2, "0")}:00`}</option>
            ))}
          </select>
        ) : f.type === "number" ? (
          <input id={id} type="number" min={0} className="input" disabled={disabled} value={value ?? 0} onChange={(e) => onChange(Math.max(0, Math.floor(Number(e.target.value || 0))))} />
        ) : (
          <input id={id} className="input" disabled={disabled} value={value ?? ""} onChange={(e) => onChange(e.target.value)} />
        )
      }
    </Field>
  );
}

function ReviewModal({ open, onClose, group, values, draft, changed, onSaved }: { open: boolean; onClose: () => void; group: (typeof GROUPS)[number]; values: Record<string, any>; draft: Record<string, any>; changed: FieldDef[]; onSaved: (s: Settings) => void }) {
  const op = useOp();
  const [typed, setTyped] = useState("");
  useEffect(() => {
    if (open) {
      setTyped("");
      op.setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const dangerous = changed.filter((f) => f.dangerOn && draft[f.key] === true && values[f.key] !== true);
  const needWord = dangerous[0]?.dangerOn;
  const ok = !needWord || typed.trim().toUpperCase() === needWord;
  const save = async () => {
    const patch = { [group.key]: Object.fromEntries(changed.map((f) => [f.key, draft[f.key]])) };
    const r = await op.run(() => adminApi.op<Settings>("update_store_settings", { patch }), "Settings saved", { toastError: false });
    if (r) {
      onSaved(r);
      onClose();
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Save changes to ${group.title}?`}
      wide
      footer={
        <>
          <button className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className={dangerous.length ? "btn-danger" : "btn-primary"} disabled={op.busy || !ok || !changed.length} onClick={save}>{op.busy ? "Saving…" : "Save changes"}</button>
        </>
      }
    >
      <div className="space-y-4 text-sm">
        <OpError error={op.error} />
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="text-muted">
              <tr><th className="py-1 pr-3">Setting</th><th className="py-1 pr-3">Before</th><th className="py-1">After</th></tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {changed.map((f) => (
                <tr key={f.key}>
                  <td className="py-2 pr-3 font-medium">{f.label}</td>
                  <td className="py-2 pr-3 text-stone-500 line-through decoration-stone-300">{display(values[f.key])}</td>
                  <td className="py-2 text-stone-900">{display(draft[f.key])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {dangerous.length > 0 && (
          <Notice tone="danger">
            <p className="font-semibold">You are turning on: {dangerous.map((d) => d.label).join(", ")}.</p>
            <p className="mt-1">
              This removes a safety gate. Do it only after the licences, written policy clearance and legal review described in the compliance checklist are complete. The
              change is audited under your name.
            </p>
            <label className="mt-3 block">
              <span className="label">Type <span className="font-mono font-bold">{needWord}</span> to confirm</span>
              <input className="input font-mono" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
            </label>
          </Notice>
        )}
        <p className="text-[15px] text-muted">Changes apply within a few seconds and are recorded in the audit log.</p>
      </div>
    </Modal>
  );
}
