import { useEffect, useMemo, useState } from "react";
import { adminApi } from "../../../lib/api";
import { istDate } from "../../../lib/format";
import { useSession } from "../../session";
import { DataTable, Field, Modal, Notice, PageHeader, Spinner, StatusBadge, useAsync } from "../../ui";
import { Chip, LockBadge, OpError, TagInput, useOp } from "../_crm/kit";
import { isDirty } from "../_ops/common";

export interface Template {
  id: number;
  name: string;
  language: string;
  category: "utility" | "marketing" | "authentication";
  purpose: "order_confirmation" | "order_status" | "payment_update" | "reminder" | "marketing" | "otp";
  status: "approved" | "pending" | "rejected" | "paused" | "disabled";
  body_preview: string;
  variables: string[];
  medicine_cleared: number;
  updated_at: string;
}

export const PURPOSE_LABEL: Record<Template["purpose"], string> = {
  order_confirmation: "Order placed",
  order_status: "Order status update",
  payment_update: "Payment received",
  reminder: "Refill reminder",
  marketing: "Marketing campaign",
  otp: "Login code (OTP)",
};

const PURPOSE_CATEGORY: Record<Template["purpose"], Template["category"]> = {
  order_confirmation: "utility",
  order_status: "utility",
  payment_update: "utility",
  reminder: "utility",
  marketing: "marketing",
  otp: "authentication",
};

/** Mirrors renderPreview in the worker: {{n}} → values[variables[n-1]]. */
export function renderTemplate(body: string, variables: string[], values: Record<string, string>) {
  return body.replace(/\{\{(\d+)\}\}/g, (_, n) => {
    const v = values[variables[Number(n) - 1]];
    return v ? v : `{{${n}}}`;
  });
}

const SAMPLE: Record<string, string> = {
  name: "Priya",
  order_number: "PS2612-AB12C",
  total: "₹1,249.00",
  status: "out for delivery",
  link: "https://yourstore.in/…",
  code: "482913",
  offer: "10% off all dog food",
  product: "Adult Dry Dog Food (3 kg)",
  pet_food: "Adult Dry Dog Food (3 kg)",
};

export default function Templates() {
  const { can } = useSession();
  const list = useAsync(() => adminApi.op<Template[]>("list_templates", {}), []);
  const [editing, setEditing] = useState<Template | "new" | null>(null);
  const [preview, setPreview] = useState<Template | null>(null);
  const canEdit = can("settings:write");

  return (
    <div>
      <PageHeader
        title="WhatsApp templates"
        description="Business-initiated messages must use templates that Meta has approved. Register each approved template here so the store can use it."
        actions={canEdit ? <button className="btn-primary" onClick={() => setEditing("new")}>Register template</button> : undefined}
      />
      <Notice tone="info">
        Create and submit templates in <strong>WhatsApp Manager</strong> (Meta Business Suite) first. Once Meta approves one, register it here with exactly the same name,
        language and variable order. Variables are filled in as {"{{1}}"}, {"{{2}}"}… in the order you list them. Marketing templates always include an opt-out link
        variable (<code>link</code>).
      </Notice>
      <div className="card">
        <OpError error={list.error} onRetry={list.reload} />
        {list.loading && !list.data ? (
          <Spinner />
        ) : (
          <DataTable<Template>
            rows={list.data ?? []}
            rowKey={(t) => t.id}
            onRowClick={(t) => setPreview(t)}
            empty="No templates registered"
            columns={[
              { key: "name", header: "Name", render: (t) => <span className="font-semibold whitespace-nowrap">{t.name}</span> },
              { key: "purpose", header: "Used for", render: (t) => PURPOSE_LABEL[t.purpose] ?? t.purpose },
              { key: "category", header: "Category", render: (t) => <Chip tone={t.category === "marketing" ? "amber" : "stone"}>{t.category.charAt(0).toUpperCase() + t.category.slice(1)}</Chip> },
              { key: "language", header: "Lang", render: (t) => t.language },
              { key: "vars", header: "Variables", render: (t) => <div className="flex flex-wrap gap-1">{t.variables.map((v, i) => <Chip key={v}>{`{{${i + 1}}} ${v}`}</Chip>)}</div> },
              { key: "status", header: "Meta status", render: (t) => <StatusBadge status={t.status === "approved" ? "approved" : t.status} /> },
              { key: "med", header: "Medicine", render: (t) => (t.medicine_cleared ? <Chip tone="red">Cleared</Chip> : <span className="text-muted">No</span>) },
              { key: "updated", header: "Updated", className: "whitespace-nowrap", render: (t) => istDate(t.updated_at) },
              {
                key: "actions",
                header: <span className="relative block"><span className="sr-only">Actions</span></span>,
                className: "text-right",
                render: (t) =>
                  canEdit ? (
                    <button className="btn-secondary" onClick={(e) => { e.stopPropagation(); setEditing(t); }}>Edit</button>
                  ) : null,
              },
            ]}
          />
        )}
      </div>
      <PreviewModal template={preview} onClose={() => setPreview(null)} />
      <EditModal editing={editing} onClose={() => setEditing(null)} onSaved={(rows) => list.setData(rows)} />
    </div>
  );
}

