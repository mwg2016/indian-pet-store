// Phase 0 spike schema: one table to prove Drizzle → D1 migrations → Worker reads/writes.
// The full SRS §10.1 schema replaces this in Phase 1.
import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const spikeVisits = sqliteTable(
  "spike_visits",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    page: text("page").notNull(),
    // UTC ISO-8601; displayed in Asia/Kolkata by the UI.
    createdAt: text("created_at").notNull().default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (t) => [index("idx_spike_visits_created").on(t.createdAt)],
);

export type SpikeVisit = typeof spikeVisits.$inferSelect;
