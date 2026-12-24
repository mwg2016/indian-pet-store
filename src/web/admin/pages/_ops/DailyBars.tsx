/**
 * Single-series column chart (one value per IST day). Follows the dataviz mark specs:
 * columns ≤ 24px with a 4px rounded data-end and square baseline, hairline recessive grid,
 * per-bar hover/focus tooltip, no legend (one series — the title says what is plotted),
 * and a table view so nothing depends on the chart alone.
 */
import { useMemo, useState } from "react";
import { istDayLabel } from "./common";

export interface DayPoint {
  day: string; // YYYY-MM-DD (IST)
  value: number;
  detail?: string; // extra line for the tooltip/table, e.g. "4 orders"
}

function niceMax(v: number) {
  if (v <= 0) return 1;
  const exp = Math.pow(10, Math.floor(Math.log10(v)));
  const f = v / exp;
  const step = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return step * exp;
}

export function DailyBars({ points, format, axisFormat, title, height = 180 }: { points: DayPoint[]; format: (v: number) => string; axisFormat: (v: number) => string; title: string; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);
  const max = useMemo(() => niceMax(Math.max(0, ...points.map((p) => p.value))), [points]);
  const ticks = [0, max / 2, max];
  const best = points.reduce((b, p, i) => (p.value > (points[b]?.value ?? -1) ? i : b), 0);
  const labelEvery = Math.max(1, Math.ceil(points.length / 8));

  return (
    <figure className="m-0">
      <figcaption className="sr-only">{title}</figcaption>
      <div className="flex gap-2">
        {/* y-axis */}
        <div className="relative w-12 shrink-0 text-right text-sm text-muted" style={{ height }} aria-hidden>
          {ticks.map((t) => (
            <span key={t} className="absolute right-0 -translate-y-1/2 tabular-nums" style={{ top: height - (t / max) * height }}>
              {axisFormat(t)}
            </span>
          ))}
        </div>
        <div className="relative min-w-0 flex-1">
          {/* hairline grid */}
          <div className="pointer-events-none absolute inset-x-0 top-0" style={{ height }} aria-hidden>
            {ticks.map((t) => (
              <div key={t} className="absolute inset-x-0 border-t border-stone-200" style={{ top: height - (t / max) * height }} />
            ))}
          </div>
          <div className="relative flex items-end" style={{ height }} role="list" aria-label={title} onMouseLeave={() => setHover(null)}>
            {points.map((p, i) => {
              const h = p.value > 0 ? Math.max(2, (p.value / max) * height) : 0;
              return (
                <div
                  key={p.day}
                  role="listitem"
                  tabIndex={0}
                  aria-label={`${istDayLabel(p.day)}: ${format(p.value)}${p.detail ? `, ${p.detail}` : ""}`}
                  className="group relative flex h-full flex-1 items-end justify-center outline-none"
                  onMouseEnter={() => setHover(i)}
                  onFocus={() => setHover(i)}
                  onBlur={() => setHover(null)}
                >
                  <div
                    className={`w-full max-w-6 rounded-t-[4px] transition-opacity ${hover != null && hover !== i ? "opacity-60" : ""}`}
                    style={{ height: h, background: "var(--color-brand-600)", marginInline: 1 }}
                  />
                  {i === best && p.value > 0 && hover == null && points.length > 1 && (
                    <span className="pointer-events-none absolute whitespace-nowrap text-sm font-semibold text-ink tabular-nums" style={{ bottom: h + 4 }}>
                      {format(p.value)}
                    </span>
                  )}
                  {hover === i && (
                    <div className="pointer-events-none absolute z-10 whitespace-nowrap rounded-md bg-stone-900 px-2 py-1 text-xs text-white shadow-lg" style={{ bottom: Math.min(h + 8, height - 8) }}>
                      <div className="font-semibold">{istDayLabel(p.day)}</div>
                      <div className="tabular-nums">{format(p.value)}</div>
                      {p.detail && <div className="text-stone-300">{p.detail}</div>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {/* x-axis */}
          <div className="mt-1 flex text-sm text-muted" aria-hidden>
            {points.map((p, i) => (
              <span key={p.day} className="flex-1 text-center">
                {i % labelEvery === 0 || i === points.length - 1 ? istDayLabel(p.day) : ""}
              </span>
            ))}
          </div>
        </div>
      </div>
      <button type="button" className="mt-2 text-xs font-medium text-brand-700 hover:underline" aria-expanded={showTable} onClick={() => setShowTable((x) => !x)}>
        {showTable ? "Hide table" : "Show as table"}
      </button>
      {showTable && (
        <table className="mt-2 w-full text-left">
          <thead className="text-muted">
            <tr>
              <th scope="col" className="py-1">Day (IST)</th>
              <th scope="col" className="py-1 text-right">Value</th>
              <th scope="col" className="py-1 text-right">Detail</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {points.map((p) => (
              <tr key={p.day}>
                <td className="py-1">{istDayLabel(p.day)}</td>
                <td className="py-1 text-right tabular-nums">{format(p.value)}</td>
                <td className="py-1 text-right text-stone-500">{p.detail ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </figure>
  );
}
