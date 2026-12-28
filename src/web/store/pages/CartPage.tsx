import { Link } from "react-router";
import { rupees } from "../../lib/format";
import { Alert, ErrorState, Spinner } from "../components/bits";
import { CouponForm, DisplayH2, EmptyCart, ReceiptLines } from "../components/CartReceipt";
import { QuoteTotals } from "../components/OrderSummary";
import { PinChecker } from "../components/PinChecker";
import { MAX_LINE_QTY, useCart } from "../cart";
import { useStoreData } from "../config";
import { useDocumentMeta, useQuote } from "../hooks";

/**
 * The cart: items with quantities, coupon and totals (all priced by the server quote), then Checkout.
 * The header's Cart link opens this page; checkout shows the same lines again beside the form.
 */
export default function CartPage() {
  const { lines, meta, count } = useCart();
  const { config } = useStoreData();
  useDocumentMeta("Your cart");
  const maxQty = config?.checkout.max_qty_per_line ?? MAX_LINE_QTY;
  const { quote, error, loading, refresh, fresh, pricedCoupon } = useQuote(lines, { pincode: meta.pincode, coupon: meta.coupon, fulfillment: meta.fulfillment });

  if (!lines.length) return <EmptyCart />;
  const needsFix = !!quote && (quote.lines.some((l) => l.error) || lines.some((l) => !quote.lines.some((q) => q.variant_id === l.variant_id)));

  return (
    <div className="gutter flex-1 pt-9 pb-16">
      <div className="shell flex flex-col gap-7">
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
          <h1 className="m-0 text-[clamp(28px,2.6vw,34px)] leading-tight font-semibold tracking-[-0.015em]">
            Your cart <span className="text-[18px] font-normal text-muted">({count} item{count === 1 ? "" : "s"})</span>
          </h1>
          <Link to="/shop" className="py-2 text-[15px] font-medium text-ink underline underline-offset-4 hover:text-green">
            Keep shopping
          </Link>
        </div>

        <div className="flex flex-wrap items-start gap-x-12 gap-y-8">
          <section aria-label="Items in your cart" className="min-w-0 flex-[999_1_520px] border-t border-line pt-6">
            {!quote ? (
              error ? <ErrorState error={error} onRetry={() => void refresh()} title="Couldn't price your cart" /> : <Spinner label="Checking prices and stock…" />
            ) : (
              <ReceiptLines quote={quote} maxQty={maxQty} stale={loading} />
            )}
          </section>

          <aside aria-label="Order summary" className="box-border flex min-w-0 flex-[1_1_340px] flex-col gap-5 rounded-[6px] bg-mist p-[clamp(18px,2.5vw,28px)]">
            <DisplayH2>Order summary</DisplayH2>
            {meta.fulfillment === "delivery" && <PinChecker compact label="Delivery" />}
            {quote && (
              <>
                <CouponForm quote={quote} pricedCoupon={pricedCoupon} />
                <QuoteTotals quote={quote} stale={loading || !fresh} />
              </>
            )}
            {needsFix && <Alert tone="warn">Fix the items marked in your cart before checking out.</Alert>}
            <Link
              to="/checkout"
              className="flex min-h-[54px] items-center justify-center rounded-[4px] bg-green px-4 py-3 text-center text-[16px] font-semibold text-white no-underline transition-colors hover:bg-green-deep motion-reduce:transition-none"
            >
              Checkout{quote && !loading ? ` · ${rupees(quote.total_paise)}` : ""}
            </Link>
            <span className="text-[14px] leading-relaxed text-muted">Delivery details and payment come next. No account needed.</span>
          </aside>
        </div>
      </div>
    </div>
  );
}

