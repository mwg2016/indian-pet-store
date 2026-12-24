import { useState } from "react";
import { Link } from "react-router";
import { adminApi } from "../../lib/api";
import { istDateTime } from "../../lib/format";
import { useSession } from "../session";
import { DataTable, PageHeader, Spinner, useAsync, useToast } from "../ui";
import { Chip, ConfirmModal, copyText, OpError, relativeTime, Section, useOp } from "./_crm/kit";

interface Grant {
  id: number;
  grant_id: string | null;
  client_id: string;
  client_name: string | null;
  user_id: number;
  email: string;
  scopes: string;
  redirect_host: string | null;
  created_at: string;
  revoked_at: string | null;
  last_used_at?: string | null;
}

/** Mirrors MCP_SCOPES in src/worker/lib/context.ts (labels + the permissions each scope can unlock). */
const SCOPES: { scope: string; label: string; perms: string[] }[] = [
  { scope: "catalog.read", label: "Read products, categories and stock", perms: ["catalog:read"] },
  { scope: "catalog.write", label: "Create and edit products and variants, adjust stock", perms: ["catalog:write", "inventory:write"] },
  { scope: "customers.read", label: "Read customers, tags and groups (contact details masked)", perms: ["customers:read"] },
  { scope: "customers.pii", label: "See full phone numbers and addresses", perms: ["customers:pii"] },
  { scope: "customers.write", label: "Create and edit customers, tags and groups; merge (with approval)", perms: ["customers:write", "customers:merge", "segments:write"] },
  { scope: "orders.read", label: "Read orders and payments", perms: ["orders:read", "payments:read"] },
  { scope: "orders.write", label: "Create orders, change status, record COD, request refunds", perms: ["orders:write", "payments:write", "refunds:request", "refunds:approve"] },
  { scope: "discounts.read", label: "Read discounts", perms: ["discounts:read"] },
  { scope: "discounts.write", label: "Create, edit and disable discounts", perms: ["discounts:write"] },
  { scope: "reminders.read", label: "Read refill reminders", perms: ["reminders:read"] },
  { scope: "reminders.write", label: "Create, reschedule and cancel reminders", perms: ["reminders:write"] },
  { scope: "whatsapp.read", label: "Read templates, conversations and campaign reports", perms: ["messages:read", "campaigns:read"] },
  { scope: "whatsapp.write", label: "Send permitted replies, draft campaigns, request sends (with approval)", perms: ["messages:send", "campaigns:write", "campaigns:confirm", "segments:write"] },
  { scope: "reports.read", label: "Read reports, delivery zones, settings and the audit log", perms: ["reports:read", "audit:read", "settings:read", "delivery:read"] },
  { scope: "settings.write", label: "Change delivery zones and non-secret settings", perms: ["settings:write", "delivery:write"] },
];

