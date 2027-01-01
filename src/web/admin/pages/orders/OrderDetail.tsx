import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router";
import { Pack, packLook } from "../../../art/Pack";
import { adminApi } from "../../../lib/api";
import { rupees } from "../../../lib/format";
import { Icon } from "../../icons";
import { useSession } from "../../session";
import { ErrorBanner, Notice, Spinner, StatusBadge, useAsync } from "../../ui";
import { PAYMENT_METHOD_LABEL, SOURCE_LABEL, useRun } from "../_ops/common";
import { CodPanel, DeliveryInfoModal, type Order, paymentText, phoneText, PrescriptionPanel, RefundModal, statusText, transitionLabel, TransitionModal } from "./orderPanels";

/*
 * Order page: a top bar (back to orders, Refund, Return, more), the order number with its statuses, then
 * a fulfilment card (items and the next step), a payment card, the prescription, and a timeline with a
 * staff comment box; the customer, their note, the address and the channel sit in a column on the right.
 */

const PILL = "inline-flex h-10 items-center justify-center gap-1.5 rounded-full border border-line bg-white px-4 font-semibold whitespace-nowrap text-ink no-underline hover:bg-mist disabled:cursor-not-allowed disabled:opacity-50";
const PILL_DARK = "inline-flex h-10 items-center justify-center gap-1.5 rounded-full bg-green px-4 font-semibold whitespace-nowrap text-white hover:bg-green-deep disabled:cursor-not-allowed disabled:opacity-50";
const PILL_ICON = "inline-flex h-10 w-10 items-center justify-center rounded-full border border-line bg-white text-ink hover:bg-mist";
const MUTED = "text-muted";
const IST = "Asia/Kolkata";

const longDate = (iso: string) => {
  const d = new Date(iso);
  return `${d.toLocaleDateString("en-IN", { timeZone: IST, day: "numeric", month: "long", year: "numeric" })} at ${d.toLocaleTimeString("en-IN", { timeZone: IST, hour: "numeric", minute: "2-digit", hour12: true })}`;
};
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { timeZone: IST, hour: "numeric", minute: "2-digit", hour12: true });
const dayOf = (iso: string) => {
  const d = new Date(iso);
  const sameYear = d.toLocaleDateString("en-IN", { timeZone: IST, year: "numeric" }) === new Date().toLocaleDateString("en-IN", { timeZone: IST, year: "numeric" });
  return d.toLocaleDateString("en-IN", { timeZone: IST, day: "numeric", month: "long", ...(sameYear ? {} : { year: "numeric" }) });
};

/** "customer:33" → "Customer", "system" → "System", "mcp:…" → "AI assistant"; staff stay as they are. */
function who(label: string | null | undefined) {
  if (!label) return "Someone";
  if (/^customer(:|$)/i.test(label)) return "Customer";
  if (/^system$/i.test(label)) return "System";
  if (/^mcp(:|$)/i.test(label)) return "AI assistant";
  return label;
}

const PROVIDER: Record<string, string> = { razorpay: "Razorpay", cod: "Cash on delivery", manual: "Recorded by staff" };
/** "Cash on delivery (cash)", "Razorpay (upi)". */
const payVia = (p: any) => `${PROVIDER[p.provider] ?? p.provider}${p.method ? ` (${p.method})` : ""}`;
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ");

