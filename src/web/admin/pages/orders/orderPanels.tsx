/** Action panels/modals used on the order pages. Each calls one op and then `onDone()` to reload. */
import { useState } from "react";
import { Link } from "react-router";
import { adminApi, ApiError } from "../../../lib/api";
import { orderStatusLabel, rupees } from "../../../lib/format";
import { useSession } from "../../session";
import { Field, Modal, MoneyInput, Notice, StatusBadge } from "../../ui";
import { Checkbox, describeError, isDirty, KeyValue, useRun } from "../_ops/common";

export type Order = Record<string, any>;

// ── Shared look for the order pages (the design's .t table, .s secondary text, links) ──
/** Table: header cells muted 500 15px, 12px rows with a line between, no line under the last row. */
export const TABLE = "w-full border-separate border-spacing-0 text-left [&_tbody_tr:last-child>*]:border-b-0";
export const TH = "border-b border-line pr-3.5 pb-3 align-bottom text-[15px] font-medium whitespace-nowrap text-muted";
export const TD = "border-b border-line py-3 pr-3.5 align-middle";
export const SUB = "text-[15px] text-muted";

/** Order status text. The design calls an unpaid online order "Pending payment" (payment text says "Awaiting payment"). */
export function statusText(status: string, fulfillment?: string | null) {
  return status === "pending_payment" ? "Pending payment" : orderStatusLabel(status, fulfillment);
}

/** Where the order came from, as the design writes it after the time ("3:52 pm, website"). */
export function sourceText(source: string) {
  return ({ web: "website", phone: "phone", walkin: "walk-in", admin: "admin", mcp: "AI assistant" } as Record<string, string>)[source] ?? source;
}

/** "+91 98290 55501" for an Indian mobile in E.164; anything else (masked numbers) unchanged. */
export function phoneText(phone: string | null | undefined) {
  const m = /^\+91(\d{5})(\d{5})$/.exec(phone ?? "");
  return m ? `+91 ${m[1]} ${m[2]}` : (phone ?? "");
}

/** "Cash, unpaid", "Paid", "Awaiting payment"… as in the design. */
export function paymentText(o: Order) {
  const cash = ["cod", "cash"].includes(o.payment_method);
  const s = o.payment_status;
  if (cash) return s === "paid" ? "Cash, collected" : s === "partially_paid" ? "Cash, part collected" : s === "refunded" ? "Cash, refunded" : s === "partially_refunded" ? "Cash, part refunded" : "Cash, unpaid";
  return ({ paid: "Paid", pending: "Awaiting payment", unpaid: "Awaiting payment", partially_paid: "Part paid", refunded: "Refunded", partially_refunded: "Part refunded", failed: "Payment failed" } as Record<string, string>)[s as string] ?? String(s ?? "").replace(/_/g, " ");
}

/** Time for today's orders ("3:52 pm"), otherwise the day ("21 Dec"), in India time. */
export function whenText(iso: string) {
  const d = new Date(iso);
  const day = (x: Date) => x.toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" });
  return day(d) === day(new Date()) ? d.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" }) : day(d);
}

const ACTION_LABEL: Record<string, string> = {
  placed: "Mark placed",
  confirmed: "Confirm order",
  processing: "Mark packed",
  out_for_delivery: "Send out for delivery",
  delivered: "Mark delivered",
  completed: "Mark completed",
  cancelled: "Cancel order",
  return_requested: "Log return request",
  returned: "Mark returned",
};

export function transitionLabel(to: string, from: string, fulfillment?: string) {
  if (to === "processing" && from === "out_for_delivery") return "Back to packing";
  if (fulfillment === "pickup" && to === "out_for_delivery") return "Mark ready for pickup";
  if (fulfillment === "pickup" && to === "delivered") return "Mark collected";
  if (to === "completed" && from === "return_requested") return "Close return (keep sale)";
  return ACTION_LABEL[to] ?? to;
}

