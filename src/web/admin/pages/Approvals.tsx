import { useState } from "react";
import { Link } from "react-router";
import { adminApi, ApiError } from "../../lib/api";
import { istDateTime, rupees } from "../../lib/format";
import { useSession } from "../session";
import { EmptyState, ErrorBanner, Modal, Notice, PAGE_SIZE, PageHeader, Pagination, Spinner, StatusBadge, Tabs, useAsync } from "../ui";
import { describeError, KeyValue, type Page, prettyJson } from "./_ops/common";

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
  const [decide, setDecide] = useState<{ a: any; decision: "approve" | "reject" } | null>(null);
  const [result, setResult] = useState<{ a: any; decision: string; data: any } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");

  const forbidden = list.error instanceof ApiError && list.error.code === "FORBIDDEN";
  const now = new Date().toISOString();
  const rows = (list.data?.items ?? []) as any[];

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
            <div className="space-y-3">
              {rows.map((a) => {
                const expired = a.status === "pending" && a.expires_at < now;
                const canDecide = can(ACTION_PERM[a.action] ?? "approvals:decide") && can("approvals:decide");
                return (
                  <article key={a.id} className="card p-[22px]">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="font-semibold">{ACTION_LABEL[a.action] ?? a.action}</h2>
                          <StatusBadge status={expired ? "expired" : a.status} />
                          {a.requested_source === "mcp" && <span className="badge bg-violet-100 text-violet-800">AI assistant</span>}
                          <span className="text-xs text-stone-400">#{a.id}</span>
                        </div>
                        <p className="mt-1 text-ink-soft">{a.summary}</p>
                        <p className="mt-1 text-[15px] text-muted">
                          Requested by {a.requested_by} ({a.requested_source === "mcp" ? "via MCP" : "admin panel"}) · {istDateTime(a.created_at)}
                          {a.status === "pending" && !expired && ` · expires ${istDateTime(a.expires_at)}`}
                          {a.decided_by && ` · decided by ${a.decided_by} ${istDateTime(a.decided_at)}`}
                          {a.executed_at && ` · executed ${istDateTime(a.executed_at)}`}
                        </p>
                      </div>
                      {a.status === "pending" && !expired && canDecide && (
                        <div className="flex gap-2">
                          <button className="btn-secondary" onClick={() => { setError(null); setDecide({ a, decision: "reject" }); }}>Reject</button>
                          <button className="btn-primary" onClick={() => { setError(null); setDecide({ a, decision: "approve" }); }}>Approve</button>
                        </div>
                      )}
                      {a.status === "pending" && !expired && !canDecide && <span className="text-[15px] text-muted">Your role can't approve this type.</span>}
                    </div>
                    <div className="mt-3 rounded-[14px] bg-mist px-4 py-3.5">
                      <PayloadSummary a={a} />
                    </div>
                    <details className="mt-2">
                      <summary className="cursor-pointer text-[15px] text-muted">Exact request (immutable)</summary>
                      <pre className="mt-1 overflow-x-auto rounded bg-stone-900 p-2 text-xs text-stone-100">{prettyJson(a.payload)}</pre>
                    </details>
                  </article>
                );
              })}
              <Pagination page={page} hasMore={!!list.data?.has_more} onPage={setPage} />
            </div>
          )}
        </>
      )}

      <Modal
        open={!!decide}
        onClose={() => setDecide(null)}
        title={decide?.decision === "approve" ? `Approve: ${ACTION_LABEL[decide?.a.action] ?? ""}` : "Reject request?"}
        footer={
          <>
            <button className="btn-secondary" onClick={() => setDecide(null)} disabled={busy}>Back</button>
            <button className={decide?.decision === "approve" ? "btn-primary" : "btn-danger"} onClick={submit} disabled={busy}>
              {busy ? "Working…" : decide?.decision === "approve" ? (["refund", "campaign_send", "customer_merge"].includes(decide.a.action) ? "Approve and run now" : "Approve") : "Reject"}
            </button>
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
