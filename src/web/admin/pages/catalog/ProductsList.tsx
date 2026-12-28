import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { adminApi } from "../../../lib/api";
import { rupees } from "../../../lib/format";
import { Icon } from "../../icons";
import { useSession } from "../../session";
import { ErrorBanner, Modal, Notice, PAGE_SIZE, PageHeader, Pagination, Spinner, useAsync, useToast } from "../../ui";
import { describeError, MEDICINE_CLASS_INFO, type Page, PET_TYPE_LABEL, useDebounced, useRun, useUrlFilters } from "../_ops/common";
import { brandedName, CARD, F, FI, KIND_SHORT, ProductThumb, ROW, S, StatusChip, TabButtons, TABLE, TD, TH, TR, TRH } from "./look";

const FILTER_KEYS = ["status", "q", "category_id", "medicine_class", "pet_type", "stock", "sort"] as const;
type TabValue = "" | "published" | "low" | "draft" | "blocked" | "archived";
const REGULATED = ["otc", "prescription"];
const NEVER = ["unclassified", "restricted"];

interface Row {
  id: number;
  slug: string;
  name: string;
  brand: string | null;
  category_name: string | null;
  pet_type: string;
  status: string;
  medicine_class: string;
  min_price_paise: number;
  in_stock: number;
  primary_image_url: string | null;
  updated_at: string;
  available_qty: number | null;
  variant_count: number;
}

/** Every product (id, status, class) for the tab counts and the "can't be sold" notice. Stops at 1,000. */
async function loadSummary() {
  const out: Row[] = [];
  let capped = false;
  for (let page = 1; page <= 10; page++) {
    const r = await adminApi.op<Page<Row>>("list_products", { status: "any", limit: 100, page });
    out.push(...r.items);
    if (!r.has_more) break;
    if (page === 10) capped = true;
  }
  return { items: out, capped };
}

/** Every product matching the filters (for the tabs the server cannot filter: Low stock, Blocked). Stops at 1,000. */
async function loadMatching(input: Record<string, unknown>): Promise<Page<Row>> {
  const out: Row[] = [];
  for (let page = 1; page <= 10; page++) {
    const r = await adminApi.op<Page<Row>>("list_products", { ...input, page, limit: 100 });
    out.push(...r.items);
    if (!r.has_more) break;
  }
  return { items: out, page: 1, limit: out.length, has_more: false } as Page<Row>;
}

