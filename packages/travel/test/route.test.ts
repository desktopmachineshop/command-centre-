import type pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { decodePolyline, lineKm, needsRoute, type PgTravelStore, RouteFinder, routeKey, simplify, TravelLocator } from "../src";
import { DB_URL, freshOps } from "./db";

/** Google's own example polyline (precision 5). */
const EXAMPLE = "_p~iF~ps|U_ulLnnqC_mqNvxq`@";

/** Encodes [lng, lat] points as a polyline, for fake router answers. */
function encode(points: [number, number][], precision: number): string {
  const f = 10 ** precision;
  let out = "";
  let pLat = 0;
  let pLng = 0;
  const num = (v: number) => {
    let n = v < 0 ? ~(v << 1) : v << 1;
    let s = "";
    while (n >= 0x20) {
      s += String.fromCharCode((0x20 | (n & 0x1f)) + 63);
      n >>= 5;
    }
    return s + String.fromCharCode(n + 63);
  };
  for (const [lng, lat] of points) {
    const la = Math.round(lat * f);
    const ln = Math.round(lng * f);
    out += num(la - pLat) + num(ln - pLng);
    pLat = la;
    pLng = ln;
  }
  return out;
}

describe("route geometry", () => {
  it("decodes polylines at either precision", () => {
    expect(decodePolyline(EXAMPLE)).toEqual([
      [-120.2, 38.5],
      [-120.95, 40.7],
      [-126.453, 43.252],
    ]);
    const line: [number, number][] = [[-0.1755, 51.5154], [-2.5813, 51.4491]];
    expect(decodePolyline(encode(line, 7), 7)).toEqual(line);
  });

  it("drops points that don't change the shape", () => {
    const straight: [number, number][] = [[0, 0], [0.5, 0.00001], [1, 0], [1, 1]];
    expect(simplify(straight)).toEqual([[0, 0], [1, 0], [1, 1]]);
    expect(lineKm([[0, 0], [1, 0]])).toBeCloseTo(111.2, 0);
  });

  it("keys a route by its mode and ends", () => {
    const train = { kind: "train" as const, placeLat: 51.5154, placeLng: -0.1755, toLat: 51.4491, toLng: -2.5813 };
    expect(routeKey(train)).toBe("rail|51.51540,-0.17550|51.44910,-2.58130");
    expect(routeKey({ ...train, kind: "flight" })).toBeNull();
    expect(routeKey({ ...train, toLat: null })).toBeNull();
  });
});

/** Pretend OSRM and Transitous, recording each request. */
function routers() {
  const asked: string[] = [];
  const road: [number, number][] = [[-9.1379, 38.714], [-9.17, 38.72], [-9.3, 38.76], [-9.3854, 38.7993]];
  const rail: [number, number][] = [[-0.1755, 51.5154], [-1.0, 51.46], [-1.8, 51.55], [-2.5813, 51.4491]];
  const fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    asked.push(`${url.host}${url.pathname}${url.pathname.includes("plan") ? `?time=${url.searchParams.get("time")}` : ""}`);
    if (url.host === "osrm.test") {
      if (url.pathname.includes("0,0;")) return Response.json({ code: "NoRoute" }, { status: 400 });
      return Response.json({ code: "Ok", routes: [{ geometry: encode(road, 5), distance: 27_835, duration: 1_564 }] });
    }
    return Response.json({
      itineraries: [
        {
          duration: 6_300, // includes 15 minutes waiting for the train
          legs: [
            { mode: "WALK", duration: 120, legGeometry: { points: encode([rail[0]!, rail[0]!], 7), precision: 7 } },
            { mode: "LONG_DISTANCE", duration: 5_160, legGeometry: { points: encode(rail, 7), precision: 7 } },
          ],
        },
      ],
    });
  }) as typeof globalThis.fetch;
  return { fetch, asked };
}

