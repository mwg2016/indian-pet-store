import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { adminApi } from "../../../lib/api";
import { istDateTime } from "../../../lib/format";

const received = (iso: string) =>
  new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" }).format(new Date(iso));
import { Icon } from "../../icons";
import { useSession } from "../../session";
import { EmptyState, ErrorBanner, PageHeader, Spinner, useAsync, usePaged } from "../../ui";
import { useRun } from "../_ops/common";
import { type Order, SUB } from "./orderPanels";

/**
 * Prescription review queue (design: AdminPrescriptions). Orders holding prescription-only medicine
 * wait here until an authorised reviewer approves the uploaded prescription; nothing ships before that.
 * The five checks are the reviewer's own checklist: all must be ticked before "Approve" unlocks, and
 * they are written into the review note so the record shows what was checked.
 */

const CHECKS = [
  "Names this customer or their pet",
  "Shows the vet’s name and registration number",
  "Is dated and still valid",
  "Matches the medicine and strength",
  "Covers the quantity ordered",
] as const;

type Row = { id: number; order_number: string; customer_name: string; placed_at: string; rx_review_status: string };

const CHIP: Record<string, { text: string; bg: string; ink: string }> = {
  pending: { text: "Waiting", bg: "#F8E6E1", ink: "#8A2F1E" },
  approved: { text: "Approved", bg: "#DCEBE2", ink: "#1F4D3A" },
  rejected: { text: "Rejected", bg: "#DFE3DF", ink: "#1B1F1D" },
};

function Chip({ status }: { status: string }) {
  const c = CHIP[status] ?? CHIP.pending;
  return <span className="badge" style={{ background: c.bg, color: c.ink }}>{c.text}</span>;
}

/** `/admin/prescriptions` is the queue; `/admin/prescriptions/:id` is one order's review, on its own page. */
export default function Prescriptions() {
  const { id } = useParams();
  return id ? <ReviewPage key={id} orderId={Number(id)} /> : <Queue />;
}

const loadQueue = () => adminApi.op<{ items: Row[] }>("list_orders", { rx_pending: true, limit: 100 });

