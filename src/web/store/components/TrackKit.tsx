import { type ReactNode, useEffect, useId, useState } from "react";
import { Link } from "react-router";
import { storeApi } from "../../lib/api";
import { errorMessage } from "../hooks";
import type { Consents } from "../types";

/*
 * Pieces of the design's "Track" artboard (order tracking + WhatsApp preferences), shared by the
 * order, preferences, account and info pages so they speak the same visual language.
 */

/** Page headline (design: "Out for delivery today", 40px semibold). */
export const displayH1 = "m-0 text-[clamp(30px,3.2vw,40px)] leading-[1.1] font-semibold tracking-[-0.02em]";
/** Section heading (design: 20px semibold). */
export const displayH2 = "m-0 text-[20px] leading-tight font-semibold";

const BTN = "inline-flex min-h-12 items-center justify-center rounded-[4px] px-6 py-2.5 text-[15px] font-semibold no-underline transition-colors";
/** Buttons from the design: green filled, or an ink outline on white. Old names kept for the pages that use them. */
export const pill = {
  pink: `${BTN} bg-green text-white hover:bg-green-deep`,
  ink: `${BTN} bg-green text-white hover:bg-green-deep`,
  light: `${BTN} border border-ink bg-white text-ink hover:bg-mist`,
  outline: `${BTN} border border-ink bg-white text-ink hover:bg-mist`,
} as const;

/** Inline text link in the design (green, underlined). */
export const textLink = "text-green underline underline-offset-4 hover:text-green-deep";

const BAND_TONE = {
  green: "bg-white text-ink",
  pink: "bg-white text-ink",
  mist: "bg-mist text-ink",
} as const;

/** Page head with the store's gutters and shell (white in this design; the tone names are kept for callers). */
export function Band({ tone = "green", children, className = "", inner = "", tall = false }: { tone?: keyof typeof BAND_TONE; children: ReactNode; className?: string; inner?: string; tall?: boolean }) {
  return (
    <section className={`gutter pt-11 ${tall ? "pb-16" : "pb-10"} ${BAND_TONE[tone]} ${className}`}>
      <div className={`shell flex flex-col gap-8 ${inner}`}>{children}</div>
    </section>
  );
}

/** A whole-page message (expired link, not found…): headline, a line of text and buttons. */
export function NoticeBand({ title, children, actions, tone = "green" }: { title: ReactNode; children?: ReactNode; actions?: ReactNode; tone?: "green" | "pink" }) {
  return (
    <Band tone={tone} tall>
      <div className="flex max-w-[860px] flex-col items-start gap-4">
        <h1 className={displayH1}>{title}</h1>
        {children && <div className="m-0 max-w-[640px] text-[16px] text-ink-soft">{children}</div>}
        {actions && <div className="mt-3 flex flex-wrap gap-3">{actions}</div>}
      </div>
    </Band>
  );
}

const IST = "Asia/Kolkata";
const istYear = (d: Date) => d.toLocaleDateString("en-IN", { timeZone: IST, year: "numeric" });
const istDay = (d: Date) => d.toLocaleDateString("en-IN", { timeZone: IST, day: "numeric", month: "numeric", year: "numeric" });

/** "21 Dec, 6:12 pm" in India time (year added when it isn't this year). */
export function shortWhen(iso: string): string {
  const d = new Date(iso);
  const date = d.toLocaleDateString("en-IN", { timeZone: IST, day: "numeric", month: "short", ...(istYear(d) === istYear(new Date()) ? {} : { year: "numeric" }) });
  const time = d.toLocaleTimeString("en-IN", { timeZone: IST, hour: "numeric", minute: "2-digit" }).replace(/\s?(am|pm)$/i, (m) => ` ${m.trim().toLowerCase()}`);
  return `${date}, ${time}`;
}

export function isTodayIst(iso: string | null | undefined): boolean {
  return !!iso && istDay(new Date(iso)) === istDay(new Date());
}

/* ── WhatsApp preferences card ── */

const PREFS: { key: keyof Consents; label: string; sub: string; on: string; off: string }[] = [
  { key: "order_updates", label: "Order updates", sub: "Confirmed, out for delivery, delivered", on: "Order updates are on.", off: "Order updates are off." },
  { key: "reminders", label: "Refill reminders", sub: "One message before a pack runs out", on: "Refill reminders are on.", off: "Refill reminders are off." },
  { key: "marketing", label: "Offers", sub: "Occasional discounts from the shop", on: "Offers are on.", off: "Offers are off." },
];

const cardShell = "flex min-w-0 flex-[1_1_440px] flex-col gap-1 rounded-[6px] bg-mist px-[clamp(18px,2.6vw,34px)] pt-8 pb-7 text-ink";
const stopBtn = "mt-4 flex h-[52px] items-center justify-center rounded-[4px] border border-ink bg-white px-4 text-[15px] font-semibold text-ink no-underline hover:bg-sage aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-white";
const ROW = "border-t border-[#dcdfda]";

