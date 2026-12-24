// Generates docs/MCP_TOOLS.md from the live ops registry so tool docs never drift from code.
// Run: npm run docs:mcp
import { writeFileSync } from "node:fs";
import { z } from "zod";
import { MCP_SCOPES, permsForMcp } from "../src/worker/lib/context";
import { mcpTools, toolPermission } from "../src/worker/ops/index";

type Json = Record<string, any>;

function describeSchema(schema: Json): string[] {
  const props = (schema.properties ?? {}) as Record<string, Json>;
  const required = new Set<string>(schema.required ?? []);
  return Object.entries(props).map(([k, v]) => {
    const t = v.enum ? v.enum.map((x: unknown) => `\`${String(x)}\``).join(" \\| ") : v.type === "array" ? `${v.items?.type ?? "object"}[]` : (v.type ?? (v.anyOf ? v.anyOf.map((a: Json) => a.type).filter(Boolean).join(" \\| ") : "object"));
    const d = String(v.description ?? "").replace(/\|/g, "\\|");
    return `| \`${k}\` | ${t} | ${required.has(k) ? "yes" : ""} | ${d} |`;
  });
}

function scopesFor(perm: string): string[] {
  return Object.entries(MCP_SCOPES).filter(([, s]) => s.perms.includes(perm)).map(([k]) => k);
}

const tools = mcpTools();
const byDomain = new Map<string, typeof tools>();
for (const t of tools) {
  const list = byDomain.get(t[1].domain) ?? [];
  list.push(t);
  byDomain.set(t[1].domain, list);
}

const lines: string[] = [];
lines.push("# MCP tool reference");
lines.push("");
lines.push("> Generated from `src/worker/ops/index.ts` by `npm run docs:mcp`. Do not edit by hand.");
lines.push("");
lines.push(`The MCP server at \`/mcp\` exposes **${tools.length} tools**. A client only sees the tools allowed by the signed-in staff member's role **and** the scopes granted on the consent screen. Every write tool also accepts an optional \`idempotency_key\` (string, ≤ 80 chars); repeating a call with the same key returns the first result instead of acting twice.`);
lines.push("");
lines.push("Tools marked **approval** never act on their own: they return a preview and an approval request that a person must approve in the admin panel (Approvals). This applies to refunds, campaign sends, customer merges, bulk archive and sensitive settings.");
lines.push("");
lines.push("## Scopes");
lines.push("");
lines.push("| Scope | What it allows | Permissions |");
lines.push("|---|---|---|");
for (const [k, s] of Object.entries(MCP_SCOPES)) lines.push(`| \`${k}\` | ${s.label} | ${s.perms.map((p) => `\`${p}\``).join(", ")} |`);
lines.push("");
lines.push("Which roles can use which tools (role ∩ all scopes granted):");
lines.push("");
lines.push("| Role | Tools available |");
lines.push("|---|---|");
for (const role of ["owner", "admin", "operations", "marketing"] as const) {
  const perms = permsForMcp(role, Object.keys(MCP_SCOPES));
  lines.push(`| ${role} | ${tools.filter(([n]) => perms.has(toolPermission(n))).length} of ${tools.length} |`);
}
lines.push("");

const approvalTools = new Set(["preview_refund", "confirm_refund", "merge_customers", "preview_campaign", "confirm_campaign", "bulk_archive_products", "update_store_settings"]);
for (const [domain, list] of byDomain) {
  lines.push(`## ${domain[0].toUpperCase()}${domain.slice(1)}`);
  lines.push("");
  for (const [name, d] of list) {
    const schema = z.toJSONSchema(d.input, { io: "input", unrepresentable: "any" }) as Json;
    const perm = toolPermission(name);
    const flags = [d.write ? "write" : "read-only", d.destructive ? "destructive" : null, approvalTools.has(name) ? "approval" : null].filter(Boolean).join(" · ");
    lines.push(`### \`${name}\` — ${d.title}`);
    lines.push("");
    lines.push(d.description);
    lines.push("");
    lines.push(`*${flags}* · needs \`${perm}\` (scope: ${scopesFor(perm).map((s) => `\`${s}\``).join(" or ") || "—"})`);
    lines.push("");
    const rows = describeSchema(schema);
    if (rows.length) {
      lines.push("| Argument | Type | Required | Notes |");
      lines.push("|---|---|---|---|");
      lines.push(...rows);
    } else lines.push("_No arguments._");
    lines.push("");
  }
}

writeFileSync("docs/MCP_TOOLS.md", lines.join("\n"));
console.log(`docs/MCP_TOOLS.md: ${tools.length} tools`);
