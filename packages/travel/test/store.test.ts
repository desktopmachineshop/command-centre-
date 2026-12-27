import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createTravelExecutors, createTravelMcpServer, type PgTravelStore, TRAVEL_PACKING_NOTES_MIGRATION_SQL, TRAVEL_PACKING_PEOPLE_MIGRATION_SQL, TravelInputError, type TravelOps } from "../src";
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
    await call("save_template", { name: "Weekend", items: [{ text: "Charger", section: "Tech" }, { text: "Socks", traveller: "Dave", perNight: 1 }] });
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

  it("keeps what's taken off a list, with why, and puts it back only when asked", async () => {
    const t = await lisbon();
    const tpl = await store.createTemplate("City break", "packing");
    await store.addTemplateItems(tpl.id, [{ text: "Socks", perPerson: true, perNight: 1 }, { text: "Umbrella" }]);
    const other = await store.createTemplate("Rain", "packing");
    await store.addTemplateItems(other.id, [{ text: "umbrella" }, { text: "Wellies" }]);
    const said: string[] = [];
    ops.onPackingLesson = async (trip, now, before) => {
      said.push(`${trip.title}: ${now?.reason ?? "-"} (was ${before?.reason ?? "-"})`);
      return now?.reason === "never" ? "personal/packing/noah.md" : null;
    };
    const list = await store.applyPackingTemplate(t.id, tpl.id);
    const id = (text: string, who: string | null = null) => list.find((p) => p.text === text && p.traveller === who)!.id;
    await store.setPacked(t.id, [id("Socks", "Noah")], true);

    await ops.removePacking(t.id, [id("Socks", "Noah"), id("Umbrella")], "dave");
    expect((await store.listPacking(t.id)).map((p) => `${p.text} ${p.traveller}`)).toEqual(["Socks Dave"]);
    expect((await store.listTrips())[0]).toMatchObject({ packed: 0, toPack: 1 });
    expect(said).toEqual([]);
    // It's off: not ticked, changed or taken off again.
    expect(await store.setPacked(t.id, [id("Umbrella")], true)).toBe(0);
    expect(await store.updatePacking(id("Umbrella"), { text: "Parasol" })).toBeNull();
    expect(await ops.removePacking(t.id, [id("Umbrella")], "dave")).toEqual([]);
    // Neither its own template nor another with the same thing brings it back.
    expect(await store.applyPackingTemplate(t.id, tpl.id)).toHaveLength(0);
    expect((await store.applyPackingTemplate(t.id, other.id)).map((p) => p.text)).toEqual(["Wellies"]);

    // Why, said afterwards, then changed.
    expect(await ops.explainRemoval(id("Umbrella"), { reason: "this_trip" })).toMatchObject({ item: { reason: "this_trip", removedBy: "dave" }, rules: null });
    expect(await ops.explainRemoval(id("Socks", "Noah"), { reason: "other", words: "Too  itchy" })).toMatchObject({ item: { reason: "other", words: "Too itchy", qty: 5 } });
    expect(await ops.explainRemoval(id("Socks", "Noah"), { reason: "never" })).toMatchObject({ rules: "personal/packing/noah.md" });
    await expect(ops.explainRemoval(id("Umbrella"), { reason: "other", words: " " })).rejects.toThrow(/say why/);
    expect(await ops.explainRemoval(id("Socks", "Dave"), { reason: "never" })).toBeNull();
    expect(said).toEqual(["Lisbon: this_trip (was -)", "Lisbon: other (was -)", "Lisbon: never (was other)"]);

    // The agent sees what's off and why, and can't put it back by mistake.
    const { call } = await mcp(null);
    const seen = (await call("packing_list", { tripId: t.id })).text;
    expect(seen).toMatch(/Taken off this list[^]*- Socks ×5 \(Noah\): never pack it/);
    expect(seen).toContain("- Umbrella: not this trip");
    const tried = await call("add_packing_items", { tripId: t.id, items: [{ text: "umbrella" }, { text: "socks", traveller: "Noah" }, { text: "Blanket" }] });
    expect(tried.text).toContain("Added 1 item to the packing list. Left off, because they were taken off this list");
    expect((await store.listPacking(t.id)).map((p) => p.text)).toEqual(["Socks", "Wellies", "Blanket"]);
    expect((await call("add_packing_items", { tripId: t.id, items: [{ text: "Umbrella" }], putBack: true })).text).toBe("Added 1 item to the packing list.");
    expect((await store.listRemovedPacking(t.id)).map((p) => p.text)).toEqual(["Socks"]);

    // Undone: back where it was, still ticked, and what was said is taken back.
    expect(await ops.restorePacking(id("Socks", "Noah"))).toMatchObject({ packed: true, qty: 5 });
    expect(said.at(-1)).toBe("Lisbon: - (was never)");
    expect((await store.listPacking(t.id)).map((p) => `${p.text} ${p.traveller ?? ""}`.trim())).toEqual(["Socks Dave", "Socks Noah", "Wellies", "Blanket", "Umbrella"]);
    expect(await ops.restorePacking(id("Socks", "Noah"))).toBeNull();
    expect(await store.listRemovedPacking(t.id)).toEqual([]);

    // Too many isn't unwanted: it goes back with fewer.
    await ops.removePacking(t.id, [id("Socks", "Noah")], "dave");
    for (const qty of [5, 6]) await expect(ops.lowerPacking(id("Socks", "Noah"), qty)).rejects.toThrow(/fewer than 5/);
    expect(await ops.lowerPacking(id("Socks", "Noah"), 3)).toMatchObject({ item: { text: "Socks", qty: 3, packed: true } });
    expect(said.at(-1)).toBe("Lisbon: too_many (was -)");
    expect(await ops.lowerPacking(id("Socks", "Noah"), 2)).toBeNull();
    expect(await store.listRemovedPacking(t.id)).toEqual([]);

    // The agent, told by Dave, says why too; its own tidying doesn't keep a thing off.
    const now = await store.listPacking(t.id);
    const at = (text: string) => now.find((p) => p.text === text)!.id;
    await call("remove_packing_items", { tripId: t.id, ids: [at("Blanket")], words: "It lives in the car" });
    await call("remove_packing_items", { tripId: t.id, ids: [at("Wellies")] });
    expect(said.at(-1)).toBe("Lisbon: other (was -)");
    const after = (await call("packing_list", { tripId: t.id })).text;
    expect(after).toContain('- Blanket: "It lives in the car"');
    expect(after.split("Taken off this list")[1]).not.toContain("Wellies");
    expect((await call("remove_packing_items", { tripId: t.id, ids: [at("Umbrella")], reason: "other" })).isError).toBe(true);
    expect((await store.listPacking(t.id)).map((p) => p.text)).toContain("Umbrella");
  });

  it("refuses an agent's lines that aren't one thing on the right person's list, and points out the ones there", async () => {
    const t = await lisbon();
    const { call } = await mcp(null);
    const add = (items: unknown[]) => call("add_packing_items", { tripId: t.id, items });
    const bad = await add([{ text: "Toothbrush and toothpaste", qty: 3 }, { text: "Gloves" }, { text: "Lock up the house" }, { text: "Toothpaste" }]);
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/Nothing was saved[^]*"Toothbrush and toothpaste": more than one thing[^]*"Gloves": each person has their own[^]*"Lock up the house": something to do[^]*add_trip_jobs/);
    expect(bad.text).not.toContain('"Toothpaste"');
    expect(await store.listPacking(t.id)).toEqual([]);
    // Whose it is can come any way it's understood; a thing with "and" in its name is let through when it says so.
    expect((await add([{ text: "Toothbrush", traveller: "Dave" }, { text: "Toothbrush", section: "Noah" }, { text: "Noah: gloves" }, { text: "Toothpaste" }, { text: "Hide and seek game", asIs: true }])).text).toBe("Added 5 items to the packing list.");

    // What's there from before, or that Dave typed himself, is pointed out unless it's in the bag.
    const [both, wet] = await store.addPacking(t.id, [{ text: "Umbrella / waterproofs", section: "Other" }, { text: "Wallet, cards and cash" }]);
    await store.setPacked(t.id, [wet!.id], true);
    const odd = (await call("packing_list", { tripId: t.id })).text.split("These don't look right")[1]!;
    expect(odd).toContain(`- Umbrella / waterproofs (id ${both!.id}): more than one thing`);
    expect(odd).not.toContain("Wallet");
    // Its number or note can be changed as it is, but not to another grouped name.
    expect((await call("update_packing_items", { tripId: t.id, items: [{ id: both!.id, note: "Dublin 2026: used daily" }] })).isError).toBeFalsy();
    expect(await call("update_packing_items", { tripId: t.id, items: [{ id: both!.id, text: "Umbrella or poncho" }] })).toMatchObject({ isError: true });
    expect((await call("update_packing_items", { tripId: t.id, items: [{ id: both!.id, text: "Umbrella" }] })).text).toContain("Changed 1 item");

    // Templates too, but what's on one already can still have its rules changed; tasks templates are for jobs.
    const tpl = await store.createTemplate("Car", "packing");
    await store.addTemplateItems(tpl.id, [{ text: "Rug or blanket" }, { text: "toothpaste" }]);
    expect((await call("save_template", { name: "Car", items: [{ text: "Rug or blanket", note: "Dublin 2026: warm" }, { text: "Warm coat", perPerson: true }] })).text).toContain("1 item added, 1 changed");
    expect(await call("save_template", { name: "Car", items: [{ text: "Warm hat" }] })).toMatchObject({ isError: true });
    expect((await call("save_template", { name: "Leaving", kind: "tasks", items: [{ text: "Lock up and turn off the lights" }] })).isError).toBeFalsy();
    // Applied: the toothpaste is on the list already, so it isn't doubled up.
    await call("apply_templates", { tripId: t.id, templates: ["Car"] });
    expect((await store.listPacking(t.id)).filter((p) => p.text.toLowerCase() === "toothpaste")).toHaveLength(1);

    // From outside input it's refused before it waits for Dave.
    const outside = await mcp("email");
    expect(await outside.call("add_packing_items", { tripId: t.id, items: [{ text: "Hat and scarf" }] })).toMatchObject({ isError: true });
    expect(outside.proposals).toEqual([]);
  });

  it("lets a trusted run put numbers, names and notes right on a packing list, and on a template", async () => {
    const t = await lisbon();
    const other = await store.createTrip({ title: "Porto" }, "dave");
    const { call } = await mcp(null);
    await call("save_template", { name: "Baby", items: [{ text: "Muslins", section: "Baby", perNight: 1 }, { text: "Bibs", section: "Baby" }] });
    // Saved again: only the rules given change, and the note goes onto a trip's list with the item.
    const again = await call("save_template", { name: "Baby", items: [{ text: "muslins", section: "baby", perNight: 2, note: "Dublin 2026: didn't pack enough" }, { text: "Bibs", section: "Baby" }, { text: "Buggy", section: "Baby" }] });
    expect(again.text).toContain("1 item added, 1 changed, 1 already on it");
    // Without its section it's still the same item, unless two share the name.
    const [baby] = await store.listTemplates();
    expect((await call("save_template", { name: "Baby", items: [{ text: "Buggy", maxQty: 1 }] })).text).toContain("0 items added, 1 changed");
    await store.addTemplateItems(baby!.id, [{ text: "Towel", section: "Bath" }, { text: "Towel", section: "Beach" }]);
    expect((await call("save_template", { name: "Baby", items: [{ text: "Towel", maxQty: 2 }] })).text).toContain("1 item added");
    for (const i of (await store.getTemplate(baby!.id))!.items.filter((i) => i.text === "Towel")) await store.deleteTemplateItem(i.id);
    expect((await call("list_templates")).text).toContain("Muslins (Baby; 2 a night) note: Dublin 2026: didn't pack enough");
    await call("apply_templates", { tripId: t.id, templates: ["Baby"] });
    const [muslins, bibs] = await store.listPacking(t.id);
    expect(muslins).toMatchObject({ text: "Muslins", qty: 10, note: "Dublin 2026: didn't pack enough" });
    await store.setPacked(t.id, [bibs!.id], true);

    const done = await call("update_packing_items", { tripId: t.id, items: [{ id: muslins!.id, qty: 11 }, { id: bibs!.id, qty: 12, traveller: "Noah", note: "Porto 2025: never used\nBath 2025: never used" }] });
    expect(done.text).toBe("Changed 2 items on the packing list: Muslins ×11, Bibs ×12 (Noah).");
    // Only what was given changed: the tick, the note and the template it came from stay.
    expect(await store.getPacking(muslins!.id)).toMatchObject({ qty: 11, note: "Dublin 2026: didn't pack enough", templateItemId: muslins!.templateItemId });
    expect(await store.getPacking(bibs!.id)).toMatchObject({ packed: true, section: "Baby" });
    expect((await call("packing_list", { tripId: t.id })).text).toContain(`[x] Bibs ×12 (id ${bibs!.id}) note: Porto 2025: never used; Bath 2025: never used`);

    // Given to Noah since, the bibs are still the template's: applying it again doesn't double them.
    expect((await call("apply_templates", { tripId: t.id, templates: ["Baby"] })).text).toContain("0 packing items");

    // One that isn't on this trip's list: nothing changes, the others included.
    const [theirs] = await store.addPacking(other.id, [{ text: "Umbrella" }]);
    expect(await call("update_packing_items", { tripId: t.id, items: [{ id: muslins!.id, qty: 1 }, { id: theirs!.id, qty: 2 }] })).toMatchObject({ isError: true, text: expect.stringContaining(theirs!.id) });
    expect((await store.getPacking(muslins!.id))!.qty).toBe(11);

    const outside = await mcp("email");
    await outside.call("update_packing_items", { tripId: t.id, items: [{ id: muslins!.id, qty: 3 }] });
    expect(outside.proposals).toMatchObject([{ actionType: "travel.packing.update", summary: "Change on the packing list: Muslins ×3" }]);
    expect((await store.getPacking(muslins!.id))!.qty).toBe(11);
  });

  it("moves comments in brackets out of the names of packing items, losing nothing", async () => {
    await pool.query("alter table template_items drop column note; alter table trip_list_items drop column note");
    const [soon, past] = [await lisbon(), await store.createTrip({ title: "Dublin", status: "done" }, "dave")];
    const [packing, tasks] = [await store.createTemplate("Baby", "packing"), await store.createTemplate("Before", "tasks")];
    const line = (table: string, owner: string, id: string, text: string) => pool.query(`insert into ${table} (id, ${owner}, text, position) values (gen_random_uuid(), $1, $2, 0)`, [id, text]);
    await line("template_items", "template_id", packing.id, "Muslins (we ran short in Dublin, Dec 2026)");
    await line("template_items", "template_id", tasks.id, "Check in (24 hours before)");
    for (const text of ["Nappies (2 days plus spares)", "Phone (Dave's) charger", "Bibs", "(spare)", "Socks ()"]) await line("trip_list_items", "trip_id", soon.id, text);
    await line("trip_list_items", "trip_id", past.id, "Travel cot (one free)");
    await pool.query(TRAVEL_PACKING_NOTES_MIGRATION_SQL);
    const texts = async (id: string) => (await store.listPacking(id)).map((i) => `${i.text}|${i.note}`).sort();
    expect((await store.getTemplate(packing.id))!.items).toMatchObject([{ text: "Muslins", note: "We ran short in Dublin, Dec 2026" }]);
    expect((await store.getTemplate(tasks.id))!.items).toMatchObject([{ text: "Check in (24 hours before)", note: "" }]);
    expect(await texts(soon.id)).toEqual(["(spare)|", "Bibs|", "Nappies|2 days plus spares", "Phone (Dave's) charger|", "Socks ()|"]);
    // A trip that's over stays as it was.
    expect(await texts(past.id)).toEqual(["Travel cot (one free)|"]);
  });

  it("moves names out of packing items into their tag, on templates and trips not over yet", async () => {
    await pool.query("alter table template_items drop column traveller");
    const who = ["Dave", "Noah", "Bourbon"];
    const soon = await store.createTrip({ title: "Scotland", travellers: who }, "dave");
    const past = await store.createTrip({ title: "Dublin", travellers: who, status: "done" }, "dave");
    const [dog, tasks] = [await store.createTemplate("Dog", "packing"), await store.createTemplate("Before", "tasks")];
    const line = (table: string, owner: string, id: string, section: string, text: string, extra = "null") =>
      pool.query(`insert into ${table} (id, ${owner}, section, text, ${table === "template_items" ? "note" : "traveller"}, position) values (gen_random_uuid(), $1, $2, $3, ${extra}, 0)`, [id, section, text]);
    await line("template_items", "template_id", dog.id, "Bourbon", "Bourbon: food", "''");
    await line("template_items", "template_id", dog.id, "Noah", "Noah outfits", "''");
    await line("template_items", "template_id", dog.id, "Car", "Boot liner", "''");
    await line("template_items", "template_id", tasks.id, "", "Noah: book the nursery off", "''");
    for (const [section, text, traveller] of [["Bourbon", "Bourbon: poo bags", "null"], ["Bourbon", "Bourbon: warm coat", "'Bourbon'"], ["Noah", "Muslins", "null"], ["Clothes", "Socks", "'Dave'"], ["Tech", "Tablet for Noah's films", "null"], ["Other", "Dave's hat", "null"]])
      await line("trip_list_items", "trip_id", soon.id, section!, text!, traveller);
    await line("trip_list_items", "trip_id", past.id, "Bourbon", "Bourbon: food");
    await pool.query(TRAVEL_PACKING_PEOPLE_MIGRATION_SQL);
    const texts = (items: { text: string; section: string; traveller: string | null }[]) => items.map((i) => `${i.text}|${i.section}|${i.traveller}`).sort();
    expect(texts((await store.getTemplate(dog.id))!.items)).toEqual(["Boot liner|Car|null", "Food||Bourbon", "Outfits||Noah"]);
    expect(texts((await store.getTemplate(tasks.id))!.items)).toEqual(["Noah: book the nursery off||null"]);
    expect(texts(await store.listPacking(soon.id))).toEqual(["Dave's hat|Other|null", "Muslins||Noah", "Poo bags||Bourbon", "Socks|Clothes|Dave", "Tablet for Noah's films|Tech|null", "Warm coat||Bourbon"]);
    expect(texts(await store.listPacking(past.id))).toEqual(["Bourbon: food|Bourbon|null"]);
  });

  it("keeps each person's things under their tag, however the agent writes them", async () => {
    const t = await store.createTrip({ title: "Scotland", travellers: ["Dave", "Noah", "Bourbon"] }, "dave");
    const { call } = await mcp(null);
    await call("save_template", { name: "Dog", items: [{ text: "Bourbon: lead", section: "Bourbon" }, { text: "Food", traveller: "Bourbon", perNight: 2 }] });
    expect((await call("list_templates")).text).toContain("Lead (for Bourbon)");
    // The same item, said another way.
    expect((await call("save_template", { name: "Dog", items: [{ text: "Lead", traveller: "bourbon", note: "Dublin 2026: forgotten" }] })).text).toContain("0 items added, 1 changed");
    await call("apply_templates", { tripId: t.id, templates: ["Dog"] });
    await call("add_packing_items", { tripId: t.id, items: [{ text: "Muslins", section: "Noah" }, { text: "Socks", section: "Clothes", traveller: "Dave" }, { text: "Toothpaste", section: "Toiletries" }] });
    const lines = (await call("packing_list", { tripId: t.id })).text.replace(/ \(id [^)]*\)/g, "");
    expect(lines).toContain("Bourbon:\n- [ ] Lead note: Dublin 2026: forgotten\n");
    expect(lines).toContain("Noah:\n- [ ] Muslins\nDave, Clothes:\n- [ ] Socks\nShared, Toiletries:\n- [ ] Toothpaste");
    // Renaming one keeps it theirs; given to someone else, it isn't put on again.
    const lead = (await store.listPacking(t.id)).find((i) => i.text === "Lead")!;
    await call("update_packing_items", { tripId: t.id, items: [{ id: lead.id, text: "Bourbon: long lead" }] });
    expect(await store.getPacking(lead.id)).toMatchObject({ text: "Long lead", traveller: "Bourbon" });
    await call("update_packing_items", { tripId: t.id, items: [{ id: lead.id, traveller: "Dave" }] });
    expect((await call("apply_templates", { tripId: t.id, templates: ["Dog"] })).text).toContain("0 packing items");
    // Bourbon stays at home: nothing of theirs goes on.
    const without = await store.createTrip({ title: "Porto", travellers: ["Dave"] }, "dave");
    expect((await call("apply_templates", { tripId: without.id, templates: ["Dog"] })).text).toContain("0 packing items");
    // One person's or one each, never both.
    const dog = (await store.listTemplates()).find((x) => x.name === "Dog")!;
    expect(await store.updateTemplateItem(dog.items[0]!.id, { perPerson: true })).toMatchObject({ perPerson: true, traveller: null });
    expect(await store.updateTemplateItem(dog.items[0]!.id, { traveller: "Noah" })).toMatchObject({ perPerson: false, traveller: "Noah" });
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