/** The design's on/off switch: 64×44 target, 36px track, white knob. */
function Switch({ on, label, describedBy, disabled, onChange }: { on: boolean; label: string; describedBy?: string; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      aria-describedby={describedBy}
      // aria-disabled (not disabled) while saving, so keyboard focus stays on the switch.
      aria-disabled={disabled || undefined}
      onClick={() => !disabled && onChange(!on)}
      className="h-11 w-16 flex-none cursor-pointer rounded-full border-0 bg-transparent px-0 py-1 aria-disabled:cursor-wait"
    >
      <span className={`flex h-9 w-16 rounded-full p-1 transition-colors motion-reduce:transition-none ${on ? "justify-end bg-green" : "justify-start bg-faint"}`}>
        <span className="h-7 w-7 rounded-full bg-white" />
      </span>
    </button>
  );
}

/**
 * "WhatsApp preferences" (design: Track artboard, right card). Each switch saves straight away
 * through POST /api/store/preferences (signed `t` link or the verified customer session).
 */
export function PrefsCard({ initial, token, className = "" }: { initial: Consents; token?: string | null; className?: string }) {
  const id = useId();
  const [on, setOn] = useState<Consents>(initial);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setOn(initial), [initial]);

  const save = async (next: Consents, done: string) => {
    const prev = on;
    setOn(next);
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const path = token ? `/preferences?t=${encodeURIComponent(token)}` : "/preferences";
      const r = await storeApi.post<{ consents: Consents; changed: boolean }>(path, next);
      setOn(r.consents);
      setSaved(done);
    } catch (e) {
      setOn(prev);
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const anyOn = PREFS.some((p) => on[p.key]);
  const hint = anyOn ? "You can also reply STOP to any message, STOP PROMO for offers only or STOP REMINDERS for reminders only." : "All messages are off. Check this page for order status. One-time login codes you ask for are still sent.";

  return (
    <section aria-labelledby={`${id}-h`} className={`${cardShell} ${className}`}>
      <h2 id={`${id}-h`} className={displayH2}>
        WhatsApp preferences
      </h2>
      <p className="mt-1.5 mb-3 text-[15px] text-ink-soft">Changes apply straight away, including to messages already queued.</p>
      {PREFS.map((p) => (
        <div key={p.key} className={`flex items-center justify-between gap-[18px] py-5 ${ROW}`}>
          <div className="min-w-0 text-[15px]">
            <strong className="block font-semibold">{p.label}</strong>
            <span id={`${id}-${p.key}`} className="text-ink-soft">
              {p.sub}
            </span>
          </div>
          <Switch on={on[p.key]} label={p.label} describedBy={`${id}-${p.key}`} disabled={busy} onChange={(v) => void save({ ...on, [p.key]: v }, v ? p.on : p.off)} />
        </div>
      ))}
      <button type="button" className={stopBtn} aria-disabled={busy || !anyOn || undefined} onClick={() => !busy && anyOn && void save({ order_updates: false, reminders: false, marketing: false }, "Done.")}>
        Stop all WhatsApp messages
      </button>
      {error && (
        <p className="m-0 pt-1.5 text-[15px] text-red-text" role="alert">
          {error}
        </p>
      )}
      <span role="status" className="pt-3 text-[15px] text-ink-soft">
        {saved && <strong className="font-semibold text-ink">{saved} </strong>}
        {hint}
      </span>
    </section>
  );
}

/** Same card when we don't know who the customer is yet (opened with an order link only). */
export function PrefsCardLocked({ signInHref, className = "" }: { signInHref: string; className?: string }) {
  const id = useId();
  return (
    <section aria-labelledby={`${id}-h`} className={`${cardShell} ${className}`}>
      <h2 id={`${id}-h`} className={displayH2}>
        WhatsApp preferences
      </h2>
      <p className="mt-1.5 mb-3 text-[15px] text-ink-soft">Choose which messages you get: order updates, refill reminders and offers.</p>
      {PREFS.map((p) => (
        <div key={p.key} className={`py-5 text-[15px] ${ROW}`}>
          <strong className="block font-semibold">{p.label}</strong>
          <span className="text-ink-soft">{p.sub}</span>
        </div>
      ))}
      <p className={`m-0 pt-5 text-[15px] text-ink-soft ${ROW}`}>Verify the mobile number on this order with a WhatsApp code to change these here.</p>
      <Link to={signInHref} className={stopBtn}>
        Verify my number
      </Link>
      <span className="pt-3 text-[15px] text-ink-soft">You can also reply STOP to any message.</span>
    </section>
  );
}
