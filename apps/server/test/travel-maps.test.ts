import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN, DB_URL, makeServer, resetDatabase } from "./helpers";

/** A pretend Nominatim that knows two places and records what it was asked. */
function nominatim() {
  const asked: string[] = [];
  const known: Record<string, [number, number]> = { "bristol airport": [51.3827, -2.7191], "hotel avenida, lisbon": [38.72, -9.145] };
  const fetch = (async (input: string | URL | Request) => {
    const q = new URL(String(input)).searchParams.get("q")!;
    asked.push(q);
    const hit = known[q];
    return Response.json(hit ? [{ lat: String(hit[0]), lon: String(hit[1]), display_name: q }] : []);
  }) as typeof globalThis.fetch;
  return { fetch, asked };
}

/** A pretend OSRM (roads) and Transitous (rail); "??_ibE_ibE" is the polyline (0,0) → (1,1). */
function routers() {
  const asked: string[] = [];
  const fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    asked.push(url.host);
    if (url.host === "osrm.test") return Response.json({ code: "Ok", routes: [{ geometry: "??_ibE_ibE", distance: 157_000, duration: 6_000 }] });
    return Response.json({ itineraries: [] });
  }) as typeof globalThis.fetch;
  return { fetch, asked };
}

describe.skipIf(!DB_URL)("travel maps (server)", () => {
  let ctx: Awaited<ReturnType<typeof makeServer>>;
  const osm = nominatim();
  const router = routers();

  beforeAll(async () => {
    await resetDatabase(DB_URL!);
    ctx = await makeServer({
      env: { GEOCODER_URL: "https://nominatim.test", ROAD_ROUTING_URL: "https://osrm.test", RAIL_ROUTING_URL: "https://transit.test" },
      overrides: { geocoderFetch: osm.fetch, geocoderIntervalMs: 0, routingFetch: router.fetch, routingIntervalMs: 0 },
    });
  });
  afterAll(async () => ctx?.server.stop());

  const settle = async (id: string) => {
    for (let n = 0; n < 50; n++) {
      const view = (await ctx.api(`/api/travel/trips/${id}`)).body;
      if (!view.maps.locating) return view;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("places were never looked up");
  };

  it("looks up new places in the background, and exports the located ones", async () => {
    const trip = (await ctx.api("/api/travel/trips", { method: "POST", json: { title: "Lisbon & co", destination: "Lisbon", startDate: "2030-04-10", endDate: "2030-04-12" } })).body;
    await ctx.api(`/api/travel/trips/${trip.id}/items`, {
      method: "POST",
      json: {
        items: [
          { kind: "flight", title: "TP1331", start: "2030-04-10T07:10", startTz: "Europe/London", end: "2030-04-10T10:40", endTz: "Europe/Lisbon", place: "Bristol Airport", toPlace: "38.7742, -9.1342" },
          { kind: "stay", title: "Hotel Avenida", start: "2030-04-10T15:00", startTz: "Europe/Lisbon", place: "Hotel Avenida" },
          { kind: "activity", title: "Lost", start: "2030-04-11", place: "Nowhere" },
        ],
      },
    });
    const view = await settle(trip.id);
    expect(view.maps).toEqual({ on: true, locating: 0 });
    const byTitle = Object.fromEntries(view.items.map((i: any) => [i.title, i]));
    expect(byTitle.TP1331).toMatchObject({ placeLat: 51.3827, placeGeo: "found", toLat: 38.7742, toGeo: "found" });
    expect(byTitle["Hotel Avenida"]).toMatchObject({ placeLat: 38.72, placeGeo: "found" });
    expect(byTitle.Lost).toMatchObject({ placeGeo: "missing" });
    expect(osm.asked).toContain("hotel avenida, lisbon");
    expect(osm.asked).not.toContain("38.7742, -9.1342");

    // Pinned by hand: kept, and not looked up.
    const pinned = (await ctx.api(`/api/travel/items/${byTitle.Lost.id}`, { method: "PATCH", json: { placeLat: 38.7, placeLng: -9.1 } })).body;
    expect(pinned).toMatchObject({ placeLat: 38.7, placeGeo: "set" });
    // The trips list carries the located items, for each card's little map.
    const listed = (await ctx.api("/api/travel/trips")).body.find((t: any) => t.id === trip.id);
    expect(listed.mapItems.map((i: any) => i.title).sort()).toEqual(["Hotel Avenida", "Lost", "TP1331"]);

    const res = await ctx.server.app.request(`/api/travel/trips/${trip.id}/export/gpx`, { headers: { authorization: `Bearer ${ADMIN}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/gpx+xml");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="Lisbon-co.gpx"');
    const body = await res.text();
    expect(body).toContain("TP1331 (arrive)</desc>");
    expect(body).toContain('<wpt lat="38.700000" lon="-9.100000"><name>4 Nowhere</name><desc>2030-04-11 · Lost</desc>');
  });

  it("keeps home's address, for the trips and their maps", async () => {
    expect((await ctx.api("/api/travel/home")).body).toEqual({ home: null });
    expect((await ctx.api("/api/travel/home", { method: "PUT", json: { place: "Nowhere at all" } })).status).toBe(400);
    const home = { place: "Bristol Airport", lat: 51.3827, lng: -2.7191 };
    expect((await ctx.api("/api/travel/home", { method: "PUT", json: { place: "Bristol Airport" } })).body).toEqual({ home });
    const [trip] = (await ctx.api("/api/travel/trips")).body;
    expect(trip.home).toEqual(home);
    expect((await ctx.api(`/api/travel/trips/${trip.id}`)).body.home).toEqual(home);
    const body = await (await ctx.server.app.request(`/api/travel/trips/${trip.id}/export/gpx`, { headers: { authorization: `Bearer ${ADMIN}` } })).text();
    expect(body).toContain("<name>1 Home</name>");
    await ctx.api("/api/travel/home", { method: "DELETE" });
    expect((await ctx.api("/api/travel/home")).body).toEqual({ home: null });
  });

  it("routes a drive along the roads, and says when a train has no rail route", async () => {
    const trip = (await ctx.api("/api/travel/trips", { method: "POST", json: { title: "Roads and rails" } })).body;
    await ctx.api(`/api/travel/trips/${trip.id}/items`, {
      method: "POST",
      json: {
        items: [
          { kind: "car", title: "Drive", place: "0, 0", toPlace: "1, 1" },
          { kind: "train", title: "Island train", place: "10, 10", toPlace: "11, 11" },
        ],
      },
    });
    const view = await settle(trip.id);
    const byTitle = Object.fromEntries(view.items.map((i: any) => [i.title, i]));
    expect(byTitle.Drive).toMatchObject({ routeState: "found", routeKm: 157, routeMinutes: 100, route: [[0, 0], [1, 1]] });
    expect(byTitle["Island train"]).toMatchObject({ routeState: "missing", route: null });
    expect(router.asked).toEqual(["osrm.test", "transit.test"]);
    const kml = await (await ctx.server.app.request(`/api/travel/trips/${trip.id}/export/kml`, { headers: { authorization: `Bearer ${ADMIN}` } })).text();
    expect(kml).toContain("<name>Drive (road)</name><LineString>");
  });
});