export default function McpAccess() {
  const { can, session } = useSession();
  const toast = useToast();
  const url = `${window.location.origin}/mcp`;
  const grants = useAsync(() => adminApi.op<Grant[]>("list_mcp_grants", {}), []);
  const settings = useAsync(() => (can("settings:read") ? adminApi.op<any>("get_store_settings", {}) : Promise.resolve(null)), []);
  const [revoke, setRevoke] = useState<Grant | null>(null);
  const op = useOp();
  const mode: string | undefined = settings.data?.messaging?.mcp_confirm_mode;
  const allGrants = can("users:manage");

  return (
    <div>
      <PageHeader title="AI assistant access (MCP)" description="Connect Claude or another MCP client so you can run the store by chat, with the same permissions, approvals and audit trail as this panel." />

      <div className="grid gap-4 lg:grid-cols-2">
        <Section title="Connect an AI assistant">
          <label htmlFor="mcp-url" className="label">MCP server URL</label>
          <div className="flex gap-2">
            <input id="mcp-url" className="input font-mono" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
            <button
              className="btn-secondary"
              onClick={async () => {
                if (await copyText(url)) toast.success("URL copied");
                else toast.error("Copy failed: select the text and copy it");
              }}
            >
              Copy
            </button>
          </div>
          <ol className="mt-4 list-decimal space-y-1.5 pl-5 text-ink-soft">
            <li>In Claude, open <strong>Settings → Connectors</strong> and choose <strong>Add custom connector</strong>.</li>
            <li>Paste the URL above and add the connector.</li>
            <li>Click <strong>Connect</strong>. You'll be asked to sign in to this admin panel with your staff account.</li>
            <li>On the consent screen, tick only the access you need. You can come back and revoke it here at any time.</li>
            <li>Ask things like "Show today's pending COD orders" or "Draft a weekend offer for dog owners in 110017".</li>
          </ol>
          <p className="mt-3 text-[15px] text-muted">Transport: Streamable HTTP. Sign-in: OAuth 2.1 with PKCE. Access tokens expire after an hour and refresh automatically for up to 30 days.</p>
        </Section>

        <Section title="Safety rules for AI actions">
          <ul className="space-y-2 text-ink-soft">
            <li>
              <strong>Your role ∩ the scopes you grant.</strong> An assistant can never do more than you could do in this panel, and only within the scopes ticked when you
              connected it.
            </li>
            <li>
              <strong>A person approves risky actions.</strong> Refunds, campaign sends, customer merges, bulk archiving and sensitive settings give the assistant a preview
              and an approval request. Nothing runs until someone approves it in <Link to="/admin/approvals" className="font-semibold text-brand-700 underline">Approvals</Link>.
              {mode && (
                <span className="mt-1 block">
                  Current mode: <Chip tone={mode === "admin_ui" ? "brand" : "amber"}>{mode === "admin_ui" ? "approve in admin panel" : "client confirmation allowed"}</Chip>{" "}
                  {can("settings:read") && <Link to="/admin/settings" className="text-xs text-brand-700 underline">change in Settings</Link>}
                </span>
              )}
            </li>
            <li><strong>No consent on anyone's behalf.</strong> Assistants can record opt-outs but never opt-ins, and cannot send medicine-related WhatsApp content.</li>
            <li><strong>Some tools are panel-only.</strong> Staff, approvals, erasure and template registration can't be done through an assistant.</li>
            <li><strong>Everything is audited.</strong> Every assistant call is logged with your name and the source "mcp", and contact details stay masked without the customers.pii scope.</li>
          </ul>
        </Section>
      </div>

      <Section title="Scopes" className="mt-4" bodyClassName="p-0" description={`What each scope allows. The last column shows whether your role (${session?.user.role}) can use it.`}>
        <DataTable
          rows={SCOPES}
          rowKey={(s) => s.scope}
          columns={[
            { key: "scope", header: "Scope", render: (s) => <span className="font-mono text-xs font-semibold">{s.scope}</span> },
            { key: "label", header: "Allows", render: (s) => s.label },
            {
              key: "you",
              header: "Your role",
              render: (s) => {
                const n = s.perms.filter((p) => can(p)).length;
                return n === s.perms.length ? <span className="text-emerald-700">✓ Full</span> : n ? <span className="text-amber-700">Partial</span> : <span className="text-stone-400">None</span>;
              },
            },
          ]}
        />
      </Section>

      <Section title={allGrants ? "Connected assistants (all staff)" : "Your connected assistants"} className="mt-4" bodyClassName="p-0">
        <OpError error={grants.error} onRetry={grants.reload} />
        {grants.loading && !grants.data ? (
          <Spinner />
        ) : (
          <DataTable<Grant>
            rows={grants.data ?? []}
            rowKey={(g) => g.id}
            empty="No AI clients have been authorised yet"
            columns={[
              {
                key: "client",
                header: "Client",
                render: (g) => (
                  <div>
                    <span className="font-medium">{g.client_name || "Unnamed client"}</span>
                    <div className="font-mono text-sm text-muted">{g.redirect_host ?? g.client_id}</div>
                  </div>
                ),
              },
              ...(allGrants ? [{ key: "user", header: "Authorised by", render: (g: Grant) => g.email }] : []),
              { key: "scopes", header: "Scopes", render: (g) => <div className="flex max-w-md flex-wrap gap-1">{g.scopes.split(/\s+/).filter(Boolean).map((s) => <Chip key={s}>{s}</Chip>)}</div> },
              { key: "created", header: "Authorised", className: "whitespace-nowrap", render: (g) => istDateTime(g.created_at) },
              {
                key: "used",
                header: "Last used",
                className: "whitespace-nowrap",
                render: (g) => (g.last_used_at ? <span title={istDateTime(g.last_used_at)}>{relativeTime(g.last_used_at)}</span> : <span className="text-stone-400">Never</span>),
              },
              {
                key: "status",
                header: "Status",
                render: (g) => (g.revoked_at ? <span className="text-[15px] text-muted">Revoked {istDateTime(g.revoked_at)}</span> : <Chip tone="brand">Active</Chip>),
              },
              {
                key: "actions",
                header: <span className="sr-only">Actions</span>,
                className: "text-right",
                render: (g) => (!g.revoked_at ? <button className="btn-ghost px-2 py-1 text-xs text-red-700" onClick={() => setRevoke(g)}>Revoke</button> : null),
              },
            ]}
          />
        )}
      </Section>

      <ConfirmModal
        open={!!revoke}
        onClose={() => setRevoke(null)}
        title={`Revoke ${revoke?.client_name || "this client"}?`}
        tone="danger"
        confirmLabel="Revoke access"
        busy={op.busy}
        onConfirm={async () => {
          if (!revoke) return;
          const r = await op.run(() => adminApi.op("revoke_mcp_grant", { grant_id: revoke.id }), "Access revoked");
          setRevoke(null);
          if (r) grants.reload();
        }}
      >
        <p>The assistant's tokens stop working immediately. To use it again, someone will need to connect and approve it again.</p>
      </ConfirmModal>

    </div>
  );
}
