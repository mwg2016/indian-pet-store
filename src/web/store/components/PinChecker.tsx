import { useCallback, useEffect, useId, useRef, useState } from "react";
import { storeApi } from "../../lib/api";
import { rupees } from "../../lib/format";
import { useCart } from "../cart";
import { useStoreData } from "../config";
import { errorMessage, PIN_RE } from "../hooks";
import type { PincodeResult } from "../types";
import { countPin } from "./VisitCounter";

/** One short sentence about a zone: its delivery time, fee and cash on delivery. */
export function zoneSummary(zone: NonNullable<PincodeResult["zone"]>, codEnabled: boolean): string {
  const when = zone.estimated_window ? `${zone.estimated_window.replace(/\.$/, "")}.` : "We deliver here.";
  const fee = zone.fee_paise === 0 ? "Free delivery." : `Delivery ${rupees(zone.fee_paise)}${zone.free_delivery_threshold_paise != null ? `, free above ${rupees(zone.free_delivery_threshold_paise)}` : ""}.`;
  const cod = codEnabled && zone.cod_available ? "Cash on delivery available." : "Pay online for this area.";
  return `${when} ${fee} ${cod}`;
}

/**
 * Check delivery for a PIN code (design: the product page's Delivery box and the home page's
 * "Do we deliver to you?"). A serviceable PIN is remembered: the header shows it and checkout pre-fills it.
 */
/** `big`: the home page's version (48 px field, 6 px corners, a row at most 420 px wide, page-size text). */
export function PinChecker({ compact = false, className = "", label = "Check delivery to your PIN code", solid = false, hideLabel = false, big = false }: { compact?: boolean; className?: string; label?: string; solid?: boolean; hideLabel?: boolean; big?: boolean }) {
  const { meta, setMeta } = useCart();
  const { config } = useStoreData();
  const id = useId();
  const [pin, setPin] = useState(meta.pincode);
  const [checked, setChecked] = useState<string | null>(null);
  const [result, setResult] = useState<PincodeResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  const check = useCallback(
    async (value: string) => {
      const my = ++seq.current;
      setErr(null);
      setResult(null);
      setChecked(null);
      if (!PIN_RE.test(value)) {
        setErr("Enter a valid 6-digit PIN code.");
        return;
      }
      setBusy(true);
      try {
        const r = await storeApi.get<PincodeResult>(`/pincode/${value}`);
        if (my !== seq.current) return;
        setResult(r);
        setChecked(value);
        if (r.serviceable) setMeta({ pincode: value });
        // Not remembered for checkout, but the shop wants to know where it is asked to deliver (admin: Visitor areas).
        else countPin(value);
      } catch (e) {
        if (my === seq.current) setErr(errorMessage(e));
      } finally {
        if (my === seq.current) setBusy(false);
      }
    },
    [setMeta],
  );

  // A remembered PIN (from an earlier check here or in the header) is checked straight away.
  useEffect(() => {
    if (PIN_RE.test(meta.pincode) && meta.pincode !== checked) {
      setPin(meta.pincode);
      void check(meta.pincode);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meta.pincode]);

  const zone = result?.serviceable ? result.zone : undefined;
  return (
    <div className={`${compact ? "" : "rounded-[6px] border border-line p-4"} ${className}`}>
      <form
        className="flex flex-col gap-2.5"
        onSubmit={(e) => {
          e.preventDefault();
          void check(pin);
        }}
      >
        <label htmlFor={id} className={hideLabel ? "sr-only" : big ? "font-semibold text-ink" : "text-[14px] font-semibold text-ink"}>
          {label}
        </label>
        <div className={`flex gap-2.5 ${big ? "max-w-[420px]" : ""}`}>
          <input
            id={id}
            className={`min-w-0 flex-1 border bg-white px-3.5 text-ink focus:border-green focus:outline-none aria-[invalid=true]:border-red-text ${big ? "h-12 rounded-[6px] border-field text-[16px] placeholder:text-muted" : "h-[46px] rounded-[4px] border-edge text-[15px] placeholder:text-faint"}`}
            inputMode="numeric"
            autoComplete="postal-code"
            maxLength={6}
            placeholder="6-digit PIN code"
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
            aria-invalid={!!err}
            aria-describedby={`${id}-result`}
          />
          <button
            className={`shrink-0 font-semibold transition-colors disabled:opacity-60 ${big ? "rounded-[6px] px-[22px]" : "h-[46px] rounded-[4px] px-5 text-[14px]"} ${solid ? "bg-green text-white hover:bg-green-deep" : "border border-ink bg-white text-ink hover:bg-mist"}`}
            disabled={busy}
          >
            {busy ? "Checking…" : "Check"}
          </button>
        </div>
      </form>
      <div id={`${id}-result`} role="status" aria-live="polite" className={big ? "mt-2.5 min-h-6" : "mt-2.5 text-[14px] leading-snug empty:mt-0"}>
        {err && <p className="m-0 text-red-text">{err}</p>}
        {zone && <p className="m-0 text-green-mid">{zoneSummary(zone, !!config?.checkout.cod_enabled)}</p>}
        {result && !result.serviceable && (
          <p className="m-0 text-red-text">
            We don’t deliver to {checked} yet.{config?.checkout.pickup_enabled ? " You can still pick up from the shop." : ""}
          </p>
        )}
      </div>
    </div>
  );
}
