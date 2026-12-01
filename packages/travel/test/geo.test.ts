import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createTravelMcpServer, distanceKm, Geocoder, geoQuery, mapPoints, parseCoordinates, placeQueries, type PgTravelStore, TravelLocator, tripGpx, tripKml } from "../src";
import { DB_URL, freshOps } from "./db";

describe("place text", () => {
  it("reads coordinates typed as a place", () => {
    expect(parseCoordinates("38.7223, -9.1393")).toEqual({ lat: 38.7223, lng: -9.1393 });
    expect(parseCoordinates("38.7223 -9.1393")).toEqual({ lat: 38.7223, lng: -9.1393 });
    expect(parseCoordinates("95, 10")).toBeNull();
    expect(parseCoordinates("Hotel 1, Lisbon")).toBeNull();
  });

  it("normalises queries and expands airport codes", () => {
    expect(geoQuery("  Rossio   Station ")).toBe("rossio station");
    expect(geoQuery("LIS")).toBe("lis airport");
  });

  it("tries the destination first, unless the place already names it", () => {
    expect(placeQueries("Rossio station", "Lisbon, Portugal")).toEqual(["Rossio station, Lisbon, Portugal", "Rossio station"]);
    expect(placeQueries("Lisbon Airport", "Lisbon, Portugal")).toEqual(["Lisbon Airport"]);
    expect(placeQueries("BRS", "Lisbon")).toEqual(["BRS"]);
    expect(placeQueries("Rossio station", null)).toEqual(["Rossio station"]);
  });

  it("measures straight-line distance", () => {
    // Bristol Airport to Lisbon Airport: about 1,700 km.
    expect(distanceKm({ lat: 51.3827, lng: -2.7191 }, { lat: 38.7742, lng: -9.1342 })).toBeGreaterThan(1450);
    expect(distanceKm({ lat: 51.3827, lng: -2.7191 }, { lat: 38.7742, lng: -9.1342 })).toBeLessThan(1550);
  });
});

