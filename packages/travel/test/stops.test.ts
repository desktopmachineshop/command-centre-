import { describe, expect, it } from "vitest";
import { homeAddress, isHomeText, itemStops, type StopItem, stopRanges, stopsOn, stopText, tripLegs, tripPlaces, tripPoints, tripStops } from "../src/stops";

const HOME: [string, number, number] = ["1 High Street, Leeds", 53.35, -1.5];
const LANCASTER: [string, number, number] = ["Lancaster Services", 53.9614, -2.7597];
const SOUTHWAITE: [string, number, number] = ["Southwaite Services", 54.7982, -2.872];
const CUMNOCK: [string, number, number] = ["Cumnock", 55.4541, -4.2661];
const KILLEARN: [string, number, number] = ["Killearn", 56.044, -4.3727];
const home = { place: HOME[0], lat: HOME[1], lng: HOME[2] };

type At = [string, number, number];
/** An item at local (UTC) times: "2026-12-28 06:30", or just the day. */
const item = (title: string, kind: string, start: string | null, at: At | null, end: string | null = null, to: At | null = null): StopItem => {
  const local = (s: string | null) => (s && s.length > 10 ? s.replace(" ", "T") : null);
  const endLocal = end && (local(end) ?? `${end}T00:00`);
  return {
    id: title, kind, title,
    startLocal: local(start), startsAt: local(start) && `${local(start)}:00.000Z`, day: start && start.length === 10 ? start : null,
    endLocal, endsAt: endLocal && `${endLocal}:00.000Z`,
    place: at?.[0] ?? null, placeLat: at?.[1] ?? null, placeLng: at?.[2] ?? null,
    toPlace: to?.[0] ?? null, toLat: to?.[1] ?? null, toLng: to?.[2] ?? null,
  };
};

/** Shaped like a real trip: drives with charge stops, nights away, and the same services on the way back. */
const scotland = [
  item("Drive 1", "car", "2026-12-28 06:30", HOME, "2026-12-28 08:25", LANCASTER),
  item("Charge 1", "activity", "2026-12-28 08:25", LANCASTER),
  item("Drive 2", "car", "2026-12-28 08:55", LANCASTER, "2026-12-28 10:07", SOUTHWAITE),
  item("Charge 2", "activity", "2026-12-28 10:10", SOUTHWAITE),
  item("Drive 3", "car", "2026-12-28 10:40", SOUTHWAITE, "2026-12-28 12:35", CUMNOCK),
  item("Lunch", "food", "2026-12-28 12:35", CUMNOCK),
  item("Night 1", "stay", "2026-12-28 18:00", CUMNOCK, "2026-12-29"),
  item("Day out", "activity", "2026-12-29 09:00", CUMNOCK),
  item("Drive 4", "car", "2026-12-29 16:00", CUMNOCK, "2026-12-29 17:20", KILLEARN),
  item("Night 2", "stay", "2026-12-29 17:45", KILLEARN, "2026-12-31"),
  item("Drive 5", "car", "2026-12-31 07:30", KILLEARN, "2026-12-31 12:00", LANCASTER),
  item("Charge 3", "activity", "2026-12-31 12:05", LANCASTER),
  item("Drive 6", "car", "2026-12-31 12:35", LANCASTER, "2026-12-31 14:35", HOME),
];

