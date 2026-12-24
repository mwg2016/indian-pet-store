import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ApiError, storeApi } from "../../lib/api";
import { istDate, ORDER_STATUS_LABEL, rupees } from "../../lib/format";
import { Alert, describedBy, ErrorState, Spinner } from "../components/bits";
import { Band, displayH1, displayH2, pill } from "../components/TrackKit";
import { Turnstile } from "../components/Turnstile";
import { normalizeIndianMobile } from "../checkout-utils";
import { useStoreData } from "../config";
import { errorMessage, useDocumentMeta, useFetch } from "../hooks";
import type { MeResponse } from "../types";

const RESEND_SECONDS = 30;

/** Inputs as on the checkout: 48px tall, 1px border, radius 4. */
const field = "h-12 w-full min-w-0 rounded-[4px] border border-edge bg-white px-4 text-[15px] text-ink placeholder:text-faint focus:border-green focus:outline-none";
const fieldLabel = "mb-2 block text-[14px] font-medium text-ink";
const cta = "flex min-h-[52px] w-full items-center justify-center rounded-[4px] bg-green px-4 text-[16px] font-semibold text-white hover:bg-green-deep disabled:opacity-60";

function statusTone(status: string) {
  if (["cancelled", "returned"].includes(status)) return "bg-line text-ink-soft";
  if (["delivered", "completed"].includes(status)) return "bg-green-soft text-green";
  if (status === "pending_payment") return "bg-peach text-red-text";
  return "bg-mist text-ink";
}

