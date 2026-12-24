import { useEffect, useMemo, useState } from "react";
import { adminApi } from "../../../lib/api";
import { rupees } from "../../../lib/format";
import { Field, Modal, MoneyInput, Notice } from "../../ui";
import { Chip, isoToIstLocal, istLocalToIso, OpError, type ProductLite, useDebounced, useOp, useProductSearch } from "../_crm/kit";
import { cleanSegment, isEmptySegment, type Segment, SegmentEditor, useSegmentLookups } from "../_crm/SegmentEditor";
import { isDirty } from "../_ops/common";
import { renderTemplate, type Template, WhatsAppPreview } from "./Templates";
import { rateText, SplitBar } from "./waKit";

export interface Campaign {
  id: number;
  name: string;
  status: "draft" | "scheduled" | "sending" | "paused" | "completed" | "cancelled";
  template_id: number;
  template_name: string;
  body_preview: string;
  template_variables: string[];
  audience: Segment & { segment_id?: number };
  variables: Record<string, string>;
  featured_product_ids: number[];
  recipient_cap: number;
  budget_cap_paise: number;
  spent_paise: number;
  estimated_recipients: number | null;
  suppressed_count: number | null;
  estimated_cost_millipaise: number | null;
  approval_id: number | null;
  confirmed_by: string | null;
  confirmed_at: string | null;
  scheduled_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

interface SavedSegment { id: number; name: string; filter: Segment }
const AUTO_VARS = ["name", "link"];

interface FormState { name: string; templateId: number | ""; vars: Record<string, string>; mode: "filters" | "segment"; segmentId: number | ""; filters: Segment; featured: number[]; cap: number; budget: number | null; schedule: string }

/** What counts as a change for Save: only the audience that would be saved, no blank variable values, featured products as a set. */
const comparable = (f: FormState) => ({
  ...f,
  vars: Object.fromEntries(Object.entries(f.vars).filter(([, v]) => v !== "")),
  segmentId: f.mode === "segment" ? f.segmentId : "",
  filters: f.mode === "filters" ? cleanSegment(f.filters) : {},
  featured: [...f.featured].sort((a, b) => a - b),
});

export function CampaignFormModal({ open, onClose, initial, onSaved }: { open: boolean; onClose: () => void; initial?: Campaign | null; onSaved: (c: Campaign) => void }) {
  const op = useOp();
  const lookups = useSegmentLookups();
  const [step, setStep] = useState(1);
  const [templates, setTemplates] = useState<Template[] | null>(null);
  const [segments, setSegments] = useState<SavedSegment[]>([]);
  const [rate, setRate] = useState<number | null>(null);

  const [name, setName] = useState("");
  const [templateId, setTemplateId] = useState<number | "">("");
  const [vars, setVars] = useState<Record<string, string>>({});
  const [mode, setMode] = useState<"filters" | "segment">("filters");
  const [segmentId, setSegmentId] = useState<number | "">("");
  const [filters, setFilters] = useState<Segment>({});
  const [featured, setFeatured] = useState<ProductLite[]>([]);
  const [cap, setCap] = useState(500);
  const [budget, setBudget] = useState<number | null>(50_000);
  const [schedule, setSchedule] = useState("");
  const [productQ, setProductQ] = useState("");
  const products = useProductSearch(productQ);
  const [count, setCount] = useState<{ matching: number; marketing_opted_in: number } | null>(null);
  const [baseline, setBaseline] = useState<FormState | null>(null);

  useEffect(() => {
    if (!open) return;
    op.setError(null);
    setStep(1);
    adminApi.op<Template[]>("list_templates", { purpose: "marketing", approved_only: true }).then(setTemplates).catch(() => setTemplates([]));
    adminApi.op<SavedSegment[]>("list_segments", {}).then(setSegments).catch(() => undefined);
    adminApi.op<any>("get_store_settings", {}).then((s) => setRate(s.messaging?.rates_millipaise?.marketing ?? null)).catch(() => undefined);
    const c = initial;
    const start: FormState = {
      name: c?.name ?? "",
      templateId: c?.template_id ?? "",
      vars: c?.variables ?? {},
      mode: c?.audience?.segment_id ? "segment" : "filters",
      segmentId: c?.audience?.segment_id ?? "",
      filters: c && !c.audience?.segment_id ? c.audience : {},
      featured: c?.featured_product_ids ?? [],
      cap: c?.recipient_cap ?? 500,
      budget: c?.budget_cap_paise ?? 50_000,
      schedule: isoToIstLocal(c?.scheduled_at),
    };
    setName(start.name);
    setTemplateId(start.templateId);
    setVars(start.vars);
    setMode(start.mode);
    setSegmentId(start.segmentId);
    setFilters(start.filters);
    setCap(start.cap);
    setBudget(start.budget);
    setSchedule(start.schedule);
    setBaseline(start);
    setFeatured([]);
    if (c?.featured_product_ids?.length) {
      Promise.all(c.featured_product_ids.map((id) => adminApi.op<ProductLite>("get_product", { id }).catch(() => null))).then((rows) => setFeatured(rows.filter(Boolean) as ProductLite[]));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const template = templates?.find((t) => t.id === templateId) ?? null;
  const staticVars = template ? template.variables.filter((v) => !AUTO_VARS.includes(v)) : [];
  const audience: Segment = useMemo(() => (mode === "segment" ? segments.find((s) => s.id === segmentId)?.filter ?? {} : cleanSegment(filters)), [mode, segmentId, segments, filters]);
  const audienceKey = useDebounced(JSON.stringify(audience) + mode + segmentId, 500);

  useEffect(() => {
    if (!open || step !== 2) return;
    if (mode === "segment" && !segmentId) return setCount(null);
    let live = true;
    adminApi.op<{ matching: number; marketing_opted_in: number }>("preview_segment", audience).then((r) => live && setCount(r)).catch(() => live && setCount(null));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audienceKey, open, step]);

  const step1Ok = name.trim().length >= 3 && !!template && staticVars.every((v) => (vars[v] ?? "").trim());
  const step2Ok = mode === "segment" ? !!segmentId : true;
  const scheduledIso = schedule ? istLocalToIso(schedule) : null;
  const estRecipients = count ? Math.min(count.marketing_opted_in, cap) : null;
  const estCostPaise = estRecipients != null && rate != null ? Math.round((estRecipients * rate) / 1000) : null;
  const dirty = !!baseline && isDirty(comparable(baseline), comparable({ name, templateId, vars, mode, segmentId, filters, featured: featured.map((p) => p.id), cap, budget, schedule }));

  const save = async () => {
    const payload = {
      id: initial?.id,
      name: name.trim(),
      template_id: Number(templateId),
      audience: mode === "filters" ? cleanSegment(filters) : undefined,
      segment_id: mode === "segment" ? Number(segmentId) : undefined,
      variables: Object.fromEntries(staticVars.map((v) => [v, (vars[v] ?? "").trim()])),
      featured_product_ids: featured.map((p) => p.id),
      recipient_cap: cap,
      budget_cap_paise: budget ?? 0,
      scheduled_at: scheduledIso,
    };
    const c = await op.run(() => adminApi.op<Campaign>("draft_campaign", payload), initial ? "Draft updated" : "Draft created", { toastError: false });
    if (c) {
      onSaved(c);
      onClose();
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title={initial ? `Edit draft: ${initial.name}` : "New WhatsApp campaign"}
      footer={
        <>
          <span className="mr-auto self-center text-[15px] text-muted">Step {step} of 3</span>
          {step > 1 && <button className="btn-secondary" onClick={() => setStep(step - 1)}>Back</button>}
          {step < 3 ? (
            <button className="btn-primary" disabled={step === 1 ? !step1Ok : !step2Ok} onClick={() => setStep(step + 1)}>Next</button>
          ) : (
            <button className="btn-primary" disabled={op.busy || !step1Ok || !step2Ok || (budget ?? 0) < 100 || !dirty} onClick={save}>{op.busy ? "Saving…" : "Save draft"}</button>
          )}
        </>
      }
    >
      <ol className="mb-5 flex flex-wrap gap-2" aria-label="Steps">
        {["What it says", "Who gets it", "When it goes"].map((s, i) => (
          <li
            key={s}
            aria-current={step === i + 1 ? "step" : undefined}
            className={`flex min-h-11 items-center rounded-[6px] px-3.5 font-semibold ${step === i + 1 ? "bg-[#eaf1ed] text-green" : step > i + 1 ? "text-ink" : "text-muted"}`}
          >
            {i + 1}. {s}
          </li>
        ))}
      </ol>
      <OpError error={op.error} />

      {step === 1 && (
        <div className="grid gap-5 md:grid-cols-2">
          <div className="flex flex-col gap-3.5">
            <Field label="Campaign name" hint="Only staff see this">{(id) => <input id={id} className="input" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Diwali dog food offer" />}</Field>
            <Field label="Approved marketing template" hint="Only templates Meta has approved appear here. Medicines can’t be included.">
              {(id) => (
                <select id={id} className="input" value={templateId} onChange={(e) => setTemplateId(e.target.value ? Number(e.target.value) : "")}>
                  <option value="">Choose a template…</option>
                  {templates?.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.language})</option>)}
                </select>
              )}
            </Field>
            {templates && templates.length === 0 && <Notice tone="warn">No approved marketing templates yet. Register one under Templates after Meta approves it.</Notice>}
            {staticVars.map((v) => (
              <Field key={v} label={`Value for "${v}"`} hint="Same for every recipient">
                {(id) => <input id={id} className="input" maxLength={200} value={vars[v] ?? ""} onChange={(e) => setVars({ ...vars, [v]: e.target.value })} />}
              </Field>
            ))}
            {template && <p className="text-[15px] text-muted">The first name ("name") and the personal opt-out link ("link") are filled in for each recipient.</p>}
          </div>
          {template ? (
            <WhatsAppPreview label="What customers get" text={renderTemplate(template.body_preview, template.variables, { ...vars, name: "(first name)", link: "(personal preferences link)" })} />
          ) : (
            <div className="flex min-h-40 items-center justify-center rounded-2xl border-2 border-dashed border-edge p-6 text-center text-muted">Choose a template to see the message.</div>
          )}
        </div>
      )}

      {step === 2 && (
        <div className="flex flex-col gap-4">
          <Notice tone="info">
            Only customers who <strong>opted in to offers</strong> get campaigns. Consent is checked again before every message, and anyone who replies STOP is removed
            straight away.
          </Notice>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-2.5" role="radiogroup" aria-label="Audience type">
            {(["filters", "segment"] as const).map((m) => (
              <label key={m} className={`cursor-pointer rounded-[14px] border-2 px-4 py-3.5 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-green ${mode === m ? "border-green bg-green-soft" : "border-edge bg-white"}`}>
                <input type="radio" name="audience-mode" className="sr-only" checked={mode === m} onChange={() => setMode(m)} />
                <strong className="block font-semibold">{m === "filters" ? "Build with filters" : "Use a saved segment"}</strong>
                <span className="text-[15px] text-muted">{m === "filters" ? "Tags, groups, pets, purchase history, location" : "Checked again when the campaign is confirmed"}</span>
              </label>
            ))}
          </div>
          {mode === "segment" ? (
            <Field label="Saved segment">
              {(id) => (
                <select id={id} className="input" value={segmentId} onChange={(e) => setSegmentId(e.target.value ? Number(e.target.value) : "")}>
                  <option value="">Choose…</option>
                  {segments.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              )}
            </Field>
          ) : (
            <>
              <SegmentEditor value={filters} onChange={setFilters} groups={lookups.groups} categories={lookups.categories} hideConsent />
              {isEmptySegment(filters) && <p className="text-[15px] text-muted">No filters: everyone who opted in to offers.</p>}
            </>
          )}
          {count && (
            <div className="flex flex-col gap-2.5">
              <SplitBar ok={count.marketing_opted_in} no={Math.max(0, count.matching - count.marketing_opted_in)} />
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <span><strong className="text-xl">{count.marketing_opted_in}</strong> opted in to offers</span>
                <span><strong className="text-xl">{Math.max(0, count.matching - count.marketing_opted_in)}</strong> left out: no consent, or opted out</span>
              </div>
              <span className="text-[15px] text-muted">{count.matching} customers match these filters.</span>
            </div>
          )}
        </div>
      )}

      {step === 3 && (
        <div className="flex flex-col gap-4">
          <div>
            <Field label="Featured products (optional)" hint="Medicines and other regulated products can never be promoted on WhatsApp">
              {(id) => <input id={id} className="input" placeholder="Search products" value={productQ} onChange={(e) => setProductQ(e.target.value)} />}
            </Field>
            {products.rows.length > 0 && (
              <ul className="mt-1.5 max-h-48 divide-y divide-line overflow-y-auto rounded-xl border-2 border-line">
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
                        }}
                      >
                        <span>{p.name} <span className="text-[15px] text-muted">{rupees(p.min_price_paise)}</span></span>
                        {regulated ? <Chip tone="red">Regulated: blocked</Chip> : added ? <Chip>Added</Chip> : <span className="font-semibold text-green">Add</span>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {featured.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {featured.map((p) => <Chip key={p.id} tone="brand" onRemove={() => setFeatured(featured.filter((x) => x.id !== p.id))}>{p.name}</Chip>)}
              </div>
            )}
          </div>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(160px,100%),1fr))] gap-3.5">
            <Field label="Schedule (IST, optional)" hint="Blank: starts as soon as you approve">
              {(id) => <input id={id} type="datetime-local" className="input" value={schedule} onChange={(e) => setSchedule(e.target.value)} />}
            </Field>
            <Field label="Max recipients" hint="1 to 5,000">
              {(id) => <input id={id} type="number" min={1} max={5000} className="input" value={cap} onChange={(e) => setCap(Math.max(1, Math.min(5000, Math.floor(Number(e.target.value) || 1))))} />}
            </Field>
            <Field label="Budget cap" hint="Sending stops if spend would pass this" error={(budget ?? 0) < 100 ? "Minimum ₹1" : null}>
              {(id) => <MoneyInput id={id} value={budget} onChange={setBudget} />}
            </Field>
          </div>
          {estCostPaise != null && (
            <div className={`flex flex-col gap-1 rounded-[14px] px-4 py-3.5 ${budget != null && estCostPaise > budget ? "bg-peach text-[#8A2F1E]" : "bg-mist"}`}>
              <div className="flex items-baseline justify-between gap-3">
                <span>{estRecipients} × {rateText(rate)}</span>
                <strong className="text-[26px] leading-none font-semibold">{rupees(estCostPaise, { decimals: true })}</strong>
              </div>
              {budget != null && estCostPaise > budget && <span className="font-semibold">More than the budget cap. Lower the recipient cap or raise the budget.</span>}
              <span className="text-[15px] text-muted">Estimate before tax, at the indicative rate in Settings. Meta’s invoice is the final amount.</span>
            </div>
          )}
          <p className="text-[15px] text-muted">Saving keeps this as a draft. Nothing is sent until you preview, test and approve it on the campaign page.</p>
        </div>
      )}
    </Modal>
  );
}
