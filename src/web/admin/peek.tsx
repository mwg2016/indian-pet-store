import { type ReactNode, useCallback, useEffect, useRef } from "react";
import { Link, type Location, useLocation, useNavigate } from "react-router";
import { Icon } from "./icons";

/**
 * Campaigns open in a panel on the right, over the page you are on, instead of replacing it. Orders,
 * customers, products, prescriptions and reminders always open as full pages. The address bar shows the record's own URL, so reloading or sharing
 * the link gives the full page, and Ctrl/Cmd-click still opens a new tab. Back, Esc or × closes the panel.
 */

/** Record pages that open in the panel (everything else, "new" pages included, is a full page). */
export const PEEK_PATH = /^\/admin\/campaigns\/\d+\/?$/;

export interface PeekState {
  /** The page underneath the panel. */
  peekFrom: Location;
  /** How many history entries the panel has added (Close goes back that many). */
  peekDepth: number;
}

/** The page under an open panel, if one is open. */
export function peekBackground(loc: Location): Location | null {
  const st = loc.state as Partial<PeekState> | null;
  return st?.peekFrom && PEEK_PATH.test(loc.pathname) ? st.peekFrom : null;
}

function nextState(loc: Location): PeekState {
  const st = loc.state as Partial<PeekState> | null;
  const open = peekBackground(loc);
  return { peekFrom: open ?? loc, peekDepth: open ? (st?.peekDepth ?? 1) + 1 : 1 };
}

/** Click handler (capture phase) that sends plain clicks on record links to the panel. */
export function usePeekLinks() {
  const loc = useLocation();
  const navigate = useNavigate();
  return useCallback(
    (e: React.MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element).closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download") || a.dataset.full !== undefined) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin || !PEEK_PATH.test(url.pathname)) return;
      // Stops the link's own navigation too (React Router skips links whose click was prevented).
      e.preventDefault();
      navigate(url.pathname + url.search + url.hash, { state: nextState(loc) });
    },
    [loc, navigate],
  );
}

/** For rows and buttons that open a record in code. */
export function usePeek() {
  const loc = useLocation();
  const navigate = useNavigate();
  return useCallback((to: string) => (PEEK_PATH.test(to) ? navigate(to, { state: nextState(loc) }) : navigate(to)), [loc, navigate]);
}

export function PeekPanel({ children }: { children: ReactNode }) {
  const loc = useLocation();
  const navigate = useNavigate();
  const panel = useRef<HTMLDivElement>(null);
  const depth = Math.max(1, (loc.state as Partial<PeekState> | null)?.peekDepth ?? 1);
  const close = useCallback(() => navigate(-depth), [navigate, depth]);

  // Focus the panel, keep the page behind it still, and give focus back when it closes.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    panel.current?.focus({ preventScroll: true });
    const html = document.documentElement;
    const overflow = html.style.overflow;
    html.style.overflow = "hidden";
    return () => {
      html.style.overflow = overflow;
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  // A new record in the same panel starts at its top.
  useEffect(() => {
    panel.current?.querySelector("[data-peek-scroll]")?.scrollTo(0, 0);
  }, [loc.pathname]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // Esc inside a dialog opened from the record closes that dialog, not the panel.
      const t = e.target as Element | null;
      if (t?.closest?.("dialog") || (t?.closest?.('[role="dialog"]') && t.closest('[role="dialog"]') !== panel.current)) return;
      close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [close]);

  return (
    <>
      <div className="fixed inset-0 z-40 bg-ink/35" aria-hidden="true" onClick={close} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label="Record"
        tabIndex={-1}
        className="peek-in fixed inset-y-0 right-0 z-[45] flex w-[min(1040px,100vw)] flex-col bg-mist shadow-[-12px_0_40px_rgba(27,31,29,0.18)] outline-none"
      >
        <div className="flex items-center justify-between gap-3 border-b border-line bg-white px-[clamp(16px,2.6vw,36px)] py-2">
          <Link to={loc.pathname + loc.search} state={null} data-full="" className="inline-flex min-h-11 items-center gap-1.5 font-semibold text-green underline underline-offset-4">
            Open full page
          </Link>
          <button type="button" onClick={close} className="inline-flex h-11 w-11 items-center justify-center rounded-[10px] text-ink hover:bg-mist" aria-label="Close panel">
            <Icon name="close" size={20} />
          </button>
        </div>
        <div data-peek-scroll className="min-h-0 flex-1 overflow-y-auto px-[clamp(16px,2.6vw,36px)] pt-6 pb-11">
          {children}
        </div>
      </div>
    </>
  );
}