export default function AccountPage() {
  useDocumentMeta("Track your order");
  const me = useFetch("me", () => storeApi.get<MeResponse>("/me"));
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const next = params.get("next");

  // After verifying, jump back to the order the customer was trying to open (with its signed link).
  useEffect(() => {
    if (!me.data?.customer || !next || !next.startsWith("/order/")) return;
    const number = next.split("/")[2]?.split("?")[0];
    const match = me.data.orders?.find((o) => o.order_number === number);
    navigate(match?.order_url ?? next, { replace: true });
  }, [me.data, next, navigate]);

  if (me.loading && !me.data)
    return (
      <div className="gutter py-16">
        <Spinner label="Loading…" />
      </div>
    );
  if (me.error)
    return (
      <div className="gutter py-10">
        <ErrorState error={me.error} onRetry={me.reload} />
      </div>
    );
  if (!me.data?.customer) return <OtpLogin onVerified={() => void me.reload()} />;

  const { customer, orders = [] } = me.data;
  return (
    <>
      <Band tone="green">
        <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-5">
          <div className="min-w-0">
            <h1 className={displayH1}>Your orders</h1>
            <p className="mt-2.5 mb-0 text-[16px] text-ink-soft">
              Signed in as {customer.name} · {customer.phone}
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Link to="/preferences" className={pill.pink}>
              WhatsApp preferences
            </Link>
            <button
              type="button"
              className={pill.light}
              onClick={async () => {
                await storeApi.post("/me/logout", {}).catch(() => undefined);
                await me.reload();
              }}
            >
              Sign out
            </button>
          </div>
        </div>
      </Band>
      <section className="gutter pt-12 pb-[72px]" aria-labelledby="orders-h">
        <div className="shell flex flex-col gap-[22px]">
          <h2 id="orders-h" className={displayH2}>
            {orders.length ? "Pick an order to track" : "No orders yet"}
          </h2>
          {orders.length === 0 ? (
            <div className="flex flex-col items-start gap-4">
              <p className="m-0 text-ink-soft">Orders placed with this number will show up here.</p>
              <Link to="/shop" className={pill.ink}>
                Start shopping
              </Link>
            </div>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-3 p-0">
              {orders.map((o) => (
                <li key={o.order_number}>
                  <Link to={o.order_url} className="group flex flex-wrap items-center gap-x-6 gap-y-2 rounded-[6px] border border-line bg-white px-[clamp(16px,2.4vw,28px)] py-5 text-ink no-underline hover:border-edge hover:bg-mist">
                    <div className="min-w-0 flex-[1_1_280px]">
                      <strong className="block text-[18px] leading-tight font-semibold">{o.order_number}</strong>
                      <span className="block text-[15px] text-muted">
                        {o.placed_at ? `Placed ${istDate(o.placed_at)}` : "Not placed yet"}
                        {o.items_summary && ` · ${o.items_summary}`}
                      </span>
                    </div>
                    <span className={`badge ${statusTone(o.status)}`}>{ORDER_STATUS_LABEL[o.status] ?? o.status.replace(/_/g, " ")}</span>
                    <strong className="min-w-[80px] text-right text-[16px] font-semibold">{rupees(o.total_paise)}</strong>
                    <span className="text-[15px] text-green underline underline-offset-4 group-hover:text-green-deep">Track order</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </>
  );
}

function OtpLogin({ onVerified }: { onVerified: () => void }) {
  const { config } = useStoreData();
  const [step, setStep] = useState<"phone" | "code">("phone");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [devCode, setDevCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [token, setToken] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const request = async () => {
    setError(null);
    const p = normalizeIndianMobile(phone);
    if (!p) {
      setError("Enter a valid 10-digit Indian mobile number");
      return;
    }
    if (config?.turnstile_site_key && !token) {
      setError("Please complete the security check.");
      return;
    }
    setBusy(true);
    try {
      const r = await storeApi.post<{ sent: boolean; expires_in_minutes: number; dev_code?: string }>("/otp/request", { phone: p, turnstile_token: token ?? undefined });
      setDevCode(r.dev_code ?? null);
      setStep("code");
      setCode("");
      setCooldown(RESEND_SECONDS);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
      setToken(null); // Turnstile tokens are single-use
      setResetKey((k) => k + 1);
    }
  };

  const verify = async () => {
    setError(null);
    if (!/^\d{6}$/.test(code)) {
      setError("Enter the 6-digit code");
      return;
    }
    setBusy(true);
    try {
      await storeApi.post("/otp/verify", { phone: normalizeIndianMobile(phone), code });
      onVerified();
    } catch (e) {
      setError(e instanceof ApiError && e.code === "RATE_LIMITED" ? `${e.message}` : errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Band tone="green" tall>
      <div className="flex flex-wrap items-start gap-x-[72px] gap-y-8">
        <div className="flex min-w-0 flex-[1_1_440px] flex-col gap-3">
          <h1 className={displayH1}>Track your order</h1>
          <p className="m-0 max-w-[560px] text-[16px] text-ink-soft">Enter the mobile number you ordered with. We'll send a one-time code on WhatsApp, then show all your orders.</p>
          <p className="m-0 max-w-[560px] text-[15px] text-muted">Have an order link from WhatsApp? Open it directly to track your order. No sign-in needed.</p>
        </div>
        <div className="min-w-0 flex-[1_1_380px] rounded-[6px] bg-mist px-[clamp(18px,3vw,34px)] py-8 text-ink">
          {step === "phone" ? (
            <form
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                void request();
              }}
              className="flex flex-col gap-4"
            >
              <div>
                <label htmlFor="otp-phone" className={fieldLabel}>
                  Mobile number used for your orders
                </label>
                <div className="flex">
                  <span className="inline-flex items-center rounded-l-[4px] border border-r-0 border-edge bg-sage px-3.5 text-[15px] text-ink-soft">+91</span>
                  <input id="otp-phone" type="tel" inputMode="tel" autoComplete="tel-national" className={`${field} rounded-l-none`} value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={16} placeholder="98765 43210" aria-invalid={!!error} aria-describedby={describedBy("otp-phone", error)} autoFocus />
                </div>
                {error && (
                  <p id="otp-phone-err" className="mt-1.5 mb-0 text-[14px] text-red-text">
                    {error}
                  </p>
                )}
              </div>
              <Turnstile siteKey={config?.turnstile_site_key} onToken={setToken} resetKey={resetKey} />
              <button className={cta} disabled={busy}>
                {busy ? "Sending…" : "Send code on WhatsApp"}
              </button>
            </form>
          ) : (
            <form
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                void verify();
              }}
              className="flex flex-col gap-4"
            >
              <p className="m-0 text-ink-soft" aria-live="polite">
                If <strong className="text-ink">{normalizeIndianMobile(phone)?.replace("+91", "+91 ")}</strong> has orders with us, you'll receive a 6-digit code on WhatsApp shortly.
              </p>
              {devCode && (
                <Alert tone="info">
                  Development mode: your code is <strong className="font-mono">{devCode}</strong>
                </Alert>
              )}
              <div>
                <label htmlFor="otp-code" className={fieldLabel}>
                  6-digit code
                </label>
                <input id="otp-code" className={`${field} text-center font-mono text-xl tracking-[0.5em]`} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))} aria-invalid={!!error} aria-describedby={describedBy("otp-code", error)} autoFocus />
                {error && (
                  <p id="otp-code-err" className="mt-1.5 mb-0 text-[14px] text-red-text">
                    {error}
                  </p>
                )}
              </div>
              {cooldown <= 0 && <Turnstile siteKey={config?.turnstile_site_key} onToken={setToken} resetKey={resetKey} />}
              <button className={cta} disabled={busy || code.length !== 6}>
                {busy ? "Verifying…" : "Verify and continue"}
              </button>
              <div className="flex items-center justify-between gap-3">
                <button
                  type="button"
                  className="min-h-11 font-semibold text-ink underline underline-offset-2"
                  onClick={() => {
                    setStep("phone");
                    setError(null);
                    setDevCode(null);
                  }}
                >
                  Change number
                </button>
                <button type="button" className="min-h-11 font-semibold text-green underline underline-offset-2 disabled:text-faint disabled:no-underline" disabled={cooldown > 0 || busy} onClick={() => void request()}>
                  {cooldown > 0 ? `Resend in ${cooldown}s` : "Resend code"}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </Band>
  );
}
