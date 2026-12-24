import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { adminApi } from "../../../lib/api";
import { istDateTime, rupees } from "../../../lib/format";
import { useSession } from "../../session";
import { Notice, PageHeader, Spinner, StatusBadge, useAsync, useToast } from "../../ui";
import { Chip, ConfirmModal, KV, OpError, PhoneInput, useOp, usePolling } from "../_crm/kit";
import { type Segment, segmentSummary, useSegmentLookups } from "../_crm/SegmentEditor";
import { type Campaign, CampaignFormModal } from "./CampaignForm";
import { renderTemplate, WhatsAppPreview } from "./Templates";
import { Card, Fact, Figure, LINK, rateText, SplitBar, T } from "./waKit";

interface PreviewResult {
  campaign_id: number;
  matching_customers: number;
  eligible_recipients: number;
  suppressed_no_consent: number;
  will_send_to: number;
  capped: boolean;
  estimated_cost_paise: number;
  message_preview: string;
  sample_recipients: { name: string; phone: string }[];
  summary: string;
  approval_id: number;
  approval_token: string;
  expires_at: string;
}

interface Report {
  campaign: { id: number; name: string; status: string; template: string; started_at: string | null; completed_at: string | null };
  queued: number;
  sent: number;
  delivered: number;
  read: number;
  failed: number;
  skipped: number;
  opt_outs: number;
  replies?: number;
  attributed_orders?: number;
  attributed_revenue_paise?: number;
  attribution_window_days?: number;
  estimated_spend_paise: number;
  budget_cap_paise: number;
  recipients?: { customer_id: number; name: string; phone_e164: string; status: string; skip_reason: string | null; error: string | null; updated_at: string }[];
}

interface SavedSegment { id: number; name: string; filter: Segment }

const hourText = (h: number) => `${h % 12 || 12} ${h < 12 ? "am" : "pm"}`;
/** Template text with the per-recipient parts left as readable placeholders. */
const draftText = (c: Campaign) => renderTemplate(c.body_preview, c.template_variables, { ...c.variables, name: "(first name)", link: "(personal preferences link)" });

