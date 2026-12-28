import { type ReactNode, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { adminApi } from "../../../lib/api";
import { useSession } from "../../session";
import { EmptyState, ErrorBanner, Field, Modal, PageHeader, Spinner, useAsync, usePaged } from "../../ui";
import { ConfirmModal, describeError, isDirty, useRun } from "../_ops/common";
import { compressImage } from "./imageCompress";
import { CARD, H2, ROW, S } from "./look";

/** A photo picked in the editor but not uploaded yet: it goes to GitHub only when staff press Save. */
interface PickedPhoto {
  file: File;
  url: string;
}

interface Cat {
  id: number;
  parent_id: number | null;
  name: string;
  slug: string;
  description: string | null;
  image_url: string | null;
  sort_order: number;
  is_active: number;
  product_count: number;
}

interface Draft {
  id?: number;
  name: string;
  slug: string;
  description: string;
  parent_id: string;
  image_url: string;
  sort_order: string;
}

const slugify = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").slice(0, 120);

export default function Categories() {
  const { can } = useSession();
  const writable = can("catalog:write");
  const list = useAsync(() => adminApi.op<Cat[]>("list_categories", { include_inactive: true }), []);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [initial, setInitial] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toggle, setToggle] = useState<Cat | null>(null);
  const [saving, setSaving] = useState(false);
  const [photo, setPhoto] = useState<PickedPhoto | null>(null);
  const photoRef = useRef<PickedPhoto | null>(null);
  const { busy, run } = useRun();

  const cats = list.data ?? [];
  const roots = cats.filter((c) => !c.parent_id || !cats.some((x) => x.id === c.parent_id));
  const children = (id: number) => cats.filter((c) => c.parent_id === id);
  // The tree in display order (each parent, then its sub-categories), shown PAGE_SIZE rows at a time.
  const flat: { c: Cat; depth: number }[] = [];
  const seen = new Set<number>();
  const walk = (c: Cat, depth: number) => {
    if (seen.has(c.id)) return;
    seen.add(c.id);
    flat.push({ c, depth });
    for (const ch of children(c.id)) walk(ch, depth + 1);
  };
  for (const c of roots) walk(c, 0);
  const paged = usePaged(flat);

  /** Replaces the picked photo, freeing the old preview. */
  const pickPhoto = (next: PickedPhoto | null) => {
    if (photoRef.current) URL.revokeObjectURL(photoRef.current.url);
    photoRef.current = next;
    setPhoto(next);
  };
  useEffect(() => () => { if (photoRef.current) URL.revokeObjectURL(photoRef.current.url); }, []);

  const open = (c?: Cat) => {
    setError(null);
    pickPhoto(null);
    const next: Draft = c
      ? { id: c.id, name: c.name, slug: c.slug, description: c.description ?? "", parent_id: c.parent_id ? String(c.parent_id) : "", image_url: c.image_url ?? "", sort_order: String(c.sort_order ?? 0) }
      : { name: "", slug: "", description: "", parent_id: "", image_url: "", sort_order: String((cats.at(-1)?.sort_order ?? 0) + 1) };
    setInitial(next);
    setDraft(next);
  };
  const close = () => {
    pickPhoto(null);
    setDraft(null);
  };
  const dirty = !!draft && (isDirty(initial, draft) || !!photo);
  const shownPhoto = photo?.url ?? draft?.image_url ?? "";

  const choosePhoto = (file: File | undefined) => {
    if (!file || !draft) return;
    setError(null);
    if (!file.type.startsWith("image/") && !/\.(heic|heif)$/i.test(file.name)) return setError(`${file.name} is not an image file`);
    pickPhoto({ file, url: URL.createObjectURL(file) });
  };

  const save = async () => {
    if (!draft) return;
    setError(null);
    if (draft.name.trim().length < 2) return setError("Name must be at least 2 characters");
    if (draft.slug && !/^[a-z0-9-]+$/.test(draft.slug)) return setError("Slug: lowercase letters, digits and hyphens only");
    setSaving(true);
    try {
      let imageUrl = draft.image_url.trim() || null;
      if (photo) {
        // A tile is at most ~200 px wide, so 800 px is plenty, even on sharp screens.
        const fd = new FormData();
        fd.append("file", await compressImage(photo.file, { maxDim: 800, targetBytes: 400_000 }));
        imageUrl = (await adminApi.upload<{ url: string }>("/categories/images", fd)).url;
      }
      await adminApi.op("manage_category", {
        action: draft.id ? "update" : "create",
        id: draft.id,
        name: draft.name.trim(),
        slug: draft.slug.trim() || undefined,
        description: draft.description.trim() || null,
        parent_id: draft.parent_id ? Number(draft.parent_id) : null,
        image_url: imageUrl,
        sort_order: Number(draft.sort_order) || 0,
      });
      close();
      void list.reload();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setSaving(false);
    }
  };

  const renderRow = (c: Cat, depth: number): ReactNode => (
      <li key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line py-3 last:border-b-0">
        <div className="min-w-0 flex-1" style={{ paddingLeft: depth * 22 }}>
          <div className="flex flex-wrap items-center gap-2">
            {depth > 0 && <span className="text-faint" aria-hidden>└</span>}
            {c.image_url && <img src={c.image_url} alt="" width={28} height={28} loading="lazy" className="size-7 rounded-[4px] border border-line bg-white object-contain" />}
            <strong className={`font-semibold ${c.is_active ? "" : "text-muted"}`}>{c.name}</strong>
            <span className="badge text-ink" style={{ background: c.is_active ? "#DCEBE2" : "#DFE3DF" }}>{c.is_active ? "In the menu" : "Hidden"}</span>
          </div>
          <div className={S}>
            /{c.slug}, order {c.sort_order},{" "}
            <Link to={`/admin/products?category_id=${c.id}`} className="font-semibold text-green underline-offset-4 hover:underline">{c.product_count} published product{c.product_count === 1 ? "" : "s"}</Link>
          </div>
          {c.description && <div className={`${S} mt-0.5 text-ink-soft`}>{c.description}</div>}
        </div>
        {writable && (
          <div className="flex gap-4">
            <button className="min-h-11 font-semibold text-green underline underline-offset-4" onClick={() => open(c)} aria-label={`Edit ${c.name}`}>Edit</button>
            <button className={`min-h-11 font-semibold underline underline-offset-4 ${c.is_active ? "text-red-deep" : "text-green"}`} onClick={() => setToggle(c)}>{c.is_active ? "Hide" : "Show again"}</button>
          </div>
        )}
      </li>
  );

  return (
    <div>
      <PageHeader
        title="Categories"
        description="Shop navigation. Sub-categories are included when customers browse a parent."
        actions={writable && <button className="btn-primary" onClick={() => open()}>New category</button>}
      />
      <ErrorBanner error={list.error} onRetry={list.reload} />
      <section className={CARD}>
        {list.loading && !list.data ? (
          <Spinner />
        ) : cats.length === 0 ? (
          <EmptyState title="No categories yet" action={writable && <button className="btn-primary" onClick={() => open()}>Add the first category</button>} />
        ) : (
          <>
            <div className={ROW}>
              <h2 className={H2}>{cats.length} categor{cats.length === 1 ? "y" : "ies"}</h2>
              <span className={S}>{cats.filter((c) => c.is_active).length} in the store menu</span>
            </div>
            <ul className="-mt-1 flex flex-col">{paged.rows.map(({ c, depth }) => renderRow(c, depth))}</ul>
            {paged.pager}
          </>
        )}
      </section>

      <Modal
        open={!!draft}
        onClose={close}
        title={draft?.id ? "Edit category" : "New category"}
        footer={
          <>
            <button className="btn-secondary" onClick={close}>Cancel</button>
            <button className="btn-primary" disabled={saving || !dirty} onClick={save}>{saving ? "Saving…" : "Save"}</button>
          </>
        }
      >
        {draft && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Name" className="sm:col-span-2">
              {(id) => <input id={id} className="input" maxLength={80} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value, slug: draft.id || draft.slug !== slugify(draft.name) ? draft.slug : slugify(e.target.value) })} />}
            </Field>
            <Field label="URL slug" hint={draft.id ? "Changing it breaks old links." : "Generated from the name."}>
              {(id) => <input id={id} className="input" value={draft.slug} onChange={(e) => setDraft({ ...draft, slug: e.target.value.toLowerCase() })} />}
            </Field>
            <Field label="Parent category">
              {(id) => (
                <select id={id} className="input" value={draft.parent_id} onChange={(e) => setDraft({ ...draft, parent_id: e.target.value })}>
                  <option value="">— Top level —</option>
                  {cats.filter((c) => c.id !== draft.id && c.parent_id !== draft.id).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              )}
            </Field>
            <Field label="Display order">{(id) => <input id={id} className="input" inputMode="numeric" value={draft.sort_order} onChange={(e) => setDraft({ ...draft, sort_order: e.target.value })} />}</Field>
            <Field label="Photo (optional)" className="sm:col-span-2" hint={photo ? "Uploads when you press Save." : "Shown on the home page’s “Shop by category” tile. Without one, the tile shows the category’s best seller."}>
              {(id) => (
                <div className="flex flex-wrap items-center gap-4">
                  <span className="flex h-[104px] w-[80px] shrink-0 items-center justify-center overflow-hidden rounded-[6px] border border-line bg-white">
                    {shownPhoto ? <img src={shownPhoto} alt={`${draft.name || "Category"} photo`} className="h-full w-full object-contain" /> : <span className="px-1 text-center text-[13px] text-muted">No photo</span>}
                  </span>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <label className="btn-secondary cursor-pointer">
                      <input id={id} type="file" accept="image/jpeg,image/png,image/webp,image/avif,.heic,.heif" className="sr-only" onChange={(e) => { choosePhoto(e.target.files?.[0]); e.target.value = ""; }} />
                      {shownPhoto ? "Change photo" : "Choose photo"}
                    </label>
                    {shownPhoto && (
                      <button
                        type="button"
                        className="min-h-11 font-semibold text-red-deep underline underline-offset-4"
                        onClick={() => {
                          if (photo) pickPhoto(null);
                          else setDraft({ ...draft, image_url: "" });
                        }}
                      >
                        {photo ? "Undo" : "Remove photo"}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </Field>
            <Field label="Description (optional)" className="sm:col-span-2">
              {(id) => <textarea id={id} className="input min-h-20" maxLength={2000} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />}
            </Field>
            {error && <p className="font-semibold text-red-text sm:col-span-2" role="alert">{error}</p>}
          </div>
        )}
      </Modal>

      <ConfirmModal
        open={!!toggle}
        onClose={() => setToggle(null)}
        title={toggle?.is_active ? "Hide this category?" : "Show this category again?"}
        confirmLabel={toggle?.is_active ? "Hide category" : "Show category"}
        danger={!!toggle?.is_active}
        busy={busy}
        onConfirm={async () => {
          const r = await run(() => adminApi.op("manage_category", { action: toggle!.is_active ? "deactivate" : "activate", id: toggle!.id }), "Category updated");
          setToggle(null);
          if (r) void list.reload();
        }}
      >
        <p>
          {toggle?.is_active
            ? `“${toggle?.name}” will disappear from the store menu. Its products stay published and searchable.`
            : `“${toggle?.name}” will show in the store menu again.`}
        </p>
      </ConfirmModal>
    </div>
  );
}
