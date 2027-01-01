import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { Pack, packLook } from "../../art/Pack";
import { ApiError, storeApi } from "../../lib/api";
import { orderStatusLabel, rupees } from "../../lib/format";
import { Alert, ErrorState, MedicineBadge, Spinner } from "../components/bits";
import { PrescriptionUpload } from "../components/PrescriptionUpload";
import { displayH1, displayH2, isTodayIst, NoticeBand, pill, PrefsCard, PrefsCardLocked, shortWhen, textLink } from "../components/TrackKit";
import { payOnline } from "../checkout-utils";
import { useStoreData, whatsappLink } from "../config";
import { errorMessage, useDocumentMeta, useFetch } from "../hooks";
import type { MeResponse, OrderView, RazorpayInit } from "../types";

/** The five steps of the design's timeline (pickup orders reuse the last two as "ready" / "collected"). */
const FLOW = ["placed", "confirmed", "processing", "out_for_delivery", "delivered"] as const;
const STOPPED = ["cancelled", "return_requested", "returned"];
const CASH_LIKE = ["cod", "cash", "upi_manual", "card_manual"];

const PAYMENT_LABEL: Record<string, string> = {
  unpaid: "Not paid yet",
  pending: "Payment pending",
  paid: "Paid",
  partially_paid: "Partly paid",
  refunded: "Refunded",
  partially_refunded: "Partly refunded",
  failed: "Payment failed",
};

/** Progress line from the design: reached steps green, later steps grey, a stop in red. */
const STEP_DONE = "border-green text-ink";
const STEP_TODO = "border-edge text-muted";
const STEP_STOP = "border-red-text text-ink";

interface Step {
  key: string;
  label: string;
  when: string | null;
  state: "done" | "todo" | "stop";
  current: boolean;
  extra?: string | null;
}

