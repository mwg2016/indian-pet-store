# Roles and permissions

The server checks a permission on every operation. Hiding a button in the UI is only a convenience. Admin panel actions and AI (MCP) tool calls run through the same operations, so the rules below apply to both.

## Roles

| Role | Typical person | Summary |
|---|---|---|
| **owner** | Store owner | Everything, including staff users, sensitive settings and compliance switches. Final approver for refunds, mass messages and merges. |
| **admin** | Manager | Everything except managing staff users and changing owner-only settings. Can approve refunds, campaigns and merges. Can review prescriptions. |
| **operations** | Counter / delivery staff | Catalog edits and stock adjustments, orders, COD collection, delivery, customers (including contact details), reminders, WhatsApp replies. Can **request** refunds but not approve them. |
| **marketing** | Marketing help | Read catalog and customers (contact details masked), discounts, segments, campaign drafts and previews. Cannot confirm campaign sends, cannot touch orders or refunds. |

## Permission matrix

✓ = allowed · — = not allowed

| Permission | owner | admin | operations | marketing |
|---|:-:|:-:|:-:|:-:|
| `catalog:read` view products, categories, stock | ✓ | ✓ | ✓ | ✓ |
| `catalog:write` create/edit/archive products, variants, images | ✓ | ✓ | ✓ | — |
| `inventory:write` adjust stock, receive batches | ✓ | ✓ | ✓ | — |
| `customers:read` view customers (masked contact) | ✓ | ✓ | ✓ | ✓ |
| `customers:pii` see full phone, email, address | ✓ | ✓ | ✓ | — |
| `customers:write` create/edit customers, pets, tags, groups | ✓ | ✓ | ✓ | — |
| `customers:merge` merge duplicate customers | ✓ | ✓ | — | — |
| `customers:delete` erase customer personal data | ✓ | ✓ | — | — |
| `segments:write` save segments | ✓ | ✓ | — | ✓ |
| `orders:read` view orders | ✓ | ✓ | ✓ | — |
| `orders:write` create orders, change status, notes, delivery info | ✓ | ✓ | ✓ | — |
| `payments:read` view payments | ✓ | ✓ | ✓ | — |
| `payments:write` record COD / cash collection | ✓ | ✓ | ✓ | — |
| `refunds:request` preview a refund (creates an approval request) | ✓ | ✓ | ✓ | — |
| `refunds:approve` approve/execute refunds | ✓ | ✓ | — | — |
| `rx:review` approve/reject prescriptions | ✓ | ✓ | — | — |
| `discounts:read` / `discounts:write` | ✓ / ✓ | ✓ / ✓ | ✓ / — | ✓ / ✓ |
| `delivery:read` / `delivery:write` zones and PIN codes | ✓ / ✓ | ✓ / ✓ | ✓ / ✓ | ✓ / — |
| `reminders:read` / `reminders:write` | ✓ / ✓ | ✓ / ✓ | ✓ / ✓ | ✓ / — |
| `messages:read` WhatsApp inbox, templates, queue | ✓ | ✓ | ✓ | ✓ |
| `messages:send` reply inside the 24-hour window | ✓ | ✓ | ✓ | — |
| `campaigns:read` / `campaigns:write` draft, preview, test | ✓ / ✓ | ✓ / ✓ | — / — | ✓ / ✓ |
| `campaigns:confirm` approve a campaign send | ✓ | ✓ | — | — |
| `reports:read` dashboard and reports | ✓ | ✓ | ✓ | ✓ |
| `settings:read` | ✓ | ✓ | ✓ | ✓ |
| `settings:write` non-sensitive settings | ✓ | ✓ | — | — |
| sensitive settings (compliance flags, MCP confirm mode, message rates, payment switch) | ✓ | — ¹ | — | — |
| `audit:read` audit log | ✓ | ✓ | — | — |
| `approvals:decide` approve/reject requests | ✓ | ✓ ² | — | — |
| `users:manage` staff users | ✓ | — | — | — |

¹ An admin can propose the change. It waits in Approvals for the owner.
² Each approval also needs the permission of the action itself: a refund approval needs `refunds:approve`, a campaign needs `campaigns:confirm`, a merge needs `customers:merge`, and settings need owner.

## AI assistants (MCP)

An AI client acts **as the staff member who connected it**, limited further by the scopes ticked on the consent screen:

> effective permissions = role permissions ∩ scope permissions

Scopes cannot add anything the role does not already have. For example, a marketing user who ticks `orders.write` still cannot change orders. The consent screen only offers scopes the role can use, and the tool list only shows tools the client can actually call. If the staff account is disabled, its AI clients stop working on the next call.

Even with full permissions:
- Refunds, campaign sends, merges, bulk archive and sensitive settings return a **preview**. A person approves it in **Admin → Approvals**. This is the default `admin_ui` confirm mode.
- Staff users, approvals and AI grants cannot be managed over MCP.
- Opting a customer **in** to messages is impossible over MCP. Only opt-outs are accepted.
- Medicine-related WhatsApp text is blocked over MCP until the owner sets `medicine_whatsapp_cleared`.
- Every MCP call is written to the audit log, including reads, denials and errors.

Scope and tool details: [MCP_TOOLS.md](MCP_TOOLS.md).
