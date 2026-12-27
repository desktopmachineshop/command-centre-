import { describe, expect, it } from "vitest";
import { lineProblem, expandPackingTemplate, expandTasksTemplate, itineraryDays, itineraryText, packQuantity, tagOwner, type TemplateItem, type Trip, type TripItem, tripNights } from "../src";

const tItem = (over: Partial<TemplateItem>): TemplateItem => ({
  id: over.text ?? "x",
  templateId: "t",
  text: "x",
  section: "",
  perPerson: false,
  traveller: null,
  perNight: null,
  maxQty: null,
  tags: [],
  daysBefore: null,
  note: "",
  position: 0,
  ...over,
});

const trip = (over: Partial<Trip> = {}): Trip => ({
  id: "trip",
  title: "Lisbon",
  status: "booked",
  destination: "Lisbon",
  startDate: "2027-04-10",
  endDate: "2027-04-15",
  travellers: ["Dave", "Noah"],
  tags: ["city", "abroad"],
  notes: "",
  jobsListId: null,
  createdBy: "dave",
  createdAt: "",
  updatedAt: "",
  ...over,
});

const item = (over: Partial<TripItem>): TripItem => ({
  id: over.title ?? "i",
  tripId: "trip",
  kind: "activity",
  title: "x",
  startLocal: null,
  startTz: null,
  startsAt: null,
  endLocal: null,
  endTz: null,
  endsAt: null,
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
  routeKey: null,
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
  createdAt: "",
  updatedAt: "",
  ...over,
});

describe("packing templates", () => {
  it("counts nights from the dates", () => {
    expect(tripNights(trip())).toBe(5);
    expect(tripNights(trip({ endDate: null }))).toBeNull();
  });

  it("sizes per-night items, rounding up and capping", () => {
    expect(packQuantity({ perNight: 1, maxQty: null }, 5)).toBe(5);
    expect(packQuantity({ perNight: 0.5, maxQty: null }, 5)).toBe(3);
    expect(packQuantity({ perNight: 1, maxQty: 4 }, 10)).toBe(4);
    expect(packQuantity({ perNight: 1, maxQty: null }, null)).toBe(1);
    expect(packQuantity({ perNight: null, maxQty: 3 }, 5)).toBeNull();
  });

  it("expands per person, leaves out items for other kinds of trip", () => {
    const lines = expandPackingTemplate(
      [
        tItem({ text: "Passport", section: "Documents", perPerson: true, position: 0 }),
        tItem({ text: "Socks", perPerson: true, perNight: 1, maxQty: 7, position: 1 }),
        tItem({ text: "Suncream", tags: ["beach", "skiing"], position: 2 }),
        tItem({ text: "Plug adapter", tags: ["Abroad"], position: 3 }),
      ],
      trip(),
    );
    expect(lines.map((l) => `${l.text}|${l.traveller}|${l.qty}`)).toEqual([
      "Passport|Dave|null",
      "Passport|Noah|null",
      "Socks|Dave|5",
      "Socks|Noah|5",
      "Plug adapter|null|null",
    ]);
  });

  it("puts per-person items once when nobody is named", () => {
    expect(expandPackingTemplate([tItem({ text: "Toothbrush", perPerson: true })], trip({ travellers: [] }))).toHaveLength(1);
  });

  it("puts one person's things on their list, only when they're going", () => {
    const dog = [tItem({ text: "Lead", traveller: "Bourbon" }), tItem({ text: "Towel" })];
    const lines = (travellers: string[]) => expandPackingTemplate(dog, trip({ travellers })).map((l) => `${l.text}|${l.traveller}`);
    expect(lines(["Dave", "bourbon"])).toEqual(["Lead|bourbon", "Towel|null"]);
    expect(lines(["Dave"])).toEqual(["Towel|null"]);
    expect(lines([])).toEqual(["Lead|Bourbon", "Towel|null"]);
  });

  it("takes a person's name out of the text and the section, into the tag", () => {
    const names = ["Dave", "Noah", "Bourbon"];
    const tag = (text: string, section = "", traveller?: string | null) => {
      const t = tagOwner({ text, section, traveller }, names);
      return `${t.text}|${t.section}|${t.traveller ?? null}`;
    };
    expect(tag("Bourbon: food", "Bourbon")).toBe("Food||Bourbon");
    expect(tag("bourbon: lead", "Dog")).toBe("Lead|Dog|Bourbon");
    expect(tag("Noah outfits", "Clothes", "noah")).toBe("Outfits|Clothes|Noah");
    expect(tag("Muslins", "Noah")).toBe("Muslins||Noah");
    // Nobody's, or not a name in front: left as they are.
    expect(tag("Noah outfits", "Clothes")).toBe("Noah outfits|Clothes|null");
    expect(tag("Noah's ark book", "Toys", "Noah")).toBe("Noah's ark book|Toys|Noah");
    expect(tag("Tech: chargers", "Tech")).toBe("Tech: chargers|Tech|null");
    expect(tag("Noah", "Noah")).toBe("Noah||Noah");
  });

  it("dates jobs back from the start, never before today", () => {
    const jobs = expandTasksTemplate(
      [tItem({ text: "Book parking", daysBefore: 30, position: 0 }), tItem({ text: "Check in", daysBefore: 1, position: 1 }), tItem({ text: "Pack", position: 2 })],
      trip(),
      "2027-03-20",
    );
    expect(jobs).toEqual([
      { text: "Book parking", due: "2027-03-20" },
      { text: "Check in", due: "2027-04-09" },
      { text: "Pack", due: null },
    ]);
  });
});

