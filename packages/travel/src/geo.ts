import { eircodeOf } from "./eircode";
import type { Trip, TripItem } from "./model";
import { ROUTE_MODES, type RouteFinder, routeKey } from "./route";
import { homeAddress, isHomeText, stopRanges, type TravelHome, type TripPoint, tripPlaces, tripPoints, type TripStop, tripStops } from "./stops";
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

export interface GeocoderOptions {
  fetch?: typeof fetch;
  /** Nominatim (or a compatible server, e.g. a self-hosted one). */
  baseUrl?: string;
  /** Nominatim's usage policy asks for an identifying User-Agent. Generic: no names or addresses. */
  userAgent?: string;
  /** At most one request per this many ms (Nominatim's policy: 1 a second). */
  minIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /**
   * A Google Maps Platform key with the Geocoding API (Accounts, Google OAuth client), read on
   * each lookup: Eircodes are looked up there exactly, and anything OpenStreetMap can't find.
   */
  googleKey?: () => string | null | undefined;
  googleUrl?: string;
}

export const NOMINATIM_URL = "https://nominatim.openstreetmap.org";
export const GOOGLE_GEOCODE_URL = "https://maps.googleapis.com/maps/api/geocode/json";

/** Ireland, roughly: a hit for an Eircode outside it is wrong. */
const inIreland = (p: { lat: number; lng: number }) => p.lat > 51.2 && p.lat < 55.5 && p.lng > -10.8 && p.lng < -5.3;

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
  private readonly googleKey: () => string | null | undefined;
  private readonly googleUrl: string;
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
    this.googleKey = opts.googleKey ?? (() => null);
    this.googleUrl = opts.googleUrl ?? GOOGLE_GEOCODE_URL;
  }

  /** Where `text` is, or null when nobody knows. */
  async lookup(text: string): Promise<GeoHit | null> {
    const coords = parseCoordinates(text);
    if (coords) return { name: text.trim(), ...coords };
    const eircode = eircodeOf(text);
    if (eircode) return this.lookupEircode(eircode);
    const q = geoQuery(text);
    if (!q) return null;
    const key = this.googleKey() || null;
    const cached = await this.store.cachedPlace(q);
    // A miss is tried again on Google once there's a key for it.
    if (cached && (cached.found || !key || cached.provider === "google")) return cached.found ? { name: cached.name ?? text, lat: cached.lat!, lng: cached.lng! } : null;
    let hit = cached ? null : await this.paced(() => this.search(q));
    let provider = this.provider;
    if (!hit && key) {
      hit = await this.google(text.trim(), key);
      provider = "google";
    }
    await this.store.cachePlace(q, hit, provider);
    return hit;
  }

  /**
   * An Eircode: exactly, on Google, with a Maps key; otherwise the middle of its routing area
   * (its post town), said to be approximate. Never a text search on OpenStreetMap, which doesn't
   * know them and finds something else entirely.
   */
  private async lookupEircode(e: { code: string; key: string; town: string }): Promise<GeoHit | null> {
    const q = `eircode ${e.code.toLowerCase()}`;
    const key = this.googleKey() || null;
    const cached = await this.store.cachedPlace(q);
    if (cached && !(key && cached.provider === "eircode-area")) return cached.found ? { name: cached.name ?? e.code, lat: cached.lat!, lng: cached.lng! } : null;
    if (key) {
      const exact = await this.google(e.code, key, "IE");
      if (exact && inIreland(exact)) {
        await this.store.cachePlace(q, exact, "google");
        return exact;
      }
    }
    const town = await this.paced(() => this.search(`${e.town.toLowerCase()}, ireland`, "ie"));
    const hit = town ? { name: `${e.code}: near ${e.town} (the area, not the exact address)`, lat: town.lat, lng: town.lng } : null;
    await this.store.cachePlace(q, hit, "eircode-area");
    return hit;
  }

  /** Google's Geocoding API: the first match, or null; a refused key or failed request throws. */
  private async google(text: string, key: string, country?: string): Promise<GeoHit | null> {
    const url = `${this.googleUrl}?address=${encodeURIComponent(text)}${country ? `&components=country:${country}` : ""}&key=${encodeURIComponent(key)}`;
    const res = await this.fetch(url, { signal: AbortSignal.timeout(10_000) });
    const body = (await res.json().catch(() => ({}))) as { status?: string; error_message?: string; results?: { formatted_address?: string; geometry?: { location?: { lat?: number; lng?: number } } }[] };
    if (body.status === "ZERO_RESULTS") return null;
    if (!res.ok || body.status !== "OK") throw new Error(`Google place lookup failed: ${body.status ?? res.status}${body.error_message ? ` (${body.error_message})` : ""}`);
    const first = body.results?.[0];
    const at = first?.geometry?.location;
    if (at?.lat == null || at.lng == null) return null;
    return { name: first!.formatted_address ?? text, lat: at.lat, lng: at.lng };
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

  private async search(q: string, country?: string): Promise<GeoHit | null> {
    const url = `${this.baseUrl}/search?format=jsonv2&limit=1&q=${encodeURIComponent(q)}${country ? `&countrycodes=${country}` : ""}`;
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

  /** Where `text` is, or null; without place lookups, only coordinates are understood. */
  async find(text: string): Promise<GeoHit | null> {
    if (this.geocoder) return this.geocoder.lookup(text);
    const at = parseCoordinates(text);
    return at && { name: text.trim(), ...at };
  }

  /** False when place lookups are off. */
  get finds(): boolean {
    return !!this.geocoder;
  }

  /** Where a place on a trip is: home from Settings, anything else looked up near the destination first. */
  private async locatePlace(text: string, destination: string | null, home: TravelHome | null): Promise<GeoHit | null> {
    if (home?.lat != null && home.lng != null && isHomeText(text, home)) return { name: home.place, lat: home.lat, lng: home.lng };
    // "Home, 1 High Street" is looked up as its address, not near the destination; "Home" alone waits for Settings.
    const address = homeAddress(text);
    if (address !== null) return address ? this.geocoder!.lookup(address) : null;
    for (const q of placeQueries(text, destination)) {
      const hit = await this.geocoder!.lookup(q);
      if (hit) return hit;
    }
    return null;
  }

  private async run(tripId?: string) {
    const trips = new Map<string, Trip | null>();
    const home = await this.store.home();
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
            const hit = await this.locatePlace(text, destination, home);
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

const xml = (s: string) => s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);
const fixed = (n: number) => n.toFixed(6);

const pointTitle = (p: TripPoint<TripItem>) => (p.end === "to" ? `${p.item.title} (arrive)` : p.item.title);
const pointLine = (p: TripPoint<TripItem>, day = true) => [day ? p.day : null, p.time, pointTitle(p)].filter(Boolean).join(" · ");
/** "2·7 Lancaster Services": a place with its stop numbers, as on the app's map. */
const numbered = (stops: TripStop<TripItem>[], label: string) => [stopRanges(stops.map((s) => s.n)), label].filter(Boolean).join(" ");

/** GPX 1.1: a waypoint for each place with its stop numbers, one route through the stops in order, and a track for each drive and train. */
export function tripGpx(trip: Trip, items: TripItem[], home: TravelHome | null = null): string {
  const points = tripPoints(items, home);
  const stops = tripStops(points);
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<gpx version="1.1" creator="Command Centre" xmlns="http://www.topografix.com/GPX/1/1">`,
    `  <metadata><name>${xml(trip.title)}</name></metadata>`,
    ...tripPlaces(points, stops).map(
      (p) =>
        `  <wpt lat="${fixed(p.lat)}" lon="${fixed(p.lng)}"><name>${xml(numbered(p.stops, p.label))}</name><desc>${xml([...p.stops.flatMap((s) => s.points), ...p.undated].map((x) => pointLine(x)).join("; "))}</desc></wpt>`,
    ),
    `  <rte><name>${xml(trip.title)}</name>`,
    ...stops.map((s) => `    <rtept lat="${fixed(s.lat)}" lon="${fixed(s.lng)}"><name>${xml(`${s.n} ${s.label}`)}</name></rtept>`),
    `  </rte>`,
    // Drives and train journeys as they actually go.
    ...items
      .filter((i) => i.route?.length)
      .map((i) => `  <trk><name>${xml(i.title)}</name><trkseg>${i.route!.map(([lng, lat]) => `<trkpt lat="${fixed(lat)}" lon="${fixed(lng)}"/>`).join("")}</trkseg></trk>`),
    `</gpx>`,
    "",
  ].join("\n");
}

/** KML: a folder per day with that day's stops, numbered as on the app's map, and the day's route as a line. */
export function tripKml(trip: Trip, items: TripItem[], home: TravelHome | null = null): string {
  const points = tripPoints(items, home);
  const stops = tripStops(points);
  const days = [...new Set(points.map((p) => p.day))];
  const folder = (day: string | null) => {
    const on = points.filter((p) => p.day === day);
    const name = day ?? "No date";
    // Each stop once a day, with what happens there that day; undated places have no number.
    const marks = day
      ? stops.flatMap((s) => (s.days.includes(day) ? [{ name: `${s.n} ${s.label}`, at: s, points: s.points.filter((p) => p.day === day) }] : []))
      : on.map((p) => ({ name: p.home ? "Home" : p.label, at: p, points: [p] }));
    const routed = items.filter((i) => i.route?.length && on.some((p) => p.item.id === i.id));
    const line = marks.length > 1 ? [`      <Placemark><name>${xml(name)} route</name><LineString><tessellate>1</tessellate><coordinates>${marks.map((m) => `${fixed(m.at.lng)},${fixed(m.at.lat)}`).join(" ")}</coordinates></LineString></Placemark>`] : [];
    return [
      `    <Folder><name>${xml(name)}</name>`,
      ...marks.map((m) => `      <Placemark><name>${xml(m.name)}</name><description>${xml(m.points.map((p) => pointLine(p, false)).join("; "))}</description><Point><coordinates>${fixed(m.at.lng)},${fixed(m.at.lat)}</coordinates></Point></Placemark>`),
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
