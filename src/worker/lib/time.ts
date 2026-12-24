// All storage is UTC ISO-8601. Business calendar and display use Asia/Kolkata (UTC+05:30, no DST).
export const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

export function nowIso(): string {
  return new Date().toISOString();
}

export function addMinutes(iso: string, minutes: number): string {
  return new Date(Date.parse(iso) + minutes * 60_000).toISOString();
}

export function addDaysIso(iso: string, days: number): string {
  return new Date(Date.parse(iso) + days * 86_400_000).toISOString();
}

/** Calendar date (YYYY-MM-DD) in Asia/Kolkata for a UTC instant. */
export function istDate(iso: string): string {
  return new Date(Date.parse(iso) + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** UTC instant for a given IST calendar date and wall-clock time. */
export function istToUtcIso(date: string, hour = 0, minute = 0): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, hour, minute) - IST_OFFSET_MS).toISOString();
}

export function addDaysToDate(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Hour (0-23) in IST for an instant. */
export function istHour(iso: string): number {
  return new Date(Date.parse(iso) + IST_OFFSET_MS).getUTCHours();
}

/**
 * Reminder schedule (SRS §5 step 3): reminder date = delivered date + duration − lead days,
 * evaluated on the Asia/Kolkata calendar, sent at the start of the configured send window.
 * Example: delivered 1 Jan, duration 10, lead 2 → 9 Jan at window start (IST).
 */
export function computeReminderDue(deliveredAtIso: string, durationDays: number, leadDays: number, sendWindowStartHour = 10): { dueDate: string; dueAt: string } {
  const offset = Math.max(0, durationDays - leadDays);
  const dueDate = addDaysToDate(istDate(deliveredAtIso), offset);
  return { dueDate, dueAt: istToUtcIso(dueDate, sendWindowStartHour, 0) };
}

/** Whether an instant falls inside [startHour, endHour) IST. */
export function inSendWindow(iso: string, startHour: number, endHour: number): boolean {
  const h = istHour(iso);
  return h >= startHour && h < endHour;
}

/** Next instant at/after `iso` that falls inside the IST send window. */
export function nextSendWindow(iso: string, startHour: number, endHour: number): string {
  if (inSendWindow(iso, startHour, endHour)) return iso;
  const date = istDate(iso);
  const h = istHour(iso);
  return h < startHour ? istToUtcIso(date, startHour) : istToUtcIso(addDaysToDate(date, 1), startHour);
}