describe("itinerary", () => {
  const items = [
    item({ title: "Flight out", kind: "flight", startLocal: "2027-04-10T07:10", startTz: "Europe/London", startsAt: "2027-04-10T06:10:00.000Z", endLocal: "2027-04-10T10:40", endTz: "Europe/Lisbon", place: "BRS", toPlace: "LIS" }),
    item({ title: "Hotel Avenida", kind: "stay", startLocal: "2027-04-10T15:00", startTz: "Europe/Lisbon", startsAt: "2027-04-10T14:00:00.000Z", endLocal: "2027-04-15T11:00", endTz: "Europe/Lisbon", place: "Av. da Liberdade" }),
    item({ title: "Sintra", day: "2027-04-12" }),
    item({ title: "Fado night" }),
  ];

  it("lists every day of the trip, with the stay on later nights", () => {
    const { days, undated } = itineraryDays(trip(), items);
    expect(days.map((d) => d.day)).toEqual(["2027-04-10", "2027-04-11", "2027-04-12", "2027-04-13", "2027-04-14", "2027-04-15"]);
    expect(days[0]!.items.map((i) => i.title)).toEqual(["Flight out", "Hotel Avenida"]);
    expect(days[0]!.staying).toBeNull();
    expect(days[1]!.staying?.title).toBe("Hotel Avenida");
    expect(days[2]!.items.map((i) => i.title)).toEqual(["Sintra"]);
    expect(days[5]!.staying).toBeNull();
    expect(undated.map((i) => i.title)).toEqual(["Fado night"]);
  });

  it("reads as text with local times and zones", () => {
    const t = itineraryText(trip(), items);
    expect(t).toContain("- 07:10–10:40 [flight] Flight out BRS → LIS (Europe/London → Europe/Lisbon)");
    expect(t).toContain("- staying at Hotel Avenida, Av. da Liberdade");
    expect(t).toContain("No date yet:");
  });

  it("tells one actual thing on the right list from groups, kinds of thing, personal things and jobs", () => {
    const kind = (text: string, owned = false) => {
      const p = lineProblem(text, owned);
      return p === null ? "ok" : p.startsWith("more than") ? "group" : p.startsWith("something to do") ? "job" : p.startsWith("each person") ? "own" : p.startsWith("a kind") ? "kind" : "brackets";
    };
    const all = (texts: string[], owned = false) => [...new Set(texts.map((t) => kind(t, owned)))];
    expect(all(["Toothbrush and toothpaste", "Umbrella / waterproofs", "Wipes, nappy bags, changing mat", "Sleeping bag or pyjamas", "Rug & throw", "Trousers/jeans"], true)).toEqual(["group"]);
    expect(all(["Shower stuff", "Baby toiletries", "Swimming things"], true)).toEqual(["kind"]);
    expect(all(["Lock up the house", "Lock up", "Check the tyres", "Set the lights on a timer", "Turn off the heating", "Charge the car", "Charge car", "Top up screenwash", "Tyre pressures checked", "Buy snacks"])).toEqual(["job"]);
    expect(all(["Underwear (4 days)", "Hat (if cold)"], true)).toEqual(["brackets"]);
    const own = ["Toothbrush", "Tooth brush", "Hairbrush", "Deodorant", "Warm coat", "Waterproofs", "Waterproof jacket", "Gloves", "Hat", "Wool hat", "Walking boots", "Wash bag", "Passport"];
    expect(all(own)).toEqual(["own"]);
    expect(all(own, true)).toEqual(["ok"]);
    expect(all(["Toothpaste", "Mouthwash", "Shampoo", "Umbrella", "Phone chargers", "Coat hangers", "Water bottle", "Charging cable", "Toiletries bag", "Pack of cards", "Lock", "Set of cutlery", "Topper", "Laundry bag", "Packs of wipes", "Handbag", "Brandy", "Corkscrew"])).toEqual(["ok"]);
  });
});
