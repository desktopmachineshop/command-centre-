import { distanceKm, stopRanges, type TripLeg, type TripStop } from "@cc/travel/stops";
import type { TripItem, TripItemKind } from "./api";

/** Day colours: distinct, readable on light and dark maps, cycled for long trips. */
export const DAY_COLOURS = ["#2563eb", "#d9480f", "#2f9e44", "#9c36b5", "#c2255c", "#0c8599", "#e67700", "#5f3dc4"];
export const dayColour = (index: number) => DAY_COLOURS[((index % DAY_COLOURS.length) + DAY_COLOURS.length) % DAY_COLOURS.length]!;

/**
 * Points along the great circle from a to b, as [lng, lat], with longitudes kept continuous
 * (a flight over the date line goes past 180 rather than jumping back), which is how MapLibre
 * draws a line the short way round.
 */
export function greatCircle(a: { lat: number; lng: number }, b: { lat: number; lng: number }, steps = 64): [number, number][] {
  const rad = Math.PI / 180;
  const toVec = (p: { lat: number; lng: number }) => [Math.cos(p.lat * rad) * Math.cos(p.lng * rad), Math.cos(p.lat * rad) * Math.sin(p.lng * rad), Math.sin(p.lat * rad)];
  const va = toVec(a);
  const vb = toVec(b);
  const dot = Math.min(1, Math.max(-1, va[0]! * vb[0]! + va[1]! * vb[1]! + va[2]! * vb[2]!));
  const omega = Math.acos(dot);
  if (omega < 1e-6) return [[a.lng, a.lat], [b.lng, b.lat]];
  const out: [number, number][] = [];
  for (let n = 0; n <= steps; n++) {
    const t = n / steps;
    const s1 = Math.sin((1 - t) * omega) / Math.sin(omega);
    const s2 = Math.sin(t * omega) / Math.sin(omega);
    const x = s1 * va[0]! + s2 * vb[0]!;
    const y = s1 * va[1]! + s2 * vb[1]!;
    const z = s1 * va[2]! + s2 * vb[2]!;
    out.push([Math.atan2(y, x) / rad, Math.atan2(z, Math.hypot(x, y)) / rad]);
  }
  return unwrap(out);
}

/** Keeps a line's longitudes continuous: no jump of more than 180° between neighbours. */
export function unwrap(line: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [lng, lat] of line) {
    const prev = out[out.length - 1];
    let l = lng;
    if (prev) while (l - prev[0] > 180) l -= 360;
    if (prev) while (l - prev[0] < -180) l += 360;
    out.push([l, lat]);
  }
  return out;
}

const ARC_KINDS: TripItemKind[] = ["flight"];

/**
 * A flight's line, from `a` to `b`: the great circle, bowed sideways so that even a short flight
 * reads as a flight. Both ways between two airports bow to the same side (north of a west-east
 * line), the westbound one a little further out, so the way out and the way back run side by side
 * like a pair of lanes instead of mirroring each other. The map's arrows say which is which.
 */
export function flightArc(a: { lat: number; lng: number }, b: { lat: number; lng: number }, bow = 0.15): [number, number][] {
  // Worked out west to east (south to north when level), then turned round for a westbound flight.
  const eastbound = a.lng < b.lng || (a.lng === b.lng && a.lat <= b.lat);
  const [p, q] = eastbound ? [a, b] : [b, a];
  const gc = greatCircle(p, q, 48);
  const [x0, y0] = gc[0]!;
  const [x1, y1] = gc[gc.length - 1]!;
  const len = Math.hypot(x1 - x0, y1 - y0);
  if (len < 1e-9) return eastbound ? gc : gc.reverse();
  const nx = -(y1 - y0) / len;
  const ny = (x1 - x0) / len;
  const height = eastbound ? bow * 0.72 : bow;
  const line = gc.map(([x, y], n): [number, number] => {
    const t = n / (gc.length - 1);
    const k = 4 * t * (1 - t) * height * len;
    return [x + nx * k, y + ny * k];
  });
  return eastbound ? line : line.reverse();
}

/** What a segment is: a flight (dashed arc), a routed road or rail journey, or a straight hop. */
export type RouteSegment = { line: [number, number][]; flight: boolean; routed: boolean; /** The item whose journey this is; null for a hop between items. */ itemId: string | null; /** The day it's made on, for its colour. */ day: string | null };

/** The lines to draw: each item's own journey (flights as arcs, drives and trains as they really go), and straight hops between items. */
export function routeSegments(legs: TripLeg<TripItem>[]): RouteSegment[] {
  return legs.map(({ from, to, journey, day }) => {
    const flight = !!journey && ARC_KINDS.includes(journey.kind);
    const route = journey && !flight && journey.route && journey.route.length > 1 ? journey.route : null;
    return { line: flight ? flightArc(from, to) : route ? unwrap(route) : unwrap([[from.lng, from.lat], [to.lng, to.lat]]), flight, routed: !!route, itemId: journey?.id ?? null, day };
  });
}

/** The colour of stops from different days together. */
export const MIXED_COLOUR = "#3b4252";

