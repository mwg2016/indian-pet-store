import { useState } from "react";
import { Link } from "react-router";
import { adminApi, ApiError } from "../../lib/api";
import { istDateTime, rupees } from "../../lib/format";
import { useSession } from "../session";
import { EmptyState, ErrorBanner, Modal, Notice, PAGE_SIZE, PageHeader, Pagination, Spinner, StatusBadge, Tabs, useAsync } from "../ui";
import { describeError, KeyValue, type Page, prettyJson } from "./_ops/common";
import { CARD, TABLE, TD, TH, TR } from "./catalog/look";

const ACTION_LABEL: Record<string, string> = {
  refund: "Refund",
  campaign_send: "WhatsApp campaign send",
  customer_merge: "Merge customers",
  settings_change: "Sensitive settings change",
  bulk_archive: "Bulk archive products",
};

const ACTION_PERM: Record<string, string> = {
  refund: "refunds:approve",
  campaign_send: "campaigns:confirm",
  customer_merge: "customers:merge",
  settings_change: "users:manage",
  bulk_archive: "catalog:write",
};

const paiseFromMilli = (m: number | null | undefined) => Math.round((m ?? 0) / 1000);

/** What the request is about, in two short lines for the list. */
function subject(a: any): { main: string; sub?: string } {
  const p = a.payload ?? {};
  switch (a.action) {
    case "refund":
      return { main: `Order ${p.order_number}`, sub: rupees(p.amount_paise) };
    case "campaign_send":
      return { main: `Campaign #${p.campaign_id}`, sub: `${p.recipients} recipient${p.recipients === 1 ? "" : "s"}` };
    case "customer_merge":
      return { main: `Customer #${p.merge_id} into #${p.keep_id}` };
    case "settings_change":
      return { main: Object.keys(p).map((k) => k.replace(/_/g, " ")).join(", ") || "Settings" };
    case "bulk_archive":
      return { main: `${(p.product_ids ?? []).length} products` };
    default:
      return { main: a.summary };
  }
}

const isExpired = (a: any) => a.status === "pending" && a.expires_at < new Date().toISOString();
const statusOf = (a: any) => (isExpired(a) ? "expired" : a.status);

