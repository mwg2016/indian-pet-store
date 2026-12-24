"use client";
// Live data is fetched in the browser so the HTML around it can stay static (no per-request rendering).
import { useEffect, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_BASE ?? "";

export function VisitBeacon({ page }: { page: "store" | "admin" }) {
  useEffect(() => {
    void fetch(`${API}/api/spike/visit`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ page }) }).catch(() => {});
  }, [page]);
  return null;
}

export function ApiStatus() {
  const [state, setState] = useState<"checking" | "ok" | "down">("checking");
  useEffect(() => {
    fetch(`${API}/api/health`).then((r) => setState(r.ok ? "ok" : "down"), () => setState("down"));
  }, []);
  const label = { checking: "Checking live stock…", ok: "Live prices and stock connected", down: "Live data unavailable" }[state];
  return <p className={`text-sm ${state === "down" ? "text-red-700" : "text-stone-600"}`} role="status">{label}</p>;
}

type Stats = { totals: Record<string, number>; recent: { id: number; page: string; createdAt: string }[] };

export function AdminStats() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetch(`${API}/api/spike/stats`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`API ${r.status}`))))
      .then((j: { result: Stats }) => setStats(j.result), (e: Error) => setError(e.message));
  }, []);
  if (error) return <p className="text-red-700" role="alert">Could not load: {error}</p>;
  if (!stats) return <p className="text-stone-500" role="status">Loading…</p>;
  const ist = (iso: string) => new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        {(["store", "admin"] as const).map((p) => (
          <div key={p} className="rounded-xl border border-stone-200 bg-white p-4">
            <div className="text-xs font-semibold uppercase text-stone-500">{p} visits (D1)</div>
            <div className="text-2xl font-bold">{stats.totals[p] ?? 0}</div>
          </div>
        ))}
      </div>
      <ul className="divide-y divide-stone-100 rounded-xl border border-stone-200 bg-white text-sm">
        {stats.recent.map((v) => (
          <li key={v.id} className="flex justify-between px-4 py-2">
            <span>#{v.id} · {v.page}</span>
            <span className="text-stone-500">{ist(v.createdAt)} IST</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
