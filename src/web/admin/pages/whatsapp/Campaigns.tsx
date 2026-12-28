import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { adminApi } from "../../../lib/api";
import { rupees } from "../../../lib/format";
import { usePeek } from "../../peek";
import { useSession } from "../../session";
import { EmptyState, PAGE_SIZE, PageHeader, Pagination, Spinner, StatusBadge, Tabs, useAsync } from "../../ui";
import { OpError } from "../_crm/kit";
import { Card, LINK, shortDate, T } from "./waKit";

interface Row {
  id: number;
  name: string;
  status: string;
  template_name: string;
  estimated_recipients: number | null;
  suppressed_count: number | null;
  estimated_cost_millipaise: number | null;
  spent_millipaise: number;
  sent_count: number;
  scheduled_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_by: string;
  created_at: string;
}

interface Counts { sent: number; delivered: number; read: number; failed: number; opt_outs: number }

type Filter = "" | "draft" | "scheduled" | "sending" | "paused" | "completed" | "cancelled";

const money = (millipaise: number) => rupees(Math.round(millipaise / 1000), { decimals: true });

function whenText(r: Row) {
  if (r.started_at) return shortDate(r.started_at);
  if (r.scheduled_at) return `Scheduled for ${shortDate(r.scheduled_at)}`;
  return `Created ${shortDate(r.created_at)}`;
}

export default function Campaigns() {
  const { can } = useSession();
  const navigate = useNavigate();
  return (
    <div>
      <PageHeader
        title="WhatsApp campaigns"
        description="Offers go only to customers who opted in. Each send is previewed, costed and approved by a person first."
        actions={can("campaigns:write") ? <button className="btn-primary" onClick={() => navigate("/admin/campaigns/new")}>New campaign</button> : undefined}
      />
      <PastCampaigns />
    </div>
  );
}

/** "Past campaigns": status tabs and the results table. Also shown under the new-campaign form. */
export function PastCampaigns() {
  const { can } = useSession();
  const peek = usePeek();
  const [status, setStatus] = useState<Filter>("");
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [status]);
  const list = useAsync(() => adminApi.op<{ items: Row[]; has_more: boolean }>("list_campaigns", { status: status || undefined, page, limit: PAGE_SIZE }), [status, page]);

  // Delivered / read / failed / opt-out counts come from each started campaign's report (one small query each, this page only).
  const [counts, setCounts] = useState<Record<number, Counts>>({});
  useEffect(() => {
    const started = (list.data?.items ?? []).filter((r) => r.started_at && !counts[r.id]);
    if (!started.length) return;
    let live = true;
    Promise.all(started.map((r) => adminApi.op<Counts>("get_campaign_report", { campaign_id: r.id }).then((c) => [r.id, c] as const, () => null))).then((res) => {
      if (!live) return;
      setCounts((prev) => ({ ...prev, ...Object.fromEntries(res.filter(Boolean) as [number, Counts][]) }));
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.data]);

  const rows = list.data?.items ?? [];
  return (
      <Card title="Past campaigns">
        <div className="[&>[role=tablist]]:mb-0">
        <Tabs<Filter>
          value={status}
          onChange={setStatus}
          tabs={[
            { value: "", label: "All" },
            { value: "draft", label: "Drafts" },
            { value: "scheduled", label: "Scheduled" },
            { value: "sending", label: "Sending" },
            { value: "paused", label: "Paused" },
            { value: "completed", label: "Completed" },
            { value: "cancelled", label: "Cancelled" },
          ]}
        />
        </div>
        <OpError error={list.error} onRetry={list.reload} />
        {list.loading && !list.data ? (
          <Spinner />
        ) : !rows.length ? (
          <EmptyState title={status ? "No campaigns with this status" : "No campaigns yet"} hint={can("campaigns:write") ? "Start one with New campaign. Nothing is sent until you approve it." : undefined} />
        ) : (
          <>
            <div className={T.box}>
              <table className={`${T.table} min-w-[820px]`}>
                <thead>
                  <tr>
                    <th scope="col" className={`${T.head} w-[28%]`}>Campaign</th>
                    <th scope="col" className={`${T.head} w-[12%]`}>Status</th>
                    <th scope="col" className={`${T.head} w-[9%]`}>Sent</th>
                    <th scope="col" className={`${T.head} w-[11%]`}>Delivered</th>
                    <th scope="col" className={`${T.head} w-[9%]`}>Read</th>
                    <th scope="col" className={`${T.head} w-[9%]`}>Failed</th>
                    <th scope="col" className={`${T.head} w-[10%]`}>Opted out</th>
                    <th scope="col" className={`${T.head} w-[12%]`}>Spend</th>
                  </tr>
                </thead>
                <tbody className={T.body}>
                  {rows.map((r) => {
                    const c = counts[r.id];
                    const started = !!r.started_at;
                    const n = (v: number | undefined) => (started ? (v ?? "…") : "—");
                    return (
                      <tr key={r.id} className="cursor-pointer hover:bg-mist" onClick={() => peek(`/admin/campaigns/${r.id}`)}>
                        <th scope="row" className={T.rowHead}>
                          <Link to={`/admin/campaigns/${r.id}`} className={LINK} onClick={(e) => e.stopPropagation()}>{r.name}</Link>
                          <span className="block text-[15px] font-normal text-muted">{whenText(r)}, {r.template_name}</span>
                        </th>
                        <td className={T.cell}><StatusBadge status={r.status} /></td>
                        <td className={T.cell}>{started ? (c?.sent ?? r.sent_count) : "—"}</td>
                        <td className={T.cell}>{n(c?.delivered)}</td>
                        <td className={T.cell}>{n(c?.read)}</td>
                        <td className={T.cell}>{n(c?.failed)}</td>
                        <td className={T.cell}>{n(c?.opt_outs)}</td>
                        <td className={`${T.cell} whitespace-nowrap`}>
                          {started || r.spent_millipaise ? money(r.spent_millipaise) : r.estimated_cost_millipaise != null ? <span className="text-muted">est. {money(r.estimated_cost_millipaise)}</span> : "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination page={page} hasMore={!!list.data?.has_more} onPage={setPage} />
          </>
        )}
      </Card>
  );
}
