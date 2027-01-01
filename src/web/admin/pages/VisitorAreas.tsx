import { Link } from "react-router";
import { adminApi } from "../../lib/api";
import { istDateTime } from "../../lib/format";
import { DataTable, ErrorBanner, Notice, PageHeader, Spinner, Stat, useAsync } from "../ui";
import { Section } from "./_ops/common";

interface Area { pincode: string; city: string; state: string; visits: number; pin_checks: number; first_seen_at: string; last_seen_at: string }
interface Result { covers_all_india: boolean; total_visits: number; total_pin_checks: number; areas: Area[] }

/** PIN codes outside the active delivery zones that the website is opened from (services/visitors.ts). */
export default function VisitorAreas() {
  const { data, error, loading, reload } = useAsync(() => adminApi.op<Result>("get_visitor_areas", {}), []);
  return (
    <div>
      <PageHeader title="Visitor areas" description="PIN codes outside your delivery zones where people open your website. Visits from inside an enabled zone are not saved." />
      <ErrorBanner error={error} onRetry={reload} />
      {!data ? (
        loading && <Spinner />
      ) : (
        <>
          {data.covers_all_india && (
            <Notice tone="warn">
              Your enabled delivery zones cover all of India, so no PIN code is outside them and nothing is saved here. To see new areas, switch off the all-India zone in{" "}
              <Link to="/admin/delivery" className="font-semibold underline underline-offset-4">Delivery zones</Link> and list only the PIN codes you deliver to.
            </Notice>
          )}
          <div className="mb-6 grid gap-4 sm:grid-cols-3">
            <Stat label="PIN codes outside your zones" value={data.areas.length} />
            <Stat label="Website visits" value={data.total_visits} />
            <Stat label="Times a PIN code was entered" value={data.total_pin_checks} />
          </div>
          <Section title="Areas outside your zones" description="Visits are estimated from the internet connection and can show another city on mobile data. PIN codes entered by customers are exact.">
            <DataTable<Area>
              rows={data.areas}
              rowKey={(a) => a.pincode}
              empty="No visits from outside your delivery zones yet"
              columns={[
                { key: "pincode", header: "PIN code" },
                { key: "city", header: "City", render: (a) => [a.city, a.state].filter(Boolean).join(", ") || <span className="text-muted">Not known</span> },
                { key: "visits", header: "Visits" },
                { key: "pin_checks", header: "Entered by customers" },
                { key: "last_seen_at", header: "Last opened", render: (a) => istDateTime(a.last_seen_at) },
              ]}
            />
          </Section>
        </>
      )}
    </div>
  );
}
