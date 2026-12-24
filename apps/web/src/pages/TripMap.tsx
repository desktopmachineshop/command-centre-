import type { GeoJSONSource, Map as MapLibreMap, Marker } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import type { Api, TripItem, TripView } from "../api";
import { Icon } from "../icons";
import { BLANK_STYLE, isDark, loadMapLib, MAP_STYLE } from "../map-thumbs";
import { fanBox, fanOffsets, pinStacks, dayColour, dayRoute, framePoints, googleMapsUrl, type MapPoint, mapPoints, routeSummary } from "../travel-map";

type Run = (fn: () => Promise<unknown>) => Promise<void>;
type Lib = typeof import("maplibre-gl");

/** Routes and flights not picked, while an item is. */
const DIM = "#a3aab8";

const STYLE = MAP_STYLE;
const fmtDay = (day: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(`${day}T12:00:00Z`));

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

type Pin = { marker: Marker; el: HTMLElement; popup: import("maplibre-gl").Popup; lngLat: [number, number]; itemId: string };

/** A map button (MapLibre control) that frames the whole trip, or the chosen day, again. */
class FitControl {
  private box: HTMLDivElement | null = null;
  constructor(private readonly onFit: () => void) {}
  onAdd() {
    const box = document.createElement("div");
    box.className = "maplibregl-ctrl maplibregl-ctrl-group";
    const b = document.createElement("button");
    b.type = "button";
    b.className = "map-fit";
    b.title = "Fit the whole trip";
    b.setAttribute("aria-label", "Fit the whole trip");
    // Four corners, pointing out: "show it all".
    b.innerHTML =
      '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
    b.addEventListener("click", () => this.onFit());
    box.appendChild(b);
    this.box = box;
    return box;
  }
  onRemove() {
    this.box?.remove();
  }
}

/**
 * Pins on top of each other (a place visited on several days, the hotel you leave from and come
 * back to) show as a stack with its count. Hovering it (or, on a phone, a first tap) fans the
 * stack out in a row beside the spot so each can be chosen; it folds back when the pointer
 * leaves, the map is tapped elsewhere, or the map moves. Stacks are worked out again whenever the zoom changes.
 */
