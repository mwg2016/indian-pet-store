import { useEffect, useId, useRef } from "react";
import { Link, useLocation } from "react-router";
import { rupees } from "../../lib/format";
import { MAX_LINE_QTY, useCart } from "../cart";
import { useStoreData } from "../config";
import { useQuote } from "../hooks";
import { Alert, ErrorState, Spinner } from "./bits";
import { ReceiptLines } from "./CartReceipt";
import { QuoteTotals } from "./OrderSummary";

/** The side cart: slides in from the right when a product is added. Mounted only while open, so it asks for a quote only then. */
export function CartDrawer() {
  const { drawerOpen } = useCart();
  return drawerOpen ? <Drawer /> : null;
}

function Drawer() {
  const { lines, meta, count, message, closeDrawer } = useCart();
  const { config } = useStoreData();
  const { pathname } = useLocation();
  const box = useRef<HTMLDialogElement>(null);
  const openedOn = useRef(pathname);
  const titleId = useId();
  const { quote, error, loading, refresh } = useQuote(lines, { pincode: meta.pincode, coupon: meta.coupon, fulfillment: meta.fulfillment }, 100);

  // A native modal dialog keeps the focus inside, closes on Escape and gives the focus back to the button that opened it.
  const close = () => box.current?.close();

  useEffect(() => {
    const d = box.current;
    if (d && !d.open) d.showModal();
    // The page behind stays where it is, without jumping sideways when its scrollbar goes.
    const root = document.documentElement;
    const before = { overflow: root.style.overflow, paddingRight: root.style.paddingRight };
    const bar = window.innerWidth - root.clientWidth;
    root.style.overflow = "hidden";
    if (bar > 0) root.style.paddingRight = `${bar}px`;
    return () => {
      Object.assign(root.style, before);
    };
  }, []);

  // Also closes when the page changes underneath (the browser's Back button).
  useEffect(() => {
    if (pathname !== openedOn.current) box.current?.close();
  }, [pathname]);

  const needsFix = !!quote && !loading && (quote.lines.some((l) => l.error) || lines.some((l) => !quote.lines.some((q) => q.variant_id === l.variant_id)));
  const button = "flex min-h-[50px] items-center justify-center rounded-[4px] border px-4 py-2.5 text-center text-[16px] font-semibold no-underline transition-colors motion-reduce:transition-none";

  return (
    <dialog
      ref={box}
      aria-labelledby={titleId}
      onClose={closeDrawer}
      onClick={(e) => {
        // A click on the dimmed page, or on any link in the cart, closes it.
        if (e.target === e.currentTarget || (e.target as Element).closest("a")) close();
      }}
      className="fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-none w-[min(430px,100vw)] max-w-none translate-x-0 border-0 bg-white p-0 font-sans text-[15px] leading-normal text-ink shadow-[-12px_0_32px_rgba(27,31,29,0.16)] transition-transform duration-200 ease-out backdrop:bg-black/40 motion-reduce:transition-none starting:translate-x-full"
    >
      <div className="flex h-full flex-col">
        <div className="flex items-center justify-between gap-4 border-b border-line py-3 pr-3 pl-5">
          <h2 id={titleId} className="m-0 text-[20px] leading-tight font-semibold">
            Your cart <span className="text-[15px] font-normal text-muted">({count} item{count === 1 ? "" : "s"})</span>
          </h2>
          <button type="button" onClick={close} aria-label="Close cart" className="flex h-11 w-11 items-center justify-center rounded-[4px] border-0 bg-transparent text-ink hover:bg-mist">
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="M3 3l12 12M15 3L3 15" />
            </svg>
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain px-5 py-5">
          {!lines.length ? (
            <p className="m-0 py-10 text-center text-ink-soft">Your cart is empty.</p>
          ) : !quote ? (
            error ? <ErrorState error={error} onRetry={() => void refresh()} title="Couldn't price your cart" /> : <Spinner label="Checking prices and stock…" />
          ) : (
            <>
              <ReceiptLines quote={quote} maxQty={config?.checkout.max_qty_per_line ?? MAX_LINE_QTY} stale={loading} />
              <QuoteTotals quote={quote} stale={loading} />
              {needsFix && <Alert tone="warn">Fix the items marked in your cart before checking out.</Alert>}
            </>
          )}
        </div>

        <div className="flex flex-col gap-2.5 border-t border-line px-5 pt-4 pb-[max(16px,env(safe-area-inset-bottom))]">
          {lines.length > 0 ? (
            <>
              <Link to="/checkout" className={`${button} border-green bg-green text-white hover:bg-green-deep`}>
                Checkout{quote && !loading ? ` · ${rupees(quote.total_paise)}` : ""}
              </Link>
              <Link to="/cart" className={`${button} border-ink bg-white text-ink hover:bg-sage`}>
                View cart
              </Link>
            </>
          ) : (
            <button type="button" onClick={close} className={`${button} border-green bg-green text-white hover:bg-green-deep`}>
              Keep shopping
            </button>
          )}
        </div>
      </div>
      {/* The page's own announcements cannot be heard while this dialog is open. */}
      <div className="sr-only" role="status" aria-live="polite">{message}</div>
    </dialog>
  );
}
