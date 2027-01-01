import { useEffect } from "react";
import { storeApi } from "../../lib/api";
import { useCart } from "../cart";
import { PIN_RE } from "../hooks";

/** True the first time a key is seen in this browser session. Without storage nothing is counted. */
function firstTime(key: string): boolean {
  try {
    if (sessionStorage.getItem(key)) return false;
    sessionStorage.setItem(key, "1");
    return true;
  } catch {
    return false;
  }
}

/** Counts this session once by area, and once per PIN code the customer entered (admin: Visitor areas). */
export function VisitCounter() {
  const { pincode } = useCart().meta;
  useEffect(() => {
    if (firstTime("ps_visit")) storeApi.post("/visit", {}).catch(() => {});
  }, []);
  useEffect(() => {
    if (PIN_RE.test(pincode) && firstTime(`ps_visit_${pincode}`)) storeApi.post("/visit", { pincode }).catch(() => {});
  }, [pincode]);
  return null;
}
