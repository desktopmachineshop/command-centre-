import { itemDay, type Trip, type TripItem } from "./model";
import { ROUTE_MODES, type RouteFinder, routeKey } from "./route";
import type { PgTravelStore } from "./store";

export interface GeoHit {
  name: string;
  lat: number;
  lng: number;
}

/** "38.7223, -9.1393" or "38.7223 -9.1393": a place typed as coordinates needs no lookup. */
export function parseCoordinates(text: string): { lat: number; lng: number } | null {
  const m = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(text);
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}

/** The cache key and search text for a place: trimmed, one space, lower case; "LIS" → "lis airport". */
export function geoQuery(text: string): string {
  const t = text.trim().replace(/\s+/g, " ");
  return (/^[A-Z]{3}$/.test(t) ? `${t} airport` : t).toLowerCase();
}

/** Great-circle distance in km. */
export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export interface GeocoderOptions {
  fetch?: typeof fetch;
  /** Nominatim (or a compatible server, e.g. a self-hosted one). */
  baseUrl?: string;
  /** Nominatim's usage policy asks for an identifying User-Agent. Generic: no names or addresses. */
  userAgent?: string;
  /** At most one request per this many ms (Nominatim's policy: 1 a second). */
  minIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export const NOMINATIM_URL = "https://nominatim.openstreetmap.org";

/**
 * Looks places up on OpenStreetMap's Nominatim, at most one request a second, with every answer
 * (found or not) cached in Postgres so each place is looked up once. Called by the server, never
 * the browser. A failed request (network, rate limit, server error) throws and caches nothing.
 */
export class Geocoder {
  private readonly fetch: typeof fetch;
  private readonly baseUrl: string;
  private readonly userAgent: string;
  private readonly minIntervalMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();
  private last = 0;
  readonly provider = "nominatim";

  constructor(
    private readonly store: PgTravelStore,
    opts: GeocoderOptions = {},
  ) {
    this.fetch = opts.fetch ?? fetch;
    this.baseUrl = (opts.baseUrl ?? NOMINATIM_URL).replace(/\/$/, "");
    this.userAgent = opts.userAgent ?? "CommandCentre/1.0 (self-hosted personal trip planner)";
    this.minIntervalMs = opts.minIntervalMs ?? 1100;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Where `text` is, or null when nobody knows. */
  async lookup(text: string): Promise<GeoHit | null> {
    const coords = parseCoordinates(text);
    if (coords) return { name: text.trim(), ...coords };
    const q = geoQuery(text);
    if (!q) return null;
    const cached = await this.store.cachedPlace(q);
    if (cached) return cached.found ? { name: cached.name ?? text, lat: cached.lat!, lng: cached.lng! } : null;
    const hit = await this.paced(() => this.search(q));
    await this.store.cachePlace(q, hit, this.provider);
    return hit;
  }

  private paced<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const wait = this.last + this.minIntervalMs - Date.now();
      if (wait > 0) await this.sleep(wait);
      this.last = Date.now();
      return fn();
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async search(q: string): Promise<GeoHit | null> {
    const url = `${this.baseUrl}/search?format=jsonv2&limit=1&q=${encodeURIComponent(q)}`;
    const res = await this.fetch(url, { headers: { "user-agent": this.userAgent, "accept-language": "en" }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`place lookup failed: ${res.status} ${res.statusText}`);
    const body = (await res.json()) as { lat?: string; lon?: string; display_name?: string; name?: string }[];
    const first = Array.isArray(body) ? body[0] : undefined;
    if (!first?.lat || !first.lon) return null;
    const lat = Number(first.lat);
    const lng = Number(first.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return { name: first.display_name ?? first.name ?? q, lat, lng };
  }
}

/** Search texts for a place on a trip: with the destination first ("Rossio station, Lisbon"), then alone. */
export function placeQueries(text: string, destination: string | null): string[] {
  const t = text.trim();
  if (parseCoordinates(t) || /^[A-Z]{3}$/.test(t) || !destination) return [t];
  const dest = destination.trim();
  return t.toLowerCase().includes(dest.split(",")[0]!.trim().toLowerCase()) ? [t] : [`${t}, ${dest}`, t];
}

/** Whether an item's route is still to be worked out (it can have one, and has none for where its ends are now). */
export function needsRoute(item: TripItem, routes: RouteFinder | null | undefined): boolean {
  const mode = ROUTE_MODES[item.kind];
  const key = routeKey(item);
  return !!(mode && key && routes?.routes(mode) && item.routeKey !== key);
}

/**
 * Finds coordinates for itinerary items in the background, one trip at a time, so adding items
 * never waits on the lookups, then works out car, bus and train routes between them. Ends
 * already set, found or missing are left alone; a route is redone only when an end moves.
 */
export class TravelLocator {
  private running: Promise<void> = Promise.resolve();
  private pending = new Set<string>();

  constructor(
    private readonly store: PgTravelStore,
    private readonly geocoder: Geocoder | null,
    private readonly opts: { log?: (line: string) => void; onLocated?: (tripId: string) => void; routes?: RouteFinder | null } = {},
  ) {}

  get routes(): RouteFinder | null {
    return this.opts.routes ?? null;
  }

  /** Queues a trip (or every trip, with no id); resolves when that run is done. */
  locate(tripId = "*"): Promise<void> {
    if (this.pending.has(tripId)) return this.running;
    this.pending.add(tripId);
    this.running = this.running.then(() => {
      this.pending.delete(tripId);
      return this.run(tripId === "*" ? undefined : tripId).catch((err) => this.opts.log?.(`[travel] finding places and routes failed: ${(err as Error).message}`));
    });
    return this.running;
  }

  private async run(tripId?: string) {
    const trips = new Map<string, Trip | null>();
    const changed = new Set<string>();
    try {
      for (let round = 0; round < 20 && this.geocoder; round++) {
        const items = await this.store.itemsToLocate({ tripId, limit: 25 });
        if (!items.length) break;
        for (const item of items) {
          if (!trips.has(item.tripId)) trips.set(item.tripId, await this.store.getTrip(item.tripId));
          const destination = trips.get(item.tripId)?.destination ?? null;
          for (const [end, text, geo] of [
            ["place", item.place, item.placeGeo],
            ["to", item.toPlace, item.toGeo],
          ] as const) {
            if (!text || geo) continue;
            let hit: GeoHit | null = null;
            for (const q of placeQueries(text, destination)) if ((hit = await this.geocoder!.lookup(q))) break;
            if (await this.store.setLocated(item.id, end, text, hit)) changed.add(item.tripId);
          }
        }
      }
      // Then how car, bus and train journeys go, now both ends are known.
      const routes = this.opts.routes;
      if (routes) {
        for (const item of await this.store.routable({ tripId })) {
          if (!needsRoute(item, routes)) continue;
          const key = routeKey(item)!;
          const when = item.startsAt ? new Date(item.startsAt) : null;
          const route = await routes.route(ROUTE_MODES[item.kind]!, { lat: item.placeLat!, lng: item.placeLng! }, { lat: item.toLat!, lng: item.toLng! }, when);
          await this.store.setRoute(item.id, key, route);
          changed.add(item.tripId);
        }
      }
    } finally {
      for (const id of changed) this.opts.onLocated?.(id);
    }
  }
}

export interface MapPoint {
  itemId: string;
  /** "place" (where it is, or leaves from) or "to" (where it arrives). */
  end: "place" | "to";
  kind: TripItem["kind"];
  title: string;
  label: string;
  day: string | null;
  /** Local "HH:MM", when it has a time. */
  time: string | null;
  lat: number;
  lng: number;
}

/** The trip's located points in itinerary order: each item's place, then where it arrives. */
export function mapPoints(items: TripItem[]): MapPoint[] {
  const sorted = [...items].sort((a, b) => (a.startsAt ?? `${a.day ?? "9999"}T00`).localeCompare(b.startsAt ?? `${b.day ?? "9999"}T00`));
  const out: MapPoint[] = [];
  for (const i of sorted) {
    const day = itemDay(i);
    if (i.placeLat != null && i.placeLng != null) {
      out.push({ itemId: i.id, end: "place", kind: i.kind, title: i.title, label: i.place ?? i.title, day, time: i.startLocal?.slice(11, 16) ?? null, lat: i.placeLat, lng: i.placeLng });
    }
    if (i.toLat != null && i.toLng != null) {
      out.push({ itemId: i.id, end: "to", kind: i.kind, title: i.title, label: i.toPlace ?? i.title, day: i.endLocal?.slice(0, 10) ?? day, time: i.endLocal?.slice(11, 16) ?? null, lat: i.toLat, lng: i.toLng });
    }
  }
  return out;
}

const xml = (s: string) => s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);
const fixed = (n: number) => n.toFixed(6);

/** GPX 1.1: a waypoint for every located place, and one route through them in order. */
export function tripGpx(trip: Trip, items: TripItem[]): string {
  const pts = mapPoints(items);
  const desc = (p: MapPoint) => [p.day, p.time, p.label].filter(Boolean).join(" · ");
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<gpx version="1.1" creator="Command Centre" xmlns="http://www.topografix.com/GPX/1/1">`,
    `  <metadata><name>${xml(trip.title)}</name></metadata>`,
    ...pts.map((p) => `  <wpt lat="${fixed(p.lat)}" lon="${fixed(p.lng)}"><name>${xml(p.end === "to" ? `${p.title} (arrive)` : p.title)}</name><desc>${xml(desc(p))}</desc></wpt>`),
    `  <rte><name>${xml(trip.title)}</name>`,
    ...pts.map((p) => `    <rtept lat="${fixed(p.lat)}" lon="${fixed(p.lng)}"><name>${xml(p.title)}</name></rtept>`),
    `  </rte>`,
    // Drives and train journeys as they actually go.
    ...items
      .filter((i) => i.route?.length)
      .map((i) => `  <trk><name>${xml(i.title)}</name><trkseg>${i.route!.map(([lng, lat]) => `<trkpt lat="${fixed(lat)}" lon="${fixed(lng)}"/>`).join("")}</trkseg></trk>`),
    `</gpx>`,
    "",
  ].join("\n");
}

/** KML: a folder per day with its places and the day's route as a line. */
export function tripKml(trip: Trip, items: TripItem[]): string {
  const pts = mapPoints(items);
  const days = [...new Set(pts.map((p) => p.day ?? "No date"))];
  const folder = (day: string) => {
    const on = pts.filter((p) => (p.day ?? "No date") === day);
    const routed = items.filter((i) => i.route?.length && on.some((p) => p.itemId === i.id));
    const line = on.length > 1 ? [`      <Placemark><name>${xml(day)} route</name><LineString><tessellate>1</tessellate><coordinates>${on.map((p) => `${fixed(p.lng)},${fixed(p.lat)}`).join(" ")}</coordinates></LineString></Placemark>`] : [];
    return [
      `    <Folder><name>${xml(day)}</name>`,
      ...on.map((p) => `      <Placemark><name>${xml(p.end === "to" ? `${p.title} (arrive)` : p.title)}</name><description>${xml([p.time, p.label].filter(Boolean).join(" · "))}</description><Point><coordinates>${fixed(p.lng)},${fixed(p.lat)}</coordinates></Point></Placemark>`),
      ...line,
      ...routed.map((i) => `      <Placemark><name>${xml(i.title)} (${i.kind === "train" ? "rail" : "road"})</name><LineString><tessellate>1</tessellate><coordinates>${i.route!.map(([lng, lat]) => `${fixed(lng)},${fixed(lat)}`).join(" ")}</coordinates></LineString></Placemark>`),
      `    </Folder>`,
    ];
  };
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<kml xmlns="http://www.opengis.net/kml/2.2">`,
    `  <Document><name>${xml(trip.title)}</name>`,
    ...days.flatMap(folder),
    `  </Document>`,
    `</kml>`,
    "",
  ].join("\n");
}
