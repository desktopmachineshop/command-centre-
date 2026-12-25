/**
 * A trip's stops: the places it goes to, numbered once through the whole trip. The map, the
 * itinerary, the trip's chat and the exports all number places with this file, so "stop 4" is the
 * same place everywhere. The web app imports it too (@cc/travel/stops): keep it free of imports.
 */

/** What the stops need to know about an itinerary item (both the server's and the web app's items fit). */
export interface StopItem {
  id: string;
  kind: string;
  title: string;
  startLocal: string | null;
  startsAt: string | null;
  endLocal: string | null;
  endsAt?: string | null;
  day: string | null;
  place: string | null;
  toPlace: string | null;
  placeLat: number | null;
  placeLng: number | null;
  toLat: number | null;
  toLng: number | null;
}

export interface LatLng {
  lat: number;
  lng: number;
}

/** Where Dave lives (Settings, Travel); no coordinates when places aren't looked up. */
export interface TravelHome {
  place: string;
  lat: number | null;
  lng: number | null;
}

/** One located end of an item: its place, or where its journey arrives. */
export interface TripPoint<I extends StopItem = StopItem> extends LatLng {
  item: I;
  end: "place" | "to";
  /** The local day it happens on, null for an item with no date. */
  day: string | null;
  /** Local "HH:MM", when it has a time. */
  time: string | null;
  label: string;
  home: boolean;
}

/** A place the trip stops at, with everything that happens there until it moves on. */
export interface TripStop<I extends StopItem = StopItem> extends LatLng {
  /** 1, 2, 3… through the whole trip. */
  n: number;
  label: string;
  home: boolean;
  /** The days something happens there; the first is the day it's reached. */
  days: string[];
  points: TripPoint<I>[];
}

/** A place on the map: every stop made there (a place come back to has more than one). */
export interface TripPlace<I extends StopItem = StopItem> extends LatLng {
  label: string;
  home: boolean;
  stops: TripStop<I>[];
  /** What happens there with no date yet: not part of the numbering. */
  undated: TripPoint<I>[];
}

/** From one point to the next: an item's own journey, or (null) the hop between two items. */
export interface TripLeg<I extends StopItem = StopItem> {
  from: TripPoint<I>;
  to: TripPoint<I>;
  journey: I | null;
  day: string | null;
}

/** Points this close are the same place: the same spot looked up twice, not the café next door. */
export const SAME_PLACE_KM = 0.05;