// ── Status transition ──
export function TransitionModal({ order, to, onClose, onDone, onConflict }: { order: Order; to: string | null; onClose: () => void; onDone: () => void; onConflict: () => void }) {
  const [note, setNote] = useState("");
  const isCancel = to === "cancelled";
  const isReturn = to === "returned";
  const [restock, setRestock] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needsReason = isCancel || isReturn || to === "return_requested";
  const committed = order.stock_state === "committed";
  const paidNet = (order.amount_paid_paise ?? 0) - (order.amount_refunded_paise ?? 0);

  const submit = async () => {
    if (!to) return;
    setBusy(true);
    setError(null);
    try {
      await adminApi.op("update_order_status", {
        order_id: order.id,
        to_status: to,
        note: note.trim() || undefined,
        expected_version: order.version,
        ...(isCancel && committed ? { restock } : {}),
        ...(isReturn ? { restock } : {}),
      });
      setNote("");
      onDone();
    } catch (e) {
      if (e instanceof ApiError && e.code === "CONFLICT") {
        onClose();
        onConflict();
      } else setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={!!to}
      onClose={onClose}
      title={to ? transitionLabel(to, order.status, order.fulfillment_type) : ""}
      footer={
        <>
          <button className="btn-secondary" onClick={onClose} disabled={busy}>Back</button>
          <button className={isCancel ? "btn-danger" : "btn-primary"} disabled={busy || (needsReason && note.trim().length < 3)} onClick={submit}>
            {busy ? "Saving…" : to ? transitionLabel(to, order.status, order.fulfillment_type) : ""}
          </button>
        </>
      }
    >
      {to && (
        <div className="space-y-4">
          <p>
            Move <strong>{order.order_number}</strong> from <StatusBadge status={order.status} label={orderStatusLabel(order.status, order.fulfillment_type)} /> to{" "}
            <StatusBadge status={to} label={orderStatusLabel(to, order.fulfillment_type)} />.
          </p>
          {to === "confirmed" && order.stock_state === "reserved" && <p className="text-muted">Reserved stock will be committed (taken off the shelf count).</p>}
          {isCancel && order.stock_state === "reserved" && <p className="text-muted">Reserved stock will be released back to available stock.</p>}
          {isCancel && committed && (
            <Checkbox checked={restock} onChange={setRestock} label="Put the items back into sellable stock" hint="Untick if the goods were damaged or already left the shop." />
          )}
          {isReturn && <Checkbox checked={restock} onChange={setRestock} label="Restock returned items" hint="Only if the returned goods are sealed and sellable." />}
          {(isCancel || isReturn) && paidNet > 0 && (
            <Notice tone="warn">
              {rupees(paidNet)} has been paid on this order. After this step, use <strong>Refund</strong> to return the money — refunds are never automatic.
            </Notice>
          )}
          {["confirmed", "out_for_delivery", "delivered", "cancelled"].includes(to) && (
            <p className="text-[15px] text-muted">If the customer opted in to WhatsApp order updates, one update is queued for this step.</p>
          )}
          <Field label={needsReason ? "Reason (required, kept in the timeline)" : "Note (optional, kept in the timeline)"}>
            {(id) => <textarea id={id} className="input min-h-20" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
          </Field>
          {error && <p className="font-semibold text-red-text" role="alert">{error}</p>}
        </div>
      )}
    </Modal>
  );
}

// ── COD / manual payment collection ──
export function CodPanel({ order, onDone }: { order: Order; onDone: () => void }) {
  const [amount, setAmount] = useState<number | null>(order.cod_outstanding_paise);
  const [method, setMethod] = useState<"cash" | "upi" | "card">("cash");
  const [note, setNote] = useState("");
  const { busy, run } = useRun();
  const outstanding = order.cod_outstanding_paise as number;
  const valid = !!amount && amount > 0 && amount <= outstanding;
  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!valid) return;
        const r = await run(() => adminApi.op("record_cod_collection", { order_id: order.id, amount_paise: amount, method, note: note.trim() || undefined }), `Recorded ${rupees(amount)} collected`);
        if (r) {
          setNote("");
          onDone();
        }
      }}
    >
      <p>
        Outstanding: <strong className="tabular-nums">{rupees(outstanding)}</strong>
      </p>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Amount collected" error={amount && amount > outstanding ? "More than outstanding" : null}>
          {(id) => <MoneyInput id={id} value={amount} onChange={setAmount} />}
        </Field>
        <Field label="Method">
          {(id) => (
            <select id={id} className="input" value={method} onChange={(e) => setMethod(e.target.value as any)}>
              <option value="cash">Cash</option>
              <option value="upi">UPI</option>
              <option value="card">Card</option>
            </select>
          )}
        </Field>
      </div>
      <Field label="Note (optional)">{(id) => <input id={id} className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Collected by Raju" />}</Field>
      <button className="btn-primary w-full" disabled={busy || !valid}>{busy ? "Saving…" : "Record collection"}</button>
    </form>
  );
}

