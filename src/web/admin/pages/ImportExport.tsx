import { useEffect, useMemo, useState } from "react";
import { adminApi } from "../../lib/api";
import { useSession } from "../session";
import { DataTable, Field, Notice, PageHeader, StatusBadge, Tabs, useAsync } from "../ui";
import { Chip, ConfirmModal, downloadText, istDayStartIso, OpError, Section, todayIst, useOp } from "./_crm/kit";

type Kind = "products" | "customers";

interface ImportRow { row: number; sku?: string; phone?: string | null; action: string; error?: string; warning?: string; existing_id?: number }
interface ImportResult { mode: "preview" | "apply"; rows: number; results: ImportRow[]; errors?: number; note?: string }

const COLUMNS: Record<Kind, { name: string; required?: boolean; note: string }[]> = {
  products: [
    { name: "product_slug", note: "URL name; rows with the same slug are variants of one product. Blank = made from the name." },
    { name: "product_name", required: true, note: "Product name" },
    { name: "brand", note: "" },
    { name: "category_slug", note: "A category's slug. One that doesn't exist yet is created (top level; rename or move it in Categories)" },
    { name: "pet_type", note: "dog, cat, bird, fish, small_animal or all (default all)" },
    { name: "medicine_class", note: "ordinary, otc, prescription, restricted or unclassified (default ordinary)" },
    { name: "hsn_code", note: "GST HSN code" },
    { name: "tax_rate_bp", note: "GST in basis points: 1800 = 18% (default 1800)" },
    { name: "description", note: "" },
    { name: "tags", note: "Separate with |" },
    { name: "sku", required: true, note: "Unique SKU: letters, digits, . _ -" },
    { name: "variant_title", note: "e.g. 3 kg (default Standard)" },
    { name: "barcode", note: "" },
    { name: "weight_grams", note: "" },
    { name: "mrp_paise", required: true, note: "MRP in paise: ₹399 = 39900" },
    { name: "price_paise", required: true, note: "Selling price in paise (≤ MRP)" },
    { name: "stock_on_hand", note: "Opening stock for NEW SKUs only" },
    { name: "low_stock_threshold", note: "Default 5" },
    { name: "image_urls", note: `Photo links (https), separated by |, at most 20. Added after the product's photos; a link it already has is skipped` },
    { name: "status", note: "published (shows on the website) or draft. Blank: new products are drafts, existing ones keep theirs" },
  ],
  customers: [
    { name: "name", required: true, note: "" },
    { name: "phone", required: true, note: "Indian mobile, any format (column may also be called mobile)" },
    { name: "email", note: "" },
    { name: "city", note: "" },
    { name: "pincode", note: "6-digit PIN" },
    { name: "tags", note: "Separate with |" },
    { name: "notes", note: "Staff-only notes" },
  ],
};

const SAMPLE_ROWS: Record<Kind, string[]> = {
  products: ["adult-chicken-dog-food,Adult Chicken Dog Food,Pedigree,dog-food,dog,ordinary,2309,1800,Complete nutrition for adult dogs,dry food|adult,PED-AD-1200,1.2 kg,,1200,39000,35500,20,5,https://cdn.example.com/adult-chicken-front.jpg|https://cdn.example.com/adult-chicken-back.jpg,published"],
  customers: ["Priya Sharma,9876543210,priya@example.com,New Delhi,110017,dog-owner|vip,Prefers evening delivery"],
};

const ACTION_LABEL: Record<string, { label: string; tone: string }> = {
  create: { label: "Will create", tone: "scheduled" },
  created: { label: "Created", tone: "done" },
  update: { label: "Will update", tone: "queued" },
  updated: { label: "Updated", tone: "done" },
  add_variant: { label: "Will add variant", tone: "scheduled" },
  variant_added: { label: "Variant added", tone: "done" },
  exists_merge_tags: { label: "Exists: tags added", tone: "queued" },
  existing_tags_added: { label: "Exists: tags added", tone: "done" },
  duplicate_in_file: { label: "Duplicate in file", tone: "skipped" },
  error: { label: "Error", tone: "failed" },
};

export default function ImportExport() {
  const { can } = useSession();
  return (
    <div>
      <PageHeader title="Import & export" description="CSV files for spreadsheets and backups. Contact details in exports are masked unless your role can see them. Every export is audited." />
      <div className="grid gap-4 lg:grid-cols-2">
        <Exports />
        <Section title="What imports never do">
          <ul className="list-disc space-y-1.5 pl-5 text-ink-soft">
            <li><strong>No WhatsApp consent is imported.</strong> Imported customers receive nothing until they opt in themselves at checkout, through their preference link or by sending START.</li>
            <li>Customers are matched by mobile number, so an existing customer only gets the new tags and is never duplicated.</li>
            <li>Stock for SKUs that already exist doesn't change. Use an inventory adjustment so every movement is recorded.</li>
            <li>Regulated medicine products are imported as drafts and stay unpublishable until compliance approval.</li>
            <li>Up to 1,000 rows per file. Always preview first.</li>
          </ul>
        </Section>
      </div>
      {(can("catalog:write") || can("customers:write")) && <Importer />}
    </div>
  );
}