describe.skipIf(!DB_URL)("routes on trips", () => {
  let pool: pg.Pool;
  let store: PgTravelStore;
  const now = new Date("2027-03-01T09:00:00Z");

  beforeEach(async () => {
    await pool?.end();
    ({ pool, store } = await freshOps());
  });
  afterAll(async () => {
    await pool?.end();
  });

  it("routes drives along roads and trains along rail lines, and re-routes when an end moves", async () => {
    const r = routers();
    const finder = new RouteFinder({ fetch: r.fetch, roadUrl: "https://osrm.test", railUrl: "https://transit.test", minIntervalMs: 0, now: () => now });
    const locator = new TravelLocator(store, null, { routes: finder });
    const trip = await store.createTrip({ title: "UK and Portugal" }, "dave");
    const [drive, train, flight, island] = await store.addItems(
      trip.id,
      [
        { kind: "car", title: "Drive to Sintra", start: "2027-04-12T09:00", startTz: "Europe/Lisbon", placeLat: 38.714, placeLng: -9.1379, toLat: 38.7993, toLng: -9.3854 },
        // Far in the future: the timetable won't reach, so the route is asked for next week at the same time.
        { kind: "train", title: "GWR to Bristol", start: "2027-09-03T08:30", startTz: "Europe/London", placeLat: 51.5154, placeLng: -0.1755, toLat: 51.4491, toLng: -2.5813 },
        { kind: "flight", title: "TP1331", placeLat: 51.38, placeLng: -2.72, toLat: 38.77, toLng: -9.13 },
        { kind: "car", title: "Nowhere", placeLat: 0, placeLng: 0, toLat: 1, toLng: 1 },
      ],
      "dave",
    );
    expect(needsRoute(drive!, finder)).toBe(true);
    expect(needsRoute(flight!, finder)).toBe(false);
    await locator.locate(trip.id);
    const items = new Map((await store.listItems(trip.id)).map((i) => [i.id, i]));
    expect(items.get(drive!.id)).toMatchObject({ routeState: "found", routeKm: 27.835, routeMinutes: 26 });
    expect(items.get(drive!.id)!.route).toHaveLength(4);
    expect(items.get(train!.id)).toMatchObject({ routeState: "found", routeMinutes: 88 });
    expect(items.get(train!.id)!.route!.at(-1)).toEqual([-2.5813, 51.4491]);
    expect(items.get(flight!.id)).toMatchObject({ route: null, routeState: null });
    expect(items.get(island!.id)).toMatchObject({ route: null, routeState: "missing" });
    expect(r.asked).toContain("transit.test/api/v1/plan?time=2027-03-08T07:30:00.000Z");

    // Done once: another run asks nothing. Moving an end routes it again.
    r.asked.length = 0;
    await locator.locate(trip.id);
    expect(r.asked).toEqual([]);
    await store.updateItem(drive!.id, { toLat: 38.79, toLng: -9.39 });
    expect(needsRoute((await store.getItem(drive!.id))!, finder)).toBe(true);
    await locator.locate(trip.id);
    expect(r.asked).toEqual(["osrm.test/route/v1/driving/-9.1379,38.714;-9.39,38.79"]);
  });

  it("doesn't record a route when the router fails", async () => {
    const down = (async () => new Response("busy", { status: 503 })) as unknown as typeof fetch;
    const logs: string[] = [];
    const locator = new TravelLocator(store, null, { routes: new RouteFinder({ fetch: down, roadUrl: "https://osrm.test", minIntervalMs: 0 }), log: (l) => logs.push(l) });
    const trip = await store.createTrip({ title: "x" }, "dave");
    const [drive] = await store.addItems(trip.id, [{ kind: "car", title: "Drive", placeLat: 38.7, placeLng: -9.1, toLat: 38.8, toLng: -9.4 }], "dave");
    await locator.locate(trip.id);
    expect(await store.getItem(drive!.id)).toMatchObject({ routeState: null, routeKey: null });
    expect(logs[0]).toMatch(/503/);
  });
});
