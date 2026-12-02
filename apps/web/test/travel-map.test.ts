import { describe, expect, it } from "vitest";
import type { TripItem } from "../src/api";
import { dayColour, dayRoute, fanBox, fanOffsets, flightArc, framePoints, greatCircle, mapPoints, pinStacks, routeSummary, unwrap } from "../src/travel-map";

const item = (over: Partial<TripItem>): TripItem => ({
  id: over.title ?? "i",
  tripId: "t",
  kind: "activity",
  title: "x",
  startLocal: null,
  startTz: null,
  startsAt: null,
  endLocal: null,
  endTz: null,
  day: null,
  place: null,
  toPlace: null,
  placeLat: null,
  placeLng: null,
  placeGeo: null,
  toLat: null,
  toLng: null,
  toGeo: null,
  route: null,
  routeState: null,
  routeKm: null,
  routeMinutes: null,
  bookingRef: null,
  provider: null,
  cost: null,
  currency: null,
  status: "planned",
  notes: "",
  createdBy: "dave",
  ...over,
});

describe("trip map", () => {
  it("draws a flight as a great circle that bends towards the pole", () => {
    // London to New York: the arc's middle is well north of both ends.
    const arc = greatCircle({ lat: 51.47, lng: -0.45 }, { lat: 40.64, lng: -73.78 });
    expect(arc[0]).toEqual([-0.45, 51.47].map((n) => expect.closeTo(n, 6)));
    expect(arc.at(-1)![0]).toBeCloseTo(-73.78, 6);
    expect(arc[32]![1]).toBeGreaterThan(52);
  });

  it("keeps a date-line crossing continuous", () => {
    // Tokyo to Los Angeles goes east over 180°, so longitudes run past 180 rather than jumping to -180.
    const arc = greatCircle({ lat: 35.55, lng: 139.78 }, { lat: 33.94, lng: -118.41 });
    for (let n = 1; n < arc.length; n++) expect(Math.abs(arc[n]![0] - arc[n - 1]![0])).toBeLessThan(10);
    expect(arc.at(-1)![0]).toBeCloseTo(-118.41 + 360, 4);
    expect(unwrap([[170, 0], [-170, 0]])).toEqual([[170, 0], [190, 0]]);
  });

  it("puts points in itinerary order, and routes a day through them", () => {
    const items = [
      item({ title: "Lunch", startLocal: "2027-04-10T13:00", startsAt: "2027-04-10T12:00:00.000Z", placeLat: 38.71, placeLng: -9.14 }),
      item({
        title: "Flight",
        kind: "flight",
        startLocal: "2027-04-10T07:10",
        startsAt: "2027-04-10T06:10:00.000Z",
        endLocal: "2027-04-10T10:40",
        placeLat: 51.38,
        placeLng: -2.72,
        toLat: 38.77,
        toLng: -9.13,
      }),
      item({ title: "Somewhere", day: "2027-04-11" }),
    ];
    const pts = mapPoints(items);
    expect(pts.map((p) => `${p.item.title}:${p.end}:${p.time}`)).toEqual(["Flight:place:07:10", "Flight:to:10:40", "Lunch:place:13:00"]);
    const route = dayRoute(pts);
    expect(route.map((r) => r.flight)).toEqual([true, false]);
    expect(route.map((r) => r.routed)).toEqual([false, false]);
    // The flight is the flight item's own; the hop to lunch belongs to no item.
    expect(route.map((r) => r.itemId)).toEqual(["Flight", null]);
    expect(route[0]!.line.length).toBeGreaterThan(2);
    expect(route[1]!.line).toEqual([[-9.13, 38.77], [-9.14, 38.71]]);
    expect(dayColour(0)).not.toBe(dayColour(1));
    expect(dayColour(8)).toBe(dayColour(0));
  });

  it("frames the destination rather than the airports at home", () => {
    const bristol = { lat: 51.38, lng: -2.72 };
    const lisbon = [{ lat: 38.78, lng: -9.13 }, { lat: 38.71, lng: -9.14 }, { lat: 38.69, lng: -9.22 }];
    expect(framePoints([bristol, ...lisbon, bristol])).toEqual(lisbon);
    expect(framePoints([bristol, lisbon[0]!])).toHaveLength(2);
    // A road trip with no cluster keeps everything.
    const tour = [{ lat: 50, lng: 0 }, { lat: 52, lng: 4 }, { lat: 48, lng: 8 }];
    expect(framePoints(tour)).toEqual(tour);
  });

  it("bows a short flight so it reads as a flight, out and back side by side", () => {
    const bristol = { lat: 51.38, lng: -2.72 };
    const lisbon = { lat: 38.77, lng: -9.13 };
    const out = flightArc(bristol, lisbon);
    const back = flightArc(lisbon, bristol);
    expect(out[0]).toEqual([expect.closeTo(-2.72, 6), expect.closeTo(51.38, 6)]);
    expect(out.at(-1)![1]).toBeCloseTo(38.77, 6);
    // The way back goes from Lisbon to Bristol.
    expect(back[0]![1]).toBeCloseTo(38.77, 6);
    expect(back.at(-1)![1]).toBeCloseTo(51.38, 6);
    // Both bulge the same side of the straight line (its middle is at about -5.9° longitude):
    // side by side, the way back just inside the way out, not mirrored.
    const mid = (line: [number, number][]) => line[Math.floor(line.length / 2)]![0];
    expect(mid(out)).toBeLessThan(-5.9 - 1);
    expect(mid(back)).toBeLessThan(-5.9 - 0.5);
    expect(mid(back)).toBeGreaterThan(mid(out) + 0.5);
  });

  it("draws a drive or train along its route, and says how far and how long", () => {
    const route: [number, number][] = [[-9.1379, 38.714], [-9.2, 38.75], [-9.3854, 38.7993]];
    const drive = item({ title: "Drive", kind: "car", startLocal: "2027-04-12T09:00", startsAt: "2027-04-12T08:00:00.000Z", endLocal: "2027-04-12T09:30", placeLat: 38.714, placeLng: -9.1379, toLat: 38.7993, toLng: -9.3854, route, routeState: "found", routeKm: 27.8, routeMinutes: 26 });
    const [seg] = dayRoute(mapPoints([drive]));
    expect(seg).toEqual({ line: route, flight: false, routed: true, itemId: "Drive" });
    expect(routeSummary(drive)).toBe("28 km by road, about 26 min");
    expect(routeSummary({ ...drive, kind: "train", routeKm: 190.4, routeMinutes: 95 })).toBe("190 km by rail, about 1 h 35 min");
    expect(routeSummary({ ...drive, routeKm: 4.25, routeMinutes: 120 })).toBe("4.3 km by road, about 2 h");
    expect(routeSummary({ ...drive, routeState: "missing" })).toBeNull();
  });

  it("finds pins stacked on top of each other, and fans a stack out round its spot", () => {
    // 0 and 2 overlap, 2 and 3 are close (so all three are one stack), 1 is on its own.
    expect(pinStacks([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 5, y: 5 }, { x: 15, y: 12 }])).toEqual([[0, 2, 3], [1]]);
    // In a row to the left of the pin that stays, in order, the last next to it.
    expect(fanOffsets(1)).toEqual([[-32, 0]]);
    expect(fanOffsets(3)).toEqual([[-96, 0], [-64, 0], [-32, 0]]);
    expect(fanOffsets(2, 1)).toEqual([[64, 0], [32, 0]]);
    // More than a row's worth: the earliest go on a row above.
    expect(fanOffsets(7)).toEqual([[-32, -30], [0, -30], [-160, 0], [-128, 0], [-96, 0], [-64, 0], [-32, 0]]);
    // Far enough apart to pick one, and clear of the pin that stays.
    for (const n of [1, 2, 5, 6, 12]) {
      const f: [number, number][] = [[0, 0], ...fanOffsets(n)];
      for (let a = 0; a < f.length; a++) for (let b = a + 1; b < f.length; b++) expect(Math.hypot(f[a]![0] - f[b]![0], f[a]![1] - f[b]![1])).toBeGreaterThanOrEqual(30);
    }
    // The bubble: a slot round the row.
    expect(fanBox(fanOffsets(2))).toEqual({ width: 64 + 38, height: 38, centre: [-32, 0] });
  });
});
