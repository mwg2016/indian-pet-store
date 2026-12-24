/*
 * Prescriptions chosen on a product page, kept in this browser (IndexedDB) until the order is placed.
 * After checkout they are uploaded to the new order (POST /orders/:number/prescription) and removed
 * from here. Nothing leaves the browser before the order exists, and the order page can still take
 * the file if an upload fails.
 */

export const RX_MAX_BYTES = 5 * 1024 * 1024;
export const RX_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];

export interface HeldRx {
  product_id: number;
  name: string;
  type: string;
  size: number;
  blob: Blob;
  added_at: number;
}

const DB_NAME = "ps_rx_v1";
const STORE = "files";
// Files older than this are dropped instead of being sent with a later order.
const MAX_AGE_MS = 14 * 86_400_000;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("This browser can't keep the file. You can upload it on the order page after checkout."));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "product_id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Couldn't open browser storage"));
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(req ? req.result : undefined);
      t.onerror = () => reject(t.error ?? new Error("Browser storage failed"));
      t.onabort = () => reject(t.error ?? new Error("Browser storage failed"));
    });
  } finally {
    db.close();
  }
}

/** Checks a chosen file; returns a message for the customer, or null when it is fine. */
export function rxProblem(file: File): string | null {
  if (!RX_TYPES.includes(file.type)) return "Choose a photo (JPG, PNG or WebP) or a PDF of the prescription.";
  if (file.size > RX_MAX_BYTES) return "That file is larger than 5 MB. Try a smaller photo or a PDF.";
  if (file.size === 0) return "That file is empty. Choose another.";
  return null;
}

export async function holdRx(productId: number, file: File): Promise<HeldRx> {
  const row: HeldRx = { product_id: productId, name: file.name, type: file.type, size: file.size, blob: file, added_at: Date.now() };
  await tx("readwrite", (s) => s.put(row));
  return row;
}

export async function heldRx(productId: number): Promise<HeldRx | null> {
  const row = await tx<HeldRx | undefined>("readonly", (s) => s.get(productId));
  if (!row) return null;
  if (Date.now() - row.added_at > MAX_AGE_MS) {
    await dropRx([productId]);
    return null;
  }
  return row;
}

export async function allHeldRx(): Promise<HeldRx[]> {
  const rows = (await tx<HeldRx[]>("readonly", (s) => s.getAll())) ?? [];
  return rows.filter((r) => Date.now() - r.added_at <= MAX_AGE_MS);
}

export async function dropRx(productIds: number[]): Promise<void> {
  if (!productIds.length) return;
  await tx("readwrite", (s) => {
    for (const id of productIds) s.delete(id);
  });
}

/** Sends one held file to an order. Throws with the server's message when it is refused. */
export async function uploadHeldRx(orderNumber: string, token: string | null, rx: HeldRx): Promise<void> {
  const form = new FormData();
  form.append("file", new File([rx.blob], rx.name, { type: rx.type }));
  const qs = token ? `?t=${encodeURIComponent(token)}` : "";
  const res = await fetch(`/api/store/orders/${encodeURIComponent(orderNumber)}/prescription${qs}`, { method: "POST", body: form, credentials: "include" });
  if (!res.ok) {
    let msg = `Upload failed (${res.status})`;
    try {
      msg = ((await res.json()) as { error?: { message?: string } })?.error?.message ?? msg;
    } catch {
      /* keep the status message */
    }
    throw new Error(msg);
  }
}

/**
 * After an order is placed: uploads the held prescriptions for the order's prescription products,
 * then forgets them. Returns how many were sent and how many failed (those stay for the order page).
 */
export async function sendHeldRx(orderNumber: string, orderUrl: string, productIds: number[]): Promise<{ sent: number; failed: number }> {
  if (!productIds.length) return { sent: 0, failed: 0 };
  let token: string | null = null;
  try {
    token = new URL(orderUrl, window.location.origin).searchParams.get("t");
  } catch {
    token = null;
  }
  let rows: HeldRx[] = [];
  try {
    rows = (await allHeldRx()).filter((r) => productIds.includes(r.product_id));
  } catch {
    return { sent: 0, failed: 0 };
  }
  // The same file chosen for two products is sent once.
  const seen = new Set<string>();
  let sent = 0;
  let failed = 0;
  const done: number[] = [];
  for (const r of rows) {
    const key = `${r.name}|${r.size}`;
    if (seen.has(key)) {
      done.push(r.product_id);
      continue;
    }
    seen.add(key);
    try {
      await uploadHeldRx(orderNumber, token, r);
      sent++;
      done.push(r.product_id);
    } catch {
      failed++;
    }
  }
  try {
    await dropRx(done);
  } catch {
    /* nothing more to do: the files expire on their own */
  }
  return { sent, failed };
}
