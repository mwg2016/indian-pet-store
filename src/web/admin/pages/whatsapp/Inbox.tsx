import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { adminApi } from "../../../lib/api";
import { istDateTime } from "../../../lib/format";
import { useSession } from "../../session";
import { EmptyState, PAGE_SIZE, PageHeader, Pagination, Spinner, useAsync } from "../../ui";
import { Chip, CONSENT_LABEL, OpError, relativeTime, useDebounced, useNow, useOp, usePolling } from "../_crm/kit";

interface ConversationRow {
  id: number;
  phone_e164: string;
  customer_id: number | null;
  customer_name: string | null;
  last_inbound_at: string | null;
  last_message_at: string | null;
  last_message_preview: string | null;
  unread_count: number;
  window_open: boolean;
}
interface Message {
  id: number;
  direction: "inbound" | "outbound";
  kind: string;
  template_name: string | null;
  category: string | null;
  body: string | null;
  status: string;
  error: string | null;
  related_type: string | null;
  related_id: number | null;
  created_at: string;
}
interface Conversation extends Omit<ConversationRow, "customer_name"> {
  customer: { id: number; name: string } | null;
  window_closes_at: string | null;
  messages: Message[];
}

const POLL_MS = 20_000;

export default function Inbox() {
  const { id } = useParams();
  const convId = id ? Number(id) : null;
  const [q, setQ] = useState("");
  const dq = useDebounced(q.trim(), 350);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [dq, unreadOnly]);
  const list = useAsync(
    () => adminApi.op<{ items: ConversationRow[]; has_more: boolean }>("list_conversations", { q: dq || undefined, unread_only: unreadOnly || undefined, page, limit: PAGE_SIZE }),
    [dq, unreadOnly, page],
  );
  usePolling(() => void list.reload(), POLL_MS);
  const now = useNow(30_000);

  return (
    <div>
      <PageHeader title="WhatsApp inbox" description="Customer conversations. Free-text replies are allowed only within 24 hours of the customer's last message." />
      <div className="card grid h-[calc(100vh-13rem)] min-h-[28rem] grid-cols-[minmax(0,1fr)] overflow-hidden md:grid-cols-[20rem_minmax(0,1fr)]">
        <aside className={`${convId ? "hidden md:flex" : "flex"} relative min-h-0 min-w-0 flex-col border-line md:border-r`} aria-label="Conversations">
          <div className="flex flex-col gap-1 border-b border-line px-4 pt-4 pb-1">
            <label htmlFor="inbox-q" className="sr-only">Search conversations</label>
            <input id="inbox-q" type="search" className="input" placeholder="Search name or number" value={q} onChange={(e) => setQ(e.target.value)} />
            <label className="flex min-h-11 items-center gap-2.5 font-semibold">
              <input type="checkbox" className="h-5 w-5" checked={unreadOnly} onChange={(e) => setUnreadOnly(e.target.checked)} /> Unread only
            </label>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <OpError error={list.error} onRetry={list.reload} />
            {list.loading && !list.data && <Spinner />}
            {list.data && list.data.items.length === 0 && <EmptyState title="No conversations" hint="Conversations appear when customers message your WhatsApp number or receive a message from the store." />}
            <ul>
              {list.data?.items.map((c) => (
                <li key={c.id}>
                  <Link
                    to={`/admin/inbox/${c.id}`}
                    className={`flex gap-3 border-b border-line px-4 py-3 text-ink no-underline ${convId === c.id ? "bg-green-soft" : "hover:bg-mist"}`}
                    aria-current={convId === c.id ? "page" : undefined}
                  >
                    <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-pink text-lg font-semibold text-ink" aria-hidden>
                      {(c.customer_name ?? "#").slice(0, 1).toUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className={`truncate ${c.unread_count ? "font-bold" : "font-semibold"}`}>{c.customer_name ?? c.phone_e164}</span>
                        <span className="shrink-0 text-sm text-muted">{relativeTime(c.last_message_at, now)}</span>
                      </span>
                      <span className="flex items-center justify-between gap-2">
                        <span className="min-w-0 truncate text-[15px] text-muted">{c.last_message_preview ?? "—"}</span>
                        {c.unread_count > 0 && <span className="badge relative shrink-0 bg-green text-white">{c.unread_count}<span className="sr-only"> unread</span></span>}
                      </span>
                      {c.window_open && <span className="mt-0.5 inline-flex items-center gap-1.5 text-sm font-semibold text-green"><span className="h-2 w-2 rounded-full bg-green" aria-hidden />Reply window open</span>}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            <Pagination page={page} hasMore={!!list.data?.has_more} onPage={setPage} />
          </div>
        </aside>
        <section className={`${convId ? "flex" : "hidden md:flex"} relative min-h-0 min-w-0 flex-col`}>
          {convId ? <Thread key={convId} id={convId} onActivity={list.reload} /> : <EmptyState title="Select a conversation" hint="Pick a customer on the left to read and reply." />}
        </section>
      </div>
    </div>
  );
}

function Thread({ id, onActivity }: { id: number; onActivity: () => void }) {
  const { can } = useSession();
  const navigate = useNavigate();
  const conv = useAsync(() => adminApi.op<Conversation>("get_conversation", { conversation_id: id }), [id]);
  usePolling(() => void conv.reload(), POLL_MS);
  const now = useNow(30_000);
  const bottom = useRef<HTMLDivElement>(null);
  const lastCount = useRef(0);
  const [text, setText] = useState("");
  const send = useOp();
  const consents = useAsync(
    () => (conv.data?.customer && can("customers:read") ? adminApi.op<{ consents: Record<string, boolean> }>("get_customer", { id: conv.data.customer.id }).then((c) => c.consents) : Promise.resolve(null)),
    [conv.data?.customer?.id],
  );

  // Refresh unread badges once the thread is opened (get_conversation marks it read).
  useEffect(() => {
    if (conv.data) onActivity();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conv.data?.id]);

  useEffect(() => {
    const n = conv.data?.messages.length ?? 0;
    if (n !== lastCount.current) {
      lastCount.current = n;
      bottom.current?.scrollIntoView({ block: "end" });
    }
  }, [conv.data?.messages.length]);

  if (conv.loading && !conv.data) return <Spinner />;
  if (conv.error && !conv.data) return <div className="p-4"><OpError error={conv.error} onRetry={conv.reload} /></div>;
  const c = conv.data!;
  const closesIn = c.window_closes_at ? Date.parse(c.window_closes_at) - now : 0;
  const windowOpen = c.window_open && closesIn > 0;
  const canSend = can("messages:send");
  const optedOut = consents.data ? Object.entries(consents.data).filter(([, v]) => !v).map(([k]) => CONSENT_LABEL[k] ?? k) : [];

  const submit = async () => {
    const body = text.trim();
    if (!body) return;
    const r = await send.run(() => adminApi.op("send_permitted_reply", { conversation_id: c.id, text: body }), undefined, { toastError: false });
    if (r) {
      setText("");
      conv.reload();
      onActivity();
    }
  };

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line px-[22px] py-4">
        <div className="flex min-w-0 items-center gap-2">
          <button className="btn-ghost w-11 px-0 md:hidden" onClick={() => navigate("/admin/inbox")} aria-label="Back to conversations">
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M11 3 5 9l6 6" /></svg>
          </button>
          <div className="min-w-0">
            <h2 className="truncate text-[17px] leading-[1.3] font-semibold">
              {c.customer ? <Link to={`/admin/customers/${c.customer.id}`} className="text-ink no-underline hover:underline">{c.customer.name}</Link> : "Unknown number"}
            </h2>
            <div className="text-[15px] text-muted">{c.phone_e164}</div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {windowOpen ? (
            <span className="badge bg-green-soft text-ink" title={`Closes ${istDateTime(c.window_closes_at)}`}>Reply window open, closes {relativeTime(c.window_closes_at, now)}</span>
          ) : (
            <span className="badge bg-line text-ink">Reply window closed</span>
          )}
          {optedOut.map((o) => <Chip key={o} tone="red">No {o.toLowerCase()}</Chip>)}
          {!c.customer && <Chip tone="amber">Not linked to a customer</Chip>}
        </div>
      </header>

      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto bg-[#EAF1ED] px-4 py-[18px]" aria-live="polite">
        {c.messages.length === 0 && <p className="text-center text-muted">No messages yet.</p>}
        {c.messages.map((m) => <Bubble key={m.id} m={m} />)}
        <div ref={bottom} />
      </div>

      <footer className="border-t border-line px-4 py-3.5">
        {send.error ? <OpError error={send.error} /> : null}
        {!canSend ? (
          <p className="text-muted">Your role can read conversations but cannot send replies.</p>
        ) : !windowOpen ? (
          <p className="rounded-[14px] bg-mist px-4 py-3.5 text-ink-soft">
            The 24-hour customer service window is closed, so WhatsApp only allows approved templates now. Free-text replies are possible again once the customer sends a
            message. Order updates and reminders still go out as templates, if the customer has opted in.
          </p>
        ) : (
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <label htmlFor="reply" className="sr-only">Reply</label>
            <textarea
              id="reply"
              className="input flex-1 resize-y"
              rows={2}
              maxLength={2000}
              placeholder="Type a reply… (Ctrl+Enter to send)"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  void submit();
                }
              }}
            />
            <button className="btn-primary" disabled={send.busy || !text.trim()}>{send.busy ? "Sending…" : "Send"}</button>
          </form>
        )}
      </footer>
    </>
  );
}

