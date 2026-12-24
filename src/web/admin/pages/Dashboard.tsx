import { useState } from "react";
import { Link } from "react-router";
import { adminApi } from "../../lib/api";
import { ORDER_STATUS_LABEL, istDateTime, rupees } from "../../lib/format";
import { useSession } from "../session";
import { EmptyState, ErrorBanner, PageHeader, Spinner, useAsync } from "../ui";
import { addDaysToDate, istDayStartUtc, todayIst, WarningBadge } from "./_ops/common";

const RANGES = [
  { value: "14", label: "Last 14 days" },
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "month", label: "This month" },
  { value: "today", label: "Today" },
] as const;
type Range = (typeof RANGES)[number]["value"];

/** Stage tiles (white, hairline border in the design). Delivered counts orders placed in the chosen range. */
const STAGES: { key: string }[] = [
  { key: "pending_payment" },
  { key: "placed" },
  { key: "confirmed" },
  { key: "processing" },
  { key: "out_for_delivery" },
  { key: "delivered" },
  { key: "return_requested" },
];

function firstDay(range: Range): string {
  const today = todayIst();
  if (range === "today") return today;
  if (range === "month") return today.slice(0, 8) + "01";
  return addDaysToDate(today, -(Number(range) - 1));
}

const dayFmt = (day: string, opts: Intl.DateTimeFormatOptions) => new Date(`${day}T12:00:00+05:30`).toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata", ...opts });

