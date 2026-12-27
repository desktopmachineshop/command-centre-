import { addDays, isDate, zonedToUtc } from "@cc/pa";
import { itemStops, startKey, stopText, type TravelHome, tripPoints, tripStops } from "./stops";

export const TRIP_STATUSES = ["idea", "planning", "booked", "travelling", "done"] as const;
export type TripStatus = (typeof TRIP_STATUSES)[number];

export const ITEM_KINDS = ["flight", "train", "ferry", "bus", "car", "stay", "activity", "food", "note"] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];
/** Kinds that go from one place to another (place → toPlace). */
export const TRAVEL_KINDS: readonly ItemKind[] = ["flight", "train", "ferry", "bus", "car"];

export const ITEM_STATUSES = ["idea", "planned", "booked"] as const;
export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const TEMPLATE_KINDS = ["packing", "tasks"] as const;
export type TemplateKind = (typeof TEMPLATE_KINDS)[number];

export type CreatedBy = "dave" | "agent";

export type GeoState = "set" | "found" | "missing";

export interface Trip {
  id: string;
  title: string;
  status: TripStatus;
  destination: string | null;
  /** YYYY-MM-DD, the day of leaving. */
  startDate: string | null;
  /** YYYY-MM-DD, the day of coming home. */
  endDate: string | null;
  travellers: string[];
  tags: string[];
  notes: string;
  /** Its section of the personal to-do list, once it has jobs. */
  jobsListId: string | null;
  createdBy: CreatedBy;
  createdAt: string;
  updatedAt: string;
}

/** A trip in a list, with how far the packing has got. */
export interface TripSummary extends Trip {
  itemCount: number;
  packed: number;
  toPack: number;
}

export interface TripItem {
  id: string;
  tripId: string;
  kind: ItemKind;
  title: string;
  /** Local wall-clock time where it starts, "YYYY-MM-DDTHH:MM", and that place's zone. */
  startLocal: string | null;
  startTz: string | null;
  /** The instant, ISO, for sorting. */
  startsAt: string | null;
  endLocal: string | null;
  endTz: string | null;
  endsAt: string | null;
  /** A day with no time; null when startLocal is set. */
  day: string | null;
  place: string | null;
  toPlace: string | null;
  /** Where `place` is on the map, once known. */
  placeLat: number | null;
  placeLng: number | null;
  /** set (given), found (geocoded), missing (looked up, not found), or null (not looked up yet). */
  placeGeo: GeoState | null;
  toLat: number | null;
  toLng: number | null;
  toGeo: GeoState | null;
  /** How a car, bus or train journey goes ([lng, lat] points), once worked out. */
  route: [number, number][] | null;
  /** What the route was worked out for (see routeKey); a different key means it's out of date. */
  routeKey: string | null;
  routeState: "found" | "missing" | null;
  routeKm: number | null;
  routeMinutes: number | null;
  bookingRef: string | null;
  provider: string | null;
  cost: number | null;
  currency: string | null;
  status: ItemStatus;
  notes: string;
  createdBy: CreatedBy;
  createdAt: string;
  updatedAt: string;
}

export interface TemplateItem {
  id: string;
  templateId: string;
  text: string;
  section: string;
  perPerson: boolean;
  /** One person's (or the dog's): goes on a trip's list only when they're going. */
  traveller: string | null;
  perNight: number | null;
  maxQty: number | null;
  tags: string[];
  daysBefore: number | null;
  /** What past trips taught about it, a line each; goes onto the trip's list with it. */
  note: string;
  position: number;
}

export interface ListTemplate {
  id: string;
  name: string;
  kind: TemplateKind;
  position: number;
  items: TemplateItem[];
}

export interface PackingItem {
  id: string;
  tripId: string;
  text: string;
  section: string;
  traveller: string | null;
  qty: number | null;
  /** What past trips taught about it ("Dublin 2026: didn't pack enough"), a line each. */
  note: string;
  packed: boolean;
  templateId: string | null;
  templateItemId: string | null;
  position: number;
}

/** Why something was taken off a packing list. All but this_trip are lessons for the next one. */
export const REMOVE_REASONS = ["this_trip", "never", "other"] as const;
export type RemoveReason = (typeof REMOVE_REASONS)[number];

/** Something taken off a trip's packing list. */
export interface RemovedItem extends PackingItem {
  removedAt: string;
  removedBy: CreatedBy;
  /** Null: nobody said why. */
  reason: RemoveReason | null;
  /** What was said, for "other". */
  words: string;
}