// ── Delivery details ──
export function DeliveryInfoModal({ order, open, onClose, onDone }: { order: Order; open: boolean; onClose: () => void; onDone: () => void }) {
  // Mounted only while open, so this is the order's details as they were when the modal opened.
  const [initial] = useState(() => ({
    estimated_window: order.estimated_window ?? "",
    driver_name: order.driver_name ?? "",
    driver_phone: order.driver_phone ?? "",
    tracking_number: order.tracking_number ?? "",
  }));
  const [f, setF] = useState(initial);
  const { busy, run } = useRun();
  const dirty = isDirty(initial, f);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Delivery details"
      footer={
        <>
          <button className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button
            className="btn-primary"
            disabled={busy || !dirty}
            onClick={async () => {
              const payload: Record<string, unknown> = { order_id: order.id };
              // Send only changed fields; an emptied field clears it.
              for (const [k, v] of Object.entries(f)) {
                const before = ((order as any)[k] ?? "") as string;
                if (v.trim() !== before) payload[k] = v.trim() === "" ? null : v.trim();
              }
              const r = await run(() => adminApi.op("update_delivery_info", payload), "Delivery details saved");
              if (r) {
                onClose();
                onDone();
              }
            }}
          >
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Delivery window" className="sm:col-span-2" hint="Shown to the customer on the tracking page, e.g. “Today 5–7 pm”.">
          {(id) => <input id={id} className="input" maxLength={120} value={f.estimated_window} onChange={set("estimated_window")} />}
        </Field>
        <Field label="Driver name">{(id) => <input id={id} className="input" maxLength={80} value={f.driver_name} onChange={set("driver_name")} />}</Field>
        <Field label="Driver mobile">{(id) => <input id={id} className="input" inputMode="tel" maxLength={20} value={f.driver_phone} onChange={set("driver_phone")} placeholder="98XXXXXXXX" />}</Field>
        <Field label="Tracking / AWB number" className="sm:col-span-2">{(id) => <input id={id} className="input" maxLength={80} value={f.tracking_number} onChange={set("tracking_number")} />}</Field>
      </div>
      <p className="mt-3 text-[15px] text-muted">Blank fields keep their current value. The driver's name is shown to the customer only while the order is out for delivery.</p>
    </Modal>
  );
}