export default function OrderPage() {
  const { number = "" } = useParams();
  const [params] = useSearchParams();
  const token = params.get("t");
  const placed = params.get("placed") === "1";
  const payFlag = params.get("pay");
  const { config } = useStoreData();
  const { data: o, error, loading, reload } = useFetch(`order:${number}:${token}`, () => storeApi.get<OrderView>(`/orders/${encodeURIComponent(number)}`, { t: token }));
  // Who is signed in (if anyone): decides whether the preferences card can be changed here.
  const me = useFetch(o ? "me" : null, () => storeApi.get<MeResponse>("/me"));
  const [payBusy, setPayBusy] = useState(false);
  const [payMsg, setPayMsg] = useState<{ tone: "info" | "warn" | "danger" | "success"; text: string } | null>(null);
  useDocumentMeta(`Order ${number}`);

  if (loading && !o)
    return (
      <div className="gutter py-16">
        <Spinner label="Loading your order…" />
      </div>
    );
  if (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403))
      return (
        <NoticeBand
          title="This order link has expired"
          actions={
            <Link to={`/account?next=${encodeURIComponent(`/order/${number}`)}`} className={pill.pink}>
              Verify my phone number
            </Link>
          }
        >
          {error.message}
        </NoticeBand>
      );
    if (error instanceof ApiError && error.status === 404)
      return (
        <NoticeBand
          title="Order not found"
          actions={
            <>
              <Link to="/account" className={pill.pink}>
                Track another order
              </Link>
              <Link to="/" className={pill.light}>
                Go home
              </Link>
            </>
          }
        >
          We couldn't find order {number}. Check the link in your WhatsApp message.
        </NoticeBand>
      );
    return (
      <div className="gutter py-10">
        <ErrorState error={error} onRetry={reload} title="Couldn't load your order" />
      </div>
    );
  }
  if (!o) return null;

  const pickup = o.fulfillment_type === "pickup";
  const stopped = STOPPED.includes(o.status);
  const isOnlinePending = o.payment_method === "razorpay" && o.status === "pending_payment";
  const expired = !!o.payment_expires_at && new Date(o.payment_expires_at).getTime() < Date.now();
  const codDue = CASH_LIKE.includes(o.payment_method) && !["cancelled", "returned"].includes(o.status) ? Math.max(0, o.total_paise - o.amount_paid_paise) : 0;
  const wa = whatsappLink(config?.store.whatsapp_number, `Hi, I need help with my order ${o.order_number}.`);
  const stepLabel = (s: string) => (s === "placed" ? "Order placed" : orderStatusLabel(s, o.fulfillment_type));

  // When each status was (last) reached, from the order's status history.
  const reached = new Map(o.history.map((h) => [h.to_status, h.created_at] as const));
  const timeOf = (s: string) => reached.get(s) ?? (s === "placed" && o.placed_at && o.status !== "pending_payment" ? o.placed_at : null) ?? (s === "delivered" ? o.delivered_at : null);

  let steps: Step[];
  if (stopped) {
    // Cancelled / returned: show what actually happened, ending with the stop.
    const before = FLOW.filter((s) => timeOf(s)).map<Step>((s) => ({ key: s, label: stepLabel(s), when: timeOf(s), state: "done", current: false }));
    const after = o.history.filter((h) => STOPPED.includes(h.to_status)).map<Step>((h, i) => ({ key: `${h.to_status}-${i}`, label: stepLabel(h.to_status), when: h.created_at, state: "stop", current: false }));
    steps = [...before, ...(after.length ? after : [{ key: o.status, label: stepLabel(o.status), when: null, state: "stop" as const, current: false }])];
    steps[steps.length - 1]!.current = true;
  } else {
    const idx = o.status === "completed" ? FLOW.length - 1 : FLOW.indexOf(o.status as (typeof FLOW)[number]);
    steps = FLOW.map((s, i) => ({
      key: s,
      label: stepLabel(s),
      when: i <= idx ? timeOf(s) : null,
      state: i <= idx ? "done" : "todo",
      current: i === idx,
      extra: s === "out_for_delivery" && o.status === "out_for_delivery" ? [o.driver_name && `With ${o.driver_name}`, o.tracking_number && `Tracking ${o.tracking_number}`].filter(Boolean).join(" · ") || null : null,
    }));
  }

  let headline = o.status === "placed" ? "Order placed" : orderStatusLabel(o.status, o.fulfillment_type);
  if (o.status === "out_for_delivery" && !pickup && isTodayIst(reached.get("out_for_delivery"))) headline += " today";
  const showWindow = !!o.estimated_window && !stopped && !["delivered", "completed", "pending_payment"].includes(o.status) && !(pickup && o.status === "out_for_delivery");
  const sentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

  const payNow = async () => {
    if (!token) {
      setPayMsg({ tone: "warn", text: "Open this order from the link in your WhatsApp message (or contact us) to pay online." });
      return;
    }
    setPayBusy(true);
    setPayMsg(null);
    try {
      const init = await storeApi.post<RazorpayInit>(`/orders/${encodeURIComponent(o.order_number)}/pay`, { t: token });
      const r = await payOnline(o.order_number, init);
      if (r.kind === "paid") setPayMsg({ tone: "success", text: "Payment received. Thank you!" });
      else if (r.kind === "pending") setPayMsg({ tone: "info", text: `${r.message} This page will update once the payment is confirmed.` });
      await reload();
    } catch (e) {
      setPayMsg({ tone: "danger", text: errorMessage(e) });
    } finally {
      setPayBusy(false);
    }
  };

  // Money: what's left to pay in cash, or what was paid.
  const paidSome = o.amount_paid_paise > 0;
  const final = isOnlinePending
    ? { label: "To pay online", amount: o.total_paise }
    : codDue > 0
      ? { label: pickup ? "Cash to pay at pickup" : "Cash to pay on delivery", amount: codDue }
      : !stopped && paidSome && o.amount_paid_paise >= o.total_paise
        ? { label: "Paid", amount: o.total_paise }
        : { label: "Total", amount: o.total_paise };
  const methodLabel = o.payment_method === "razorpay" ? "Online payment (Razorpay)" : o.payment_method === "cod" ? (pickup ? "Pay at the store" : "Cash on delivery") : o.payment_method === "cash" ? "Cash" : o.payment_method.replace(/_/g, " ");

  const signedIn = me.data?.customer ?? null;
  const ownsOrder = !!signedIn && !!me.data?.orders?.some((x) => x.order_number === o.order_number);
  const addr = o.shipping_address;
  const alerts = [
    payFlag === "dismissed" && isOnlinePending && <Alert tone="warn">Payment was not completed. You can pay now: your items are held until the time shown above.</Alert>,
    payFlag === "pending" && isOnlinePending && <Alert tone="info">We're confirming your payment with the bank. This usually takes a minute; refresh this page shortly.</Alert>,
    payFlag === "error" && isOnlinePending && <Alert tone="warn">We couldn't open the payment window. Please try “Pay now” above.</Alert>,
    payMsg && <Alert tone={payMsg.tone}>{payMsg.text}</Alert>,
  ].filter(Boolean);

  // Cancellation is a request to the shop (there is no self-service cancel): offered until the order leaves.
  const canAskCancel = !stopped && !["out_for_delivery", "delivered", "completed"].includes(o.status);
  const waCancel = canAskCancel ? whatsappLink(config?.store.whatsapp_number, `Hi, I'd like to cancel my order ${o.order_number}.`) : null;
  const done = ["delivered", "completed"].includes(o.status);

  return (
    <div className="gutter pt-11 pb-[clamp(56px,6vw,88px)]">
      <div className="shell">
        <div className="flex flex-wrap items-start justify-between gap-x-10 gap-y-5">
          <div className="min-w-0">
            {placed && !stopped && (
              <p className="mt-0 mb-3 text-[16px] font-medium text-green-mid" role="status">
                Thank you, {o.customer_name.split(" ")[0]}! {isOnlinePending ? "Your order is created. Complete the payment to confirm it." : "Your order is placed."} Bookmark this page to track it.
              </p>
            )}
            <h1 className={displayH1}>{headline}</h1>
            <p className="mt-3 mb-0 text-[16px] text-ink-soft">
              Order {o.order_number}.{showWindow && ` ${sentence(o.estimated_window!)}`}
              {isOnlinePending && o.payment_expires_at && (expired ? " The payment window has expired. Please place a new order." : ` Pay by ${shortWhen(o.payment_expires_at)} to confirm it.`)}
            </p>
          </div>
          {((isOnlinePending && !expired) || wa) && (
            <div className="flex flex-wrap gap-3 pt-1">
              {isOnlinePending && !expired && (
                <button type="button" className={pill.ink} onClick={() => void payNow()} disabled={payBusy}>
                  {payBusy ? "Opening payment…" : `Pay ${rupees(o.total_paise)} now`}
                </button>
              )}
              {wa && (
                <a href={wa} target="_blank" rel="noopener noreferrer" className={pill.outline}>
                  Message the shop
                </a>
              )}
            </div>
          )}
        </div>

        <ol className="m-0 mt-9 grid list-none grid-cols-[repeat(auto-fit,minmax(min(150px,100%),1fr))] gap-y-5 p-0" aria-label="Order progress">
          {steps.map((s) => (
            <li key={s.key} aria-current={s.current ? "step" : undefined} className={`border-t-[3px] pt-3.5 pr-3 text-[15px] ${s.state === "done" ? STEP_DONE : s.state === "stop" ? STEP_STOP : STEP_TODO}`}>
              <strong className="block font-medium">{s.label}</strong>
              <span className={s.state === "todo" ? "" : "text-ink-soft"}>{s.state === "todo" ? "Not yet" : s.when ? shortWhen(s.when) : "Done"}</span>
              {s.extra && <span className="block text-[14px] text-muted">{s.extra}</span>}
            </li>
          ))}
        </ol>

        {alerts.length > 0 && <div className="mt-8 flex flex-col gap-3">{alerts.map((a, i) => <div key={i}>{a}</div>)}</div>}

        <div className="mt-12 grid items-start gap-x-[72px] gap-y-12 min-[960px]:grid-cols-[minmax(0,1fr)_minmax(0,0.93fr)]">
          <section aria-labelledby="order-items" className="flex min-w-0 flex-col gap-6">
            {o.rx_review_status === "pending" && !stopped && <PrescriptionUpload key={o.prescriptions_uploaded ?? 0} orderNumber={o.order_number} token={token} alreadyUploaded={(o.prescriptions_uploaded ?? 0) > 0} />}
            {o.rx_review_status === "approved" && <Alert tone="success">Prescription approved by our team.</Alert>}
            {o.rx_review_status === "rejected" && <Alert tone="danger">We couldn't approve the prescription for this order. Our team will contact you about a refund or alternatives.</Alert>}

            <h2 id="order-items" className={displayH2}>
              Items in this order
            </h2>
            <ul className="m-0 -mt-1 flex list-none flex-col gap-5 p-0">
              {o.items.map((it, i) => {
                const look = packLook({ id: it.product_name, name: it.product_name, text: it.variant_title });
                return (
                  <li key={i} className="flex items-center gap-[18px]">
                    <div className="flex aspect-[84/104] w-[84px] flex-none items-center justify-center rounded-[4px] bg-mist p-2.5">
                      {it.image_url ? (
                        <img src={it.image_url} alt="" width={64} height={84} loading="lazy" decoding="async" className="block h-full w-full object-contain mix-blend-multiply" />
                      ) : (
                        <Pack {...look} title={it.product_name} size={it.variant_title} rx={it.medicine_class === "prescription"} />
                      )}
                    </div>
                    <div className="flex min-w-0 flex-1 flex-col items-start gap-0.5 text-[15px]">
                      <span className="text-[16px] font-medium">{it.product_name}</span>
                      <span className="text-ink-soft">
                        {it.variant_title}, quantity {it.quantity}
                        {it.quantity > 1 && ` · ${rupees(it.unit_price_paise)} each`}
                      </span>
                      <MedicineBadge cls={it.medicine_class} />
                    </div>
                    <strong className={`shrink-0 text-[15px] font-semibold ${it.is_gift ? "text-green" : ""}`}>{it.is_gift ? "Free gift" : rupees(it.line_total_paise)}</strong>
                  </li>
                );
              })}
            </ul>

            <div className="border-t border-line pt-5">
              <dl className="m-0 flex flex-col gap-2 text-[15px]">
                <Row k="Subtotal" v={rupees(o.subtotal_paise)} />
                {o.discount_paise > 0 && <Row k="Discount" v={`−${rupees(o.discount_paise)}`} />}
                <Row k={pickup ? "Pickup" : "Delivery"} v={o.delivery_fee_paise ? rupees(o.delivery_fee_paise) : "Free"} />
                {final.label !== "Total" && final.label !== "Paid" && final.amount !== o.total_paise && <Row k="Total" v={rupees(o.total_paise)} />}
                {paidSome && codDue > 0 && <Row k="Already paid" v={`−${rupees(o.amount_paid_paise)}`} />}
                <Row k={final.label} v={rupees(final.amount)} big />
                {stopped && paidSome && <Row k="Paid" v={rupees(o.amount_paid_paise)} />}
              </dl>
              <p className="mt-2.5 mb-0 text-[14px] text-muted">
                {methodLabel} · {PAYMENT_LABEL[o.payment_status] ?? o.payment_status.replace(/_/g, " ")}
                {codDue > 0 && " · cash or UPI accepted"}. Prices include GST of {rupees(o.tax_paise, { decimals: true })}.
              </p>
            </div>

            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] gap-6 border-t border-line pt-6 text-[15px]">
              <div>
                <strong className="mb-1 block font-semibold">{pickup ? (stopped ? "Pickup from" : done ? "Collected from" : "Collect from") : stopped ? "Delivery address" : done ? "Delivered to" : "Delivering to"}</strong>
                {pickup ? (
                  <address className="whitespace-pre-line text-ink-soft not-italic">{config?.checkout.pickup_address || config?.store.address || "Our shop"}</address>
                ) : addr ? (
                  <address className="leading-relaxed text-ink-soft not-italic">
                    {addr.name && <span className="block">{addr.name}</span>}
                    {addr.line1 && <span className="block">{addr.line1}</span>}
                    {addr.line2 && <span className="block">{addr.line2}</span>}
                    {addr.landmark && <span className="block">{/^near\b/i.test(addr.landmark) ? addr.landmark : `Near ${addr.landmark}`}</span>}
                    <span className="block">
                      {[addr.city, addr.state].filter(Boolean).join(", ")} {addr.pincode}
                    </span>
                  </address>
                ) : (
                  <span className="block text-muted">No address on this order</span>
                )}
                <span className="mt-1 block text-[14px] text-muted">{!pickup && addr?.name ? o.customer_phone : `${o.customer_name}, ${o.customer_phone}`}</span>
              </div>
              <div className="flex flex-col items-start gap-2">
                <strong className="font-semibold">Need something else?</strong>
                {waCancel && (
                  <a href={waCancel} target="_blank" rel="noopener noreferrer" className={`${textLink} py-1`}>
                    Request a cancellation
                  </a>
                )}
                {wa && (
                  <a href={wa} target="_blank" rel="noopener noreferrer" className={`${textLink} py-1`}>
                    Ask about this order on WhatsApp
                  </a>
                )}
                <Link to="/account" className={`${textLink} py-1`}>
                  See all your orders
                </Link>
              </div>
            </div>
            {me.data && !signedIn && (
              <p className="m-0 text-[14px] text-muted">
                To see your other orders,{" "}
                <Link to="/account" className={textLink}>
                  verify your number on WhatsApp
                </Link>
                .
              </p>
            )}
          </section>

          {ownsOrder && me.data?.consents ? <PrefsCard initial={me.data.consents} /> : me.data ? <PrefsCardLocked signInHref={signedIn ? "/account" : `/account?next=${encodeURIComponent(`/order/${o.order_number}`)}`} /> : <div aria-hidden />}
        </div>
      </div>
    </div>
  );
}

function Row({ k, v, big = false }: { k: string; v: string; big?: boolean }) {
  return (
    <div className={`flex justify-between gap-4 ${big ? "pt-1.5 text-[18px] font-semibold" : ""}`}>
      <dt>{k}</dt>
      <dd className="m-0 text-right">{v}</dd>
    </div>
  );
}
