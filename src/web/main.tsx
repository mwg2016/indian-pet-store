import { lazy, StrictMode, Suspense, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider, useRouteError } from "react-router";
// Design fonts, served from our own domain (no third-party font requests).
import "@fontsource/figtree/400.css";
import "@fontsource/figtree/500.css";
import "@fontsource/figtree/600.css";
import "@fontsource/figtree/700.css";
import { startClarity } from "./store/clarity";
import "./styles.css";

// Storefront and admin are separate bundles; customers never download admin code.
const StoreApp = lazy(() => import("./store/StoreApp"));
const AdminApp = lazy(() => import("./admin/AdminApp"));

function Loading() {
  return (
    <div className="flex min-h-[50vh] items-center justify-center text-stone-500" role="status" aria-live="polite">
      <span className="h-6 w-6 animate-spin rounded-full border-2 border-brand-600 border-t-transparent" aria-hidden />
      <span className="sr-only">Loading…</span>
    </div>
  );
}

const STALE_CHUNK = /dynamically imported module|Importing a module script failed|error loading dynamically imported module/i;

/** Shown instead of a blank/technical page when something on a page fails to render. */
function AppError() {
  const error = useRouteError();
  const message = error instanceof Error ? error.message : String(error ?? "");
  // A new version was deployed while this tab was open, so its old code files are gone: reload once.
  const stale = STALE_CHUNK.test(message);
  useEffect(() => {
    if (!stale) return;
    try {
      const last = Number(sessionStorage.getItem("ps_stale_reload") || 0);
      if (Date.now() - last < 30_000) return; // already tried; avoid a reload loop
      sessionStorage.setItem("ps_stale_reload", String(Date.now()));
    } catch {
      return;
    }
    window.location.reload();
  }, [stale]);
  const home = window.location.pathname.startsWith("/admin") ? "/admin" : "/";
  return (
    <div className="mx-auto flex min-h-[60vh] max-w-md flex-col items-center justify-center gap-3 p-6 text-center" role="alert">
      <h1 className="text-xl font-semibold">{stale ? "A newer version is available" : "Something went wrong"}</h1>
      <p className="text-sm text-stone-600">
        {stale ? "The site was updated while this page was open. Reload to continue." : "Please reload the page. If it keeps happening, let us know what you were doing."}
      </p>
      <div className="flex gap-2">
        <button className="btn-primary" onClick={() => window.location.reload()}>Reload page</button>
        <a className="btn-secondary" href={home}>Go to home</a>
      </div>
    </div>
  );
}

// Before the router: on Back, recording has to stop before the router renders a private page.
startClarity();

const router = createBrowserRouter([
  { path: "/admin/*", element: <Suspense fallback={<Loading />}><AdminApp /></Suspense>, errorElement: <AppError /> },
  { path: "/*", element: <Suspense fallback={<Loading />}><StoreApp /></Suspense>, errorElement: <AppError /> },
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