function Exports() {
  const { can } = useSession();
  const [from, setFrom] = useState(todayIst(-30));
  const [to, setTo] = useState(todayIst());
  const [campaignId, setCampaignId] = useState("");
  const campaigns = useAsync(() => (can("campaigns:read") ? adminApi.op<{ items: { id: number; name: string; status: string }[] }>("list_campaigns", { limit: 100 }).then((r) => r.items) : Promise.resolve([])), []);
  const rangeParams = { from: istDayStartIso(from), to: istDayStartIso(addDay(to)) };
  const items: { kind: string; title: string; desc: string; perm: string; params?: Record<string, string> }[] = [
    { kind: "products", title: "Products & variants", desc: "One row per SKU, in the same columns the product import uses.", perm: "catalog:read" },
    { kind: "stock", title: "Stock levels", desc: "On hand, reserved, available, low-stock threshold and expiry for active SKUs.", perm: "catalog:read" },
    { kind: "customers", title: "Customers", desc: "Active customers with order totals, tags and marketing consent.", perm: "customers:read" },
    { kind: "orders", title: "Orders / sales", desc: "Orders placed in the date range, with totals, tax and items.", perm: "orders:read", params: rangeParams },
  ];
  return (
    <Section title="Export CSV">
      <div className="space-y-3">
        {items.filter((i) => can(i.perm)).map((i) => (
          <div key={i.kind} className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border-2 border-line p-4">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{i.title}</div>
              <div className="text-[15px] text-muted">{i.desc}</div>
              {i.kind === "orders" && (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                  <label className="flex items-center gap-1">From <input type="date" className="input w-36 py-1" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></label>
                  <label className="flex items-center gap-1">to <input type="date" className="input w-36 py-1" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
                  <span className="text-stone-500">(IST, inclusive)</span>
                </div>
              )}
            </div>
            <a className="btn-secondary" href={adminApi.exportUrl(i.kind, i.params)} download>Download</a>
          </div>
        ))}
        {can("campaigns:read") && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] border-2 border-line p-4">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">Campaign recipients</div>
              <div className="text-[15px] text-muted">Per-recipient delivery status for one campaign.</div>
              <label className="sr-only" htmlFor="exp-camp">Campaign</label>
              <select id="exp-camp" className="input mt-2 py-1 text-xs" value={campaignId} onChange={(e) => setCampaignId(e.target.value)}>
                <option value="">Choose a campaign…</option>
                {campaigns.data?.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.status})</option>)}
              </select>
            </div>
            {campaignId ? <a className="btn-secondary" href={adminApi.exportUrl("campaign", { id: campaignId })} download>Download</a> : <button className="btn-secondary" disabled>Download</button>}
          </div>
        )}
      </div>
    </Section>
  );
}