function paymentTitle(o: Order) {
  const s = String(o.payment_status ?? "");
  if (s === "unpaid" && o.payment_method === "cod") return o.cod_outstanding_paise > 0 ? "Payment due on delivery" : "Unpaid";
  const map: Record<string, string> = { paid: "Paid", unpaid: "Unpaid", partially_paid: "Partly paid", pending: "Payment pending", failed: "Payment failed", refunded: "Refunded", partially_refunded: "Partly refunded" };
  return map[s] ?? (s ? s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ") : "Payment");
}

/* ── small icons (20 px, line style like the admin's sidebar icons) ── */
const svg = (d: ReactNode, size = 20) => (
  <svg width={size} height={size} viewBox="0 0 20 20" className="flex-none" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d}
  </svg>
);
const I = {
  back: svg(<path d="M12 4 L6 10 L12 16" />),
  box: svg(<path d="M3 6.5 L10 3 L17 6.5 V14 L10 17.5 L3 14Z M3 6.5 L10 10 L17 6.5 M10 10 V17.5" />),
  card: svg(<path d="M2.5 5 H17.5 V15 H2.5Z M2.5 8.5 H17.5 M5.5 12 H9" />),
  pin: svg(<path d="M10 17.5 C10 17.5 15.5 12.2 15.5 8.2 A5.5 5.5 0 0 0 4.5 8.2 C4.5 12.2 10 17.5 10 17.5Z M10 10 A1.8 1.8 0 1 0 10 6.4 A1.8 1.8 0 1 0 10 10Z" />, 16),
  clock: svg(<path d="M10 17 A7 7 0 1 0 10 3 A7 7 0 1 0 10 17Z M10 6.5 V10 L12.5 11.5" />, 18),
  cart: svg(<path d="M2.5 3.5 H4.5 L6.5 13 H15 L16.8 6.5 H5.4 M7.5 16.5 H7.6 M14 16.5 H14.1" />, 18),
  pencil: svg(<path d="M13.5 3.5 L16.5 6.5 L7 16 H4 V13Z M11.5 5.5 L14.5 8.5" />, 18),
  dots: svg(
    <g fill="currentColor" stroke="none">
      <circle cx="4.5" cy="10" r="1.6" />
      <circle cx="10" cy="10" r="1.6" />
      <circle cx="15.5" cy="10" r="1.6" />
    </g>,
  ),
};

