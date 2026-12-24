import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ApiError, storeApi } from "../../lib/api";
import { newIdempotencyKey, rupees } from "../../lib/format";
import { Alert, ErrorState, Spinner } from "../components/bits";
import { CouponForm, DisplayH2, Receipt, ReceiptLines, useLineProducts } from "../components/CartReceipt";
import { QuoteTotals } from "../components/OrderSummary";
import { Turnstile } from "../components/Turnstile";
import { type CartLine, MAX_LINE_QTY, useCart } from "../cart";
import { EMAIL_RE, fieldErrorsFrom, INDIAN_STATES, normalizeIndianMobile, payOnline, withQuery } from "../checkout-utils";
import { useStoreData } from "../config";
import { clearSessionValue, errorMessage, isPinPrompt, PIN_RE, sessionValue, useDocumentMeta, useFetch, useQuote } from "../hooks";
import { sendHeldRx } from "../rxStore";
import type { CheckoutResponse, PincodeResult, Quote } from "../types";

const KEY_STORAGE = "ps_checkout_key";
const FORM_STORAGE = "ps_checkout_form_v1";

/**
 * Consent: nothing is preselected. Order-update messages are transactional but still need the
 * customer's opt-in for WhatsApp (the backend records "Checkbox ticked on checkout form").
 */
const DEFAULT_CONSENTS = { order_updates: false, reminders: false, marketing: false };

interface FormState {
  name: string;
  phone: string;
  email: string;
  pincode: string;
  city: string;
  state: string;
  line1: string;
  /** "Landmark or delivery note" in the design; sent as the order's customer note. */
  note: string;
}

const EMPTY: FormState = { name: "", phone: "", email: "", pincode: "", city: "", state: "", line1: "", note: "" };
/** Form fields in page order (first error gets focus). */
const FIELDS: (keyof FormState)[] = ["name", "phone", "email", "pincode", "city", "state", "line1", "note"];

function loadForm(pin: string): FormState {
  try {
    // Session-only (not localStorage): contact details don't persist on shared devices.
    const raw = sessionStorage.getItem(FORM_STORAGE);
    const saved = raw ? (JSON.parse(raw) as Partial<FormState> & { line2?: string; landmark?: string }) : {};
    const f: FormState = { ...EMPTY };
    for (const k of FIELDS) if (typeof saved[k] === "string") f[k] = saved[k];
    // Earlier versions of this form had separate area / landmark fields.
    if (saved.line2 && !f.line1.includes(saved.line2)) f.line1 = [f.line1, saved.line2].filter(Boolean).join(", ");
    if (saved.landmark && !f.note.includes(saved.landmark)) f.note = [`Near ${saved.landmark}`, f.note].filter(Boolean).join(". ");
    if (!f.pincode && pin) f.pincode = pin;
    return f;
  } catch {
    return { ...EMPTY, pincode: pin };
  }
}

type PaymentMethod = "cod" | "razorpay";

/** The method actually used: the customer's choice if the quote allows it, else the first allowed. */
function effectivePayment(choice: PaymentMethod | null, q: Quote | null): PaymentMethod | null {
  const o = q?.payment_options;
  if (!o) return null;
  if (choice === "cod" && o.cod) return "cod";
  if (choice === "razorpay" && o.razorpay) return "razorpay";
  return o.razorpay ? "razorpay" : o.cod ? "cod" : null;
}

/** Quote problems the customer must fix before the order can be placed (not form validation). */
function quoteProblems(q: Quote, cart: CartLine[], fulfillment: "delivery" | "pickup") {
  const lineErrors = q.lines.filter((l) => l.error);
  const missing = cart.filter((l) => !q.lines.some((x) => x.variant_id === l.variant_id));
  const notServiceable = fulfillment === "delivery" && q.delivery.serviceable === false;
  // Shown elsewhere: PIN prompt (form validation), unknown items and line errors (on the lines), PIN coverage (under the PIN).
  const other = q.errors.filter((m) => !isPinPrompt(m) && !m.startsWith("Item #") && !m.startsWith("Sorry, we do not deliver") && !lineErrors.some((l) => m.endsWith(l.error ?? "\u0000")));
  const reason =
    lineErrors.length || missing.length
      ? "Fix the items marked in your cart"
      : notServiceable
        ? "Enter a PIN code we deliver to"
        : q.coupon_error
          ? "Remove the coupon to continue"
          : (other[0] ?? null);
  return { other, reason };
}

