import type { Map as MapLibreMap } from "maplibre-gl";
import type { TripItem } from "./api";
import { type TravelHome, tripLegs, tripPlaces, tripPoints } from "@cc/travel/stops";
import { houseImage } from "./map-house";
import { dayColour, routeSegments } from "./travel-map";

type Lib = typeof import("maplibre-gl");

/** OpenFreeMap: free vector tiles from OpenStreetMap data, no key. */
export const MAP_STYLE = { light: "https://tiles.openfreemap.org/styles/positron", dark: "https://tiles.openfreemap.org/styles/dark" };
/** If the tiles can't be reached (offline, blocked), pins and routes still show on a plain background. */
export const BLANK_STYLE = (dark: boolean) => ({
  version: 8 as const,
  sources: {},
  layers: [{ id: "bg", type: "background" as const, paint: { "background-color": dark ? "#1b1f27" : "#eef1f5" } }],
});
export const isDark = () => {
  const t = document.documentElement.getAttribute("data-theme");
  return t ? t === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
};

let lib: Promise<Lib> | null = null;
/** MapLibre, loaded once and only when a map is shown. It does its tile work in a module worker, which Vite bundles separately (?worker&url). */
export function loadMapLib(): Promise<Lib> {
  lib ??= Promise.all([import("maplibre-gl"), import("maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url"), import("maplibre-gl/dist/maplibre-gl.css")]).then(([m, worker]) => {
    m.setWorkerUrl(worker.default);
    return m;
  });
  return lib;
}

const WIDTH = 360;
const HEIGHT = 180;
const CACHE = "cc.tripThumb.";

/** What a thumbnail shows, as a key: it is drawn again only when this changes. */
function thumbKey(items: TripItem[], home: TravelHome | null, dark: boolean): string {
  const geo = items.map((i) => [i.id, i.kind, i.placeLat, i.placeLng, i.toLat, i.toLng, i.startsAt, i.endsAt, i.day, i.route?.length ?? 0]);
  const s = JSON.stringify([dark, home?.lat, home?.lng, geo]);
  let h = 0;
  for (let n = 0; n < s.length; n++) h = (h * 31 + s.charCodeAt(n)) | 0;
  return `${s.length}:${h}`;
}

const memory = new Map<string, string>();

function cached(tripId: string, key: string): string | null {
  const hit = memory.get(`${tripId}:${key}`);
  if (hit) return hit;
  try {
    const stored = JSON.parse(localStorage.getItem(CACHE + tripId) ?? "null") as { key: string; url: string } | null;
    if (stored?.key === key) return stored.url;
  } catch {
    // no storage: draw it again
  }
  return null;
}

function remember(tripId: string, key: string, url: string) {
  memory.set(`${tripId}:${key}`, url);
  try {
    localStorage.setItem(CACHE + tripId, JSON.stringify({ key, url }));
  } catch {
    // full or blocked: the memory copy does for this visit
  }
}

/** The one hidden map the thumbnails are drawn on, one after another. */
let painter: Promise<{ map: MapLibreMap; lib: Lib }> | null = null;
let queue: Promise<unknown> = Promise.resolve();

function getPainter(dark: boolean) {
  painter ??= loadMapLib().then(
    (m) =>
      new Promise((resolve) => {
        const box = document.createElement("div");
        box.setAttribute("aria-hidden", "true");
        box.style.cssText = `position:fixed;left:-10000px;top:0;width:${WIDTH}px;height:${HEIGHT}px;pointer-events:none`;
        document.body.appendChild(box);
        const map = new m.Map({
          container: box,
          style: MAP_STYLE[dark ? "dark" : "light"],
          center: [-3, 50],
          zoom: 3,
          interactive: false,
          attributionControl: false,
          pixelRatio: 2,
          fadeDuration: 0,
          canvasContextAttributes: { preserveDrawingBuffer: true },
        });
        let done = false;
        const ready = () => {
          if (done) return;
          done = true;
          clearTimeout(fallback);
          resolve({ map, lib: m });
        };
        // The tiles' style didn't come: draw on a plain background.
        const plain = () => {
          if (done) return;
          map.setStyle(BLANK_STYLE(dark));
          map.once("style.load", ready);
        };
        const fallback = setTimeout(plain, 8000);
        map.once("load", ready);
        map.once("error", plain);
      }),
  );
  return painter;
}

