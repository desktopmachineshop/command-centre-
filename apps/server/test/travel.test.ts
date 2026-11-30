import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DB_URL, makeServer, McpCallingRunner, resetDatabase, WEBHOOK } from "./helpers";

describe.skipIf(!DB_URL)("travel (server)", () => {
  let ctx: Awaited<ReturnType<typeof makeServer>>;
  const runner = new McpCallingRunner([]);
  const calls = (runner as any).calls as { server: string; tool: string; args: Record<string, unknown> }[];

  beforeAll(async () => {
    await resetDatabase(DB_URL!);
    ctx = await makeServer({ runner });
    runner.app = ctx.server.app;
  });
  afterAll(async () => ctx?.server.stop());
  beforeEach(() => {
    calls.length = 0;
  });

  it("applies migration 0031_travel", async () => {
    const { rows } = await ctx.server.store.pool.query("select id from schema_migrations where id = '0031_travel'");
    expect(rows).toHaveLength(1);
  });

  it("keeps a trip, its itinerary, packing list and jobs over the API", async () => {
    const trip = (await ctx.api("/api/travel/trips", { method: "POST", json: { title: "Lisbon", startDate: "2030-04-10", endDate: "2030-04-14", travellers: ["Dave", "Noah"], tags: ["city", "abroad"] } })).body;
    expect(trip).toMatchObject({ title: "Lisbon", status: "planning", createdBy: "dave" });

    const bad = await ctx.api(`/api/travel/trips/${trip.id}/items`, { method: "POST", json: { kind: "flight", title: "TP1331", start: "2030-04-10T07:10", startTz: "Nowhere/Here" } });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/time zone/);
    await ctx.api(`/api/travel/trips/${trip.id}/items`, {
      method: "POST",
      json: { items: [{ kind: "flight", title: "TP1331", start: "2030-04-10T07:10", startTz: "Europe/London", end: "2030-04-10T10:40", endTz: "Europe/Lisbon", place: "Bristol", toPlace: "Lisbon" }] },
    });

    const packing = (await ctx.api("/api/travel/templates", { method: "POST", json: { name: "City break" } })).body;
    await ctx.api(`/api/travel/templates/${packing.id}/items`, { method: "POST", json: { items: [{ text: "Passport", perPerson: true }, { text: "Socks", perNight: 1 }] } });
    const tasks = (await ctx.api("/api/travel/templates", { method: "POST", json: { name: "Before abroad", kind: "tasks" } })).body;
    await ctx.api(`/api/travel/templates/${tasks.id}/items`, { method: "POST", json: { text: "Order euros", daysBefore: 7 } });
    const applied = (await ctx.api(`/api/travel/trips/${trip.id}/apply`, { method: "POST", json: { templates: [packing.id, tasks.id] } })).body;
    expect(applied.packing).toHaveLength(3);
    expect(applied.jobs).toMatchObject([{ text: "Order euros", dueDate: "2030-04-03", listName: "Trips / Lisbon" }]);

    const page = (await ctx.api(`/api/travel/trips/${trip.id}`)).body;
    expect(page.nights).toBe(4);
    expect(page.itinerary.days[0]).toMatchObject({ day: "2030-04-10", items: [{ title: "TP1331", startsAt: "2030-04-10T06:10:00.000Z" }] });
    expect(page.packing.map((p: any) => `${p.text} ${p.traveller ?? ""} ${p.qty ?? ""}`.trim())).toEqual(["Passport Dave", "Passport Noah", "Socks  4"]);
    expect(page.jobs).toHaveLength(1);
    // The jobs are on the personal to-do list, with the other to-dos.
    expect((await ctx.api("/api/pa/lists?vertical=personal")).body.map((l: any) => l.path)).toContain("Trips / Lisbon");

    const passport = page.packing[0];
    expect((await ctx.api(`/api/travel/packing/${passport.id}`, { method: "PATCH", json: { packed: true } })).body.packed).toBe(true);
    expect((await ctx.api("/api/travel/trips")).body).toMatchObject([{ title: "Lisbon", packed: 1, toPack: 2, itemCount: 1 }]);

    // A one-off item saved into the template for next time.
    const extra = (await ctx.api(`/api/travel/trips/${trip.id}/packing`, { method: "POST", json: { text: "Travel pillow", section: "Comfort" } })).body[0];
    expect((await ctx.api(`/api/travel/packing/${extra.id}/to-template`, { method: "POST", json: { templateId: packing.id } })).status).toBe(201);
    expect((await ctx.api("/api/travel/templates")).body.find((t: any) => t.id === packing.id).items.map((i: any) => i.text)).toContain("Travel pillow");

    expect((await ctx.api(`/api/travel/trips/${trip.id}`, { method: "DELETE" })).body).toEqual({ ok: true });
    expect((await ctx.api("/api/pa/lists?vertical=personal")).body.map((l: any) => l.path)).not.toContain("Trips / Lisbon");
  });

  it("writes a chat task's trip directly through the travel tools", async () => {
    calls.push({ server: "travel", tool: "create_trip", args: { title: "Cornwall", startDate: "2030-08-01", endDate: "2030-08-08", tags: ["beach"] } });
    await ctx.api("/api/chat", { method: "POST", json: { text: "start a trip to Cornwall in August", vertical: "personal" } });
    await ctx.queue.drain();
    expect(runner.requests.at(-1)!.allowedTools).toContain("mcp__travel");
    expect((await ctx.api("/api/travel/trips")).body.map((t: any) => t.title)).toContain("Cornwall");
  });

  it("turns a webhook-triggered task's travel writes into proposals, which approval then applies", async () => {
    const trip = (await ctx.api("/api/travel/trips", { method: "POST", json: { title: "Paris" } })).body;
    calls.push({ server: "travel", tool: "add_trip_items", args: { tripId: trip.id, items: [{ kind: "stay", title: "Hotel du Nord", start: "2030-05-01", end: "2030-05-03", status: "booked", bookingRef: "HN42" }] } });
    const res = await ctx.server.app.request("/api/ingress/webhook/personal", {
      method: "POST",
      headers: { "x-cc-webhook-secret": WEBHOOK, "content-type": "application/json" },
      body: JSON.stringify({ title: "Booking confirmed", message: "Your stay at Hotel du Nord, ref HN42" }),
    });
    const { task } = (await res.json()) as { task: { id: string } };
    await ctx.queue.drain();
    expect((await ctx.api(`/api/travel/trips/${trip.id}`)).body.items).toHaveLength(0);
    const { proposals } = (await ctx.api(`/api/tasks/${task.id}`)).body;
    expect(proposals).toMatchObject([{ actionType: "travel.items.add", status: "pending", policy: "draft", vertical: "personal" }]);
    await ctx.api(`/api/proposals/${proposals[0].id}/approve`, { method: "POST" });
    expect((await ctx.api(`/api/travel/trips/${trip.id}`)).body.items).toMatchObject([{ title: "Hotel du Nord", bookingRef: "HN42", status: "booked" }]);
  });
});
