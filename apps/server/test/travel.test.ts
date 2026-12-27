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

  it("takes an item off with a reason, which goes in that person's packing rules, and undoes both", async () => {
    const trip = (await ctx.api("/api/travel/trips", { method: "POST", json: { title: "Porto", startDate: "2030-06-01", endDate: "2030-06-04", travellers: ["Dave", "Noah"] } })).body;
    const [socks, potty] = (await ctx.api(`/api/travel/trips/${trip.id}/packing`, { method: "POST", json: { items: [{ text: "Socks", traveller: "Noah", qty: 9 }, { text: "Potty", traveller: "Noah" }] } })).body;
    const view = async () => (await ctx.api(`/api/travel/trips/${trip.id}`)).body;
    const note = () => ctx.api(`/api/brain/note?path=${encodeURIComponent("personal/packing/noah.md")}`);
    expect((await ctx.api(`/api/travel/packing/${potty.id}`, { method: "DELETE" })).body).toMatchObject({ text: "Potty", removedBy: "dave", reason: null });
    expect((await ctx.api(`/api/travel/packing/${potty.id}`, { method: "DELETE" })).status).toBe(404);
    expect(await view()).toMatchObject({ packing: [{ text: "Socks" }], packingRemoved: [{ text: "Potty" }] });
    expect((await note()).status).toBe(404);

    const why = (id: string, json: unknown) => ctx.api(`/api/travel/packing/${id}/removed`, { method: "POST", json });
    expect((await why(potty.id, { reason: "never" })).body).toMatchObject({ item: { reason: "never" }, rules: "personal/packing/noah.md" });
    await ctx.api(`/api/travel/packing/${socks.id}`, { method: "DELETE" });
    expect((await ctx.api(`/api/travel/packing/${socks.id}/fewer`, { method: "POST", json: { qty: 9 } })).status).toBe(400);
    expect((await ctx.api(`/api/travel/packing/${socks.id}/fewer`, { method: "POST", json: { qty: 6 } })).body).toMatchObject({ item: { text: "Socks", qty: 6 }, rules: "personal/packing/noah.md" });
    expect((await view()).packing).toMatchObject([{ text: "Socks", qty: 6 }]);
    expect((await note()).body.body).toBe("# Packing rules: Noah\n\n## Never pack\n\n- Potty (Dave, Porto 2030)\n\n## Taken off packing lists\n\n- Socks: 9 was too many for 3 nights, 6 instead (Dave, Porto 2030)\n");
    expect((await why(potty.id, { reason: "because" })).status).toBe(400);
    expect((await why(potty.id, { reason: "other" })).status).toBe(400);

    expect((await ctx.api(`/api/travel/packing/${potty.id}/restore`, { method: "POST" })).body).toMatchObject({ text: "Potty" });
    expect((await ctx.api(`/api/travel/packing/${potty.id}/restore`, { method: "POST" })).status).toBe(404);
    expect((await why(potty.id, { reason: "never" })).status).toBe(404);
    expect(await view()).toMatchObject({ packing: [{ text: "Socks" }, { text: "Potty" }], packingRemoved: [] });
    expect((await note()).body.body).not.toContain("Potty");
    await ctx.api(`/api/travel/trips/${trip.id}`, { method: "DELETE" });
  });

  it("writes a chat task's trip directly through the travel tools", async () => {
    calls.push({ server: "travel", tool: "create_trip", args: { title: "Cornwall", startDate: "2030-08-01", endDate: "2030-08-08", tags: ["beach"] } });
    await ctx.api("/api/chat", { method: "POST", json: { text: "start a trip to Cornwall in August", vertical: "personal" } });
    await ctx.queue.drain();
    expect(runner.requests.at(-1)!.allowedTools).toContain("mcp__travel");
    expect((await ctx.api("/api/travel/trips")).body.map((t: any) => t.title)).toContain("Cornwall");
  });

  it("keeps each trip's own chat on one task, which carries on with the agent's session and history", async () => {
    const trip = (await ctx.api("/api/travel/trips", { method: "POST", json: { title: "Dublin" } })).body;
    expect((await ctx.api(`/api/travel/trips/${trip.id}`)).body.chatTaskId).toBeNull();
    const first = await ctx.api(`/api/travel/trips/${trip.id}/chat`, { method: "POST", json: { text: "Find us a pub for Friday night" } });
    expect(first.status).toBe(201);
    const taskId = first.body.task.id;
    expect(first.body.task).toMatchObject({ vertical: "personal" });
    // While the agent is answering, the next message has to wait.
    expect((await ctx.api(`/api/travel/trips/${trip.id}/chat`, { method: "POST", json: { text: "too soon" } })).status).toBe(409);
    await ctx.queue.drain();
    const opening = runner.requests.at(-1)!;
    expect(opening.prompt).toContain(`Find us a pub for Friday night\n\nTRIP CHAT: Dave wrote this in the chat on the page of his trip "Dublin" (trip id ${trip.id})`);
    expect(opening.allowedTools).toContain("mcp__travel");
    expect((await ctx.api(`/api/travel/trips/${trip.id}`)).body.chatTaskId).toBe(taskId);

    // The next message continues the same conversation, resuming the agent's session; it can read the chat back.
    calls.push({ server: "travel", tool: "trip_chat_history", args: { tripId: trip.id } });
    const second = await ctx.api(`/api/travel/trips/${trip.id}/chat`, { method: "POST", json: { text: "And breakfast on Saturday" } });
    expect(second.status).toBe(202);
    expect(second.body.task.id).toBe(taskId);
    await ctx.queue.drain();
    const followUp = runner.requests.at(-1)!;
    expect(followUp.resumeSessionId).toBe("s");
    expect(followUp.prompt).toContain("Dave replies: And breakfast on Saturday");
    const detail = (await ctx.api(`/api/tasks/${taskId}`)).body;
    expect(detail.runs).toHaveLength(2);
    const history = detail.runs.find((r: any) => r.result?.includes("trip_chat") || r.result?.includes("Dave:"))?.result ?? "";
    expect(history).toMatch(/Dave: Find us a pub for Friday night[\s\S]*Dave: And breakfast on Saturday/);

    // A trip that is gone has no chat.
    expect((await ctx.api("/api/travel/trips/00000000-0000-4000-8000-000000000000/chat", { method: "POST", json: { text: "hi" } })).status).toBe(404);
  });

  it("writes a trip's review into its brain note, leaving the rest of the note alone", async () => {
    const brain = async (path: string) => (await ctx.api(`/api/brain/note?path=${encodeURIComponent(path)}`)).body;
    const made = (title: string, day: string) => ctx.api("/api/travel/trips", { method: "POST", json: { title, destination: "Séville", startDate: day, endDate: day, tags: ["city"] } });
    const trip = (await made("Seville", "2024-04-10")).body;
    expect((await ctx.api(`/api/travel/trips/${trip.id}`)).body.review).toBeNull();
    const saved = await ctx.api(`/api/travel/trips/${trip.id}/review`, { method: "PATCH", json: { wentWell: "## Tapas\nThe tram", forgotToPack: ["Sun hat"] } });
    expect(saved.body).toMatchObject({ forgotToPack: ["Sun hat"], rating: null });
    const path = "personal/trips/2024-seville.md";
    const note = await brain(path);
    expect(note.frontmatter).toMatchObject({ trip: trip.id, tags: ["trip", "city"] });
    expect(note.body).toContain("**Forgot to pack:** Sun hat");
    // The agent's own notes in the file, around the review.
    await ctx.api("/api/brain/note", { method: "PUT", json: { path, raw: `${note.raw}\n## Stayed at\n\nHotel Alma\n` } });
    // Renamed since: still the same note.
    await ctx.api(`/api/travel/trips/${trip.id}`, { method: "PATCH", json: { destination: "Andalusia" } });
    await ctx.api(`/api/travel/trips/${trip.id}/review`, { method: "PATCH", json: { forgotToPack: ["Sun hat", "Plasters"] } });
    const again = (await brain(path)).body as string;
    expect(again).toContain("**Forgot to pack:** Sun hat; Plasters");
    expect(again).toContain("## Stayed at\n\nHotel Alma");
    expect(again.match(/Dave's review/g)).toHaveLength(1);
    // A second trip there the same year has its own note.
    const second = (await made("Seville again", "2024-10-10")).body;
    await ctx.api(`/api/travel/trips/${second.id}/review`, { method: "PATCH", json: { rating: 5 } });
    expect((await brain("personal/trips/2024-seville-2.md")).body).toContain("5 out of 5");
    expect((await ctx.api(`/api/travel/trips/${second.id}/review`, { method: "PATCH", json: { rating: 9 } })).status).toBe(400);
    expect((await ctx.api("/api/travel/reviews/due")).body).toEqual([]);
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