/** Waits until the map has drawn everything (or gives up after a while and takes what's there). */
const settled = (map: MapLibreMap) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, 8000);
    map.once("idle", () => {
      clearTimeout(t);
      resolve();
    });
  });

/**
 * A small picture of the trip's map (a data URL), zoomed out to fit all of it: each day's route
 * in its colour, flights as dashed arcs, its places as dots and home as a house. Null when nothing is located.
 * Kept per trip, and drawn again only when its places change.
 */
export async function tripThumbnail(tripId: string, items: TripItem[], startDate: string | null = null, home: TravelHome | null = null): Promise<string | null> {
  const points = tripPoints(items, home);
  if (!points.length) return null;
  const dark = isDark();
  const key = `${startDate ?? ""}:${thumbKey(items, home, dark)}`;
  const hit = cached(tripId, key);
  if (hit) return hit;
  const job = queue.then(async () => {
    const { map, lib: m } = await getPainter(dark);
    // Colours as on the trip's page: by day of the trip (day 1 is its start date).
    const days = [...new Set(points.map((p) => p.day).filter((d): d is string => !!d))].sort();
    const dayIndex = (d: string) => (startDate && d >= startDate ? Math.round((Date.parse(`${d}T12:00:00Z`) - Date.parse(`${startDate}T12:00:00Z`)) / 86_400_000) : days.indexOf(d));
    const colourOf = (d: string | null) => (d ? dayColour(dayIndex(d)) : "#6b7486");
    const lines = routeSegments(tripLegs(points)).map((seg) => ({ type: "Feature" as const, properties: { colour: colourOf(seg.day), flight: seg.flight }, geometry: { type: "LineString" as const, coordinates: seg.line } }));
    const dots = tripPlaces(points).map((p) => ({ type: "Feature" as const, properties: { colour: colourOf(p.stops[0]?.days[0] ?? null), home: p.home }, geometry: { type: "Point" as const, coordinates: [p.lng, p.lat] } }));
    const lineData = { type: "FeatureCollection" as const, features: lines };
    const dotData = { type: "FeatureCollection" as const, features: dots };
    const lineSource = map.getSource("thumb-lines") as import("maplibre-gl").GeoJSONSource | undefined;
    if (lineSource) {
      lineSource.setData(lineData);
      (map.getSource("thumb-dots") as import("maplibre-gl").GeoJSONSource).setData(dotData);
    } else {
      map.addSource("thumb-lines", { type: "geojson", data: lineData });
      map.addSource("thumb-dots", { type: "geojson", data: dotData });
      map.addLayer({ id: "thumb-routes", type: "line", source: "thumb-lines", filter: ["!", ["get", "flight"]], paint: { "line-color": ["get", "colour"], "line-width": 2.5, "line-opacity": 0.85 } });
      map.addLayer({ id: "thumb-flights", type: "line", source: "thumb-lines", filter: ["get", "flight"], paint: { "line-color": ["get", "colour"], "line-width": 2, "line-dasharray": [2, 1.5] } });
      map.addLayer({ id: "thumb-dots", type: "circle", source: "thumb-dots", filter: ["!", ["get", "home"]], paint: { "circle-radius": 4, "circle-color": ["get", "colour"], "circle-stroke-width": 1.5, "circle-stroke-color": dark ? "#1b1f27" : "#ffffff" } });
      if (!map.hasImage("house")) map.addImage("house", houseImage(), { pixelRatio: 3 });
      map.addLayer({ id: "thumb-home", type: "symbol", source: "thumb-dots", filter: ["get", "home"], layout: { "icon-image": "house", "icon-allow-overlap": true, "icon-ignore-placement": true } });
    }
    const b = new m.LngLatBounds();
    for (const f of lines) for (const c of f.geometry.coordinates) b.extend(c as [number, number]);
    for (const p of points) b.extend([p.lng, p.lat]);
    map.fitBounds(b, { padding: 22, maxZoom: 12, animate: false });
    await settled(map);
    const url = map.getCanvas().toDataURL("image/jpeg", 0.82);
    remember(tripId, key, url);
    return url;
  });
  queue = job.catch(() => {});
  return job;
}
