import { Cron } from "croner";

/** When the digest would run if DIGEST_CRON were unset: the Odoo pass keeps that time when the digest is off. */
const DEFAULT_DIGEST_CRON = "30 18 * * *";

/**
 * When the Odoo poller's daily pass after `after` is due: `minutesBefore` minutes before the next
 * daily digest (DIGEST_CRON in the business timezone), so the digest has the day's orders, late
 * deliveries and messages, and the stock list is fresh.
 */
export function odooPassSchedule(digestCron: string | undefined, timeZone: string, minutesBefore: number): (after: Date) => Date | null {
  const cron = new Cron(digestCron ?? DEFAULT_DIGEST_CRON, { timezone: timeZone });
  const lead = minutesBefore * 60_000;
  return (after) => {
    const digest = cron.nextRun(new Date(after.getTime() + lead));
    return digest ? new Date(digest.getTime() - lead) : null;
  };
}
