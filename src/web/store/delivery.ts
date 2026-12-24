import { storeApi } from "../lib/api";
import { rupees } from "../lib/format";
import { useCart } from "./cart";
import { PIN_RE, useFetch } from "./hooks";
import type { PincodeResult, StoreConfig } from "./types";

/** Delivery zone of the PIN the shopper last checked (PinChecker remembers it in the cart meta). */
export function useRememberedZone() {
  const { meta } = useCart();
  const pin = PIN_RE.test(meta.pincode) ? meta.pincode : null;
  const { data } = useFetch(pin ? `pin:${pin}` : null, () => storeApi.get<PincodeResult>(`/pincode/${pin}`));
  return pin && data?.serviceable && data.zone ? { pin, zone: data.zone } : null;
}
export type RememberedZone = ReturnType<typeof useRememberedZone>;

/**
 * The top bar's promise, built only from what the delivery zones and settings say: the shopper's own
 * area when their PIN is known, otherwise a summary that stays true for every area.
 */
export function topBarText(config: StoreConfig | null, remembered: RememberedZone): string | null {
  if (!config) return null;
  const parts: string[] = [];
  const codOn = config.checkout.cod_enabled;
  if (remembered) {
    const z = remembered.zone;
    if (z.fee_paise === 0) parts.push(`Free delivery to ${remembered.pin}.`);
    else if (z.free_delivery_threshold_paise != null) parts.push(`Free delivery to ${remembered.pin} on orders above ${rupees(z.free_delivery_threshold_paise)}.`);
    if (codOn && z.cod_available) parts.push("Cash on delivery available.");
  } else if (config.delivery) {
    const d = config.delivery;
    if (d.free_from_paise != null) parts.push(d.free_everywhere_same ? `Free delivery on orders above ${rupees(d.free_from_paise)}.` : `Free delivery from ${rupees(d.free_from_paise)}, depending on your area.`);
    if (d.cod === "all") parts.push("Cash on delivery available.");
    else if (d.cod === "some") parts.push("Cash on delivery in some areas.");
  }
  return parts.length ? parts.join(" ") : null;
}

/** "UPI, cards, net banking and cash on delivery", from the payment settings. */
export function paymentMethodsText(config: StoreConfig | null): string | null {
  if (!config) return null;
  const online = config.checkout.razorpay_enabled;
  const cod = config.checkout.cod_enabled && config.delivery?.cod !== "none";
  if (online && cod) return "UPI, cards, net banking and cash on delivery";
  if (online) return "UPI, cards and net banking";
  if (cod) return "Cash on delivery";
  return null;
}