function rangeLabel(from: string, to: string) {
  if (from === to) return dayFmt(to, { day: "numeric", month: "short" });
  const sameMonth = from.slice(0, 7) === to.slice(0, 7);
  return `${sameMonth ? dayFmt(from, { day: "numeric" }) : dayFmt(from, { day: "numeric", month: "short" })} to ${dayFmt(to, { day: "numeric", month: "short" })}`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default function Dashboard() {
  const { can } = useSession();
  const [range, setRange] = useState<Range>("14");
  const from = firstDay(range);
  const today = todayIst();
  const dash = useAsync(() => adminApi.op<any>("get_dashboard", { from: istDayStartUtc(from) }), [from]);
  const approvals = useAsync(() => (can("approvals:decide") ? adminApi.op<any>("list_approvals", { status: "pending", limit: 3 }) : Promise.resolve(null)), []);

  const d = dash.data;
  const sales = d?.sales;
  const attention = d?.attention ?? {};
  const pipeline = sales?.open_pipeline ?? {};
  const toDeliver = ["placed", "confirmed", "processing", "out_for_delivery"].reduce((a, k) => a + (pipeline[k] ?? 0), 0);
  const waiting = attention.approvals ?? 0;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={`${dayFmt(today, { weekday: "long" })}, ${dayFmt(today, { day: "numeric", month: "long" })}`}
        description={
          d
            ? `${plural(toDeliver, "order")} still to deliver, ${waiting ? `${plural(waiting, "thing")} ${waiting === 1 ? "needs" : "need"} your approval` : "nothing waiting for approval"}`
            : "Times in India time"
        }
        actions={
          <>
            <select className="input w-auto font-semibold" aria-label="Date range" value={range} onChange={(e) => setRange(e.target.value as Range)}>
              {RANGES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
            </select>
            {can("orders:write") && <Link to="/admin/orders/new" className="btn-primary">New order</Link>}
          </>
        }
      />
      <ErrorBanner error={dash.error} onRetry={dash.reload} />
      {dash.loading && !d && <Spinner />}
      {d && (
        <>
          <div className="flex flex-wrap gap-5">
            <SalesCard sales={sales} from={from} to={today} />
            <section className="card flex min-w-0 flex-[1_1_300px] flex-col px-[22px] py-2.5">
              {[
                { label: "Orders", sub: `${plural(sales.returning_customers ?? 0, "returning customer")}`, v: String(sales.orders ?? 0), to: "/admin/orders", show: can("orders:read") },
                { label: "Average order", sub: "Net of refunds", v: rupees(sales.orders ? Math.round(sales.net_sales_paise / sales.orders / 100) * 100 : 0), to: "/admin/reports", show: true },
                { label: "Cash to collect", sub: `${plural(sales.cod_outstanding?.orders ?? 0, "order")} unpaid on delivery`, v: rupees(sales.cod_outstanding?.outstanding_paise), to: "/admin/orders?cod=1", show: can("orders:read") },
                { label: "Reminders sent", sub: `${d.reminders?.converted_30d ?? 0} led to an order, last 30 days`, v: String(d.reminders?.sent_30d ?? 0), to: "/admin/reminders", show: can("reminders:read") },
                {
                  label: "WhatsApp spend",
                  sub: `${((d.message_spend?.rows ?? []) as any[]).reduce((a, r) => a + (r.messages ?? 0), 0)} messages, estimated`,
                  v: rupees(d.message_spend?.total_est_cost_paise ?? 0),
                  to: "/admin/campaigns",
                  show: can("campaigns:read"),
                },
              ]
                .filter((k) => k.show)
                .map((k, i, arr) => (
                  <Link key={k.label} to={k.to} className={`flex flex-1 items-center justify-between gap-3 py-[13px] text-ink no-underline ${i < arr.length - 1 ? "border-b border-line" : ""}`}>
                    <span>
                      <strong className="block font-semibold">{k.label}</strong>
                      <span className="text-[15px] text-muted">{k.sub}</span>
                    </span>
                    <strong className="text-[26px] leading-none font-semibold whitespace-nowrap">{k.v}</strong>
                  </Link>
                ))}
            </section>
          </div>

          <section className="card flex flex-col gap-3.5 p-[22px]">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
              <h2 className="text-[17px] leading-[1.3] font-semibold">Orders by stage</h2>
              {can("orders:read") && <Link to="/admin/orders" className="py-2 font-semibold text-green no-underline">Open orders</Link>}
            </div>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(140px,100%),1fr))] gap-2.5">
              {STAGES.filter((s) => s.key !== "return_requested" || pipeline.return_requested).map((s) => {
                const n = s.key === "delivered" ? sales.delivered_orders ?? 0 : pipeline[s.key] ?? 0;
                return (
                  <Link key={s.key} to={`/admin/orders?status=${s.key}`} className="flex flex-col gap-1 rounded-[6px] border border-line bg-white px-4 py-3.5 text-ink no-underline hover:border-green">
                    <strong className="text-[28px] leading-none font-semibold">{n}</strong>
                    <span className="font-medium">{s.key === "pending_payment" ? "Pending payment" : ORDER_STATUS_LABEL[s.key]}</span>
                  </Link>
                );
              })}
            </div>
          </section>

          <div className="flex flex-wrap gap-5">
            <Attention approvals={approvals.data?.items ?? []} attention={attention} inventory={d.inventory} can={can} />
            <section className="card flex min-w-0 flex-[1_1_440px] flex-col gap-3.5 p-[22px]">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
                <h2 className="text-[17px] leading-[1.3] font-semibold">Running low</h2>
                <Link to="/admin/inventory" className="py-2 font-semibold text-green no-underline">Adjust stock</Link>
              </div>
              {(d.inventory_warnings ?? []).length === 0 ? (
                <EmptyState title="Nothing is running low" hint="Products appear here when available stock drops to their alert level or a batch is near its expiry date." />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-separate border-spacing-0 text-left">
                    <thead>
                      <tr className="[&>th]:border-b [&>th]:border-line [&>th]:pr-3.5 [&>th]:pb-3 [&>th]:text-[15px] [&>th]:font-medium [&>th]:text-muted">
                        <th scope="col" className="w-[58%]">Product</th>
                        <th scope="col" className="w-[20%]">Available</th>
                        <th scope="col" className="w-[22%]">Alert below</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(d.inventory_warnings as any[]).map((w, i, arr) => (
                        <tr key={`${w.variant_id}-${w.warning}`} className={`[&>*]:py-3 [&>*]:pr-3.5 [&>*]:align-middle ${i < arr.length - 1 ? "[&>*]:border-b [&>*]:border-line" : ""}`}>
                          <th scope="row" className="font-semibold">
                            <Link to={`/admin/products/${w.product_id}`} className="text-ink no-underline hover:underline">{w.product_name}{w.title ? `, ${w.title}` : ""}</Link>
                          </th>
                          <td>{w.warning === "low_stock" ? w.available : <WarningBadge warning={w.warning} />}</td>
                          <td>{w.low_stock_threshold ?? "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>

          {d.storage && <StorageMeter storage={d.storage} />}
        </>
      )}
    </div>
  );
}

function niceBelow(max: number) {
  if (max <= 0) return 0;
  const p = 10 ** Math.floor(Math.log10(max));
  return [5, 2.5, 2, 1].map((m) => m * p).find((v) => v <= max) ?? p;
}

/** Green card: net sales for the range and a bar per day (hover or focus a bar for its value). */
function SalesCard({ sales, from, to }: { sales: any; from: string; to: string }) {
  const days: { day: string; paise: number }[] = [];
  const byDay = new Map(((sales.by_day ?? []) as any[]).map((r) => [r.day, r.gross_paise ?? 0]));
  for (let day = from; day <= to; day = addDaysToDate(day, 1)) days.push({ day, paise: byDay.get(day) ?? 0 });
  const [tip, setTip] = useState<number | null>(null);
  const at = tip ?? days.length - 1;
  const max = Math.max(...days.map((x) => x.paise), 0);
  const mark = niceBelow(max);
  const peak = days.reduce((a, x) => (x.paise > a.paise ? x : a), days[0]!);
  const every = days.length > 16 ? Math.ceil(days.length / 15) : 1;
  return (
    <section className="card flex min-w-0 flex-[2_1_520px] flex-col gap-[18px] p-[22px] text-ink">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div>
          <h2 className="text-[17px] leading-[1.3] font-semibold">Net sales, {rangeLabel(from, to)}</h2>
          <strong className="block text-[36px] leading-[1.1] font-semibold tracking-[-0.02em]">{rupees(sales.net_sales_paise)}</strong>
          <div className="text-muted">{rupees(sales.gross_sales_paise)} gross, less {rupees(sales.refunds_paise)} refunded</div>
        </div>
        <div aria-live="polite" className="text-right">
          <span className="text-muted">{days[at]?.day === to ? "Today so far" : dayFmt(days[at]!.day, { day: "numeric", month: "short" })}</span>
          <strong className="block text-[22px] leading-[1.2] font-semibold">{rupees(days[at]?.paise ?? 0)}</strong>
        </div>
      </div>
      <div
        role="img"
        aria-label={max ? `Daily sales before refunds. The highest day was ${dayFmt(peak.day, { day: "numeric", month: "long" })} at ${rupees(peak.paise)}.` : "No sales in this range yet."}
        className="relative grid h-[190px] border-b border-[#C6CCC7]"
        style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}
      >
        {mark > 0 && (
          <>
            <span className="absolute inset-x-0 h-px bg-[#DFE3DF]" style={{ bottom: `${(mark / max) * 100}%` }} aria-hidden />
            <span className="absolute left-0 text-sm text-muted" style={{ bottom: `calc(${(mark / max) * 100}% + 2px)` }} aria-hidden>{rupees(mark)}</span>
          </>
        )}
        {days.map((x, i) => (
          <div key={x.day} className="relative flex h-[190px] items-end justify-center" onMouseEnter={() => setTip(i)} onMouseLeave={() => setTip(null)}>
            <div className="w-[62%] max-w-6 rounded-t" style={{ height: max ? `${Math.max((x.paise / max) * 189, x.paise ? 2 : 0)}px` : 0, background: i === at ? "#1F4D3A" : "#A9BFB4" }} />
          </div>
        ))}
      </div>
      <div aria-hidden className="-mt-2.5 grid text-center text-sm text-muted" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}>
        {days.map((x, i) => <span key={x.day}>{i % every === 0 || i === days.length - 1 ? Number(x.day.slice(8)) : ""}</span>)}
      </div>
    </section>
  );
}

const ACTION_TITLE: Record<string, string> = {
  issue_refund: "Refund",
  refund_order: "Refund",
  send_campaign: "Campaign send",
  merge_customers: "Merge customer records",
};

/** Pink tiles: approvals waiting for a person, plus other things that need someone today. */
function Attention({ approvals, attention, inventory, can }: { approvals: any[]; attention: any; inventory: any; can: (p: string) => boolean }) {
  const extra: { title: string; sub: string; to: string; cta: string }[] = [];
  if (can("orders:read") && attention.rx_reviews) extra.push({ title: plural(attention.rx_reviews, "prescription") + " to review", sub: "These orders wait until a pharmacist checks the prescription.", to: "/admin/orders?rx=1", cta: "Review prescriptions" });
  if (can("messages:read") && attention.failed_messages) extra.push({ title: plural(attention.failed_messages, "message") + " failed to send", sub: "Check the reason and retry from the message queue.", to: "/admin/outbox", cta: "Open message queue" });
  if (inventory?.expired) extra.push({ title: plural(inventory.expired, "expired batch", "expired batches"), sub: "Remove them from stock so they are not sold.", to: "/admin/inventory", cta: "Open inventory" });
  const more = Math.max(0, (attention.approvals ?? 0) - approvals.length);
  return (
    <section className="card flex min-w-0 flex-[1_1_400px] flex-col gap-3.5 p-[22px]">
      <h2 className="text-[17px] leading-[1.3] font-semibold">Needs your approval</h2>
      {approvals.length === 0 && extra.length === 0 && <EmptyState title="Nothing is waiting for you" hint="Refunds, merges and campaign sends that staff or an AI assistant ask for appear here." />}
      {approvals.map((a) => (
        <div key={a.id} className="flex flex-col gap-2.5 rounded-[14px] bg-pink-soft px-[18px] py-4">
          <div>
            <strong className="text-[17px] font-semibold">{a.summary || ACTION_TITLE[a.action] || a.action}</strong>
            <div className="text-[#5C645F]">
              Requested by {a.requested_by}{a.requested_source === "mcp" ? " through an AI assistant" : ""}, {istDateTime(a.created_at)}
            </div>
          </div>
          <div className="flex flex-wrap gap-2.5">
            <Link to="/admin/approvals" className="btn-primary">Review and decide</Link>
          </div>
        </div>
      ))}
      {more > 0 && <Link to="/admin/approvals" className="py-2 font-semibold text-green no-underline">{plural(more, "more request")} waiting</Link>}
      {extra.map((x) => (
        <div key={x.title} className="flex flex-col gap-2.5 rounded-[14px] bg-pink-soft px-[18px] py-4">
          <div>
            <strong className="text-[17px] font-semibold">{x.title}</strong>
            <div className="text-[#5C645F]">{x.sub}</div>
          </div>
          <div className="flex flex-wrap gap-2.5">
            <Link to={x.to} className="btn-secondary">{x.cta}</Link>
          </div>
        </div>
      ))}
    </section>
  );
}

/** D1 database size against the Free-plan limit (docs/DATA_BUDGET.md). */
function StorageMeter({ storage }: { storage: { db_bytes: number; limit_bytes: number; pct: number; level: "ok" | "warning" | "critical" } }) {
  const mb = (b: number) => (b >= 10e6 ? (b / 1e6).toFixed(0) : (b / 1e6).toFixed(1));
  const bar = storage.level === "critical" ? "bg-red-text" : storage.level === "warning" ? "bg-red-bright" : "bg-green";
  return (
    <section className="card flex flex-col gap-2.5 px-[22px] py-[18px]">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-semibold">Database storage</span>
        <span className="text-muted tabular-nums">
          {storage.db_bytes ? `${mb(storage.db_bytes)} MB of ${mb(storage.limit_bytes)} MB (${storage.pct}%)` : "Size not reported by this environment"}
        </span>
      </div>
      <div className="h-2.5 overflow-hidden rounded-full bg-mist" role="meter" aria-label="Database storage used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={storage.pct}>
        <div className={`h-full rounded-full ${bar}`} style={{ width: `${Math.min(100, Math.max(storage.pct, storage.db_bytes ? 0.5 : 0))}%` }} />
      </div>
      {storage.level !== "ok" && (
        <p className={`rounded-xl px-3.5 py-2.5 ${storage.level === "critical" ? "bg-peach text-[#8A2F1E]" : "bg-peach text-ink"}`} role="alert">
          The Free plan allows {mb(storage.limit_bytes)} MB per database. Ask your developer to archive old records (see Data budget in the docs) before it fills up. New orders cannot be saved once it is full.
        </p>
      )}
    </section>
  );
}