/** What was said with an item's cross: why it went, or that there were too many (qty) and how many to take instead. */
export type PackingLesson = Pick<RemovedItem, "text" | "traveller" | "qty" | "words" | "removedBy"> & { reason: RemoveReason | "too_many" | null; instead?: number };

/** Why it went, in words: "never pack it". */
export function reasonText(i: Pick<RemovedItem, "reason" | "words">): string {
  if (i.reason === "this_trip") return "not this trip";
  if (i.reason === "never") return "never pack it";
  return i.words ? `"${i.words}"` : "";
}

/** What must stay off a trip's list: Dave took it off, or said why it should go. The rest is an agent's own tidying. */
export const keptOff = (removed: RemovedItem[]) => removed.filter((i) => i.removedBy === "dave" || i.reason);

/** The same thing for the same person, however it's written. */
export const sameThing = (a: { text: string; traveller?: string | null }, b: { text: string; traveller?: string | null }) => sameName(a.text, b.text) && sameName(a.traveller, b.traveller);

const sameName = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

/**
 * Whose a packing item is belongs in its tag. A person's name used as the section, or typed in front
 * of the thing ("Bourbon: lead", "Noah outfits" for Noah), comes out of there and into `traveller`.
 */
export function tagOwner<T extends { text: string; section?: string; traveller?: string | null }>(item: T, names: string[]): T {
  const named = (s: string | null | undefined) => (s?.trim() ? names.find((n) => sameName(n, s)) : undefined);
  const colon = item.text.indexOf(":");
  const owner = item.traveller?.trim() ? (named(item.traveller) ?? item.traveller.trim()) : (named(item.section) ?? (colon > 0 ? named(item.text.slice(0, colon)) : undefined));
  if (!owner) return item;
  const text = item.text.trim();
  const rest = sameName(text.slice(0, owner.length), owner) && /^[:\s]/.test(text.slice(owner.length)) ? text.slice(owner.length + 1).trim() : "";
  return { ...item, traveller: owner, text: rest ? rest[0]!.toUpperCase() + rest.slice(1) : text, ...(sameName(item.section, owner) ? { section: "" } : {}) };
}

/** More than one thing on a line: "Toothbrush and toothpaste", "Umbrella / waterproofs", "Wipes, nappy bags". */
const GROUPED = /[,;/]|\s[&+]\s|\b(and|or|plus)\b/i;
/** A kind of thing, not a thing: "Shower stuff", "Baby toiletries" (but a "Toiletries bag" is one). */
const VAGUE = /\b(stuff|things|essentials|etc)\b|\btoiletries$/i;
/** Something to do before leaving: "Lock up the house", "Check tyre pressures", "Tyre pressures checked". */
const JOB =
  /^(check|confirm|buy|order|remember|arrange|cancel|ask|tell|unplug|defrost|make sure)\s|^(lock|turn|switch|top|charge|fill|put|set|take|close|shut|clean|wash|water|pack|get|book|print|empty|feed)\s+(up|off|on|out|down|in|the|a|an|my|our)\b|^(lock|charge)\s+(house|car|doors?|windows?|phones?)$|\b(checked|topped up|turned off|locked|booked)$/i;
/** What each person has their own of, by the last word: "Warm coat", "Toothbrush". */
const OWN =
  /\b(tooth\s?brush(es)?|hair\s?brush(es)?|deodorant|razors?|make-?up|wash bags?|underwear|pants|knickers|boxers|bras?|socks|tights|tops|t-?shirts?|shirts?|jumpers?|hoodies?|trousers|jeans|shorts|skirts?|dress(es)?|outfits?|vests?|bodysuits?|sleepsuits?|pyjamas|nightwear|coats?|jackets?|waterproofs|thermals|thermal layers?|snowsuits?|gloves|mittens|hats?|scarf|scarves|shoes|boots|trainers|wellies|sandals|slippers|swimwear|swimsuits?|sunglasses|contact lenses|passports?|driving licences?)$/i;

/**
 * What's wrong with a packing line, in words for the agent that wrote it; null when it's one actual
 * thing, on somebody's list if it's theirs. `owned`: it has a person, or is one for each of them.
 */
export function lineProblem(text: string, owned: boolean): string | null {
  const t = text.trim();
  if (JOB.test(t)) return "something to do, not to pack: put it on the trip's jobs with add_trip_jobs";
  if (/[()]/.test(t)) return "just the thing itself, without the brackets: how many goes in qty, a past trip's lesson in note";
  if (GROUPED.test(t)) return "more than one thing: give each its own line (choose, if they're alternatives)";
  if (VAGUE.test(t)) return "a kind of thing: name each actual thing, on a line of its own";
  if (!owned && OWN.test(t)) return "each person has their own: one line for each person who needs it, with traveller";
  return null;
}

