import { useEffect, useState } from "react";
import { Link } from "react-router";
import { adminApi } from "../../../lib/api";
import { istDateTime } from "../../../lib/format";
import { useSession } from "../../session";
import { DataTable, Notice, PAGE_SIZE, PageHeader, Pagination, Spinner, StatusBadge, Tabs, useAsync } from "../../ui";
import { Chip, ConfirmModal, OpError, relativeTime, useOp, usePolling } from "../_crm/kit";

interface Job {
  id: number;
  kind: "wa_template" | "wa_text";
  status: string;
  attempts: number;
  run_after: string;
  last_error: string | null;
  related_type: string | null;
  related_id: number | null;
  dedupe_key: string;
  created_at: string;
  updated_at: string;
}

type StatusFilter = "" | "pending" | "leased" | "done" | "failed" | "dead" | "ambiguous" | "cancelled";

function relatedLink(j: Job) {
  if (!j.related_type || !j.related_id) return <span className="text-muted">—</span>;
  const to =
    j.related_type === "order" ? `/admin/orders/${j.related_id}` : j.related_type === "campaign" ? `/admin/campaigns/${j.related_id}` : j.related_type === "reminder" ? `/admin/reminders` : null;
  const label = `${j.related_type.charAt(0).toUpperCase()}${j.related_type.slice(1)} #${j.related_id}`;
  return to ? <Link to={to} className="font-semibold text-green underline underline-offset-4">{label}</Link> : <span>{label}</span>;
}

export default function Outbox() {
  const { can } = useSession();
  const [status, setStatus] = useState<StatusFilter>("");
  const [related, setRelated] = useState("");
  const [page, setPage] = useState(1);
  const [retry, setRetry] = useState<Job | null>(null);
  const [checked, setChecked] = useState(false);
  const op = useOp();
  useEffect(() => setPage(1), [status]);
  useEffect(() => setChecked(false), [retry]);
  const list = useAsync(() => adminApi.op<{ items: Job[]; has_more: boolean }>("list_outbox", { status: status || undefined, page, limit: PAGE_SIZE }), [status, page]);
  usePolling(() => void list.reload(), 30_000, status === "" || status === "pending" || status === "leased");
  const rows = (list.data?.items ?? []).filter((j) => !related || j.related_type === related);

  return (
    <div>
      <PageHeader
        title="Message queue"
        description="Every WhatsApp message goes through this queue. Consent, the template and the send window are checked again right before sending. Each event is sent at most once."
      />
      <Tabs<StatusFilter>
        value={status}
        onChange={setStatus}
        tabs={[
          { value: "", label: "All" },
          { value: "pending", label: "Pending" },
          { value: "leased", label: "Sending" },
          { value: "done", label: "Sent" },
          { value: "failed", label: "Failed" },
          { value: "dead", label: "Dead letter" },
          { value: "ambiguous", label: "Ambiguous" },
          { value: "cancelled", label: "Cancelled" },
        ]}
      />
      {status === "ambiguous" && (
        <Notice tone="warn">
          An <strong>ambiguous</strong> send means the connection dropped while sending, so WhatsApp may or may not have delivered it. These are never retried
          automatically, so the customer isn't messaged twice. Check the customer's conversation first.
        </Notice>
      )}
      <div className="card">
        <div className="flex flex-wrap items-end gap-x-4 gap-y-2 px-[22px] pt-[22px] pb-2">
          <div className="w-full max-w-[240px]">
            <label htmlFor="ob-rel" className="label">Type</label>
            <select id="ob-rel" className="input" value={related} onChange={(e) => setRelated(e.target.value)}>
            <option value="">All types</option>
            <option value="order">Order updates</option>
            <option value="reminder">Reminders</option>
            <option value="campaign">Campaigns</option>
              <option value="otp">Login codes</option>
            </select>
          </div>
          {related && <span className="pb-3 text-[15px] text-muted">Filters the current page</span>}
        </div>
        <OpError error={list.error} onRetry={list.reload} />
        {list.loading && !list.data ? (
          <Spinner />
        ) : (
          <>
            <DataTable<Job>
              rows={rows}
              rowKey={(j) => j.id}
              empty="The queue is empty"
              columns={[
                { key: "id", header: "#", render: (j) => j.id },
                {
                  key: "what",
                  header: "Message",
                  render: (j) => (
                    <div>
                      {relatedLink(j)}
                      <div className="text-sm break-all text-muted" title="Dedupe key: one send per event">{j.dedupe_key}</div>
                    </div>
                  ),
                },
                { key: "kind", header: "Kind", render: (j) => <Chip>{j.kind === "wa_text" ? "Free text" : "Template"}</Chip> },
                { key: "status", header: "Status", render: (j) => <StatusBadge status={j.status === "leased" ? "sending" : j.status} label={j.status === "leased" ? "sending" : j.status} /> },
                { key: "attempts", header: "Tries", className: "text-right", render: (j) => j.attempts },
                {
                  key: "next",
                  header: "Next attempt",
                  className: "whitespace-nowrap",
                  render: (j) => (j.status === "pending" ? <span title={istDateTime(j.run_after)}>{relativeTime(j.run_after)}</span> : <span className="text-muted">—</span>),
                },
                { key: "err", header: "Last error", render: (j) => (j.last_error ? <span className="block max-w-[18rem] truncate text-[15px] text-red-text" title={j.last_error}>{j.last_error}</span> : null) },
                { key: "updated", header: "Updated", className: "whitespace-nowrap", render: (j) => istDateTime(j.updated_at) },
                {
                  key: "actions",
                  header: <span className="relative block"><span className="sr-only">Actions</span></span>,
                  className: "text-right",
                  render: (j) =>
                    can("messages:send") && ["failed", "dead", "ambiguous"].includes(j.status) ? (
                      <button className="btn-secondary" onClick={() => setRetry(j)}>Retry</button>
                    ) : null,
                },
              ]}
            />
            <Pagination page={page} hasMore={!!list.data?.has_more} onPage={setPage} />
          </>
        )}
      </div>

      <ConfirmModal
        open={!!retry}
        onClose={() => setRetry(null)}
        title={retry?.status === "ambiguous" ? "Retry a possibly-delivered message?" : "Retry this message?"}
        confirmLabel={retry?.status === "ambiguous" ? "I checked: retry" : "Retry"}
        tone={retry?.status === "ambiguous" ? "danger" : "primary"}
        busy={op.busy}
        disabled={retry?.status === "ambiguous" && !checked}
        onConfirm={async () => {
          if (!retry) return;
          const r = await op.run(() => adminApi.op("retry_outbox_job", { job_id: retry.id, confirm_not_delivered: retry.status === "ambiguous" ? true : undefined }), "Message queued again");
          setRetry(null);
          if (r) list.reload();
        }}
      >
        {retry?.status === "ambiguous" ? (
          <>
            <p>
              WhatsApp may already have delivered message #{retry.id} ({retry.dedupe_key}). Retrying could send it twice. Open the customer's conversation in the inbox and
              check first.
            </p>
            <label className="flex items-start gap-3">
              <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
              <span>I checked the conversation and this message was <strong>not</strong> delivered.</span>
            </label>
          </>
        ) : (
          <p>The message is queued again. Consent, the template and the send window are re-checked before it is sent.</p>
        )}
      </ConfirmModal>
    </div>
  );
}
