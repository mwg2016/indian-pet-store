import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Pack, packLook } from "../../../art/Pack";
import { adminApi } from "../../../lib/api";
import { rupees } from "../../../lib/format";
import { useSession } from "../../session";
import { MoneyInput, Notice, PageHeader, useToast } from "../../ui";
import { Chip, istLocalToIso, OpError, type ProductLite, useDebounced, useOp, useProductSearch } from "../_crm/kit";
import { cleanSegment, isEmptySegment, type Segment, SegmentEditor, useSegmentLookups } from "../_crm/SegmentEditor";
import type { Campaign } from "./CampaignForm";
import { PastCampaigns } from "./Campaigns";
import { renderTemplate, type Template } from "./Templates";
import { rateText, SplitBar } from "./waKit";

/**
 * New WhatsApp campaign as one page (design: AdminCampaigns): who gets it, what it says, when it goes,
 * a live preview, and cost + confirm. "Schedule" saves the draft, asks the server for its preview
 * (which re-counts consenting recipients and issues the approval token) and, if the numbers still
 * match what the page showed, confirms it. Roles that can't approve sends get an approval request.
 */

interface SavedSegment { id: number; name: string; filter: Segment }
interface Count { matching: number; marketing_opted_in: number }
interface PreviewResult {
  campaign_id: number;
  will_send_to: number;
  estimated_cost_paise: number;
  approval_id: number;
  approval_token: string;
  expires_at: string;
}
type Option = { key: string; label: string; audience: Segment; segmentId?: number };

