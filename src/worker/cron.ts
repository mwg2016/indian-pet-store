import type { Env } from "./env";
import { systemCtx } from "./lib/context";
import { processCampaigns } from "./services/campaigns";
import { housekeeping } from "./services/housekeeping";
import { processOutbox } from "./services/messaging";
import { expireUnpaidOrders } from "./services/orders";
import { queueDueReminders } from "./services/reminders";
import { checkUsage } from "./services/usage";

/**
 * One periodic trigger (every 10 min). Each step is small and bounded (Free plan: 10 ms CPU,
 * 50 subrequests per invocation); work left over is picked up by the next run.
 */
export async function runCron(env: Env, ctx: ExecutionContext) {
  const sys = systemCtx(env, "cron", (p) => ctx.waitUntil(p));
  const results: Record<string, unknown> = {};
  const step = async (name: string, fn: () => Promise<unknown>) => {
    try {
      results[name] = await fn();
    } catch (e) {
      results[name] = { error: (e as Error).message };
      console.error(`cron ${name}`, (e as Error).stack);
    }
  };
  await step("expire_unpaid", () => expireUnpaidOrders(sys, 8));
  await step("reminders", () => queueDueReminders(env, 20));
  await step("campaigns", () => processCampaigns(env, 30));
  await step("outbox", () => processOutbox(env, 15));
  // Once per IST day (plus follow-up runs while a backlog remains); a single indexed read otherwise.
  await step("housekeeping", () => housekeeping(env));
  // Last, so it counts the rows of the steps above.
  await step("usage", () => checkUsage(env));
  console.log("cron", JSON.stringify(results));
  return results;
}