// ── Refund: preview → (approve) → confirm ──
export function RefundModal({ order, open, onClose, onDone }: { order: Order; open: boolean; onClose: () => void; onDone: () => void }) {
  const { can } = useSession();
  const refundable = (order.amount_paid_paise ?? 0) - (order.amount_refunded_paise ?? 0);
  const [amount, setAmount] = useState<number | null>(refundable);
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<any>(null);
  const [done, setDone] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const canApprove = can("refunds:approve");

  const close = () => {
    setPreview(null);
    setDone(null);
    setError(null);
    onClose();
    if (done) onDone();
  };

  const doPreview = async () => {
    setBusy(true);
    setError(null);
    try {
      setPreview(await adminApi.op("preview_refund", { order_id: order.id, amount_paise: amount ?? undefined, reason: reason.trim() }));
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };
  const doConfirm = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await adminApi.op<any>("confirm_refund", { approval_token: preview.approval_token });
      setDone(r.result ?? r);
    } catch (e) {
      setError(describeError(e));
      // A failed request is closed on the server: go back to the form, so the next try makes a new one.
      if (e instanceof ApiError) setPreview(null);
    } finally {
      setBusy(false);
    }
  };

  const valid = !!amount && amount > 0 && amount <= refundable && reason.trim().length >= 5;
  return (
    <Modal
      open={open}
      onClose={close}
      title="Refund"
      footer={
        done ? (
          <button className="btn-primary" onClick={close}>Done</button>
        ) : preview ? (
          <>
            <button className="btn-secondary" onClick={() => setPreview(null)} disabled={busy}>Edit</button>
            {canApprove ? (
              <button className="btn-danger" onClick={doConfirm} disabled={busy}>{busy ? "Refunding…" : `Confirm refund ${rupees(preview.preview.amount_paise)}`}</button>
            ) : (
              <button className="btn-primary" onClick={close}>Close</button>
            )}
          </>
        ) : (
          <>
            <button className="btn-secondary" onClick={close} disabled={busy}>Cancel</button>
            <button className="btn-primary" onClick={doPreview} disabled={busy || !valid}>{busy ? "Checking…" : "Preview refund"}</button>
          </>
        )
      }
    >
      {done ? (
        <Notice tone="success">
          Refund of <strong>{rupees(done.amount_paise)}</strong> {done.status === "pending" ? "submitted to Razorpay (processing)" : "recorded"} via {done.method}.
          {done.provider_refund_id && <span className="block text-[15px]">Razorpay refund id: {done.provider_refund_id}</span>}
          {done.method !== "razorpay" && <span className="block text-[15px]">Hand the money back to the customer ({done.method === "upi_manual" ? "UPI" : "cash"}) and keep the receipt.</span>}
        </Notice>
      ) : preview ? (
        <div className="space-y-3">
          <p className="rounded-[14px] bg-mist px-4 py-3 font-semibold">{preview.summary}</p>
          <KeyValue
            rows={[
              ["Amount", <strong key="a">{rupees(preview.preview.amount_paise)}</strong>],
              ["Refundable now", rupees(preview.preview.refundable_paise)],
              ["Method", preview.preview.method === "razorpay" ? "Razorpay — back to the original payment method" : preview.preview.method === "upi_manual" ? "UPI (manual)" : "Cash"],
              ["Request expires", new Date(preview.expires_at).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" })],
            ]}
          />
          {canApprove ? (
            <Notice tone="warn">Confirming executes the refund exactly once. It cannot be undone.</Notice>
          ) : (
            <Notice tone="info">
              Sent for approval. An owner or admin must approve request #{preview.approval_id} in{" "}
              <Link to="/admin/approvals" className="font-semibold underline">Approvals</Link> before the money is returned.
            </Notice>
          )}
          {error && <p className="font-semibold text-red-text" role="alert">{error}</p>}
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-muted">
            Paid {rupees(order.amount_paid_paise)}, already refunded {rupees(order.amount_refunded_paise)}. Up to <strong>{rupees(refundable)}</strong> can be refunded.
          </p>
          <Field label="Refund amount" error={amount && amount > refundable ? "More than the refundable amount" : null}>
            {(id) => <MoneyInput id={id} value={amount} onChange={setAmount} />}
          </Field>
          <Field label="Reason" hint="At least 5 characters. Shown in the approval and audit log.">
            {(id) => <textarea id={id} className="input min-h-16" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Damaged pack returned" />}
          </Field>
          {order.payment_method === "razorpay" ? (
            <p className="text-[15px] text-muted">Online payments are refunded through Razorpay to the customer's original payment method.</p>
          ) : (
            <p className="text-[15px] text-muted">COD/manual payments are recorded as a cash or UPI refund that you hand over yourself.</p>
          )}
          {error && <p className="font-semibold text-red-text" role="alert">{error}</p>}
        </div>
      )}
    </Modal>
  );
}

// ── Prescription review ──
export function PrescriptionPanel({ order, onDone }: { order: Order; onDone: () => void }) {
  const { can } = useSession();
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [decision, setDecision] = useState<"approve" | "reject" | null>(null);
  const { busy, run } = useRun();
  const pending = order.rx_review_status === "pending";
  const files = (order.prescriptions ?? []) as any[];

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <span className="text-muted">Review status:</span>
        <span className={`badge ${pending ? "bg-peach text-ink" : order.rx_review_status === "approved" ? "bg-[#DCEBE2] text-ink" : order.rx_review_status === "rejected" ? "bg-peach text-[#8A2F1E]" : "bg-line text-ink"}`}>
          {String(order.rx_review_status).replace(/_/g, " ")}
        </span>
      </div>
      {files.length === 0 ? (
        <p className="text-muted">No prescription on file yet.</p>
      ) : (
        <ul className="divide-y divide-line rounded-[14px] border-2 border-line">
          {files.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <span>
                <span className="font-semibold">Prescription #{p.id}</span>{" "}
                <span className="text-[15px] text-muted">
                  {p.content_type === "application/pdf" ? "PDF" : "Image"} · {Math.round((p.size_bytes ?? 0) / 1024)} KB · uploaded {new Date(p.uploaded_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })}
                </span>
                {p.reviewed_at && <span className="block text-[15px] text-muted">Reviewed by {p.reviewed_by}: {p.review_note}</span>}
              </span>
              {can("rx:review") ? (
                <a href={`/api/admin/prescriptions/${p.id}`} target="_blank" rel="noreferrer" className="btn-secondary">View</a>
              ) : (
                <span className="text-[15px] text-muted">Viewing needs prescription-review permission</span>
              )}
            </li>
          ))}
        </ul>
      )}

      {pending && can("orders:write") && (
        <form
          className="flex flex-wrap items-end gap-3 rounded-[14px] border-2 border-dashed border-faint p-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!file) return;
            const fd = new FormData();
            fd.append("file", file);
            const r = await run(() => adminApi.upload(`/orders/${order.id}/prescription`, fd), "Prescription uploaded");
            if (r) {
              setFile(null);
              (e.target as HTMLFormElement).reset();
              onDone();
            }
          }}
        >
          <div className="min-w-0 flex-1">
            <label className="label" htmlFor={`rx-file-${order.id}`}>Upload a copy received in store / on WhatsApp</label>
            <input
              id={`rx-file-${order.id}`}
              type="file"
              accept="image/jpeg,image/png,image/webp,application/pdf"
              className="block w-full file:mr-3 file:min-h-11 file:rounded-xl file:border-2 file:border-edge file:bg-white file:px-4 file:font-semibold file:text-ink"
              onChange={(e) => {
                const f = e.target.files?.[0] ?? null;
                if (f && f.size > 1_800_000) {
                  alert("File is larger than 1.8 MB. Please send a smaller photo or PDF.");
                  e.target.value = "";
                  setFile(null);
                } else setFile(f);
              }}
            />
            <p className="mt-1 text-[15px] text-muted">JPEG, PNG, WebP or PDF, up to 1.8 MB. Stored privately; every view is audited.</p>
          </div>
          <button className="btn-secondary" disabled={!file || busy}>{busy ? "Uploading…" : "Upload"}</button>
        </form>
      )}

      {pending && can("rx:review") && (
        <div className="space-y-3 rounded-[14px] bg-peach px-[18px] py-4">
          <p>Only a person authorised to review prescriptions may decide. Approving releases the order for fulfilment; rejecting cancels unpaid/placed orders.</p>
          <Field label="Review note (required)">
            {(id) => <textarea id={id} className="input min-h-14" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Valid Rx from Dr. Sharma, reg. no. …, dated …" />}
          </Field>
          <div className="flex flex-wrap gap-2.5">
            <button className="btn-primary" disabled={busy || note.trim().length < 3} onClick={() => setDecision("approve")}>Approve</button>
            <button className="btn-danger" disabled={busy || note.trim().length < 3} onClick={() => setDecision("reject")}>Reject</button>
          </div>
        </div>
      )}
      <Modal
        open={!!decision}
        onClose={() => setDecision(null)}
        title={decision === "approve" ? "Approve prescription?" : "Reject prescription?"}
        footer={
          <>
            <button className="btn-secondary" onClick={() => setDecision(null)} disabled={busy}>Back</button>
            <button
              className={decision === "approve" ? "btn-primary" : "btn-danger"}
              disabled={busy}
              onClick={async () => {
                const r = await run(() => adminApi.op("review_prescription", { order_id: order.id, decision, note: note.trim() }), decision === "approve" ? "Prescription approved" : "Prescription rejected");
                setDecision(null);
                if (r) {
                  setNote("");
                  onDone();
                }
              }}
            >
              {busy ? "Saving…" : decision === "approve" ? "Approve" : "Reject"}
            </button>
          </>
        }
      >
        <p>
          Note: <em>{note}</em>
        </p>
        {decision === "reject" && <p className="mt-2 font-semibold text-red-text">Placed or unpaid orders are cancelled automatically and stock is released.</p>}
      </Modal>
    </div>
  );
}

