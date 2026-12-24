import { useEffect, useRef, useState } from "react";
import { loadScript } from "../scripts";

/**
 * Cloudflare Turnstile. Rendered only when the store config exposes a site key; the Worker skips
 * verification when no secret is configured (local dev). `resetKey` forces a fresh token after a
 * failed submit (tokens are single-use).
 */
export function Turnstile({ siteKey, onToken, resetKey = 0 }: { siteKey: string | null | undefined; onToken: (t: string | null) => void; resetKey?: number }) {
  const el = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const cb = useRef(onToken);
  cb.current = onToken;
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!siteKey || !el.current) return;
    let cancelled = false;
    loadScript("https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit")
      .then(() => {
        if (cancelled || !el.current || !window.turnstile) return;
        widget.current = window.turnstile.render(el.current, {
          sitekey: siteKey,
          size: "flexible",
          callback: (t: string) => cb.current(t),
          "expired-callback": () => cb.current(null),
          "error-callback": () => cb.current(null),
        });
      })
      .catch((e: Error) => setError(e.message));
    return () => {
      cancelled = true;
      if (widget.current && window.turnstile) window.turnstile.remove(widget.current);
      widget.current = null;
    };
  }, [siteKey]);

  useEffect(() => {
    if (resetKey && widget.current && window.turnstile) {
      window.turnstile.reset(widget.current);
      cb.current(null);
    }
  }, [resetKey]);

  if (!siteKey) return null;
  return (
    <div>
      <div ref={el} className="min-h-[65px]" />
      {error && (
        <p className="mt-1.5 mb-0 text-[15px] font-semibold text-red-text" role="alert">
          The security check couldn’t load. Check your connection and reload the page.
        </p>
      )}
    </div>
  );
}
