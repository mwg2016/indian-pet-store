import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { adminApi } from "../../lib/api";
import { istDateTime } from "../../lib/format";
import { useSession } from "../session";
import { Field, Modal, Notice, PAGE_SIZE, PageHeader, Pagination, Spinner, StatusBadge, useAsync } from "../ui";
import { Chip, ConfirmModal, CustomerPicker, type CustomerLite, isoToIstDate, KV, OpError, relativeTime, todayIst, useOp, VariantPicker } from "./_crm/kit";
import { isDirty } from "./_ops/common";
import { ChatBubble, H2, Pill, PillTabs, shortDate, T } from "./customers/look";

type TabKey = "all" | "due" | "scheduled" | "internal_review" | "queued" | "sent" | "paused" | "failed" | "cancelled" | "superseded" | "skipped";

interface Reminder {
  id: number;
  customer_id: number;
  customer_name: string;
  order_id: number | null;
  order_number: string | null;
  variant_id: number | null;
  product_name: string;
  status: string;
  status_reason: string | null;
  channel: string;
  internal_only: number;
  delivered_at: string | null;
  duration_days: number;
  lead_days: number;
  due_at: string;
  sent_at: string | null;
  last_error: string | null;
  repeat_allowed: number;
  converted_order_id: number | null;
  created_by: string;
  created_at: string;
}

interface Stats { due_now: number | null; scheduled: number | null; sent_30d: number | null; failed: number | null; internal_review: number | null; converted_30d: number | null }

const TABS: { value: TabKey; label: string }[] = [
  { value: "all", label: "All" },
  { value: "due", label: "Due in 48h" },
  { value: "scheduled", label: "Scheduled" },
  { value: "internal_review", label: "Internal review" },
  { value: "queued", label: "Queued" },
  { value: "sent", label: "Sent" },
  { value: "paused", label: "Paused" },
  { value: "failed", label: "Failed" },
  { value: "cancelled", label: "Cancelled" },
  { value: "superseded", label: "Superseded" },
  { value: "skipped", label: "Skipped" },
];

/** Chip colours from the design: pink = due, lilac = queued, green = sent, peach = failed, grey = closed. */
const CHIP: Record<string, string> = {
  scheduled: "#E3E7E3",
  queued: "#E8E6EE",
  sent: "#DCEBE2",
  failed: "#F8E6E1",
  cancelled: "#DFE3DF",
  paused: "#DFE3DF",
  superseded: "#DFE3DF",
  skipped: "#DFE3DF",
};
const STATUS_TEXT: Record<string, string> = { scheduled: "Scheduled", queued: "Queued", sent: "Sent", failed: "Failed", cancelled: "Cancelled", paused: "Paused", superseded: "Superseded", skipped: "Skipped" };

const REASON_LABEL: Record<string, string> = {
  opted_out: "Customer opted out",
  repeat_purchase: "Ordered again",
  internal_review: "Medicine: staff review",
  customer_inactive: "Customer inactive",
  reminders_disabled: "Reminders turned off",
  product_unavailable: "Product unavailable",
  cancelled_by_staff: "Cancelled by staff",
  handled_by_staff: "Handled by staff",
};

const LANGUAGE: Record<string, string> = { en: "English", hi: "Hindi", en_US: "English", en_GB: "English", mr: "Marathi", ta: "Tamil", te: "Telugu", bn: "Bengali", gu: "Gujarati", kn: "Kannada", ml: "Malayalam", pa: "Punjabi" };

type Action = { kind: "reschedule" | "cancel" | "pause" | "resume" | "mark_handled"; r: Reminder };

const IST = "Asia/Kolkata";
/** Start of an IST calendar day (YYYY-MM-DD) as a UTC ISO instant. */
const dayStart = (d: string) => new Date(`${d}T00:00:00+05:30`).toISOString();
const istDay = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: IST });
const hourText = (h: number) => (h === 0 || h === 24 ? "midnight" : h === 12 ? "noon" : h < 12 ? `${h} am` : `${h - 12} pm`);

interface Template { id: number; name: string; language: string; category: string; purpose: string; status: string; body_preview: string; variables: string[] }