/** Great-circle distance in km. */
export function distanceKm(a: LatLng, b: LatLng): number {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** The address in a place typed as home: "" for just "Home", the rest for "Home, 1 High Street", null for anywhere else. */
export function homeAddress(text: string | null | undefined): string | null {
  const m = /^\s*home\s*(?:$|[,:]\s*(.*)$)/is.exec(text ?? "");
  return m ? (m[1] ?? "").trim() : null;
}

/** Whether a place's text means home: "Home", or home's own address. */
export function isHomeText(text: string | null | undefined, home: TravelHome | null | undefined): boolean {
  if (!text) return false;
  const address = homeAddress(text);
  if (!home) return address !== null;
  return address === "" || norm(address ?? text) === norm(home.place);
}

const isHome = (text: string | null, at: LatLng, home: TravelHome | null | undefined) =>
  isHomeText(text, home) || (home?.lat != null && home.lng != null && distanceKm(at, { lat: home.lat, lng: home.lng }) <= SAME_PLACE_KM);

const samePlace = (a: LatLng & { home: boolean }, b: LatLng & { home: boolean }) => (a.home && b.home) || distanceKm(a, b) <= SAME_PLACE_KM;

/**
 * When an item starts, as a sort key: its instant; for one with only a day, the start of that day,
 * or its end for a stay (you check in once you've got there); last of all when it has no date.
 */
export const startKey = (i: Pick<StopItem, "kind" | "startsAt" | "day">): string =>
  i.startsAt ?? (i.day ? `${i.day}T${i.kind === "stay" ? "23:59" : "00:00"}:00.000Z` : "9999");

/** When a journey arrives: never before it leaves (an end with only a date is that day's midnight). */
const endKey = (i: StopItem): string => {
  const start = startKey(i);
  return i.endsAt && i.endsAt > start ? i.endsAt : start;
};

/** A trip's located points in the order they happen, each at its own time: a hire car's return comes after what's done in between. */
export function tripPoints<I extends StopItem>(items: readonly I[], home?: TravelHome | null): TripPoint<I>[] {
  const out: { at: string; start: string; point: TripPoint<I> }[] = [];
  for (const item of items) {
    const start = startKey(item);
    const day = item.startLocal?.slice(0, 10) ?? item.day ?? null;
    if (item.placeLat != null && item.placeLng != null) {
      const at = { lat: item.placeLat, lng: item.placeLng };
      out.push({ at: start, start, point: { item, end: "place", day, time: item.startLocal?.slice(11, 16) || null, label: item.place ?? item.title, home: isHome(item.place, at, home), ...at } });
    }
    if (item.toLat != null && item.toLng != null) {
      const at = { lat: item.toLat, lng: item.toLng };
      const time = item.endLocal?.slice(11, 16) || null;
      // Midnight is how an end with only a date is kept: no time.
      out.push({ at: endKey(item), start, point: { item, end: "to", day: item.endLocal?.slice(0, 10) ?? day, time: time === "00:00" ? null : time, label: item.toPlace ?? item.title, home: isHome(item.toPlace, at, home), ...at } });
    }
  }
  const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return out
    .sort(
      (a, b) =>
        order(a.at, b.at) || // arriving somewhere comes before what starts there at the same time
        order(a.start, b.start) ||
        a.point.item.title.localeCompare(b.point.item.title) ||
        order(a.point.item.id, b.point.item.id) ||
        order(a.point.end, b.point.end), // "place" before "to"
    )
    .map((p) => p.point);
}

/**
 * The trip's stops: a new number each time it moves to another place, so arriving, charging,
 * staying the night and leaving are one stop. Items with no date aren't in it.
 */
export function tripStops<I extends StopItem>(points: readonly TripPoint<I>[]): TripStop<I>[] {
  const stops: TripStop<I>[] = [];
  for (const p of points) {
    if (!p.day) continue;
    const last = stops[stops.length - 1];
    if (last && samePlace(last, p)) {
      last.points.push(p);
      if (!last.days.includes(p.day)) last.days.push(p.day);
    } else stops.push({ n: stops.length + 1, label: p.home ? "Home" : p.label, home: p.home, lat: p.lat, lng: p.lng, days: [p.day], points: [p] });
  }
  return stops;
}

/** The places to draw, one for each spot, in the order they are first reached (undated ones last). */
export function tripPlaces<I extends StopItem>(points: readonly TripPoint<I>[], stops = tripStops(points)): TripPlace<I>[] {
  const places: TripPlace<I>[] = [];
  const at = (p: LatLng & { label: string; home: boolean }) => {
    let place = places.find((x) => samePlace(x, p));
    if (!place) places.push((place = { label: p.home ? "Home" : p.label, home: p.home, lat: p.lat, lng: p.lng, stops: [], undated: [] }));
    return place;
  };
  for (const s of stops) at(s).stops.push(s);
  for (const p of points) if (!p.day) at(p).undated.push(p);
  return places;
}

/** Picking up a hire car and handing it back days later is not a drive from one to the other. */
const isJourney = (i: StopItem) => !(i.kind === "car" && i.startsAt && i.endsAt && Date.parse(i.endsAt) - Date.parse(i.startsAt) > 24 * 3600_000);

/**
 * How the trip gets from each point to the next: every item's own journey (overnight ones too),
 * and hops between items. No hop is drawn while a journey is under way: a break on a drive is on
 * the drive.
 */
export function tripLegs<I extends StopItem>(points: readonly TripPoint<I>[]): TripLeg<I>[] {
  const arrivals = new Map(points.filter((p) => p.end === "to").map((p) => [p.item.id, p]));
  const legs: TripLeg<I>[] = [];
  const underWay = new Set<string>();
  let prev: TripPoint<I> | null = null;
  for (const p of points) {
    if (p.day) {
      if (prev && !underWay.size && !samePlace(prev, p)) legs.push({ from: prev, to: p, journey: null, day: p.day });
      prev = p;
    }
    const to = p.end === "place" && isJourney(p.item) ? arrivals.get(p.item.id) : undefined;
    if (to) {
      legs.push({ from: p, to, journey: p.item, day: p.day });
      underWay.add(p.item.id);
    } else if (p.end === "to") underWay.delete(p.item.id);
  }
  return legs;
}

/** Each item's stops: where it is (or leaves from), and where it arrives. */
export function itemStops<I extends StopItem>(stops: readonly TripStop<I>[]): Map<string, { place?: TripStop<I>; to?: TripStop<I> }> {
  const out = new Map<string, { place?: TripStop<I>; to?: TripStop<I> }>();
  for (const s of stops) for (const p of s.points) out.set(p.item.id, { ...out.get(p.item.id), [p.end]: s });
  return out;
}

/** "3", or "3 → 4" for a journey; null for an item that isn't at a numbered stop. */
export function stopText(s: { place?: { n: number }; to?: { n: number } } | undefined): string | null {
  const ns = [s?.place?.n, s?.to?.n].filter((n): n is number => n != null);
  return ns.length ? [...new Set(ns)].join(" → ") : null;
}

/** The stops something happens at on a day, in order. */
export const stopsOn = <I extends StopItem>(stops: readonly TripStop<I>[], day: string): TripStop<I>[] => stops.filter((s) => s.days.includes(day));

/** Stop numbers in short: runs joined up ("2–4"), the rest apart ("1·8"). */
export function stopRanges(ns: readonly number[]): string {
  const runs: [number, number][] = [];
  for (const n of [...new Set(ns)].sort((a, b) => a - b)) {
    const last = runs[runs.length - 1];
    if (last && n === last[1] + 1) last[1] = n;
    else runs.push([n, n]);
  }
  return runs.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join("·");
}
