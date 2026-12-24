import { useEffect, useState } from "react";
import { Pack, packLook } from "../../art/Pack";
import type { ProductDetail } from "../types";

/** Name for a photo: the label the shop gave it, else its alt text when short, else "Photo N". */
function viewLabel(im: ProductDetail["images"][number], i: number, name: string): string {
  const label = im.label?.trim();
  if (label) return label;
  const alt = im.alt?.trim();
  return alt && alt.length <= 24 && alt.toLowerCase() !== name.toLowerCase() ? alt : `Photo ${i + 1}`;
}

/**
 * Left half of the product page (design: a large grey square with the product, thumbnails below).
 * Without a photo the pack artwork stands in, labelled with the chosen pack size.
 */
export function ProductGallery({ p, packSize }: { p: ProductDetail; packSize: string | null }) {
  const [view, setView] = useState(0);
  useEffect(() => setView(0), [p.id]);
  const photos = p.images.filter((im) => im.url);
  const current = photos[Math.min(view, photos.length - 1)];
  const look = packLook({ id: p.id, name: p.name, category: p.category?.name ?? null, pet: p.pet_type, text: p.brand });
  const brand = p.brand?.trim() ?? "";

  return (
    <section aria-label="Product images" className="flex min-w-0 flex-col gap-3">
      <div className="relative flex aspect-square items-center justify-center overflow-hidden bg-white">
        {current ? (
          <img src={current.url} alt={current.alt || p.name} width={640} height={640} fetchPriority="high" decoding="async" className="h-full w-full object-contain" />
        ) : (
          <div className="w-[56%] max-w-[360px]" role="img" aria-label={`${p.name}${packSize ? `, ${packSize}` : ""} (illustration)`}>
            <Pack {...look} brand={brand} title={p.name} size={packSize ?? ""} rx={p.requires_prescription} />
          </div>
        )}
      </div>
      {photos.length > 1 && (
        <div className="flex flex-wrap gap-3" role="group" aria-label="Choose a photo">
          {photos.map((im, i) => {
            const label = viewLabel(im, i, p.name);
            const on = i === Math.min(view, photos.length - 1);
            return (
              <button
                key={`${im.url}-${i}`}
                type="button"
                aria-pressed={on}
                aria-label={`Show ${label.startsWith("Photo ") ? `photo ${i + 1} of ${photos.length}` : label}`}
                onClick={() => setView(i)}
                className={`flex aspect-square w-[clamp(64px,18%,118px)] items-center justify-center overflow-hidden rounded-[4px] bg-white p-1.5 ${on ? "border-2 border-green" : "border border-line hover:border-edge"}`}
              >
                <img src={im.url} alt="" loading="lazy" decoding="async" className="h-full w-full object-contain" />
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
