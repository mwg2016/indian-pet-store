/**
 * The printable receipt / tax invoice for one order (admin → order → Print invoice).
 *
 * The admin API answers with "default-src 'none'", which blocks a page's styles and its Print button. This page
 * carries its own policy instead (INVOICE_CSP): it allows only its one stylesheet and its one script, by nonce,
 * so nothing here may use an inline style="" attribute or an onclick handler.
 */

import { gstSplit } from "../lib/gst";

const rs = (p: number) => `₹${(Number(p) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

export const invoiceCsp = (nonce: string) =>
  `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;

const STYLE = `
*{box-sizing:border-box}
body{margin:0;background:#f2f2ef;color:#1b1f1d;font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.bar{max-width:840px;margin:24px auto 0;padding:0 16px;display:flex;justify-content:flex-end}
.bar button{font:inherit;font-weight:600;padding:9px 20px;border:0;border-radius:6px;background:#1f4d3a;color:#fff;cursor:pointer}
.sheet{max-width:840px;margin:12px auto 40px;padding:40px 44px;background:#fff;border:1px solid #e2e4e0;border-radius:8px}
.head{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;padding-bottom:20px;border-bottom:2px solid #1b1f1d}
h1{margin:0 0 6px;font-size:22px;line-height:1.2}
.muted{color:#5f6662}
.doc{text-align:right}
.doc .title{font-size:17px;font-weight:700;letter-spacing:.04em;text-transform:uppercase}
.doc .no{font-weight:600}
.bill{margin:22px 0 18px}
.label{margin-bottom:4px;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:#5f6662}
table{border-collapse:collapse}
.items{width:100%}
.items th{padding:8px;border-bottom:1.5px solid #1b1f1d;font-size:12px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;text-align:left;color:#454c48}
.items td{padding:10px 8px;border-bottom:1px solid #e2e4e0;vertical-align:top}
.items small{display:block;margin-top:2px;font-size:12px;color:#5f6662}
.num{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
.items th.num{text-align:right}
.totals{margin:16px 0 0 auto;min-width:300px}
.totals td{padding:5px 8px}
.totals td.num{padding-left:32px}
.totals .grand td{padding-top:10px;border-top:2px solid #1b1f1d;font-size:16px;font-weight:700}
.taxes{width:100%;margin-top:28px}
.taxes th,.taxes td{padding:6px 8px;border-bottom:1px solid #e2e4e0;font-size:12px;text-align:left}
.taxes th.num,.taxes td.num{text-align:right}
.note{margin:32px 0 0;padding-top:14px;border-top:1px solid #e2e4e0;font-size:12px;color:#5f6662}
@media (max-width:640px){.sheet{padding:24px 18px}.head{flex-direction:column}.doc{text-align:left}}
@media print{@page{margin:14mm}body{background:#fff}.bar{display:none}.sheet{max-width:none;margin:0;padding:0;border:0;border-radius:0}}
`;

export interface InvoiceStore {
  name: string;
  address: string;
  phone: string;
  gstin?: string;
  state?: string;
}

const pct = (bp: number) => `${Number((bp / 100).toFixed(3))}%`;