export default function CampaignDetail() {
  const { id } = useParams();
  const cid = Number(id);
  const { can } = useSession();
  const toast = useToast();
  const lookups = useSegmentLookups();
  const camp = useAsync(() => adminApi.op<Campaign>("get_campaign", { campaign_id: cid }), [cid]);
  const segments = useAsync(() => (can("customers:read") ? adminApi.op<SavedSegment[]>("list_segments", {}) : Promise.resolve([] as SavedSegment[])), []);
  const settings = useAsync(() => adminApi.op<any>("get_store_settings", {}).catch(() => null), []);
  const [editOpen, setEditOpen] = useState(false);
  const [stateAction, setStateAction] = useState<"pause" | "resume" | "cancel" | null>(null);
  const stateOp = useOp();

  const c = camp.data;
  const live = !!c && (c.status === "sending" || c.status === "scheduled");
  usePolling(() => void camp.reload(), 15_000, live);

  if (camp.loading && !c) return <Spinner />;
  if (camp.error && !c) return <OpError error={camp.error} onRetry={camp.reload} />;
  if (!c) return null;

  const draft = c.status === "draft";
  const savedSegment = c.audience.segment_id ? segments.data?.find((s) => s.id === c.audience.segment_id) : undefined;
  const audienceText = c.audience.segment_id ? [`Saved segment: ${savedSegment?.name ?? `#${c.audience.segment_id}`}`] : segmentSummary(c.audience, lookups);

  return (
    <div>
      <PageHeader
        back={<Link to="/admin/campaigns">Back to campaigns</Link>}
        title={draft ? c.name : <span className="flex flex-wrap items-center gap-x-3 gap-y-1">{c.name} <span className="[&>.badge]:align-middle [&>.badge]:text-base"><StatusBadge status={c.status} /></span></span>}
        description={draft ? "Draft. Nothing is sent until you confirm." : `Template ${c.template_name}, created by ${c.created_by} on ${istDateTime(c.created_at)}`}
        actions={
          <>
            {draft && can("campaigns:write") && <button className="btn-secondary" onClick={() => setEditOpen(true)}>Edit draft</button>}
            {["sending", "scheduled"].includes(c.status) && can("campaigns:write") && <button className="btn-secondary" onClick={() => setStateAction("pause")}>Pause</button>}
            {c.status === "paused" && can("campaigns:confirm") && <button className="btn-primary" onClick={() => setStateAction("resume")}>Resume</button>}
            {["draft", "scheduled", "sending", "paused"].includes(c.status) && can("campaigns:write") && (
              <button className="btn-ghost text-red-deep underline underline-offset-4" onClick={() => setStateAction("cancel")}>Cancel campaign</button>
            )}
          </>
        }
      />

      {draft ? (
        <Composer campaign={c} audienceText={audienceText} segmentFilter={savedSegment?.filter} settings={settings.data} onConfirmed={camp.reload} onEdit={() => setEditOpen(true)} />
      ) : (
        <div className="flex flex-wrap items-start gap-5">
          <div className="flex min-w-0 flex-[3_1_520px] flex-col gap-5">
            <ReportPanel campaign={c} live={live} />
          </div>
          <div className="flex min-w-0 flex-[2_1_340px] flex-col gap-5">
            <Card title="Message" style={{ background: "#DCEBE2" }}>
              <WhatsAppPreview bare text={draftText(c)} />
            </Card>
            <Card title="Settings">
              <KV
                items={[
                  ["Audience", audienceText.length ? <div key="a" className="flex flex-wrap gap-1.5">{audienceText.map((t) => <Chip key={t}>{t}</Chip>)}</div> : "Everyone who opted in to offers"],
                  ["Consent", "Opted in to offers (checked again at send)"],
                  ["Featured products", c.featured_product_ids.length ? c.featured_product_ids.map((p) => `#${p}`).join(", ") : "None"],
                  ["Max recipients", c.recipient_cap],
                  ["Budget cap", rupees(c.budget_cap_paise)],
                  ["Spent so far", rupees(c.spent_paise, { decimals: true })],
                  ["Schedule", c.scheduled_at ? istDateTime(c.scheduled_at) : "Started when confirmed"],
                  ["Confirmed", c.confirmed_at ? `${c.confirmed_by}, ${istDateTime(c.confirmed_at)}` : "—"],
                  ["Approval", c.approval_id ? `#${c.approval_id}` : "—"],
                ]}
              />
            </Card>
          </div>
        </div>
      )}

      <CampaignFormModal open={editOpen} onClose={() => setEditOpen(false)} initial={c} onSaved={(n) => camp.setData(n)} />
      <ConfirmModal
        open={!!stateAction}
        onClose={() => setStateAction(null)}
        title={stateAction === "pause" ? "Pause campaign?" : stateAction === "resume" ? "Resume campaign?" : "Cancel campaign?"}
        tone={stateAction === "cancel" ? "danger" : "primary"}
        typed={stateAction === "cancel" && c.status !== "draft" ? "CANCEL" : undefined}
        confirmLabel={stateAction === "pause" ? "Pause" : stateAction === "resume" ? "Resume sending" : "Cancel campaign"}
        busy={stateOp.busy}
        onConfirm={async () => {
          const r = await stateOp.run(() => adminApi.op<Campaign>("pause_campaign", { campaign_id: c.id, action: stateAction! }));
          if (r) {
            toast.success(`Campaign ${r.status}`);
            camp.setData(r);
          }
          setStateAction(null);
        }}
      >
        {stateAction === "pause" && <p>Messages not yet handed to WhatsApp are held until you resume. Messages already sent cannot be recalled.</p>}
        {stateAction === "resume" && <p>Sending continues in small batches within the send window. Consent and the budget cap are checked again before each message.</p>}
        {stateAction === "cancel" && <p>All recipients who have not been sent the message yet are skipped and queued messages are cancelled. This cannot be undone.</p>}
      </ConfirmModal>
    </div>
  );
}

/** The design's campaign composer for a draft: who gets it, what it says, when it goes, preview, cost and confirm. */
function Composer({ campaign: c, audienceText, segmentFilter, settings, onConfirmed, onEdit }: { campaign: Campaign; audienceText: string[]; segmentFilter?: Segment; settings: any; onConfirmed: () => void; onEdit: () => void }) {
  const { can } = useSession();
  const toast = useToast();
  const previewOp = useOp();
  const testOp = useOp();
  const confirmOp = useOp();
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [testPhone, setTestPhone] = useState("");
  const [otherNumber, setOtherNumber] = useState(false);
  const [testResult, setTestResult] = useState<{ sent_to: string; preview: string } | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [estimate, setEstimate] = useState<{ matching: number; marketing_opted_in: number } | null>(null);
  const [featured, setFeatured] = useState<{ id: number; name: string }[]>([]);
  const rate: number | null = settings?.messaging?.rates_millipaise?.marketing ?? null;
  const confirmMode: string | undefined = settings?.messaging?.mcp_confirm_mode;
  const win = settings?.messaging ? `${hourText(settings.messaging.send_window_start_hour)} and ${hourText(settings.messaging.send_window_end_hour)}` : null;

  // Editing the draft invalidates an earlier preview (the approval is bound to the exact payload).
  useEffect(() => setPreview(null), [c.updated_at]);

  // A live estimate of the audience before the preview (same counts the draft form shows).
  const audienceKey = JSON.stringify(c.audience) + JSON.stringify(segmentFilter ?? null);
  useEffect(() => {
    if (!can("customers:read") || (c.audience.segment_id && !segmentFilter)) return;
    let live = true;
    const { segment_id: _s, ...filters } = c.audience;
    adminApi.op<{ matching: number; marketing_opted_in: number }>("preview_segment", segmentFilter ?? filters).then((r) => live && setEstimate(r), () => live && setEstimate(null));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audienceKey]);

  useEffect(() => {
    let live = true;
    Promise.all(c.featured_product_ids.map((id) => adminApi.op<{ id: number; name: string }>("get_product", { id }).catch(() => ({ id, name: `#${id}` })))).then((r) => live && setFeatured(r));
    return () => {
      live = false;
    };
  }, [c.featured_product_ids]);

  const runPreview = async () => {
    const r = await previewOp.run(() => adminApi.op<PreviewResult>("preview_campaign", { campaign_id: c.id }), undefined, { toastError: false });
    if (r) setPreview(r);
  };

  const ok = preview ? preview.will_send_to : estimate ? Math.min(estimate.marketing_opted_in, c.recipient_cap) : null;
  const no = preview ? preview.suppressed_no_consent : estimate ? estimate.matching - estimate.marketing_opted_in : null;
  const costPaise = preview ? preview.estimated_cost_paise : ok != null && rate != null ? Math.round((ok * rate) / 1000) : null;
  const vars = c.template_variables.filter((v) => !["name", "link"].includes(v));

  return (
    <div className="flex flex-wrap items-start gap-5">
      <div className="flex min-w-0 flex-[3_1_520px] flex-col gap-5">
        <Card title="Who gets it">
          <div className="flex flex-wrap gap-2">
            {audienceText.length ? audienceText.map((t) => <span key={t} className="badge bg-green-soft text-ink">{t}</span>) : <span className="badge bg-green-soft text-ink">Everyone who opted in to offers</span>}
          </div>
          {ok != null && no != null ? (
            <>
              <SplitBar ok={ok} no={Math.max(0, no)} />
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
                <span><strong className="text-xl">{ok}</strong> will get this message</span>
                <span><strong className="text-xl">{Math.max(0, no)}</strong> left out: no consent, or opted out</span>
              </div>
              {(preview?.capped || (!preview && estimate && estimate.marketing_opted_in > c.recipient_cap)) && <span className="text-[15px] text-muted">Limited to {c.recipient_cap} people by the draft's maximum.</span>}
            </>
          ) : (
            <span className="text-[15px] text-muted">Run the preview to count who will get it.</span>
          )}
          <span className="text-[15px] text-muted">
            {ok != null && !preview ? "An estimate until you run the preview. " : ""}Only customers who opted in to offers get campaigns, and consent is checked again just before each message.
          </span>
        </Card>

        <Card title="What it says" actions={can("campaigns:write") ? <button type="button" className={`${LINK} min-h-11`} onClick={onEdit}>Change</button> : undefined}>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(180px,100%),1fr))] gap-3.5">
            <Fact label="Approved template">{c.template_name}</Fact>
            {vars.map((v) => <Fact key={v} label={`Value for "${v}"`}>{c.variables[v] || "—"}</Fact>)}
            <Fact label="Featured products">{c.featured_product_ids.length ? featured.map((p) => p.name).join(", ") || "…" : "None"}</Fact>
          </div>
          <span className="text-[15px] text-muted">Only templates Meta has approved can be used. Medicines can’t be included.</span>
        </Card>

        <Card title="When it goes" actions={can("campaigns:write") ? <button type="button" className={`${LINK} min-h-11`} onClick={onEdit}>Change</button> : undefined}>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(160px,100%),1fr))] gap-3.5">
            <Fact label="Starts">{c.scheduled_at ? istDateTime(c.scheduled_at) : "As soon as you approve"}</Fact>
            <Fact label="Max recipients">{c.recipient_cap}</Fact>
            <Fact label="Stop if spend reaches">{rupees(c.budget_cap_paise)}</Fact>
          </div>
          {win && <span className="text-[15px] text-muted">Messages go out in small batches between {win}, India time.</span>}
        </Card>
      </div>

      <div className="flex min-w-0 flex-[2_1_340px] flex-col gap-5">
        <Card title="Preview" style={{ background: "#DCEBE2" }}>
          <WhatsAppPreview bare text={preview?.message_preview ?? draftText(c)} />
          <OpError error={testOp.error} />
          {can("campaigns:write") && (
            <form
              className="flex flex-col gap-2.5"
              onSubmit={async (e) => {
                e.preventDefault();
                const r = await testOp.run(() => adminApi.op<{ sent_to: string; preview: string }>("test_campaign", { campaign_id: c.id, phone: (otherNumber && testPhone.trim()) || undefined }), undefined, { toastError: false });
                if (r) {
                  setTestResult(r);
                  toast.success(`Test sent to ${r.sent_to}`);
                }
              }}
            >
              {otherNumber && (
                <div>
                  <label htmlFor="test-phone" className="label">Staff number</label>
                  <PhoneInput id="test-phone" value={testPhone} onChange={setTestPhone} />
                </div>
              )}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <button className="btn-secondary" disabled={testOp.busy}>{testOp.busy ? "Sending…" : testResult ? `Test sent to ${testResult.sent_to}` : "Send me a test"}</button>
                <button type="button" className="min-h-11 font-semibold text-green underline underline-offset-4" onClick={() => setOtherNumber((x) => !x)}>
                  {otherNumber ? "Use the store’s number" : "Send to a staff number"}
                </button>
              </div>
              <span className="text-[15px] text-ink-soft">Tests go to the store’s WhatsApp number, or to a customer tagged “staff”.</span>
            </form>
          )}
        </Card>

        <Card title="Cost and confirm">
          <div className="flex items-baseline justify-between gap-3">
            <span>{ok ?? "—"} × {rateText(rate)}</span>
            <strong className="text-[28px] leading-none font-semibold whitespace-nowrap">{costPaise != null ? rupees(costPaise, { decimals: true }) : "—"}</strong>
          </div>
          <span className="text-[15px] text-muted">
            Estimate before tax, at the indicative marketing rate in Settings. Check Meta’s live rate card. The draft stops if spend reaches {rupees(c.budget_cap_paise)}.
          </span>
          <OpError error={previewOp.error ?? confirmOp.error} />
          {preview && preview.sample_recipients.length > 0 && (
            <div>
              <strong className="font-semibold">First recipients</strong>
              <div className="flex flex-wrap gap-1.5 pt-2">
                {preview.sample_recipients.map((r, i) => <Chip key={i}>{r.name}, {r.phone}</Chip>)}
              </div>
            </div>
          )}
          {!preview ? (
            <button className="btn-primary min-h-[54px] text-lg" disabled={previewOp.busy || !can("campaigns:write")} onClick={runPreview}>{previewOp.busy ? "Checking…" : "Run preview"}</button>
          ) : can("campaigns:confirm") ? (
            <>
              <p>{preview.summary}</p>
              <button className="btn-primary min-h-[54px] text-lg" disabled={confirmOp.busy} onClick={() => setConfirmOpen(true)}>
                {c.scheduled_at ? `Approve & schedule for ${istDateTime(c.scheduled_at)}` : "Approve & start sending"}
              </button>
            </>
          ) : (
            <Notice tone="info">
              Your role can prepare campaigns but not approve sends. Ask the owner or an admin to approve request <strong>#{preview.approval_id}</strong> in{" "}
              <Link to="/admin/approvals" className="font-semibold underline">Approvals</Link> before it expires ({istDateTime(preview.expires_at)}).
            </Notice>
          )}
          {preview && (
            <span className="text-[15px] text-muted">
              Approval request #{preview.approval_id} expires {istDateTime(preview.expires_at)}.{" "}
              <button type="button" className="font-semibold text-green underline underline-offset-4" onClick={runPreview} disabled={previewOp.busy}>Preview again</button>
            </span>
          )}
          <span className="text-[15px] text-muted">
            A person approves every campaign send; the recipients are fixed when you approve.
            {confirmMode === "client"
              ? " When an AI assistant asks to send over MCP, the owner has set its own confirmation prompt to count as approval."
              : " When an AI assistant asks to send over MCP, it gets an approval request like this one, approved here or in Approvals."}
          </span>
        </Card>
      </div>

      <ConfirmModal
        open={confirmOpen && !!preview}
        onClose={() => setConfirmOpen(false)}
        title="Approve this campaign send?"
        typed="SEND"
        confirmLabel="Approve & send"
        busy={confirmOp.busy}
        onConfirm={async () => {
          if (!preview) return;
          const r = await confirmOp.run(() => adminApi.op<{ already_executed: boolean; result: { status: string; recipients: number } }>("confirm_campaign", { approval_token: preview.approval_token }), undefined, { toastError: false });
          setConfirmOpen(false);
          if (r) {
            toast.success(r.already_executed ? "This send was already approved" : `Campaign ${r.result.status}: ${r.result.recipients} recipients`);
            onConfirmed();
          }
        }}
      >
        <p>{preview?.summary}</p>
        <ul className="list-disc space-y-1 pl-5">
          <li>Messages go out in small batches during the send window (India time).</li>
          <li>Anyone who opts out before their turn is skipped automatically.</li>
          <li>Sending stops if the budget cap would be exceeded. You can pause or cancel at any time.</li>
        </ul>
      </ConfirmModal>
    </div>
  );
}

