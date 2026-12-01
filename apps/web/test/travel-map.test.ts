import { describe, expect, it } from "vitest";
import type { TripItem } from "../src/api";
import { dayColour, dayRoute, framePoints, greatCircle, mapPoints, unwrap } from "../src/travel-map";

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
});
