import { useId, useRef, useState } from "react";

const MAX_BYTES = 1_800_000; // the server's limit (services/prescriptions.ts)
const TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];

/**
 * Upload a vet prescription for an order. Uses XHR for progress. Endpoint:
 * POST /api/store/orders/:number/prescription?t=<signed order token>, multipart field `file`.
 */
export function PrescriptionUpload({ orderNumber, token, alreadyUploaded, onUploaded }: { orderNumber: string; token: string | null; alreadyUploaded?: boolean; onUploaded?: () => void }) {
  const id = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(!!alreadyUploaded);
  const [fileName, setFileName] = useState<string | null>(null);

  const upload = (file: File) => {
    setError(null);
    if (!TYPES.includes(file.type)) {
      setError("Upload a photo (JPG, PNG, WebP) or a PDF of the prescription.");
      return;
    }
    if (file.size > MAX_BYTES) {
      setError("That file is larger than 1.8 MB. Try a smaller photo or a PDF.");
      return;
    }
    setFileName(file.name);
    const form = new FormData();
    form.append("file", file);
    const xhr = new XMLHttpRequest();
    const qs = token ? `?t=${encodeURIComponent(token)}` : "";
    xhr.open("POST", `/api/store/orders/${encodeURIComponent(orderNumber)}/prescription${qs}`);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) setProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      setProgress(null);
      let body: any = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* ignore */
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        setDone(true);
        onUploaded?.();
      } else {
        setError(body?.error?.message ?? `Upload failed (${xhr.status}). Please try again.`);
      }
    };
    xhr.onerror = () => {
      setProgress(null);
      setError("Upload failed. Check your connection and try again.");
    };
    setProgress(0);
    xhr.send(form);
  };

  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (f) upload(f);
  };

  return (
    <section className="flex flex-col gap-3 rounded-[6px] border border-line px-5 py-5 text-[15px] text-ink" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`} className="m-0 text-[17px] leading-snug font-semibold">
        {done ? "Prescription received" : "A vet’s prescription is required"}
      </h2>
      {done ? (
        <p className="m-0">
          Thank you{fileName ? `, ${fileName} is uploaded` : ""}. Our team reviews it before your order is packed, and we’ll tell you if anything else is needed.{" "}
          <button type="button" className="min-h-11 border-0 bg-transparent p-0 text-green underline underline-offset-4" onClick={() => setDone(false)}>
            Upload another
          </button>
        </p>
      ) : (
        <>
          <p className="m-0 text-ink-soft">Your order has a prescription-only veterinary item. Upload a clear photo or PDF of a valid prescription from your vet, showing the pet’s name, the vet’s name and registration number, the date and the signature.</p>
          <div className="flex flex-wrap gap-2.5">
            <button type="button" className="h-12 rounded-[4px] bg-green px-6 text-[15px] font-semibold text-white hover:bg-green-deep disabled:opacity-60" disabled={progress !== null} onClick={() => fileRef.current?.click()}>
              Choose file
            </button>
            <button type="button" className="h-12 rounded-[4px] border border-ink bg-white px-6 text-[15px] font-semibold text-ink hover:bg-mist disabled:opacity-60 sm:hidden" disabled={progress !== null} onClick={() => camRef.current?.click()}>
              Take a photo
            </button>
          </div>
          <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" className="sr-only" tabIndex={-1} aria-hidden onChange={onPick} />
          <input ref={camRef} type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} aria-hidden onChange={onPick} />
          <p className="m-0 text-[14px] text-muted">JPG, PNG, WebP or PDF, up to 1.8 MB. Stored privately and seen only by our authorised staff.</p>
          {progress !== null && (
            <div role="status" aria-live="polite">
              <div className="h-2 overflow-hidden rounded-full bg-sage">
                <div className="h-full rounded-full bg-green transition-all motion-reduce:transition-none" style={{ width: `${progress}%` }} />
              </div>
              <p className="mt-1 mb-0 text-[15px] text-ink-soft">Uploading… {progress}%</p>
            </div>
          )}
          {error && (
            <p className="m-0 text-[14px] text-red-text" role="alert">
              {error}
            </p>
          )}
        </>
      )}
    </section>
  );
}