export default function Reminders() {
  const { can } = useSession();
  const [params, setParams] = useSearchParams();
  const customerId = params.get("customer_id") ? Number(params.get("customer_id")) : undefined;
  const initialTab = TABS.find((t) => t.value === params.get("status"))?.value ?? "all";
  const [tab, setTab] = useState<TabKey>(initialTab);
  const [day, setDay] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [action, setAction] = useState<Action | null>(null);
  const [historyId, setHistoryId] = useState<number | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  useEffect(() => setPage(1), [tab, customerId, day]);

  const dayFilter = day ? { due_after: dayStart(day), due_before: dayStart(addDays(day, 1)) } : {};
  const list = useAsync(
    () => adminApi.op<{ items: Reminder[]; has_more: boolean }>("list_reminders", { status: tab === "all" ? undefined : tab, customer_id: customerId, page, limit: PAGE_SIZE, ...dayFilter }),
    [tab, customerId, page, day],
  );
  const stats = useAsync(() => adminApi.op<Stats>("get_reminder_stats", {}), []);
  const week = useAsync(() => loadWeek(customerId), [customerId]);
  const settings = useAsync(() => (can("settings:read") ? adminApi.op<any>("get_store_settings", {}).catch(() => null) : Promise.resolve(null)), []);
  const templates = useAsync(() => (can("messages:read") ? adminApi.op<Template[]>("list_templates", { purpose: "reminder" }).catch(() => [] as Template[]) : Promise.resolve([] as Template[])), []);
  const canWrite = can("reminders:write");

  const reload = () => {
    list.reload();
    stats.reload();
    week.reload();
  };

  const msg = settings.data?.messaging;
  const windowText = msg && Number.isFinite(msg.send_window_start_hour) && Number.isFinite(msg.send_window_end_hour) ? `Sent between ${hourText(msg.send_window_start_hour)} and ${hourText(msg.send_window_end_hour)}, India time. ` : "";
  const defaultName: string | undefined = settings.data?.reminders?.default_template;
  const tpl = (templates.data ?? []).find((t) => t.name === defaultName && t.status === "approved") ?? (templates.data ?? []).find((t) => t.status === "approved") ?? null;
  const sample = (week.data?.items ?? []).find((r) => !r.internal_only) ?? (list.data?.items ?? []).find((r) => !r.internal_only) ?? null;
  const counts: Partial<Record<TabKey, number | null>> = { scheduled: stats.data?.scheduled ?? null, internal_review: stats.data?.internal_review ?? null, failed: stats.data?.failed ?? null };

  return (
    <div>
      <PageHeader
        title="Refill reminders"
        description={`${windowText}Consent is checked again just before each send. Nothing is ordered or charged automatically.`}
        actions={canWrite ? <button className="btn-primary" onClick={() => setCreateOpen(true)}>New reminder</button> : undefined}
      />

      <div className="flex flex-col gap-5">
        <section className="card flex flex-col gap-[18px] p-[22px] text-ink" aria-label="This week">
          <h2 className={H2}>
            {week.data ? `${week.data.total}${week.data.more ? "+" : ""} ${week.data.total === 1 ? "reminder" : "reminders"} due this week` : "Reminders due this week"}
          </h2>
          <div className="grid grid-cols-7 gap-[clamp(6px,1vw,14px)]">
            {(week.data?.days ?? nextDays()).map((d) => {
              const on = day === d.date;
              return (
                <button
                  key={d.date}
                  type="button"
                  aria-pressed={on}
                  aria-label={`${d.long}: ${d.n ?? "…"} due${on ? ", showing these in the list" : ""}`}
                  onClick={() => {
                    setDay(on ? null : d.date);
                    if (!on && tab === "due") setTab("all");
                  }}
                  className="flex min-w-0 flex-col items-center rounded-[6px] border px-1 py-3 leading-[1.25] hover:border-green"
                  style={{ background: on ? "#EAF1ED" : "#FFFFFF", borderColor: on ? "#1F4D3A" : "#DFE3DF", color: on ? "#1F4D3A" : "#1B1F1D" }}
                >
                  <span>{d.dow}</span>
                  <strong className="text-[26px] leading-[1.15] font-semibold">{d.n ?? "–"}</strong>
                  <span className="text-center">{d.label}</span>
                </button>
              );
            })}
          </div>
          {week.error ? <p className="text-red-text">Couldn't count this week's reminders.</p> : null}
        </section>

        <section className="card flex min-w-0 flex-col gap-3.5 p-[22px]" aria-label="Reminders">
          <PillTabs<TabKey> label="Reminder status" value={tab} onChange={setTab} items={TABS.map((t) => ({ value: t.value, label: t.label, count: counts[t.value] ?? null }))} />

          {(customerId || day) && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              {customerId && (
                <>
                  <span className="badge bg-green-soft text-ink">Customer #{customerId}</span>
                  <Link to={`/admin/customers/${customerId}`} className="py-2 font-semibold text-green">Open customer</Link>
                  <button className="min-h-11 font-semibold underline underline-offset-4" onClick={() => { params.delete("customer_id"); setParams(params); }}>Show all customers</button>
                </>
              )}
              {day && (
                <>
                  <span className="badge bg-pink text-ink">Due {istDayLabelLong(day)}</span>
                  <button className="min-h-11 font-semibold underline underline-offset-4" onClick={() => setDay(null)}>Show every day</button>
                </>
              )}
            </div>
          )}

          {tab === "internal_review" && (
            <Notice tone="warn">
              Reminders for medicines and other regulated items are <strong>internal-only</strong>. They are never sent to customers automatically on WhatsApp. A staff member
              reviews each one and decides what to do (for example, a call recommending a vet check), then marks it handled. This follows the store's compliance settings and
              WhatsApp's healthcare policy.
            </Notice>
          )}

          <OpError error={list.error} onRetry={list.reload} />
          {list.loading && !list.data ? (
            <Spinner />
          ) : (list.data?.items ?? []).length === 0 ? (
            <div className="py-5 text-center">{tab === "due" && !day ? "Nothing is due in the next 48 hours." : "No reminders here. Try another status or day."}</div>
          ) : (
            <div className="overflow-x-auto">
              <table className={`${T.table} min-w-[640px]`}>
                <thead>
                  <tr>
                    <th scope="col" className={T.th} style={{ width: "36%" }}>Customer and pack</th>
                    <th scope="col" className={T.th} style={{ width: "20%" }}>Delivered, lasts</th>
                    <th scope="col" className={T.th} style={{ width: "22%" }}>Status</th>
                    <th scope="col" className={T.th} style={{ width: "22%" }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {list.data!.items.map((r) => (
                    <tr key={r.id}>
                      <th scope="row" className={T.rowTh}>
                        <Link to={`/admin/customers/${r.customer_id}`} className="text-ink hover:text-green hover:underline">{r.customer_name}</Link>
                        <span className="block font-normal text-[15px] text-muted">{r.product_name}</span>
                        {(r.order_id || r.internal_only || r.repeat_allowed || r.converted_order_id) && (
                          <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[15px] font-normal">
                            {r.order_id ? <Link to={`/admin/orders/${r.order_id}`} className="font-semibold text-green">{r.order_number ?? `Order #${r.order_id}`}</Link> : null}
                            {!!r.internal_only && <Chip tone="amber">Internal only</Chip>}
                            {!!r.repeat_allowed && <Chip>Repeats</Chip>}
                            {r.converted_order_id ? <Chip tone="brand">Ordered again</Chip> : null}
                          </span>
                        )}
                      </th>
                      <td className={T.td}>
                        {r.delivered_at ? shortDate(r.delivered_at) : r.order_id ? "—" : "Added by staff"}
                        <div className="text-[15px] text-muted">{r.duration_days} days</div>
                      </td>
                      <td className={T.td}>
                        <Pill bg={CHIP[r.status] ?? "#DFE3DF"}>{r.status === "scheduled" && r.internal_only ? "Scheduled" : STATUS_TEXT[r.status] ?? r.status.replace(/_/g, " ")}</Pill>
                        <div className="pt-[3px] text-[15px] text-muted">{why(r)}</div>
                        {r.last_error && <div className="max-w-[14rem] truncate text-[15px] text-red-text" title={r.last_error}>{r.last_error}</div>}
                      </td>
                      <td className={T.td}>
                        <RowActions r={r} canWrite={canWrite} onAction={setAction} onHistory={() => setHistoryId(r.id)} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pagination page={page} hasMore={!!list.data?.has_more} onPage={setPage} />
        </section>

        <section className="card flex min-w-0 flex-col gap-3.5 p-[22px]" aria-label="What customers get">
          <h2 className={H2}>What customers get</h2>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] items-start gap-x-8 gap-y-5">
            <div className="flex min-w-0 flex-col gap-3.5">
              {tpl ? (
                <>
                  <ChatBubble>
                    <span>{fillTemplate(tpl, sample)}</span>
                  </ChatBubble>
                  <div>
                    <strong className="font-semibold">Template: {tpl.name}</strong>
                    <br />
                    <span className="text-[15px] text-muted">
                      {LANGUAGE[tpl.language] ?? tpl.language}, {tpl.status === "approved" ? "approved by Meta" : tpl.status.replace(/_/g, " ")} in the {tpl.category} category.
                    </span>
                  </div>
                </>
              ) : (
                <p className="text-muted">
                  {templates.loading || settings.loading ? "Loading the reminder template…" : can("messages:read") ? "No approved reminder template yet. Register one under Templates after Meta approves it." : "Your role can't see message templates."}
                </p>
              )}
            </div>
            <div className="flex min-w-0 flex-col gap-3.5">
              {stats.data && (
                <div>
                  <strong className="font-semibold">In the last 30 days</strong>
                  <StatLine label="Sent" value={stats.data.sent_30d} />
                  <StatLine label="Led to an order" value={stats.data.converted_30d} />
                </div>
              )}
              {stats.data && (
                <div className="border-t border-line pt-3.5">
                  <strong className="font-semibold">Right now</strong>
                  <StatLine label="Due to send" value={stats.data.due_now} />
                  <StatLine label="Waiting for staff review" value={stats.data.internal_review} />
                  <StatLine label="Failed" value={stats.data.failed} />
                </div>
              )}
              <p className="text-[15px] text-muted">Due date = delivery date + how long the pack lasts − lead days (IST).</p>
            </div>
          </div>
        </section>

      </div>

      <ActionModal action={action} onClose={() => setAction(null)} onDone={reload} />
      <HistoryModal id={historyId} onClose={() => setHistoryId(null)} />
      <CreateModal open={createOpen} onClose={() => setCreateOpen(false)} onCreated={() => { setTab("scheduled"); reload(); }} presetCustomerId={customerId} />
    </div>
  );
}

function StatLine({ label, value }: { label: string; value: number | null | undefined }) {
  return (
    <div className="flex justify-between gap-3 pt-1.5">
      <span>{label}</span>
      <strong>{value ?? 0}</strong>
    </div>
  );
}

/** The line under the status chip: when it goes, when it went, or why it stopped. */
function why(r: Reminder): string {
  if (r.status_reason) return REASON_LABEL[r.status_reason] ?? r.status_reason.replace(/_/g, " ");
  if (r.status === "sent" && r.sent_at) return `Sent ${shortDate(r.sent_at)}`;
  if (r.status === "queued" && r.internal_only) return "Staff to review";
  if (["scheduled", "queued", "paused", "failed"].includes(r.status)) {
    const today = istDay(new Date().toISOString());
    const d = istDay(r.due_at);
    if (d === today) return "Due today";
    return `Due ${shortDate(r.due_at)}, ${relativeTime(r.due_at)}`;
  }
  return "";
}

/** Template text with this store's real values where we have them: the customer's first name and pack from a real reminder. */
function fillTemplate(t: Template, r: Reminder | null): string {
  const first = r?.customer_name?.trim().split(/\s+/)[0];
  const values: Record<string, string> = {};
  t.variables.forEach((v, i) => {
    const key = v.toLowerCase();
    if (key === "name" || key.includes("name")) values[i + 1] = first || "[first name]";
    else if (key.includes("link") || key.includes("url")) values[i + 1] = "[their reminder link]";
    else if (/(food|product|item|pack|sku)/.test(key)) values[i + 1] = r?.product_name || "[product]";
    else values[i + 1] = `[${v.replace(/_/g, " ")}]`;
  });
  return t.body_preview.replace(/\{\{(\d+)\}\}/g, (_, n) => values[n] ?? `{{${n}}}`);
}

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function istDayLabelLong(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "short" });
}

interface WeekDay { date: string; dow: string; long: string; label: string; n: number | null }
function nextDays(): WeekDay[] {
  const today = todayIst();
  return Array.from({ length: 7 }, (_, i) => {
    const date = addDays(today, i);
    const d = new Date(`${date}T00:00:00Z`);
    return {
      date,
      dow: d.toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "short" }),
      long: d.toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }),
      label: d.toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short" }),
      n: null,
    };
  });
}