/** A packing item in a few words: "Socks ×5 (Noah)". */
export const packingName = (i: Pick<PackingItem, "text" | "qty" | "traveller">) => `${i.text}${i.qty ? ` ×${i.qty}` : ""}${i.traveller ? ` (${i.traveller})` : ""}`;

/** "YYYY-MM-DDTHH:MM". */
export const isLocalDateTime = (s: string) => /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(s) && isDate(s.slice(0, 10));

/** True for a zone the runtime knows, e.g. "Europe/Lisbon". */
export function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The instant of a local "YYYY-MM-DDTHH:MM" in `timeZone`. */
export const localInstant = (local: string, timeZone: string): Date => zonedToUtc(local.slice(0, 10), local.slice(11, 16), timeZone);

/** Nights away: end − start in days, or null without both dates. */
export function tripNights(trip: Pick<Trip, "startDate" | "endDate">): number | null {
  if (!trip.startDate || !trip.endDate) return null;
  const n = Math.round((Date.parse(`${trip.endDate}T00:00:00Z`) - Date.parse(`${trip.startDate}T00:00:00Z`)) / 86_400_000);
  return Math.max(0, n);
}

const norm = (s: string) => s.trim().toLowerCase();

/** Whether a template item is wanted on a trip with these tags: untagged items always are. */
export const templateItemApplies = (item: Pick<TemplateItem, "tags">, tripTags: string[]) =>
  !item.tags.length || item.tags.some((t) => tripTags.some((x) => norm(x) === norm(t)));

/** How many to pack: per night × nights (rounded up, at least 1), capped at maxQty; null for "one of". */
export function packQuantity(item: Pick<TemplateItem, "perNight" | "maxQty">, nights: number | null): number | null {
  if (item.perNight == null) return null;
  const n = Math.max(1, Math.ceil(item.perNight * Math.max(1, nights ?? 1)));
  return item.maxQty != null ? Math.min(n, item.maxQty) : n;
}

export interface PackingLine {
  text: string;
  section: string;
  traveller: string | null;
  qty: number | null;
  note: string;
  templateItemId: string;
}

/**
 * A packing template as lines for one trip: items that don't fit the trip's tags left out,
 * per-person items once for each traveller, one person's only if they're going, per-night
 * quantities sized from the dates.
 */
export function expandPackingTemplate(items: TemplateItem[], trip: Pick<Trip, "startDate" | "endDate" | "travellers" | "tags">): PackingLine[] {
  const nights = tripNights(trip);
  const out: PackingLine[] = [];
  for (const item of [...items].sort((a, b) => a.position - b.position)) {
    if (!templateItemApplies(item, trip.tags)) continue;
    const qty = packQuantity(item, nights);
    const theirs = item.traveller;
    // Someone's own: under the name the trip has for them, and not at all if they're staying at home.
    const one = theirs ? (trip.travellers.length ? trip.travellers.filter((t) => sameName(t, theirs)) : [theirs]) : [null];
    const who = !theirs && item.perPerson && trip.travellers.length ? trip.travellers : one;
    for (const traveller of who) out.push({ text: item.text, section: item.section, traveller, qty, note: item.note, templateItemId: item.id });
  }
  return out;
}

export interface JobLine {
  text: string;
  /** YYYY-MM-DD, or null when the trip has no start date or the item no daysBefore. */
  due: string | null;
}

/** A tasks template as to-dos for one trip, due `daysBefore` the start (never before today). */
export function expandTasksTemplate(items: TemplateItem[], trip: Pick<Trip, "startDate" | "tags">, today: string): JobLine[] {
  return [...items]
    .sort((a, b) => a.position - b.position)
    .filter((i) => templateItemApplies(i, trip.tags))
    .map((i) => {
      if (!trip.startDate || i.daysBefore == null) return { text: i.text, due: null };
      const due = addDays(trip.startDate, -i.daysBefore);
      return { text: i.text, due: due < today ? today : due };
    });
}

/** The section of the personal to-do list a trip's jobs go in. */
export const tripJobsSection = (trip: Pick<Trip, "title">) => `Trips / ${trip.title.replace(/\//g, "-").slice(0, 60)}`;

/** The local day an item happens on: its start's date, or its `day`. */
export const itemDay = (i: Pick<TripItem, "startLocal" | "day">): string | null => i.startLocal?.slice(0, 10) ?? i.day ?? null;

