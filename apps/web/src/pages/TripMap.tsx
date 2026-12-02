import type { GeoJSONSource, Map as MapLibreMap, Marker } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import type { Api, TripItem, TripView } from "../api";
import { Icon } from "../icons";
import { dayColour, dayRoute, framePoints, googleMapsUrl, type MapPoint, mapPoints, routeSummary } from "../travel-map";

type Run = (fn: () => Promise<unknown>) => Promise<void>;
type Lib = typeof import("maplibre-gl");

/** OpenFreeMap: free vector tiles from OpenStreetMap data, no key. */
const STYLE = { light: "https://tiles.openfreemap.org/styles/positron", dark: "https://tiles.openfreemap.org/styles/dark" };
/** If the tiles can't be reached (offline, blocked), pins and routes still show on a plain background. */
const BLANK_STYLE = (dark: boolean) => ({
  version: 8 as const,
  sources: {},
  layers: [{ id: "bg", type: "background" as const, paint: { "background-color": dark ? "#1b1f27" : "#eef1f5" } }],
});
const isDark = () => {
  const t = document.documentElement.getAttribute("data-theme");
  return t ? t === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
};
const fmtDay = (day: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(`${day}T12:00:00Z`));

/** The trip on a map: pins coloured by day, each day's route, places not found yet, and GPX/KML export. */
/** A chevron pointing right (the way along a line), drawn once for the flight arrows; recoloured per day (SDF). */
function chevronImage(): { width: number; height: number; data: Uint8Array } {
  const size = 32;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.strokeStyle = "#000";
  ctx.lineWidth = 6;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(11, 7);
  ctx.lineTo(22, 16);
  ctx.lineTo(11, 25);
  ctx.stroke();
  return { width: size, height: size, data: new Uint8Array(ctx.getImageData(0, 0, size, size).data.buffer) };
}