describe("a trip's stops", () => {
  const points = tripPoints(scotland, home);
  const stops = tripStops(points);

  it("numbers the places it goes to once through the trip, not each entry or each day", () => {
    expect(stops.map((s) => `${s.n} ${s.label}`)).toEqual(["1 Home", "2 Lancaster Services", "3 Southwaite Services", "4 Cumnock", "5 Killearn", "6 Lancaster Services", "7 Home"]);
    // The night at Cumnock is still stop 4 the next morning.
    expect(stops[3]!.days).toEqual(["2026-12-28", "2026-12-29"]);
    expect(stops[3]!.points.map((p) => p.item.title)).toEqual(["Drive 3", "Lunch", "Night 1", "Day out", "Drive 4"]);
    expect(stopsOn(stops, "2026-12-29").map((s) => s.n)).toEqual([4, 5]);
  });

  it("puts a place come back to on the map once, with both numbers", () => {
    expect(tripPlaces(points, stops).map((p) => `${stopRanges(p.stops.map((s) => s.n))} ${p.label}${p.home ? " (home)" : ""}`)).toEqual([
      "1·7 Home (home)", "2·6 Lancaster Services", "3 Southwaite Services", "4 Cumnock", "5 Killearn",
    ]);
  });

  it("gives each item its stop, and a journey both of its ends'", () => {
    const of = itemStops(stops);
    expect(["Drive 1", "Charge 1", "Drive 3", "Drive 6"].map((t) => stopText(of.get(t)))).toEqual(["1 → 2", "2", "3 → 4", "6 → 7"]);
    expect(stopText(of.get("nothing"))).toBeNull();
  });

  it("draws each journey once, with no extra lines between items at the same place", () => {
    expect(tripLegs(points).map((l) => l.journey?.title ?? "hop")).toEqual(["Drive 1", "Drive 2", "Drive 3", "Drive 4", "Drive 5", "Drive 6"]);
  });

  it("orders each end by its own time", () => {
    const trip = [
      item("Ferry", "ferry", "2027-03-01 21:00", HOME, "2027-03-02 08:00", LANCASTER),
      item("Hire car", "car", "2027-03-02 09:00", SOUTHWAITE, "2027-03-05 09:00", KILLEARN),
      item("Museum", "activity", "2027-03-03 10:00", CUMNOCK),
    ];
    const pts = tripPoints(trip);
    // The car goes back after the museum; collecting it and handing it back isn't a drive.
    expect(tripStops(pts).map((s) => s.label)).toEqual([HOME[0], "Lancaster Services", "Southwaite Services", "Cumnock", "Killearn"]);
    expect(tripLegs(pts).map((l) => `${l.journey?.title ?? "hop"} ${l.day}`)).toEqual(["Ferry 2027-03-01", "hop 2027-03-02", "hop 2027-03-03", "hop 2027-03-05"]);
  });

  it("puts a break during a drive between its ends, and draws only the drive", () => {
    const pts = tripPoints([item("Drive", "car", "2027-03-01 09:00", HOME, "2027-03-01 13:00", CUMNOCK), item("Coffee", "food", "2027-03-01 10:30", LANCASTER)]);
    expect(tripStops(pts).map((s) => s.label)).toEqual([HOME[0], "Lancaster Services", "Cumnock"]);
    expect(tripLegs(pts).map((l) => l.journey?.title ?? "hop")).toEqual(["Drive"]);
  });

  it("checks in to a stay with no time after the day's journey there", () => {
    const pts = tripPoints([item("Hotel", "stay", "2027-03-01", KILLEARN, "2027-03-03"), item("Drive", "car", "2027-03-01 09:00", HOME, "2027-03-01", LANCASTER)]);
    expect(tripStops(pts).map((s) => s.label)).toEqual([HOME[0], "Lancaster Services", "Killearn"]);
    // A date with no time isn't midnight.
    expect(pts[1]!.time).toBeNull();
  });

  it("leaves things with no date out of the numbering, but on the map", () => {
    const pts = tripPoints([item("Castle", "activity", null, SOUTHWAITE), item("Lunch", "food", "2027-03-01 12:00", CUMNOCK)]);
    expect(tripPlaces(pts).map((p) => [p.label, p.stops.map((s) => s.n), p.undated.length])).toEqual([["Cumnock", [1], 0], ["Southwaite Services", [], 1]]);
  });

  it("keeps the café next door apart", () => {
    const near = (m: number): At => ["Café", CUMNOCK[1] + m / 111_195, CUMNOCK[2]];
    const n = (m: number) => tripStops(tripPoints([item("A", "activity", "2027-03-01 09:00", CUMNOCK), item("B", "food", "2027-03-01 10:00", near(m))])).length;
    expect([n(20), n(90)]).toEqual([1, 2]);
  });

  it("knows home by its address, by the word, and by where it is", () => {
    expect([homeAddress("Home"), homeAddress(" home, 1 High Street"), homeAddress("Home Bargains, Leeds"), homeAddress(null)]).toEqual(["", "1 High Street", null, null]);
    expect(isHomeText("1 high street,  leeds", { ...home, place: "1 High Street, Leeds" })).toBe(true);
    expect(isHomeText("Home, 2 Low Road", home)).toBe(false);
    expect(isHomeText("Home, 2 Low Road", null)).toBe(true);
    const at = (place: string, lat = 0) => tripPoints([item("x", "activity", "2027-03-01", [place, lat || HOME[1], HOME[2]])], home)[0]!.home;
    expect([at("Our house"), at("Our house", 53.36), at("Home", 53.36)]).toEqual([true, false, true]);
  });

  it("shortens runs of numbers", () => {
    expect([stopRanges([3]), stopRanges([1, 8]), stopRanges([4, 2, 3, 7]), stopRanges([])]).toEqual(["3", "1·8", "2–4·7", ""]);
  });
});