/** A pretend Nominatim: known places by query, everything else not found; records each request. */
function nominatim(known: Record<string, [number, number]>, opts: { failWith?: number } = {}) {
  const calls: { q: string; ua: string | null }[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const q = url.searchParams.get("q")!;
    calls.push({ q, ua: new Headers(init?.headers).get("user-agent") });
    if (opts.failWith) return new Response("busy", { status: opts.failWith });
    const hit = known[q];
    return Response.json(hit ? [{ lat: String(hit[0]), lon: String(hit[1]), display_name: `${q} (OSM)` }] : []);
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

describe.skipIf(!DB_URL)("finding places", () => {
  let pool: pg.Pool;
  let store: PgTravelStore;
  let ops: Awaited<ReturnType<typeof freshOps>>["ops"];

  beforeEach(async () => {
    await pool?.end();
    ({ pool, store, ops } = await freshOps());
  });
  afterAll(async () => {
    await pool?.end();
  });

  it("looks each place up once, paced, and caches misses too", async () => {
    const osm = nominatim({ "rossio station, lisbon": [38.714, -9.141] });
    const waits: number[] = [];
    const geo = new Geocoder(store, { fetch: osm.fetch, minIntervalMs: 1000, sleep: async (ms) => void waits.push(ms) });
    expect(await geo.lookup("Rossio Station, Lisbon")).toMatchObject({ lat: 38.714, lng: -9.141 });
    expect(await geo.lookup("rossio station,  lisbon".replace("  ", " "))).toMatchObject({ lat: 38.714 });
    expect(await geo.lookup("Nowhere Street")).toBeNull();
    expect(await geo.lookup("nowhere street")).toBeNull();
    expect(await geo.lookup("38.7, -9.1")).toMatchObject({ lat: 38.7, lng: -9.1 });
    expect(osm.calls.map((c) => c.q)).toEqual(["rossio station, lisbon", "nowhere street"]);
    expect(osm.calls[0]!.ua).toMatch(/^CommandCentre\//);
    expect(waits.length).toBe(1); // the second request waited for its slot
  });

  it("doesn't cache a failed lookup", async () => {
    const busy = nominatim({}, { failWith: 429 });
    const geo = new Geocoder(store, { fetch: busy.fetch, minIntervalMs: 0 });
    await expect(geo.lookup("Lisbon")).rejects.toThrow(/429/);
    expect(await store.cachedPlace("lisbon")).toBeNull();
  });

  it("locates a trip's items in the background, keeping coordinates that were given", async () => {
    const osm = nominatim({ "hotel avenida, lisbon": [38.72, -9.145], "bristol airport": [51.3827, -2.7191], "lisbon airport": [38.7742, -9.1342] });
    const located: string[] = [];
    const locator = new TravelLocator(store, new Geocoder(store, { fetch: osm.fetch, minIntervalMs: 0 }), { onLocated: (id) => located.push(id) });
    const trip = await store.createTrip({ title: "Lisbon", destination: "Lisbon", startDate: "2027-04-10", endDate: "2027-04-12" }, "dave");
    const [flight, hotel, tram, lost] = await store.addItems(
      trip.id,
      [
        { kind: "flight", title: "TP1331", start: "2027-04-10T07:10", startTz: "Europe/London", end: "2027-04-10T10:40", endTz: "Europe/Lisbon", place: "Bristol Airport", toPlace: "Lisbon Airport" },
        { kind: "stay", title: "Hotel Avenida", start: "2027-04-10T15:00", startTz: "Europe/Lisbon", place: "Hotel Avenida" },
        { kind: "activity", title: "Tram 28", start: "2027-04-11", place: "Martim Moniz", placeLat: 38.716, placeLng: -9.136 },
        { kind: "activity", title: "Mystery", start: "2027-04-11", place: "Somewhere unknown" },
      ],
      "dave",
    );
    expect(tram!.placeGeo).toBe("set");
    await locator.locate(trip.id);
    const items = new Map((await store.listItems(trip.id)).map((i) => [i.id, i]));
    expect(items.get(flight!.id)).toMatchObject({ placeLat: 51.3827, placeGeo: "found", toLat: 38.7742, toGeo: "found" });
    expect(items.get(hotel!.id)).toMatchObject({ placeLat: 38.72, placeGeo: "found" });
    expect(items.get(tram!.id)).toMatchObject({ placeLat: 38.716, placeGeo: "set" });
    expect(items.get(lost!.id)).toMatchObject({ placeLat: null, placeGeo: "missing" });
    expect(located).toEqual([trip.id]);
    // "Somewhere unknown, Lisbon" then "Somewhere unknown"; the Lisbon airport isn't asked with ", Lisbon" again.
    expect(osm.calls.map((c) => c.q)).toContain("somewhere unknown, lisbon");
    expect(osm.calls.map((c) => c.q)).toContain("somewhere unknown");

    // Changing the place looks it up again; giving coordinates keeps them.
    expect(await store.updateItem(hotel!.id, { place: "Hotel Avenida Palace" })).toMatchObject({ placeLat: null, placeGeo: null });
    expect(await store.updateItem(lost!.id, { placeLat: 38.7, placeLng: -9.13 })).toMatchObject({ placeLat: 38.7, placeGeo: "set" });
    expect(await store.updateItem(tram!.id, { title: "Tram 28 ride" })).toMatchObject({ placeLat: 38.716, placeGeo: "set" });
    await locator.locate(trip.id);
    expect((await store.getItem(hotel!.id))!.placeGeo).toBe("missing");

    const all = await store.listItems(trip.id);
    expect(mapPoints(all).map((p) => `${p.day} ${p.end} ${p.title}`)).toEqual([
      "2027-04-10 place TP1331",
      "2027-04-10 to TP1331",
      // Untimed items on a day keep the itinerary's order (by title).
      "2027-04-11 place Mystery",
      "2027-04-11 place Tram 28 ride",
    ]);
    const gpx = tripGpx(trip, all);
    expect(gpx).toContain('<wpt lat="51.382700" lon="-2.719100"><name>TP1331</name>');
    expect(gpx).toContain("<name>TP1331 (arrive)</name>");
    const kml = tripKml(trip, all);
    expect(kml).toContain("<Folder><name>2027-04-11</name>");
    expect(kml).toContain("<coordinates>-9.130000,38.700000 -9.136000,38.716000</coordinates>");
  });

  it("shows agents the map and looks places up for them", async () => {
    const osm = nominatim({ "belem tower, lisbon": [38.6916, -9.216] });
    const geocoder = new Geocoder(store, { fetch: osm.fetch, minIntervalMs: 0 });
    ops.locator = new TravelLocator(store, geocoder);
    const server = createTravelMcpServer({ ops, geocoder, caller: { createdBy: "agent", untrustedSource: async () => null }, propose: async () => ({ id: "x", status: "pending" }) });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown>) =>
      ((await client.callTool({ name, arguments: args })) as { content: { text: string }[] }).content.map((c) => c.text).join("\n");

    expect(await call("find_place", { query: "Belem Tower, Lisbon" })).toBe("belem tower, lisbon (OSM) [38.69160, -9.21600]");
    const trip = await store.createTrip({ title: "Lisbon", startDate: "2027-04-10" }, "dave");
    await call("add_trip_items", {
      tripId: trip.id,
      items: [
        { kind: "activity", title: "Belem", start: "2027-04-10T10:00", startTz: "Europe/Lisbon", place: "Belem Tower, Lisbon" },
        { kind: "food", title: "Pasteis", start: "2027-04-10T12:00", startTz: "Europe/Lisbon", place: "Pasteis de Belem", placeLat: 38.6975, placeLng: -9.2032 },
        { kind: "activity", title: "Mystery", start: "2027-04-10T15:00", startTz: "Europe/Lisbon", place: "Nowhere at all" },
      ],
    });
    await ops.locator.locate(trip.id);
    const map = await call("trip_map", { tripId: trip.id });
    expect(map).toContain("- 10:00 Belem: Belem Tower, Lisbon [38.69160, -9.21600]");
    expect(map).toMatch(/- 12:00 Pasteis: Pasteis de Belem \[38.69750, -9.20320\] \(1.3 km from the last, straight line\)/);
    expect(map).toContain('Not found on the map (give a fuller address, or coordinates): Mystery: "Nowhere at all"');
  });
});