function Queue() {
  const navigate = useNavigate();
  const queue = useAsync(loadQueue, []);
  const rows = queue.data?.items ?? [];
  const paged = usePaged(rows);
  // A click anywhere on a row opens its review, unless it was on a link or text was being selected.
  const openRow = (e: React.MouseEvent, id: number) => {
    if ((e.target as Element).closest("a, button") || window.getSelection()?.toString()) return;
    if (e.ctrlKey || e.metaKey || e.shiftKey) window.open(`/admin/prescriptions/${id}`, "_blank", "noopener");
    else navigate(`/admin/prescriptions/${id}`);
  };
  const cell = "border-b border-line bg-white py-3 pr-3.5 align-middle group-hover:bg-mist";

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Prescriptions" description="These orders are on hold. Nothing ships until a prescription is approved." />
      {queue.error ? (
        <ErrorBanner error={queue.error} onRetry={queue.reload} />
      ) : !queue.data ? (
        <Spinner />
      ) : !rows.length ? (
        <div className="card p-[22px]">
          <EmptyState title="No prescriptions waiting" hint="Orders with prescription-only medicine appear here until someone approves the prescription." />
        </div>
      ) : (
        <section className="card flex min-w-0 flex-col gap-3.5 p-[22px]" aria-labelledby="rx-queue">
          <h2 id="rx-queue" className="text-[17px] leading-[1.3] font-semibold">Review queue</h2>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] border-separate border-spacing-0 text-left">
              <thead>
                <tr>
                  <th scope="col" className="w-[22%] border-b border-line pr-3.5 pb-3 pl-3">Order</th>
                  <th scope="col" className="w-[36%] border-b border-line pr-3.5 pb-3">Customer</th>
                  <th scope="col" className="w-[24%] border-b border-line pr-3.5 pb-3">Received</th>
                  <th scope="col" className="w-[18%] border-b border-line pr-3.5 pb-3">Status</th>
                </tr>
              </thead>
              <tbody className="[&>tr:last-child>*]:border-b-0">
                {paged.rows.map((r) => (
                  <tr key={r.id} className="group cursor-pointer" onClick={(e) => openRow(e, r.id)}>
                    <th scope="row" className={`${cell} pl-3`}>
                      <Link to={`/admin/prescriptions/${r.id}`} className="inline-flex min-h-11 items-center font-semibold whitespace-nowrap text-green underline underline-offset-4">
                        {r.order_number}
                      </Link>
                    </th>
                    <td className={cell}>{r.customer_name}</td>
                    <td className={cell}>{received(r.placed_at)}</td>
                    <td className={cell}><Chip status={r.rx_review_status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {paged.pager}
        </section>
      )}
    </div>
  );
}

/** One prescription review on its own page, with the way back to the queue and on to the next one. */
function ReviewPage({ orderId }: { orderId: number }) {
  const queue = useAsync(loadQueue, []);
  const [status, setStatus] = useState<string | undefined>();
  const next = (queue.data?.items ?? []).find((r) => r.id !== orderId && r.rx_review_status === "pending") ?? null;
  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center gap-2.5">
        <Link to="/admin/prescriptions" aria-label="Back to prescriptions" className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-line bg-white text-ink hover:bg-mist">
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 4 L6 10 L12 16" />
          </svg>
        </Link>
        <Link to="/admin/prescriptions" className="inline-flex items-center gap-2 font-medium text-ink no-underline hover:underline">
          <Icon name="prescription" size={18} />
          Prescriptions
        </Link>
      </div>
      <Review
        orderId={orderId}
        status={status}
        next={next}
        onDone={(s) => {
          setStatus(s);
          queue.reload();
        }}
      />
    </div>
  );
}

function Review({ orderId, status: localStatus, next, onDone }: { orderId: number; status?: string; next: Row | null; onDone: (status: string) => void }) {
  const { can } = useSession();
  const res = useAsync(() => adminApi.op<Order>("get_order", { order_id: orderId }), [orderId]);
  const [checks, setChecks] = useState<boolean[]>(() => CHECKS.map(() => false));
  const [note, setNote] = useState("");
  const [file, setFile] = useState<number | null>(null);
  const [opened, setOpened] = useState<Record<number, boolean>>({});
  const [asked, setAsked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useRun();

  useEffect(() => {
    const first = (res.data?.prescriptions as any[] | undefined)?.at(-1)?.id;
    if (first != null) setFile((f) => f ?? first);
  }, [res.data]);

  if (res.error) return <section className="card p-[22px]"><ErrorBanner error={res.error} onRetry={res.reload} /></section>;
  if (!res.data) return <section className="card p-[22px]"><Spinner /></section>;

  const o = res.data;
  const status = localStatus ?? o.rx_review_status;
  const open = status === "pending";
  const rxItems = ((o.items ?? []) as any[]).filter((i) => i.medicine_class === "prescription");
  const files = (o.prescriptions ?? []) as { id: number; content_type: string; size_bytes: number; uploaded_at: string; reviewed_by?: string | null; reviewed_at?: string | null; review_note?: string | null }[];
  const current = files.find((f) => f.id === file);
  const allTicked = checks.every(Boolean);
  const mayReview = can("rx:review");
  const locked = !allTicked || !files.length || !mayReview || busy;
  const hint = !mayReview
    ? "Only staff allowed to review prescriptions can approve or reject."
    : !files.length
      ? "No prescription has been uploaded yet. Ask the customer to upload it from their order link."
      : allTicked
        ? "Approving releases the order for packing."
        : "Tick every check to approve.";
  const last = files.find((f) => f.reviewed_at);
  const done = status === "approved"
    ? `Approved${last?.reviewed_by ? ` by ${last.reviewed_by}` : ""}. The order can be packed now.`
    : status === "rejected"
      ? `Rejected${last?.reviewed_by ? ` by ${last.reviewed_by}` : ""}${last?.review_note ? `: ${last.review_note}` : ""}.`
      : "";

  const approve = () =>
    run(async () => {
      const checked = `Checked: ${CHECKS.join("; ").toLowerCase()}.`;
      await adminApi.op("review_prescription", { order_id: o.id, decision: "approve", note: note.trim() ? `${note.trim()} (${checked})` : checked });
      onDone("approved");
    }, `${o.order_number} approved and released`);
  const reject = () => {
    if (note.trim().length < 3) {
      setError("Write the reason in the note first. The customer and other reviewers will rely on it.");
      return;
    }
    setError(null);
    run(async () => {
      await adminApi.op("review_prescription", { order_id: o.id, decision: "reject", note: note.trim() });
      onDone("rejected");
    }, `${o.order_number} rejected`);
  };
  const ask = () =>
    run(async () => {
      await adminApi.op("add_order_note", { order_id: o.id, note: `Asked the customer for a clearer copy of the prescription${note.trim() ? `: ${note.trim()}` : "."}` });
      setAsked(true);
    }, "Noted on the order. Send the customer a message from the WhatsApp inbox.");

  return (
    <section className="card flex min-w-0 flex-col gap-[18px] p-[22px]" aria-label="Review">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <h1 className="text-[24px] leading-[1.25] font-semibold">
            <Link to={`/admin/orders/${o.id}`} className="text-ink no-underline hover:underline">{o.order_number}</Link>, {o.customer_name}
          </h1>
          <span className={SUB}>{rxItems.length ? rxItems.map((i) => `${i.quantity} × ${i.product_name}${i.variant_title ? `, ${i.variant_title}` : ""}`).join("; ") : "Prescription-only medicine"}</span>
        </div>
        <Chip status={status} />
      </div>

      <div className="flex flex-wrap gap-5">
        <div className="flex min-w-0 max-w-[480px] flex-[1_1_280px] flex-col gap-2.5">
          {files.length > 1 && (
            <div className="flex flex-wrap gap-1" role="tablist" aria-label="Uploaded files">
              {files.map((f, i) => (
                <button
                  key={f.id}
                  type="button"
                  role="tab"
                  aria-selected={f.id === file}
                  onClick={() => setFile(f.id)}
                  className={`min-h-11 rounded-[6px] px-3 ${f.id === file ? "bg-[#eaf1ed] font-semibold text-green" : "font-medium text-ink-soft hover:bg-mist"}`}
                >
                  File {i + 1}
                </button>
              ))}
            </div>
          )}
          <div className="flex aspect-[3/4] w-full items-center justify-center overflow-hidden rounded-[6px] bg-mist text-muted">
            {!current ? (
              <span className="px-4 text-center">No prescription uploaded yet</span>
            ) : opened[current.id] ? (
              current.content_type === "application/pdf" ? (
                <iframe title="Uploaded prescription" src={`/api/admin/prescriptions/${current.id}`} className="h-full w-full border-0" />
              ) : (
                <img src={`/api/admin/prescriptions/${current.id}`} alt="Uploaded prescription" className="h-full w-full object-contain" />
              )
            ) : (
              <div className="flex flex-col items-center gap-2 px-4 text-center">
                <span>Uploaded prescription</span>
                <span className="text-sm">{istDateTime(current.uploaded_at)}, {Math.max(1, Math.round(current.size_bytes / 1024))} KB</span>
                {mayReview ? (
                  <button type="button" className="btn-secondary mt-1" onClick={() => setOpened((x) => ({ ...x, [current.id]: true }))}>Open file</button>
                ) : (
                  <span className="text-sm">Only prescription reviewers can open it.</span>
                )}
              </div>
            )}
          </div>
          <span className={SUB}>Private file. Opening it is recorded in the audit log.</span>
        </div>

        <div className="flex min-w-0 flex-[2_1_300px] flex-col gap-3.5">
          <fieldset disabled={!open || !mayReview} className="m-0 min-w-0 border-0 p-0">
            <legend className="pb-1 font-semibold">Check that the prescription</legend>
            {CHECKS.map((label, i) => (
              <label key={label} className="flex min-h-11 cursor-pointer items-center gap-3 border-b border-line py-1.5">
                <input
                  type="checkbox"
                  className="h-5 w-5 flex-none"
                  checked={checks[i]}
                  onChange={(e) => setChecks((c) => c.map((v, j) => (j === i ? e.target.checked : v)))}
                />
                {label}
              </label>
            ))}
          </fieldset>
          {open && (
            <label className="flex flex-col gap-[5px] font-semibold">
              Note for the record
              <textarea
                rows={3}
                className="input font-normal"
                placeholder="Reason, or anything another reviewer should know"
                value={note}
                maxLength={400}
                onChange={(e) => setNote(e.target.value)}
              />
            </label>
          )}
          {error && <p className="font-semibold text-red-text" role="alert">{error}</p>}
        </div>
      </div>

      {open ? (
        <div className="flex flex-wrap gap-2.5 border-t border-line pt-4">
          <button
            type="button"
            className="btn-primary disabled:!border-[#E9ECE8] disabled:!bg-[#E9ECE8] disabled:!text-muted disabled:!opacity-100"
            disabled={locked}
            onClick={approve}
          >
            Approve and release order
          </button>
          <button type="button" className="btn-secondary" disabled={busy || !can("orders:write")} onClick={ask}>
            {asked ? "Asked for a clearer copy" : "Ask for a clearer copy"}
          </button>
          <button type="button" className="btn-secondary !text-red-text" disabled={busy || !mayReview} onClick={reject}>Reject</button>
          <span className={`${SUB} basis-full`}>{hint}</span>
        </div>
      ) : (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] bg-mist px-4 py-3">
          <span>{done}</span>
          <span className="flex flex-wrap gap-2.5">
            {next && <Link className="btn-primary" to={`/admin/prescriptions/${next.id}`}>Next prescription</Link>}
            <Link className="btn-secondary" to="/admin/prescriptions">Back to the queue</Link>
          </span>
        </div>
      )}
    </section>
  );
}
