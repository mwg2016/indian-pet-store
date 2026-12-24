import { useEffect, useState } from "react";
import { adminApi } from "../../lib/api";
import { istDateTime } from "../../lib/format";
import { useSession } from "../session";
import { DataTable, Field, Modal, Notice, PageHeader, Spinner, StatusBadge, useAsync } from "../ui";
import { Chip, OpError, Section, useOp } from "./_crm/kit";
import { ConfirmModal, isDirty } from "./_ops/common";

type Role = "owner" | "admin" | "operations" | "marketing";
interface User { id: number; email: string; name: string; role: Role; status: "active" | "disabled"; last_login_at: string | null; created_at: string; has_password: boolean; locked: boolean; permissions: string[] }

/** 16 characters from an alphabet without look-alikes (no 0/O, 1/l/I), for the owner to pass on. */
function suggestPassword() {
  const abc = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const b = crypto.getRandomValues(new Uint32Array(16));
  return Array.from(b, (n) => abc[n % abc.length]).join("").replace(/(.{4})(?!$)/g, "$1-");
}

/** Human-readable version of ROLE_PERMISSIONS (src/worker/lib/context.ts). The server enforces the real matrix. */
const ROLE_INFO: Record<Role, { title: string; summary: string; can: string[]; cannot: string[] }> = {
  owner: {
    title: "Owner",
    summary: "Full control of the store.",
    can: ["Everything other roles can do", "Manage staff and roles", "Change compliance and other sensitive settings", "Approve refunds, campaign sends and merges", "Mark templates as cleared for medicine content"],
    cannot: [],
  },
  admin: {
    title: "Admin",
    summary: "Runs day-to-day operations, including approvals.",
    can: [
      "Products, stock, orders, payments and refunds",
      "Customers: view contact details, merge and erase on request",
      "Discounts, delivery zones, reminders and WhatsApp campaigns",
      "Approve refunds, campaign sends and merges",
      "Review prescriptions, view reports and the audit log",
      "Change ordinary settings",
    ],
    cannot: ["Manage staff", "Change compliance or other sensitive settings"],
  },
  operations: {
    title: "Operations",
    summary: "Packs and delivers orders and serves customers.",
    can: [
      "Products and stock adjustments",
      "Orders: create, update status and delivery details, record COD",
      "Customers: view contact details, create and edit",
      "Reminders and WhatsApp inbox replies",
      "Request refunds (an owner or admin approves them)",
      "View discounts, reports and settings",
    ],
    cannot: ["Approve refunds", "Campaigns", "Merge or erase customers", "Change settings", "Audit log"],
  },
  marketing: {
    title: "Marketing",
    summary: "Builds segments, discounts and campaigns.",
    can: ["View products and customers (contact details masked)", "Segments and groups", "Create and edit discounts", "Draft, preview and test campaigns", "View reminders, reports and settings"],
    cannot: ["See full phone numbers or addresses", "Approve campaign sends (owner or admin does)", "Orders, refunds or stock", "Change settings"],
  },
};