const INPUT =
  "box-border h-12 w-full min-w-0 rounded-[4px] border border-edge bg-white px-4 text-[15px] font-normal text-ink placeholder:text-faint focus:border-green focus:outline-none aria-[invalid=true]:border-red-text";
const TWO = "grid grid-cols-[repeat(auto-fit,minmax(min(230px,100%),1fr))] gap-x-4 gap-y-5";

function Field({ id, label, optional, error, children, className = "" }: { id: string; label: string; optional?: boolean; error?: string; children: ReactNode; className?: string }) {
  return (
    <div className={`flex min-w-0 flex-col gap-2 ${className}`}>
      <label htmlFor={id} className="text-[14px] font-medium text-ink">
        {label}
        {optional && <span className="font-normal text-muted"> (optional)</span>}
      </label>
      {children}
      {error && (
        <p id={`${id}-err`} className="m-0 text-[14px] leading-snug text-red-text">
          {error}
        </p>
      )}
    </div>
  );
}

/** Radio card (selected: green outline on pale green) or a plain checkbox row, as in the design. */
function Option({ type = "radio", name, checked, onChange, label, children, card = true }: { type?: "radio" | "checkbox"; name?: string; checked: boolean; onChange: (v: boolean) => void; label: ReactNode; children?: ReactNode; card?: boolean }) {
  const look = !card ? "py-2" : checked ? "rounded-[4px] border border-green bg-green-soft px-5 py-[18px]" : "rounded-[4px] border border-edge bg-white px-5 py-[18px] hover:border-faint";
  return (
    <label className={`flex cursor-pointer items-start gap-3.5 text-[15px] leading-[1.6] ${look}`}>
      <input type={type} name={name} checked={checked} onChange={(e) => onChange(e.target.checked)} className="m-0 mt-[2px] h-[22px] w-[22px] flex-none accent-green" />
      <span className="min-w-0 text-ink-soft">
        <strong className="block font-semibold text-ink">{label}</strong>
        {children}
      </span>
    </label>
  );
}