function PreviewModal({ template, onClose }: { template: Template | null; onClose: () => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  useEffect(() => {
    if (template) setValues(Object.fromEntries(template.variables.map((v) => [v, SAMPLE[v] ?? ""])));
  }, [template]);
  if (!template) return null;
  return (
    <Modal open onClose={onClose} title={`Preview: ${template.name}`} wide>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-3">
          {template.variables.length === 0 && <p className="text-muted">This template has no variables.</p>}
          {template.variables.map((v, i) => (
            <Field key={v} label={`{{${i + 1}}} ${v}`}>
              {(id) => <input id={id} className="input" value={values[v] ?? ""} onChange={(e) => setValues({ ...values, [v]: e.target.value })} />}
            </Field>
          ))}
        </div>
        <WhatsAppPreview text={renderTemplate(template.body_preview, template.variables, values)} />
      </div>
    </Modal>
  );
}

/** A WhatsApp message bubble as in the design. `bare` drops the chat-green backdrop (for a card that already has one). */
export function WhatsAppPreview({ text, label = "Preview", bare }: { text: string; label?: string; bare?: boolean }) {
  const bubble = (
    <div className="max-w-[340px] overflow-hidden bg-white px-4 py-3.5" style={{ borderRadius: "4px 18px 18px 18px" }}>
      <p className="whitespace-pre-wrap break-words">{text}</p>
    </div>
  );
  if (bare) return bubble;
  return (
    <div className="flex flex-col gap-2.5 self-start rounded-2xl bg-[#EAF1ED] px-3.5 py-[18px]">
      <span className="text-[15px] font-semibold">{label}</span>
      {bubble}
    </div>
  );
}

const EMPTY: Omit<Template, "id" | "updated_at" | "medicine_cleared"> & { medicine_cleared: boolean } = {
  name: "",
  language: "en",
  category: "utility",
  purpose: "order_status",
  status: "approved",
  body_preview: "",
  variables: [],
  medicine_cleared: false,
};

function EditModal({ editing, onClose, onSaved }: { editing: Template | "new" | null; onClose: () => void; onSaved: (rows: Template[]) => void }) {
  const { can } = useSession();
  const isOwner = can("users:manage");
  const op = useOp();
  const [t, setT] = useState(EMPTY);
  const [initial, setInitial] = useState<typeof EMPTY | null>(null);
  useEffect(() => {
    if (!editing) return;
    op.setError(null);
    const start = editing === "new" ? EMPTY : { ...editing, medicine_cleared: !!editing.medicine_cleared };
    setT(start);
    setInitial(start);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);
  const placeholders = useMemo(() => [...new Set((t.body_preview.match(/\{\{(\d+)\}\}/g) ?? []).map((m) => Number(m.slice(2, -2))))].sort((a, b) => a - b), [t.body_preview]);
  const mismatch = placeholders.length !== t.variables.length || placeholders.some((n, i) => n !== i + 1);
  const categoryMismatch = PURPOSE_CATEGORY[t.purpose] !== t.category;
  if (!editing) return null;
  const dirty = isDirty(initial, t);
  const set = <K extends keyof typeof EMPTY>(k: K, v: (typeof EMPTY)[K]) => setT({ ...t, [k]: v });

  return (
    <Modal
      open
      onClose={onClose}
      wide
      title={editing === "new" ? "Register an approved template" : `Edit ${editing.name}`}
      footer={
        <>
          <button className="btn-secondary" onClick={onClose}>Cancel</button>
          <button
            className="btn-primary"
            disabled={op.busy || !t.name || !t.body_preview || !dirty}
            onClick={async () => {
              const rows = await op.run(
                () => adminApi.op<Template[]>("upsert_template", { id: editing === "new" ? undefined : editing.id, name: t.name.trim(), language: t.language.trim(), category: t.category, purpose: t.purpose, status: t.status, body_preview: t.body_preview, variables: t.variables, medicine_cleared: t.medicine_cleared }),
                "Template saved",
                { toastError: false },
              );
              if (rows) {
                onSaved(rows);
                onClose();
              }
            }}
          >
            {op.busy ? "Saving…" : "Save template"}
          </button>
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-3">
          <OpError error={op.error} />
          <Field label="Template name (exactly as in WhatsApp Manager)" hint="Lowercase letters, numbers and underscores">
            {(id) => <input id={id} className="input" value={t.name} onChange={(e) => set("name", e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_"))} />}
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Language code">{(id) => <input id={id} className="input" placeholder="en, hi, en_US" value={t.language} onChange={(e) => set("language", e.target.value)} />}</Field>
            <Field label="Meta status">
              {(id) => (
                <select id={id} className="input" value={t.status} onChange={(e) => set("status", e.target.value as Template["status"])}>
                  <option value="approved">Approved</option>
                  <option value="pending">Pending review</option>
                  <option value="paused">Paused by Meta</option>
                  <option value="rejected">Rejected</option>
                  <option value="disabled">Disabled</option>
                </select>
              )}
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Used for">
              {(id) => (
                <select id={id} className="input" value={t.purpose} onChange={(e) => { const p = e.target.value as Template["purpose"]; setT({ ...t, purpose: p, category: PURPOSE_CATEGORY[p] }); }}>
                  {Object.entries(PURPOSE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
              )}
            </Field>
            <Field label="Meta category" error={categoryMismatch ? `Usually ${PURPOSE_CATEGORY[t.purpose]} for this purpose` : null}>
              {(id) => (
                <select id={id} className="input" value={t.category} onChange={(e) => set("category", e.target.value as Template["category"])}>
                  <option value="utility">Utility</option>
                  <option value="marketing">Marketing</option>
                  <option value="authentication">Authentication</option>
                </select>
              )}
            </Field>
          </div>
          <Field label="Body text" hint="Copy the approved body, keeping {{1}}, {{2}}… placeholders">
            {(id) => <textarea id={id} className="input" rows={5} maxLength={1024} value={t.body_preview} onChange={(e) => set("body_preview", e.target.value)} />}
          </Field>
          <Field
            label="Variables, in placeholder order"
            hint="Known names: name, order_number, total, status, link, product, pet_food, offer, code"
            error={t.body_preview && mismatch ? `The body uses ${placeholders.length} placeholder(s); list one variable for each, in order` : null}
          >
            {(id) => <TagInput id={id} value={t.variables} onChange={(v) => set("variables", v)} normalize={(s) => s.toLowerCase().replace(/[^a-z_]/g, "_")} placeholder="name, order_number…" />}
          </Field>
          <label className="flex items-start gap-3">
            <input type="checkbox" className="mt-0.5" disabled={!isOwner} checked={t.medicine_cleared} onChange={(e) => set("medicine_cleared", e.target.checked)} />
            <span>
              <span className="font-semibold">Cleared for medicine-related content</span> {!isOwner && <LockBadge />}
              <span className="block text-[15px] text-muted">Only with written confirmation from Meta and your legal adviser that this content is allowed. Leave this off otherwise.</span>
            </span>
          </label>
        </div>
        <WhatsAppPreview text={renderTemplate(t.body_preview || "Your message preview appears here.", t.variables, SAMPLE)} label="Preview with sample values" />
      </div>
    </Modal>
  );
}