export function TripMap({ api, view, run }: { api: Api; view: TripView; run: Run }) {
  const box = useRef<HTMLDivElement>(null);
  const lib = useRef<Lib | null>(null);
  const map = useRef<MapLibreMap | null>(null);
  const markers = useRef<Marker[]>([]);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [plain, setPlain] = useState(false);
  const [day, setDay] = useState<string | null>(null);
  const [pinning, setPinning] = useState<{ item: TripItem; end: "place" | "to" } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const days = view.itinerary.days.map((d) => d.day);
  const colourOf = (d: string | null) => (d && days.includes(d) ? dayColour(days.indexOf(d)) : "#6b7486");
  const points = mapPoints(view.items);
  const shown = day ? points.filter((p) => p.day === day) : points;

  // The map itself, once: MapLibre is loaded only when the Map tab is opened.
  useEffect(() => {
    let gone = false;
    let fallback: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      try {
        // MapLibre does its tile work in a module worker, which Vite bundles separately (?worker&url).
        const [m, worker] = await Promise.all([
          import("maplibre-gl"),
          import("maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url"),
          import("maplibre-gl/dist/maplibre-gl.css"),
        ]);
        if (gone || !box.current) return;
        m.setWorkerUrl(worker.default);
        lib.current = m;
        const dark = isDark();
        const created = new m.Map({ container: box.current, style: STYLE[dark ? "dark" : "light"], center: [-3, 50], zoom: 3, attributionControl: { compact: true } });
        map.current = created;
        created.addControl(new m.NavigationControl({ showCompass: false }), "top-right");
        const plainBackground = () => {
          if (gone || created.isStyleLoaded()) return;
          setPlain(true);
          created.setStyle(BLANK_STYLE(dark));
        };
        // The tiles' style didn't come: carry on without the background map.
        fallback = setTimeout(plainBackground, 8000);
        created.on("error", () => plainBackground());
        created.on("load", () => !gone && setReady(true));
        created.on("style.load", () => !gone && setReady(true));
      } catch (e) {
        if (!gone) setLoadError((e as Error).message);
      }
    })();
    return () => {
      gone = true;
      clearTimeout(fallback);
      for (const mk of markers.current) mk.remove();
      map.current?.remove();
      map.current = null;
    };
  }, []);

  // Pins, routes and the view, whenever the itinerary or the chosen day changes.
  useEffect(() => {
    const m = map.current;
    const L = lib.current;
    if (!m || !L || !ready) return;
    for (const mk of markers.current) mk.remove();
    markers.current = [];
    const byDay = new Map<string | null, MapPoint[]>();
    for (const p of shown) byDay.set(p.day, [...(byDay.get(p.day) ?? []), p]);
    const features = [...byDay.entries()].flatMap(([d, pts]) =>
      dayRoute(pts).map((seg) => ({
        type: "Feature" as const,
        properties: { colour: colourOf(d), flight: seg.flight, routed: seg.routed },
        geometry: { type: "LineString" as const, coordinates: seg.line },
      })),
    );
    const data = { type: "FeatureCollection" as const, features };
    const source = m.getSource("routes") as GeoJSONSource | undefined;
    if (source) source.setData(data);
    else {
      m.addSource("routes", { type: "geojson", data });
      m.addLayer({ id: "routes", type: "line", source: "routes", filter: ["!", ["get", "flight"]], paint: { "line-color": ["get", "colour"], "line-width": ["case", ["get", "routed"], 4, 3], "line-opacity": ["case", ["get", "routed"], 0.9, 0.7] } });
      m.addLayer({ id: "flights", type: "line", source: "routes", filter: ["get", "flight"], paint: { "line-color": ["get", "colour"], "line-width": 2.5, "line-dasharray": [2, 2] } });
      // Little chevrons along each flight (› › ›) pointing the way it goes.
      if (!m.hasImage("chevron")) m.addImage("chevron", chevronImage(), { sdf: true });
      m.addLayer({
        id: "flight-arrows",
        type: "symbol",
        source: "routes",
        filter: ["get", "flight"],
        layout: { "symbol-placement": "line", "symbol-spacing": 60, "icon-image": "chevron", "icon-size": 0.55, "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": true },
        paint: { "icon-color": ["get", "colour"] },
      });
    }
    for (const [d, pts] of byDay) {
      pts.forEach((p, n) => {
        const el = document.createElement("button");
        el.type = "button";
        el.className = `map-pin${p.end === "to" ? " arrive" : ""}`;
        el.style.background = colourOf(d);
        el.textContent = String(n + 1);
        el.setAttribute("aria-label", `${p.item.title}${p.time ? ` at ${p.time}` : ""}`);
        const popup = new L.Popup({ offset: 16, maxWidth: "260px" }).setDOMContent(popupContent(p));
        markers.current.push(new L.Marker({ element: el }).setLngLat([p.lng, p.lat]).setPopup(popup).addTo(m));
      });
    }
    if (shown.length) {
      // All days: frame the destination, not the flights home; one day: everything on it.
      const frame = day ? shown : framePoints(shown);
      const b = new L.LngLatBounds();
      if (frame === shown) for (const f of features) for (const c of f.geometry.coordinates) b.extend(c as [number, number]);
      for (const p of frame) b.extend([p.lng, p.lat]);
      m.fitBounds(b, { padding: 48, maxZoom: 14, duration: 400 });
    }
  }, [ready, view, day]);

  // Pin a place by tapping the map.
  useEffect(() => {
    const m = map.current;
    if (!m || !pinning) return;
    m.getCanvas().style.cursor = "crosshair";
    const onClick = (e: { lngLat: { lat: number; lng: number } }) => {
      const { lat, lng } = e.lngLat;
      const change = pinning.end === "place" ? { placeLat: lat, placeLng: lng } : { toLat: lat, toLng: lng };
      setPinning(null);
      void run(() => api.updateTripItem(pinning.item.id, change));
    };
    m.once("click", onClick);
    return () => {
      m.off("click", onClick);
      m.getCanvas().style.cursor = "";
    };
  }, [pinning]);

  const download = async (format: "gpx" | "kml") => {
    setErr(null);
    try {
      const blob = await api.tripExport(view.trip.id, format);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${view.trip.title.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") || "trip"}.${format}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const notOnMap = view.items.flatMap((i) =>
    (
      [
        ["place", i.place, i.placeGeo],
        ["to", i.toPlace, i.toGeo],
      ] as const
    )
      .filter(([, text, geo]) => text && geo !== "set" && geo !== "found")
      .map(([end, text, geo]) => ({ item: i, end, text: text!, geo })),
  );

  return (
    <div className="trip-map-tab" data-help-pane="travel.map">
      {days.length > 0 && (
        <div className="row wrap trip-map-days" role="group" aria-label="Day">
          <button className={`small${day === null ? " is-on" : ""}`} onClick={() => setDay(null)}>
            All days
          </button>
          {days.map((d, n) => (
            <button key={d} className={`small${day === d ? " is-on" : ""}`} onClick={() => setDay(d)}>
              <span className="day-dot" style={{ background: dayColour(n) }} aria-hidden="true" />
              Day {n + 1}
            </button>
          ))}
        </div>
      )}
      {loadError ? (
        <p className="error">The map couldn't load: {loadError}</p>
      ) : (
        <div className={`trip-map${pinning ? " pinning" : ""}`}>
          <div ref={box} className="trip-map-canvas" />
          {pinning && (
            <div className="trip-map-hint">
              Tap where {pinning.item.title} is{pinning.end === "to" ? " (arrives)" : ""}.{" "}
              <button className="small" onClick={() => setPinning(null)}>
                Cancel
              </button>
            </div>
          )}
        </div>
      )}
      {plain && <p className="muted small">The background map couldn't be reached, so only the pins and routes are shown.</p>}
      {!points.length && (
        <p className="muted small">
          Nothing on the map yet. Give itinerary items a place (an address, a venue and town, or an airport code) and they appear here.
        </p>
      )}
      {notOnMap.length > 0 && (
        <section className="card">
          <div className="row between">
            <h3>Not on the map</h3>
            {notOnMap.some((n) => n.geo === "missing") && view.maps.on && (
              <button className="small ghost" onClick={() => void run(() => api.locateTrip(view.trip.id))}>
                <Icon name="refresh" /> Try again
              </button>
            )}
          </div>
          <ul className="list">
            {notOnMap.map((n) => (
              <li key={`${n.item.id}-${n.end}`} className="row between">
                <span className="grow">
                  <strong>{n.item.title}</strong>
                  <span className="muted small">
                    {" "}
                    · {n.end === "to" ? "arrives at " : ""}“{n.text}” · {n.geo === "missing" ? "not found" : view.maps.on ? "finding it…" : "place lookups are off"}
                  </span>
                </span>
                <button className="small" onClick={() => setPinning({ item: n.item, end: n.end })} disabled={!ready}>
                  Pin on map
                </button>
              </li>
            ))}
          </ul>
          <p className="muted small">Or edit the place in the itinerary: a fuller address, or coordinates like 38.7139, -9.1394.</p>
        </section>
      )}
      <div className="row wrap trip-map-actions">
        <span className="muted small grow">Export for map and navigation apps:</span>
        <button className="small" onClick={() => void download("gpx")} disabled={!points.length}>
          GPX
        </button>
        <button className="small" onClick={() => void download("kml")} disabled={!points.length}>
          KML
        </button>
      </div>
      {err && <p className="error">{err}</p>}
    </div>
  );
}

/** A pin's popup, built from DOM nodes (titles can come from emails and agents, so never as HTML). */
function popupContent(p: MapPoint): HTMLElement {
  const root = document.createElement("div");
  root.className = "map-popup";
  const title = document.createElement("strong");
  title.textContent = p.item.title;
  const when = document.createElement("div");
  when.className = "muted small";
  when.textContent = [p.day ? fmtDay(p.day) : null, p.time, p.end === "to" ? "arrive" : null].filter(Boolean).join(" · ");
  const where = document.createElement("div");
  where.className = "small";
  where.textContent = p.label;
  const journey = p.end === "to" ? routeSummary(p.item) : null;
  const route = document.createElement("div");
  route.className = "muted small";
  route.textContent = journey ?? "";
  const link = document.createElement("a");
  link.href = googleMapsUrl(p);
  link.target = "_blank";
  link.rel = "noreferrer";
  link.className = "small";
  link.textContent = "Open in Google Maps";
  root.append(title, when, where, ...(journey ? [route] : []), link);
  return root;
}