function addDay(date: string) {
  const d = new Date(`${date}T12:00:00+05:30`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

function Importer() {
  const { can } = useSession();
  const kinds = ([can("catalog:write") ? "products" : null, can("customers:write") ? "customers" : null].filter(Boolean) as Kind[]);
  const [kind, setKind] = useState<Kind>(kinds[0]);
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState("");
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [previewedCsv, setPreviewedCsv] = useState("");
  const [applied, setApplied] = useState<ImportResult | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const op = useOp();

  useEffect(() => {
    setCsv("");
    setFileName("");
    setPreview(null);
    setApplied(null);
    op.setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  const result = applied ?? preview;
  const counts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const r of result?.results ?? []) m[r.action] = (m[r.action] ?? 0) + 1;
    return m;
  }, [result]);
  const errorCount = result?.errors ?? counts.error ?? 0;
  const stale = !!preview && csv !== previewedCsv;

  const run = async (mode: "preview" | "apply") => {
    const r = await op.run(() => adminApi.post<ImportResult>(`/import/${kind}`, { csv, mode }), mode === "apply" ? "Import finished" : undefined, { toastError: false });
    if (!r) return;
    if (mode === "preview") {
      setPreview(r);
      setPreviewedCsv(csv);
      setApplied(null);
    } else {
      setApplied(r);
    }
  };

  return (
    <Section title="Import CSV" className="mt-4">
      <Tabs<Kind> value={kind} onChange={setKind} tabs={kinds.map((k) => ({ value: k, label: k === "products" ? "Products" : "Customers" }))} />
      <div className="grid gap-4 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-3">
          <OpError error={op.error} />
          <div className="flex flex-wrap items-center gap-2">
            <label className="btn-secondary cursor-pointer">
              Choose CSV file
              <input
                type="file"
                accept=".csv,text/csv"
                className="sr-only"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  if (f.size > 2 * 1024 * 1024) {
                    op.setError(new Error("The file is larger than 2 MB. Split it into smaller files."));
                    return;
                  }
                  setFileName(f.name);
                  setCsv(await f.text());
                  setApplied(null);
                  e.target.value = "";
                }}
              />
            </label>
            <span className="text-[15px] text-muted">{fileName || "or paste below"}</span>
            <button className="ml-auto text-sm text-brand-700 underline" onClick={() => downloadText(`${kind}-sample.csv`, `${COLUMNS[kind].map((c) => c.name).join(",")}\n${SAMPLE_ROWS[kind].join("\n")}\n`)}>
              Download sample file
            </button>
          </div>
          <Field label="CSV content" hint="First row must be the column names">
            {(id) => <textarea id={id} className="input font-mono text-xs" rows={8} spellCheck={false} value={csv} onChange={(e) => { setCsv(e.target.value); setApplied(null); }} placeholder={COLUMNS[kind].map((c) => c.name).join(",")} />}
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <button className="btn-primary" disabled={!csv.trim() || op.busy} onClick={() => run("preview")}>{op.busy && !confirmOpen ? "Checking…" : "Preview import"}</button>
            <button className="btn-secondary" disabled={!preview || stale || !!applied || op.busy} onClick={() => setConfirmOpen(true)}>Apply import</button>
            {stale && <span className="text-xs text-amber-700">The content changed since the preview. Preview again.</span>}
          </div>

          {result && (
            <div className="space-y-3">
              {applied && <Notice tone={errorCount ? "warn" : "success"}>Import applied: {result.rows} rows processed{errorCount ? `, ${errorCount} with errors (not imported)` : ""}.</Notice>}
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(counts).map(([a, n]) => <Chip key={a} tone={a === "error" ? "red" : "stone"}>{ACTION_LABEL[a]?.label ?? a}: {n}</Chip>)}
              </div>
              {result.note && <p className="text-[15px] text-muted">{result.note}</p>}
              <div className="max-h-96 overflow-y-auto rounded-lg border border-stone-200">
                <DataTable<ImportRow>
                  rows={result.results}
                  rowKey={(r) => `${r.row}-${r.sku ?? r.phone ?? ""}`}
                  columns={[
                    { key: "row", header: "Row", render: (r) => r.row },
                    { key: "id", header: kind === "products" ? "SKU" : "Mobile", render: (r) => <span className="font-mono text-xs">{r.sku ?? r.phone ?? "—"}</span> },
                    { key: "action", header: "Result", render: (r) => <StatusBadge status={ACTION_LABEL[r.action]?.tone ?? "pending"} label={ACTION_LABEL[r.action]?.label ?? r.action} /> },
                    { key: "msg", header: "Details", render: (r) => <span className={`text-xs ${r.error ? "text-red-700" : "text-stone-600"}`}>{r.error ?? r.warning ?? (r.existing_id ? `Customer #${r.existing_id}` : "")}</span> },
                  ]}
                />
              </div>
            </div>
          )}
        </div>

        <div className="rounded-[14px] bg-mist px-4 py-3.5 text-sm">
          <h3 className="mb-2 font-semibold">Columns</h3>
          <ul className="space-y-1.5">
            {COLUMNS[kind].map((c) => (
              <li key={c.name}>
                <span className="font-mono text-xs font-semibold">{c.name}</span>
                {c.required && <span className="ml-1 text-xs text-red-600">required</span>}
                {c.note && <span className="block text-[15px] text-muted">{c.note}</span>}
              </li>
            ))}
          </ul>
        </div>
      </div>

      <ConfirmModal
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title={`Import ${preview?.rows ?? 0} ${kind} rows?`}
        confirmLabel="Apply import"
        busy={op.busy}
        onConfirm={async () => {
          await run("apply");
          setConfirmOpen(false);
        }}
      >
        <p>Rows with errors are skipped and the rest are imported. The import is recorded in the audit log.</p>
        {errorCount > 0 && <Notice tone="warn">{errorCount} row(s) have errors and will not be imported. Fix them in your file and import them again.</Notice>}
        {kind === "customers" && <p className="text-stone-600">Imported customers get no WhatsApp consent.</p>}
      </ConfirmModal>
    </Section>
  );
}
