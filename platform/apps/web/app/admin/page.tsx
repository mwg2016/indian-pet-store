import type { Metadata } from "next";
import { AdminStats, VisitBeacon } from "../live";

export const dynamic = "force-static";
export const metadata: Metadata = { title: "Admin", robots: { index: false, follow: false } };

export default function AdminHome() {
  return (
    <main className="mx-auto max-w-3xl px-4 py-10">
      <VisitBeacon page="admin" />
      <p className="text-xs font-semibold uppercase tracking-wide text-brand-700">Phase 0 spike · no sign-in yet</p>
      <h1 className="mt-1 text-2xl font-bold">Store admin</h1>
      <p className="mb-6 mt-1 text-sm text-stone-600">Static shell; the numbers below are read from D1 through the Hono API and a shared core service.</p>
      <AdminStats />
    </main>
  );
}
