import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createTravelMcpServer, distanceKm, EIRCODE_AREAS, eircodeOf, Geocoder, geoQuery, itineraryText, parseCoordinates, placeQueries, type PgTravelStore, TravelLocator, tripGpx, tripKml, tripPoints } from "../src";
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

  it("recognises Irish Eircodes, alone or in an address", () => {
    expect(eircodeOf("W12 KC82")).toEqual({ code: "W12 KC82", key: "W12", town: "Newbridge" });
    expect(eircodeOf("w12kc82")).toMatchObject({ code: "W12 KC82" });
    expect(eircodeOf("Main Street, Newbridge, Co. Kildare W12 KC82")).toMatchObject({ code: "W12 KC82" });
    expect(eircodeOf("D6W XY12")).toMatchObject({ key: "D6W", town: "Dublin 6W" });
    // Not a routing key, or not an Eircode at all.
    expect(eircodeOf("B12 KC82")).toBeNull();
    expect(eircodeOf("W12 8QQ")).toBeNull(); // a London postcode
    expect(eircodeOf("Hotel 123, Lisbon")).toBeNull();
    expect(Object.keys(EIRCODE_AREAS)).toHaveLength(139);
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

  it("puts an Eircode near its area's town without a Google key, and exactly with one", async () => {
    const osm = nominatim({ "newbridge, ireland": [53.1819, -6.7967], "w12 kc82": [34.49, 133.43] });
    const google: string[] = [];
    let key: string | null = null;
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.host !== "maps.test") return osm.fetch(input, init);
      google.push(url.searchParams.get("address")!);
      expect(url.searchParams.get("components")).toBe("country:IE");
      return Response.json({ status: "OK", results: [{ formatted_address: "1 Main St, Newbridge, Co. Kildare, W12 KC82", geometry: { location: { lat: 53.18, lng: -6.8 } } }] });
    }) as typeof globalThis.fetch;
    const geo = new Geocoder(store, { fetch, minIntervalMs: 0, googleKey: () => key, googleUrl: "https://maps.test/geocode/json" });
    // Never the text search (which finds a station in Japan): the area's town, in Ireland.
    const near = await geo.lookup("W12 KC82, Dublin");
    expect(near).toMatchObject({ lat: 53.1819, lng: -6.7967 });
    expect(near!.name).toMatch(/near Newbridge/);
    expect(osm.calls.map((c) => c.q)).toEqual(["newbridge, ireland"]);
    // With a key: Google, and the area guess is replaced.
    key = "k";
    expect(await geo.lookup("w12kc82")).toMatchObject({ lat: 53.18, lng: -6.8, name: "1 Main St, Newbridge, Co. Kildare, W12 KC82" });
    expect(await geo.lookup("W12 KC82")).toMatchObject({ lat: 53.18 });
    expect(google).toEqual(["W12 KC82"]);
  });

  it("asks Google for what OpenStreetMap can't find, once there's a key", async () => {
    const osm = nominatim({});
    let key: string | null = null;
    const asked: string[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.host !== "maps.test") return osm.fetch(input, init);
      asked.push(url.searchParams.get("address")!);
      return Response.json({ status: "OK", results: [{ formatted_address: "Somewhere Lane", geometry: { location: { lat: 1, lng: 2 } } }] });
    }) as typeof globalThis.fetch;
    const geo = new Geocoder(store, { fetch, minIntervalMs: 0, googleKey: () => key, googleUrl: "https://maps.test/geocode/json" });
    expect(await geo.lookup("Somewhere Lane")).toBeNull();
    key = "k";
    expect(await geo.lookup("Somewhere Lane")).toMatchObject({ lat: 1, lng: 2 });
    expect(osm.calls).toHaveLength(1);
    expect(asked).toEqual(["Somewhere Lane"]);
  });

  it("looks Eircodes up again that were missed or put outside Ireland, leaving pinned ones", async () => {
    const trip = await store.createTrip({ title: "Kildare" }, "dave");
    const [japan, missed, pinned, fine] = await store.addItems(
      trip.id,
      [
        { kind: "stay", title: "Cottage", place: "W12 KC82" },
        { kind: "activity", title: "Stud", toPlace: "R51 AC12", place: "Kildare town" },
        { kind: "activity", title: "Pinned", place: "W91 XY34" },
        { kind: "activity", title: "Fine", place: "W23 PX56" },
      ],
      "dave",
    );
    await store.setLocated(japan!.id, "place", "W12 KC82", { lat: 34.49, lng: 133.43 });
    await store.setLocated(missed!.id, "to", "R51 AC12", null);
    await store.setLocated(fine!.id, "place", "W23 PX56", { lat: 53.38, lng: -6.59 });
    await store.updateItem(pinned!.id, { placeLat: 10, placeLng: 10 });
    expect(await store.relocateEircodes()).toBe(2);
    const byTitle = Object.fromEntries((await store.listItems(trip.id)).map((i) => [i.title, i]));
    expect(byTitle.Cottage).toMatchObject({ placeGeo: null, placeLat: null });
    expect(byTitle.Stud).toMatchObject({ toGeo: null });
    expect(byTitle.Pinned).toMatchObject({ placeGeo: "set", placeLat: 10 });
    expect(byTitle.Fine).toMatchObject({ placeGeo: "found", placeLat: 53.38 });
    expect(await store.relocateEircodes()).toBe(0);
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
    expect(tripPoints(all).map((p) => `${p.day} ${p.end} ${p.item.title}`)).toEqual([
      "2027-04-10 place TP1331",
      "2027-04-10 to TP1331",
      // Untimed items on a day keep the itinerary's order (by title).
      "2027-04-11 place Mystery",
      "2027-04-11 place Tram 28 ride",
    ]);
    const gpx = tripGpx(trip, all);
    // One waypoint a place, with its stop number and what happens there.
    expect(gpx).toContain('<wpt lat="51.382700" lon="-2.719100"><name>1 Bristol Airport</name><desc>2027-04-10 · 07:10 · TP1331</desc></wpt>');
    expect(gpx).toContain("<name>2 Lisbon Airport</name><desc>2027-04-10 · 10:40 · TP1331 (arrive)</desc>");
    expect(gpx.match(/<name>\d+ [^<]+<\/name><\/rtept>/g)).toHaveLength(4);
    const kml = tripKml(trip, all);
    expect(kml).toContain("<Folder><name>2027-04-11</name>");
    expect(kml).toContain("<Placemark><name>4 Martim Moniz</name><description>Tram 28 ride</description>");
    expect(kml).toContain("<coordinates>-9.130000,38.700000 -9.136000,38.716000</coordinates>");
  });

  it("knows home from Settings: Home as a place, and its address found once", async () => {
    const osm = nominatim({ "1 high street, leeds": [53.8, -1.54], "2 low road, york": [53.96, -1.08] });
    ops.locator = new TravelLocator(store, new Geocoder(store, { fetch: osm.fetch, minIntervalMs: 0 }));
    const trip = await store.createTrip({ title: "Scotland", destination: "Scotland", startDate: "2027-04-10" }, "dave");
    const [out, back, other] = await store.addItems(
      trip.id,
      [
        { kind: "car", title: "Out", start: "2027-04-10T07:00", place: "Home", toPlace: "38.7, -9.1" },
        { kind: "car", title: "Back", start: "2027-04-12T07:00", place: "38.7, -9.1", toPlace: "Home, 1 High Street, Leeds" },
        { kind: "activity", title: "Other", start: "2027-04-11", place: "Home, 2 Low Road, York" },
      ],
      "dave",
    );
    await ops.locator.locate(trip.id);
    const now = async () => Object.fromEntries((await store.listItems(trip.id)).map((i) => [i.id, i]));
    // Not set yet: "Home" alone can't be found (and isn't searched for as a word); an address after it can.
    expect((await now())[out!.id]).toMatchObject({ placeGeo: "missing" });
    expect((await now())[back!.id]).toMatchObject({ toGeo: "found", toLat: 53.8 });
    expect(osm.calls.map((c) => c.q).sort()).toEqual(["1 high street, leeds", "2 low road, york"]);

    await expect(ops.setHome("Nowhere Lane")).rejects.toThrow(/couldn't find "Nowhere Lane"/);
    expect(await store.home()).toBeNull();
    expect(await ops.setHome("1 High Street, Leeds")).toEqual({ place: "1 High Street, Leeds", lat: 53.8, lng: -1.54 });
    await ops.locator.locate();
    expect(await store.home()).toEqual({ place: "1 High Street, Leeds", lat: 53.8, lng: -1.54 });
    expect((await now())[out!.id]).toMatchObject({ placeGeo: "found", placeLat: 53.8 });
    expect((await now())[other!.id]).toMatchObject({ placeGeo: "found", placeLat: 53.96 });
    const gpx = tripGpx(trip, await store.listItems(trip.id), await store.home());
    expect(gpx).toContain('<wpt lat="53.800000" lon="-1.540000"><name>1·5 Home</name>');

    // The chat's agent sees the same numbers.
    expect(itineraryText(trip, await store.listItems(trip.id), await store.home())).toMatch(/Back 38\.7, -9\.1 → Home, 1 High Street, Leeds .*stop 4 → 5/);

    await ops.clearHome();
    await ops.locator.locate();
    expect(await store.home()).toBeNull();
    expect((await now())[out!.id]).toMatchObject({ placeGeo: "missing" });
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
    expect(map).toMatch(/Belem Tower, Lisbon \[38.69160, -9.21600\] · stop 1$/m);
    expect(await call("get_trip", { id: trip.id })).toMatch(/Pasteis at Pasteis de Belem \(Europe\/Lisbon\) · stop 2/);
    expect(map).toContain('Not found on the map (give a fuller address, or coordinates): Mystery: "Nowhere at all"');
  });
});