const QUICK: Option[] = [
  { key: "all", label: "Everyone", audience: {} },
  { key: "dog", label: "Dog owners", audience: { pet_species: ["dog"] } },
  { key: "cat", label: "Cat owners", audience: { pet_species: ["cat"] } },
];
const AUTO_VARS = ["name", "link"];
const isCode = (v: string) => /code|coupon/i.test(v);
const isDate = (v: string) => /date|ends?|until|valid|expir|last_day/i.test(v);
const longDate = (d: string) => new Date(`${d}T00:00:00+05:30`).toLocaleDateString("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "long" });
const H2 = "text-[17px] leading-[1.3] font-semibold";
const CARD = "card flex min-w-0 flex-col gap-3.5 p-[22px]";

export default function CampaignNew() {
  const { can } = useSession();
  const navigate = useNavigate();
  const toast = useToast();
  const op = useOp();
  const lookups = useSegmentLookups();

  const [templates, setTemplates] = useState<Template[] | null>(null);
  const [segments, setSegments] = useState<SavedSegment[]>([]);
  const [codes, setCodes] = useState<string[]>([]);
  const [rate, setRate] = useState<number | null>(null);
  const [counts, setCounts] = useState<Record<string, Count | null>>({});

  const [draftId, setDraftId] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [templateId, setTemplateId] = useState<number | "">("");
  const [vars, setVars] = useState<Record<string, string>>({});
  const [rawDates, setRawDates] = useState<Record<string, string>>({});
  const [pick, setPick] = useState("all");
  const [filters, setFilters] = useState<Segment>({});
  const [featured, setFeatured] = useState<ProductLite[]>([]);
  const [productQ, setProductQ] = useState("");
  const products = useProductSearch(productQ);
  const [date, setDate] = useState("");
  const [time, setTime] = useState("11:00");
  const [budget, setBudget] = useState<number | null>(50_000);
  const [cap, setCap] = useState(500);
  const [agreed, setAgreed] = useState(false);
  const [checked, setChecked] = useState<PreviewResult | null>(null);

  useEffect(() => {
    adminApi.op<Template[]>("list_templates", { purpose: "marketing", approved_only: true }).then(setTemplates).catch(() => setTemplates([]));
    adminApi.op<SavedSegment[]>("list_segments", {}).then(setSegments).catch(() => undefined);
    adminApi.op<any>("get_store_settings", {}).then((s) => setRate(s.messaging?.rates_millipaise?.marketing ?? null)).catch(() => undefined);
    if (can("discounts:read"))
      adminApi
        .op<{ code: string | null }[]>("list_discounts", { active_only: true })
        .then((r) => setCodes(r.map((d) => d.code).filter((c): c is string => !!c)))
        .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const options: Option[] = useMemo(() => [...QUICK, ...segments.map((s) => ({ key: `seg:${s.id}`, label: s.name, audience: s.filter, segmentId: s.id }))], [segments]);

  // People per option: one small count query each, once.
  useEffect(() => {
    let live = true;
    for (const o of options) {
      if (o.key in counts) continue;
      adminApi.op<Count>("preview_segment", o.audience).then((r) => live && setCounts((c) => ({ ...c, [o.key]: r })), () => live && setCounts((c) => ({ ...c, [o.key]: null })));
    }
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options]);

  // Custom filters: live count.
  const filterKey = useDebounced(JSON.stringify(cleanSegment(filters)), 500);
  const [customCount, setCustomCount] = useState<Count | null>(null);
  useEffect(() => {
    if (pick !== "custom") return;
    let live = true;
    adminApi.op<Count>("preview_segment", cleanSegment(filters)).then((r) => live && setCustomCount(r), () => live && setCustomCount(null));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterKey, pick]);

  const option = options.find((o) => o.key === pick);
  const count = pick === "custom" ? customCount : counts[pick] ?? null;
  const template = templates?.find((t) => t.id === templateId) ?? null;
  const staticVars = template ? template.variables.filter((v) => !AUTO_VARS.includes(v)) : [];
  const recipients = checked?.will_send_to ?? (count ? Math.min(count.marketing_opted_in, cap) : null);
  const leftOut = count ? Math.max(0, count.matching - count.marketing_opted_in) : 0;
  const costPaise = checked?.estimated_cost_paise ?? (recipients != null && rate != null ? Math.round((recipients * rate) / 1000) : null);
  const overBudget = costPaise != null && budget != null && costPaise > budget;
  const scheduledIso = date ? istLocalToIso(`${date}T${time || "11:00"}`) : null;
  const past = !!scheduledIso && new Date(scheduledIso).getTime() < Date.now();

  const missing = [
    !template && "choose a template",
    name.trim().length < 3 && "name the campaign",
    staticVars.some((v) => !(vars[v] ?? "").trim()) && "fill in the message values",
    (budget ?? 0) < 100 && "set a spend limit of at least ₹1",
    past && "pick a time in the future",
    recipients === 0 && "pick an audience with people who opted in",
  ].filter(Boolean) as string[];

  // Any edit after a server check invalidates it (the approval token is bound to the exact draft).
  const touch = () => {
    setChecked(null);
    setAgreed(false);
  };

  const payload = () => ({
    id: draftId ?? undefined,
    name: name.trim(),
    template_id: Number(templateId),
    audience: option?.segmentId ? undefined : pick === "custom" ? cleanSegment(filters) : option?.audience ?? {},
    segment_id: option?.segmentId,
    variables: Object.fromEntries(staticVars.map((v) => [v, (vars[v] ?? "").trim()])),
    featured_product_ids: featured.map((p) => p.id),
    recipient_cap: cap,
    budget_cap_paise: budget ?? 0,
    scheduled_at: scheduledIso,
  });

  const saveDraft = async () => {
    const c = await op.run(() => adminApi.op<Campaign>("draft_campaign", payload()), undefined, { toastError: false });
    if (c) setDraftId(c.id);
    return c;
  };

  const sendTest = async () => {
    const c = await saveDraft();
    if (!c) return;
    const r = await op.run(() => adminApi.op<{ sent_to: string }>("test_campaign", { campaign_id: c.id }), undefined, { toastError: false });
    if (r) toast.success(`Test sent to ${r.sent_to}`);
  };

  const schedule = async () => {
    const c = await saveDraft();
    if (!c) return;
    const p = await op.run(() => adminApi.op<PreviewResult>("preview_campaign", { campaign_id: c.id }), undefined, { toastError: false });
    if (!p) return;
    if (!can("campaigns:confirm")) {
      toast.success(`Approval request #${p.approval_id} created. An owner or admin approves the send.`);
      navigate(`/admin/campaigns/${c.id}`);
      return;
    }
    if (p.will_send_to !== recipients || (costPaise != null && p.estimated_cost_paise !== costPaise)) {
      // The server's count differs from what the person agreed to: show the new numbers and ask again.
      setChecked(p);
      setAgreed(false);
      return;
    }
    const r = await op.run(() => adminApi.op<{ already_executed: boolean; result: { status: string; recipients: number } }>("confirm_campaign", { approval_token: p.approval_token }), undefined, { toastError: false });
    if (r) {
      toast.success(r.already_executed ? "This send was already approved" : `Campaign ${r.result.status}: ${r.result.recipients} recipients`);
      navigate(`/admin/campaigns/${c.id}`);
    }
  };

  const previewText = template
    ? renderTemplate(template.body_preview, template.variables, { ...vars, name: "Meera", link: "(their reminder link)" })
    : "Choose a template to see the message.";
  const action = date ? "Schedule for" : "Send to";

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="New WhatsApp campaign"
        description="Draft. Nothing is sent until you confirm."
        actions={
          <button
            type="button"
            className="btn-secondary"
            disabled={op.busy || !template || name.trim().length < 3}
            onClick={async () => {
              const c = await saveDraft();
              if (c) {
                toast.success("Draft saved");
                navigate(`/admin/campaigns/${c.id}`);
              }
            }}
          >
            Save draft
          </button>
        }
      />
      <OpError error={op.error} />

      <div className="flex flex-wrap items-start gap-4">
        <div className="flex min-w-0 flex-[3_1_520px] flex-col gap-4">
          <section className={CARD} aria-label="Who gets it">
            <h2 className={H2}>Who gets it</h2>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(180px,100%),1fr))] gap-2.5" role="radiogroup" aria-label="Audience">
              {[...options, { key: "custom", label: "Custom filters", audience: {} } as Option].map((o) => {
                const on = pick === o.key;
                const n = o.key === "custom" ? null : counts[o.key];
                return (
                  <label key={o.key} className={`flex min-h-[70px] cursor-pointer flex-col justify-center rounded-[6px] border px-4 py-3 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-green ${on ? "border-green bg-[#eaf1ed]" : "border-[#C6CCC7] bg-white hover:border-green"}`}>
                    <input type="radio" name="audience" className="sr-only" checked={on} onChange={() => { setPick(o.key); touch(); }} />
                    <span className="font-medium text-ink">{o.label}</span>
                    <span className="text-[15px] text-ink-soft">{o.key === "custom" ? "Tags, pets, purchases, area" : n ? `${n.matching} ${n.matching === 1 ? "person" : "people"}` : n === null ? "Couldn't count" : "Counting…"}</span>
                  </label>
                );
              })}
            </div>
            {pick === "custom" && (
              <>
                <SegmentEditor value={filters} onChange={(f) => { setFilters(f); touch(); }} groups={lookups.groups} categories={lookups.categories} hideConsent />
                {isEmptySegment(filters) && <p className="text-[15px] text-muted">No filters: everyone who opted in to offers.</p>}
              </>
            )}
            {count && (
              <div className="flex flex-col gap-2.5">
                <SplitBar ok={count.marketing_opted_in} no={leftOut} />
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <span><strong className="text-[22px] font-semibold">{count.marketing_opted_in}</strong> will get this message</span>
                  <span><strong className="text-[22px] font-semibold">{leftOut}</strong> left out: no consent, or opted out</span>
                </div>
                {count.marketing_opted_in > cap && <span className="text-[15px] text-muted">Only the first {cap} are sent this time (the recipient limit below).</span>}
              </div>
            )}
          </section>

          <section className={CARD} aria-label="What it says">
            <h2 className={H2}>What it says</h2>
            <label className="flex flex-col gap-[5px] font-semibold">
              Approved template
              <select className="input font-normal" value={templateId} onChange={(e) => { setTemplateId(e.target.value ? Number(e.target.value) : ""); touch(); }}>
                <option value="">Choose a template…</option>
                {templates?.map((t) => <option key={t.id} value={t.id}>{t.name.replace(/_/g, " ")} ({t.language === "en" ? "English" : t.language})</option>)}
              </select>
            </label>
            {templates && templates.length === 0 && <Notice tone="warn">No approved marketing templates yet. Register one under Templates after Meta approves it.</Notice>}
            {staticVars.length > 0 && (
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-3.5">
                {staticVars.map((v) => {
                  const label = v.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
                  if (isDate(v))
                    return (
                      <label key={v} className="flex flex-col gap-[5px] font-semibold">
                        {label}
                        <input
                          type="date"
                          className="input font-normal"
                          value={rawDates[v] ?? ""}
                          onChange={(e) => {
                            setRawDates({ ...rawDates, [v]: e.target.value });
                            setVars({ ...vars, [v]: e.target.value ? longDate(e.target.value) : "" });
                            touch();
                          }}
                        />
                      </label>
                    );
                  return (
                    <label key={v} className="flex flex-col gap-[5px] font-semibold">
                      {label}
                      <input
                        className="input font-normal"
                        maxLength={200}
                        list={isCode(v) && codes.length ? "campaign-codes" : undefined}
                        value={vars[v] ?? ""}
                        onChange={(e) => { setVars({ ...vars, [v]: isCode(v) ? e.target.value.toUpperCase() : e.target.value }); touch(); }}
                      />
                    </label>
                  );
                })}
                <datalist id="campaign-codes">{codes.map((c) => <option key={c} value={c} />)}</datalist>
              </div>
            )}
            <label className="flex flex-col gap-[5px] font-semibold">
              Campaign name
              <input className="input font-normal" maxLength={100} value={name} onChange={(e) => { setName(e.target.value); touch(); }} placeholder="e.g. New year dog food offer. Only staff see this" />
            </label>
            <div className="flex flex-col gap-[5px]">
              <label htmlFor="campaign-products" className="font-semibold">Featured products (optional)</label>
              <input id="campaign-products" className="input" placeholder="Search products to show in the preview" value={productQ} onChange={(e) => setProductQ(e.target.value)} />
              {products.rows.length > 0 && (
                <ul className="max-h-48 divide-y divide-line overflow-y-auto rounded-[6px] border border-line">
                  {products.rows.map((p) => {
                    const regulated = p.medicine_class !== "ordinary";
                    const added = featured.some((f) => f.id === p.id);
                    return (
                      <li key={p.id}>
                        <button
                          type="button"
                          disabled={regulated || added}
                          className="flex min-h-11 w-full items-center justify-between gap-3 px-3.5 py-2 text-left enabled:hover:bg-mist disabled:cursor-not-allowed disabled:opacity-60"
                          onClick={() => {
                            setFeatured([...featured, p]);
                            setProductQ("");
                            touch();
                          }}
                        >
                          <span>{p.name} <span className="text-[15px] text-muted">{rupees(p.min_price_paise)}</span></span>
                          {regulated ? <Chip tone="red">Medicine: not allowed</Chip> : added ? <Chip>Added</Chip> : <span className="font-semibold text-green">Add</span>}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {featured.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {featured.map((p) => <Chip key={p.id} tone="brand" onRemove={() => { setFeatured(featured.filter((x) => x.id !== p.id)); touch(); }}>{p.name}</Chip>)}
                </div>
              )}
            </div>
            <p className="text-[15px] text-muted">Only templates Meta has approved appear here. Medicines can’t be included.</p>
          </section>

          <section className={CARD} aria-label="When it goes">
            <h2 className={H2}>When it goes</h2>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(170px,100%),1fr))] gap-3.5">
              <label className="flex flex-col gap-[5px] font-semibold">
                Date
                <input type="date" className="input font-normal" value={date} onChange={(e) => { setDate(e.target.value); touch(); }} />
              </label>
              <label className="flex flex-col gap-[5px] font-semibold">
                Time
                <input type="time" className="input font-normal" value={time} onChange={(e) => { setTime(e.target.value); touch(); }} />
              </label>
              <label className="flex flex-col gap-[5px] font-semibold">
                Stop if spend reaches
                <MoneyInput value={budget} onChange={(v) => { setBudget(v); touch(); }} />
              </label>
              <label className="flex flex-col gap-[5px] font-semibold">
                Most people this time
                <input type="number" min={1} max={5000} className="input font-normal" value={cap} onChange={(e) => { setCap(Math.max(1, Math.min(5000, Math.floor(Number(e.target.value) || 1)))); touch(); }} />
              </label>
            </div>
            <p className="text-[15px] text-muted">{date ? "India time." : "No date: it starts as soon as you confirm."} Messages go out in small batches, and consent is checked again before each one.</p>
          </section>
        </div>

        <div className="flex min-w-0 flex-[2_1_340px] flex-col gap-4">
          <section className={`${CARD} !bg-mist`} aria-label="Preview">
            <h2 className={H2}>Preview</h2>
            <div className="max-w-[340px] overflow-hidden bg-white" style={{ borderRadius: "4px 18px 18px 18px" }}>
              {featured.length > 0 && (
                <div className="flex h-[150px] items-end justify-center gap-1.5 overflow-hidden bg-[#E9EBE6]" aria-hidden>
                  {featured.slice(0, 3).map((p) => (
                    <div key={p.id} className="mb-1 w-[92px]"><Pack {...packLook({ id: p.id, name: p.name, text: p.brand })} brand={p.brand ?? ""} size="" /></div>
                  ))}
                </div>
              )}
              <p className={`px-4 py-3.5 whitespace-pre-wrap break-words ${template ? "" : "text-muted"}`}>{previewText}</p>
            </div>
            <button type="button" className="btn-secondary" disabled={op.busy || !template || name.trim().length < 3 || staticVars.some((v) => !(vars[v] ?? "").trim()) || (budget ?? 0) < 100} onClick={sendTest}>Send me a test</button>
            <span className="-mt-1.5 text-[15px] text-muted">Goes to the store’s own WhatsApp number. Saves this as a draft first.</span>
          </section>

          <section className={CARD} aria-label="Cost and confirm">
            <h2 className={H2}>Cost and confirm</h2>
            {checked && (
              <Notice tone="warn">The final check counts {checked.will_send_to} people. Look at the new numbers and tick the box again.</Notice>
            )}
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <span>{recipients ?? "…"} × {rateText(rate)}</span>
              <strong className="text-[28px] leading-none font-semibold">{costPaise != null ? rupees(costPaise, { decimals: true }) : "—"}</strong>
            </div>
            <p className="text-[15px] text-muted">Estimate before tax, at the indicative marketing rate in Settings. Check Meta’s live rate card.</p>
            {overBudget && <p className="font-semibold text-red-text">More than the spend limit. Lower the number of people or raise the limit.</p>}
            <label className="flex min-h-11 cursor-pointer items-center gap-3">
              <input type="checkbox" className="h-5 w-5 flex-none" checked={agreed} disabled={!can("campaigns:write")} onChange={(e) => setAgreed(e.target.checked)} />
              I’ve checked the audience, message and cost
            </label>
            <button
              type="button"
              className="btn-primary min-h-[54px] text-lg disabled:!border-[#E9ECE8] disabled:!bg-[#E9ECE8] disabled:!text-muted disabled:!opacity-100"
              disabled={!agreed || op.busy || missing.length > 0 || overBudget || !recipients || !can("campaigns:write")}
              onClick={schedule}
            >
              {op.busy ? "Checking…" : can("campaigns:confirm") ? `${action} ${recipients ?? "…"} ${recipients === 1 ? "person" : "people"}` : `Ask to send to ${recipients ?? "…"} people`}
            </button>
            {missing.length > 0 ? (
              <span className="text-[15px] text-muted">To continue, {missing.join(", ")}.</span>
            ) : !can("campaigns:confirm") ? (
              <span className="text-[15px] text-muted">Your role prepares campaigns. An owner or admin approves the send.</span>
            ) : null}
          </section>
        </div>
      </div>

      <PastCampaigns />
      <p className="text-[15px] text-muted">
        Drafts and sends are listed above. <Link to="/admin/templates" className="font-semibold text-green underline underline-offset-4">Message templates</Link> are registered after Meta approves them.
      </p>
    </div>
  );
}