/** Reminders still to go out over the next seven IST days, counted per day. */
async function loadWeek(customerId?: number) {
  const days = nextDays();
  const from = dayStart(days[0].date);
  const to = dayStart(addDays(days[6].date, 1));
  const items: Reminder[] = [];
  let more = false;
  for (let page = 1; page <= 5; page++) {
    const r = await adminApi.op<{ items: Reminder[]; has_more: boolean }>("list_reminders", { due_after: from, due_before: to, customer_id: customerId, page, limit: 100 });
    items.push(...r.items);
    more = r.has_more;
    if (!r.has_more) break;
  }
  const pending = items.filter((r) => r.status === "scheduled" || r.status === "queued");
  const byDay = new Map<string, number>();
  for (const r of pending) byDay.set(istDay(r.due_at), (byDay.get(istDay(r.due_at)) ?? 0) + 1);
  return { days: days.map((d) => ({ ...d, n: byDay.get(d.date) ?? 0 })), total: pending.length, more, items: pending };
}

function RowActions({ r, canWrite, onAction, onHistory }: { r: Reminder; canWrite: boolean; onAction: (a: Action) => void; onHistory: () => void }) {
  const can = (statuses: string[]) => canWrite && statuses.includes(r.status);
  const main: Action["kind"] | null = can(["queued"]) && r.internal_only ? "mark_handled" : can(["scheduled"]) ? "pause" : can(["paused"]) ? "resume" : can(["failed", "skipped"]) ? "reschedule" : null;
  const mainLabel = { mark_handled: "Mark handled", pause: "Pause", resume: "Resume", reschedule: "Reschedule", cancel: "Cancel" } as const;
  const link = "min-h-11 text-[15px] font-semibold underline underline-offset-4";
  return (
    <div className="flex flex-col items-start gap-1">
      {main && <button className="btn-secondary" onClick={() => onAction({ kind: main, r })}>{mainLabel[main]}</button>}
      <div className="flex flex-wrap gap-x-3.5">
        {main !== "reschedule" && can(["scheduled", "paused", "failed", "skipped"]) && <button className={link} onClick={() => onAction({ kind: "reschedule", r })}>Reschedule</button>}
        {can(["scheduled", "paused", "queued", "failed"]) && <button className={`${link} text-red-deep`} onClick={() => onAction({ kind: "cancel", r })}>Cancel</button>}
        <button className={link} onClick={onHistory}>History</button>
      </div>
    </div>
  );
}