export default function ProductsList() {
  const { can } = useSession();
  const navigate = useNavigate();
  const toast = useToast();
  const { values: f, set, page } = useUrlFilters(FILTER_KEYS);
  const [search, setSearch] = useState(f.q);
  const dq = useDebounced(search, 350);
  useEffect(() => {
    if (dq !== f.q) set({ q: dq });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dq]);
  const tab = (f.status || "") as TabValue;
  const clientTab = tab === "low" || tab === "blocked";
  const extraFilters = (["category_id", "medicine_class", "pet_type", "stock"] as const).filter((k) => f[k]).length + (f.sort ? 1 : 0);
  const [moreOpen, setMoreOpen] = useState(extraFilters > 0);

  const input = {
    status: (clientTab || !tab ? "any" : tab) as string,
    q: f.q || undefined,
    category_id: f.category_id ? Number(f.category_id) : undefined,
    medicine_class: f.medicine_class || undefined,
    pet_type: f.pet_type || undefined,
    in_stock: f.stock === "in" ? true : f.stock === "out" ? false : undefined,
    sort: f.sort || "newest",
    // "Low stock" and "Blocked" have no server filter: fetch every match once, narrow and page it here.
    ...(clientTab ? {} : { page, limit: PAGE_SIZE }),
  };
  const key = JSON.stringify(input);
  const list = useAsync(() => (clientTab ? loadMatching(input) : adminApi.op<Page<Row>>("list_products", input)), [key]);
  const [rev, setRev] = useState(0);
  const summary = useAsync(loadSummary, [rev]);
  const low = useAsync(() => adminApi.op<{ items: any[] }>("get_low_stock", { limit: 500 }), [rev]);
  const settings = useAsync(() => (can("settings:read") ? adminApi.op<any>("get_store_settings", {}).catch(() => null) : Promise.resolve(null)), []);
  const cats = useAsync(() => adminApi.op<any[]>("list_categories", { include_inactive: true }), []);

  // Pack sizes, SKUs, MRP and alert levels are only in the product detail: fetched per row shown (effect below).
  const details = useRef(new Map<number, { stamp: string; data: any }>());
  const [, bump] = useState(0);

  const approved = settings.data ? !!settings.data.compliance?.regulated_sales_approved : null;
  const blockedWhy = (p: Pick<Row, "medicine_class">): "class" | "restricted" | "approval" | null =>
    p.medicine_class === "unclassified" ? "class" : p.medicine_class === "restricted" ? "restricted" : REGULATED.includes(p.medicine_class) && approved === false ? "approval" : null;

  const lowVariants = useMemo(() => (low.data?.items ?? []).filter((v) => v.available <= v.low_stock_threshold), [low.data]);
  const lowIds = useMemo(() => new Set(lowVariants.map((v) => v.product_id as number)), [lowVariants]);

  const all = summary.data?.items ?? [];
  const plus = summary.data?.capped ? "+" : "";
  const blockedAll = all.filter((p) => p.status !== "archived" && blockedWhy(p));
  const count = (fn: (p: Row) => boolean) => (summary.data ? `${all.filter(fn).length}${plus}` : null);
  const tabs: { value: TabValue; label: string; n: string | null }[] = [
    { value: "", label: "All", n: count(() => true) },
    { value: "published", label: "Live", n: count((p) => p.status === "published") },
    { value: "low", label: "Low stock", n: summary.data && low.data ? String(all.filter((p) => lowIds.has(p.id)).length) : null },
    { value: "draft", label: "Draft", n: count((p) => p.status === "draft") },
    { value: "blocked", label: "Blocked", n: summary.data ? String(blockedAll.length) : null },
    { value: "archived", label: "Archived", n: count((p) => p.status === "archived") },
  ];

  const matching = (list.data?.items ?? []).filter((p) => (tab === "low" ? lowIds.has(p.id) : tab === "blocked" ? p.status !== "archived" && !!blockedWhy(p) : true));
  // The server pages the other tabs; Low stock and Blocked are paged here, PAGE_SIZE rows each.
  const clientPages = Math.max(1, Math.ceil(matching.length / PAGE_SIZE));
  const shownPage = clientTab ? Math.min(page, clientPages) : page;
  const rows = clientTab ? matching.slice((shownPage - 1) * PAGE_SIZE, shownPage * PAGE_SIZE) : matching;
  const hasMore = clientTab ? shownPage < clientPages : !!list.data?.has_more;

  const rowsStamp = rows.map((p) => `${p.id}:${p.updated_at}:${p.available_qty}:${p.variant_count}`).join(",");
  useEffect(() => {
    let live = true;
    for (const p of rows) {
      const stamp = `${p.updated_at}:${p.available_qty}:${p.variant_count}`;
      if (details.current.get(p.id)?.stamp === stamp) continue;
      adminApi
        .op<any>("get_product", { id: p.id })
        .then((d) => {
          details.current.set(p.id, { stamp, data: d });
          if (live) bump((n) => n + 1);
        })
        .catch(() => undefined);
    }
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowsStamp]);

  const [selected, setSelected] = useState<Set<number>>(new Set());
  useEffect(() => setSelected(new Set()), [key, shownPage]);
  const [archiveOne, setArchiveOne] = useState<any>(null);
  const [bulk, setBulk] = useState<{ stage: "confirm" | "preview" | "done"; preview?: any; result?: any } | null>(null);
  const { busy, run } = useRun();
  const [bulkError, setBulkError] = useState<string | null>(null);
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const selectedOne = selected.size === 1 ? rows.find((r) => selected.has(r.id)) ?? null : null;
  const writable = can("catalog:write");
  const canDelete = can("catalog:delete");
  const reloadAll = () => {
    void list.reload();
    setRev((n) => n + 1);
  };

  // Publish / unpublish the selection in one go (same rules as the product page's Publish button).
  const selectedRows = rows.filter((r) => selected.has(r.id));
  const canPublish = selectedRows.some((r) => r.status !== "published" && r.status !== "archived");
  const canUnpublish = selectedRows.some((r) => r.status === "published");
  const [statusResult, setStatusResult] = useState<{ action: "publish" | "unpublish"; changed: number; unchanged: number; failed: { id: number; name: string; reason: string }[] } | null>(null);
  const bulkStatus = async (action: "publish" | "unpublish") => {
    const r = await run(() => adminApi.op<NonNullable<typeof statusResult>>("bulk_publish_products", { product_ids: [...selected], action }));
    if (!r) return;
    const n = (k: number) => `${k} product${k === 1 ? "" : "s"}`;
    if (r.failed.length) setStatusResult(r);
    else if (r.changed) toast.success(`${action === "publish" ? "Published" : "Moved to draft"}: ${n(r.changed)}`);
    else toast.success(action === "publish" ? "Already live" : "Already drafts");
    setSelected(new Set());
    reloadAll();
  };

  // Delete for good (owner and admin). Products that are in an order are kept by the server, with the reason.
  type DeleteResult = { deleted: number[]; kept: { id: number; name: string; reason: string }[]; photos_left_on_github: number };
  const [toDelete, setToDelete] = useState<Row[] | null>(null);
  const [deleteResult, setDeleteResult] = useState<DeleteResult | null>(null);
  const deleteSelected = async () => {
    const ids = (toDelete ?? []).map((p) => p.id);
    const r = await run(() => adminApi.op<DeleteResult>("bulk_delete_products", { product_ids: ids }));
    setToDelete(null);
    if (!r) return;
    for (const id of r.deleted) details.current.delete(id);
    if (r.kept.length || r.photos_left_on_github) setDeleteResult(r);
    else toast.success(r.deleted.length === 1 ? "Product deleted" : `Deleted ${r.deleted.length} products`);
    setSelected(new Set());
    reloadAll();
  };

  const duplicate = async (p: Row) => {
    const r = await run(() => adminApi.op<any>("duplicate_product", { product_id: p.id }), "Draft copy created");
    if (r?.id) navigate(`/admin/products/${r.id}`);
  };
  const requestBulk = async () => {
    setBulkError(null);
    try {
      const r = await adminApi.op<any>("bulk_archive_products", { product_ids: [...selected] });
      setBulk({ stage: "preview", preview: r });
    } catch (e) {
      setBulkError(describeError(e));
    }
  };
  const confirmBulk = async () => {
    setBulkError(null);
    try {
      const r = await adminApi.op<any>("bulk_archive_products", { product_ids: [...selected], approval_token: bulk!.preview.approval_token });
      setBulk({ stage: "done", preview: bulk!.preview, result: r });
      toast.success(`Archived ${r.archived ?? selected.size} products`);
      setSelected(new Set());
      reloadAll();
    } catch (e) {
      setBulkError(describeError(e));
    }
  };

  const reasons = new Set(blockedAll.map((p) => blockedWhy(p)));
  const blockedText = [
    reasons.has("class") && reasons.size === 1 ? "They need a medicine classification before checkout will accept them." : null,
    reasons.has("class") && reasons.size > 1 ? "Some need a medicine classification first." : null,
    reasons.has("approval") ? "Medicines stay off sale until you approve regulated sales in Settings." : null,
    reasons.has("restricted") ? "Restricted products can’t be bought online." : null,
  ].filter(Boolean).join(" ");

  return (
    <div>
      <PageHeader
        title="Products"
        actions={
          <>
            {can("catalog:read") && <Link to="/admin/import-export" className="btn-secondary">Import CSV</Link>}
            <a className="btn-secondary" href={adminApi.exportUrl("products")}>Export CSV</a>
            {writable && <Link to="/admin/products/new" className="btn-primary">Add product</Link>}
          </>
        }
      />
      {blockedAll.length > 0 && (
        <div className={`${ROW} mb-5 rounded-2xl bg-peach px-5 py-3.5`}>
          <span>
            <strong className="font-semibold">{blockedAll.length === 1 ? "1 product can’t be sold yet." : `${blockedAll.length} products can’t be sold yet.`}</strong> {blockedText}
          </span>
          <button type="button" className="btn-secondary" onClick={() => set({ status: "blocked" })}>Show them</button>
        </div>
      )}

      <section className={CARD}>
        <div className={ROW}>
          <TabButtons label="Product status" tabs={tabs} value={tab} onChange={(v) => set({ status: v })} />
          <div className="flex min-w-0 flex-[1_1_240px] flex-wrap items-center justify-end gap-2.5">
            <label className={`${F} min-w-[200px] flex-1 sm:max-w-[360px]`}>
              <input className={FI} type="search" aria-label="Search products" placeholder="Search by name or SKU" value={search} onChange={(e) => setSearch(e.target.value)} />
            </label>
            <button type="button" className="btn-secondary" aria-expanded={moreOpen} aria-controls="product-filters" onClick={() => setMoreOpen((x) => !x)}>
              <Icon name="filter" size={18} />
              More filters{extraFilters ? ` (${extraFilters})` : ""}
            </button>
          </div>
        </div>

        {moreOpen && (
          <div id="product-filters" className="grid grid-cols-[repeat(auto-fit,minmax(min(170px,100%),1fr))] items-end gap-3.5 rounded-[14px] bg-mist px-[18px] py-4">
            <label className={F}>
              Category
              <select className={FI} value={f.category_id} onChange={(e) => set({ category_id: e.target.value })}>
                <option value="">All categories</option>
                {(cats.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}{c.is_active ? "" : " (inactive)"}</option>)}
              </select>
            </label>
            <label className={F}>
              Pet
              <select className={FI} value={f.pet_type} onChange={(e) => set({ pet_type: e.target.value })}>
                <option value="">Any pet</option>
                {Object.entries(PET_TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            <label className={F}>
              Type
              <select className={FI} value={f.medicine_class} onChange={(e) => set({ medicine_class: e.target.value })}>
                <option value="">Any</option>
                {Object.keys(MEDICINE_CLASS_INFO).map((k) => <option key={k} value={k}>{KIND_SHORT[k] ?? k}</option>)}
              </select>
            </label>
            <label className={F}>
              Availability
              <select className={FI} value={f.stock} onChange={(e) => set({ stock: e.target.value })}>
                <option value="">Any</option>
                <option value="in">In stock</option>
                <option value="out">Out of stock</option>
              </select>
            </label>
            <label className={F}>
              Sort
              <select className={FI} value={f.sort || "newest"} onChange={(e) => set({ sort: e.target.value === "newest" ? "" : e.target.value })}>
                <option value="newest">Newest</option>
                <option value="name">Name</option>
                <option value="price_asc">Price: low to high</option>
                <option value="price_desc">Price: high to low</option>
              </select>
            </label>
            {extraFilters > 0 && (
              <button type="button" className="btn-ghost justify-self-start" onClick={() => set({ category_id: "", medicine_class: "", pet_type: "", stock: "", sort: "" })}>
                Clear filters
              </button>
            )}
          </div>
        )}

        {writable && selected.size > 0 && (
          <div className={`${ROW} rounded-[14px] bg-green-soft px-[18px] py-3`} role="region" aria-label="Selected products">
            <strong className="font-semibold">{selectedOne ? brandedName(selectedOne.name, selectedOne.brand) : `${selected.size} selected`}</strong>
            <div className="flex flex-wrap gap-2.5">
              <button type="button" className="btn-secondary" onClick={() => setSelected(new Set())}>Clear</button>
              {canPublish && (
                <button type="button" className="btn-primary" disabled={busy} onClick={() => bulkStatus("publish")}>{selectedOne ? "Publish" : "Publish selected"}</button>
              )}
              {canUnpublish && (
                <button type="button" className="btn-secondary" disabled={busy} onClick={() => bulkStatus("unpublish")}>{selectedOne ? "Unpublish" : "Unpublish selected"}</button>
              )}
              {selectedOne && (
                <button type="button" className="btn-secondary" disabled={busy} onClick={() => duplicate(selectedOne)}>Duplicate</button>
              )}
              {selectedOne ? (
                selectedOne.status !== "archived" && <button type="button" className="btn-danger" onClick={() => setArchiveOne(selectedOne)}>Archive</button>
              ) : (
                <button type="button" className="btn-danger" onClick={() => { setBulkError(null); setBulk({ stage: "confirm" }); }}>Archive selected</button>
              )}
              {canDelete && (
                <button type="button" className="min-h-11 px-1 font-semibold text-red-deep underline underline-offset-4" disabled={busy} onClick={() => setToDelete(selectedRows)}>
                  {selectedOne ? "Delete" : "Delete selected"}
                </button>
              )}
            </div>
          </div>
        )}

        <ErrorBanner error={list.error} onRetry={list.reload} />
        {list.loading && !list.data ? (
          <Spinner />
        ) : rows.length === 0 ? (
          <div className="py-5 text-center">
            No products match.{writable && !f.q && !tab && <> <Link to="/admin/products/new" className="font-semibold text-green">Add a product</Link></>}
          </div>
        ) : (
          <div className="relative overflow-x-auto">
            <table className={`${TABLE} min-w-[820px]`}>
              <thead>
                <tr>
                  {writable && (
                    <th scope="col" className={`${TH} w-11 pl-2`}>
                      <input type="checkbox" className="h-5 w-5" aria-label="Select all on this page" checked={allSelected} onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} />
                    </th>
                  )}
                  <th scope="col" className={TH} style={{ width: "36%" }}>Product</th>
                  <th scope="col" className={TH} style={{ width: "12%" }}>Price</th>
                  <th scope="col" className={TH} style={{ width: "22%" }}>Stock</th>
                  <th scope="col" className={TH} style={{ width: "17%" }}>Type</th>
                  <th scope="col" className={TH} style={{ width: "13%" }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <ProductRow
                    key={p.id}
                    p={p}
                    detail={details.current.get(p.id)?.data}
                    lowVariants={lowVariants.filter((v) => v.product_id === p.id)}
                    blocked={!!blockedWhy(p)}
                    writable={writable}
                    selected={selected.has(p.id)}
                    onSelect={(on) =>
                      setSelected((s) => {
                        const n = new Set(s);
                        if (on) n.add(p.id);
                        else n.delete(p.id);
                        return n;
                      })
                    }
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pagination page={shownPage} hasMore={hasMore} pages={clientTab ? clientPages : undefined} onPage={(n) => set({ page: n })} />
      </section>

      <Modal
        open={!!archiveOne}
        onClose={() => setArchiveOne(null)}
        title="Archive product?"
        footer={
          <>
            <button className="btn-secondary" onClick={() => setArchiveOne(null)} disabled={busy}>Cancel</button>
            <button
              className="btn-danger"
              disabled={busy}
              onClick={async () => {
                const r = await run(() => adminApi.op("archive_product", { product_id: archiveOne.id, action: "archive" }), "Product archived");
                setArchiveOne(null);
                if (r) {
                  setSelected(new Set());
                  reloadAll();
                }
              }}
            >
              Archive
            </button>
          </>
        }
      >
        <p>
          <strong>{archiveOne?.name}</strong> will be hidden from the store. Past orders keep their snapshot. You can unarchive it later.
        </p>
      </Modal>

      <Modal
        open={!!toDelete}
        onClose={() => setToDelete(null)}
        title={toDelete?.length === 1 ? "Delete product?" : `Delete ${toDelete?.length ?? 0} products?`}
        footer={
          <>
            <button className="btn-secondary" onClick={() => setToDelete(null)} disabled={busy}>Cancel</button>
            <button className="btn-danger" disabled={busy} onClick={deleteSelected}>
              {busy ? "Deleting…" : toDelete?.length === 1 ? "Delete permanently" : `Delete ${toDelete?.length ?? 0} products permanently`}
            </button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          {toDelete?.length === 1 ? (
            <p>
              <strong>{toDelete[0].name}</strong> will be deleted for good, with its photos, stock and stock history. This can’t be undone.
            </p>
          ) : (
            <>
              <p>These products will be deleted for good, with their photos, stock and stock history. This can’t be undone.</p>
              <ul className="max-h-60 list-disc space-y-0.5 overflow-y-auto pl-5">
                {(toDelete ?? []).map((p) => <li key={p.id}>{p.name}</li>)}
              </ul>
            </>
          )}
          <p className={S}>A product that is already in an order can’t be deleted, because orders and invoices need it: it is kept, and you can archive it instead. To only hide a product from the store, use Archive.</p>
        </div>
      </Modal>

      <Modal
        open={!!deleteResult}
        onClose={() => setDeleteResult(null)}
        title="Delete products"
        footer={<button className="btn-primary" onClick={() => setDeleteResult(null)}>Done</button>}
      >
        {deleteResult && (
          <div className="flex flex-col gap-3">
            {deleteResult.deleted.length > 0 && (
              <Notice tone="success">Deleted {deleteResult.deleted.length} product{deleteResult.deleted.length === 1 ? "" : "s"}.</Notice>
            )}
            {deleteResult.kept.length > 0 && (
              <>
                <p>
                  {deleteResult.kept.length} product{deleteResult.kept.length === 1 ? " was" : "s were"} not deleted:
                </p>
                <ul className="max-h-60 list-disc space-y-1 overflow-y-auto pl-5">
                  {deleteResult.kept.map((x) => (
                    <li key={x.id}>
                      <Link to={`/admin/products/${x.id}`} className="font-semibold underline">{x.name}</Link> <span className={S}>{x.reason}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {deleteResult.photos_left_on_github > 0 && (
              <p className={S}>
                {deleteResult.photos_left_on_github} photo file{deleteResult.photos_left_on_github === 1 ? "" : "s"} could not be removed from the GitHub images repository. Nothing in the store uses {deleteResult.photos_left_on_github === 1 ? "it" : "them"} any more.
              </p>
            )}
          </div>
        )}
      </Modal>

      <Modal
        open={!!statusResult}
        onClose={() => setStatusResult(null)}
        title={statusResult?.action === "unpublish" ? "Unpublish selected" : "Publish selected"}
        footer={<button className="btn-primary" onClick={() => setStatusResult(null)}>Done</button>}
      >
        {statusResult && (
          <div className="flex flex-col gap-3">
            {statusResult.changed > 0 && (
              <Notice tone="success">
                {statusResult.action === "publish" ? "Published" : "Moved to draft"}: {statusResult.changed} product{statusResult.changed === 1 ? "" : "s"}.
              </Notice>
            )}
            <p>
              {statusResult.failed.length} product{statusResult.failed.length === 1 ? "" : "s"} could not be {statusResult.action === "publish" ? "published" : "unpublished"}:
            </p>
            <ul className="max-h-60 list-disc space-y-1 overflow-y-auto pl-5">
              {statusResult.failed.map((x) => (
                <li key={x.id}>
                  <Link to={`/admin/products/${x.id}`} className="font-semibold underline">{x.name}</Link> <span className={S}>{x.reason}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Modal>

      <Modal
        open={!!bulk}
        onClose={() => setBulk(null)}
        title={bulk?.stage === "done" ? "Archived" : "Archive selected products"}
        footer={
          bulk?.stage === "confirm" ? (
            <>
              <button className="btn-secondary" onClick={() => setBulk(null)}>Cancel</button>
              <button className="btn-primary" onClick={requestBulk}>Review</button>
            </>
          ) : bulk?.stage === "preview" ? (
            <>
              <button className="btn-secondary" onClick={() => setBulk(null)}>Cancel</button>
              <button className="btn-danger" onClick={confirmBulk}>Archive {bulk.preview?.preview?.length ?? selected.size} products</button>
            </>
          ) : (
            <button className="btn-primary" onClick={() => setBulk(null)}>Done</button>
          )
        }
      >
        {bulk?.stage === "confirm" && <p>Archive {selected.size} products? This is a bulk destructive action, so an approval request is created and recorded in the audit log.</p>}
        {bulk?.stage === "preview" && (
          <div className="flex flex-col gap-3">
            <p>These products will be hidden from the store:</p>
            <ul className="max-h-60 list-disc space-y-0.5 overflow-y-auto pl-5">
              {(bulk.preview?.preview ?? []).map((p: any) => (
                <li key={p.id}>
                  {p.name} <span className={S}>({p.status})</span>
                </li>
              ))}
            </ul>
            <p className={S}>Approval request #{bulk.preview?.approval_id}. Confirming here counts as your approval.</p>
          </div>
        )}
        {bulk?.stage === "done" && <Notice tone="success">Archived {bulk.result?.archived ?? 0} products.</Notice>}
        {bulkError && (
          <p className="mt-2 font-semibold text-red-text" role="alert">
            {bulkError} {/approv/i.test(bulkError) && <Link to="/admin/approvals" className="underline">Open Approvals</Link>}
          </p>
        )}
      </Modal>
    </div>
  );
}

function ProductRow({
  p, detail, lowVariants, blocked, writable, selected, onSelect,
}: {
  p: Row; detail: any; lowVariants: any[]; blocked: boolean; writable: boolean; selected: boolean; onSelect: (on: boolean) => void;
}) {
  const variants = ((detail?.variants ?? []) as any[]).filter((v) => v.is_active);
  const cheapest = variants.length ? variants.reduce((a, b) => (b.price_paise < a.price_paise ? b : a)) : null;
  const one = variants.length === 1 ? variants[0] : null;
  const sizesText = !detail
    ? `${p.variant_count} pack size${p.variant_count === 1 ? "" : "s"}`
    : one
      ? `${one.title}, ${one.sku}`
      : variants.length
        ? variants.slice(0, 3).map((v) => v.title).join(", ") + (variants.length > 3 ? ` and ${variants.length - 3} more` : "")
        : "No active pack sizes";
  const pricesDiffer = variants.length > 1 && variants.some((v) => v.price_paise !== variants[0].price_paise);
  const available = Number(p.available_qty ?? 0);
  const out = !p.in_stock || available <= 0;
  const isLow = out || lowVariants.length > 0 || variants.some((v) => v.available <= v.low_stock_threshold);
  const reserved = variants.reduce((s, v) => s + (v.stock_reserved ?? 0), 0);
  const lowCount = variants.filter((v) => v.available <= v.low_stock_threshold).length;
  const name = brandedName(p.name, p.brand);

  return (
    <tr className={`${TR} ${selected ? "[&>*]:bg-green-soft" : ""}`}>
      {writable && (
        <td className={`${TD} pl-2`}>
          <input type="checkbox" className="h-5 w-5" aria-label={`Select ${p.name}`} checked={selected} onChange={(e) => onSelect(e.target.checked)} />
        </td>
      )}
      <th scope="row" className={TRH}>
        <Link to={`/admin/products/${p.id}`} className="flex items-center gap-3.5 text-ink no-underline hover:[&_.nm]:underline">
          <ProductThumb id={p.id} name={p.name} brand={p.brand} category={p.category_name} pet={p.pet_type} size={cheapest?.title ?? null} photo={p.primary_image_url} />
          <span className="min-w-0">
            <span className="nm underline-offset-4">{name}</span>
            <span className={`${S} block font-normal`}>{sizesText}</span>
          </span>
        </Link>
      </th>
      <td className={TD}>
        {pricesDiffer ? <span className={S}>from </span> : null}
        {rupees(cheapest?.price_paise ?? p.min_price_paise)}
        {cheapest && cheapest.mrp_paise > cheapest.price_paise && (
          <div className={S}>
            <s>{rupees(cheapest.mrp_paise)}</s>
            <span className="sr-only"> MRP</span>
          </div>
        )}
      </td>
      <td className={TD}>
        <strong className={`font-semibold ${isLow ? "text-red-deep" : "text-ink"}`}>{out ? "Out of stock" : `${available} available`}</strong>
        {detail && (
          <div className={S}>
            {one ? `${one.stock_reserved ?? 0} reserved, alert at ${one.low_stock_threshold}` : `${reserved} reserved${lowCount ? `, ${lowCount} size${lowCount === 1 ? "" : "s"} low` : ""}`}
          </div>
        )}
      </td>
      <td className={TD}>{KIND_SHORT[p.medicine_class] ?? p.medicine_class}</td>
      <td className={TD}>
        <StatusChip status={p.status} blocked={blocked} />
      </td>
    </tr>
  );
}