export default function OrderDetail() {
  const { id } = useParams();
  const orderId = Number(id);
  const { can, session } = useSession();
  const res = useAsync(() => adminApi.op<Order>("get_order", { order_id: orderId }), [orderId]);
  const custId = (res.data?.customer_id as number | undefined) ?? null;
  const customer = useAsync(() => (custId && can("customers:read") ? adminApi.op<any>("get_customer", { id: custId }) : Promise.resolve(null)), [custId]);
  const [transitionTo, setTransitionTo] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [deliveryOpen, setDeliveryOpen] = useState(false);
  const [refundOpen, setRefundOpen] = useState(false);

  const reload = async () => {
    setConflict(false);
    await res.reload();
  };

  if (!Number.isFinite(orderId)) return <ErrorBanner error={new Error("Invalid order id")} />;
  if (res.loading && !res.data) return <Spinner label="Loading order…" />;
  if (res.error && !res.data)
    return (
      <div className="mx-auto w-full max-w-[1120px]">
        <TopBar />
        <ErrorBanner error={res.error} onRetry={res.reload} />
      </div>
    );

  const o = res.data!;
  const items = (o.items ?? []) as any[];
  const refundable = (o.amount_paid_paise ?? 0) - (o.amount_refunded_paise ?? 0);
  const pickup = o.fulfillment_type === "pickup";
  const regulated = !!o.has_regulated_items || items.some((i) => i.medicine_class && i.medicine_class !== "ordinary");
  const lateNote = ((o.notes ?? []) as any[]).find((n) => n.author === "system" && /arrived after the order/.test(n.note));
  const transitions = (o.allowed_transitions ?? []) as string[];
  const forward = transitions.filter((t) => !["cancelled", "return_requested"].includes(t));
  const canWrite = can("orders:write");
  const open = !["cancelled", "returned", "completed"].includes(o.status);
  const itemCount = items.reduce((n, i) => n + Number(i.quantity ?? 0), 0);

  const more: MenuItem[] = [{ label: "Print invoice", href: `/api/admin/orders/${o.id}/invoice` }];
  if (canWrite && transitions.includes("cancelled")) more.push({ label: transitionLabel("cancelled", o.status, o.fulfillment_type), danger: true, onSelect: () => setTransitionTo("cancelled") });

  return (
    <div className="mx-auto w-full max-w-[1120px]">
      <TopBar>
        {can("refunds:request") && refundable > 0 && (
          <button type="button" className={PILL} onClick={() => setRefundOpen(true)}>
            Refund
          </button>
        )}
        {canWrite && transitions.includes("return_requested") && (
          <button type="button" className={PILL} onClick={() => setTransitionTo("return_requested")}>
            Return
          </button>
        )}
        <MoreMenu items={more} />
      </TopBar>

      <header className="mb-5 flex flex-col gap-1.5">
        <h1 className="m-0 flex flex-wrap items-center gap-x-3 gap-y-2 text-[30px] leading-tight font-bold tracking-[-0.02em]">
          <span className="break-all">{o.order_number}</span>
          <span className="flex flex-wrap gap-1.5 text-base font-normal tracking-normal">
            <StatusBadge status={o.payment_status} label={paymentTitle(o)} />
            <StatusBadge status={o.status} label={statusText(o.status, o.fulfillment_type)} />
            {o.rx_review_status === "pending" && <span className="badge bg-peach text-ink">Prescription check</span>}
          </span>
        </h1>
        <p className="m-0 text-ink-soft">
          {longDate(o.placed_at)} from {SOURCE_LABEL[o.source] ?? o.source}
        </p>
      </header>

      {conflict && (
        <Notice tone="danger">
          <span className="flex flex-wrap items-center justify-between gap-2">
            <span>This order was changed by someone else (or a payment arrived) since you opened it. Reload to see the latest before trying again.</span>
            <button className="btn-secondary" onClick={reload}>
              Reload order
            </button>
          </span>
        </Notice>
      )}
      <ErrorBanner error={res.error} onRetry={res.reload} />
      {o.rx_review_status === "pending" && (
        <Notice tone="warn">
          <strong className="font-semibold">Prescription review pending.</strong> This order contains prescription-only items and cannot be confirmed, packed or dispatched until an authorised person approves the prescription.
        </Notice>
      )}
      {o.rx_review_status === "rejected" && (
        <Notice tone="danger">
          <strong className="font-semibold">Prescription rejected.</strong> This order must not be fulfilled.
        </Notice>
      )}
      {regulated && o.rx_review_status !== "pending" && <Notice tone="info">Contains regulated (medicine) items. They are excluded from discounts and WhatsApp messages never name them.</Notice>}
      {(o.refund_due_paise > 0 || lateNote) && (
        <Notice tone="danger">
          <strong className="font-semibold">Money to return: {rupees(o.refund_due_paise || refundable)}.</strong>{" "}
          {lateNote ? lateNote.note : `The order is ${statusText(o.status, o.fulfillment_type).toLowerCase()} but payment is still held.`}{" "}
          {can("refunds:request") && (
            <button className="font-semibold underline underline-offset-4" onClick={() => setRefundOpen(true)}>
              Start refund
            </button>
          )}
        </Notice>
      )}
      {o.status === "pending_payment" && o.payment_expires_at && <Notice tone="info">Waiting for online payment. Stock is held until {longDate(o.payment_expires_at)}; the order is cancelled automatically if unpaid.</Notice>}

      <div className="flex flex-wrap items-start gap-6">
        <div className="flex min-w-0 flex-[999_1_560px] flex-col gap-6">
          {/* Fulfilment: where the order is, its items, and the next step */}
          <Card
            icon={I.box}
            title={statusText(o.status, o.fulfillment_type)}
            meta={pickup ? "Store pickup" : "Home delivery"}
            actions={
              canWrite && (
                <>
                  {open && !pickup && (
                    <button type="button" className={PILL} onClick={() => setDeliveryOpen(true)}>
                      {o.tracking_number || o.driver_name ? "Edit delivery" : "Add delivery details"}
                    </button>
                  )}
                  {/* The main next step (the first one) sits last, in the dark button. */}
                  {[...forward.slice(1), ...forward.slice(0, 1)].map((t) => (
                    <button key={t} type="button" className={t === forward[0] ? PILL_DARK : PILL} onClick={() => setTransitionTo(t)}>
                      {transitionLabel(t, o.status, o.fulfillment_type)}
                    </button>
                  ))}
                </>
              )
            }
          >
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line py-3">
              <span className="flex items-center gap-2 text-ink-soft">
                <span className="text-ink">{I.clock}</span>
                {o.delivered_at ? `${pickup ? "Collected" : "Delivered"} ${longDate(o.delivered_at)}` : o.estimated_window || "No delivery window yet"}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-[8px] bg-mist px-2.5 py-1 text-[14px] font-medium">
                {I.pin}
                {pickup ? "Shop pickup" : o.pincode ? `PIN ${o.pincode}` : "Delivery"}
              </span>
            </div>
            {!pickup && (o.driver_name || o.tracking_number) && (
              <p className="m-0 border-b border-line py-2.5 text-[15px] text-ink-soft">
                {o.driver_name && <>Driver: {o.driver_name}{o.driver_phone ? `, ${phoneText(o.driver_phone)}` : ""}</>}
                {o.driver_name && o.tracking_number && " · "}
                {o.tracking_number && <>Tracking: {o.tracking_number}</>}
              </p>
            )}
            <ul className="m-0 list-none p-0">
              {items.map((i) => (
                <ItemRow key={i.id} item={i} />
              ))}
            </ul>
          </Card>

          {/* Payment */}
          <Card icon={I.card} title={paymentTitle(o)} meta={PAYMENT_METHOD_LABEL[o.payment_method] ?? o.payment_method}>
            <div className="flex flex-col gap-2.5 py-3.5">
              <Line label="Subtotal" detail={`${itemCount} item${itemCount === 1 ? "" : "s"}`} value={rupees(o.subtotal_paise)} />
              {o.discount_paise > 0 && <Line label="Discount" detail={(o.discounts ?? []).some((d: any) => d.amount_paise > 0) ? (o.discounts as any[]).filter((d) => d.amount_paise > 0).map((d) => d.code ?? "Automatic").join(", ") : undefined} value={`−${rupees(o.discount_paise)}`} />}
              <Line label={pickup ? "Pickup" : "Delivery"} detail={pickup ? "Collected from the shop" : o.estimated_window || undefined} value={o.delivery_fee_paise ? rupees(o.delivery_fee_paise) : "Free"} />
              <Line label="Total" value={rupees(o.total_paise)} strong />
              <Line label="GST included" value={rupees(o.tax_paise)} muted />
            </div>
            <div className="flex flex-col gap-2.5 border-t border-line py-3.5">
              <Line label="Paid" value={rupees(o.amount_paid_paise)} />
              {o.amount_refunded_paise > 0 && <Line label="Refunded" value={`−${rupees(o.amount_refunded_paise)}`} />}
              {o.cod_outstanding_paise > 0 && <Line label="To collect" value={rupees(o.cod_outstanding_paise)} strong />}
              <span className="text-[15px] text-muted">{paymentText(o)}</span>
            </div>
            {o.cod_outstanding_paise > 0 && can("payments:write") && (
              <div className="border-t border-line py-3.5">
                <h3 className="m-0 mb-2.5 font-semibold">Collect payment</h3>
                <CodPanel key={o.version + ":" + o.amount_paid_paise} order={o} onDone={reload} />
              </div>
            )}
            {((o.payments ?? []) as any[]).length > 0 && (
              <ul className="m-0 flex list-none flex-col border-t border-line p-0">
                {(o.payments as any[]).map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-line py-3 last:border-b-0">
                    <span className="min-w-0">
                      <span className="font-semibold tabular-nums">{rupees(p.amount_paise)}</span>{" "}
                      <span className="text-[15px] text-muted">
                        {payVia(p)}
                        {p.collected_by ? `, by ${p.collected_by}` : ""}, {longDate(p.collected_at ?? p.created_at)}
                      </span>
                      {p.provider_payment_id && <span className="block font-mono text-sm break-all text-muted">{p.provider_payment_id}</span>}
                      {p.error_description && <span className="block text-[15px] font-semibold text-red-text">{p.error_description}</span>}
                    </span>
                    <StatusBadge status={p.status} />
                  </li>
                ))}
              </ul>
            )}
            {((o.refunds ?? []) as any[]).length > 0 && (
              <ul className="m-0 flex list-none flex-col border-t border-line p-0">
                {(o.refunds as any[]).map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-line py-3 last:border-b-0">
                    <span>
                      <span className="font-semibold tabular-nums">Refund −{rupees(r.amount_paise)}</span>{" "}
                      <span className="text-[15px] text-muted">
                        {r.method}, {r.reason}, {longDate(r.created_at)}
                      </span>
                    </span>
                    <StatusBadge status={r.status === "processed" ? "done" : r.status} label={r.status} />
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {(o.requires_rx_review || (o.prescriptions ?? []).length > 0) && (
            <Card icon={<Icon name="prescription" size={20} />} title="Prescription" meta={o.rx_review_status ? sentence(String(o.rx_review_status)) : undefined}>
              <div className="py-3.5">
                <PrescriptionPanel order={o} onDone={reload} />
              </div>
            </Card>
          )}

          <Timeline order={o} canComment={canWrite} me={session?.user.name || session?.user.email || ""} onDone={reload} />
        </div>

        {/* Right column: who, their note, where, and how the order came in */}
        <aside className="flex min-w-0 flex-[1_1_300px] flex-col rounded-[16px] border border-line bg-white px-5" aria-label="Order details">
          <Side title="Customer">
            {o.customer_id && can("customers:read") ? (
              <Link to={`/admin/customers/${o.customer_id}`} className="text-[17px] font-semibold text-ink underline-offset-4 hover:underline">
                {o.customer_name}
              </Link>
            ) : (
              <span className="text-[17px] font-semibold">{o.customer_name}</span>
            )}
            {customer.data && (
              <span className="mt-2 flex items-center gap-2 text-ink-soft">
                {I.cart}
                {customer.data.order_count} order{customer.data.order_count === 1 ? "" : "s"}
              </span>
            )}
            <div className="mt-3 flex flex-col gap-1">
              {o.customer_phone && !String(o.customer_phone).includes("•") ? (
                <a href={`tel:${o.customer_phone}`} className="font-semibold text-green underline-offset-4 hover:underline">
                  {phoneText(o.customer_phone)}
                </a>
              ) : (
                o.customer_phone && <span>{o.customer_phone}</span>
              )}
              {o.customer_email && <span className="break-all text-ink-soft">{o.customer_email}</span>}
              <span className="text-[15px] text-muted">WhatsApp reminders: {o.reminder_opt_in ? "opted in" : "not opted in"}</span>
              {can("messages:read") && o.customer_phone && (
                <Link to="/admin/inbox" className="self-start text-[15px] font-semibold text-green underline-offset-4 hover:underline">
                  WhatsApp inbox
                </Link>
              )}
            </div>
          </Side>

          <Side title="Notes">{o.customer_note ? <p className="m-0 whitespace-pre-wrap">{o.customer_note}</p> : <p className={`m-0 ${MUTED}`}>No notes from the customer</p>}</Side>

          <Side
            title={pickup ? "Pickup" : "Shipping address"}
            action={
              canWrite && open && !pickup ? (
                <button type="button" className="-mr-2 inline-flex h-9 w-9 items-center justify-center rounded-[8px] text-ink-soft hover:bg-mist" aria-label="Edit delivery details" onClick={() => setDeliveryOpen(true)}>
                  {I.pencil}
                </button>
              ) : undefined
            }
          >
            <Address order={o} />
          </Side>

          <Side title="Channel information">
            <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
              <dt className={MUTED}>Channel</dt>
              <dd className="m-0">{SOURCE_LABEL[o.source] ?? o.source}</dd>
              <dt className={MUTED}>Placed by</dt>
              <dd className="m-0 break-all">{who(o.created_by)}</dd>
              <dt className={MUTED}>Payment</dt>
              <dd className="m-0">{PAYMENT_METHOD_LABEL[o.payment_method] ?? o.payment_method}</dd>
            </dl>
          </Side>
        </aside>
      </div>

      <TransitionModal
        order={o}
        to={transitionTo}
        onClose={() => setTransitionTo(null)}
        onConflict={() => setConflict(true)}
        onDone={() => {
          setTransitionTo(null);
          void reload();
        }}
      />
      {deliveryOpen && <DeliveryInfoModal order={o} open={deliveryOpen} onClose={() => setDeliveryOpen(false)} onDone={reload} />}
      {refundOpen && <RefundModal order={o} open={refundOpen} onClose={() => setRefundOpen(false)} onDone={reload} />}
    </div>
  );
}

/* ── Pieces ── */

function TopBar({ children }: { children?: ReactNode }) {
  // Opened from the orders list: go back to it with the same status, search and page.
  const st = useLocation().state as { back?: unknown } | null;
  const back = typeof st?.back === "string" && /^\/admin\/orders(\?|$)/.test(st.back) ? st.back : "/admin/orders";
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2.5">
        <Link to={back} aria-label="Back to orders" className={PILL_ICON}>
          {I.back}
        </Link>
        <Link to={back} className="inline-flex items-center gap-2 font-medium text-ink no-underline hover:underline">
          <Icon name="orders" size={18} />
          Orders
        </Link>
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

interface MenuItem {
  label: string;
  href?: string;
  danger?: boolean;
  onSelect?: () => void;
}

/** The "…" button: a short list of less common actions. */
function MoreMenu({ items }: { items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setOpen(false);
      button.current?.focus();
    };
    // Capture phase, so Esc closes this menu before the side panel (which also listens for Esc) sees it.
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);
  if (!items.length) return null;
  const row = "flex min-h-11 w-full items-center rounded-[8px] px-3 text-left font-medium no-underline hover:bg-mist";
  return (
    <div ref={box} className="relative">
      <button ref={button} type="button" className={PILL_ICON} aria-label="More actions" aria-haspopup="true" aria-expanded={open} aria-controls={menuId} onClick={() => setOpen((x) => !x)}>
        {I.dots}
      </button>
      {open && (
        <div id={menuId} className="absolute top-full right-0 z-30 mt-2 flex w-[220px] flex-col rounded-[12px] border border-line bg-white p-1.5 shadow-[0_12px_32px_rgba(27,31,29,0.14)]">
          {items.map((it) =>
            it.href ? (
              <a key={it.label} href={it.href} target="_blank" rel="noreferrer" className={`${row} text-ink`} onClick={() => setOpen(false)}>
                {it.label}
              </a>
            ) : (
              <button
                key={it.label}
                type="button"
                className={`${row} ${it.danger ? "text-red-deep" : "text-ink"}`}
                onClick={() => {
                  setOpen(false);
                  it.onSelect?.();
                }}
              >
                {it.label}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

/** A section with its title on a light strip and the content in a white panel inside it. */
function Card({ icon, title, meta, actions, children }: { icon: ReactNode; title: ReactNode; meta?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="rounded-[16px] border border-line bg-[#F7F7F5] p-1.5">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 px-2.5 pt-1.5 pb-2.5">
        <span className="flex h-8 w-8 flex-none items-center justify-center rounded-[9px] border border-line bg-white text-ink">{icon}</span>
        <h2 id={id} className="m-0 text-[18px] leading-tight font-semibold">
          {title}
        </h2>
        {meta && <span className="text-muted">{meta}</span>}
        {actions && <div className="ml-auto flex flex-wrap gap-2">{actions}</div>}
      </header>
      <div className="rounded-[12px] border border-line bg-white px-[18px] shadow-[0_1px_2px_rgba(27,31,29,0.06)]">{children}</div>
    </section>
  );
}

function ItemRow({ item: i }: { item: any }) {
  const look = packLook({ id: i.product_id, name: i.product_name, text: i.product_name });
  const rx = i.medicine_class && i.medicine_class !== "ordinary";
  return (
    <li className="flex flex-wrap items-center gap-x-3.5 gap-y-2 border-b border-line py-3 last:border-b-0">
      <span className="flex h-[52px] w-[52px] flex-none items-center justify-center rounded-[10px] border border-line bg-tile p-1">
        {i.image_url ? (
          <img src={i.image_url} alt="" width={42} height={42} loading="lazy" decoding="async" className="block h-[42px] w-[42px] object-contain mix-blend-multiply" />
        ) : (
          <span className="w-[34px]">
            <Pack {...look} title={i.product_name} size={i.variant_title} rx={i.medicine_class === "prescription"} />
          </span>
        )}
      </span>
      <span className="flex min-w-0 flex-[1_1_200px] flex-col gap-1">
        <Link to={`/admin/products/${i.product_id}`} className="font-semibold text-ink underline-offset-4 hover:underline">
          {i.product_name}
        </Link>
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[15px]">
          {i.variant_title && <span className="rounded-[6px] bg-mist px-2 py-0.5">{i.variant_title}</span>}
          <span className="text-muted">{i.sku}</span>
          {!!i.is_gift && <span className="badge bg-green-soft text-green">Free gift</span>}
          {rx && <StatusBadge status={i.medicine_class} />}
          {!!i.reminder_eligible && <span className="badge bg-lilac text-ink">Refill reminder, {i.reminder_duration_days} days</span>}
        </span>
      </span>
      <span className="ml-auto flex flex-none items-center gap-3.5">
      <span className="flex flex-none items-center gap-2 text-right tabular-nums">
        <span className="flex flex-col items-end">
          <span>{rupees(i.unit_price_paise)}</span>
          {i.unit_mrp_paise > i.unit_price_paise && (
            <s className="text-[14px] text-muted">{rupees(i.unit_mrp_paise)}</s>
          )}
        </span>
        <span className="text-muted">×</span>
        <span className="rounded-[6px] bg-mist px-2 py-0.5">{i.quantity}</span>
      </span>
      <span className="w-[88px] flex-none text-right font-semibold tabular-nums">
        {rupees(i.line_total_paise)}
        {i.line_discount_paise > 0 && <span className="block text-[14px] font-normal text-muted">−{rupees(i.line_discount_paise)}</span>}
      </span>
      </span>
    </li>
  );
}

function Line({ label, detail, value, strong, muted }: { label: string; detail?: string; value: string; strong?: boolean; muted?: boolean }) {
  return (
    <div className={`flex items-baseline gap-4 ${strong ? "text-[17px] font-bold" : ""} ${muted ? "text-[15px] text-muted" : ""}`}>
      <span className="w-[104px] flex-none sm:w-[150px]">{label}</span>
      <span className="min-w-0 flex-1 truncate font-normal text-ink-soft">{detail}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

function Side({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col border-b border-line py-5 last:border-b-0">
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <h2 className="m-0 text-[16px] font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function Address({ order: o }: { order: Order }) {
  const a = o.shipping_address;
  if (o.fulfillment_type === "pickup") return <p className="m-0">Customer collects from the shop.</p>;
  if (!a) return <p className={`m-0 ${MUTED}`}>No address</p>;
  if (a.masked)
    return (
      <p className="m-0">
        {a.city}, {a.state} {a.pincode} <span className="text-[15px] text-muted">(full address hidden for your role)</span>
      </p>
    );
  return (
    <address className="leading-[1.6] not-italic">
      {a.name && (
        <>
          {a.name}
          <br />
        </>
      )}
      {a.line1}
      {a.line2 && (
        <>
          <br />
          {a.line2}
        </>
      )}
      {a.landmark && (
        <>
          <br />
          {/^near\b/i.test(a.landmark) ? a.landmark : `Near ${a.landmark}`}
        </>
      )}
      <br />
      {a.city}, {a.state} {a.pincode}
      <br />
      India
      {a.phone && (
        <>
          <br />
          {phoneText(a.phone)}
        </>
      )}
    </address>
  );
}

/* ── Timeline: staff comments and everything that happened, newest first ── */

type Event = { at: string; key: string; text: ReactNode; sub?: ReactNode; note?: string };

function events(o: Order): Event[] {
  const out: Event[] = [];
  const history = (o.history ?? []) as any[];
  history.forEach((h, i) => {
    const first = i === 0 && h.from_status == null;
    const label = statusText(h.to_status, o.fulfillment_type);
    out.push({
      at: h.created_at,
      key: `h${h.seq}`,
      text: first ? (
        <>Order placed{h.to_status !== "placed" ? `, ${label.toLowerCase()}` : ""}</>
      ) : (
        <>
          {who(h.actor_label)} marked the order as <strong className="font-semibold">{label.toLowerCase()}</strong>.
        </>
      ),
      sub: first ? `${who(h.actor_label)}${h.note ? `, ${h.note}` : ""}` : h.note || undefined,
    });
  });
  for (const n of (o.notes ?? []) as any[]) out.push({ at: n.created_at, key: `n${n.id}`, text: <>{who(n.author)} added a note.</>, note: n.note });
  for (const p of (o.payments ?? []) as any[]) {
    out.push({ at: p.collected_at ?? p.created_at, key: `p${p.id}`, text: <>{rupees(p.amount_paise)} payment {String(p.status).replace(/_/g, " ")}, {payVia(p)}.</>, sub: p.collected_by ? `Collected by ${p.collected_by}` : undefined });
  }
  for (const r of (o.refunds ?? []) as any[]) out.push({ at: r.created_at, key: `r${r.id}`, text: <>Refund of {rupees(r.amount_paise)} {String(r.status).replace(/_/g, " ")}.</>, sub: [r.method, r.reason].filter(Boolean).join(", ") || undefined });
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

function Timeline({ order: o, canComment, me, onDone }: { order: Order; canComment: boolean; me: string; onDone: () => void }) {
  const [text, setText] = useState("");
  const { busy, run } = useRun();
  const fieldId = useId();
  const all = events(o);
  const days: Array<[string, Event[]]> = [];
  for (const e of all) {
    const d = dayOf(e.at);
    const last = days[days.length - 1];
    if (last && last[0] === d) last[1].push(e);
    else days.push([d, [e]]);
  }
  const initials = me.split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
  const post = async () => {
    if (!text.trim()) return;
    const r = await run(() => adminApi.op("add_order_note", { order_id: o.id, note: text.trim() }), "Comment added");
    if (r) {
      setText("");
      onDone();
    }
  };

  return (
    <section aria-labelledby="order-timeline">
      <h2 id="order-timeline" className="m-0 mb-3 text-[18px] font-semibold">
        Timeline
      </h2>
      {canComment && (
        <form
          className="overflow-hidden rounded-[16px] border border-line bg-white shadow-[0_1px_2px_rgba(27,31,29,0.06)]"
          onSubmit={(e) => {
            e.preventDefault();
            void post();
          }}
        >
          <div className="flex items-start gap-3 px-4 py-3.5">
            <span aria-hidden="true" className="flex h-10 w-10 flex-none items-center justify-center rounded-[10px] bg-green text-[15px] font-semibold text-white">
              {initials}
            </span>
            <label htmlFor={fieldId} className="sr-only">
              Comment (staff only)
            </label>
            <textarea
              id={fieldId}
              rows={1}
              maxLength={1000}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void post();
              }}
              placeholder="Leave a comment…"
              className="min-h-10 flex-1 resize-y border-0 bg-transparent py-2 text-ink placeholder:text-muted focus:outline-none"
            />
          </div>
          <div className="flex items-center justify-end border-t border-line bg-[#F7F7F5] px-3 py-2">
            <button className={PILL_DARK} disabled={busy || !text.trim()}>
              {busy ? "Posting…" : "Post"}
            </button>
          </div>
        </form>
      )}
      {canComment && <p className="m-0 mt-2 text-right text-[14px] text-muted">Only you and other staff can see comments</p>}

      <div className="relative mt-2">
        <span aria-hidden="true" className="absolute top-0 bottom-3 left-[35px] w-[2px] bg-line" />
        <ol className="m-0 list-none p-0">
          {days.map(([day, list]) => (
            <li key={day}>
              <p className="m-0 pt-5 pb-2 pl-[64px] text-[15px] text-muted">{day}</p>
              <ol className="m-0 list-none p-0">
                {list.map((e) => (
                  <li key={e.key} className="relative flex gap-4 py-2.5 pl-[64px]">
                    <span aria-hidden="true" className="absolute top-[15px] left-[30px] h-3 w-3 rounded-full border-2 border-white bg-ink ring-1 ring-line" />
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                      <span>{e.text}</span>
                      {e.sub && <span className="text-[15px] text-muted">{e.sub}</span>}
                      {e.note && <span className="rounded-[10px] border border-line bg-white px-3 py-2 whitespace-pre-wrap">{e.note}</span>}
                    </span>
                    <time dateTime={e.at} className="flex-none text-[15px] text-muted">
                      {timeOf(e.at)}
                    </time>
                  </li>
                ))}
              </ol>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