export default function Users() {
  const { can, session } = useSession();
  const list = useAsync(() => (can("users:manage") ? adminApi.op<User[]>("list_users", {}) : Promise.resolve(null)), []);
  const [editing, setEditing] = useState<User | "new" | null>(null);

  if (!can("users:manage")) {
    return (
      <div>
        <PageHeader title="Staff users" />
        <Notice tone="info">Only the owner can manage staff accounts.</Notice>
        <RoleMatrix />
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Staff users"
        description="Who can sign in to this admin panel and the store's AI connection, and what each person can do."
        actions={<button className="btn-primary" onClick={() => setEditing("new")}>Add staff member</button>}
      />
      <Notice tone="info">
        Staff sign in with their email and the password you set here. Give each person their password in person or on a call, not in a group chat; they can change it from their
        account menu. Five wrong passwords in a row lock the account for 15 minutes. Disabling someone, changing their role or setting a new password signs them out everywhere.
      </Notice>
      <div className="card mb-6">
        <OpError error={list.error} onRetry={list.reload} />
        {list.loading && !list.data ? (
          <Spinner />
        ) : (
          <DataTable<User>
            rows={list.data ?? []}
            rowKey={(u) => u.id}
            onRowClick={(u) => setEditing(u)}
            columns={[
              {
                key: "name",
                header: "Name",
                render: (u) => (
                  <div>
                    <span className="font-medium">{u.name}</span>
                    {u.id === session?.user.id && <span className="ml-2 text-[15px] text-muted">(you)</span>}
                    <div className="text-[15px] text-muted">{u.email}</div>
                  </div>
                ),
              },
              { key: "role", header: "Role", render: (u) => <Chip tone={u.role === "owner" ? "amber" : "brand"}>{ROLE_INFO[u.role]?.title ?? u.role}</Chip> },
              { key: "status", header: "Status", render: (u) => <StatusBadge status={u.status === "active" ? "active" : "disabled"} /> },
              {
                key: "password",
                header: "Password",
                className: "whitespace-nowrap",
                render: (u) => (u.locked ? <Chip tone="amber">Locked for now</Chip> : u.has_password ? "Set" : <span className="text-muted">Not set</span>),
              },
              { key: "last", header: "Last sign-in", className: "whitespace-nowrap", render: (u) => (u.last_login_at ? istDateTime(u.last_login_at) : "Never") },
              { key: "created", header: "Added", className: "whitespace-nowrap", render: (u) => istDateTime(u.created_at) },
            ]}
          />
        )}
      </div>
      <RoleMatrix />
      <UserModal editing={editing} onClose={() => setEditing(null)} onSaved={(rows) => list.setData(rows)} selfId={session?.user.id} />
    </div>
  );
}

function RoleMatrix() {
  return (
    <Section title="What each role can do" description="The server checks permissions on every request, from this panel and from AI clients.">
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {(Object.keys(ROLE_INFO) as Role[]).map((r) => (
          <div key={r} className="rounded-[14px] border-2 border-line p-4 text-sm">
            <h3 className="font-semibold">{ROLE_INFO[r].title}</h3>
            <p className="mb-2 text-[15px] text-muted">{ROLE_INFO[r].summary}</p>
            <ul className="space-y-1">
              {ROLE_INFO[r].can.map((x) => <li key={x} className="flex gap-1.5"><span className="text-emerald-600" aria-hidden>✓</span>{x}</li>)}
              {ROLE_INFO[r].cannot.map((x) => <li key={x} className="flex gap-1.5 text-stone-500"><span className="text-stone-400" aria-hidden>✕</span>{x}</li>)}
            </ul>
          </div>
        ))}
      </div>
    </Section>
  );
}

function UserModal({ editing, onClose, onSaved, selfId }: { editing: User | "new" | null; onClose: () => void; onSaved: (rows: User[]) => void; selfId?: number }) {
  const op = useOp();
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<Role>("operations");
  const [status, setStatus] = useState<"active" | "disabled">("active");
  const [password, setPassword] = useState("");
  const [showPw, setShowPw] = useState(false);
  const [initial, setInitial] = useState<{ email: string; name: string; role: Role; status: "active" | "disabled"; password: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    if (!editing) return;
    op.setError(null);
    setConfirmDelete(false);
    setShowPw(false);
    const start =
      editing === "new"
        ? { email: "", name: "", role: "operations" as Role, status: "active" as const, password: "" }
        : { email: editing.email, name: editing.name, role: editing.role, status: editing.status, password: "" };
    setEmail(start.email); setName(start.name); setRole(start.role); setStatus(start.status); setPassword(start.password);
    setInitial(start);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);
  if (!editing) return null;
  const isSelf = editing !== "new" && editing.id === selfId;
  // A typed password is a change on its own (setting a new password for an existing person).
  const dirty = isDirty(initial, { email, name, role, status, password });
  const canDelete = editing !== "new" && !isSelf;
  return (
    <>
    <Modal
      open
      onClose={onClose}
      title={editing === "new" ? "Add staff member" : `Edit ${editing.name}`}
      footer={
        <>
          {canDelete && (
            <button type="button" className="mr-auto min-h-11 px-1 font-semibold text-red-deep underline underline-offset-4" disabled={op.busy} onClick={() => setConfirmDelete(true)}>
              Delete staff member
            </button>
          )}
          <button className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" form="user-form" disabled={op.busy || !dirty}>{op.busy ? "Saving…" : "Save"}</button>
        </>
      }
    >
      <form
        id="user-form"
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          const rows = await op.run(
            async () => {
              const list = await adminApi.op<User[]>("upsert_user", { id: editing === "new" ? undefined : editing.id, email: email.trim(), name: name.trim(), role, status });
              const id = editing === "new" ? list.find((u) => u.email.toLowerCase() === email.trim().toLowerCase())?.id : editing.id;
              if (password && id) {
                await adminApi.post(`/users/${id}/password`, { password });
                return list.map((u) => (u.id === id ? { ...u, has_password: true, locked: false } : u));
              }
              return list;
            },
            password ? "Staff saved with the new password" : "Staff saved",
            { toastError: false },
          );
          if (rows) {
            onSaved(rows);
            onClose();
          }
        }}
      >
        <OpError error={op.error} />
        <Field label="Email (they sign in with this)">{(id) => <input id={id} type="email" className="input" required autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
        <Field label="Name">{(id) => <input id={id} className="input" required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
        <Field label="Role" hint={ROLE_INFO[role].summary}>
          {(id) => (
            <select id={id} className="input" value={role} disabled={isSelf} onChange={(e) => setRole(e.target.value as Role)}>
              {(Object.keys(ROLE_INFO) as Role[]).map((r) => <option key={r} value={r}>{ROLE_INFO[r].title}</option>)}
            </select>
          )}
        </Field>
        <Field label="Status">
          {(id) => (
            <select id={id} className="input" value={status} disabled={isSelf} onChange={(e) => setStatus(e.target.value as "active" | "disabled")}>
              <option value="active">Active</option>
              <option value="disabled">Disabled (cannot sign in)</option>
            </select>
          )}
        </Field>
        {isSelf ? (
          <p className="text-[15px] text-muted">You can't change your own role or disable yourself. Change your own password from your account menu.</p>
        ) : (
          <Field
            label={editing === "new" ? "Password" : editing.has_password ? "New password" : "Password (not set yet)"}
            hint={editing === "new" || !editing.has_password ? "At least 10 characters. Tell the person in person or on a call." : "Leave empty to keep their current password. Saving a new one signs them out everywhere."}
          >
            {(id) => (
              <div>
                <div className="flex gap-2">
                  <input
                    id={id}
                    className="input min-w-0 flex-1 font-mono"
                    type={showPw ? "text" : "password"}
                    required={editing === "new"}
                    minLength={10}
                    maxLength={128}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn-secondary shrink-0"
                    onClick={() => {
                      setPassword(suggestPassword());
                      setShowPw(true);
                    }}
                  >
                    Suggest one
                  </button>
                </div>
                <label className="mt-2 flex items-center gap-2 text-[15px] text-muted">
                  <input type="checkbox" checked={showPw} onChange={(e) => setShowPw(e.target.checked)} />
                  Show password
                </label>
              </div>
            )}
          </Field>
        )}
        {role === "owner" && !isSelf && <Notice tone="warn">Owners have full control, including staff, compliance settings and approvals. Give this role only to the business owner.</Notice>}
      </form>
    </Modal>
    {canDelete && (
      <ConfirmModal
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={`Delete ${editing.name}?`}
        confirmLabel="Delete for good"
        danger
        busy={op.busy}
        onConfirm={async () => {
          const rows = await op.run(() => adminApi.op<User[]>("delete_user", { user_id: editing.id }), `${editing.name} deleted`);
          if (rows) {
            onSaved(rows);
            onClose();
          } else setConfirmDelete(false);
        }}
      >
        <p>
          {editing.email} is signed out at once and can't sign in again. AI clients they connected stop working. Orders, approvals and the audit log keep their email. This can't be
          undone.
        </p>
        <p className="mt-2 text-muted">If they might come back, set their status to Disabled instead.</p>
      </ConfirmModal>
    )}
    </>
  );
}
