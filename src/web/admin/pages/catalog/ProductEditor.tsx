import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { richTextToPlain } from "../../../../shared/richText";
import { adminApi } from "../../../lib/api";
import { istDateTime } from "../../../lib/format";
import { useSession } from "../../session";
import { ErrorBanner, Field, Notice, PageHeader, Spinner, useAsync, useToast } from "../../ui";
import { ConfirmModal, describeError, isDirty, MEDICINE_CLASS_INFO, PET_TYPE_LABEL, useRun, useUnsavedGuard } from "../_ops/common";
import { CARD, H2, KIND, ROW, S } from "./look";
import {
  BatchesCard,
  EMPTY_VARIANT,
  fromRule,
  ImagesPanel,
  type PendingPhoto,
  type Product,
  ReminderRulesPanel,
  type RuleForm,
  ruleFor,
  ruleProblem,
  toDraft,
  type VariantDraft,
  VariantFields,
  variantErrors,
  variantPayload,
  VariantsPanel,
} from "./productParts";

// The editor's code (TipTap) loads only when a product is opened.
const RichTextEditor = lazy(() => import("./RichTextEditor"));

interface Form {
  name: string;
  slug: string;
  brand: string;
  category_id: string;
  pet_type: string;
  description: string;
  tags: string;
  medicine_class: string;
  storage_instructions: string;
  manufacturer: string;
  hsn_code: string;
  tax_rate_bp: string;
}

const GST_RATES = [0, 500, 1200, 1800, 2800];

function toForm(p: Product | null): Form {
  return {
    name: p?.name ?? "",
    slug: p?.slug ?? "",
    brand: p?.brand ?? "",
    category_id: p?.category_id ? String(p.category_id) : "",
    pet_type: p?.pet_type ?? "all",
    description: p?.description ?? "",
    tags: ((p?.tags as string[]) ?? []).join(", "),
    medicine_class: p?.medicine_class ?? "ordinary",
    storage_instructions: p?.storage_instructions ?? "",
    manufacturer: p?.manufacturer ?? "",
    hsn_code: p?.hsn_code ?? "",
    tax_rate_bp: String(p?.tax_rate_bp ?? 1800),
  };
}

function toPayload(f: Form) {
  return {
    name: f.name.trim(),
    slug: f.slug.trim() || undefined,
    brand: f.brand.trim() || null,
    category_id: f.category_id ? Number(f.category_id) : null,
    pet_type: f.pet_type,
    description: f.description.trim() || null,
    tags: f.tags.split(",").map((t) => t.trim()).filter(Boolean).slice(0, 30),
    medicine_class: f.medicine_class,
    storage_instructions: f.storage_instructions.trim() || null,
    manufacturer: f.manufacturer.trim() || null,
    hsn_code: f.hsn_code.trim() || null,
    tax_rate_bp: Number(f.tax_rate_bp),
  };
}

function slugify(s: string) {
  return s.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").slice(0, 120);
}

