import { type ChangeEvent, type ReactNode, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { adminApi } from "../../../lib/api";
import { istDate, istDateTime, orderStatusLabel, rupees } from "../../../lib/format";
import { useSession } from "../../session";
import { Field, Modal, Notice, PageHeader, Spinner, StatusBadge, useAsync, useToast } from "../../ui";
import { Chip, CONSENT_LABEL, ConfirmModal, copyText, CustomerPicker, type CustomerLite, KV, OpError, PhoneInput, Section, SPECIES_LABEL, TagInput, todayIst, useOp } from "../_crm/kit";
import type { Group } from "../_crm/SegmentEditor";
import { isDirty } from "../_ops/common";
import { formatPhone, PetFace, shortDate, T } from "./look";

type ConsentCat = "order_updates" | "reminders" | "marketing";

interface Address { id: number; label?: string | null; name?: string; line1?: string; line2?: string | null; landmark?: string | null; city: string; state: string; pincode: string; is_default: number; masked?: boolean }
interface Pet { id: number; name: string; species: string; age_range: string | null; breed: string | null; birth_date: string | null; weight_grams: number | null; notes: string | null; updated_at: string | null }
export interface Customer {
  id: number;
  name: string;
  phone_e164: string;
  email: string | null;
  notes: string | null;
  status: "active" | "merged" | "deleted";
  merged_into_id: number | null;
  phone_verified_at: string | null;
  order_count: number;
  total_spent_paise: number;
  first_order_at: string | null;
  last_order_at: string | null;
  city: string | null;
  pincode: string | null;
  source: string;
  created_at: string;
  pii_masked: boolean;
  addresses: Address[];
  pets: Pet[];
  tags: string[];
  groups: { id: number; name: string }[];
  consents: Record<ConsentCat, boolean>;
  consent_detail: { category: ConsentCat; granted: number; updated_at: string }[];
  conversation?: { id: number; unread_count: number } | null;
  consent_history?: { category: ConsentCat; granted: number; source: string; evidence: string | null; actor: string | null; policy_version: string; created_at: string }[];
  recent_orders: { id: number; order_number: string; status: string; payment_status: string; payment_method: string; fulfillment_type?: string; total_paise: number; placed_at: string }[];
  reminders: { id: number; product_name: string; status: string; due_at: string; sent_at: string | null }[];
}

const AGE_LABEL: Record<string, string> = { young: "Puppy / kitten / young", adult: "Adult", senior: "Senior" };

export default function CustomerDetail() {
  const { id } = useParams();
  const cid = Number(id);
  const { can } = useSession();
  const navigate = useNavigate();
  const { data: c, error, loading, reload, setData } = useAsync(() => adminApi.op<Customer>("get_customer", { id: cid }), [cid]);
  const [editOpen, setEditOpen] = useState(false);
  const [addrOpen, setAddrOpen] = useState(false);
  const [consentEdit, setConsentEdit] = useState<{ cat: ConsentCat; grant: boolean } | null>(null);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [eraseOpen, setEraseOpen] = useState(false);

  if (!Number.isInteger(cid) || cid <= 0) return <Notice tone="danger">Invalid customer id.</Notice>;
  if (loading && !c) return <Spinner />;
  if (error && !c) return <OpError error={error} onRetry={reload} />;
  if (!c) return null;

  const canWrite = can("customers:write") && c.status === "active";
  const consentRow = (cat: ConsentCat) => c.consent_detail.find((x) => x.category === cat);

  return (
    <div>
      <PageHeader
        back={<Link to="/admin/customers">Back to customers</Link>}
        title={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="break-words">{c.name}</span>
            {c.status !== "active" && <StatusBadge status={c.status === "merged" ? "superseded" : "cancelled"} label={c.status} />}
          </span>
        }
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>{formatPhone(c.phone_e164)}</span>
            {c.email && <span className="break-all">{c.email}</span>}
            <span>Customer #{c.id}</span>
            {c.pii_masked && <Chip tone="amber">Contact details masked for your role</Chip>}
          </span>
        }
        actions={
          <>
            {canWrite && <button className="btn-secondary" onClick={() => setEditOpen(true)}>Edit profile</button>}
            <ConversationLink conv={c.conversation} />
            {can("orders:write") && c.status === "active" && <Link className="btn-primary" to={`/admin/orders/new?customer_id=${c.id}`}>New order</Link>}
          </>
        }
      />

      <div className="flex flex-col gap-5">
        {c.status === "merged" && c.merged_into_id && (
          <Notice tone="warn">
            This record was merged. Its number now links to <Link className="font-semibold underline" to={`/admin/customers/${c.merged_into_id}`}>customer #{c.merged_into_id}</Link>.
          </Notice>
        )}
        {c.status === "deleted" && <Notice tone="warn">This customer's personal data was erased on request. Order records are kept as required by law.</Notice>}

        <div className="flex flex-wrap items-start gap-5">
          <div className="flex min-w-0 flex-[3_1_560px] flex-col gap-5">
            <section className="card flex flex-col gap-2.5 p-[22px]" aria-label="Summary">
              <div className="grid grid-cols-3 gap-2.5 rounded-[14px] bg-mist px-4 py-3.5">
                <Figure value={c.order_count} label="orders" />
                <Figure value={rupees(c.total_spent_paise)} label="spent" />
                <Figure value={shortDate(c.last_order_at)} label="last order" />
              </div>
              <p className="text-[15px] text-muted">
                Spent counts delivered orders, net of refunds.{c.first_order_at ? ` Customer since ${istDate(c.first_order_at)}.` : ""}
              </p>
            </section>

            <Section title="Recent orders" actions={can("orders:read") ? <Link to={`/admin/orders?customer_id=${c.id}`}>All orders</Link> : undefined}>
              {c.recent_orders.length === 0 ? (
                <p className="text-muted">No orders yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className={`${T.table} min-w-[520px]`}>
                    <thead>
                      <tr>
                        <th scope="col" className={T.th} style={{ width: "26%" }}>Order</th>
                        <th scope="col" className={T.th} style={{ width: "26%" }}>Placed</th>
                        <th scope="col" className={T.th} style={{ width: "32%" }}>Status</th>
                        <th scope="col" className={`${T.th} text-right`} style={{ width: "16%" }}>Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {c.recent_orders.map((o) => (
                        <tr key={o.id}>
                          <th scope="row" className={T.rowTh}>
                            <Link to={`/admin/orders/${o.id}`} className="inline-flex min-h-11 items-center text-green underline underline-offset-4">{o.order_number}</Link>
                          </th>
                          <td className={`${T.td} whitespace-nowrap`}>{istDateTime(o.placed_at)}</td>
                          <td className={T.td}>
                            <span className="flex flex-wrap gap-1.5">
                              <StatusBadge status={o.status} label={orderStatusLabel(o.status, o.fulfillment_type)} />
                              <StatusBadge status={o.payment_status} />
                            </span>
                          </td>
                          <td className={`${T.td} text-right font-semibold whitespace-nowrap`}>{rupees(o.total_paise)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Section>

            <Section title="Refill reminders" actions={can("reminders:read") ? <Link to={`/admin/reminders?customer_id=${c.id}`}>Manage</Link> : undefined}>
              {c.reminders.length === 0 ? (
                <p className="text-muted">No reminders. They are created when an opted-in customer's eligible order is delivered.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className={`${T.table} min-w-[440px]`}>
                    <thead>
                      <tr>
                        <th scope="col" className={T.th} style={{ width: "50%" }}>Pack</th>
                        <th scope="col" className={T.th} style={{ width: "26%" }}>When</th>
                        <th scope="col" className={T.th} style={{ width: "24%" }}>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {c.reminders.map((r) => (
                        <tr key={r.id}>
                          <th scope="row" className={T.rowTh}>{r.product_name}</th>
                          <td className={`${T.td} whitespace-nowrap`}>{r.sent_at ? `Sent ${shortDate(r.sent_at)}` : `Due ${shortDate(r.due_at)}`}</td>
                          <td className={T.td}><StatusBadge status={r.status} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Section>

            <Section title="Addresses" actions={canWrite && !c.pii_masked ? <button className="btn-secondary" onClick={() => setAddrOpen(true)}>Add address</button> : undefined}>
              {c.addresses.length === 0 ? (
                <p className="text-muted">No saved addresses.</p>
              ) : (
                <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] gap-3">
                  {c.addresses.map((a) => (
                    <li key={a.id} className="rounded-[14px] bg-mist px-4 py-3.5">
                      <div className="mb-1 flex flex-wrap items-center gap-2">
                        <strong className="font-semibold">{a.label || (a.masked ? "Address" : a.name)}</strong>
                        {!!a.is_default && <span className="badge bg-green-soft text-ink">Default</span>}
                      </div>
                      {a.masked ? (
                        <p className="text-ink-soft">{a.city}, {a.state} {a.pincode} <span className="text-[15px] text-muted">(street hidden)</span></p>
                      ) : (
                        <p className="text-ink-soft">
                          {[a.line1, a.line2, a.landmark ? `Near ${a.landmark}` : null].filter(Boolean).join(", ")}
                          <br />
                          {a.city}, {a.state} {a.pincode}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            <PetsSection customer={c} canWrite={canWrite} onChange={(pets) => setData({ ...c, pets })} />
          </div>

          <div className="flex min-w-0 flex-[2_1_340px] flex-col gap-5">
            <Section title="WhatsApp consent" description="Current consent from the append-only ledger. Opt-outs take effect immediately.">
              {canWrite && <PreferenceLinkPanel customer={c} />}
              <ul className="flex flex-col">
                {(Object.keys(CONSENT_LABEL) as ConsentCat[]).map((cat) => {
                  const row = consentRow(cat);
                  const on = c.consents[cat];
                  return (
                    <li key={cat} className="flex items-start justify-between gap-3 border-b border-line py-2.5 last:border-b-0">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          {CONSENT_LABEL[cat]}
                          <span className="font-semibold" style={{ color: on ? "#1F4D3A" : "#5C645F" }}>{on ? "Yes" : row ? "Opted out" : "No"}</span>
                        </div>
                        <div className="text-[15px] text-muted">{row ? `Updated ${istDateTime(row.updated_at)}` : "No choice recorded"}</div>
                      </div>
                      {canWrite &&
                        (on ? (
                          <button className="min-h-11 shrink-0 text-[15px] font-semibold text-red-deep underline underline-offset-4" onClick={() => setConsentEdit({ cat, grant: false })}>Turn off</button>
                        ) : (
                          <button className="min-h-11 shrink-0 text-[15px] text-muted underline underline-offset-4 hover:text-ink" title="Prefer the preference link above" onClick={() => setConsentEdit({ cat, grant: true })}>
                            Record opt-in…
                          </button>
                        ))}
                    </li>
                  );
                })}
              </ul>
              <p className="mt-2.5 text-[15px] text-muted">Only the customer can ask to turn these on. You can turn them off.</p>
              <ConsentHistory history={c.consent_history ?? []} />
            </Section>

            <TagsSection customer={c} canWrite={canWrite} onChange={(tags) => setData({ ...c, tags })} />
            <GroupsSection customer={c} onChanged={reload} />

            <Section title="Profile">
              <KV
                items={[
                  ["Source", c.source],
                  ["Created", istDateTime(c.created_at)],
                  ["Number verified", c.phone_verified_at ? istDateTime(c.phone_verified_at) : "Not verified"],
                  ["City / PIN", [c.city, c.pincode].filter(Boolean).join(", ") || "—"],
                ]}
              />
              {c.notes && <p className="mt-3 rounded-[14px] bg-mist px-4 py-3 whitespace-pre-wrap text-ink-soft">{c.notes}</p>}
            </Section>

            {c.status === "active" && (can("customers:merge") || can("customers:delete")) && (
              <Section title="Data management">
                <div className="flex flex-col gap-4">
                  {can("customers:merge") && (
                    <div>
                      <button className="btn-secondary w-full" onClick={() => setMergeOpen(true)}>Merge a duplicate…</button>
                      <p className="mt-1.5 text-[15px] text-muted">Move another record's orders, addresses, pets, tags and reminders here. Needs approval and is audited.</p>
                    </div>
                  )}
                  {can("customers:delete") && (
                    <div>
                      <button className="btn-danger w-full" onClick={() => setEraseOpen(true)}>Erase personal data…</button>
                      <p className="mt-1.5 text-[15px] text-muted">For a customer's deletion request. Cannot be undone.</p>
                    </div>
                  )}
                </div>
              </Section>
            )}
          </div>
        </div>

      </div>

      <EditProfileModal open={editOpen} customer={c} onClose={() => setEditOpen(false)} onSaved={(next) => setData(next)} />
      <AddressModal open={addrOpen} customer={c} onClose={() => setAddrOpen(false)} onSaved={reload} />
      <ConsentModal edit={consentEdit} customer={c} onClose={() => setConsentEdit(null)} onSaved={reload} />
      <MergeModal open={mergeOpen} customer={c} onClose={() => setMergeOpen(false)} onMerged={(keepId) => (keepId === c.id ? reload() : navigate(`/admin/customers/${keepId}`))} />
      <EraseModal open={eraseOpen} customer={c} onClose={() => setEraseOpen(false)} onErased={reload} />
    </div>
  );
}

/** One of the design's Baloo figures (orders / spent / last order). */
function Figure({ value, label }: { value: ReactNode; label: string }) {
  return (
    <div className="min-w-0">
      <strong className="block text-[22px] leading-[1.15] font-semibold break-words">{value}</strong>
      {label}
    </div>
  );
}

const SOURCE_LABEL: Record<string, string> = {
  checkout: "Checkout tick-box",
  preference_link: "Customer's preference page",
  whatsapp_keyword: "WhatsApp keyword",
  admin: "Staff (admin panel)",
  mcp: "AI assistant (MCP)",
  import: "Import",
};

function PreferenceLinkPanel({ customer }: { customer: Customer }) {
  const toast = useToast();
  const op = useOp();
  const [link, setLink] = useState<{ url: string; expires_in_days: number } | null>(null);
  const first = customer.name.split(" ")[0];
  const message = link ? `Hi ${first}, you can choose which WhatsApp messages you get from us (order updates, refill reminders, offers) here: ${link.url}` : "";
  const digits = customer.phone_e164.replace(/\D/g, "");
  const waHref = link && !customer.pii_masked && /^\d{10,15}$/.test(digits) ? `https://wa.me/${digits}?text=${encodeURIComponent(message)}` : null;
  return (
    <div className="mb-3 flex flex-col gap-2 rounded-[14px] bg-green-soft px-4 py-3.5">
      <p className="font-semibold">Let the customer choose (recommended)</p>
      <p className="text-[15px] text-ink-soft">
        Send them their personal preference link. They pick order updates, reminders and offers themselves, and their choice is recorded as their own consent.
      </p>
      <OpError error={op.error} />
      {!link ? (
        <button
          className="btn-primary self-start"
          disabled={op.busy}
          onClick={async () => {
            const r = await op.run(() => adminApi.op<{ url: string; expires_in_days: number }>("get_preference_link", { customer_id: customer.id }), undefined, { toastError: false });
            if (r) setLink(r);
          }}
        >
          {op.busy ? "Creating link…" : "Send preference link"}
        </button>
      ) : (
        <div className="flex flex-col gap-2">
          <label htmlFor="pref-link" className="sr-only">Preference link</label>
          <input id="pref-link" className="input font-mono text-sm" readOnly value={link.url} onFocus={(e) => e.currentTarget.select()} />
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              className="btn-secondary"
              onClick={async () => {
                if (await copyText(message)) toast.success("Message with link copied");
                else toast.error("Copy failed: select the link and copy it");
              }}
            >
              Copy message
            </button>
            {waHref && (
              <a className="btn-primary" href={waHref} target="_blank" rel="noopener noreferrer">
                Open in WhatsApp
              </a>
            )}
            <span className="text-[15px] text-muted">Valid {link.expires_in_days} days</span>
          </div>
          {!waHref && <p className="text-[15px] text-muted">The mobile number is hidden for your role, so copy the message and send it from the store's WhatsApp.</p>}
        </div>
      )}
    </div>
  );
}

function ConsentHistory({ history }: { history: NonNullable<Customer["consent_history"]> }) {
  if (!history.length) return <p className="mt-3 text-[15px] text-muted">No consent events recorded yet.</p>;
  return (
    <details className="group mt-3.5 border-t border-line pt-1">
      <summary className="flex min-h-11 cursor-pointer list-none items-center font-semibold text-green hover:underline">
        <span className="group-open:hidden">Show consent history ({history.length})</span>
        <span className="hidden group-open:inline">Hide consent history</span>
      </summary>
      <ol className="mt-2 flex flex-col gap-3 border-l-[3px] border-line pl-4">
        {history.map((h, i) => (
          <li key={i} className="relative text-[15px]">
            <span className={`absolute top-1 -left-[1.53rem] h-4 w-4 rounded-full border-[3px] border-white ${h.granted ? "bg-green" : "bg-red-text"}`} aria-hidden />
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-ink">{h.granted ? "Opted in" : "Opted out"}</span>
              <span className="text-ink-soft">{CONSENT_LABEL[h.category] ?? h.category}</span>
            </div>
            <div className="text-muted">
              {istDateTime(h.created_at)} · {SOURCE_LABEL[h.source] ?? h.source}
              {h.actor ? ` · ${h.actor}` : ""}
            </div>
            {h.evidence && <div className="mt-0.5 break-words text-ink-soft">"{h.evidence}"</div>}
            <div className="text-sm text-muted">Policy {h.policy_version}</div>
          </li>
        ))}
      </ol>
    </details>
  );
}

function ConversationLink({ conv }: { conv: Customer["conversation"] }) {
  const { can } = useSession();
  if (!can("messages:read") || conv === undefined) return null;
  if (!conv) return <button type="button" className="btn-secondary" disabled title="The customer has not messaged and no WhatsApp message was sent yet">No WhatsApp chat yet</button>;
  return (
    <Link className="btn-secondary" to={`/admin/inbox/${conv.id}`}>
      Open chat{conv.unread_count ? <span className="badge bg-pink text-ink">{conv.unread_count} new</span> : null}
    </Link>
  );
}

export function EditProfileModal({ open, customer, onClose, onSaved }: { open: boolean; customer: Customer; onClose: () => void; onSaved: (c: Customer) => void }) {
  const op = useOp();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [notes, setNotes] = useState("");
  const [phone, setPhone] = useState("");
  const [verified, setVerified] = useState(false);
  const [initial, setInitial] = useState<{ name: string; email: string; notes: string; phone: string; verified: boolean } | null>(null);
  useEffect(() => {
    if (open) {
      const start = { name: customer.name, email: customer.email ?? "", notes: customer.notes ?? "", phone: "", verified: false };
      setName(start.name);
      setEmail(start.email);
      setNotes(start.notes);
      setPhone(start.phone);
      setVerified(start.verified);
      setInitial(start);
      op.setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  // The "confirmed" tick only shows (and only counts) while a new number is typed.
  const dirty = isDirty(initial, { name, email, notes, phone, verified: phone.trim() ? verified : false });

  const save = async () => {
    const patch: Record<string, unknown> = {};
    if (name.trim() !== customer.name) patch.name = name.trim();
    if (!customer.pii_masked && (email.trim() || null) !== (customer.email ?? null)) patch.email = email.trim() || null;
    if ((notes.trim() || null) !== (customer.notes ?? null)) patch.notes = notes.trim() || null;
    if (phone.trim()) {
      patch.phone = phone.trim();
      patch.phone_change_verified = verified;
    }
    if (!Object.keys(patch).length) return onClose();
    const r = await op.run(() => adminApi.op<Customer>("update_customer", { customer_id: customer.id, patch }), "Profile updated", { toastError: false });
    if (r) {
      onSaved(r);
      onClose();
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Edit profile"
      footer={
        <>
          <button className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={op.busy || !name.trim() || !dirty} onClick={save}>{op.busy ? "Saving…" : "Save"}</button>
        </>
      }
    >
      <div className="space-y-3">
        <OpError error={op.error} />
        <Field label="Name">{(id) => <input id={id} className="input" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        {!customer.pii_masked && <Field label="Email">{(id) => <input id={id} className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>}
        <Field label="Internal notes" hint="Visible to staff only">{(id) => <textarea id={id} className="input" rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
        {!customer.pii_masked && (
          <fieldset className="rounded-[14px] border-2 border-line px-4 py-3">
            <legend className="px-1 text-sm font-medium">Change mobile number</legend>
            <p className="mb-2 text-xs text-stone-500">Current: <span className="font-mono">{customer.phone_e164}</span>. If another customer already has the new number, merge them instead.</p>
            <PhoneInput value={phone} onChange={setPhone} />
            {phone.trim() && (
              <label className="mt-2 flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5" checked={verified} onChange={(e) => setVerified(e.target.checked)} />
                <span>I confirmed the new number with the customer (e.g. called or messaged them on it).</span>
              </label>
            )}
          </fieldset>
        )}
      </div>
    </Modal>
  );
}

const EMPTY_ADDR = { label: "", name: "", line1: "", line2: "", landmark: "", city: "", state: "", pincode: "" };

function AddressModal({ open, customer, onClose, onSaved }: { open: boolean; customer: Customer; onClose: () => void; onSaved: () => void }) {
  const op = useOp();
  const [a, setA] = useState(EMPTY_ADDR);
  const [makeDefault, setMakeDefault] = useState(false);
  const [initial, setInitial] = useState<{ a: typeof EMPTY_ADDR; makeDefault: boolean } | null>(null);
  useEffect(() => {
    if (open) {
      const start = { a: { ...EMPTY_ADDR, name: customer.name }, makeDefault: customer.addresses.length === 0 };
      setA(start.a);
      setMakeDefault(start.makeDefault);
      setInitial(start);
      op.setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const dirty = isDirty(initial, { a, makeDefault });
  const set = (k: keyof typeof EMPTY_ADDR) => (e: ChangeEvent<HTMLInputElement>) => setA({ ...a, [k]: e.target.value });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add address"
      footer={
        <>
          <button className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" form="addr-form" disabled={op.busy || !dirty}>{op.busy ? "Saving…" : "Save address"}</button>
        </>
      }
    >
      <form
        id="addr-form"
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={async (e) => {
          e.preventDefault();
          const address = { ...a, label: a.label || null, line2: a.line2 || null, landmark: a.landmark || null };
          const r = await op.run(() => adminApi.op("add_customer_address", { customer_id: customer.id, address, make_default: makeDefault }), "Address added", { toastError: false });
          if (r) {
            onSaved();
            onClose();
          }
        }}
      >
        <div className="sm:col-span-2"><OpError error={op.error} /></div>
        <Field label="Label (optional)">{(id) => <input id={id} className="input" placeholder="Home, Shop…" maxLength={30} value={a.label} onChange={set("label")} />}</Field>
        <Field label="Recipient name">{(id) => <input id={id} className="input" required minLength={2} value={a.name} onChange={set("name")} />}</Field>
        <Field label="House / flat, street" className="sm:col-span-2">{(id) => <input id={id} className="input" required minLength={3} value={a.line1} onChange={set("line1")} />}</Field>
        <Field label="Area / locality (optional)">{(id) => <input id={id} className="input" value={a.line2} onChange={set("line2")} />}</Field>
        <Field label="Landmark (optional)">{(id) => <input id={id} className="input" value={a.landmark} onChange={set("landmark")} />}</Field>
        <Field label="City">{(id) => <input id={id} className="input" required value={a.city} onChange={set("city")} />}</Field>
        <Field label="State">{(id) => <input id={id} className="input" required value={a.state} onChange={set("state")} />}</Field>
        <Field label="PIN code">{(id) => <input id={id} className="input" required inputMode="numeric" pattern="[1-9][0-9]{5}" maxLength={6} value={a.pincode} onChange={set("pincode")} />}</Field>
        <label className="flex items-center gap-2 self-end text-sm">
          <input type="checkbox" checked={makeDefault} onChange={(e) => setMakeDefault(e.target.checked)} /> Make default
        </label>
      </form>
    </Modal>
  );
}

function petAge(birth: string | null): string | null {
  if (!birth) return null;
  const b = new Date(`${birth}T00:00:00+05:30`);
  if (Number.isNaN(b.getTime())) return null;
  const months = Math.floor((Date.now() - b.getTime()) / (30.4375 * 86400000));
  if (months < 0) return null;
  if (months < 12) return `${months} mo`;
  const y = Math.floor(months / 12);
  const m = months % 12;
  return m ? `${y} yr ${m} mo` : `${y} yr`;
}

function PetsSection({ customer, canWrite, onChange }: { customer: Customer; canWrite: boolean; onChange: (p: Pet[]) => void }) {
  const op = useOp();
  const [editing, setEditing] = useState<Pet | "new" | null>(null);
  const [removing, setRemoving] = useState<Pet | null>(null);
  return (
    <Section
      title="Pets"
      description="Optional profiles for segments and personal service. Diet, allergy and vet notes only: no medical records."
      actions={canWrite ? <button className="btn-secondary" onClick={() => setEditing("new")}>Add pet</button> : undefined}
    >
      {customer.pets.length === 0 ? (
        <p className="text-muted">No pets added.</p>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(240px,100%),1fr))] gap-3">
          {customer.pets.map((p) => {
            const age = petAge(p.birth_date);
            const facts = [
              SPECIES_LABEL[p.species] ?? p.species,
              p.breed,
              age ?? (p.age_range ? AGE_LABEL[p.age_range] ?? p.age_range : null),
              p.weight_grams ? `${(p.weight_grams / 1000).toLocaleString("en-IN", { maximumFractionDigits: 1 })} kg` : null,
            ].filter(Boolean);
            return (
              <li key={p.id} className="rounded-[14px] bg-mist px-4 py-3.5">
                <div className="flex items-start gap-3">
                  <PetFace species={p.species} size={48} />
                  <div className="min-w-0 flex-1">
                    <strong className="block font-semibold">{p.name}</strong>
                    <div className="text-ink-soft">{facts.join(", ")}</div>
                    {p.birth_date && <div className="text-[15px] text-muted">Born {istDate(`${p.birth_date}T06:30:00Z`)}</div>}
                  </div>
                  {canWrite && (
                    <div className="flex shrink-0 flex-col items-end">
                      <button className="min-h-11 px-1 font-semibold text-green underline underline-offset-4" onClick={() => setEditing(p)}>Edit</button>
                      <button className="min-h-11 px-1 font-semibold text-red-deep underline underline-offset-4" aria-label={`Remove ${p.name}`} onClick={() => setRemoving(p)}>Remove</button>
                    </div>
                  )}
                </div>
                {p.notes && <p className="mt-2 rounded-xl bg-white px-3 py-2 text-[15px] whitespace-pre-wrap text-ink-soft">{p.notes}</p>}
              </li>
            );
          })}
        </ul>
      )}
      <PetModal editing={editing} customerId={customer.id} onClose={() => setEditing(null)} onSaved={onChange} />
      <ConfirmModal
        open={!!removing}
        onClose={() => setRemoving(null)}
        title={`Remove ${removing?.name}?`}
        tone="danger"
        confirmLabel="Remove"
        busy={op.busy}
        onConfirm={async () => {
          const pets = await op.run(() => adminApi.op<Pet[]>("manage_pet", { customer_id: customer.id, action: "remove", pet_id: removing!.id }), "Pet removed");
          if (pets) onChange(pets);
          setRemoving(null);
        }}
      >
        <p>The pet profile is deleted. Orders and reminders are not affected.</p>
      </ConfirmModal>
    </Section>
  );
}

const EMPTY_PET = { name: "", species: "dog", age_range: "", breed: "", birth_date: "", weight_kg: "", notes: "" };

function PetModal({ editing, customerId, onClose, onSaved }: { editing: Pet | "new" | null; customerId: number; onClose: () => void; onSaved: (p: Pet[]) => void }) {
  const op = useOp();
  const [f, setF] = useState(EMPTY_PET);
  const [initial, setInitial] = useState<typeof EMPTY_PET | null>(null);
  useEffect(() => {
    if (!editing) return;
    op.setError(null);
    const start =
      editing === "new"
        ? EMPTY_PET
        : {
            name: editing.name,
            species: editing.species,
            age_range: editing.age_range ?? "",
            breed: editing.breed ?? "",
            birth_date: editing.birth_date ?? "",
            weight_kg: editing.weight_grams ? String(editing.weight_grams / 1000) : "",
            notes: editing.notes ?? "",
          };
    setF(start);
    setInitial(start);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);
  if (!editing) return null;
  const dirty = isDirty(initial, f);
  const set = (k: keyof typeof EMPTY_PET) => (e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const weight = f.weight_kg.trim() ? Number(f.weight_kg) : null;
  const weightBad = weight != null && !(weight > 0 && weight <= 150);
  const save = async () => {
    // Update replaces every optional field, so always send the full profile.
    const payload = {
      customer_id: customerId,
      action: editing === "new" ? "add" : "update",
      pet_id: editing === "new" ? undefined : editing.id,
      name: f.name.trim(),
      species: f.species,
      age_range: f.age_range || null,
      breed: f.breed.trim() || null,
      birth_date: f.birth_date || null,
      weight_kg: weight,
      notes: f.notes.trim() || null,
    };
    const pets = await op.run(() => adminApi.op<Pet[]>("manage_pet", payload), editing === "new" ? "Pet added" : "Pet updated", { toastError: false });
    if (pets) {
      onSaved(pets);
      onClose();
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={editing === "new" ? "Add pet" : `Edit ${editing.name}`}
      footer={
        <>
          <button className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" form="pet-form" disabled={op.busy || !f.name.trim() || weightBad || !dirty}>{op.busy ? "Saving…" : "Save"}</button>
        </>
      }
    >
      <form
        id="pet-form"
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="sm:col-span-2"><OpError error={op.error} /></div>
        <Field label="Name">{(id) => <input id={id} className="input" required maxLength={60} value={f.name} onChange={set("name")} />}</Field>
        <Field label="Species">
          {(id) => (
            <select id={id} className="input" value={f.species} onChange={set("species")}>
              {Object.entries(SPECIES_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          )}
        </Field>
        <Field label="Breed (optional)">{(id) => <input id={id} className="input" maxLength={60} placeholder="e.g. Labrador, Indie" value={f.breed} onChange={set("breed")} />}</Field>
        <Field label="Birth date (optional)" hint="Approximate is fine">
          {(id) => <input id={id} type="date" className="input" max={todayIst()} value={f.birth_date} onChange={set("birth_date")} />}
        </Field>
        <Field label="Age group" hint={f.birth_date ? "Optional when a birth date is set" : undefined}>
          {(id) => (
            <select id={id} className="input" value={f.age_range} onChange={set("age_range")}>
              <option value="">Not specified</option>
              {Object.entries(AGE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          )}
        </Field>
        <Field label="Weight in kg (optional)" error={weightBad ? "Enter a weight between 0 and 150 kg" : null}>
          {(id) => <input id={id} type="number" inputMode="decimal" step="0.1" min={0.1} max={150} className="input" value={f.weight_kg} onChange={set("weight_kg")} />}
        </Field>
        <Field label="Notes (optional)" hint="Diet, allergies, preferred vet. Don't record diagnoses or treatments." className="sm:col-span-2">
          {(id) => <textarea id={id} className="input" rows={3} maxLength={500} value={f.notes} onChange={set("notes")} />}
        </Field>
      </form>
    </Modal>
  );
}

function TagsSection({ customer, canWrite, onChange }: { customer: Customer; canWrite: boolean; onChange: (t: string[]) => void }) {
  const op = useOp();
  const update = async (next: string[]) => {
    const prev = customer.tags;
    const add = next.filter((t) => !prev.some((p) => p.toLowerCase() === t.toLowerCase()));
    const remove = prev.filter((p) => !next.some((t) => t.toLowerCase() === p.toLowerCase()));
    if (!add.length && !remove.length) return;
    onChange(next);
    const r = await op.run(() => adminApi.op("manage_tags", { customer_ids: [customer.id], add: add.length ? add : undefined, remove: remove.length ? remove : undefined }));
    if (!r) onChange(prev);
  };
  return (
    <Section title="Tags" description={canWrite ? "Press Enter to add. Tag 'staff' allows campaign test messages to this number." : undefined}>
      {canWrite ? (
        <TagInput value={customer.tags} onChange={update} placeholder="Add a tag" normalize={(s) => s.slice(0, 40)} />
      ) : customer.tags.length ? (
        <div className="flex flex-wrap gap-2">{customer.tags.map((t) => <span key={t} className="badge bg-green-soft text-ink">{t}</span>)}</div>
      ) : (
        <p className="text-muted">No tags.</p>
      )}
    </Section>
  );
}

function GroupsSection({ customer, onChanged }: { customer: Customer; onChanged: () => void }) {
  const { can } = useSession();
  const canEdit = can("segments:write") && customer.status === "active";
  const op = useOp();
  const groups = useAsync(() => (canEdit ? adminApi.op<Group[]>("manage_groups", { action: "list" }) : Promise.resolve([] as Group[])), [canEdit]);
  const [pick, setPick] = useState("");
  const [newName, setNewName] = useState("");
  const available = (groups.data ?? []).filter((g) => !customer.groups.some((m) => m.id === g.id));
  return (
    <Section title="Groups" description="Manual lists, e.g. 'Dog owners' or 'Society A residents'.">
      {customer.groups.length === 0 ? (
        <p className="text-muted">Not in any group.</p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {customer.groups.map((g) => (
            <Chip
              key={g.id}
              tone="brand"
              onRemove={
                canEdit
                  ? async () => {
                      if (await op.run(() => adminApi.op("manage_groups", { action: "remove_members", group_id: g.id, customer_ids: [customer.id] }), `Removed from ${g.name}`)) onChanged();
                    }
                  : undefined
              }
            >
              {g.name}
            </Chip>
          ))}
        </div>
      )}
      {canEdit && (
        <div className="mt-3.5 flex flex-col gap-2.5">
          <div className="flex gap-2.5">
            <label className="sr-only" htmlFor="grp-pick">Add to group</label>
            <select id="grp-pick" className="input" value={pick} onChange={(e) => setPick(e.target.value)}>
              <option value="">Add to group…</option>
              {available.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
            <button
              className="btn-secondary"
              disabled={!pick || op.busy}
              onClick={async () => {
                if (await op.run(() => adminApi.op("manage_groups", { action: "add_members", group_id: Number(pick), customer_ids: [customer.id] }), "Added to group")) {
                  setPick("");
                  onChanged();
                  groups.reload();
                }
              }}
            >
              Add
            </button>
          </div>
          <form
            className="flex gap-2.5"
            onSubmit={async (e) => {
              e.preventDefault();
              const g = await op.run(() => adminApi.op<Group>("manage_groups", { action: "create", name: newName.trim() }));
              if (g && (await op.run(() => adminApi.op("manage_groups", { action: "add_members", group_id: g.id, customer_ids: [customer.id] }), `Created "${g.name}" and added customer`))) {
                setNewName("");
                onChanged();
                groups.reload();
              }
            }}
          >
            <label className="sr-only" htmlFor="grp-new">New group name</label>
            <input id="grp-new" className="input" placeholder="Or create a new group" minLength={2} maxLength={60} value={newName} onChange={(e) => setNewName(e.target.value)} />
            <button className="btn-secondary" disabled={newName.trim().length < 2 || op.busy}>Create</button>
          </form>
        </div>
      )}
    </Section>
  );
}

function ConsentModal({ edit, customer, onClose, onSaved }: { edit: { cat: ConsentCat; grant: boolean } | null; customer: Customer; onClose: () => void; onSaved: () => void }) {
  const op = useOp();
  const [evidence, setEvidence] = useState("");
  const [affirm, setAffirm] = useState(false);
  useEffect(() => {
    if (edit) {
      setEvidence("");
      setAffirm(false);
      op.setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edit]);
  if (!edit) return null;
  const label = CONSENT_LABEL[edit.cat];
  const valid = evidence.trim().length >= 10 && (!edit.grant || affirm);
  return (
    <Modal
      open={!!edit}
      onClose={onClose}
      title={edit.grant ? `Record opt-in: ${label}` : `Record opt-out: ${label}`}
      footer={
        <>
          <button className="btn-secondary" onClick={onClose}>Cancel</button>
          <button
            className={edit.grant ? "btn-primary" : "btn-danger"}
            disabled={!valid || op.busy}
            onClick={async () => {
              const r = await op.run(() => adminApi.op("update_notification_preferences", { customer_id: customer.id, [edit.cat]: edit.grant, evidence: evidence.trim() }), edit.grant ? "Opt-in recorded" : "Opt-out recorded", { toastError: false });
              if (r) {
                onSaved();
                onClose();
              }
            }}
          >
            {op.busy ? "Saving…" : edit.grant ? "Record opt-in" : "Record opt-out"}
          </button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <OpError error={op.error} />
        {edit.grant ? (
          <Notice tone="warn">
            Only record an opt-in when <strong>{customer.name}</strong> personally asked for these messages. Consent is never assumed or added on someone's behalf. It is stored
            permanently with your name and the evidence below, and checked again before every message. The preferred way is <strong>Send preference link</strong> above, so the customer chooses for
            themselves. They can also choose at checkout or by sending START on WhatsApp.
          </Notice>
        ) : (
          <p className="text-stone-600">
            The customer will stop receiving {label.toLowerCase()} immediately. Anything already queued for this category is cancelled before it is sent
            {edit.cat === "reminders" ? ", and pending reminders are cancelled" : ""}.
          </p>
        )}
        <Field label="Evidence" hint="At least 10 characters: how and when did the customer tell you? e.g. 'Asked on phone call, 22 Dec, 4:10 pm'">
          {(id) => <textarea id={id} className="input" rows={3} maxLength={500} value={evidence} onChange={(e) => setEvidence(e.target.value)} />}
        </Field>
        {edit.grant && (
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-0.5" checked={affirm} onChange={(e) => setAffirm(e.target.checked)} />
            <span>The customer clearly and personally asked to receive {label.toLowerCase()} on WhatsApp.</span>
          </label>
        )}
      </div>
    </Modal>
  );
}

interface MergePreview {
  preview: { keep: Customer; merge: Customer; will_move: { orders: number; addresses: number; reminders: number; pets: number }; note: string };
  approval_id: number;
  approval_token: string;
  expires_at: string;
}

function MergeModal({ open, customer, onClose, onMerged }: { open: boolean; customer: Customer; onClose: () => void; onMerged: (keepId: number) => void }) {
  const toast = useToast();
  const op = useOp();
  const [other, setOther] = useState<CustomerLite | null>(null);
  const [keepThis, setKeepThis] = useState(true);
  const [preview, setPreview] = useState<MergePreview | null>(null);
  useEffect(() => {
    if (open) {
      setOther(null);
      setKeepThis(true);
      setPreview(null);
      op.setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const keepId = keepThis ? customer.id : other?.id;
  const mergeId = keepThis ? other?.id : customer.id;

  const runPreview = async () => {
    if (!keepId || !mergeId) return;
    const r = await op.run(() => adminApi.op<MergePreview>("merge_customers", { keep_id: keepId, merge_id: mergeId, mode: "preview" }), undefined, { toastError: false });
    if (r) setPreview(r);
  };
  const confirm = async () => {
    if (!preview || !keepId || !mergeId) return;
    const r = await op.run(() => adminApi.op("merge_customers", { keep_id: keepId, merge_id: mergeId, mode: "confirm", approval_token: preview.approval_token }), undefined, { toastError: false });
    if (r) {
      toast.success("Customers merged");
      onClose();
      onMerged(keepId);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title="Merge duplicate customers"
      footer={
        <>
          <button className="btn-secondary" onClick={onClose}>Close</button>
          {!preview ? (
            <button className="btn-primary" disabled={!other || op.busy} onClick={runPreview}>{op.busy ? "Checking…" : "Preview merge"}</button>
          ) : (
            <button className="btn-danger" disabled={op.busy} onClick={confirm}>{op.busy ? "Merging…" : "Approve & merge"}</button>
          )}
        </>
      }
    >
      <div className="space-y-4 text-sm">
        <OpError error={op.error} />
        {!other ? (
          <CustomerPicker autoFocus excludeId={customer.id} label="Find the duplicate record" onPick={(c) => { setOther(c); setPreview(null); }} />
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              {[
                { c: { id: customer.id, name: customer.name, phone_e164: customer.phone_e164 }, keep: keepThis },
                { c: other, keep: !keepThis },
              ].map(({ c, keep }) => (
                <label key={c.id} className={`cursor-pointer rounded-xl border-2 px-3.5 py-3 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-green ${keep ? "border-green bg-green-soft" : "border-line bg-white"}`}>
                  <input type="radio" name="keep" className="sr-only" checked={keep} onChange={() => { setKeepThis(c.id === customer.id); setPreview(null); }} />
                  <span className={`badge mb-1 ${keep ? "bg-brand-700 text-white" : "bg-stone-200 text-stone-700"}`}>{keep ? "Keep" : "Merge into the kept record"}</span>
                  <span className="block font-medium">{c.name} <span className="text-stone-400">#{c.id}</span></span>
                  <span className="block font-mono text-xs text-stone-500">{c.phone_e164}</span>
                </label>
              ))}
            </div>
            {!preview && <button className="min-h-11 font-semibold text-green underline underline-offset-4" onClick={() => { setOther(null); setPreview(null); }}>Pick a different customer</button>}
          </>
        )}
        {preview && (
          <div className="space-y-3">
            <div className="rounded-[14px] bg-mist px-4 py-3.5">
              <p className="mb-2 font-semibold">Moving from #{preview.preview.merge.id} to #{preview.preview.keep.id}:</p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {Object.entries(preview.preview.will_move).map(([k, v]) => (
                  <div key={k} className="rounded bg-stone-50 p-2 text-center">
                    <div className="text-lg font-bold">{v}</div>
                    <div className="text-xs capitalize text-stone-500">{k}</div>
                  </div>
                ))}
              </div>
            </div>
            <p className="text-stone-600">{preview.preview.note}</p>
            <Notice tone="info">
              Approval request #{preview.approval_id} was created and expires {istDateTime(preview.expires_at)}. Clicking <strong>Approve &amp; merge</strong> counts as your
              approval and runs it once. You can also approve it later from <Link to="/admin/approvals" className="font-semibold underline">Approvals</Link>.
            </Notice>
          </div>
        )}
      </div>
    </Modal>
  );
}

function EraseModal({ open, customer, onClose, onErased }: { open: boolean; customer: Customer; onClose: () => void; onErased: () => void }) {
  const op = useOp();
  const [reason, setReason] = useState("");
  useEffect(() => {
    if (open) setReason("");
  }, [open]);
  return (
    <ConfirmModal
      open={open}
      onClose={onClose}
      title={`Erase ${customer.name}'s personal data?`}
      tone="danger"
      typed="ERASE"
      confirmLabel="Erase permanently"
      busy={op.busy}
      disabled={reason.trim().length < 5}
      onConfirm={async () => {
        const r = await op.run(() => adminApi.op("erase_customer", { customer_id: customer.id, reason: reason.trim() }), "Personal data erased");
        if (r) {
          onClose();
          onErased();
        }
      }}
    >
      <p>Use this only for a verified deletion request from the customer. What happens:</p>
      <ul className="list-disc space-y-1 pl-5">
        <li>Name, mobile number, email, notes, addresses, pets, tags and group memberships are removed.</li>
        <li>All WhatsApp consent is withdrawn, and pending reminders and queued messages are cancelled.</li>
        <li>Orders, invoices and payments are <strong>kept</strong>, as tax and accounting law requires. The name and number printed on past invoices stay on those records.</li>
        <li>The action is recorded in the audit log with your reason. It cannot be undone.</li>
      </ul>
      <Field label="Reason / request reference" hint="At least 5 characters, e.g. 'Customer email request 22 Dec'">
        {(id) => <input id={id} className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
    </ConfirmModal>
  );
}