function ActionModal({ action, onClose, onDone }: { action: Action | null; onClose: () => void; onDone: () => void }) {
  const op = useOp();
  const [date, setDate] = useState("");
  const [reason, setReason] = useState("");
  useEffect(() => {
    if (action) {
      setDate(action.kind === "reschedule" ? isoToIstDate(action.r.due_at) || todayIst(1) : "");
      setReason("");
      op.setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action]);
  if (!action) return null;
  const { kind, r } = action;
  const titles: Record<Action["kind"], string> = {
    reschedule: "Reschedule reminder",
    cancel: "Cancel reminder",
    pause: "Pause reminder",
    resume: "Resume reminder",
    mark_handled: "Mark internal reminder as handled",
  };
  const submit = async () => {
    const reasonVal = reason.trim() || undefined;
    const res = await op.run(
      () =>
        kind === "reschedule"
          ? adminApi.op("reschedule_reminder", { reminder_id: r.id, due_date: date, reason: reasonVal })
          : kind === "cancel"
            ? adminApi.op("cancel_reminder", { reminder_id: r.id, reason: reasonVal })
            : adminApi.op("reminder_action", { reminder_id: r.id, action: kind, reason: reasonVal }),
      "Reminder updated",
      { toastError: false },
    );
    if (res) {
      onDone();
      onClose();
    }
  };
  return (
    <ConfirmModal
      open
      onClose={onClose}
      title={titles[kind]}
      tone={kind === "cancel" ? "danger" : "primary"}
      confirmLabel={kind === "cancel" ? "Cancel reminder" : kind === "mark_handled" ? "Mark handled" : "Save"}
      busy={op.busy}
      disabled={kind === "reschedule" && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !isDirty(isoToIstDate(r.due_at), date))}
      onConfirm={submit}
    >
      <OpError error={op.error} />
      <p>
        <strong>{r.product_name}</strong> for {r.customer_name}. Currently due {istDateTime(r.due_at)}.
      </p>
      {kind === "reschedule" && (
        <Field label="New date (IST)" hint="Sent at the start of the WhatsApp send window on this date. Needs the customer's reminder consent.">
          {(id) => <input id={id} type="date" className="input" min={todayIst()} value={date} onChange={(e) => setDate(e.target.value)} />}
        </Field>
      )}
      {kind === "cancel" && <p className="text-stone-600">If a message is already queued for it, that message is suppressed before it is sent.</p>}
      {kind === "pause" && <p className="text-stone-600">A paused reminder isn't sent until you resume it. A queued message is suppressed.</p>}
      {kind === "mark_handled" && <p className="text-stone-600">Record what you did, e.g. "Called customer, advised vet check before re-ordering."</p>}
      <Field label={kind === "mark_handled" ? "What was done" : "Reason (optional)"}>
        {(id) => <input id={id} className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
    </ConfirmModal>
  );
}

interface History {
  reminders: (Reminder & { attempts: number; template_name: string | null; message_id: number | null })[];
  outbox: { id: number; reminder_id: number; status: string; attempts: number; last_error: string | null; run_after: string; updated_at: string }[];
  messages: { id: number; reminder_id: number; status: string; template_name: string | null; error: string | null; created_at: string }[];
  audit: { action: string; actor_label: string; reminder_id: string; detail: string | null; after_json: string | null; created_at: string }[];
}

function HistoryModal({ id, onClose }: { id: number | null; onClose: () => void }) {
  const h = useAsync(() => (id ? adminApi.op<History>("get_reminder_history", { reminder_id: id }) : Promise.resolve(null)), [id]);
  const r = h.data?.reminders[0];
  return (
    <Modal open={!!id} onClose={onClose} wide title={`Reminder #${id ?? ""} history`}>
      {h.loading && <Spinner />}
      <OpError error={h.error} />
      {r && h.data && (
        <div className="space-y-5 text-sm">
          <KV
            items={[
              ["Product", r.product_name],
              ["Status", <StatusBadge key="s" status={r.status} />],
              ["Channel", r.internal_only ? "Internal review only (no WhatsApp)" : r.channel],
              ["Delivered", istDateTime(r.delivered_at)],
              ["Rule", `${r.duration_days} days duration, ${r.lead_days} days lead`],
              ["Due", istDateTime(r.due_at)],
              ["Sent", istDateTime(r.sent_at)],
              ["Template", r.template_name ?? "Store default"],
              ["Attempts", r.attempts],
              ["Created by", `${r.created_by} · ${istDateTime(r.created_at)}`],
            ]}
          />
          <div>
            <h3 className="mb-2 font-semibold">Send attempts</h3>
            {h.data.outbox.length === 0 && h.data.messages.length === 0 ? (
              <p className="text-stone-500">Nothing has been queued yet.</p>
            ) : (
              <ul className="space-y-1.5">
                {h.data.outbox.map((j) => (
                  <li key={`j${j.id}`} className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={j.status} /> Queue job #{j.id} · {j.attempts} attempt(s) · {istDateTime(j.updated_at)}
                    {j.last_error && <span className="text-red-600">— {j.last_error}</span>}
                  </li>
                ))}
                {h.data.messages.map((m) => (
                  <li key={`m${m.id}`} className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={m.status} /> WhatsApp message {m.template_name ? `(${m.template_name})` : ""} · {istDateTime(m.created_at)}
                    {m.error && <span className="text-red-600">— {m.error}</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h3 className="mb-2 font-semibold">Audit trail</h3>
            {h.data.audit.length === 0 ? (
              <p className="text-stone-500">No staff actions recorded.</p>
            ) : (
              <ul className="space-y-1.5">
                {h.data.audit.map((a, i) => (
                  <li key={i}>
                    <span className="font-mono text-xs">{a.action}</span> by {a.actor_label} · {istDateTime(a.created_at)}
                    {a.after_json && <span className="block truncate text-xs text-stone-500" title={a.after_json}>{a.after_json}</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

function CreateModal({ open, onClose, onCreated, presetCustomerId }: { open: boolean; onClose: () => void; onCreated: () => void; presetCustomerId?: number }) {
  const op = useOp();
  const [customer, setCustomer] = useState<CustomerLite | null>(null);
  const [variant, setVariant] = useState<{ id: number; title: string; sku: string; product_name: string; medicine_class: string } | null>(null);
  const [delivered, setDelivered] = useState(todayIst());
  const [duration, setDuration] = useState("");
  const [lead, setLead] = useState("");
  const [dueOverride, setDueOverride] = useState("");

  useEffect(() => {
    if (!open) return;
    setCustomer(null);
    setVariant(null);
    setDelivered(todayIst());
    setDuration("");
    setLead("");
    setDueOverride("");
    op.setError(null);
    if (presetCustomerId) {
      adminApi.op<CustomerLite>("get_customer", { id: presetCustomerId }).then(setCustomer).catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const submit = async () => {
    if (!customer || !variant) return;
    const r = await op.run(
      () =>
        adminApi.op("create_reminder", {
          customer_id: customer.id,
          variant_id: variant.id,
          delivered_date: delivered || undefined,
          duration_days: duration ? Number(duration) : undefined,
          lead_days: lead !== "" ? Number(lead) : undefined,
          due_date: dueOverride || undefined,
        }),
      "Reminder created",
      { toastError: false },
    );
    if (r) {
      onCreated();
      onClose();
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title="Create refill reminder"
      footer={
        <>
          <button className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={!customer || !variant || op.busy} onClick={submit}>{op.busy ? "Creating…" : "Create reminder"}</button>
        </>
      }
    >
      <div className="space-y-4 text-sm">
        <OpError error={op.error} />
        <Notice tone="info">
          Only customers who opted in to refill reminders can get one. If they haven't, ask them to choose it through the preference link in their order messages; staff
          cannot opt them in.
        </Notice>
        {customer ? (
          <div className="flex items-center justify-between gap-3 rounded-[14px] bg-mist px-4 py-3">
            <span>
              <span className="font-medium">{customer.name}</span> <span className="text-stone-400">#{customer.id}</span>
              <span className="block font-mono text-xs text-stone-500">{customer.phone_e164}</span>
            </span>
            <button className="min-h-11 font-semibold text-green underline underline-offset-4" onClick={() => setCustomer(null)}>Change</button>
          </div>
        ) : (
          <CustomerPicker onPick={setCustomer} autoFocus />
        )}
        {variant ? (
          <div className="flex items-center justify-between gap-3 rounded-[14px] bg-mist px-4 py-3">
            <span>
              <span className="font-medium">{variant.product_name}</span> — {variant.title} <span className="text-xs text-stone-500">{variant.sku}</span>
              {variant.medicine_class !== "ordinary" && <span className="mt-1 block"><Chip tone="amber">Regulated: internal-only reminder</Chip></span>}
            </span>
            <button className="min-h-11 font-semibold text-green underline underline-offset-4" onClick={() => setVariant(null)}>Change</button>
          </div>
        ) : (
          <VariantPicker onPick={setVariant} />
        )}
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Delivered on (IST)">{(id) => <input id={id} type="date" className="input" max={todayIst()} value={delivered} onChange={(e) => setDelivered(e.target.value)} />}</Field>
          <Field label="Lasts (days)" hint="Blank = product rule">{(id) => <input id={id} type="number" min={1} max={365} className="input" value={duration} onChange={(e) => setDuration(e.target.value)} />}</Field>
          <Field label="Lead days" hint="Blank = rule (or 2)">{(id) => <input id={id} type="number" min={0} max={30} className="input" value={lead} onChange={(e) => setLead(e.target.value)} />}</Field>
          <Field label="Or exact date" hint="Overrides the calculation">{(id) => <input id={id} type="date" className="input" min={todayIst()} value={dueOverride} onChange={(e) => setDueOverride(e.target.value)} />}</Field>
        </div>
      </div>
    </Modal>
  );
}