function stackPins(L: Lib, m: MapLibreMap, pins: Pin[], picked: (itemId: string) => void): () => void {
  let stacks: number[][] = [];
  let open: number[] | null = null;
  let closing: ReturnType<typeof setTimeout> | undefined;
  const stackOf = (i: number) => stacks.find((s) => s.includes(i)) ?? [i];
  // A soft disc behind a fanned stack: it keeps the eye on the stack, and the stack open while
  // the pointer crosses from one pin to another.
  const disc = document.createElement("div");
  disc.className = "map-fan-disc";
  disc.addEventListener("pointerenter", () => clearTimeout(closing));
  disc.addEventListener("pointerleave", (e) => e.pointerType === "mouse" && foldSoon());
  disc.addEventListener("click", (e) => e.stopPropagation());
  const bubble = new L.Marker({ element: disc });

  const fold = () => {
    clearTimeout(closing);
    if (!open) return;
    for (const i of open) {
      pins[i]!.marker.setLngLat(pins[i]!.lngLat).setOffset([0, 0]);
      delete pins[i]!.popup.options.anchor;
      pins[i]!.popup.setLngLat(pins[i]!.lngLat).setOffset(16);
      pins[i]!.el.classList.remove("is-fanned", "is-hub");
    }
    bubble.remove();
    open = null;
    badge();
  };
  const fan = (stack: number[]) => {
    clearTimeout(closing);
    if (open === stack) return;
    fold();
    if (stack.length < 2) return;
    // The pin on top (the one you can see, under the pointer) stays put; the others line up
    // beside it, to its left unless that would run off the map.
    const hub = stack[stack.length - 1]!;
    const others = stack.slice(0, -1);
    const centre = m.project(pins[hub]!.lngLat);
    pins[hub]!.el.classList.add("is-fanned", "is-hub");
    const reach = Math.min(others.length, 5) * 32 + 20;
    const offsets = fanOffsets(others.length, centre.x - reach < 0 && centre.x + reach < m.getContainer().clientWidth ? 1 : -1);
    // Held to the hub's place while fanned, so the row stays together if the map zooms.
    const spot = pins[hub]!.lngLat;
    offsets.forEach(([dx, dy], k) => {
      const pin = pins[others[k]!]!;
      pin.marker.setLngLat(spot).setOffset([dx, dy]);
      pin.el.classList.add("is-fanned");
    });
    // Details open above or below the whole row, never over the pins just revealed.
    const { clientWidth, clientHeight } = m.getContainer();
    const below = centre.y < clientHeight / 2;
    const top = Math.min(0, ...offsets.map((o) => o[1]));
    stack.forEach((i, k) => {
      const dx = offsets[k]?.[0] ?? 0; // the hub is last, and has no offset
      const x = centre.x + dx;
      const side = x < 140 ? "-left" : x > clientWidth - 140 ? "-right" : "";
      pins[i]!.popup.options.anchor = `${below ? "top" : "bottom"}${side}`;
      pins[i]!.popup.setLngLat(spot).setOffset([dx, below ? 20 : top - 20]);
      pins[i]!.el.removeAttribute("data-stack");
    });
    const box = fanBox(offsets);
    disc.style.width = `${box.width}px`;
    disc.style.height = `${box.height}px`;
    bubble.setOffset(box.centre).setLngLat(spot).addTo(m);
    open = stack;
  };
  /** The count on the top pin of each folded stack. */
  const badge = () => {
    for (const p of pins) p.el.removeAttribute("data-stack");
    for (const s of stacks) if (s.length > 1 && s !== open) pins[s[s.length - 1]!]!.el.setAttribute("data-stack", String(s.length));
  };
  const regroup = () => {
    fold();
    stacks = pinStacks(pins.map((p) => m.project(p.lngLat)));
    badge();
  };

  /** Folds a fanned stack a moment after the pointer leaves it, unless one of its pins' details is open. */
  const foldSoon = () => {
    clearTimeout(closing);
    closing = setTimeout(() => {
      if (!open?.some((i) => pins[i]!.popup.isOpen())) fold();
    }, 350);
  };
  pins.forEach((pin, i) => {
    // Only a real mouse hovers: a tap also fires these, and would fan out and open a pin at once.
    pin.el.addEventListener("pointerenter", (e) => e.pointerType === "mouse" && fan(stackOf(i)));
    pin.el.addEventListener("pointerleave", (e) => e.pointerType === "mouse" && foldSoon());
    pin.popup.on("close", foldSoon);
    pin.el.addEventListener("click", (e) => {
      e.stopPropagation();
      const stack = stackOf(i);
      // A tap on a folded stack (no hover on a phone) fans it out first.
      if (stack.length > 1 && open !== stack) return fan(stack);
      if (pin.popup.isOpen()) pin.popup.remove();
      else {
        pin.popup.setLngLat(pin.marker.getLngLat()).addTo(m);
        picked(pin.itemId);
      }
    });
  });
  const moved = () => {
    if (open && !open.some((i) => pins[i]!.popup.isOpen())) fold();
  };
  m.on("movestart", moved);
  m.on("click", fold); // a tap elsewhere on the map (pins and the bubble keep their clicks)
  m.on("zoomend", regroup);
  m.once("moveend", regroup);
  regroup();
  return () => {
    clearTimeout(closing);
    bubble.remove();
    m.off("movestart", moved);
    m.off("click", fold);
    m.off("zoomend", regroup);
    m.off("moveend", regroup);
  };
}

