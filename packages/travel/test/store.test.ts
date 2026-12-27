import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createTravelExecutors, createTravelMcpServer, type PgTravelStore, TravelInputError, type TravelOps } from "../src";
import { DB_URL, freshOps } from "./db";

describe.skipIf(!DB_URL)("travel store", () => {
  let pool: pg.Pool;
  let store: PgTravelStore;
  let ops: TravelOps;

  beforeEach(async () => {
    await pool?.end();
    ({ pool, store, ops } = await freshOps());
  });
  afterAll(async () => {
    await pool?.end();
  });

  const lisbon = () => store.createTrip({ title: "Lisbon", startDate: "2027-04-10", endDate: "2027-04-15", travellers: ["Dave", "Noah"], tags: ["City", "abroad"] }, "dave");

  it("keeps trips soonest first and hides done ones", async () => {
    await store.createTrip({ title: "Someday", status: "idea" }, "dave");
    const l = await lisbon();
    await store.createTrip({ title: "Cornwall", startDate: "2027-01-01", status: "done" }, "dave");
    expect(l.tags).toEqual(["city", "abroad"]);
    expect((await store.listTrips()).map((t) => t.title)).toEqual(["Lisbon", "Someday"]);
    expect((await store.listTrips({ includeDone: true })).map((t) => t.title)).toEqual(["Cornwall", "Lisbon", "Someday"]);
    await expect(store.updateTrip(l.id, { endDate: "2027-04-01" })).rejects.toThrow(TravelInputError);
  });

  it("stores times local to each place and sorts by the instant", async () => {
    const t = await lisbon();
    const [flight, sintra] = await store.addItems(
      t.id,
      [
        { kind: "flight", title: "TP1331", start: "2027-04-10T07:10", startTz: "Europe/London", end: "2027-04-10T10:40", endTz: "Europe/Lisbon", place: "Bristol", toPlace: "Lisbon", currency: "gbp", cost: 142.5 },
        { kind: "activity", title: "Sintra", start: "2027-04-12" },
      ],
      "dave",
    );
    expect(flight!.startsAt).toBe("2027-04-10T06:10:00.000Z");
    expect(flight!.endsAt).toBe("2027-04-10T09:40:00.000Z");
    expect(flight!.currency).toBe("GBP");
    expect(flight!.cost).toBe(142.5);
    expect(sintra!.day).toBe("2027-04-12");
    expect(sintra!.startLocal).toBeNull();
    // Moving the landing keeps the take-off and its zone.
    const moved = await store.updateItem(flight!.id, { end: "2027-04-10T11:05" });
    expect(moved!.startLocal).toBe("2027-04-10T07:10");
    expect(moved!.endsAt).toBe("2027-04-10T10:05:00.000Z");
    await expect(store.addItems(t.id, [{ kind: "flight", title: "x", start: "10 April" }], "dave")).rejects.toThrow(/YYYY-MM-DD/);
    await expect(store.addItems(t.id, [{ kind: "flight", title: "x", start: "2027-04-10T07:10", startTz: "Mars/Base" }], "dave")).rejects.toThrow(/time zone/);
    expect((await store.listItems(t.id)).map((i) => i.title)).toEqual(["TP1331", "Sintra"]);
  });

  it("applies a packing template once, sized for the trip", async () => {
    const t = await lisbon();
    const tpl = await store.createTemplate("City break", "packing");
    await store.addTemplateItems(tpl.id, [
      { text: "Passport", section: "Documents", perPerson: true },
      { text: "Socks", section: "Clothes", perPerson: true, perNight: 1, maxQty: 7 },
      { text: "Swimwear", tags: ["beach"] },
    ]);
    expect(await store.applyPackingTemplate(t.id, tpl.id)).toHaveLength(4);
    expect(await store.applyPackingTemplate(t.id, tpl.id)).toHaveLength(0);
    // A new traveller: applying again adds only their lines.
    await store.updateTrip(t.id, { travellers: ["Dave", "Noah", "Sam"] });
    const more = await store.applyPackingTemplate(t.id, tpl.id);
    expect(more.map((p) => `${p.text} ${p.traveller} ${p.qty}`)).toEqual(["Passport Sam null", "Socks Sam 5"]);
    const list = await store.listPacking(t.id);
    expect(await store.setPacked(t.id, list.slice(0, 2).map((p) => p.id), true)).toBe(2);
    expect((await store.listTrips())[0]).toMatchObject({ packed: 2, toPack: 4 });
    expect(await store.resetPacking(t.id)).toBe(2);
    // Deleting the template leaves the trip's list alone.
    await store.deleteTemplate(tpl.id);
    expect(await store.listPacking(t.id)).toHaveLength(6);
    await expect(store.createTemplate("city BREAK", "packing")).resolves.toBeTruthy();
    await expect(store.createTemplate("City break", "packing")).rejects.toThrow(/already/);
  });

  it("puts tasks templates on the trip's to-do section and follows renames", async () => {
    const t = await lisbon();
    const tpl = await store.createTemplate("Before going abroad", "tasks");
    await store.addTemplateItems(tpl.id, [
      { text: "Book airport parking", daysBefore: 21 },
      { text: "Order euros", daysBefore: 7, tags: ["abroad"] },
      { text: "Pick ski passes", tags: ["skiing"] },
    ]);
    const r = await ops.applyTemplates(t.id, ["before going ABROAD"], "dave");
    expect(r.jobs.map((j) => `${j.text} ${j.dueDate} ${j.listName}`)).toEqual(["Book airport parking 2027-03-20 Trips / Lisbon", "Order euros 2027-04-03 Trips / Lisbon"]);
    expect((await ops.applyTemplates(t.id, ["Before going abroad"], "dave")).jobs).toHaveLength(0);
    await ops.updateTrip(t.id, { title: "Lisbon & Sintra" });
    const jobs = await ops.jobs((await store.getTrip(t.id))!);
    expect(jobs.map((j) => j.listName)).toEqual(["Trips / Lisbon & Sintra", "Trips / Lisbon & Sintra"]);
    await expect(ops.applyTemplates(t.id, ["Nope"], "dave")).rejects.toThrow(/no template/);
    expect(await ops.deleteTrip(t.id)).toBe(true);
    expect(await ops.pa.listLists("personal")).toHaveLength(1); // "Trips" is left, empty
  });

  async function mcp(untrusted: string | null) {
    const proposals: { actionType: string; summary: string; payload: Record<string, unknown> }[] = [];
    const server = createTravelMcpServer({
      ops,
      caller: { createdBy: "agent", taskId: null, untrustedSource: async () => untrusted },
      propose: async (p) => (proposals.push(p), { id: "p1", status: "pending" }),
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
      return { text: r.content.map((c) => c.text).join("\n"), isError: !!r.isError };
    };
    return { call, proposals };
  }

  it("lets a trusted run plan a trip through the tools", async () => {
    const { call } = await mcp(null);
    const made = await call("create_trip", { title: "Lisbon", startDate: "2027-04-10", endDate: "2027-04-15", travellers: ["Dave"], tags: ["city"] });
    const id = /id ([0-9a-f-]{36})/.exec(made.text)![1]!;
    await call("save_template", { name: "Weekend", items: [{ text: "Charger", section: "Tech" }, { text: "Socks", perNight: 1 }] });
    expect((await call("save_template", { name: "weekend", items: [{ text: "charger", section: "tech" }] })).text).toContain("1 already on it");
    expect((await call("apply_templates", { tripId: id, templates: ["Weekend"] })).text).toContain("2 packing items");
    await call("add_trip_items", { tripId: id, items: [{ kind: "stay", title: "Hotel Avenida", start: "2027-04-10T15:00", end: "2027-04-15T11:00", startTz: "Europe/Lisbon" }] });
    await call("add_trip_jobs", { tripId: id, items: [{ text: "Check in online", due: "2027-04-09" }] });
    const trip = await call("get_trip", { id });
    expect(trip.text).toContain("staying at Hotel Avenida");
    expect(trip.text).toContain("Check in online (due");
    expect(trip.text).toContain("0 of 2 packed");
    const list = await call("packing_list", { tripId: id });
    expect(list.text).toContain("Socks ×5");
    const socks = /Socks ×5 \(id ([0-9a-f-]{36})\)/.exec(list.text)![1];
    await call("tick_packing", { tripId: id, ids: [socks] });
    expect((await call("packing_list", { tripId: id, unpackedOnly: true })).text).not.toContain("Socks");
    expect((await call("add_trip_items", { tripId: id, items: [{ kind: "flight", title: "x", start: "tomorrow" }] })).isError).toBe(true);
  });

  it("lets a trusted run take items off a trip's packing list, and only that trip's", async () => {
    const t = await lisbon();
    const other = await store.createTrip({ title: "Porto" }, "dave");
    const [towel, socks, hat] = await store.addPacking(t.id, [{ text: "Beach towel" }, { text: "Socks", qty: 5, traveller: "Noah" }, { text: "Hat" }]);
    const [theirs] = await store.addPacking(other.id, [{ text: "Umbrella" }]);
    const { call } = await mcp(null);
    const gone = await call("remove_packing_items", { tripId: t.id, ids: [socks!.id, towel!.id, theirs!.id] });
    expect(gone.text).toBe("Removed 2 items from the packing list: Beach towel, Socks ×5 (Noah). 1 of the ids weren't on it.");
    expect((await store.listPacking(t.id)).map((p) => p.id)).toEqual([hat!.id]);
    expect(await store.listPacking(other.id)).toHaveLength(1);
    // Already gone, or not an id at all: said so, nothing removed.
    for (const ids of [[towel!.id], ["Hat"]]) expect(await call("remove_packing_items", { tripId: t.id, ids })).toMatchObject({ isError: true, text: expect.stringContaining("packing_list") });
    expect(await store.listPacking(t.id)).toHaveLength(1);

    // From outside input it waits for approval, naming what would go.
    const outside = await mcp("email");
    expect((await outside.call("remove_packing_items", { tripId: t.id, ids: [hat!.id] })).text).toContain("proposal p1");
    expect(outside.proposals).toMatchObject([{ actionType: "travel.packing.remove", summary: "Take off the packing list: Hat" }]);
    expect(await store.listPacking(t.id)).toHaveLength(1);
    expect(await createTravelExecutors(ops)["travel.packing.remove"]!.execute(outside.proposals[0]!.payload)).toContain("Removed 1 item from the packing list: Hat");
    expect(await store.listPacking(t.id)).toHaveLength(0);
  });

  it("reviews a trip and brings its lessons to the next one, most alike first", async () => {
    // Today is 1 March 2027 in these tests.
    const past = await store.createTrip({ title: "Lisbon", destination: "Lisbon", startDate: "2027-02-10", endDate: "2027-02-15", travellers: ["Dave"], tags: ["city", "abroad"] }, "dave");
    const ski = await store.createTrip({ title: "Morzine", startDate: "2027-02-18", endDate: "2027-02-22", tags: ["skiing", "abroad"], status: "done" }, "dave");
    const next = await store.createTrip({ title: "Porto", startDate: "2027-05-01", endDate: "2027-05-04", travellers: ["Dave"], tags: ["city"] }, "dave");
    await store.createTrip({ title: "Never happened", startDate: "2027-02-01", status: "idea" }, "dave");
    await store.createTrip({ title: "Long ago", startDate: "2026-06-01", endDate: "2026-06-05" }, "dave");
    expect((await store.tripsToReview("2027-03-01")).map((t) => t.title)).toEqual(["Morzine", "Lisbon"]);
    // Home today is not yet over.
    expect((await store.tripsToReview("2027-02-22")).map((t) => t.title)).toEqual(["Lisbon"]);
    const [tower] = await store.addItems(past.id, [{ kind: "activity", title: "Belém Tower", start: "2027-02-11", place: "Belém" }], "dave");

    const { call, proposals } = await mcp(null);
    expect((await call("trip_lessons", { tripId: next.id })).text).toContain("No trip has been reviewed yet");
    await ops.saveReview(past.id, { rating: 4, wentWell: "Walkable", forgotToPack: ["Travel adapter"], items: [{ itemId: tower!.id, verdict: "skip", note: "long queue" }] }, "dave");
    // Later answers leave the earlier ones alone, and an item deleted since keeps its verdict.
    await store.deleteItem(tower!.id);
    const later = await call("save_trip_review", { tripId: past.id, pace: "too-busy", notUsed: ["Umbrella", " umbrella ", ""], items: [{ itemId: tower!.id, verdict: "skip", note: "two hour queue" }] });
    expect(later.text).toContain("two hour queue");
    expect(await store.getReview(past.id)).toMatchObject({ rating: 4, wentWell: "Walkable", forgotToPack: ["Travel adapter"], notUsed: ["umbrella"], pace: "too-busy", items: [{ title: "Belém Tower", place: "Belém" }] });
    await ops.saveReview(ski.id, { forgotToPack: ["travel adapter", "Goggles"], forgotToOrganise: ["Ski passes"] }, "dave");
    expect(await store.tripsToReview("2027-03-01")).toHaveLength(0);

    expect((await call("get_trip", { id: next.id })).text).toContain("2 past trips have a review: read trip_lessons");
    expect((await call("get_trip", { id: past.id })).text).toContain("**Overall:** 4 out of 5");
    const lessons = (await call("trip_lessons", { tripId: next.id })).text;
    expect(lessons).toMatch(/Forgotten when packing\n- Travel adapter \(2 trips: Lisbon, Morzine\)\n- Goggles \(Morzine\)/);
    expect(lessons).toContain("**Skip next time:** Belém Tower (Belém): two hour queue");
    // Lisbon is the more like Porto (a city, with Dave), though Morzine was later.
    expect(lessons.indexOf("## Lisbon")).toBeLessThan(lessons.indexOf("## Morzine"));

    await expect(ops.saveReview(next.id, { rating: 5 }, "dave")).rejects.toThrow(/hasn't started/);
    await expect(ops.saveReview(past.id, { items: [{ itemId: next.id, verdict: "again" }] }, "dave")).rejects.toThrow(/no itinerary item/);
    const outside = await mcp("email");
    await outside.call("save_trip_review", { tripId: past.id, rating: 1 });
    expect(outside.proposals[0]!.actionType).toBe("travel.review.save");
    expect((await store.getReview(past.id))!.rating).toBe(4);
    expect(proposals).toHaveLength(0);
  });

  it("turns writes from outside input into proposals that execute on approval", async () => {
    const t = await lisbon();
    const { call, proposals } = await mcp("email");
    const r = await call("add_trip_items", { tripId: t.id, items: [{ kind: "flight", title: "TP1331", start: "2027-04-10T07:10", bookingRef: "ABC123", status: "booked" }] });
    expect(r.text).toContain("proposal p1");
    expect(await store.listItems(t.id)).toHaveLength(0);
    expect(proposals[0]!.actionType).toBe("travel.items.add");
    const exec = createTravelExecutors(ops)["travel.items.add"]!;
    exec.validate(proposals[0]!.payload);
    expect(await exec.execute(proposals[0]!.payload)).toContain("ref ABC123");
    expect(await store.listItems(t.id)).toHaveLength(1);
    expect(() => exec.validate({ tripId: t.id, items: [] })).toThrow(/Invalid payload/);
  });
});