function Ticks({ status }: { status: string }) {
  if (status === "failed") return <span className="font-semibold text-red-text">Failed</span>;
  if (status === "read") return <span className="font-semibold text-green" title="Read">✓✓<span className="sr-only"> read</span></span>;
  if (status === "delivered") return <span title="Delivered">✓✓<span className="sr-only"> delivered</span></span>;
  if (status === "sent") return <span title="Sent">✓<span className="sr-only"> sent</span></span>;
  return <span title={status}>{status === "pending" || status === "queued" ? "Queued" : status}</span>;
}

function Bubble({ m }: { m: Message }) {
  const out = m.direction === "outbound";
  return (
    <div className={`flex ${out ? "justify-end" : "justify-start"}`}>
      <div className={`relative max-w-[85%] px-4 py-3 text-ink sm:max-w-[70%] ${out ? "bg-[#DCEBE2]" : "bg-white"}`} style={{ borderRadius: out ? "16px 4px 16px 16px" : "4px 16px 16px 16px" }}>
        {m.kind === "template" && (
          <div className="mb-1 text-sm font-semibold text-green">
            Template {m.template_name}{m.category ? `, ${m.category}` : ""}
          </div>
        )}
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{m.body ?? <em className="text-muted">(no text)</em>}</p>
        <div className="mt-1 flex flex-wrap items-center justify-end gap-x-2 text-sm text-muted">
          {m.related_type && m.related_type !== "manual" && <span className="capitalize">{m.related_type}</span>}
          <span>{istDateTime(m.created_at)}</span>
          {out && <Ticks status={m.status} />}
        </div>
        {m.error && <div className="mt-1 text-sm text-red-text">{m.error}</div>}
      </div>
    </div>
  );
}
