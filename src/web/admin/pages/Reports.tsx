import { useMemo, useState } from "react";
import { Link } from "react-router";
import { adminApi } from "../../lib/api";
import { rupees } from "../../lib/format";
import { useSession } from "../session";
import { DataTable, ErrorBanner, PageHeader, Spinner, Stat, Tabs, useAsync } from "../ui";
import { DailyBars, type DayPoint } from "./_ops/DailyBars";
import { addDaysToDate, istDayStartUtc, Section, todayIst } from "./_ops/common";

type Preset = "today" | "7d" | "30d" | "90d" | "custom";

function compactRupees(paise: number) {
  const r = paise / 100;
  if (r >= 1e7) return `₹${(r / 1e7).toFixed(r >= 1e8 ? 0 : 1)}Cr`;
  if (r >= 1e5) return `₹${(r / 1e5).toFixed(r >= 1e6 ? 0 : 1)}L`;
  if (r >= 1e3) return `₹${(r / 1e3).toFixed(r >= 1e4 ? 0 : 1)}K`;
  return `₹${Math.round(r)}`;
}

export default function Reports() {
  const { can } = useSession();
  const today = todayIst();
  const [preset, setPreset] = useState<Preset>("30d");
  const [custom, setCustom] = useState({ from: addDaysToDate(today, -29), to: today });

  const range = useMemo(() => {
    const days = { today: 1, "7d": 7, "30d": 30, "90d": 90 } as const;
    const fromDay = preset === "custom" ? custom.from : addDaysToDate(today, -(days[preset] - 1));
    const toDay = preset === "custom" ? custom.to : today;
    return { fromDay, toDay, from: istDayStartUtc(fromDay), to: istDayStartUtc(addDaysToDate(toDay, 1)) };
  }, [preset, custom, today]);
  const key = range.from + range.to;
  const input = { from: range.from, to: range.to };

  const sales = useAsync(() => adminApi.op<any>("get_sales_summary", input), [key]);
  const customers = useAsync(() => adminApi.op<any>("get_customer_metrics", input), [key]);
  const inventory = useAsync(() => adminApi.op<any>("get_inventory_report", {}), []);
  const spend = useAsync(() => adminApi.op<any>("get_message_spend", input), [key]);

  const points: DayPoint[] = useMemo(() => {
    const byDay = new Map<string, any>(((sales.data?.by_day ?? []) as any[]).map((d) => [d.day, d]));
    const out: DayPoint[] = [];
    for (let d = range.fromDay; d <= range.toDay && out.length < 400; d = addDaysToDate(d, 1)) {
      const row = byDay.get(d);
      out.push({ day: d, value: row?.gross_paise ?? 0, detail: `${row?.orders ?? 0} order${row?.orders === 1 ? "" : "s"}` });
    }
    return out;
  }, [sales.data, range]);

  const s = sales.data;
  const exportRange = { from: range.from, to: range.to };

  return (
    <div>
      <PageHeader
        title="Reports"
        description="Sales exclude cancelled and unpaid online orders. Refunds are shown separately. Days are in IST."
        actions={
          <>
            {can("orders:read") && <a className="btn-secondary" href={adminApi.exportUrl("sales", exportRange)}>Sales CSV</a>}
            <a className="btn-secondary" href={adminApi.exportUrl("stock")}>Stock CSV</a>
            {can("customers:read") && <a className="btn-secondary" href={adminApi.exportUrl("customers")}>Customers CSV</a>}
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Tabs<Preset>
          value={preset}
          onChange={setPreset}
          tabs={[
            { value: "today", label: "Today" },
            { value: "7d", label: "7 days" },
            { value: "30d", label: "30 days" },
            { value: "90d", label: "90 days" },
            { value: "custom", label: "Custom" },
          ]}
        />
        {preset === "custom" && (
          <div className="mb-4 flex flex-wrap items-end gap-2">
            <div>
              <label className="label" htmlFor="r-from">From</label>
              <input id="r-from" type="date" className="input" value={custom.from} max={custom.to} onChange={(e) => e.target.value && setCustom({ ...custom, from: e.target.value })} />
            </div>
            <div>
              <label className="label" htmlFor="r-to">To</label>
              <input id="r-to" type="date" className="input" value={custom.to} min={custom.from} max={today} onChange={(e) => e.target.value && setCustom({ ...custom, to: e.target.value })} />
            </div>
          </div>
        )}
      </div>

      <ErrorBanner error={sales.error} onRetry={sales.reload} />
      {sales.loading && !s ? (
        <Spinner />
      ) : (
        s && (
          <div className="space-y-6">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Stat label="Gross sales" value={rupees(s.gross_sales_paise)} hint={`${s.orders} orders`} />
              <Stat label="Net after refunds" value={rupees(s.net_sales_paise)} hint={`Refunds ${rupees(s.refunds_paise)}`} />
              <Stat label="Average order" value={rupees(s.average_order_value_paise)} />
              <Stat label="Customers" value={`${s.new_customers} new · ${s.returning_customers} repeat`} />
              <Stat label="Discounts given" value={rupees(s.discounts_paise)} />
              <Stat label="Delivery fees" value={rupees(s.delivery_fees_paise)} />
              <Stat label="GST included" value={rupees(s.gst_included_paise)} hint="Inside the gross figure" />
              <Stat label="Failed payments" value={s.payment_failures} hint="Online attempts" />
            </div>

            <Section title="Gross sales per day" description={`${points.length} day${points.length === 1 ? "" : "s"} · hover or focus a bar for the day's orders`}>
              {s.orders === 0 ? (
                <p className="py-6 text-center text-[15px] text-muted">No sales in this period.</p>
              ) : (
                <DailyBars points={points} title="Gross sales per day (IST)" format={(v) => rupees(v)} axisFormat={compactRupees} />
              )}
            </Section>

            <div className="grid gap-6 lg:grid-cols-2">
              <Section title="Top products">
                <div className="-m-4">
                  <DataTable
                    rows={s.top_products ?? []}
                    rowKey={(r: any) => r.product_id}
                    empty="No sales yet"
                    columns={[
                      { key: "product_name", header: "Product", render: (r: any) => <Link to={`/admin/products/${r.product_id}`} className="hover:underline">{r.product_name}</Link> },
                      { key: "units", header: "Units", className: "text-right tabular-nums" },
                      { key: "revenue_paise", header: "Revenue", className: "text-right tabular-nums", render: (r: any) => rupees(r.revenue_paise) },
                    ]}
                  />
                </div>
              </Section>
              <Section title="Top categories">
                <div className="-m-4">
                  <DataTable
                    rows={s.top_categories ?? []}
                    rowKey={(r: any) => r.category ?? "none"}
                    empty="No sales yet"
                    columns={[
                      { key: "category", header: "Category", render: (r: any) => r.category ?? "Uncategorised" },
                      { key: "units", header: "Units", className: "text-right tabular-nums" },
                      { key: "revenue_paise", header: "Revenue", className: "text-right tabular-nums", render: (r: any) => rupees(r.revenue_paise) },
                    ]}
                  />
                </div>
              </Section>
            </div>

            <div className="grid gap-6 lg:grid-cols-2">
              <Section title="Right now" description="Open orders and money still to collect (not limited to the period).">
                <ul className="divide-y divide-line">
                  {Object.entries((s.open_pipeline ?? {}) as Record<string, number>).length === 0 && <li className="py-2 text-stone-500">No open orders.</li>}
                  {Object.entries((s.open_pipeline ?? {}) as Record<string, number>).map(([k, n]) => (
                    <li key={k} className="flex justify-between py-2">
                      <Link to={`/admin/orders?status=${k}`} className="capitalize hover:underline">{k.replace(/_/g, " ")}</Link>
                      <span className="font-semibold tabular-nums">{n}</span>
                    </li>
                  ))}
                  <li className="flex justify-between py-2">
                    <Link to="/admin/orders?cod=1" className="hover:underline">COD / manual payment outstanding</Link>
                    <span className="font-semibold tabular-nums">{rupees(s.cod_outstanding?.outstanding_paise)} <span className="text-xs font-normal text-stone-500">({s.cod_outstanding?.orders ?? 0})</span></span>
                  </li>
                </ul>
              </Section>
              <CustomerSection res={customers} />
            </div>

            <div className="grid gap-6 lg:grid-cols-2">
              <Section title="Inventory" actions={<Link to="/admin/inventory" className="py-2 font-semibold text-green no-underline hover:underline">Inventory →</Link>}>
                <ErrorBanner error={inventory.error} onRetry={inventory.reload} />
                {inventory.data?.totals ? (
                  <dl className="grid grid-cols-2 gap-3">
                    <Mini label="Active SKUs" value={inventory.data.totals.active_skus ?? 0} />
                    <Mini label="Retail value on hand" value={rupees(inventory.data.totals.retail_value_paise)} />
                    <Mini label="Units on hand" value={(inventory.data.totals.units_on_hand ?? 0).toLocaleString("en-IN")} />
                    <Mini label="Reserved for orders" value={inventory.data.totals.units_reserved ?? 0} />
                    <Mini label="Out of stock" value={inventory.data.totals.out_of_stock ?? 0} />
                    <Mini label="Low stock / expired" value={`${inventory.data.totals.low_stock ?? 0} / ${inventory.data.totals.expired ?? 0}`} />
                  </dl>
                ) : (
                  inventory.loading && <Spinner />
                )}
              </Section>
              <SpendSection res={spend} />
            </div>
          </div>
        )
      )}
    </div>
  );
}

function Mini({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[15px] text-muted">{label}</dt>
      <dd className="font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function CustomerSection({ res }: { res: ReturnType<typeof useAsync<any>> }) {
  const c = res.data;
  return (
    <Section title="Customers" actions={<Link to="/admin/customers" className="py-2 font-semibold text-green no-underline hover:underline">Customers →</Link>}>
      <ErrorBanner error={res.error} onRetry={res.reload} />
      {!c ? (
        res.loading && <Spinner />
      ) : (
        <div className="space-y-4">
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Mini label="Active customers" value={c.customers ?? 0} />
            <Mini label="New in period" value={c.new_in_range ?? 0} />
            <Mini label="Repeat rate" value={`${c.repeat_rate ?? 0}%`} />
            <Mini label="Never ordered" value={c.never_ordered ?? 0} />
          </dl>
          {(c.consents ?? []).length > 0 && (
            <div>
              <h3 className="mb-1 text-[15px] font-semibold text-ink">WhatsApp permissions</h3>
              <ul className="space-y-1">
                {(c.consents as any[]).map((k) => (
                  <li key={k.category} className="flex justify-between">
                    <span className="capitalize">{String(k.category).replace(/_/g, " ")}</span>
                    <span className="tabular-nums">{k.opted_in} opted in · <span className="text-stone-500">{k.opted_out} opted out</span></span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {(c.top_customers ?? []).length > 0 && (
            <div>
              <h3 className="mb-1 text-[15px] font-semibold text-ink">Top customers (lifetime)</h3>
              <ul className="space-y-1">
                {(c.top_customers as any[]).slice(0, 5).map((t) => (
                  <li key={t.id} className="flex justify-between gap-2">
                    <Link to={`/admin/customers/${t.id}`} className="truncate hover:underline">{t.name}</Link>
                    <span className="shrink-0 tabular-nums">{rupees(t.total_spent_paise)} · {t.order_count} orders</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Section>
  );
}

function SpendSection({ res }: { res: ReturnType<typeof useAsync<any>> }) {
  const d = res.data;
  return (
    <Section title="WhatsApp message spend" description={d?.note}>
      <ErrorBanner error={res.error} onRetry={res.reload} />
      {!d ? (
        res.loading && <Spinner />
      ) : (d.rows ?? []).length === 0 ? (
        <p className="text-[15px] text-muted">No messages sent in this period.</p>
      ) : (
        <>
          <div className="-mx-4">
            <DataTable
              rows={d.rows}
              rowKey={(r: any) => `${r.category}:${r.related_type}`}
              columns={[
                { key: "category", header: "Type", render: (r: any) => <span className="capitalize">{r.category}</span> },
                { key: "related_type", header: "Purpose", render: (r: any) => String(r.related_type ?? "—").replace(/_/g, " ") },
                { key: "messages", header: "Sent", className: "text-right tabular-nums" },
                { key: "delivered", header: "Delivered", className: "text-right tabular-nums" },
                { key: "failed", header: "Failed", className: "text-right tabular-nums" },
                { key: "cost", header: "Est. cost", className: "text-right tabular-nums", render: (r: any) => rupees(Math.round((r.est_cost_millipaise ?? 0) / 1000), { decimals: true }) },
              ]}
            />
          </div>
          <p className="mt-3 text-right text-sm">
            Estimated total: <strong>{rupees(d.total_est_cost_paise, { decimals: true })}</strong>
          </p>
        </>
      )}
    </Section>
  );
}
