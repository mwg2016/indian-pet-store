import { type FormEvent, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router";
import { adminApi } from "../../../lib/api";
import { rupees } from "../../../lib/format";
import { useSession } from "../../session";
import { Field, Modal, PageHeader, Pagination, Spinner, useAsync, useToast } from "../../ui";
import { Chip, ConfirmModal, OpError, PhoneInput, TagInput, useDebounced, useOp } from "../_crm/kit";
import { cleanSegment, isEmptySegment, type Segment, SegmentEditor, segmentSummary, useSegmentLookups } from "../_crm/SegmentEditor";
import { isDirty } from "../_ops/common";
import { Card, maskPhone, PillTabs, shortDate, T } from "./look";

interface CustomerRow {
  id: number;
  name: string;
  phone_e164: string;
  email: string | null;
  city: string | null;
  pincode: string | null;
  order_count: number;
  total_spent_paise: number;
  last_order_at: string | null;
  created_at: string;
  tags: string[];
}
interface SavedSegment { id: number; name: string; filter: Segment }
interface Preview { matching: number; marketing_opted_in: number; suppressed: number }
type Sort = "recent" | "name" | "top_spend" | "last_order";
type GroupKey = "all" | "dog" | "cat" | "repeat" | "offers";

/** The design's customer groups, as segment filters the API understands. */
const GROUPS: { value: GroupKey; label: string; seg: Segment }[] = [
  { value: "all", label: "All", seg: {} },
  { value: "dog", label: "Dog owners", seg: { pet_species: ["dog"] } },
  { value: "cat", label: "Cat owners", seg: { pet_species: ["cat"] } },
  { value: "repeat", label: "Repeat buyers", seg: { min_order_count: 2 } },
  { value: "offers", label: "Opted in to offers", seg: { consent: "marketing" } },
];
const PAGE_SIZE = 25;

export default function CustomersList() {
  const { can } = useSession();
  const navigate = useNavigate();
  const lookups = useSegmentLookups();
  const [q, setQ] = useState("");
  const dq = useDebounced(q.trim(), 350);
  const [sort, setSort] = useState<Sort>("recent");
  const [group, setGroup] = useState<GroupKey>("all");
  const [page, setPage] = useState(1);
  const [showFilters, setShowFilters] = useState(false);
  const [draft, setDraft] = useState<Segment>({});
  const [applied, setApplied] = useState<Segment>({});
  const [segmentId, setSegmentId] = useState<number | "">("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [saveOpen, setSaveOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  useEffect(() => setPage(1), [dq, sort, applied, group]);

  const appliedClean = useMemo(() => cleanSegment(applied), [applied]);
  const effective = useMemo(() => cleanSegment({ ...appliedClean, ...GROUPS.find((g) => g.value === group)!.seg }), [appliedClean, group]);
  const listInput = { q: dq || undefined, sort, segment: isEmptySegment(effective) ? undefined : effective };
  const listKey = JSON.stringify(listInput);
  const list = useAsync(() => adminApi.op<{ items: CustomerRow[]; has_more: boolean }>("list_customers", { ...listInput, page, limit: PAGE_SIZE }), [listKey, page]);

  // "Offers" column: the same list restricted to marketing consent. Its rank never exceeds a row's rank in the full list,
  // so the first page×25 consenting customers cover every row shown so far.
  const offers = useAsync(async () => {
    if (group === "offers") return null;
    const ids = new Set<number>();
    for (let p = 1; p <= Math.ceil((page * PAGE_SIZE) / 100); p++) {
      const r = await adminApi.op<{ items: CustomerRow[]; has_more: boolean }>("list_customers", { ...listInput, segment: cleanSegment({ ...effective, consent: "marketing" }), page: p, limit: 100 });
      r.items.forEach((c) => ids.add(c.id));
      if (!r.has_more) break;
    }
    return ids;
  }, [listKey, page]);

  // Group counts come from the segment counter (one count per group, on top of any filters in use).
  const counts = useAsync(async () => {
    const [all, dog, cat, repeat] = await Promise.all(
      (["all", "dog", "cat", "repeat"] as const).map((k) => adminApi.op<Preview>("preview_segment", cleanSegment({ ...appliedClean, ...GROUPS.find((g) => g.value === k)!.seg }))),
    );
    return { all: all.matching, dog: dog.matching, cat: cat.matching, repeat: repeat.matching, offers: all.marketing_opted_in } as Record<GroupKey, number>;
  }, [JSON.stringify(appliedClean)]);

  const segments = useAsync(() => adminApi.op<SavedSegment[]>("list_segments", {}), []);
  const previewOp = useOp();

  const rows = list.data?.items ?? [];

  const chips = segmentSummary(appliedClean, lookups);
  const selectedSegment = segments.data?.find((s) => s.id === segmentId) ?? null;

  const applyFilters = (seg: Segment) => {
    setApplied(cleanSegment(seg));
    setPreview(null);
  };
  // A click anywhere on a row opens the customer's page, unless it was on a link or button, or text was being selected.
  const openRow = (e: React.MouseEvent, id: number) => {
    if ((e.target as Element).closest("a, button") || window.getSelection()?.toString()) return;
    if (e.ctrlKey || e.metaKey || e.shiftKey) window.open(`/admin/customers/${id}`, "_blank", "noopener");
    else navigate(`/admin/customers/${id}`);
  };

  return (
    <div>
      <PageHeader
        title="Customers"
        actions={
          <>
            {can("customers:write") && <Link className="btn-secondary" to="/admin/import-export">Import CSV</Link>}
            <a className="btn-secondary" href={adminApi.exportUrl("customers")} download>Export CSV</a>
          </>
        }
      />

      <div className="flex flex-col gap-5">
        {can("customers:write") && (
          <QuickAdd
            onAdded={() => {
              list.reload();
              counts.reload();
            }}
            onMore={() => setCreateOpen(true)}
          />
        )}

        <Card>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
            <PillTabs<GroupKey> label="Customer groups" value={group} onChange={setGroup} items={GROUPS.map((g) => ({ value: g.value, label: g.label, count: counts.data?.[g.value] ?? null }))} />
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <label className="sr-only" htmlFor="cust-q">Search customers</label>
            <input id="cust-q" className="input min-w-0 flex-[1_1_240px]" type="search" placeholder="Search by name, mobile or email" value={q} onChange={(e) => setQ(e.target.value)} />
            <button className="btn-secondary" aria-expanded={showFilters} aria-controls="cust-filters" onClick={() => setShowFilters((x) => !x)}>
              {showFilters ? "Hide filters" : "Sort and filters"}{chips.length ? ` (${chips.length})` : ""}
            </button>
          </div>

          {showFilters && (
            <div id="cust-filters" className="flex flex-col gap-4 rounded-[14px] bg-mist px-[18px] py-4">
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-3.5">
                <div>
                  <label className="label" htmlFor="cust-sort">Sort</label>
                  <select id="cust-sort" className="input" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
                    <option value="recent">Newest first</option>
                    <option value="last_order">Recent order</option>
                    <option value="top_spend">Top spend</option>
                    <option value="name">Name A–Z</option>
                  </select>
                </div>
                <div>
                  <label className="label" htmlFor="cust-seg">Saved segment</label>
                  <select
                    id="cust-seg"
                    className="input"
                    value={segmentId}
                    onChange={(e) => {
                      const id = e.target.value ? Number(e.target.value) : "";
                      setSegmentId(id);
                      const seg = segments.data?.find((s) => s.id === id);
                      setDraft(seg ? seg.filter : {});
                      applyFilters(seg ? seg.filter : {});
                    }}
                  >
                    <option value="">All customers</option>
                    {segments.data?.map((s) => <option key={s.id} value={s.id}>Segment: {s.name}</option>)}
                  </select>
                </div>
              </div>
              <SegmentEditor value={draft} onChange={setDraft} groups={lookups.groups} categories={lookups.categories} />
              <div className="flex flex-wrap gap-2.5">
                <button className="btn-primary" onClick={() => applyFilters(draft)}>Apply filters</button>
                <button className="btn-secondary" onClick={() => { setDraft({}); setSegmentId(""); applyFilters({}); }}>Reset</button>
                {can("segments:write") && !isEmptySegment(draft) && (
                  <button className="btn-secondary" onClick={() => setSaveOpen(true)}>{selectedSegment ? "Update segment…" : "Save as segment…"}</button>
                )}
                {can("segments:write") && selectedSegment && (
                  <button className="btn-ghost text-red-deep" onClick={() => setDeleteOpen(true)}>Delete segment</button>
                )}
              </div>
            </div>
          )}

          {chips.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              {chips.map((c) => <Chip key={c} tone="brand">{c}</Chip>)}
              <button
                className="min-h-11 px-1 text-[15px] font-semibold text-ink underline underline-offset-4"
                onClick={() => {
                  setDraft({});
                  setSegmentId("");
                  applyFilters({});
                }}
              >
                Clear
              </button>
              <button className="min-h-11 px-1 text-[15px] font-semibold text-green underline underline-offset-4" disabled={previewOp.busy} onClick={async () => setPreview((await previewOp.run(() => adminApi.op<Preview>("preview_segment", appliedClean))) ?? null)}>
                {previewOp.busy ? "Counting…" : "Count audience"}
              </button>
              {preview && (
                <span className="text-[15px] text-muted">
                  <strong className="text-ink">{preview.matching}</strong> match, <strong className="text-ink">{preview.marketing_opted_in}</strong> can receive offers, {preview.suppressed} without marketing consent
                </span>
              )}
            </div>
          )}

          <OpError error={list.error} onRetry={list.reload} />
          {list.loading && !list.data ? (
            <Spinner />
          ) : rows.length === 0 ? (
            <div className="py-5 text-center">{dq || chips.length || group !== "all" ? "No customers match. Try another group or search." : "No customers yet."}</div>
          ) : (
            <div className="overflow-x-auto">
              <table className={`${T.table} min-w-[520px]`}>
                <thead>
                  <tr>
                    <th scope="col" className={`${T.th} pl-3`} style={{ width: "34%" }}>Customer</th>
                    <th scope="col" className={T.th} style={{ width: "14%" }}>Orders</th>
                    <th scope="col" className={T.th} style={{ width: "18%" }}>Spent</th>
                    <th scope="col" className={T.th} style={{ width: "16%" }}>Last order</th>
                    <th scope="col" className={T.th} style={{ width: "18%" }}>Offers</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const bg = "bg-white group-hover:bg-mist";
                    const opted = group === "offers" ? true : offers.data ? offers.data.has(r.id) : null;
                    return (
                      <tr key={r.id} className="group cursor-pointer" onClick={(e) => openRow(e, r.id)}>
                        <th scope="row" className={`${T.rowTh} ${bg} pl-3`}>
                          <Link to={`/admin/customers/${r.id}`} className="inline-flex min-h-11 flex-col justify-center text-left font-semibold text-green no-underline">
                            <span className="underline underline-offset-4">{r.name}</span>
                            <span className="block text-[15px] font-normal whitespace-nowrap text-muted">{maskPhone(r.phone_e164)}</span>
                          </Link>
                        </th>
                        <td className={`${T.td} ${bg}`}>{r.order_count}</td>
                        <td className={`${T.td} ${bg} whitespace-nowrap`}>{rupees(r.total_spent_paise)}</td>
                        <td className={`${T.td} ${bg} whitespace-nowrap`}>{shortDate(r.last_order_at)}</td>
                        <td className={`${T.td} ${bg}`}>{opted == null ? "—" : opted ? "Opted in" : "Not opted in"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <Pagination page={page} hasMore={!!list.data?.has_more} onPage={setPage} />
        </Card>
      </div>

      <CreateCustomerModal open={createOpen} onClose={() => setCreateOpen(false)} onCreated={(id) => navigate(`/admin/customers/${id}`)} />

      <SaveSegmentModal
        open={saveOpen}
        onClose={() => setSaveOpen(false)}
        existing={selectedSegment}
        filter={cleanSegment(draft)}
        onSaved={(rows, name) => {
          segments.setData(rows);
          const s = rows.find((r) => r.name.toLowerCase() === name.toLowerCase());
          if (s) setSegmentId(s.id);
          applyFilters(draft);
        }}
      />

      <DeleteSegment
        open={deleteOpen}
        segment={selectedSegment}
        onClose={() => setDeleteOpen(false)}
        onDeleted={(rows) => {
          segments.setData(rows);
          setSegmentId("");
        }}
      />
    </div>
  );
}

/** The design's "Quick add" form. Looks the number up first, so nobody is added twice. */
function QuickAdd({ onAdded, onMore }: { onAdded: (id: number) => void; onMore: () => void }) {
  const toast = useToast();
  const op = useOp();
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [dupe, setDupe] = useState<{ id: number; name: string } | null>(null);
  const digits = phone.replace(/\D/g, "").slice(-10);
  const dd = useDebounced(digits, 300);

  useEffect(() => {
    let live = true;
    setDupe(null);
    if (!/^[6-9]\d{9}$/.test(dd)) return;
    adminApi
      .op<{ items: CustomerRow[] }>("list_customers", { q: dd, limit: 1 })
      .then((r) => live && setDupe(r.items[0] ? { id: r.items[0].id, name: r.items[0].name } : null))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [dd]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = await op.run(() => adminApi.op<{ existing: boolean; customer: { id: number; name: string } }>("create_customer", { name: name.trim(), phone: digits }), undefined, { toastError: false });
    if (!r) return;
    if (r.existing) {
      setDupe({ id: r.customer.id, name: r.customer.name });
      return;
    }
    toast.success(`${r.customer.name} added`);
    setPhone("");
    setName("");
    onAdded(r.customer.id);
  };

  return (
    <Card>
      <form className="flex flex-wrap items-end gap-3" onSubmit={submit}>
        <strong className="flex-[1_1_200px] self-center text-[17px] leading-[1.3] font-semibold">Quick add</strong>
        <div className="flex min-w-0 flex-[1_1_200px] flex-col gap-[5px]">
          <label htmlFor="qa-phone" className="text-[15px] font-semibold">Mobile number</label>
          <input id="qa-phone" className="input" inputMode="numeric" autoComplete="off" placeholder="10 digits" maxLength={16} value={phone} onChange={(e) => setPhone(e.target.value.replace(/[^\d+\s-]/g, ""))} />
        </div>
        <div className="flex min-w-0 flex-[1_1_200px] flex-col gap-[5px]">
          <label htmlFor="qa-name" className="text-[15px] font-semibold">Name</label>
          <input id="qa-name" className="input" autoComplete="off" placeholder="Full name" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <button className="btn-primary" disabled={op.busy || !!dupe}>{op.busy ? "Adding…" : "Add customer"}</button>
      </form>
      <OpError error={op.error} />
      {dupe && (
        <div role="status">
          <strong className="font-semibold">{dupe.name}</strong> already has this number, so new orders will go on their record.{" "}
          <Link to={`/admin/customers/${dupe.id}`} className="font-semibold underline underline-offset-4">Open their record</Link>
        </div>
      )}
      <button type="button" className="self-start text-[15px] font-semibold underline underline-offset-4" onClick={onMore}>
        Add with email, tags or notes
      </button>
    </Card>
  );
}

const EMPTY_NEW_CUSTOMER = { name: "", phone: "", email: "", tags: [] as string[], notes: "" };

function CreateCustomerModal({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: number) => void }) {
  const toast = useToast();
  const op = useOp();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [notes, setNotes] = useState("");
  const [existing, setExisting] = useState<{ id: number; name: string } | null>(null);

  useEffect(() => {
    if (open) {
      setName(""); setPhone(""); setEmail(""); setTags([]); setNotes(""); setExisting(null); op.setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const dirty = isDirty(EMPTY_NEW_CUSTOMER, { name, phone, email, tags, notes });

  const submit = async () => {
    const r = await op.run(
      () => adminApi.op<{ existing: boolean; customer: { id: number; name: string } }>("create_customer", { name: name.trim(), phone: phone.trim(), email: email.trim() || null, notes: notes.trim() || null, tags: tags.length ? tags : undefined }),
      undefined,
      { toastError: false },
    );
    if (!r) return;
    if (r.existing) {
      setExisting({ id: r.customer.id, name: r.customer.name });
      return;
    }
    toast.success("Customer added");
    onClose();
    onCreated(r.customer.id);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Add customer"
      footer={
        <>
          <button className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" form="create-customer" disabled={op.busy || !dirty}>{op.busy ? "Saving…" : "Add customer"}</button>
        </>
      }
    >
      <form
        id="create-customer"
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p className="text-muted">We search by mobile number first, so the same person is never added twice.</p>
        <OpError error={op.error} />
        {existing && (
          <div className="rounded-[14px] bg-lilac-soft px-4 py-3 text-ink">
            <p className="font-semibold">Existing customer found</p>
            <p>This number already belongs to <strong>{existing.name}</strong>. No duplicate was created.</p>
            <Link to={`/admin/customers/${existing.id}`} className="mt-1 inline-block font-semibold underline" onClick={onClose}>Open customer #{existing.id}</Link>
          </div>
        )}
        <Field label="Name">{(id) => <input id={id} className="input" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label="Mobile number" hint="Indian mobile; any format is fine">{(id) => <PhoneInput id={id} required value={phone} onChange={(v) => { setPhone(v); setExisting(null); }} />}</Field>
        <Field label="Email (optional)">{(id) => <input id={id} type="email" className="input" value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
        <Field label="Tags (optional)">{(id) => <TagInput id={id} value={tags} onChange={setTags} placeholder="e.g. vip, walk-in" />}</Field>
        <Field label="Notes (optional)">{(id) => <textarea id={id} className="input" rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
        <p className="text-[15px] text-muted">Adding a customer does not opt them in to WhatsApp messages. Consent comes from the customer at checkout, from their preference link, or when they message START.</p>
      </form>
    </Modal>
  );
}

function SaveSegmentModal({ open, onClose, existing, filter, onSaved }: { open: boolean; onClose: () => void; existing: SavedSegment | null; filter: Segment; onSaved: (rows: SavedSegment[], name: string) => void }) {
  const op = useOp();
  const [name, setName] = useState("");
  const [asNew, setAsNew] = useState(false);
  const [initial, setInitial] = useState<{ name: string; asNew: boolean; filter: Segment } | null>(null);
  useEffect(() => {
    if (open) {
      setName(existing?.name ?? "");
      setAsNew(!existing);
      // Updating a saved segment: its stored name and filters. A new one: no name yet, with the filters on screen.
      setInitial({ name: existing?.name ?? "", asNew: !existing, filter: existing ? cleanSegment(existing.filter) : filter });
      op.setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, existing]);
  const dirty = isDirty(initial, { name, asNew, filter });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={existing && !asNew ? `Update segment "${existing.name}"` : "Save segment"}
      footer={
        <>
          <button className="btn-secondary" onClick={onClose}>Cancel</button>
          <button
            className="btn-primary"
            disabled={op.busy || name.trim().length < 2 || !dirty}
            onClick={async () => {
              const rows = await op.run(() => adminApi.op<SavedSegment[]>("save_segment", { id: existing && !asNew ? existing.id : undefined, name: name.trim(), filter }), "Segment saved", { toastError: false });
              if (rows) {
                onSaved(rows, name.trim());
                onClose();
              }
            }}
          >
            Save
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <OpError error={op.error} />
        <Field label="Segment name">{(id) => <input id={id} className="input" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Dog owners in South Delhi" />}</Field>
        {existing && (
          <label className="flex min-h-11 items-center gap-2.5">
            <input type="checkbox" checked={asNew} onChange={(e) => setAsNew(e.target.checked)} /> Save as a new segment instead
          </label>
        )}
        <p className="text-[15px] text-muted">Segments are saved filters. Campaigns re-evaluate them (and marketing consent) when they run.</p>
      </div>
    </Modal>
  );
}

function DeleteSegment({ open, segment, onClose, onDeleted }: { open: boolean; segment: SavedSegment | null; onClose: () => void; onDeleted: (rows: SavedSegment[]) => void }) {
  const op = useOp();
  return (
    <ConfirmModal
      open={open && !!segment}
      onClose={onClose}
      title="Delete saved segment?"
      tone="danger"
      confirmLabel="Delete"
      busy={op.busy}
      onConfirm={async () => {
        if (!segment) return;
        const rows = await op.run(() => adminApi.op<SavedSegment[]>("save_segment", { id: segment.id, name: segment.name, filter: segment.filter, delete: true }), "Segment deleted");
        if (rows) {
          onDeleted(rows);
          onClose();
        }
      }}
    >
      <p>
        "{segment?.name}" will be removed. Customers are not affected. Campaigns that already used it keep their own recipient list; drafts that point to it will fail
        to preview until you pick another audience.
      </p>
    </ConfirmModal>
  );
}
