import type { ItemKind, TripItem } from "./model";

/** How a journey is routed: along roads (car, bus) or along rail lines (train). */
export type RouteMode = "road" | "rail";

/** Kinds routed along the ground; flights and ferries stay as drawn lines. */
export const ROUTE_MODES: Partial<Record<ItemKind, RouteMode>> = { car: "road", bus: "road", train: "rail" };

export interface Route {
  /** [lng, lat] points, simplified. */
  line: [number, number][];
  km: number;
  minutes: number | null;
  /** Who worked it out ("osrm", "transitous"). */
  source: string;
}

/** What a route was worked out for: the mode and both ends (rounded), so moving either end re-routes it. */
export function routeKey(item: Pick<TripItem, "kind" | "placeLat" | "placeLng" | "toLat" | "toLng">): string | null {
  const mode = ROUTE_MODES[item.kind];
  if (!mode || item.placeLat == null || item.placeLng == null || item.toLat == null || item.toLng == null) return null;
  const r = (n: number) => n.toFixed(5);
  return `${mode}|${r(item.placeLat)},${r(item.placeLng)}|${r(item.toLat)},${r(item.toLng)}`;
}

/** Decodes a Google encoded polyline (precision 5 for OSRM, 7 for Transitous) to [lng, lat] points. */
export function decodePolyline(encoded: string, precision = 5): [number, number][] {
  const factor = 10 ** precision;
  const out: [number, number][] = [];
  let lat = 0;
  let lng = 0;
  let i = 0;
  const next = () => {
    let result = 0;
    let shift = 0;
    let b: number;
    do {
      b = encoded.charCodeAt(i++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && i < encoded.length + 1);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < encoded.length) {
    lat += next();
    lng += next();
    out.push([lng / factor, lat / factor]);
  }
  return out;
}

/** Douglas–Peucker in degrees: drops points within `tolerance` of the line (0.0002° is about 20 m). */
export function simplify(line: [number, number][], tolerance = 0.0002): [number, number][] {
  if (line.length <= 2) return line;
  const keep = new Uint8Array(line.length);
  keep[0] = keep[line.length - 1] = 1;
  const stack: [number, number][] = [[0, line.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = line[a]!;
    const [bx, by] = line[b]!;
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy) || 1e-12;
    let worst = -1;
    let at = -1;
    for (let n = a + 1; n < b; n++) {
      const [px, py] = line[n]!;
      const d = Math.abs(dy * px - dx * py + bx * ay - by * ax) / len;
      if (d > worst) {
        worst = d;
        at = n;
      }
    }
    if (worst > tolerance && at > 0) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return line.filter((_, n) => keep[n]);
}

/** A line's length in km. */
export function lineKm(line: [number, number][]): number {
  let km = 0;
  const rad = Math.PI / 180;
  for (let n = 1; n < line.length; n++) {
    const [lng1, lat1] = line[n - 1]!;
    const [lng2, lat2] = line[n]!;
    const h = Math.sin(((lat2 - lat1) * rad) / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lng2 - lng1) * rad) / 2) ** 2;
    km += 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  return km;
}

export interface RouteFinderOptions {
  fetch?: typeof fetch;
  /** OSRM for roads (car, bus); null turns road routing off. */
  roadUrl?: string | null;
  /** Transitous (MOTIS) for rail; null turns rail routing off. */
  railUrl?: string | null;
  userAgent?: string;
  /** At most one request a second to each service (their fair-use policies). */
  minIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

export const OSRM_URL = "https://router.project-osrm.org";
export const TRANSITOUS_URL = "https://api.transitous.org";

/**
 * Works out how a car, bus or train journey actually goes: roads from OSRM, rail lines from
 * Transitous (the community-run, open public transport router). Both are free public services,
 * so requests are paced and every answer is kept on the item. A failed request throws.
 */
export class RouteFinder {
  private readonly fetch: typeof fetch;
  private readonly userAgent: string;
  private readonly minIntervalMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => Date;
  private queues = new Map<string, Promise<unknown>>();
  private last = new Map<string, number>();

  constructor(private readonly opts: RouteFinderOptions = {}) {
    this.fetch = opts.fetch ?? fetch;
    this.userAgent = opts.userAgent ?? "CommandCentre/1.0 (self-hosted personal trip planner)";
    this.minIntervalMs = opts.minIntervalMs ?? 1100;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? (() => new Date());
  }

  /** Whether this kind of journey can be routed here. */
  routes(mode: RouteMode): boolean {
    return mode === "road" ? !!this.opts.roadUrl : !!this.opts.railUrl;
  }

  /** The route between two points, or null when there isn't one (no road, no rail link). */
  async route(mode: RouteMode, from: { lat: number; lng: number }, to: { lat: number; lng: number }, when?: Date | null): Promise<Route | null> {
    if (mode === "road") return this.paced("road", () => this.road(from, to));
    return this.paced("rail", () => this.rail(from, to, when ?? null));
  }

  private paced<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.queues.get(key) ?? Promise.resolve()).then(async () => {
      const wait = (this.last.get(key) ?? 0) + this.minIntervalMs - Date.now();
      if (wait > 0) await this.sleep(wait);
      this.last.set(key, Date.now());
      return fn();
    });
    this.queues.set(key, run.catch(() => undefined));
    return run;
  }

  private async get(url: string): Promise<any> {
    const res = await this.fetch(url, { headers: { "user-agent": this.userAgent, accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok && res.status !== 400) throw new Error(`route lookup failed: ${res.status} ${res.statusText}`);
    return res.json();
  }

  private async road(from: { lat: number; lng: number }, to: { lat: number; lng: number }): Promise<Route | null> {
    const base = this.opts.roadUrl!.replace(/\/$/, "");
    const body = await this.get(`${base}/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=polyline`);
    if (body?.code === "NoRoute" || body?.code === "NoSegment") return null;
    const r = body?.routes?.[0];
    if (body?.code !== "Ok" || !r?.geometry) throw new Error(`route lookup failed: ${body?.code ?? "no answer"}`);
    const line = simplify(decodePolyline(r.geometry, 5));
    return { line, km: r.distance / 1000, minutes: Math.round(r.duration / 60), source: "osrm" };
  }

  /**
   * Rail: the first itinerary's train legs (and the walks or buses joining them), as drawn by
   * the operators' own route shapes. Timetables only reach a few weeks ahead, so a journey
   * further off (or in the past) is asked for at the same time of day next week: the line is
   * what matters here, not the timetable.
   */
  private async rail(from: { lat: number; lng: number }, to: { lat: number; lng: number }, when: Date | null): Promise<Route | null> {
    const base = this.opts.railUrl!.replace(/\/$/, "");
    const now = this.now();
    const soon = when && when > now && when.getTime() - now.getTime() < 45 * 86_400_000;
    let at = when ?? now;
    if (!soon) {
      at = new Date(now.getTime() + 7 * 86_400_000);
      at.setUTCHours((when ?? now).getUTCHours(), (when ?? now).getUTCMinutes(), 0, 0);
    }
    const q = new URLSearchParams({
      fromPlace: `${from.lat},${from.lng}`,
      toPlace: `${to.lat},${to.lng}`,
      time: at.toISOString(),
      transitModes: "RAIL,SUBWAY,TRAM,FERRY",
      maxDirectTime: "0",
      numItineraries: "1",
    });
    const body = await this.get(`${base}/api/v1/plan?${q}`);
    const it = body?.itineraries?.[0];
    if (!it?.legs?.length) return null;
    const all = it.legs as { mode: string; duration?: number; legGeometry?: { points: string; precision?: number } }[];
    const legs = all.filter((l) => l.legGeometry?.points);
    if (!legs.some((l) => l.mode !== "WALK")) return null;
    const line = simplify(legs.flatMap((l) => decodePolyline(l.legGeometry!.points, l.legGeometry!.precision ?? 7)));
    // Time on the move (the legs), not the itinerary's, which counts waiting for the first train.
    const moving = all.reduce((t, l) => t + (l.duration ?? 0), 0);
    const minutes = moving ? Math.round(moving / 60) : it.duration ? Math.round(it.duration / 60) : null;
    return { line, km: lineKm(line), minutes, source: "transitous" };
  }
}