export default function ProductEditor() {
  const { id } = useParams();
  const isNew = !id;
  const productId = Number(id);
  const navigate = useNavigate();
  const { can } = useSession();
  const toast = useToast();
  const writable = can("catalog:write");

  const prod = useAsync<Product | null>(() => (isNew ? Promise.resolve(null) : adminApi.op<Product>("get_product", { id: productId })), [id]);
  const cats = useAsync(() => adminApi.op<any[]>("list_categories", { include_inactive: true }), []);
  const settings = useAsync(() => (can("settings:read") ? adminApi.op<any>("get_store_settings", {}) : Promise.resolve(null)), []);

  // Everything on this page waits for one Save: the details, photos (not uploaded or deleted before),
  // pictures in the description, pack sizes and refill reminders. Only stock adjustments save at once.
  const [form, setForm] = useState<Form>(toForm(null));
  const [base, setBase] = useState<Form>(toForm(null)); // the details as saved
  const [slugTouched, setSlugTouched] = useState(false);
  const [newVariants, setNewVariants] = useState<VariantDraft[]>([{ ...EMPTY_VARIANT }]); // a new product's sizes
  const [photosAdded, setPhotosAdded] = useState<PendingPhoto[]>([]);
  const [photosRemoved, setPhotosRemoved] = useState<number[]>([]);
  const [variantEdits, setVariantEdits] = useState<Record<number, VariantDraft>>({});
  const [variantsAdded, setVariantsAdded] = useState<VariantDraft[]>([]);
  const [ruleEdits, setRuleEdits] = useState<Record<string, RuleForm>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [statusAction, setStatusAction] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const { busy, run } = useRun();
  /** Pictures put in the description from the computer: blob address → file, uploaded on Save. */
  const pictures = useRef(new Map<string, Blob>());
  const loadedId = useRef<number | null>(null);
  const baseRef = useRef<Form | null>(null);
  const sentRef = useRef<Form | null>(null); // the details as sent by the last Save

  // A (re)loaded product becomes the new "as saved". Fields the person hasn't touched follow it; their
  // own edits stay (a stock adjustment reloads the product without wiping unsaved changes).
  useEffect(() => {
    const d = prod.data;
    if (!d) return;
    const nb = toForm(d);
    const fresh = loadedId.current !== d.id;
    const ob = fresh ? null : baseRef.current;
    const sent = sentRef.current;
    sentRef.current = null;
    loadedId.current = d.id;
    baseRef.current = nb;
    setBase(nb);
    setSlugTouched(true);
    setForm((f) => {
      if (!ob) return nb;
      const next = { ...f };
      for (const k of Object.keys(nb) as (keyof Form)[]) if (f[k] === ob[k] || (sent && f[k] === sent[k])) next[k] = nb[k];
      return next;
    });
    const vs = (d.variants ?? []) as any[];
    const rules = (d.reminder_rules ?? []) as any[];
    if (fresh) {
      setVariantEdits({});
      setRuleEdits({});
      setPhotosRemoved([]);
    } else {
      setVariantEdits((m) => Object.fromEntries(Object.entries(m).filter(([vid, dr]) => {
        const sv = vs.find((v) => v.id === Number(vid));
        return !!sv && isDirty(toDraft(sv), dr);
      })));
      setRuleEdits((m) => Object.fromEntries(Object.entries(m).filter(([scope, rf]) => isDirty(fromRule(ruleFor(rules, scope)), rf))));
      setPhotosRemoved((ids) => ids.filter((imgId) => ((d.images ?? []) as any[]).some((im) => im.id === imgId)));
    }
  }, [prod.data]);

  // Let go of preview files when leaving the page.
  const previews = useRef<PendingPhoto[]>([]);
  previews.current = photosAdded;
  useEffect(
    () => () => {
      for (const ph of previews.current) URL.revokeObjectURL(ph.url);
      for (const url of pictures.current.keys()) URL.revokeObjectURL(url);
    },
    [],
  );

  const detailsDirty = isDirty(base, form) || (isNew && isDirty([EMPTY_VARIANT], newVariants));
  const dirty =
    detailsDirty || photosAdded.length > 0 || photosRemoved.length > 0 || Object.keys(variantEdits).length > 0 || variantsAdded.length > 0 || Object.keys(ruleEdits).length > 0;
  useUnsavedGuard(dirty && !saving);

  const editVariant = (vid: number, draft: VariantDraft | null) => {
    const sv = ((prod.data?.variants ?? []) as any[]).find((v) => v.id === vid);
    setVariantEdits((m) => {
      const next = { ...m };
      if (draft && sv && isDirty(toDraft(sv), draft)) next[vid] = draft;
      else delete next[vid];
      return next;
    });
  };
  const editRule = (scope: string, rf: RuleForm) => {
    const saved = fromRule(ruleFor((prod.data?.reminder_rules ?? []) as any[], scope));
    setRuleEdits((m) => {
      const next = { ...m };
      if (isDirty(saved, rf)) next[scope] = rf;
      else delete next[scope];
      return next;
    });
  };
  const addPicture = (file: Blob) => {
    const url = URL.createObjectURL(file);
    pictures.current.set(url, file);
    return url;
  };
  const discard = () => {
    for (const ph of photosAdded) URL.revokeObjectURL(ph.url);
    setForm(base);
    setNewVariants([{ ...EMPTY_VARIANT }]);
    setPhotosAdded([]);
    setPhotosRemoved([]);
    setVariantEdits({});
    setVariantsAdded([]);
    setRuleEdits({});
    setSaveError(null);
  };

  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    const v = e.target.value;
    setForm((f) => {
      const next = { ...f, [k]: v };
      if (k === "name" && isNew && !slugTouched) next.slug = slugify(v);
      return next;
    });
  };

  const p = prod.data;
  const regulatedApproved = !!settings.data?.compliance?.regulated_sales_approved;
  const publishBlock = useMemo(() => {
    const mc = form.medicine_class;
    if (mc === "unclassified" || mc === "restricted") return "Unclassified or restricted medicine can never be published. A compliance professional must classify this SKU first.";
    if (mc !== "ordinary" && settings.data && !regulatedApproved) return "Regulated (medicine) products stay unpublished until the owner approves regulated sales in Settings → Compliance.";
    if (p && !((p.variants ?? []) as any[]).some((v) => v.is_active)) return "Add at least one active variant (SKU and price) before publishing.";
    return null;
  }, [form.medicine_class, settings.data, regulatedApproved, p]);

  const nameError = form.name.trim().length > 0 && form.name.trim().length < 2 ? "At least 2 characters" : null;
  const slugError = form.slug && !/^[a-z0-9-]*$/.test(form.slug) ? "Lowercase letters, digits and hyphens only" : null;

  const save = async () => {
    setSaveError(null);
    if (form.name.trim().length < 2) return setSaveError("Enter a product name");
    if (slugError) return setSaveError(slugError);
    const ruleErrs = Object.entries(ruleEdits).filter(([, rf]) => rf.is_enabled && ruleProblem(rf));
    if (ruleErrs.length) return setSaveError(`Refill reminders: ${ruleProblem(ruleErrs[0][1])}`);
    const filled = newVariants.filter((v) => v.sku || v.title || v.price_paise != null || v.mrp_paise != null);
    if (isNew) {
      const errs = filled.flatMap((v, i) => variantErrors(v).map((e) => `Variant ${i + 1}: ${e}`));
      if (errs.length) return setSaveError(errs.join(" • "));
    }
    setSaving(true);
    let id = p?.id;
    const notes: string[] = [];
    try {
      if (isNew) {
        const created = await adminApi.op<Product>("create_product", { ...toPayload(form), variants: filled.map((v) => variantPayload(v, "create")) });
        id = created.id;
        loadedId.current = created.id; // the same page carries on as this product: keep the unsaved photos
      }
      // Pictures in the description: upload the ones still in the text, then save it with their real addresses.
      let description = form.description;
      for (const [url, file] of [...pictures.current]) {
        if (!description.includes(url)) continue;
        const fd = new FormData();
        fd.append("file", file);
        const r = await adminApi.upload<{ url: string }>(`/products/${id}/description-images`, fd);
        description = description.split(url).join(r.url);
        setForm((f) => ({ ...f, description: f.description.split(url).join(r.url) }));
        pictures.current.delete(url);
        URL.revokeObjectURL(url);
      }
      const sent = { ...form, description };
      if (isNew ? description !== form.description : isDirty(base, sent)) {
        const patch = isNew ? { description: description.trim() || null } : { ...toPayload(sent), slug: form.slug.trim() || p!.slug };
        await adminApi.op<Product>("update_product", { product_id: id, patch });
      }
      sentRef.current = sent;
      for (const imgId of photosRemoved) {
        await adminApi.op("remove_product_image", { image_id: imgId });
        setPhotosRemoved((ids) => ids.filter((x) => x !== imgId));
      }
      for (const ph of photosAdded) {
        const fd = new FormData();
        fd.append("file", ph.file);
        fd.append("alt", form.name.trim());
        await adminApi.upload(`/products/${id}/images`, fd);
        setPhotosAdded((xs) => xs.filter((x) => x.key !== ph.key));
        URL.revokeObjectURL(ph.url);
      }
      for (const [vid, d] of Object.entries(variantEdits)) await adminApi.op("manage_variants", { action: "update", variant_id: Number(vid), data: variantPayload(d, "update") });
      for (const d of variantsAdded) {
        await adminApi.op("manage_variants", { action: "create", product_id: id, data: variantPayload(d, "create") });
        setVariantsAdded((xs) => xs.filter((x) => x !== d));
      }
      for (const [scope, rf] of Object.entries(ruleEdits)) {
        const r = await adminApi.op<any>("set_reminder_rule", {
          product_id: id,
          variant_id: scope === "product" ? null : Number(scope),
          is_enabled: rf.is_enabled,
          duration_days: Number(rf.duration_days),
          lead_days: Number(rf.lead_days),
          repeat_allowed: rf.repeat_allowed,
          template_name: rf.template_name || null,
        });
        if (r?.note) notes.push(r.note);
      }
      toast.success(isNew ? "Product created as draft" : "Saved");
      for (const n of notes) toast.success(n);
    } catch (e) {
      setSaveError(`${describeError(e)}${id && !isNew ? " Anything saved before this is kept; press Save again for the rest." : ""}`);
    } finally {
      setSaving(false);
      if (isNew && id) navigate(`/admin/products/${id}`, { replace: true });
      else if (id) await prod.reload();
    }
  };

  const duplicate = async () => {
    const r = await run(() => adminApi.op<any>("duplicate_product", { product_id: p!.id }), "Draft copy created");
    if (r?.id) navigate(`/admin/products/${r.id}`);
  };

  const changeStatus = async (action: string) => {
    const r = await run(() => adminApi.op<any>("archive_product", { product_id: p!.id, action }), {
      publish: "Published — now visible in the store",
      unpublish: "Moved back to draft",
      archive: "Archived",
      unarchive: "Restored as draft",
    }[action]);
    setStatusAction(null);
    if (r) await prod.reload();
  };

  if (!isNew && prod.error && !p)
    return (
      <div>
        <PageHeader title="Product" back={<Link to="/admin/products">Back to products</Link>} />
        <ErrorBanner error={prod.error} onRetry={prod.reload} />
      </div>
    );
  // Also covers the first render after "Create draft" navigates here, before the load has started.
  if (!isNew && !p) return <Spinner label="Loading product…" />;

  const descSnippet = richTextToPlain(form.description).replace(/\s+/g, " ").trim().slice(0, 158);
  const variants = ((p?.variants ?? []) as any[]).filter((v) => v.is_active);
  const cheapest = variants.length ? variants.reduce((a, b) => (b.price_paise < a.price_paise ? b : a)) : null;
  const art = {
    id: p?.id,
    name: form.name || "New product",
    brand: form.brand,
    category: (cats.data ?? []).find((c) => String(c.id) === form.category_id)?.name ?? null,
    pet: form.pet_type,
    size: cheapest?.title ?? (isNew ? newVariants[0]?.title || null : null),
  };
  const STATUS_TEXT: Record<string, [string, string, string]> = {
    published: ["Published", "#DCEBE2", "Live in store"],
    draft: ["Draft", "#DFE3DF", "Draft, hidden from the store"],
    archived: ["Archived", "#DFE3DF", "Archived, hidden from the store"],
  };
  const st = p ? STATUS_TEXT[p.status] ?? [p.status, "#DFE3DF", p.status] : null;

  return (
    <div>
      <PageHeader
        back={<Link to="/admin/products">Back to products</Link>}
        title={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>{isNew ? "New product" : p!.name}</span>
            {st && <span className="badge font-sans text-ink" style={{ background: st[1] }}>{st[0]}</span>}
          </span>
        }
        actions={
          <>
            {!isNew && writable && <button type="button" className="btn-secondary" disabled={busy || saving || dirty} title={dirty ? "Save or discard your changes first" : undefined} onClick={duplicate}>Duplicate</button>}
            {!isNew && p!.status === "published" && (
              <a className="btn-secondary" href={`/p/${p!.slug}`} target="_blank" rel="noreferrer">Preview<span className="sr-only"> in the store (opens a new tab)</span></a>
            )}
            {writable && (
              <>
                {dirty && !saving && <button type="button" className="btn-secondary" onClick={discard}>Discard</button>}
                <button type="button" className="btn-primary" disabled={saving || !dirty} onClick={save}>{saving ? "Saving…" : isNew ? "Create draft" : dirty ? "Save changes" : "Saved"}</button>
              </>
            )}
          </>
        }
      />
      {saveError && <ErrorBanner error={new Error(saveError)} />}
      {!writable && <Notice tone="info">You can view this product but your role cannot edit the catalog.</Notice>}
      {isNew && <p className={`${S} -mt-3 mb-5`}>Products are created as drafts. Publish when photos, pack sizes and prices are ready.</p>}

      <div className="flex flex-wrap items-start gap-5">
        <div className="flex min-w-0 flex-[3_1_560px] flex-col gap-5">
          <section className={CARD}>
            <h2 className={H2}>Details</h2>
            <fieldset disabled={!writable} className="flex min-w-0 flex-col gap-3.5">
              <Field label="Product name" error={nameError}>
                {(id) => <input id={id} className="input" maxLength={160} value={form.name} onChange={set("name")} placeholder="e.g. Adult Dry Dog Food, Chicken & Rice" />}
              </Field>
              <Field label="Description" hint="Shown under the product name in the store, with the same headings, lists, tables, links, pictures and videos.">
                {(id) => (
                  <Suspense fallback={<div className="h-[280px] rounded-[10px] border border-edge bg-white" aria-busy="true" />}>
                    <RichTextEditor id={id} label="Description" value={form.description} editable={writable} onPicture={addPicture} onChange={(html) => setForm((f) => ({ ...f, description: html }))} />
                  </Suspense>
                )}
              </Field>
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(160px,100%),1fr))] gap-3.5">
                <Field label="Brand">{(id) => <input id={id} className="input" maxLength={80} value={form.brand} onChange={set("brand")} />}</Field>
                <Field label="Pet">
                  {(id) => (
                    <select id={id} className="input" value={form.pet_type} onChange={set("pet_type")}>
                      {Object.entries(PET_TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  )}
                </Field>
                <Field label="Category">
                  {(id) => (
                    <select id={id} className="input" value={form.category_id} onChange={set("category_id")}>
                      <option value="">None</option>
                      {(cats.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}{c.is_active ? "" : " (inactive)"}</option>)}
                    </select>
                  )}
                </Field>
                <Field label="HSN code">{(id) => <input id={id} className="input" maxLength={12} value={form.hsn_code} onChange={set("hsn_code")} placeholder="Confirm with your CA" />}</Field>
                <Field label="GST rate">
                  {(id) => (
                    <select id={id} className="input" value={form.tax_rate_bp} onChange={set("tax_rate_bp")}>
                      {[...new Set([...GST_RATES, Number(form.tax_rate_bp)])].sort((a, b) => a - b).map((bp) => <option key={bp} value={bp}>{bp / 100}%</option>)}
                    </select>
                  )}
                </Field>
              </div>
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(240px,100%),1fr))] gap-3.5">
                <Field label="Tags" hint="Comma separated, used in search: e.g. grain free, puppy, chicken">
                  {(id) => <input id={id} className="input" value={form.tags} onChange={set("tags")} />}
                </Field>
                <Field label="Storage instructions">
                  {(id) => <input id={id} className="input" maxLength={1000} value={form.storage_instructions} onChange={set("storage_instructions")} placeholder="e.g. Store in a cool, dry place" />}
                </Field>
                <Field label="Manufacturer" hint="As printed on the pack: name, address and licence number. Shown in the product’s details.">
                  {(id) => <input id={id} className="input" maxLength={300} value={form.manufacturer} onChange={set("manufacturer")} />}
                </Field>
              </div>
              <p className={S}>Prices include GST; the invoice shows the GST portion.</p>
            </fieldset>
          </section>

          <ImagesPanel
            images={(p?.images ?? []) as any[]}
            removed={photosRemoved}
            added={photosAdded}
            writable={writable}
            art={art}
            onAdd={(list) => setPhotosAdded((xs) => [...xs, ...list])}
            onToggleRemove={(imgId) => setPhotosRemoved((ids) => (ids.includes(imgId) ? ids.filter((x) => x !== imgId) : [...ids, imgId]))}
            onDiscard={(key) =>
              setPhotosAdded((xs) => {
                const gone = xs.find((x) => x.key === key);
                if (gone) URL.revokeObjectURL(gone.url);
                return xs.filter((x) => x.key !== key);
              })
            }
          />

          {isNew ? (
            <section className={CARD}>
              <div className={ROW}>
                <h2 className={H2}>Pack sizes and stock</h2>
                <button type="button" className="btn-secondary" onClick={() => setNewVariants((xs) => [...xs, { ...EMPTY_VARIANT }])}>Add a size</button>
              </div>
              <p className={S}>Add each pack size as its own SKU. You can add more after saving.</p>
              {newVariants.map((v, i) => (
                <div key={i} className="flex flex-col gap-3 rounded-[14px] bg-mist px-[18px] py-4">
                  {newVariants.length > 1 && (
                    <div className={ROW}>
                      <strong className="font-semibold">Size {i + 1}</strong>
                      <button type="button" className="min-h-11 font-semibold text-red-deep underline underline-offset-4" onClick={() => setNewVariants((xs) => xs.filter((_, j) => j !== i))}>Remove</button>
                    </div>
                  )}
                  <VariantFields value={v} mode="create" onChange={(d) => setNewVariants((xs) => xs.map((x, j) => (j === i ? d : x)))} />
                </div>
              ))}
            </section>
          ) : (
            <>
              <VariantsPanel product={p!} edits={variantEdits} added={variantsAdded} writable={writable} onEdit={editVariant} onAdded={setVariantsAdded} onStockChanged={prod.reload} />
              <BatchesCard product={p!} rev={`${p!.updated_at}:${((p!.variants ?? []) as any[]).map((v) => v.stock_on_hand).join(",")}`} />
            </>
          )}

          <section className={CARD}>
            <div>
              <h2 className={H2}>Search and sharing</h2>
              <span className={S}>The product page title and description come from the name and description.</span>
            </div>
            <fieldset disabled={!writable} className="flex flex-col gap-3">
              <Field label="URL slug" error={slugError} hint="Changing it breaks old links to this product.">
                {(id) => (
                  <div className="flex items-center gap-1.5">
                    <span className="text-muted">/p/</span>
                    <input
                      id={id}
                      className="input"
                      maxLength={160}
                      value={form.slug}
                      onChange={(e) => {
                        setSlugTouched(true);
                        setForm((f) => ({ ...f, slug: e.target.value.toLowerCase() }));
                      }}
                    />
                  </div>
                )}
              </Field>
            </fieldset>
            <div className="rounded-[14px] bg-mist px-[18px] py-3.5" aria-label="Search result preview">
              <p className="truncate text-[15px] text-green">{window.location.host}/p/{form.slug || slugify(form.name) || "…"}</p>
              <p className="truncate text-lg font-semibold text-plum">{form.name || "Product name"}{form.brand ? ` | ${form.brand}` : ""}</p>
              <p className={`${S} line-clamp-2`}>{descSnippet || "Add a description to improve how this product appears in search results."}</p>
            </div>
          </section>
        </div>

        <div className="flex min-w-0 flex-[2_1_320px] flex-col gap-5">
          {!isNew && st && (
            <section className={CARD}>
              <h2 className={H2}>Visibility</h2>
              <div className="flex items-center gap-2.5 rounded-xl border-2 border-edge px-3.5 py-2.5" aria-live="polite">
                <span aria-hidden className="h-3 w-3 shrink-0 rounded-full" style={{ background: p!.status === "published" ? "#1F4D3A" : "#8A938D" }} />
                <strong className="font-semibold">{st[2]}</strong>
              </div>
              <span className={S}>Last updated {istDateTime(p!.updated_at)}{p!.published_at ? `, first published ${istDateTime(p!.published_at)}` : ""}</span>
              {p!.status !== "published" && publishBlock && <div className="rounded-xl bg-peach px-3.5 py-3" role="status">{publishBlock}</div>}
              {dirty && <p className="font-semibold text-red-deep">Save your changes before publishing.</p>}
              {writable && (
                <div className="flex flex-wrap gap-2.5">
                  {p!.status === "draft" && <button type="button" className="btn-primary" disabled={!!publishBlock || dirty || busy} onClick={() => setStatusAction("publish")}>Publish</button>}
                  {p!.status === "published" && <button type="button" className="btn-secondary" disabled={busy} onClick={() => setStatusAction("unpublish")}>Unpublish</button>}
                  {p!.status === "archived" && <button type="button" className="btn-secondary" disabled={busy} onClick={() => setStatusAction("unarchive")}>Unarchive</button>}
                  {p!.status !== "archived" && <button type="button" className="min-h-11 px-1 font-semibold text-red-deep underline underline-offset-4" disabled={busy} onClick={() => setStatusAction("archive")}>Archive</button>}
                </div>
              )}
            </section>
          )}

          <section className={CARD}>
            <h2 className={H2}>What kind of product is this?</h2>
            <fieldset disabled={!writable} className="flex flex-col gap-3.5">
              <legend className="sr-only">Medicine class</legend>
              {Object.keys(MEDICINE_CLASS_INFO).map((k) => {
                const on = form.medicine_class === k;
                const kind = KIND[k] ?? { label: k, sub: "" };
                return (
                  <label key={k} className="flex cursor-pointer items-start gap-3 rounded-xl border-2 px-3.5 py-3" style={{ borderColor: on ? "#1F4D3A" : "#DFE3DF", background: on ? "#DCEBE2" : "#FFFFFF" }}>
                    <input type="radio" name="medicine_class" className="mt-0.5 h-5 w-5 shrink-0" value={k} checked={on} onChange={set("medicine_class")} />
                    <span>
                      <strong className="block leading-[1.3] font-semibold">{kind.label}</strong>
                      <span className={S}>{kind.sub}</span>
                    </span>
                  </label>
                );
              })}
            </fieldset>
            {form.medicine_class !== "ordinary" && (
              <div className="flex flex-col gap-1.5 rounded-xl bg-peach px-3.5 py-3" role="status">
                <span>{MEDICINE_CLASS_INFO[form.medicine_class]?.gate}</span>
                {settings.data && ["otc", "prescription"].includes(form.medicine_class) && (
                  <span>Regulated sales are currently <strong>{regulatedApproved ? "approved" : "not approved"}</strong> by the owner.</span>
                )}
                <span className="text-[15px]">Regulated lines are never discounted, and WhatsApp messages never name them.</span>
              </div>
            )}
          </section>

          {isNew ? (
            <section className={CARD}>
              <h2 className={H2}>Refill reminders</h2>
              <span className={S}>Create the draft first, then set how long a pack lasts and when customers get a WhatsApp reminder.</span>
            </section>
          ) : (
            <ReminderRulesPanel product={p!} edits={ruleEdits} writable={writable} onChange={editRule} />
          )}
        </div>
      </div>

      {writable && dirty && (
        <div role="region" aria-label="Unsaved changes" className="sticky bottom-3 z-20 mt-5 flex flex-wrap items-center justify-between gap-3 rounded-[14px] border-2 border-ink bg-white px-4 py-3 shadow-[0_6px_24px_rgba(0,0,0,0.12)]">
          <strong className="font-semibold">{isNew ? "New product, not saved yet" : "Unsaved changes"}</strong>
          <div className="flex gap-2.5">
            {!saving && <button type="button" className="btn-secondary" onClick={discard}>Discard</button>}
            <button type="button" className="btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : isNew ? "Create draft" : "Save changes"}</button>
          </div>
        </div>
      )}

      <ConfirmModal
        open={!!statusAction}
        onClose={() => setStatusAction(null)}
        title={{ publish: "Publish product?", unpublish: "Unpublish product?", archive: "Archive product?", unarchive: "Unarchive product?" }[statusAction ?? "publish"]}
        confirmLabel={{ publish: "Publish", unpublish: "Unpublish", archive: "Archive", unarchive: "Unarchive" }[statusAction ?? "publish"]}
        danger={statusAction === "archive"}
        busy={busy}
        onConfirm={() => changeStatus(statusAction!)}
      >
        <p>
          {statusAction === "publish" && "Customers will be able to see and order this product right away."}
          {statusAction === "unpublish" && "The product will be hidden from the store and kept as a draft."}
          {statusAction === "archive" && "The product will be hidden from the store and from the default product list. Past orders keep their snapshot."}
          {statusAction === "unarchive" && "The product goes back to draft. Publish it again when ready."}
        </p>
      </ConfirmModal>
    </div>
  );
}