export interface ItineraryDay {
  day: string;
  items: TripItem[];
  /** A stay that started on an earlier day and covers this night. */
  staying: TripItem | null;
}

/**
 * The itinerary by day: every day of the trip (and any item's day outside it), what starts
 * on it, and where we're staying that night. Items with no date are `undated`.
 */
export function itineraryDays(trip: Pick<Trip, "startDate" | "endDate">, items: TripItem[]): { days: ItineraryDay[]; undated: TripItem[] } {
  const sorted = [...items].sort((a, b) => startKey(a).localeCompare(startKey(b)) || a.title.localeCompare(b.title));
  const dated = sorted.filter((i) => itemDay(i));
  const undated = sorted.filter((i) => !itemDay(i));
  const daySet = new Set<string>(dated.map((i) => itemDay(i)!));
  if (trip.startDate && trip.endDate && trip.endDate >= trip.startDate) {
    for (let d = trip.startDate; d <= trip.endDate && daySet.size < 400; d = addDays(d, 1)) daySet.add(d);
  } else if (trip.startDate) daySet.add(trip.startDate);
  const stays = dated.filter((i) => i.kind === "stay" && i.endLocal);
  const days = [...daySet].sort().map((day) => ({
    day,
    items: dated.filter((i) => itemDay(i) === day),
    staying: stays.find((s) => itemDay(s)! < day && s.endLocal!.slice(0, 10) > day) ?? null,
  }));
  return { days, undated };
}

const time = (local: string | null) => (local ? local.slice(11, 16) : "");

/** One line for an agent: time, kind, title, places, its stop numbers on the map, booking and status. */
export function itemLine(i: TripItem, stop: string | null = null): string {
  const t = i.startLocal ? `${time(i.startLocal)}${i.endLocal ? `–${i.endLocal.slice(0, 10) === i.startLocal.slice(0, 10) ? time(i.endLocal) : `${i.endLocal.slice(0, 10)} ${time(i.endLocal)}`}` : ""} ` : "";
  const where = i.place ? (i.toPlace ? ` ${i.place} → ${i.toPlace}` : ` at ${i.place}`) : i.toPlace ? ` to ${i.toPlace}` : "";
  const zone = i.startTz && i.endTz && i.startTz !== i.endTz ? ` (${i.startTz} → ${i.endTz})` : i.startTz ? ` (${i.startTz})` : "";
  const extra = [
    stop ? `stop ${stop}` : null,
    i.provider,
    i.bookingRef ? `ref ${i.bookingRef}` : null,
    i.cost != null ? `${i.cost.toFixed(2)} ${i.currency ?? ""}`.trim() : null,
    i.status !== "planned" ? i.status : null,
  ].filter(Boolean);
  return `- ${t}[${i.kind}] ${i.title}${where}${zone}${extra.length ? ` · ${extra.join(" · ")}` : ""} (id ${i.id})`;
}

/** The trip and its itinerary as text, for agents, with the stop numbers Dave sees on the map and the itinerary. */
export function itineraryText(trip: Trip, items: TripItem[], home: TravelHome | null = null): string {
  const stops = itemStops(tripStops(tripPoints(items, home)));
  const line = (i: TripItem) => itemLine(i, stopText(stops.get(i.id)));
  const { days, undated } = itineraryDays(trip, items);
  const out: string[] = [];
  for (const d of days) {
    out.push(`${d.day}:`);
    if (d.staying) out.push(`- staying at ${d.staying.title}${d.staying.place ? `, ${d.staying.place}` : ""}`);
    out.push(...(d.items.length ? d.items.map(line) : d.staying ? [] : ["- nothing planned"]));
  }
  if (undated.length) out.push("No date yet:", ...undated.map(line));
  return out.join("\n") || "Nothing on the itinerary yet.";
}

/** One line for a trip in a list. */
export function tripLine(t: Trip | TripSummary): string {
  const dates = t.startDate ? `${t.startDate}${t.endDate && t.endDate !== t.startDate ? ` to ${t.endDate}` : ""}` : "no dates";
  const nights = tripNights(t);
  const packing = "toPack" in t && t.packed + t.toPack ? `, packing ${t.packed}/${t.packed + t.toPack}` : "";
  const who = t.travellers.length ? `, ${t.travellers.join(", ")}` : "";
  const tags = t.tags.length ? ` [${t.tags.join(", ")}]` : "";
  return `- ${t.title}${t.destination ? ` (${t.destination})` : ""}: ${dates}${nights != null ? `, ${nights} night${nights === 1 ? "" : "s"}` : ""}, ${t.status}${who}${packing}${tags} (id ${t.id})`;
}
