/**
 * Client-side image compression before upload (the Worker refuses files over 1.5 MB).
 * Downscales to at most `maxDim` px on the long edge and re-encodes as WebP (JPEG fallback),
 * stepping quality down until the file fits.
 */
const MAX_BYTES = 1.5 * 1024 * 1024;

export async function compressImage(file: File, opts: { maxDim?: number; targetBytes?: number } = {}): Promise<File> {
  const maxDim = opts.maxDim ?? 1600;
  const target = Math.min(opts.targetBytes ?? 1_400_000, MAX_BYTES);
  if (!/^image\/(jpeg|png|webp|avif|gif|bmp)$/.test(file.type) && !/\.(heic|heif)$/i.test(file.name)) {
    throw new Error(`${file.name}: not an image file`);
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(`${file.name}: this image format can't be read by the browser. Save it as JPEG or PNG and try again.`);
  }
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  // Small, already-compressed files can go as-is.
  if (scale === 1 && file.size <= target && /^image\/(jpeg|webp|avif)$/.test(file.type)) {
    bitmap.close();
    return file;
  }
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas is not available in this browser");
  ctx.fillStyle = "#ffffff"; // flatten transparency (JPEG fallback has no alpha)
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();

  const encode = (type: string, q: number) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, q));
  let type = "image/webp";
  let blob: Blob | null = null;
  for (const q of [0.86, 0.78, 0.7, 0.6, 0.5, 0.4]) {
    blob = await encode(type, q);
    if (blob && blob.type !== type) {
      // Browser has no WebP encoder: fall back to JPEG.
      type = "image/jpeg";
      blob = await encode(type, q);
    }
    if (blob && blob.size <= target) break;
  }
  if (!blob || blob.size > MAX_BYTES) throw new Error(`${file.name}: still larger than 1.5 MB after compression. Try a smaller image.`);
  const ext = type === "image/webp" ? "webp" : "jpg";
  return new File([blob], file.name.replace(/\.[^.]+$/, "") + "." + ext, { type });
}