function PayloadSummary({ a }: { a: any }) {
  const p = a.payload ?? {};
  switch (a.action) {
    case "refund":
      return (
        <KeyValue
          rows={[
            ["Order", <Link key="o" to={`/admin/orders/${p.order_id}`} className="font-medium text-brand-700 hover:underline">{p.order_number}</Link>],
            ["Amount", <strong key="a">{rupees(p.amount_paise)}</strong>],
            ["Method", p.method === "razorpay" ? "Razorpay — to the original payment method" : p.method === "upi_manual" ? "UPI (manual)" : "Cash"],
            ["Reason", p.reason],
          ]}
        />
      );
    case "campaign_send":
      return (
        <KeyValue
          rows={[
            ["Campaign", <Link key="c" to={`/admin/campaigns/${p.campaign_id}`} className="font-medium text-brand-700 hover:underline">#{p.campaign_id}</Link>],
            ["Recipients", <strong key="r">{p.recipients}{p.recipient_cap ? ` (cap ${p.recipient_cap})` : ""}</strong>],
            ["Estimated cost", `${rupees(paiseFromMilli(p.estimated_cost_millipaise), { decimals: true })}${p.budget_cap_millipaise ? ` · budget cap ${rupees(paiseFromMilli(p.budget_cap_millipaise), { decimals: true })}` : ""}`],
            ["Audience", <code key="au" className="text-xs">{JSON.stringify(p.audience ?? {})}</code>],
            ...(p.variables && Object.keys(p.variables).length ? ([["Template values", Object.entries(p.variables).map(([k, v]) => `${k}: ${v}`).join(" · ")]] as [string, string][]) : []),
          ]}
        />
      );
    case "customer_merge":
      return (
        <KeyValue
          rows={[
            ["Keep", <Link key="k" to={`/admin/customers/${p.keep_id}`} className="font-medium text-brand-700 hover:underline">Customer #{p.keep_id}</Link>],
            ["Merge into it", <Link key="m" to={`/admin/customers/${p.merge_id}`} className="font-medium text-brand-700 hover:underline">Customer #{p.merge_id}</Link>],
          ]}
        />
      );
    case "bulk_archive":
      return <KeyValue rows={[["Products", `${(p.product_ids ?? []).length} products (ids ${(p.product_ids ?? []).slice(0, 12).join(", ")}${(p.product_ids ?? []).length > 12 ? "…" : ""})`]]} />;
    case "settings_change":
      return (
        <div className="space-y-1">
          {Object.entries(p as Record<string, Record<string, unknown>>).map(([group, values]) => (
            <div key={group}>
              <span className="font-medium capitalize">{group}</span>
              <ul className="ml-4 list-disc text-stone-700">
                {Object.entries(values ?? {}).map(([k, v]) => (
                  <li key={k}>
                    {k.replace(/_/g, " ")} → <code className="text-xs">{JSON.stringify(v)}</code>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      );
    default:
      return <pre className="overflow-x-auto rounded bg-stone-50 p-2 text-xs">{prettyJson(p)}</pre>;
  }
}

export default function Approvals() {
  const { can } = useSession();
  const [tab, setTab] = useState<"pending" | "all">("pending");
  const [page, setPage] = useState(1);
  const list = useAsync(() => adminApi.op<Page<any>>("list_approvals", { status: tab === "pending" ? "pending" : undefined, page, limit: PAGE_SIZE }), [tab, page]);
  const [view, setView] = useState<any>(null);
  const [decide, setDecide] = useState<{ a: any; decision: "approve" | "reject" } | null>(null);
  const [result, setResult] = useState<{ a: any; decision: string; data: any } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [closed, setClosed] = useState(false); // the server answered with an error: this request cannot be decided from here again
  const [reason, setReason] = useState("");

  const forbidden = list.error instanceof ApiError && list.error.code === "FORBIDDEN";
  const rows = (list.data?.items ?? []) as any[];

  const waiting = (a: any) => a.status === "pending" && !isExpired(a);
  const canDecide = (a: any) => can(ACTION_PERM[a.action] ?? "approvals:decide") && can("approvals:decide");
  const startDecision = (a: any, decision: "approve" | "reject") => {
    setView(null);
    setError(null);
    setClosed(false);
    setReason("");
    setDecide({ a, decision });
  };

  const submit = async () => {
    if (!decide) return;
    if (decide.decision === "reject" && !reason.trim()) {
      setError("Give a reason for rejecting — the requester sees it.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const data = await adminApi.op<any>("decide_approval", { approval_id: decide.a.id, decision: decide.decision, reason: reason.trim() || null });
      setReason("");
      setResult({ a: decide.a, decision: decide.decision, data });
      setDecide(null);
      void list.reload();
    } catch (e) {
      setError(describeError(e));
      // A failed run closes the request, so refresh the list behind the dialog instead of leaving its buttons there.
      setClosed(e instanceof ApiError);
      void list.reload();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Approvals"
        description="High-risk actions requested by staff or AI assistants wait here for a person to approve. Approving runs the action immediately, exactly once."
      />
      {forbidden ? (
        <Notice tone="info">Only the owner or an admin can review approvals. Ask them to check this page.</Notice>
      ) : (
        <>
          <Tabs
            value={tab}
            onChange={(v) => {
              setTab(v);
              setPage(1);
            }}
            tabs={[
              { value: "pending", label: "Waiting" },
              { value: "all", label: "History" },
            ]}
          />
          <ErrorBanner error={list.error} onRetry={list.reload} />
          {list.loading && !list.data ? (
            <Spinner />
          ) : rows.length === 0 ? (
            <div className="card">
              <EmptyState title={tab === "pending" ? "Nothing waiting for approval" : "No approval requests yet"} hint="Refunds, campaign sends, customer merges, sensitive settings and bulk archives appear here." />
            </div>
          ) : (
            <section className={CARD}>
              <table className={TABLE}>
                <thead>
                  <tr>
                    <th scope="col" className={TH}>Request</th>
                    <th scope="col" className={TH}>For</th>
                    <th scope="col" className={`${TH} max-[899px]:hidden`}>Requested by</th>
                    <th scope="col" className={TH}>Status</th>
                    <th scope="col" className={`${TH} pr-0`}><span className="sr-only">Details</span></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((a) => {
                    const what = subject(a);
                    return (
                      <tr key={a.id} className={TR}>
                        <th scope="row" className={`${TD} font-semibold`}>
                          {ACTION_LABEL[a.action] ?? a.action}
                          <span className="block text-[15px] font-normal text-muted">#{a.id}</span>
                        </th>
                        <td className={TD}>
                          <span className="break-words">{what.main}</span>
                          {what.sub && <span className="block text-[15px] text-muted tabular-nums">{what.sub}</span>}
                        </td>
                        <td className={`${TD} max-[899px]:hidden`}>
                          <span className="break-words">{a.requested_by}</span>
                          <span className="block text-[15px] text-muted">{istDateTime(a.created_at)}{a.requested_source === "mcp" && " · AI assistant"}</span>
                        </td>
                        <td className={TD}><StatusBadge status={statusOf(a)} /></td>
                        <td className={`${TD} w-11 pr-0`}>
                          <button type="button" className="btn-ghost w-11 px-0" title="View details" aria-label={`View details of request #${a.id}`} onClick={() => setView(a)}>
                            <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                              <path d="M1.8 10S4.7 4.5 10 4.5 18.2 10 18.2 10 15.3 15.5 10 15.5 1.8 10 1.8 10Z" />
                              <circle cx="10" cy="10" r="2.5" />
                            </svg>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="-mx-[22px] -mb-[22px] empty:hidden">
                <Pagination page={page} hasMore={!!list.data?.has_more} onPage={setPage} />
              </div>
            </section>
          )}
        </>
      )}

      <Modal
        open={!!view}
        onClose={() => setView(null)}
        title={view ? `${ACTION_LABEL[view.action] ?? view.action} #${view.id}` : ""}
        footer={
          view && waiting(view) && canDecide(view) ? (
            <>
              <button className="btn-secondary" onClick={() => startDecision(view, "reject")}>Reject</button>
              <button className="btn-primary" onClick={() => startDecision(view, "approve")}>Approve</button>
            </>
          ) : (
            <button className="btn-secondary" onClick={() => setView(null)}>Close</button>
          )
        }
      >
        {view && <Details a={view} canDecide={canDecide(view)} />}
      </Modal>

      <Modal
        open={!!decide}
        onClose={() => setDecide(null)}
        title={decide?.decision === "approve" ? `Approve: ${ACTION_LABEL[decide?.a.action] ?? ""}` : "Reject request?"}
        footer={
          <>
            <button className="btn-secondary" onClick={() => setDecide(null)} disabled={busy}>{closed ? "Close" : "Back"}</button>
            {!closed && <button className={decide?.decision === "approve" ? "btn-primary" : "btn-danger"} onClick={submit} disabled={busy}>
              {busy ? "Working…" : decide?.decision === "approve" ? (["refund", "campaign_send", "customer_merge"].includes(decide.a.action) ? "Approve and run now" : "Approve") : "Reject"}
            </button>}
          </>
        }
      >
        {decide && (
          <div className="space-y-3 text-sm">
            <p className="font-medium">{decide.a.summary}</p>
            <PayloadSummary a={decide.a} />
            {decide.decision === "approve" && ["refund", "campaign_send", "customer_merge"].includes(decide.a.action) && (
              <Notice tone="warn">This runs immediately and cannot be undone{decide.a.action === "refund" ? " — money will be returned" : decide.a.action === "campaign_send" ? " — messages will start sending in batches" : ""}.</Notice>
            )}
            {decide.decision === "approve" && ["settings_change", "bulk_archive"].includes(decide.a.action) && (
              <Notice tone="info">Approving lets the requester complete the change. It is applied when they confirm with the same request.</Notice>
            )}
            <div>
              <label className="label" htmlFor="apv-reason">{decide.decision === "reject" ? "Reason (required)" : "Note (optional)"}</label>
              <textarea id="apv-reason" className="input" rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={decide.decision === "reject" ? "e.g. Amount too high — refund only the damaged item" : ""} />
            </div>
            {error && <p className="text-red-700" role="alert">{error}</p>}
          </div>
        )}
      </Modal>

      <Modal open={!!result} onClose={() => setResult(null)} title={result?.decision === "approve" ? "Approved" : "Rejected"} footer={<button className="btn-primary" onClick={() => setResult(null)}>Done</button>}>
        {result && <ResultView r={result} />}
      </Modal>
    </div>
  );
}

/** Everything about one request, shown in the dialog the eye button opens. */
function Details({ a, canDecide }: { a: any; canDecide: boolean }) {
  const status = statusOf(a);
  return (
    <div className="space-y-4">
      <p className="font-semibold">{a.summary}</p>
      {status === "failed" && (
        <Notice tone="danger">
          Failed{a.error ? `: ${a.error}` : "."}{a.action === "refund" ? " To try again, open the order and start a new refund." : ""}
        </Notice>
      )}
      {status === "pending" && !canDecide && <Notice tone="info">Your role can't approve this type of request.</Notice>}
      <div className="rounded-[14px] bg-mist px-4 py-3.5">
        <PayloadSummary a={a} />
      </div>
      <KeyValue
        rows={[
          ["Status", <StatusBadge key="s" status={status} />],
          ["Requested by", `${a.requested_by} (${a.requested_source === "mcp" ? "AI assistant" : "admin panel"})`],
          ["Requested on", istDateTime(a.created_at)],
          ...(a.status === "pending" ? ([[status === "expired" ? "Expired on" : "Expires on", istDateTime(a.expires_at)]] as [string, string][]) : []),
          ...(a.decided_by ? ([["Decided by", a.decided_by], ["Decided on", istDateTime(a.decided_at)]] as [string, string][]) : []),
          ...(a.decision_note ? ([["Note", a.decision_note]] as [string, string][]) : []),
          ...(a.executed_at ? ([["Run on", istDateTime(a.executed_at)]] as [string, string][]) : []),
        ]}
      />
      <details>
        <summary className="cursor-pointer text-[15px] text-muted">Technical details</summary>
        <pre className="mt-2 overflow-x-auto rounded bg-stone-900 p-2 text-xs text-stone-100">{prettyJson(a.payload)}</pre>
      </details>
    </div>
  );
}

function ResultView({ r }: { r: { a: any; decision: string; data: any } }) {
  if (r.decision === "reject") return <p className="text-sm">Request #{r.a.id} was rejected. Nothing was changed.</p>;
  const d = r.data ?? {};
  if (r.a.action === "refund") {
    const res = d.result ?? d;
    return (
      <Notice tone="success">
        {d.already_executed ? "This refund had already been executed — nothing was refunded twice." : `Refund of ${rupees(res.amount_paise)} ${res.status === "pending" ? "submitted to Razorpay" : "recorded"} for order ${res.order_number} via ${res.method}.`}
      </Notice>
    );
  }
  if (r.a.action === "campaign_send") {
    const res = d.result ?? d;
    return (
      <Notice tone="success">
        {d.already_executed ? "This campaign was already confirmed — nothing was sent twice." : `Campaign ${res.status === "scheduled" ? "scheduled" : "confirmed"}${res.recipients != null ? ` — ${res.recipients} recipients queued` : ""}. Messages go out in batches within the send window.`}
      </Notice>
    );
  }
  if (r.a.action === "customer_merge") return <Notice tone="success">Customers merged. The duplicate's orders, addresses and history now sit on the kept profile.</Notice>;
  return (
    <div className="space-y-2 text-sm">
      <Notice tone="success">Approved. The requester can now complete the change with their approval token.</Notice>
      <pre className="overflow-x-auto rounded bg-stone-50 p-2 text-xs">{prettyJson({ status: d.status, action: d.action })}</pre>
    </div>
  );
}