function ReportPanel({ campaign, live }: { campaign: Campaign; live: boolean }) {
  const [showRecipients, setShowRecipients] = useState(false);
  const report = useAsync(() => adminApi.op<Report>("get_campaign_report", { campaign_id: campaign.id, include_recipients: showRecipients || undefined }), [campaign.id, showRecipients]);
  usePolling(() => void report.reload(), 15_000, live);
  const r = report.data;
  if (report.loading && !r) return <Card><Spinner /></Card>;
  if (!r) return <Card><OpError error={report.error} onRetry={report.reload} /></Card>;
  const total = r.queued + r.sent + r.failed + r.skipped;
  const pct = total ? Math.round(((r.sent + r.failed + r.skipped) / total) * 100) : 0;
  const grid = "grid grid-cols-[repeat(auto-fit,minmax(min(140px,100%),1fr))] gap-2.5";
  return (
    <>
      <Card title="Delivery report" actions={<a className="btn-secondary" href={adminApi.exportUrl("campaign", { id: String(campaign.id) })} download>Export CSV</a>}>
        {live && <span className="text-[15px] text-muted">Updates every 15 seconds while sending.</span>}
        <OpError error={report.error} />
        <div>
          <div className="mb-1.5 flex justify-between gap-3 text-[15px] text-muted"><span>{pct}% processed</span><span>{total} recipients</span></div>
          <div className="h-3 overflow-hidden rounded-full bg-line" role="progressbar" aria-label="Processed" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
            <div className="h-full rounded-full bg-green transition-all motion-reduce:transition-none" style={{ width: `${pct}%` }} />
          </div>
        </div>
        <div className={grid}>
          <Figure label="Waiting" value={r.queued} />
          <Figure label="Sent" value={r.sent} />
          <Figure label="Delivered" value={r.delivered} hint={r.sent ? `${Math.round((r.delivered / r.sent) * 100)}% of sent` : undefined} />
          <Figure label="Read" value={r.read} hint={r.delivered ? `${Math.round((r.read / r.delivered) * 100)}% of delivered` : undefined} />
          <Figure label="Failed" value={r.failed} />
          <Figure label="Skipped" value={r.skipped} hint="Opted out, policy or cap" />
          <Figure label="Opted out since" value={r.opt_outs} />
          <Figure label="Spend" value={rupees(r.estimated_spend_paise, { decimals: true })} hint={`Cap ${rupees(r.budget_cap_paise)}`} />
        </div>
      </Card>
      {r.attribution_window_days != null && (
        <Card title="Results">
          <span className="text-[15px] text-muted">
            Indicative, last touch within {r.attribution_window_days} days: an order or reply counts if the customer got this campaign in the {r.attribution_window_days} days before it.
          </span>
          <div className={grid}>
            <Figure label="Replies" value={r.replies ?? 0} hint="WhatsApp messages back" />
            <Figure label="Orders" value={r.attributed_orders ?? 0} />
            <Figure label="Revenue" value={rupees(r.attributed_revenue_paise ?? 0)} />
            <Figure label="Return on spend" value={r.estimated_spend_paise > 0 ? `${((r.attributed_revenue_paise ?? 0) / r.estimated_spend_paise).toFixed(1)}×` : "—"} hint="Revenue ÷ message spend" />
          </div>
        </Card>
      )}
      <Card title="Recipients" actions={<button className="btn-secondary" onClick={() => setShowRecipients((x) => !x)}>{showRecipients ? "Hide" : "Show recipients"}</button>}>
        {showRecipients ? (
          r.recipients?.length ? (
            <div className={T.box}>
              <table className={`${T.table} min-w-[640px]`}>
                <thead>
                  <tr>
                    <th scope="col" className={T.head}>Customer</th>
                    <th scope="col" className={T.head}>Mobile</th>
                    <th scope="col" className={T.head}>Status</th>
                    <th scope="col" className={T.head}>Reason or error</th>
                    <th scope="col" className={T.head}>Updated</th>
                  </tr>
                </thead>
                <tbody className={T.body}>
                  {r.recipients.map((x) => (
                    <tr key={x.customer_id}>
                      <th scope="row" className={T.rowHead}><Link to={`/admin/customers/${x.customer_id}`} className={LINK}>{x.name}</Link></th>
                      <td className={`${T.cell} whitespace-nowrap`}>{x.phone_e164}</td>
                      <td className={T.cell}><StatusBadge status={x.status} /></td>
                      <td className={`${T.cell} text-[15px] text-muted`}>{x.skip_reason?.replace(/_/g, " ") ?? x.error ?? ""}</td>
                      <td className={`${T.cell} whitespace-nowrap`}>{istDateTime(x.updated_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-muted">No recipients.</p>
          )
        ) : (
          <p className="text-[15px] text-muted">Status for each person. Numbers are masked unless your role can see contact details.</p>
        )}
      </Card>
    </>
  );
}
