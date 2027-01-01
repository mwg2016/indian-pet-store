import type { ReactNode } from "react";
import { rupees } from "../../lib/format";
import type { Quote } from "../types";

/**
 * Receipt totals from the design's "Your cart" column (Subtotal / Coupon / Delivery / To pay),
 * driven entirely by the server quote: the browser never adds up prices itself.
 */
export function QuoteTotals({ quote, stale = false, children }: { quote: Quote; stale?: boolean; children?: ReactNode }) {
  const d = quote.delivery;
  const goodsNet = quote.subtotal_paise - quote.discount_paise;
  const toFree = d.fulfillment === "delivery" && d.serviceable && d.free_delivery_threshold_paise != null && quote.delivery_fee_paise > 0 ? d.free_delivery_threshold_paise - goodsNet : null;
  const count = quote.lines.reduce((s, l) => s + (l.error ? 0 : l.quantity), 0);
  return (
    <div className={`flex flex-col gap-2 border-t border-edge pt-5 text-[15px] transition-opacity motion-reduce:transition-none ${stale ? "opacity-60" : ""}`} aria-busy={stale}>
      <dl className="m-0 flex flex-col gap-2.5">
        <div className="flex justify-between gap-4">
          <dt>
            Subtotal<span className="sr-only">, {count} item{count === 1 ? "" : "s"}</span>
          </dt>
          <dd className="m-0">{rupees(quote.subtotal_paise)}</dd>
        </div>
        {quote.discounts.map((x) => (
          <div key={x.discount_id} className="flex justify-between gap-4">
            <dt>{x.code ? <>Coupon<span className="sr-only"> {x.code}</span></> : x.name}</dt>
            <dd className="m-0">−{rupees(x.amount_paise)}</dd>
          </div>
        ))}
        <div className="flex justify-between gap-4">
          <dt>{d.fulfillment === "pickup" ? "Shop pickup" : "Delivery"}</dt>
          <dd className="m-0 text-right">
            {d.fulfillment === "pickup" ? "Free" : d.serviceable ? (quote.delivery_fee_paise === 0 ? "Free" : rupees(quote.delivery_fee_paise)) : <span className="text-muted">{d.serviceable === false ? "Not available here" : "Enter your PIN code"}</span>}
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-4 pt-3 text-[21px] leading-[1.2] font-semibold">
          <dt>To pay</dt>
          <dd className="m-0">{rupees(quote.total_paise)}</dd>
        </div>
      </dl>
      <span className="text-[14px] leading-relaxed text-muted">
        Includes GST{quote.tax_paise > 0 ? <> of {rupees(quote.tax_paise, { decimals: true })}</> : null}. The breakup is on your invoice.
      </span>
      {quote.gift && (
        <p className="m-0 flex items-center gap-3 rounded-[4px] border border-line bg-white px-3.5 py-2.5 text-[14px] leading-snug">
          {quote.gift.image_url && <img src={quote.gift.image_url} alt="" width={40} height={48} loading="lazy" className="h-12 w-10 flex-none object-contain" />}
          <span className="min-w-0 flex-1">
            <strong className="font-semibold text-green">Free gift:</strong> {quote.gift.product_name}
            <span className="block text-muted">{quote.gift.variant_title}</span>
          </span>
          <strong className="flex-none font-semibold">₹0</strong>
        </p>
      )}
      {quote.gift_next && (
        <p className="m-0 rounded-[4px] border border-line bg-white px-3.5 py-2.5 text-[14px] leading-snug">
          Add <strong className="font-semibold">{rupees(quote.gift_next.remaining_paise)}</strong> more to get {quote.gift ? "this gift instead" : "a free gift"}: {quote.gift_next.product_name}.
        </p>
      )}
      {toFree != null && toFree > 0 && (
        <p className="m-0 rounded-[4px] border border-line bg-white px-3.5 py-2.5 text-[14px] leading-snug">
          Add <strong className="font-semibold">{rupees(toFree)}</strong> more for free delivery.
          <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-sage" aria-hidden>
            <span className="block h-full rounded-full bg-green" style={{ width: `${Math.min(100, Math.round((goodsNet / (d.free_delivery_threshold_paise ?? 1)) * 100))}%` }} />
          </span>
        </p>
      )}
      {children}
    </div>
  );
}
