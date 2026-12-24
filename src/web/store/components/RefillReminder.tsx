import { useEffect, useId, useState } from "react";
import { useCart } from "../cart";
import { dayMonth } from "../productInfo";

const DAYS = [7, 10, 15, 30];

/**
 * "Remind me on WhatsApp before it runs out" (design: inside the product page's Delivery box).
 * Ticking it pre-ticks refill reminders at checkout, where the customer gives the consent. The
 * reminder itself follows the shop's timing for this pack (`rule`); the day picker shows the dates
 * for other pack lengths and says so when they differ from the shop's.
 */
export function RefillReminder({ rule }: { rule: { days: number; lead_days: number } }) {
  const { meta, setMeta } = useCart();
  const id = useId();
  const options = DAYS.includes(rule.days) ? DAYS : [...DAYS, rule.days].sort((a, b) => a - b);
  const [days, setDays] = useState(rule.days);
  useEffect(() => setDays(rule.days), [rule.days]);
  const lead = Math.min(rule.lead_days, days - 1);

  return (
    <div className="flex flex-col gap-4 border-t border-line px-5 pt-5 pb-6">
      <label className="flex cursor-pointer items-start gap-3">
        <input type="checkbox" className="m-0 mt-[1px] h-5 w-5 flex-none accent-green" checked={!!meta.refill} onChange={(e) => setMeta({ refill: e.target.checked })} aria-describedby={`${id}-d`} />
        <span className="flex flex-col">
          <span className="text-[15px] font-medium text-ink">Remind me on WhatsApp before it runs out</span>
          <span id={`${id}-d`} className="text-[14px] text-muted">
            A reminder only. We never order or charge automatically.
          </span>
        </span>
      </label>
      <div className="flex flex-col gap-3 pl-8">
        <div className="flex flex-wrap items-center gap-3 text-[14px] text-ink-soft">
          <span id={`${id}-l`}>Pack lasts</span>
          <div className="flex items-center gap-3">
          <div className="flex overflow-hidden rounded-[4px] border border-edge" role="group" aria-labelledby={`${id}-l`}>
            {options.map((n, i) => (
              <button
                key={n}
                type="button"
                aria-pressed={n === days}
                aria-label={`${n} days`}
                onClick={() => setDays(n)}
                className={`h-[42px] min-w-[50px] px-3 text-[14px] font-semibold transition-colors ${i ? "border-l border-edge" : ""} ${n === days ? "bg-green text-white" : "bg-white text-ink hover:bg-mist"}`}
              >
                {n}
              </button>
            ))}
          </div>
          <span>days</span>
          </div>
        </div>
        <p className="m-0 text-[14px] text-ink-soft" aria-live="polite">
          Delivered {dayMonth(0)}, reminder on <strong className="font-semibold text-ink">{dayMonth(days - lead)}</strong>, finishes around {dayMonth(days)}.
          {days !== rule.days && ` We send this pack’s reminder after about ${rule.days - rule.lead_days} days; message us if yours lasts longer.`}
        </p>
      </div>
    </div>
  );
}
