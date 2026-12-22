import { describe, expect, it } from "vitest";
import { odooPassSchedule } from "../src/odoo-schedule";

describe("odooPassSchedule", () => {
  it("is due the given minutes before the next daily digest, in the business timezone", () => {
    const next = odooPassSchedule("30 18 * * *", "Europe/London", 10);
    expect(next(new Date("2026-12-16T09:00:00Z"))).toEqual(new Date("2026-12-16T18:20:00Z"));
    // In summer, 18:30 London is 17:30 UTC.
    expect(next(new Date("2026-07-01T09:00:00Z"))).toEqual(new Date("2026-07-01T17:20:00Z"));
  });

  it("moves to tomorrow once today's pass time has passed", () => {
    const next = odooPassSchedule("30 18 * * *", "Europe/London", 10);
    expect(next(new Date("2026-12-16T18:20:00Z"))).toEqual(new Date("2026-12-17T18:20:00Z"));
    expect(next(new Date("2026-12-16T18:25:00Z"))).toEqual(new Date("2026-12-17T18:20:00Z"));
    expect(next(new Date("2026-12-16T18:19:59Z"))).toEqual(new Date("2026-12-16T18:20:00Z"));
  });

  it("keeps the default digest time when the digest is off", () => {
    expect(odooPassSchedule(undefined, "Europe/London", 10)(new Date("2026-12-16T09:00:00Z"))).toEqual(new Date("2026-12-16T18:20:00Z"));
  });
});