/**
 * What a pin says: a part for each stop made there, in the colour of the day it's reached ("1",
 * "8"), at most `max` with the rest counted; or, for a stack of places too close to tell apart at
 * this zoom, one part with the stops it covers ("2–4").
 */
export function pinParts(stops: Pick<TripStop, "n" | "days">[], colourOf: (day: string) => string, opts: { stacked?: boolean; max?: number } = {}): { text: string; colour: string }[] {
  const { stacked = false, max = 3 } = opts;
  if (!stops.length) return [];
  if (stacked) {
    const colours = new Set(stops.map((s) => colourOf(s.days[0]!)));
    return [{ text: stopRanges(stops.map((s) => s.n)), colour: colours.size === 1 ? [...colours][0]! : MIXED_COLOUR }];
  }
  const shown = stops.length > max ? stops.slice(0, max - 1) : stops;
  const parts = shown.map((s) => ({ text: String(s.n), colour: colourOf(s.days[0]!) }));
  return shown.length < stops.length ? [...parts, { text: `+${stops.length - shown.length}`, colour: MIXED_COLOUR }] : parts;
}

/** "Stop 2", "Stops 1 and 8", "Stops 2–4": the numbers in words, for headings and screen readers. */
export function stopsText(ns: number[]): string {
  const text = stopRanges(ns).replace(/·(?=[^·]*$)/, " and ").replace(/·/g, ", ");
  return `Stop${new Set(ns).size > 1 ? "s" : ""} ${text}`;
}

/** "28 km by road, about 26 min", for a journey with a route. */
export function routeSummary(i: Pick<TripItem, "kind" | "routeState" | "routeKm" | "routeMinutes">): string | null {
  if (i.routeState !== "found" || i.routeKm == null) return null;
  const km = i.routeKm < 10 ? i.routeKm.toFixed(1) : Math.round(i.routeKm).toString();
  const mins = i.routeMinutes;
  const time = mins == null ? "" : mins < 60 ? `, about ${mins} min` : `, about ${Math.floor(mins / 60)} h ${mins % 60 ? `${mins % 60} min` : ""}`.trimEnd();
  return `${km} km by ${i.kind === "train" ? "rail" : "road"}${time}`;
}

/** A Google Maps link for a point: its coordinates, labelled with the place. */
export const googleMapsUrl = (p: { lat: number; lng: number }) => `https://www.google.com/maps/search/?api=1&query=${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;

/**
 * The points to frame: on a trip with a cluster of places (the destination) and far-off ends
 * (the airports at home), just the cluster, within `km` of the median point. The far ends are
 * still drawn; the view starts where the trip happens.
 */
export function framePoints<P extends { lat: number; lng: number }>(points: P[], km = 150): P[] {
  if (points.length < 3) return points;
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
  const centre = { lat: median(points.map((p) => p.lat)), lng: median(points.map((p) => p.lng)) };
  const near = points.filter((p) => distanceKm(p, centre) <= km);
  return near.length >= 2 ? near : points;
}

/**
 * Pins that sit on top of each other on screen (within `px` of one another, chained): each
 * stack as the indexes of its pins, in their order. A pin on its own is a stack of one.
 */
export function pinStacks(points: { x: number; y: number }[], px = 18): number[][] {
  const group = points.map((_, i) => i);
  const find = (i: number): number => (group[i] === i ? i : (group[i] = find(group[i]!)));
  for (let a = 0; a < points.length; a++) {
    for (let b = a + 1; b < points.length; b++) {
      if (Math.hypot(points[a]!.x - points[b]!.x, points[a]!.y - points[b]!.y) < px) group[find(b)] = find(a);
    }
  }
  const stacks = new Map<number, number[]>();
  points.forEach((_, i) => stacks.set(find(i), [...(stacks.get(find(i)) ?? []), i]));
  return [...stacks.values()];
}

/**
 * Where the other pins of a stack go when it is fanned out: in a row beside the pin that stays
 * where it was (the one on top, under the pointer), in itinerary order so the numbers read along
 * the row and end at that pin. `dir` -1 lays them out to its left, 1 to its right. More than
 * `perRow` go on rows above.
 */
export function fanOffsets(others: number, dir: 1 | -1 = -1, perRow = 5, gap = 32): [number, number][] {
  return Array.from({ length: others }, (_, k) => {
    const j = others - 1 - k; // 0: next to the pin that stays
    const row = Math.floor(j / perRow);
    const col = (j % perRow) + (row === 0 ? 1 : 0);
    return [col ? dir * col * gap : 0, row ? -row * 30 : 0];
  });
}

/** The slot-shaped bubble round a fanned stack: its size, and its middle relative to the pin that stayed (`padX`: room for wide pins). */
export function fanBox(offsets: [number, number][], pad = 19, padX = pad): { width: number; height: number; centre: [number, number] } {
  const xs = [0, ...offsets.map((o) => o[0])];
  const ys = [0, ...offsets.map((o) => o[1])];
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return { width: x1 - x0 + 2 * padX, height: y1 - y0 + 2 * pad, centre: [(x0 + x1) / 2, (y0 + y1) / 2] };
}
