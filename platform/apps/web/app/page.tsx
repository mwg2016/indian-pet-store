import { ApiStatus, VisitBeacon } from "./live";

// Built once at deploy time; no per-request rendering.
export const dynamic = "force-static";

const SAMPLE = [
  { name: "[Sample] Adult dog food 3 kg", note: "Placeholder product" },
  { name: "[Sample] Cat litter 5 kg", note: "Placeholder product" },
  { name: "[Sample] Chew toy", note: "Placeholder product" },
];

export default function StoreHome() {
  return (
    <main className="mx-auto max-w-5xl px-4 py-10">
      <VisitBeacon page="store" />
      <p className="text-xs font-semibold uppercase tracking-wide text-brand-700">Phase 0 spike</p>
      <h1 className="mt-1 text-3xl font-bold">Pet food, supplies &amp; care</h1>
      <p className="mt-2 text-stone-600">Static page served by Next.js on Cloudflare Workers. Prices and stock load live from the API.</p>
      <div className="mt-2"><ApiStatus /></div>
      <ul className="mt-8 grid gap-4 sm:grid-cols-3">
        {SAMPLE.map((p) => (
          <li key={p.name} className="rounded-xl border border-stone-200 bg-white p-4">
            <div className="aspect-square rounded-lg bg-brand-50" aria-hidden />
            <h2 className="mt-3 font-semibold">{p.name}</h2>
            <p className="text-sm text-stone-500">{p.note}</p>
          </li>
        ))}
      </ul>
      <p className="mt-10 text-sm"><a className="text-brand-700 underline" href="/admin">Admin (spike) →</a></p>
    </main>
  );
}
