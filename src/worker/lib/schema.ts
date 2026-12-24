import { z } from "zod";

/**
 * Patch schema for updates: every field optional and *no defaults*. zod applies `.default()`
 * even inside `.partial()`, which would silently reset omitted fields (e.g. medicine_class → ordinary)
 * on an "only change the name" update.
 */
export function patchOf<T extends z.ZodRawShape>(obj: z.ZodObject<T>) {
  const shape: Record<string, z.ZodType> = {};
  for (const [k, v] of Object.entries(obj.shape)) {
    let t = v as z.ZodType;
    while (t instanceof z.ZodDefault) t = (t as unknown as { unwrap(): z.ZodType }).unwrap();
    shape[k] = t.optional();
  }
  return z.object(shape) as unknown as z.ZodObject<{ [K in keyof T]: z.ZodOptional<T[K]> }>;
}
