import { useState } from "react";
import { adminApi } from "../../lib/api";
import { DataTable, ErrorBanner, Notice, PageHeader, Spinner, Stat, Tabs, useAsync } from "../ui";
import { addDaysToDate, Section, todayIst } from "./_ops/common";

interface Area { pincode: string; city: string; state: string; visits: number; orders: number; delivers: boolean | null }
interface Result { total_visits: number; total_pin_checks: number; network: Area[]; entered: Area[] }

const DAYS = { "1": "Today", "7": "7 days", "30": "30 days", "90": "90 days" } as const;
type Range = keyof typeof DAYS;

const delivery = (a: Area) => (a.delivers == null ? <span className="text-muted">PIN not known</span> : a.delivers ? "Yes" : <strong className="font-semibold text-red-text">No</strong>);

/** Where the website is opened from (services/visitors.ts): detected areas, and PIN codes customers typed. */
export default function VisitorAreas() {
  const [range, setRange] = useState<Range>("30");
  const today = todayIst();
  const { data, error, loading, reload } = useAsync(
    () => adminApi.op<Result>("get_visitor_areas", { from_day: addDaysToDate(today, 1 - Number(range)), to_day: today }),
    [range, today],
  );
  return (
    <div>
      <PageHeader title="Visitor areas" description="Which areas your website is opened from. Each browser session counts once. Days are in IST." />
      <Tabs<Range> value={range} onChange={setRange} tabs={(Object.keys(DAYS) as Range[]).map((value) => ({ value, label: DAYS[value] }))} />
      <ErrorBanner error={error} onRetry={reload} />
      {!data ? (
        loading && <Spinner />
      ) : (
        <div className="flex flex-col gap-6" aria-busy={loading}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Stat label="Website visits" value={data.total_visits} />
            <Stat label="PIN codes entered by customers" value={data.total_pin_checks} />
          </div>
          <Section title="Areas detected automatically (approximate)">
            <Notice tone="info">Estimated from the visitor's internet connection. On mobile data it often shows another city, so use it as a rough guide.</Notice>
            <DataTable<Area>
              resetKey={range}
              rows={data.network}
              rowKey={(a) => `${a.pincode}|${a.city}|${a.state}`}
              empty="No visits in this period"
              columns={[
                { key: "pincode", header: "PIN code", render: (a) => a.pincode || <span className="font-normal text-muted">Not known</span> },
                { key: "city", header: "City", render: (a) => a.city || "Not known" },
                { key: "state", header: "State", render: (a) => a.state || "Not known" },
                { key: "visits", header: "Visits" },
                { key: "orders", header: "Orders from this PIN" },
                { key: "delivers", header: "We deliver", render: delivery },
              ]}
            />
          </Section>
          <Section title="PIN codes entered by customers" description="Typed by the customer to check delivery, so these are exact.">
            <DataTable<Area>
              resetKey={range}
              rows={data.entered}
              rowKey={(a) => a.pincode}
              empty="No PIN codes entered in this period"
              columns={[
                { key: "pincode", header: "PIN code" },
                { key: "visits", header: "Visits" },
                { key: "orders", header: "Orders from this PIN" },
                { key: "delivers", header: "We deliver", render: delivery },
              ]}
            />
          </Section>
        </div>
      )}
    </div>
  );
}