/** The trip on a map: pins coloured by day, each day's route, places not found yet, and GPX/KML export. */
export function TripMap({
  api,
  view,
  run,
  compact,
  selected = null,
  onSelect,
}: {
  api: Api;
  view: TripView;
  run: Run;
  /** Just the map (beside the itinerary): no day buttons, places not found or export. */
  compact?: boolean;
  /** The itinerary item picked: the map frames it, greys out the rest and draws it on top. */
  selected?: string | null;
  /** A pin was chosen on the map (null: the map was framed again, letting go of the item). */
  onSelect?: (itemId: string | null) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const lib = useRef<Lib | null>(null);
  const map = useRef<MapLibreMap | null>(null);
  const markers = useRef<Marker[]>([]);
  /** Stops the last set of pins' stacking (its map listeners). */
  const unstack = useRef<(() => void) | null>(null);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [plain, setPlain] = useState(false);
  const [day, setDay] = useState<string | null>(null);
  const [pinning, setPinning] = useState<{ item: TripItem; end: "place" | "to" } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  /** The pins and lines drawn last, and how to frame everything shown (for the fit button). */
  const drawn = useRef<{ pins: Pin[]; lines: { itemId: string | null; line: [number, number][] }[]; fitAll: () => void }>({ pins: [], lines: [], fitAll: () => {} });
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  /** The item was picked on the map itself: it is in view already, so the map doesn't move. */
  const pickedHere = useRef<string | null>(null);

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
        const m = await loadMapLib();
        if (gone || !box.current) return;
        lib.current = m;
        const dark = isDark();
        const created = new m.Map({ container: box.current, style: STYLE[dark ? "dark" : "light"], center: [-3, 50], zoom: 3, attributionControl: { compact: true } });
        map.current = created;
        created.addControl(new m.NavigationControl({ showCompass: false }), "top-right");
        created.addControl(
          new FitControl(() => {
            onSelectRef.current?.(null);
            drawn.current.fitAll();
          }),
          "top-right",
        );
        created.addControl(new m.FullscreenControl(), "top-right");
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
        properties: { colour: colourOf(d), flight: seg.flight, routed: seg.routed, item: seg.itemId ?? "" },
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
    const pins: Pin[] = [];
    for (const [d, pts] of byDay) {
      pts.forEach((p, n) => {
        const el = document.createElement("button");
        el.type = "button";
        el.className = `map-pin${p.end === "to" ? " arrive" : ""}`;
        el.style.background = colourOf(d);
        el.textContent = String(n + 1);
        el.setAttribute("aria-label", `${p.item.title}${p.time ? ` at ${p.time}` : ""}`);
        const popup = new L.Popup({ offset: 16, maxWidth: "260px" }).setDOMContent(popupContent(p));
        const marker = new L.Marker({ element: el }).setLngLat([p.lng, p.lat]).addTo(m);
        markers.current.push(marker);
        pins.push({ marker, el, popup, lngLat: [p.lng, p.lat], itemId: p.item.id });
      });
    }
    unstack.current?.();
    unstack.current = stackPins(L, m, pins, (itemId) => {
      pickedHere.current = itemId;
      onSelectRef.current?.(itemId);
    });
    const fitAll = () => {
      if (!shown.length) return;
      // All days: frame the destination, not the flights home; one day: everything on it.
      const frame = day ? shown : framePoints(shown);
      const b = new L.LngLatBounds();
      if (frame === shown) for (const f of features) for (const c of f.geometry.coordinates) b.extend(c as [number, number]);
      for (const p of frame) b.extend([p.lng, p.lat]);
      m.fitBounds(b, { padding: 48, maxZoom: 14, duration: 400 });
    };
    drawn.current = { pins, lines: features.map((f) => ({ itemId: f.properties.item || null, line: f.geometry.coordinates })), fitAll };
    showSelection(selectedRef.current);
    if (!selectedRef.current || !focus(selectedRef.current)) fitAll();
  }, [ready, view, day]);

  /**
   * Shows `itemId` as the one picked: its pins and journey in front and in colour, everything
   * else greyed out (or all in colour again for null).
   */
  const showSelection = (itemId: string | null) => {
    const m = map.current;
    if (!m || !m.getLayer("routes")) return;
    for (const pin of drawn.current.pins) {
      pin.el.classList.toggle("is-selected", !!itemId && pin.itemId === itemId);
      pin.el.classList.toggle("is-dim", !!itemId && pin.itemId !== itemId);
    }
    // MapLibre expressions (typed loosely: the spec's tuple types don't follow these through).
    const mine: any = ["==", ["get", "item"], itemId ?? "\u0000"];
    const colour: any = itemId ? ["case", mine, ["get", "colour"], DIM] : ["get", "colour"];
    m.setPaintProperty("routes", "line-color", colour);
    m.setPaintProperty("flights", "line-color", colour);
    m.setPaintProperty("flight-arrows", "icon-color", colour);
    m.setPaintProperty("routes", "line-opacity", itemId ? ["case", mine, 1, 0.45] : ["case", ["get", "routed"], 0.9, 0.7]);
    m.setPaintProperty("flights", "line-opacity", itemId ? ["case", mine, 1, 0.45] : 1);
    m.setLayoutProperty("routes", "line-sort-key", itemId ? ["case", mine, 1, 0] : 0);
    m.setLayoutProperty("flights", "line-sort-key", itemId ? ["case", mine, 1, 0] : 0);
  };

  /** Frames the item's places and its journey; false when it has nothing on the map. */
  const focus = (itemId: string): boolean => {
    const m = map.current;
    const L = lib.current;
    const pts = drawn.current.pins.filter((p) => p.itemId === itemId);
    if (!m || !L || !pts.length) return false;
    const b = new L.LngLatBounds();
    for (const p of pts) b.extend(p.lngLat);
    for (const l of drawn.current.lines) if (l.itemId === itemId) for (const c of l.line) b.extend(c);
    m.fitBounds(b, { padding: 64, maxZoom: 14, duration: 500 });
    return true;
  };

  // The picked item: shown in front, and framed unless it was picked on the map itself.
  useEffect(() => {
    if (!ready) return;
    showSelection(selected);
    if (selected && pickedHere.current === selected) return;
    pickedHere.current = null;
    if (selected) focus(selected);
  }, [selected, ready]);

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
      {!compact && days.length > 0 && (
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
      {!compact && !points.length && (
        <p className="muted small">
          Nothing on the map yet. Give itinerary items a place (an address, a venue and town, or an airport code) and they appear here.
        </p>
      )}
      {!compact && notOnMap.length > 0 && (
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
      {!compact && <div className="row wrap trip-map-actions">
        <span className="muted small grow">Export for map and navigation apps:</span>
        <button className="small" onClick={() => void download("gpx")} disabled={!points.length}>
          GPX
        </button>
        <button className="small" onClick={() => void download("kml")} disabled={!points.length}>
          KML
        </button>
      </div>}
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