/** GST by rate, split into CGST + SGST/UTGST or IGST. Empty when a state is unknown or there is no GST. */
function taxSummary(o: any, store: InvoiceStore): string {
  const addr = o.shipping_address;
  const split = gstSplit(store, addr?.state, !addr);
  const byRate = new Map<number, { total: number; tax: number }>();
  for (const i of o.items as any[]) {
    const g = byRate.get(Number(i.tax_rate_bp)) ?? { total: 0, tax: 0 };
    g.total += Number(i.line_total_paise);
    g.tax += Number(i.line_tax_paise);
    byRate.set(Number(i.tax_rate_bp), g);
  }
  if (!split || ![...byRate.values()].some((g) => g.tax > 0)) return "";
  const cell = (bp: number, paise: number) => `<td class="num">${rs(paise)}<small> @ ${pct(bp)}</small></td>`;
  const rows = [...byRate].sort(([a], [b]) => a - b).map(([bp, g]) => {
    // Two halves that always add up to the GST charged, also when it is an odd number of paise.
    const half = Math.floor(g.tax / 2);
    return `<tr><td>${pct(bp)}</td><td class="num">${rs(g.total - g.tax)}</td>${split.kind === "intra" ? cell(bp / 2, half) + cell(bp / 2, g.tax - half) : cell(bp, g.tax)}</tr>`;
  }).join("");
  const heads = split.kind === "intra" ? ["CGST", split.local] : ["IGST"];
  return `<table class="taxes"><thead><tr><th>GST rate</th><th class="num">Taxable value</th>${heads.map((h) => `<th class="num">${h}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table>
<div class="muted">Place of supply: ${addr ? esc(addr.state) : "Store pickup (seller's state)"}</div>`;
}

export function invoiceHtml(o: any, store: InvoiceStore, nonce: string): string {
  const title = o.payment_status === "paid" ? "Tax Invoice" : "Order Receipt";
  const addr = o.shipping_address;
  const billTo = addr
    ? `<br>${esc(addr.line1)}${addr.line2 ? `, ${esc(addr.line2)}` : ""}, ${esc(addr.city)}, ${esc(addr.state)} ${esc(addr.pincode)}`
    : "<br>Store pickup";
  const rows = (o.items as any[])
    .map(
      (i) =>
        `<tr><td>${esc(i.product_name)}${i.is_gift ? " (Free gift)" : ""}<small>${esc(i.variant_title)} · ${esc(i.sku)}${i.hsn_code ? ` · HSN ${esc(i.hsn_code)}` : ""}</small></td>` +
        `<td class="num">${Number(i.quantity)}</td><td class="num">${rs(i.unit_price_paise)}</td><td class="num">${rs(i.line_discount_paise)}</td>` +
        `<td class="num">${(Number(i.tax_rate_bp) / 100).toFixed(1)}%<small>${rs(i.line_tax_paise)}</small></td><td class="num">${rs(i.line_total_paise)}</td></tr>`,
    )
    .join("");
  const placed = new Date(o.placed_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} ${esc(o.order_number)}</title>
<style nonce="${nonce}">${STYLE}</style></head>
<body>
<div class="bar"><button type="button" id="print">Print</button></div>
<main class="sheet">
<header class="head">
<div><h1>${esc(store.name)}</h1><div class="muted">${esc(store.address)}<br>${esc(store.phone)}${store.gstin ? `<br>GSTIN: ${esc(store.gstin)}` : ""}</div></div>
<div class="doc"><div class="title">${title}</div><div class="no">${esc(o.order_number)}</div><div class="muted">${esc(placed)}</div></div>
</header>
<section class="bill"><div class="label">Bill to</div><strong>${esc(o.customer_name)}</strong> · ${esc(o.customer_phone)}${billTo}</section>
<table class="items"><thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Discount</th><th class="num">GST (incl.)</th><th class="num">Amount</th></tr></thead>
<tbody>${rows}</tbody></table>
<table class="totals"><tbody>
<tr><td>Subtotal</td><td class="num">${rs(o.subtotal_paise)}</td></tr>
<tr><td>Discount</td><td class="num">−${rs(o.discount_paise)}</td></tr>
<tr><td>Delivery</td><td class="num">${rs(o.delivery_fee_paise)}</td></tr>
<tr class="grand"><td>Total</td><td class="num">${rs(o.total_paise)}</td></tr>
<tr><td class="muted">GST included</td><td class="num muted">${rs(o.tax_paise)}</td></tr>
<tr><td>Paid (${esc(o.payment_method)})</td><td class="num">${rs(o.amount_paid_paise)}</td></tr>
${o.amount_refunded_paise ? `<tr><td>Refunded</td><td class="num">${rs(o.amount_refunded_paise)}</td></tr>` : ""}
</tbody></table>
${taxSummary(o, store)}
<p class="note">Prices include GST. Tax treatment and invoice format must be confirmed by the store's accountant before launch.</p>
</main>
<script nonce="${nonce}">document.getElementById("print").addEventListener("click", function () { window.print(); });</script>
</body></html>`;
}