export default function CheckoutPage() {
  const { lines, meta, setMeta, clear } = useCart();
  const { config } = useStoreData();
  const navigate = useNavigate();
  const formId = useId();
  const ids = { details: useId(), delivery: useId(), when: useId(), pay: useId(), wa: useId(), cart: useId() };
  useDocumentMeta("Checkout");

  const [form, setForm] = useState<FormState>(() => loadForm(meta.pincode));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [general, setGeneral] = useState<string | null>(null);
  // "Remind me on WhatsApp" ticked on a product page carries over as the refill-reminder choice.
  const [consents, setConsents] = useState(() => ({ ...DEFAULT_CONSENTS, reminders: !!meta.refill }));
  const [payChoice, setPayChoice] = useState<PaymentMethod | null>(null);
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileReset, setTurnstileReset] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [stage, setStage] = useState<string | null>(null);
  const [priceChanged, setPriceChanged] = useState(false);
  /** The quote the order was placed with, kept on screen while the cart is cleared and payment opens. */
  const [frozen, setFrozen] = useState<Quote | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const fulfillment = meta.fulfillment;
  const pickupEnabled = !!config?.checkout.pickup_enabled;
  const maxQty = config?.checkout.max_qty_per_line ?? MAX_LINE_QTY;
  const { quote, error: quoteError, loading: quoteLoading, refresh, setQuote, fresh, pricedCoupon } = useQuote(lines, { pincode: form.pincode, coupon: meta.coupon, fulfillment });
  const view = frozen ?? quote;
  const lineProducts = useLineProducts((view?.lines ?? []).map((l) => l.product_slug));

  // Live PIN coverage + COD availability (same lookup as the product page's PIN checker).
  const pinComplete = PIN_RE.test(form.pincode);
  const pinCheck = useFetch(pinComplete ? `pin:${form.pincode}` : null, async () => ({ pin: form.pincode, ...(await storeApi.get<PincodeResult>(`/pincode/${form.pincode}`)) }));
  const pinInfo = pinCheck.data && pinCheck.data.pin === form.pincode ? pinCheck.data : null;

  useEffect(() => {
    try {
      sessionStorage.setItem(FORM_STORAGE, JSON.stringify(form));
    } catch {
      /* ignore */
    }
  }, [form]);

  // Keep the cart's remembered PIN in sync once it's valid.
  useEffect(() => {
    if (PIN_RE.test(form.pincode) && form.pincode !== meta.pincode) setMeta({ pincode: form.pincode });
  }, [form.pincode, meta.pincode, setMeta]);

  // A remembered "pickup" choice is dropped if the shop has since turned pickup off.
  useEffect(() => {
    if (config && !config.checkout.pickup_enabled && fulfillment === "pickup") setMeta({ fulfillment: "delivery" });
  }, [config, fulfillment, setMeta]);

  // Most orders are local: start the State field on the shop's own state when it's a real one.
  useEffect(() => {
    const s = config?.store.state;
    if (s && INDIAN_STATES.includes(s)) setForm((f) => (f.state ? f : { ...f, state: s }));
  }, [config?.store.state]);

  if (!lines.length && !submitting) return <EmptyCart />;

  const set = (k: keyof FormState) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    let v = e.target.value;
    if (k === "pincode") v = v.replace(/\D/g, "").slice(0, 6);
    setForm((f) => ({ ...f, [k]: v }));
    if (errors[k]) setErrors((x) => ({ ...x, [k]: "" }));
  };
  const inputProps = (k: keyof FormState) => ({
    id: `${formId}-${k}`,
    name: k,
    value: form[k],
    onChange: set(k),
    "aria-invalid": !!errors[k] || undefined,
    "aria-describedby": errors[k] ? `${formId}-${k}-err` : undefined,
  });

  const validate = (): Record<string, string> => {
    const e: Record<string, string> = {};
    if (form.name.trim().length < 2) e.name = "Enter your full name";
    if (!normalizeIndianMobile(form.phone)) e.phone = "Enter a valid 10-digit Indian mobile number";
    if (form.email.trim() && !EMAIL_RE.test(form.email.trim())) e.email = "Enter a valid email or leave it blank";
    if (fulfillment === "delivery") {
      if (!PIN_RE.test(form.pincode)) e.pincode = "Enter a valid 6-digit PIN code";
      if (form.city.trim().length < 2) e.city = "Enter your city";
      if (form.state.trim().length < 2) e.state = "Select your state";
      if (form.line1.trim().length < 3) e.line1 = "Enter house / flat number, street and area";
    }
    return e;
  };

  const focusField = (k: string) => formRef.current?.querySelector<HTMLElement>(`[name="${k}"]`)?.focus();

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    if (submitting) return;
    setGeneral(null);
    setPriceChanged(false);
    const v = validate();
    setErrors(v);
    const firstBad = FIELDS.find((k) => v[k]);
    if (firstBad) {
      focusField(firstBad);
      return;
    }
    // Never place an order against a quote that's still catching up with the cart.
    const q = quote && fresh && !quoteLoading ? quote : await refresh();
    if (!q) {
      setGeneral("We couldn't price your order. Check your connection and try again.");
      return;
    }
    const block = quoteProblems(q, lines, fulfillment).reason;
    if (block) {
      setGeneral(block);
      return;
    }
    const payment = effectivePayment(payChoice, q);
    if (!payment) {
      setGeneral("No payment method is available for this order. Please contact us.");
      return;
    }
    if (config?.turnstile_site_key && !turnstileToken) {
      setGeneral("Please complete the security check.");
      return;
    }

    const phone = normalizeIndianMobile(form.phone)!;
    const idempotency_key = sessionValue(KEY_STORAGE, () => newIdempotencyKey("web"));
    const body = {
      items: lines.map((l) => ({ variant_id: l.variant_id, quantity: l.quantity })),
      customer: { name: form.name.trim(), phone, email: form.email.trim() || null },
      fulfillment,
      address:
        fulfillment === "delivery"
          ? { name: form.name.trim(), line1: form.line1.trim(), line2: null, landmark: null, city: form.city.trim(), state: form.state.trim(), pincode: form.pincode }
          : undefined,
      payment_method: payment,
      coupon_code: meta.coupon || null,
      consents,
      customer_note: form.note.trim() || null,
      idempotency_key,
      expected_total_paise: q.total_paise,
      turnstile_token: turnstileToken ?? undefined,
    };

    setSubmitting(true);
    setFrozen(q);
    setStage("Placing your order…");
    let res: CheckoutResponse;
    try {
      res = await storeApi.post<CheckoutResponse>("/checkout", body);
    } catch (e) {
      setSubmitting(false);
      setFrozen(null);
      setStage(null);
      setTurnstileReset((n) => n + 1);
      if (e instanceof ApiError) {
        const d = e.details as { quote?: Quote; issues?: unknown } | undefined;
        if (e.code === "CONFLICT" && d?.quote) {
          setQuote(d.quote);
          setPriceChanged(true);
          return;
        }
        if (e.code === "CONFLICT") {
          // Key reused with different details: start a fresh attempt.
          clearSessionValue(KEY_STORAGE);
          setGeneral("Please review your details and place the order again.");
          return;
        }
        if (e.code === "VALIDATION_ERROR" && d?.quote) setQuote(d.quote);
        const mapped = fieldErrorsFrom(e.details, e.message);
        // Only fields this form shows can carry an error; anything else is said near the button.
        const shown = fulfillment === "delivery" ? FIELDS : FIELDS.filter((k) => !["pincode", "city", "state", "line1"].includes(k));
        const fields: Record<string, string> = {};
        const leftover: string[] = [];
        for (const [k, msg] of Object.entries(mapped.fields)) (shown.includes(k as keyof FormState) ? (fields[k] = msg) : leftover.push(msg));
        setErrors(fields);
        setGeneral(mapped.general ?? (leftover[0] || null));
        const first = FIELDS.find((k) => fields[k]);
        if (first) focusField(first);
        return;
      }
      setGeneral(errorMessage(e));
      return;
    }

    // The order exists now: clear the cart and this attempt's key whatever happens with payment.
    clearSessionValue(KEY_STORAGE);
    clearSessionValue(FORM_STORAGE);
    clear();
    const orderUrl = res.order_url || `/order/${res.order_number}`;

    // Prescriptions added on product pages go to the new order now; if one fails, the order page asks for it.
    const rxProducts = [...new Set(q.lines.filter((l) => l.medicine_class === "prescription").map((l) => l.product_id))];
    if (rxProducts.length) {
      setStage("Sending your prescription…");
      await sendHeldRx(res.order_number, orderUrl, rxProducts);
    }

    if (res.payment_method === "razorpay" && res.status === "pending_payment") {
      if (res.payment) {
        setStage("Opening secure payment…");
        try {
          const r = await payOnline(res.order_number, res.payment);
          navigate(withQuery(orderUrl, r.kind === "paid" ? { placed: "1" } : { placed: "1", pay: r.kind }), { replace: true });
        } catch {
          navigate(withQuery(orderUrl, { placed: "1", pay: "error" }), { replace: true });
        }
        return;
      }
      navigate(withQuery(orderUrl, { placed: "1", pay: "error" }), { replace: true });
      return;
    }
    navigate(withQuery(orderUrl, { placed: "1" }), { replace: true });
  };

  const payment = effectivePayment(payChoice, view);
  const opts = view?.payment_options;
  const problems = view ? quoteProblems(view, submitting ? [] : lines, fulfillment) : null;
  const codHere = !!config?.checkout.cod_enabled && !!pinInfo?.zone?.cod_available;

  // PIN status line under the PIN / City row (design: green when we deliver, red when we don't).
  let pinStatus: { tone: "ok" | "bad" | "muted"; text: string } | null = null;
  if (fulfillment === "delivery" && form.pincode) {
    if (!PIN_RE.test(form.pincode)) pinStatus = form.pincode.length < 6 ? { tone: "muted", text: "Enter a 6-digit PIN code." } : { tone: "bad", text: "That isn't a valid PIN code." };
    else if (!pinInfo) pinStatus = pinCheck.error ? null : { tone: "muted", text: `Checking delivery to ${form.pincode}…` };
    else if (pinInfo.serviceable)
      pinStatus = {
        tone: "ok",
        text: codHere ? "We deliver here, and cash on delivery is available." : config?.checkout.cod_enabled ? "We deliver here. Cash on delivery isn't available for this PIN code." : "We deliver here.",
      };
    else pinStatus = { tone: "bad", text: pickupEnabled ? "We don’t deliver here yet. Choose shop pickup instead." : "We don’t deliver here yet. Try another PIN code." };
  }

  const zone = pinInfo?.serviceable ? pinInfo.zone : undefined;
  // Refill reminder timing the shop has set for what's in the cart (design: "about 10 days, message two days early").
  const refillLines = (view?.lines ?? []).flatMap((l) => {
    const r = lineProducts[l.product_slug]?.variants.find((v) => v.id === l.variant_id)?.reminder;
    return r ? [`${l.product_name}: about ${r.days} days, message ${r.lead_days === 1 ? "a day" : `${r.lead_days} days`} early`] : [];
  });
  const deliverySub = (zone && [zone.estimated_window, zone.delivery_notes].filter(Boolean).join(". ")) || "To your address";

  return (
    <div className="flex w-full flex-1 min-[961px]:bg-[linear-gradient(90deg,#fff_50%,#f2f2ef_50%)]">
    <div className="mx-auto flex w-full max-w-[1440px] flex-1 flex-wrap items-stretch bg-white">
      <form id={formId} ref={formRef} onSubmit={submit} noValidate className="box-border flex min-w-0 flex-[999_1_560px] flex-col gap-12 px-[clamp(16px,5vw,72px)] pt-11 pb-16">
        <div>
          <h1 className="m-0 text-[clamp(28px,2.6vw,34px)] leading-tight font-semibold tracking-[-0.015em]">Checkout</h1>
          <p className="mt-2 mb-0 text-[15px] text-ink-soft">No account or password. We link orders to your mobile number.</p>
        </div>

        <section aria-labelledby={ids.details} className="flex flex-col gap-5">
          <DisplayH2 id={ids.details}>Your details</DisplayH2>
          <div className={TWO}>
            <Field id={`${formId}-name`} label="Full name" error={errors.name}>
              <input {...inputProps("name")} className={INPUT} autoComplete="name" maxLength={100} required />
            </Field>
            <Field id={`${formId}-phone`} label="Mobile number" error={errors.phone}>
              <span className="flex gap-2">
                <span className="flex h-12 items-center rounded-[4px] bg-mist px-3.5 text-[15px] font-medium" aria-hidden>
                  +91
                </span>
                <input {...inputProps("phone")} className={INPUT} type="tel" inputMode="tel" autoComplete="tel-national" maxLength={16} required />
              </span>
            </Field>
          </div>
          <Field id={`${formId}-email`} label="Email" optional error={errors.email}>
            <input {...inputProps("email")} className={INPUT} type="email" autoComplete="email" maxLength={200} />
          </Field>
        </section>

        <section aria-labelledby={ids.delivery} className="flex flex-col gap-5">
          <DisplayH2 id={ids.delivery}>{fulfillment === "pickup" ? "Pickup" : "Delivery"}</DisplayH2>
          {fulfillment === "delivery" ? (
            <>
              <div className={TWO}>
                <Field id={`${formId}-pincode`} label="PIN code" error={errors.pincode}>
                  <input {...inputProps("pincode")} className={INPUT} inputMode="numeric" autoComplete="postal-code" maxLength={6} required />
                </Field>
                <Field id={`${formId}-city`} label="City" error={errors.city}>
                  <input {...inputProps("city")} className={INPUT} autoComplete="address-level2" maxLength={80} required />
                </Field>
                <Field id={`${formId}-state`} label="State" error={errors.state}>
                  <select {...inputProps("state")} className={INPUT} autoComplete="address-level1" required>
                    <option value="">Select state</option>
                    {INDIAN_STATES.map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </Field>
              </div>
              <div role="status" aria-live="polite" className={`-mt-1 text-[15px] empty:-mt-5 ${pinStatus?.tone === "ok" ? "font-medium text-green-mid" : pinStatus?.tone === "bad" ? "font-medium text-red-text" : "text-muted"}`}>
                {pinStatus?.text}
              </div>
              <Field id={`${formId}-line1`} label="House, street and area" error={errors.line1}>
                <input {...inputProps("line1")} className={INPUT} autoComplete="street-address" maxLength={200} required />
              </Field>
            </>
          ) : (
            <p className="m-0 text-[15px] text-ink-soft">
              Pick up from <strong className="font-semibold text-ink">{config?.checkout.pickup_address || config?.store.address}</strong>. We’ll let you know when your order is ready.
            </p>
          )}
          <Field id={`${formId}-note`} label={fulfillment === "delivery" ? "Landmark or delivery note" : "Note for the shop"} optional error={errors.note}>
            <input {...inputProps("note")} className={INPUT} maxLength={500} />
          </Field>
          {pickupEnabled ? (
            <>
              <div id={ids.when} className="-mb-2 text-[14px] font-medium">
                Delivery or pickup
              </div>
              <div role="radiogroup" aria-labelledby={ids.when} className="grid grid-cols-[repeat(auto-fit,minmax(min(240px,100%),1fr))] gap-4">
                <Option name="fulfillment" checked={fulfillment === "delivery"} onChange={() => setMeta({ fulfillment: "delivery" })} label="Deliver to my address">
                  {deliverySub}
                </Option>
                <Option name="fulfillment" checked={fulfillment === "pickup"} onChange={() => setMeta({ fulfillment: "pickup" })} label="Pick up from the shop">
                  {config?.checkout.pickup_address || config?.store.address || "Collect from our shop"}
                </Option>
              </div>
            </>
          ) : (
            zone &&
            deliverySub !== "To your address" && (
              <p className="m-0 text-[15px] text-ink-soft">
                <strong className="block text-[14px] font-medium text-ink">When we deliver</strong>
                {deliverySub}
              </p>
            )
          )}
        </section>

        <section aria-labelledby={ids.pay} className="flex flex-col gap-4">
          <DisplayH2 id={ids.pay}>Payment</DisplayH2>
          {!view ? (
            <p className="m-0 text-[15px] text-muted">Payment options appear once your order is priced.</p>
          ) : !opts?.cod && !opts?.razorpay ? (
            <Alert tone="warn">No payment method is available for this {fulfillment === "pickup" ? "order" : "address"}. {pickupEnabled && fulfillment === "delivery" ? "Try shop pickup or contact us." : "Please contact us."}</Alert>
          ) : (
            <div role="radiogroup" aria-labelledby={ids.pay} className="flex flex-col gap-4">
              {opts?.razorpay && (
                <Option name="payment" checked={payment === "razorpay"} onChange={() => setPayChoice("razorpay")} label="UPI, card or net banking">
                  You’ll pay securely on Razorpay
                </Option>
              )}
              {opts?.cod && (
                <Option name="payment" checked={payment === "cod"} onChange={() => setPayChoice("cod")} label={fulfillment === "pickup" ? "Pay at the shop" : "Cash on delivery"}>
                  {fulfillment === "pickup" ? "Cash or UPI when you collect" : "Pay the driver by cash or UPI"}
                </Option>
              )}
            </div>
          )}
          {view && !opts?.cod && opts?.razorpay && config?.checkout.cod_enabled && fulfillment === "delivery" && view.delivery.serviceable && <p className="m-0 text-[14px] text-muted">Cash on delivery isn’t available for this PIN code.</p>}
        </section>

        {view?.requires_rx_review && (
          <section className="rounded-[4px] border border-line bg-mist px-5 py-4 text-[15px] leading-relaxed text-ink-soft" aria-label="Prescription">
            <strong className="block font-semibold text-ink">A vet’s prescription is required</strong>
            Your cart has a prescription-only item. A prescription you added on the product page is sent with the order; if not, you can upload it privately on the order page. We hold the order until an authorised person has checked it.
          </section>
        )}

        <section aria-labelledby={ids.wa} className="flex flex-col gap-1.5">
          <DisplayH2 id={ids.wa}>WhatsApp messages</DisplayH2>
          <p className="mt-0.5 mb-2 text-[15px] text-ink-soft">All optional. Change them any time from your order link, or reply STOP.</p>
          <Option type="checkbox" card={false} checked={consents.order_updates} onChange={(v) => setConsents((c) => ({ ...c, order_updates: v }))} label="Order updates">
            {fulfillment === "pickup" ? "Confirmed and ready to collect" : "Confirmed, out for delivery and delivered"}
          </Option>
          <Option type="checkbox" card={false} checked={consents.reminders} onChange={(v) => setConsents((c) => ({ ...c, reminders: v }))} label="Refill reminders">
            {refillLines.length ? `${refillLines.slice(0, 2).join("; ")}${refillLines.length > 2 ? ` and ${refillLines.length - 2} more` : ""}` : "A heads-up when your pet’s food or supplies are likely to run low"}
          </Option>
          <Option type="checkbox" card={false} checked={consents.marketing} onChange={(v) => setConsents((c) => ({ ...c, marketing: v }))} label="Offers">
            Occasional discounts from the shop
          </Option>
        </section>

        <Turnstile siteKey={config?.turnstile_site_key} onToken={setTurnstileToken} resetKey={turnstileReset} />
      </form>

      <aside aria-labelledby={ids.cart} className="box-border min-w-0 flex-[1_1_400px] bg-mist px-[clamp(16px,4vw,56px)] pt-11 pb-12">
        <Receipt>
          <DisplayH2 id={ids.cart}>Your cart</DisplayH2>
          {!view ? (
            quoteError ? <ErrorState error={quoteError} onRetry={() => void refresh()} title="Couldn't price your cart" /> : <Spinner label="Checking prices and stock…" />
          ) : (
            <>
              <ReceiptLines quote={view} maxQty={maxQty} locked={submitting} stale={quoteLoading} />
              <CouponForm quote={view} pricedCoupon={pricedCoupon} locked={submitting} />
              <QuoteTotals quote={view} stale={(quoteLoading || !fresh) && !submitting} />
              {quoteError && !quoteLoading && !submitting ? (
                <Alert tone="warn">
                  We couldn’t update your total.{" "}
                  <button type="button" className="border-0 bg-transparent p-0 font-semibold text-ink underline" onClick={() => void refresh()}>
                    Try again
                  </button>
                </Alert>
              ) : null}
              {problems?.other.map((m) => (
                <Alert key={m} tone="warn">
                  {m}
                </Alert>
              ))}
              {priceChanged && (
                <Alert tone="warn">
                  Prices or delivery fees changed since you last saw your cart. The new total is <strong>{rupees(view.total_paise)}</strong>. Please check it and place your order again.
                </Alert>
              )}
              {general && <Alert tone="danger">{general}</Alert>}
              {problems?.reason && !submitting ? (
                <button type="button" disabled className="min-h-[54px] rounded-[4px] border-0 bg-sage-deep px-4 py-3 text-[16px] font-semibold text-ink-soft">
                  {problems.reason}
                </button>
              ) : (
                <button
                  type="submit"
                  form={formId}
                  disabled={submitting}
                  aria-busy={submitting || quoteLoading}
                  className="min-h-[54px] rounded-[4px] border-0 bg-green px-4 py-3 text-center text-[16px] font-semibold text-white transition-colors hover:bg-green-deep disabled:cursor-wait disabled:opacity-80 motion-reduce:transition-none"
                >
                  {submitting ? (stage ?? "Please wait…") : payment === "cod" ? `Place order · ${rupees(view.total_paise)}` : `Pay ${rupees(view.total_paise)}`}
                </button>
              )}
              <span className="text-[14px] leading-relaxed text-muted">
                By placing the order you accept the{" "}
                <Link to="/policies/terms" className="text-ink underline underline-offset-2">
                  terms
                </Link>{" "}
                and{" "}
                <Link to="/policies/privacy" className="text-ink underline underline-offset-2">
                  privacy policy
                </Link>
                .
              </span>
            </>
          )}
        </Receipt>
      </aside>

      {submitting && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-white/70 backdrop-blur-sm" role="status" aria-live="assertive">
          <div className="flex items-center gap-3 rounded-[6px] border border-line bg-white px-6 py-4 shadow-[0_12px_40px_rgba(27,31,29,0.14)]">
            <span className="h-5 w-5 animate-spin rounded-full border-[3px] border-green border-t-transparent motion-reduce:animate-none" aria-hidden />
            <span className="font-semibold">{stage ?? "Please wait…"}</span>
          </div>
        </div>
      )}
    </div>
    </div>
  );
}

/** Empty cart: a short note and a way back to the shop. */
function EmptyCart() {
  return (
    <div className="gutter flex flex-1 items-start justify-center pt-16 pb-20">
      <div className="flex w-full max-w-[480px] flex-col items-center gap-4 rounded-[6px] bg-mist px-6 py-12 text-center">
        <h1 className="m-0 text-[28px] leading-tight font-semibold">Your cart is empty</h1>
        <p className="m-0 text-[15px] text-ink-soft">Find what your pet needs, then come back here to check out.</p>
        <Link to="/shop" className="mt-1 inline-flex h-12 items-center rounded-[4px] bg-green px-8 text-[15px] font-semibold text-white no-underline hover:bg-green-deep">
          Start shopping
        </Link>
      </div>
    </div>
  );
}
