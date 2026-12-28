import { type ReactNode, useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { adminApi } from "../../../lib/api";
import { rupees } from "../../../lib/format";
import { useSession } from "../../session";
import { Icon } from "../../icons";
import { ErrorBanner, PAGE_SIZE, PageHeader, Pagination, Spinner, StatusBadge, useAsync } from "../../ui";
import { addDaysToDate, istDayStartUtc, type Page, PAYMENT_METHOD_LABEL, SOURCE_LABEL, useDebounced, useUrlFilters } from "../_ops/common";
import { paymentText, SUB, sourceText, statusText, TABLE, TD, TH, whenText } from "./orderPanels";

/** The design's tabs first (all, then the delivery pipeline), then the other statuses in the same style. */
const STATUS_TABS = ["", "pending_payment", "placed", "confirmed", "processing", "out_for_delivery", "delivered", "completed", "return_requested", "returned", "cancelled"] as const;
const FILTER_KEYS = ["status", "q", "payment_status", "payment_method", "source", "from", "to", "cod", "rx"] as const;
const MORE_KEYS = ["payment_status", "payment_method", "source", "from", "to", "cod", "rx"] as const;

/** An order opens as its own full page; its back button returns to this list with the same filters. */
export default function OrdersList() {
  const { can } = useSession();
  const loc = useLocation();
  const navigate = useNavigate();
  const { values: f, set, page } = useUrlFilters(FILTER_KEYS);
  const [search, setSearch] = useState(f.q);
  const debounced = useDebounced(search, 350);
  useEffect(() => {
    if (debounced !== f.q) set({ q: debounced });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced]);
  const moreActive = MORE_KEYS.filter((k) => f[k]).length;
  const [moreOpen, setMoreOpen] = useState(moreActive > 0);

  const input = {
    status: f.status || undefined,
    q: f.q || undefined,
    payment_status: f.payment_status || undefined,
    payment_method: f.payment_method || undefined,
    source: f.source || undefined,
    from: f.from ? istDayStartUtc(f.from) : undefined,
    to: f.to ? istDayStartUtc(addDaysToDate(f.to, 1)) : undefined,
    cod_outstanding: f.cod === "1" || undefined,
    rx_pending: f.rx === "1" || undefined,
    page,
    limit: PAGE_SIZE,
  };
  const key = JSON.stringify(input);
  const list = useAsync(() => adminApi.op<Page<any>>("list_orders", input), [key]);
  // Open-pipeline counts (the server counts open statuses only; closed ones show no number).
  const counts = useAsync(
    () => (can("reports:read") ? adminApi.op<any>("get_sales_summary", { from: new Date().toISOString(), to: new Date().toISOString() }).then((r) => r.open_pipeline as Record<string, number>) : Promise.resolve({} as Record<string, number>)),
    [],
  );

  const rows = list.data?.items ?? [];
  const back = { back: loc.pathname + loc.search };
  // A click anywhere on a row opens the order, unless it was on a link or button, or the user was selecting text.
  const openRow = (e: React.MouseEvent, id: number) => {
    if ((e.target as Element).closest("a, button") || window.getSelection()?.toString()) return;
    if (e.ctrlKey || e.metaKey || e.shiftKey) window.open(`/admin/orders/${id}`, "_blank", "noopener");
    else navigate(`/admin/orders/${id}`, { state: back });
  };

  const exportParams: Record<string, string> = {};
  if (input.from) exportParams.from = input.from;
  if (input.to) exportParams.to = input.to;
  const anyFilter = !!f.q || moreActive > 0;
  const clearMore = () => set({ payment_status: "", payment_method: "", source: "", from: "", to: "", cod: "", rx: "" });

  return (
    <div>
      <PageHeader
        title="Orders"
        actions={
          <>
            <a className="btn-secondary" href={adminApi.exportUrl("orders", exportParams)}>Export CSV</a>
            {can("orders:write") && <Link to="/admin/orders/new" className="btn-primary">New phone or walk-in order</Link>}
          </>
        }
      />

      <section className="card flex min-w-0 flex-col gap-3.5 p-[22px]" aria-label="Order list">
        <div className="flex flex-wrap gap-2.5">
          <input
            className="input min-w-0 flex-[1_1_240px]"
            type="search"
            aria-label="Search orders"
            placeholder="Search by order number or customer"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button type="button" className="btn-secondary" aria-expanded={moreOpen} aria-controls="order-filters" onClick={() => setMoreOpen((x) => !x)}>
            <Icon name="filter" size={18} />
            More filters{moreActive ? ` (${moreActive})` : ""}
          </button>
        </div>

        {moreOpen && (
          <div id="order-filters" className="grid grid-cols-[repeat(auto-fit,minmax(min(170px,100%),1fr))] items-end gap-3 rounded-[14px] bg-mist px-[18px] py-4">
            <Select label="Payment status" value={f.payment_status} onChange={(v) => set({ payment_status: v })}>
              <option value="">Any</option>
              {["unpaid", "pending", "partially_paid", "paid", "partially_refunded", "refunded", "failed"].map((s) => (
                <option key={s} value={s}>{(s.charAt(0).toUpperCase() + s.slice(1)).replace(/_/g, " ")}</option>
              ))}
            </Select>
            <Select label="Payment method" value={f.payment_method} onChange={(v) => set({ payment_method: v })}>
              <option value="">Any</option>
              {Object.entries(PAYMENT_METHOD_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
            <Select label="Source" value={f.source} onChange={(v) => set({ source: v })}>
              <option value="">All sources</option>
              {Object.entries(SOURCE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </Select>
            <label className="flex min-w-0 flex-col gap-[5px] text-[15px] font-semibold">
              From (India time)
              <input className="input font-normal" type="date" value={f.from} max={f.to || undefined} onChange={(e) => set({ from: e.target.value })} />
            </label>
            <label className="flex min-w-0 flex-col gap-[5px] text-[15px] font-semibold">
              To (India time)
              <input className="input font-normal" type="date" value={f.to} min={f.from || undefined} onChange={(e) => set({ to: e.target.value })} />
            </label>
            <div className="col-span-full flex flex-wrap items-center gap-2">
              <Toggle on={f.cod === "1"} onClick={() => set({ cod: f.cod === "1" ? "" : "1" })}>Cash to collect</Toggle>
              <Toggle on={f.rx === "1"} onClick={() => set({ rx: f.rx === "1" ? "" : "1" })}>Prescription review pending</Toggle>
              {moreActive > 0 && <button type="button" className="min-h-11 px-2 font-semibold text-green underline underline-offset-4" onClick={clearMore}>Clear filters</button>}
            </div>
          </div>
        )}

        <div className="flex gap-2 [scrollbar-width:none] max-sm:-mx-[22px] max-sm:overflow-x-auto max-sm:px-[22px] max-sm:pb-1 sm:flex-wrap" role="group" aria-label="Order status">
          {STATUS_TABS.map((s) => {
            const on = f.status === s;
            const n = s ? counts.data?.[s] : undefined;
            return (
              <button
                key={s || "all"}
                type="button"
                aria-pressed={on}
                onClick={() => set({ status: s })}
                className={`min-h-11 rounded-[6px] px-3.5 whitespace-nowrap ${on ? "bg-[#eaf1ed] font-semibold text-green" : "font-medium text-ink-soft hover:bg-mist hover:text-ink"}`}
              >
                {s ? statusText(s) : "All"}
                {n ? ` ${n}` : ""}
              </button>
            );
          })}
        </div>

        <ErrorBanner error={list.error} onRetry={list.reload} />
        {list.loading && !list.data ? (
          <Spinner />
        ) : rows.length === 0 ? (
          <div className="py-5 text-center">
            {anyFilter || f.status ? "No orders match. Try another status or search." : "No orders yet. Website, phone, walk-in and AI-assistant orders all appear here."}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className={`${TABLE} min-w-[500px]`}>
              <thead>
                <tr>
                  <th scope="col" className={`${TH} w-[16%] pl-3`}>Order</th>
                  <th scope="col" className={`${TH} w-[28%]`}>Customer</th>
                  <th scope="col" className={`${TH} w-[14%]`}>Total</th>
                  <th scope="col" className={`${TH} w-[20%]`}>Payment</th>
                  <th scope="col" className={`${TH} w-[22%]`}>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const bg = "bg-white group-hover:bg-mist";
                  return (
                    <tr key={r.id} className="group cursor-pointer" onClick={(e) => openRow(e, r.id)}>
                      <th scope="row" className={`${TD} ${bg} pl-3 text-left font-semibold`}>
                        <Link to={`/admin/orders/${r.id}`} state={back} className="inline-flex min-h-11 items-center font-semibold whitespace-nowrap text-green underline underline-offset-4">
                          {r.order_number}
                        </Link>
                      </th>
                      <td className={`${TD} ${bg}`}>
                        {r.customer_name}
                        <div className={SUB}>{whenText(r.placed_at)}, {sourceText(r.source)}</div>
                      </td>
                      <td className={`${TD} ${bg} font-semibold tabular-nums whitespace-nowrap`}>
                        {rupees(r.total_paise)}
                        {r.cod_outstanding_paise > 0 && r.cod_outstanding_paise < r.total_paise && <div className={`${SUB} font-normal`}>{rupees(r.cod_outstanding_paise)} due</div>}
                      </td>
                      <td className={`${TD} ${bg}`}>
                        {paymentText(r)}
                        {r.refund_due_paise > 0 && <div className="text-[15px] font-semibold text-red-text">{rupees(r.refund_due_paise)} to refund</div>}
                      </td>
                      <td className={`${TD} ${bg}`}>
                        <span className="flex flex-wrap gap-1.5">
                          <StatusBadge status={r.status} label={statusText(r.status, r.fulfillment_type)} />
                          {r.rx_review_status === "pending" && <span className="badge bg-peach text-ink">Prescription check</span>}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="-mx-[22px] -mb-[22px] empty:hidden">
          <Pagination page={page} hasMore={!!list.data?.has_more} onPage={(p) => set({ page: p })} />
        </div>
      </section>
    </div>
  );
}

function Select({ label, value, onChange, children }: { label: string; value: string; onChange: (v: string) => void; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-[5px] text-[15px] font-semibold">
      {label}
      <select className="input font-normal" value={value} onChange={(e) => onChange(e.target.value)}>{children}</select>
    </label>
  );
}

function Toggle({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`min-h-11 rounded-[6px] px-3.5 ${on ? "bg-[#eaf1ed] font-semibold text-green" : "font-medium text-ink-soft hover:bg-mist hover:text-ink"}`}
    >
      {children}
    </button>
  );
}
