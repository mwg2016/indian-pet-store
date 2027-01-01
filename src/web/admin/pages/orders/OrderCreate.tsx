import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { adminApi, storeApi } from "../../../lib/api";
import { newIdempotencyKey, rupees } from "../../../lib/format";
import { useSession } from "../../session";
import { ErrorBanner, Field, Notice, PageHeader, Spinner, StatusBadge } from "../../ui";
import { Checkbox, describeError, isDirty, PAYMENT_METHOD_LABEL, Section, Thumb, useDebounced, useRun } from "../_ops/common";
import { phoneText } from "./orderPanels";

interface Line {
  variant_id: number;
  quantity: number;
  product_name: string;
  variant_title: string;
  sku: string;
  price_paise: number;
  available: number;
  medicine_class: string;
}
interface Address {
  name: string;
  line1: string;
  line2: string;
  landmark: string;
  city: string;
  state: string;
  pincode: string;
}
const EMPTY_ADDRESS: Address = { name: "", line1: "", line2: "", landmark: "", city: "", state: "", pincode: "" };

export default function OrderCreate() {
  const { can } = useSession();
  const navigate = useNavigate();
  const [idemKey] = useState(() => newIdempotencyKey("staff"));
  const [customer, setCustomer] = useState<any>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [source, setSource] = useState<"walkin" | "phone">("walkin");
  const [fulfillment, setFulfillment] = useState<"pickup" | "delivery">("pickup");
  const [addressId, setAddressId] = useState<number | "new">("new");
  const [address, setAddress] = useState<Address>(EMPTY_ADDRESS);
  const [payment, setPayment] = useState<string>("cash");
  const [markPaid, setMarkPaid] = useState(true);
  const [coupon, setCoupon] = useState("");
  const [note, setNote] = useState("");
  const [consent, setConsent] = useState(false);
  const [evidence, setEvidence] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const { busy, run } = useRun();

  const savedAddresses = ((customer?.addresses ?? []) as any[]).filter((a) => !a.masked);
  useEffect(() => {
    const def = savedAddresses.find((a) => a.is_default) ?? savedAddresses[0];
    setAddressId(def ? def.id : "new");
    setAddress((a) => ({ ...a, name: a.name || customer?.name || "" }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customer?.id]);

  const chosenAddress = useMemo(() => {
    if (fulfillment !== "delivery") return null;
    if (addressId !== "new") {
      const a = savedAddresses.find((x) => x.id === addressId);
      return a ? { name: a.name, line1: a.line1, line2: a.line2 ?? null, landmark: a.landmark ?? null, city: a.city, state: a.state, pincode: a.pincode } : null;
    }
    return { ...address, line2: address.line2 || null, landmark: address.landmark || null };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fulfillment, addressId, address, customer?.id]);

  // Walk-in defaults to counter payment; phone orders default to COD.
  useEffect(() => {
    if (source === "phone") {
      setPayment("cod");
      setMarkPaid(false);
      setFulfillment("delivery");
    } else {
      setPayment("cash");
      setMarkPaid(true);
      setFulfillment("pickup");
    }
  }, [source]);

  const manual = ["cash", "upi_manual", "card_manual"].includes(payment);
  useEffect(() => {
    if (!manual) setMarkPaid(false);
  }, [manual]);

  // Live estimate from the same pricing engine the website uses.
  const quoteInput = useMemo(
    () => ({
      items: lines.map((l) => ({ variant_id: l.variant_id, quantity: l.quantity })),
      fulfillment,
      pincode: fulfillment === "delivery" && chosenAddress && /^[1-9]\d{5}$/.test(chosenAddress.pincode) ? chosenAddress.pincode : null,
      coupon_code: coupon.trim() || null,
    }),
    [lines, fulfillment, chosenAddress, coupon],
  );
  const debouncedQuote = useDebounced(JSON.stringify(quoteInput), 400);
  const [quote, setQuote] = useState<any>(null);
  const [quoteError, setQuoteError] = useState<unknown>(null);
  const [quoting, setQuoting] = useState(false);
  useEffect(() => {
    const qi = JSON.parse(debouncedQuote);
    if (!qi.items.length) {
      setQuote(null);
      return;
    }
    let cancelled = false;
    setQuoting(true);
    storeApi
      .post<any>("/cart/quote", qi)
      .then((q) => !cancelled && (setQuote(q), setQuoteError(null)))
      .catch((e) => !cancelled && setQuoteError(e))
      .finally(() => !cancelled && setQuoting(false));
    return () => {
      cancelled = true;
    };
  }, [debouncedQuote]);

  if (!can("orders:write")) return <ErrorBanner error={new Error("Your role cannot create orders.")} />;

  const addressValid = fulfillment === "pickup" || (chosenAddress && chosenAddress.name.trim().length >= 2 && chosenAddress.line1.trim().length >= 3 && chosenAddress.city.trim().length >= 2 && chosenAddress.state.trim().length >= 2 && /^[1-9]\d{5}$/.test(chosenAddress.pincode));
  const evidenceValid = !consent || evidence.trim().length >= 10;
  const canSubmit = !!customer && lines.length > 0 && addressValid && evidenceValid && !busy;

  const submit = async () => {
    setSubmitError(null);
    const payload = {
      customer_id: customer.id,
      items: lines.map((l) => ({ variant_id: l.variant_id, quantity: l.quantity })),
      fulfillment,
      address: fulfillment === "delivery" ? chosenAddress : undefined,
      payment_method: payment,
      mark_paid: manual ? markPaid : false,
      coupon_code: coupon.trim() || null,
      customer_note: note.trim() || null,
      source,
      order_updates_consent_evidence: consent ? evidence.trim() : undefined,
      idempotency_key: idemKey,
    };
    const r = await run(
      async () => {
        try {
          return await adminApi.op<any>("create_order", payload);
        } catch (e) {
          setSubmitError(describeError(e));
          throw e;
        }
      },
      (r: any) => (r.duplicate ? `Order ${r.order.order_number} was already created` : `Order ${r.order.order_number} created`),
    );
    if (r?.order?.id) navigate(`/admin/orders/${r.order.id}`);
  };

  return (
    <div>
      <PageHeader
        back={<Link to="/admin/orders">Back to orders</Link>}
        title="New phone or walk-in order"
        description="Prices, stock, discounts and delivery rules are checked by the same engine as the website."
      />
      <div className="flex flex-wrap items-start gap-5">
        <div className="flex min-w-0 flex-[3_1_560px] flex-col gap-5">
          <Section title="1. Order type">
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] gap-2.5" role="radiogroup" aria-label="Order source">
              {(["walkin", "phone"] as const).map((s) => (
                <Choice key={s} on={source === s} onClick={() => setSource(s)} title={s === "walkin" ? "Walk-in" : "Phone or WhatsApp order"} sub={s === "walkin" ? "At the counter" : "The customer called or messaged"} />
              ))}
            </div>
          </Section>

          <Section title="2. Customer">
            <CustomerPicker customer={customer} onChange={setCustomer} />
          </Section>

          <Section title="3. Items">
            <ProductPicker onAdd={(l) => setLines((xs) => (xs.some((x) => x.variant_id === l.variant_id) ? xs.map((x) => (x.variant_id === l.variant_id ? { ...x, quantity: Math.min(100, x.quantity + 1) } : x)) : [...xs, l]))} />
            {lines.length > 0 && (
              <ul className="mt-4 divide-y divide-line rounded-[14px] border-2 border-line">
                {lines.map((l) => {
                  const ql = (quote?.lines ?? []).find((x: any) => x.variant_id === l.variant_id);
                  return (
                    <li key={l.variant_id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                      <div className="min-w-0 flex-[1_1_200px]">
                        <div className="font-semibold">{l.product_name}</div>
                        <div className="text-[15px] text-muted">{l.variant_title}, {l.sku}, {rupees(l.price_paise)} each, {l.available} in stock</div>
                        {ql?.error && <div className="text-[15px] font-semibold text-red-text">{ql.error}</div>}
                      </div>
                      <label className="sr-only" htmlFor={`qty-${l.variant_id}`}>Quantity</label>
                      <input
                        id={`qty-${l.variant_id}`}
                        type="number"
                        min={1}
                        max={100}
                        className="input w-24"
                        value={l.quantity}
                        onChange={(e) => {
                          const q = Math.max(1, Math.min(100, Number(e.target.value) || 1));
                          setLines((xs) => xs.map((x) => (x.variant_id === l.variant_id ? { ...x, quantity: q } : x)));
                        }}
                      />
                      <span className="w-20 text-right font-semibold tabular-nums">{rupees(ql?.line_total_paise ?? l.price_paise * l.quantity)}</span>
                      <button className="btn-ghost w-11 px-0 text-red-deep" aria-label={`Remove ${l.product_name}`} onClick={() => setLines((xs) => xs.filter((x) => x.variant_id !== l.variant_id))}>✕</button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Section>

          <Section title="4. Pickup or delivery">
            <div className={`grid grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] gap-2.5 ${fulfillment === "delivery" ? "mb-4" : ""}`} role="radiogroup" aria-label="Fulfilment">
              {(["pickup", "delivery"] as const).map((f) => (
                <Choice key={f} on={fulfillment === f} onClick={() => setFulfillment(f)} title={f === "pickup" ? "Store pickup" : "Home delivery"} sub={f === "pickup" ? "Handed over or collected at the shop" : "Delivery area and fee rules apply"} />
              ))}
            </div>
            {fulfillment === "delivery" && (
              <div className="space-y-3">
                {savedAddresses.length > 0 && (
                  <fieldset className="space-y-2">
                    <legend className="label">Deliver to</legend>
                    {savedAddresses.map((a) => (
                      <label key={a.id} className={`flex cursor-pointer items-start gap-3 rounded-xl border-2 px-3.5 py-3 ${addressId === a.id ? "border-green bg-green-soft" : "border-line bg-white"}`}>
                        <input type="radio" name="addr" className="mt-0.5 h-5 w-5 shrink-0" checked={addressId === a.id} onChange={() => setAddressId(a.id)} />
                        <span>
                          <strong className="font-semibold">{a.name}</strong>, {a.line1}
                          {a.line2 ? `, ${a.line2}` : ""}, {a.city}, {a.state} {a.pincode}
                        </span>
                      </label>
                    ))}
                    <label className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border-2 px-3.5 py-3 font-semibold ${addressId === "new" ? "border-green bg-green-soft" : "border-line bg-white"}`}>
                      <input type="radio" name="addr" className="h-5 w-5 shrink-0" checked={addressId === "new"} onChange={() => setAddressId("new")} />
                      New address
                    </label>
                  </fieldset>
                )}
                {addressId === "new" && <AddressForm value={address} onChange={setAddress} />}
                {quote?.delivery?.zone_name && (
                  <p className="text-muted">
                    Zone: <strong className="font-semibold text-ink">{quote.delivery.zone_name}</strong>
                    {quote.delivery.estimated_window ? `, ${quote.delivery.estimated_window}` : ""}
                    {quote.delivery.min_order_paise ? `, minimum order ${rupees(quote.delivery.min_order_paise)}` : ""}
                  </p>
                )}
              </div>
            )}
          </Section>

          <Section title="5. Payment & notes">
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] gap-3.5">
              <Field label="Payment method">
                {(id) => (
                  <select id={id} className="input" value={payment} onChange={(e) => setPayment(e.target.value)}>
                    {Object.entries(PAYMENT_METHOD_LABEL).map(([k, v]) => (
                      <option key={k} value={k} disabled={(k === "razorpay" && quote && !quote.payment_options?.razorpay) || (k === "cod" && fulfillment === "delivery" && quote && !quote.payment_options?.cod)}>
                        {v}
                        {k === "razorpay" && quote && !quote.payment_options?.razorpay ? " (not configured)" : ""}
                        {k === "cod" && fulfillment === "delivery" && quote && !quote.payment_options?.cod ? " (not available here)" : ""}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              <Field label="Coupon code (optional)" error={quote?.coupon_error ?? null}>
                {(id) => <input id={id} className="input uppercase" maxLength={30} value={coupon} onChange={(e) => setCoupon(e.target.value.toUpperCase())} />}
              </Field>
            </div>
            <div className="mt-3.5 flex flex-col gap-3.5">
              {manual && <Checkbox checked={markPaid} onChange={setMarkPaid} label="Payment already collected in full" hint="Records the full amount as paid now. Leave unticked to collect later from the order page." />}
              {payment === "razorpay" && <p className="text-[15px] text-muted">The order waits for online payment; share the order link with the customer from the order page.</p>}
              <Field label="Customer note (optional)" hint="Printed on the invoice and visible to the customer.">
                {(id) => <textarea id={id} className="input min-h-16" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
              </Field>
              <Checkbox
                checked={consent}
                onChange={setConsent}
                label="Customer agreed to WhatsApp order updates"
                hint="Only tick if the customer clearly said yes. Record how they agreed — it is kept in the consent log."
              />
              {consent && (
                <Field label="How did they agree?" error={evidence && evidence.trim().length < 10 ? "At least 10 characters" : null}>
                  {(id) => <input id={id} className="input" maxLength={300} value={evidence} onChange={(e) => setEvidence(e.target.value)} placeholder="e.g. Said yes on phone call with Priya, 22 Dec" />}
                </Field>
              )}
            </div>
          </Section>
        </div>

        <div className="flex min-w-0 flex-[2_1_320px] flex-col gap-5 lg:sticky lg:top-4">
          <Section title="Summary" description="An estimate. The final price is worked out again when the order is created.">
            {!lines.length ? (
              <p className="text-muted">Add items to see totals.</p>
            ) : quoting && !quote ? (
              <Spinner label="Calculating…" />
            ) : (
              <div className="flex flex-col gap-2">
                {quoteError != null && <p className="font-semibold text-red-text">{describeError(quoteError)}</p>}
                {quote && (
                  <>
                    <SumRow label="Subtotal" value={rupees(quote.subtotal_paise)} />
                    {quote.discount_paise > 0 && <SumRow label={`Discount${quote.discounts?.length ? ` (${quote.discounts.map((d: any) => d.code ?? d.name).join(", ")})` : ""}`} value={`−${rupees(quote.discount_paise)}`} />}
                    {quote.gift && <SumRow label={`Free gift: ${quote.gift.product_name}`} value="₹0" />}
                    <SumRow label={fulfillment === "pickup" ? "Pickup" : "Delivery"} value={quote.delivery_fee_paise ? rupees(quote.delivery_fee_paise) : "Free"} />
                    <div className="flex flex-col gap-1 border-t border-line pt-2.5">
                      <SumRow label="Total" value={rupees(quote.total_paise)} strong />
                      <SumRow label="GST included" value={rupees(quote.tax_paise)} muted />
                    </div>
                    {quote.requires_rx_review && <Notice tone="warn">Contains prescription items — the order will wait for prescription review.</Notice>}
                    {(quote.errors ?? []).filter((e: string) => !/delivery PIN code/.test(e)).length > 0 && (
                      <ul className="list-disc space-y-1 pl-5 font-semibold text-red-text">
                        {(quote.errors as string[]).map((e) => <li key={e}>{e}</li>)}
                      </ul>
                    )}
                  </>
                )}
              </div>
            )}
            <div className="mt-4 flex flex-col gap-2.5">
              {!customer && <p className="text-[15px] text-muted">Choose or add a customer.</p>}
              {fulfillment === "delivery" && !addressValid && <p className="text-[15px] text-muted">Complete the delivery address.</p>}
              {submitError && <p className="font-semibold text-red-text" role="alert">{submitError}</p>}
              <button className="btn-primary min-h-[54px] w-full text-lg" disabled={!canSubmit} onClick={submit}>{busy ? "Creating order…" : "Create order"}</button>
            </div>
          </Section>
        </div>
      </div>
    </div>
  );
}

/** The design's choice card (as in "What kind of product is this?"): green outline and tint when chosen. */
function Choice({ on, onClick, title, sub }: { on: boolean; onClick: () => void; title: string; sub: string }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={on}
      onClick={onClick}
      className={`flex items-start gap-3 rounded-xl border-2 px-3.5 py-3 text-left ${on ? "border-green bg-green-soft" : "border-line bg-white hover:bg-mist"}`}
    >
      <span aria-hidden className={`mt-0.5 flex h-5 w-5 flex-none items-center justify-center rounded-full border-2 ${on ? "border-green" : "border-edge"}`}>
        {on && <span className="h-2.5 w-2.5 rounded-full bg-green" />}
      </span>
      <span>
        <strong className="block leading-tight font-semibold">{title}</strong>
        <span className="text-[15px] text-muted">{sub}</span>
      </span>
    </button>
  );
}

function SumRow({ label, value, strong, muted }: { label: string; value: string; strong?: boolean; muted?: boolean }) {
  return (
    <div className={`flex justify-between gap-3 ${strong ? "text-xl font-bold" : ""} ${muted ? "text-[15px] text-muted" : ""}`}>
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

function AddressForm({ value, onChange }: { value: Address; onChange: (a: Address) => void }) {
  const set = (k: keyof Address) => (e: React.ChangeEvent<HTMLInputElement>) => onChange({ ...value, [k]: e.target.value });
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-3.5">
      <Field label="Recipient name">{(id) => <input id={id} className="input" autoComplete="name" value={value.name} onChange={set("name")} />}</Field>
      <Field label="PIN code" error={value.pincode && !/^[1-9]\d{5}$/.test(value.pincode) ? "6-digit PIN code" : null}>
        {(id) => <input id={id} className="input" inputMode="numeric" maxLength={6} value={value.pincode} onChange={(e) => onChange({ ...value, pincode: e.target.value.replace(/\D/g, "") })} />}
      </Field>
      <Field label="House / flat, street" className="col-span-full">{(id) => <input id={id} className="input" value={value.line1} onChange={set("line1")} />}</Field>
      <Field label="Area / locality (optional)">{(id) => <input id={id} className="input" value={value.line2} onChange={set("line2")} />}</Field>
      <Field label="Landmark (optional)">{(id) => <input id={id} className="input" value={value.landmark} onChange={set("landmark")} />}</Field>
      <Field label="City">{(id) => <input id={id} className="input" value={value.city} onChange={set("city")} />}</Field>
      <Field label="State">{(id) => <input id={id} className="input" value={value.state} onChange={set("state")} />}</Field>
    </div>
  );
}

const EMPTY_NEW_CUSTOMER = { name: "", phone: "", email: "" };

function CustomerPicker({ customer, onChange }: { customer: any; onChange: (c: any) => void }) {
  const { can } = useSession();
  const [q, setQ] = useState("");
  const dq = useDebounced(q, 300);
  const [results, setResults] = useState<any[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState(EMPTY_NEW_CUSTOMER);
  const [found, setFound] = useState<string | null>(null);
  const { busy, run } = useRun();

  useEffect(() => {
    if (dq.trim().length < 2) {
      setResults(null);
      return;
    }
    let cancelled = false;
    adminApi
      .op<any>("list_customers", { q: dq.trim(), limit: 8 })
      .then((r) => !cancelled && setResults(r.items))
      .catch(() => !cancelled && setResults([]));
    return () => {
      cancelled = true;
    };
  }, [dq]);

  const select = async (id: number) => {
    const c = await run(() => adminApi.op<any>("get_customer", { id }));
    if (c) {
      onChange(c);
      setQ("");
      setResults(null);
    }
  };

  if (customer) {
    return (
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-[14px] bg-mist px-[18px] py-4">
        <div className="min-w-0">
          <div className="font-semibold">{customer.name}</div>
          <div>{phoneText(customer.phone_e164)}{customer.email ? `, ${customer.email}` : ""}</div>
          <div className="text-[15px] text-muted">
            {customer.order_count} previous orders, {rupees(customer.total_spent_paise)} spent
            {customer.consents && `, WhatsApp updates: ${customer.consents.order_updates ? "yes" : "no"}`}
          </div>
          {found && <p className="mt-1 text-[15px] font-semibold text-red-text">{found}</p>}
        </div>
        <button className="btn-secondary" onClick={() => { onChange(null); setFound(null); }}>Change</button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {!creating ? (
        <>
          <div>
            <label className="label" htmlFor="cust-q">Search by mobile number or name</label>
            <input id="cust-q" className="input" type="search" autoComplete="off" placeholder="98XXXXXXXX or name" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          {results && (
            <ul className="divide-y divide-line overflow-hidden rounded-[14px] border-2 border-line">
              {results.length === 0 && <li className="px-4 py-3 text-muted">No customer found.</li>}
              {results.map((c) => (
                <li key={c.id}>
                  <button className="flex min-h-11 w-full flex-wrap items-center justify-between gap-x-3 px-4 py-2.5 text-left hover:bg-mist" onClick={() => select(c.id)} disabled={busy}>
                    <span>
                      <span className="font-semibold">{c.name}</span> <span className="text-muted">{c.phone_e164}</span>
                    </span>
                    <span className="text-[15px] text-muted">{c.order_count} orders{c.city ? `, ${c.city}` : ""}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {can("customers:write") && (
            <button
              className="min-h-11 self-start font-semibold text-green underline underline-offset-4"
              onClick={() => {
                setCreating(true);
                const digits = q.replace(/\D/g, "");
                setForm({ name: digits.length >= 10 ? "" : q.trim(), phone: digits.length >= 10 ? digits : "", email: "" });
              }}
            >
              Add a new customer
            </button>
          )}
        </>
      ) : (
        <form
          className="grid grid-cols-[repeat(auto-fit,minmax(min(180px,100%),1fr))] gap-3.5"
          onSubmit={async (e) => {
            e.preventDefault();
            const r = await run(() => adminApi.op<any>("create_customer", { name: form.name.trim(), phone: form.phone.trim(), email: form.email.trim() || null }));
            if (r) {
              setFound(r.existing ? `Existing customer found for this number — using “${r.customer.name}”. No duplicate was created.` : null);
              onChange(r.customer);
              setCreating(false);
            }
          }}
        >
          <Field label="Name">{(id) => <input id={id} className="input" required maxLength={100} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
          <Field label="Mobile (+91)">{(id) => <input id={id} className="input" required inputMode="tel" maxLength={16} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="98XXXXXXXX" />}</Field>
          <Field label="Email (optional)">{(id) => <input id={id} className="input" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />}</Field>
          <div className="col-span-full flex flex-wrap gap-2.5">
            <button className="btn-primary" disabled={busy || !isDirty(EMPTY_NEW_CUSTOMER, form)}>{busy ? "Saving…" : "Save customer"}</button>
            <button type="button" className="btn-secondary" onClick={() => setCreating(false)}>Back to search</button>
          </div>
          <p className="col-span-full text-[15px] text-muted">If the number already exists, the existing customer is used — no duplicates.</p>
        </form>
      )}
    </div>
  );
}

function ProductPicker({ onAdd }: { onAdd: (l: Line) => void }) {
  const [q, setQ] = useState("");
  const dq = useDebounced(q, 300);
  const [results, setResults] = useState<any[] | null>(null);
  const [open, setOpen] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (dq.trim().length < 2) {
      setResults(null);
      return;
    }
    let cancelled = false;
    adminApi
      .op<any>("list_products", { q: dq.trim(), status: "published", limit: 8 })
      .then((r) => !cancelled && setResults(r.items))
      .catch(() => !cancelled && setResults([]));
    return () => {
      cancelled = true;
    };
  }, [dq]);

  const openProduct = async (id: number) => {
    setLoading(true);
    try {
      setOpen(await adminApi.op("get_product", { id }));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <label className="label" htmlFor="prod-q">Find product by name, brand, SKU or barcode</label>
      <input id="prod-q" className="input" type="search" autoComplete="off" value={q} onChange={(e) => { setQ(e.target.value); setOpen(null); }} placeholder="e.g. Pedigree 3 kg" />
      {loading && <Spinner />}
      {open ? (
        <div className="overflow-hidden rounded-[14px] border-2 border-line">
          <div className="flex items-center justify-between gap-2 border-b border-line bg-mist py-1 pr-1 pl-4">
            <span className="font-semibold">{open.name}</span>
            <button className="btn-ghost" onClick={() => setOpen(null)}>Back</button>
          </div>
          <ul className="divide-y divide-line">
            {(open.variants as any[]).filter((v) => v.is_active).map((v) => (
              <li key={v.id} className="flex items-center justify-between gap-3 px-4 py-3">
                <span className="min-w-0">
                  <span className="font-semibold">{v.title}</span> <span className="text-[15px] text-muted">{v.sku}</span>
                  <span className="block text-[15px] text-muted">{rupees(v.price_paise)}{v.mrp_paise > v.price_paise ? ` (MRP ${rupees(v.mrp_paise)})` : ""}, {v.available} available</span>
                </span>
                <button
                  className="btn-secondary shrink-0"
                  disabled={v.available <= 0}
                  onClick={() => onAdd({ variant_id: v.id, quantity: 1, product_name: open.name, variant_title: v.title, sku: v.sku, price_paise: v.price_paise, available: v.available, medicine_class: open.medicine_class })}
                >
                  {v.available <= 0 ? "Out of stock" : "Add"}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        results && (
          <ul className="divide-y divide-line overflow-hidden rounded-[14px] border-2 border-line">
            {results.length === 0 && <li className="px-4 py-3 text-muted">No published product matches.</li>}
            {results.map((p) => (
              <li key={p.id}>
                <button className="flex w-full items-center gap-3.5 px-4 py-2.5 text-left hover:bg-mist" onClick={() => openProduct(p.id)}>
                  <Thumb src={p.primary_image_url} alt={p.name} brand={p.brand} />
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold">{p.name}</span>
                    <span className="block text-[15px] text-muted">{[p.brand, `from ${rupees(p.min_price_paise)}`, `${p.available_qty ?? 0} in stock`].filter(Boolean).join(", ")}</span>
                  </span>
                  {p.medicine_class !== "ordinary" && <StatusBadge status={p.medicine_class} />}
                </button>
              </li>
            ))}
          </ul>
        )
      )}
    </div>
  );
}
