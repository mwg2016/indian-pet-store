import { Fragment, useEffect, useState } from "react";
import { adminApi } from "../../lib/api";
import { istDateTime } from "../../lib/format";
import { ErrorBanner, PAGE_SIZE, PageHeader, Pagination, Spinner, useAsync } from "../ui";
import { addDaysToDate, istDayStartUtc, type Page, prettyJson, useDebounced, useUrlFilters } from "./_ops/common";

const FILTERS = ["actor", "action", "resource_type", "resource_id", "source", "from", "to"] as const;
const RESOURCE_TYPES = ["order", "product", "variant", "category", "customer", "discount", "delivery_zone", "campaign", "template", "reminder", "settings", "user", "export", "approval", "group"];
const SOURCES: Record<string, string> = { admin: "Admin panel", mcp: "AI assistant (MCP)", storefront: "Storefront", cron: "Scheduled job", webhook: "Webhook" };

const OUTCOME_CLS: Record<string, string> = { success: "bg-emerald-50 text-emerald-700", denied: "bg-red-100 text-red-800", error: "bg-orange-100 text-orange-800" };

export default function AuditLog() {
  const { values: f, set, page } = useUrlFilters(FILTERS);
  const [text, setText] = useState({ actor: f.actor, action: f.action, resource_id: f.resource_id });
  const dt = useDebounced(text, 400);
  useEffect(() => {
    if (dt.actor !== f.actor || dt.action !== f.action || dt.resource_id !== f.resource_id) set(dt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dt]);
  const input = {
    actor: f.actor || undefined,
    action: f.action || undefined,
    resource_type: f.resource_type || undefined,
    resource_id: f.resource_id || undefined,
    source: f.source || undefined,
    from: f.from ? istDayStartUtc(f.from) : undefined,
    to: f.to ? istDayStartUtc(addDaysToDate(f.to, 1)) : undefined,
    page,
    limit: PAGE_SIZE,
  };
  const list = useAsync(() => adminApi.op<Page<any>>("get_audit_log", input), [JSON.stringify(input)]);
  const [open, setOpen] = useState<number | null>(null);
  const rows = (list.data?.items ?? []) as any[];
  const any = FILTERS.some((k) => f[k]);

  return (
    <div>
      <PageHeader title="Audit log" description="Append-only record of who did what, when and from where — staff, AI assistants, customers and system jobs. Personal data is redacted." />
      <div className="card mb-4 grid gap-3.5 p-[22px] sm:grid-cols-2 lg:grid-cols-5">
        <div>
          <label className="label" htmlFor="a-actor">Actor</label>
          <input id="a-actor" className="input" type="search" placeholder="email or label" value={text.actor} onChange={(e) => setText({ ...text, actor: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor="a-action">Action starts with</label>
          <input id="a-action" className="input" type="search" placeholder="e.g. order., refund, mcp." value={text.action} onChange={(e) => setText({ ...text, action: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor="a-rt">Resource</label>
          <select id="a-rt" className="input" value={f.resource_type} onChange={(e) => set({ resource_type: e.target.value })}>
            <option value="">Any</option>
            {RESOURCE_TYPES.map((r) => <option key={r} value={r}>{r.replace(/_/g, " ")}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="a-rid">Resource id / number</label>
          <input id="a-rid" className="input" type="search" placeholder="e.g. PS2612-AZXS6" value={text.resource_id} onChange={(e) => setText({ ...text, resource_id: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor="a-src">Source</label>
          <select id="a-src" className="input" value={f.source} onChange={(e) => set({ source: e.target.value })}>
            <option value="">Any</option>
            {Object.entries(SOURCES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="a-from">From (IST)</label>
          <input id="a-from" className="input" type="date" value={f.from} onChange={(e) => set({ from: e.target.value })} />
        </div>
        <div>
          <label className="label" htmlFor="a-to">To (IST, inclusive)</label>
          <input id="a-to" className="input" type="date" value={f.to} onChange={(e) => set({ to: e.target.value })} />
        </div>
        {any && (
          <div className="sm:col-span-2 lg:col-span-5">
            <button
              className="btn-ghost text-sm"
              onClick={() => {
                setText({ actor: "", action: "", resource_id: "" });
                set({ actor: "", action: "", resource_type: "", resource_id: "", source: "", from: "", to: "" });
              }}
            >
              Clear filters
            </button>
          </div>
        )}
      </div>

      <ErrorBanner error={list.error} onRetry={list.reload} />
      <div className="card overflow-hidden">
        {list.loading && !list.data ? (
          <Spinner />
        ) : rows.length === 0 ? (
          <p className="p-10 text-center text-[15px] text-muted">No audit entries match.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="admin-t">
              <thead className="text-muted">
                <tr>
                  <th scope="col" className="px-3 py-2">When (IST)</th>
                  <th scope="col" className="px-3 py-2">Who</th>
                  <th scope="col" className="px-3 py-2">Action</th>
                  <th scope="col" className="px-3 py-2">Resource</th>
                  <th scope="col" className="px-3 py-2">Outcome</th>
                  <th scope="col" className="px-3 py-2"><span className="sr-only">Details</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {rows.map((r) => (
                  <Fragment key={r.id}>
                    <tr className={open === r.id ? "bg-green-soft" : ""}>
                      <td className="whitespace-nowrap text-[15px] text-muted">{istDateTime(r.created_at)}</td>
                      <td className="px-3 py-2">
                        <div className="font-medium">{r.actor_label}</div>
                        <div className="text-[15px] text-muted">{SOURCES[r.source] ?? r.source}{r.actor_type !== "user" ? ` · ${r.actor_type}` : ""}</div>
                      </td>
                      <td className="px-3 py-2 font-mono text-xs">{r.action}</td>
                      <td className="px-3 py-2 text-xs">{r.resource_type ? `${r.resource_type} ${r.resource_id ?? ""}` : "—"}</td>
                      <td className="px-3 py-2"><span className={`badge ${OUTCOME_CLS[r.outcome] ?? "bg-stone-100"}`}>{r.outcome}</span></td>
                      <td className="px-3 py-2 text-right">
                        <button className="btn-ghost px-3" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>
                          {open === r.id ? "Hide" : "Details"}
                        </button>
                      </td>
                    </tr>
                    {open === r.id && (
                      <tr className="bg-mist">
                        <td colSpan={6} className="px-3 py-3">
                          <div className="grid gap-3 lg:grid-cols-2">
                            {r.detail && (
                              <div className="lg:col-span-2 text-sm">
                                <span className="font-medium">Detail:</span> {r.detail}
                              </div>
                            )}
                            <JsonBlock label="Before" value={r.before_json} />
                            <JsonBlock label="After" value={r.after_json} />
                            <div className="text-[15px] text-muted lg:col-span-2">
                              Entry #{r.id} · request {r.request_id ?? "—"} · IP {r.ip ?? "—"}
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
            <Pagination page={page} hasMore={!!list.data?.has_more} onPage={(p) => set({ page: p })} />
          </div>
        )}
      </div>
    </div>
  );
}

function JsonBlock({ label, value }: { label: string; value: string | null }) {
  if (!value) return null;
  return (
    <div>
      <div className="mb-1 text-[15px] font-semibold text-ink">{label}</div>
      <pre className="max-h-64 overflow-auto rounded bg-white p-2 text-xs ring-1 ring-stone-200">{prettyJson(value)}</pre>
    </div>
  );
}
