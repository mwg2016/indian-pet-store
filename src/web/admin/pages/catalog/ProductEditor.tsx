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

/** commit_product_photos takes at most this many files (PHOTO_COMMIT_MAX in services/catalog.ts). */
const PHOTO_COMMIT_MAX = 20;

/** A product that isn't saved yet has no sizes on the server. */
const NO_SIZES = { variants: [] } as unknown as Product;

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
  const [newVariants, setNewVariants] = useState<VariantDraft[]>([]); // a new product's sizes, added in the sizes table
  const [photosAdded, setPhotosAdded] = useState<PendingPhoto[]>([]);
  const [photosRemoved, setPhotosRemoved] = useState<number[]>([]);
  const [photoAlts, setPhotoAlts] = useState<Record<number, string>>({}); // unsaved alt text, by photo id
  const [uploading, setUploading] = useState<string | null>(null); // "Uploading 2 of 5…" while saving photos
  const finishNewPhotos = useRef<(() => void) | null>(null); // a new product: swap its photo tiles as the page moves to it
  const [variantEdits, setVariantEdits] = useState<Record<number, VariantDraft>>({});
  const [variantsAdded, setVariantsAdded] = useState<VariantDraft[]>([]);
  const [ruleEdits, setRuleEdits] = useState<Record<string, RuleForm>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [statusAction, setStatusAction] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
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

  const detailsDirty = isDirty(base, form) || (isNew && newVariants.length > 0);
  const dirty =
    detailsDirty || photosAdded.length > 0 || photosRemoved.length > 0 || Object.keys(photoAlts).length > 0 || Object.keys(variantEdits).length > 0 || variantsAdded.length > 0 || Object.keys(ruleEdits).length > 0;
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
    setNewVariants([]);
    setPhotosAdded([]);
    setPhotosRemoved([]);
    setPhotoAlts({});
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
  // A new product is published as it is created. Only the medicine rules can stop that: then it is kept as a draft.
  const newPublishBlock = isNew ? publishBlock : null;

  const nameError = form.name.trim().length > 0 && form.name.trim().length < 2 ? "At least 2 characters" : null;
  const slugError = form.slug && !/^[a-z0-9-]*$/.test(form.slug) ? "Lowercase letters, digits and hyphens only" : null;

  const save = async (publish = false) => {
    setSaveError(null);
    if (form.name.trim().length < 2) return setSaveError("Enter a product name");
    if (slugError) return setSaveError(slugError);
    const ruleErrs = Object.entries(ruleEdits).filter(([, rf]) => rf.is_enabled && ruleProblem(rf));
    if (ruleErrs.length) return setSaveError(`Refill reminders: ${ruleProblem(ruleErrs[0][1])}`);
    const filled = newVariants;
    if (isNew && publish && filled.length === 0) return setSaveError("Add at least one pack size with a price (Add a size under Pack sizes and stock), then press Publish.");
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
      // New photos and the pictures still in the description: each file is sent on its own (a GitHub blob, no
      // commit yet), then all of them go into the images repository in ONE commit. The photo tiles stay as they
      // are until then and are swapped for the saved photos together.
      let description = form.description;
      const queue = [
        ...[...pictures.current].filter(([url]) => description.includes(url)).map(([url, file]) => ({ kind: "description" as const, key: url, local: url, file, alt: null })),
        ...photosAdded.map((ph) => ({ kind: "photo" as const, key: ph.key, local: ph.url, file: ph.file as Blob, alt: ph.alt?.trim() || form.name.trim() })),
      ];
      finishNewPhotos.current = null;
      if (queue.length) {
        const uploaded: { path: string; sha: string; item: (typeof queue)[number] }[] = [];
        for (const [i, item] of queue.entries()) {
          setUploading(`Uploading ${i + 1} of ${queue.length}…`);
          const fd = new FormData();
          fd.append("file", item.file);
          fd.append("kind", item.kind);
          const r = await adminApi.upload<{ path: string; sha: string }>(`/products/${id}/photo-files`, fd);
          uploaded.push({ ...r, item });
        }
        setUploading("Adding photos…");
        let images: any[] | null = null;
        const committed = new Set<string>(); // keys of the photos now saved
        try {
          // One commit for up to PHOTO_COMMIT_MAX files: a usual save is a single commit.
          for (let i = 0; i < uploaded.length; i += PHOTO_COMMIT_MAX) {
            const group = uploaded.slice(i, i + PHOTO_COMMIT_MAX);
            const r = await adminApi.op<{ images: any[]; files: { path: string; url: string }[] }>("commit_product_photos", {
              product_id: id,
              files: group.map((u) => ({ path: u.path, sha: u.sha, alt: u.item.alt })),
            });
            images = r.images;
            const linkOf = new Map(r.files.map((f) => [f.path, f.url]));
            for (const u of group) {
              if (u.item.kind === "photo") {
                committed.add(u.item.key);
                continue;
              }
              const url = linkOf.get(u.path)!;
              description = description.split(u.item.local).join(url);
              setForm((f) => ({ ...f, description: f.description.split(u.item.local).join(url) }));
              pictures.current.delete(u.item.local);
              URL.revokeObjectURL(u.item.local);
            }
          }
        } finally {
          // The saved photos replace their tiles in one render. If a later group failed, the ones already
          // saved still go, so pressing Save again does not add them twice.
          if (committed.size) {
            const savedImages = images;
            const photosDone = () => {
              if (savedImages && prod.data) prod.setData({ ...prod.data, images: savedImages });
              setPhotosAdded((xs) => {
                for (const x of xs) if (committed.has(x.key)) URL.revokeObjectURL(x.url);
                return xs.filter((x) => !committed.has(x.key));
              });
            };
            // A new product's page moves to the saved product at the end: swap the tiles then, not before.
            if (isNew) finishNewPhotos.current = photosDone;
            else photosDone();
          }
        }
        setUploading(null);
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
      for (const [imgId, alt] of Object.entries(photoAlts)) {
        if (!photosRemoved.includes(Number(imgId))) await adminApi.op("update_product_image", { image_id: Number(imgId), alt });
        setPhotoAlts((m) => {
          const next = { ...m };
          delete next[Number(imgId)];
          return next;
        });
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
      // Published last, once the photos and description are in, so the store never shows it half done.
      let published = false;
      if (isNew && publish) {
        try {
          await adminApi.op("archive_product", { product_id: id, action: "publish" });
          published = true;
        } catch (e) {
          setSaveError(`Saved as a draft, not published: ${describeError(e)}`);
        }
      }
      toast.success(isNew ? (published ? "Published: the product is live in the store" : "Saved as a draft") : "Saved");
      for (const n of notes) toast.success(n);
    } catch (e) {
      setSaveError(`${describeError(e)}${id && !isNew ? " Anything saved before this is kept; press Save again for the rest." : ""}`);
    } finally {
      setSaving(false);
      setUploading(null);
      if (isNew && id) {
        finishNewPhotos.current?.();
        finishNewPhotos.current = null;
        navigate(`/admin/products/${id}`, { replace: true });
      }
      else if (id) await prod.reload();
    }
  };

  const duplicate = async () => {
    const r = await run(() => adminApi.op<any>("duplicate_product", { product_id: p!.id }), "Draft copy created");
    if (r?.id) navigate(`/admin/products/${r.id}`);
  };

  // Delete for good (owner and admin). The server refuses a product that is in an order: the message says to archive it.
  const deleteProduct = async () => {
    const r = await run(() => adminApi.op<{ deleted: number; photos_left_on_github: number }>("delete_product", { product_id: p!.id }));
    setConfirmDelete(false);
    if (!r) return;
    toast.success(r.photos_left_on_github ? `Product deleted. ${r.photos_left_on_github} photo file(s) stay on GitHub, unused.` : "Product deleted");
    navigate("/admin/products");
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
  // Also covers the first render after a new product is saved and the page moves to it, before the load has started.
  if (!isNew && !p) return <Spinner label="Loading product…" />;

  const descSnippet = richTextToPlain(form.description).replace(/\s+/g, " ").trim().slice(0, 158);
  const STATUS_TEXT: Record<string, [string, string, string]> = {
    published: ["Published", "#DCEBE2", "Live in store"],
    draft: ["Draft", "#DFE3DF", "Draft, hidden from the store"],
    archived: ["Archived", "#DFE3DF", "Archived, hidden from the store"],
  };
  const st = p ? STATUS_TEXT[p.status] ?? [p.status, "#DFE3DF", p.status] : null;

  // Unsaved edits: the header (Discard / Save) stays pinned to the top while scrolling. Only position, colour and
  // shadow change, so nothing moves when the first edit is made.
  const pinned = writable && dirty;
  return (
    <div>
      <div
        className={`-mx-[clamp(16px,2.6vw,36px)] -mt-3 mb-2 border-b px-[clamp(16px,2.6vw,36px)] pt-3 [&>div]:mb-3 ${
          pinned ? "sticky top-14 z-20 border-line bg-mist shadow-[0_10px_18px_-16px_rgba(0,0,0,0.45)] min-[848px]:top-0" : "border-transparent"
        }`}
      >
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
              <a className="btn-secondary" href={`/product/${p!.slug}`} target="_blank" rel="noreferrer">Preview<span className="sr-only"> in the store (opens a new tab)</span></a>
            )}
            {writable && (
              <>
                <span role="status" aria-live="polite" className="self-center font-semibold empty:hidden">
                  {dirty ? (isNew ? "New product, not saved yet" : "Unsaved changes") : ""}
                </span>
                {dirty && !saving && <button type="button" className="btn-secondary" onClick={discard}>Discard</button>}
                <button type="button" className="btn-primary" disabled={saving || !dirty} onClick={() => save(isNew)}>
                  {saving ? (isNew ? "Publishing…" : "Saving…") : isNew ? "Publish" : dirty ? "Save changes" : "Saved"}
                </button>
              </>
            )}
          </>
        }
      />
      </div>
      {saveError && <ErrorBanner error={new Error(saveError)} />}
      {!writable && <Notice tone="info">You can view this product but your role cannot edit the catalog.</Notice>}
      {isNew && (
        <p className={`${S} -mt-3 mb-5`}>
          {newPublishBlock ? <>This kind of product can’t go live yet: {newPublishBlock} Publish saves it hidden from the store until then.</> : "Publish puts the product in the store straight away, with its photos, pack sizes and prices."}
        </p>
      )}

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
            alts={photoAlts}
            uploading={uploading}
            productName={form.name.trim()}
            writable={writable}
            onAlt={(imgId, alt) => {
              const saved = (((p?.images ?? []) as any[]).find((im) => im.id === imgId)?.alt ?? "") as string;
              setPhotoAlts((m) => {
                const next = { ...m };
                if (alt.trim() === saved.trim()) delete next[imgId];
                else next[imgId] = alt;
                return next;
              });
            }}
            onAddedAlt={(key, alt) => setPhotosAdded((xs) => xs.map((x) => (x.key === key ? { ...x, alt } : x)))}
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
            // Same sizes table as a saved product: add as many sizes as needed; they are created with the product.
            <VariantsPanel product={NO_SIZES} edits={{}} added={newVariants} writable={writable} onEdit={() => undefined} onAdded={setNewVariants} onStockChanged={() => undefined} />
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
                    <span className="text-muted">/product/</span>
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
              <p className="truncate text-[15px] text-green">{window.location.host}/product/{form.slug || slugify(form.name) || "…"}</p>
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
                  {can("catalog:delete") && (
                    <button
                      type="button"
                      className="min-h-11 px-1 font-semibold text-red-deep underline underline-offset-4"
                      disabled={busy || dirty}
                      title={dirty ? "Save or discard your changes first" : undefined}
                      onClick={() => setConfirmDelete(true)}
                    >
                      Delete
                    </button>
                  )}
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
              <span className={S}>Save the product first, then set how long a pack lasts and when customers get a WhatsApp reminder.</span>
            </section>
          ) : (
            <ReminderRulesPanel product={p!} edits={ruleEdits} writable={writable} onChange={editRule} />
          )}
        </div>
      </div>

      <ConfirmModal
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Delete product?"
        confirmLabel="Delete permanently"
        danger
        busy={busy}
        onConfirm={deleteProduct}
      >
        <p>
          <strong>{p?.name}</strong> will be deleted for good, with its photos, stock and stock history. This can’t be undone.
        </p>
        <p className="mt-2">A product that is already in an order can’t be deleted, because orders and invoices need it. Archive it instead to hide it from the store.</p>
      </ConfirmModal>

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
