import { type TripPlace, type TripPoint, tripLegs, tripPlaces, tripPoints, tripStops } from "@cc/travel/stops";
import type { GeoJSONSource, Map as MapLibreMap, Marker } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import type { Api, TripItem, TripView } from "../api";
import { Icon } from "../icons";
import { houseSvg } from "../map-house";
import { BLANK_STYLE, isDark, loadMapLib, MAP_STYLE } from "../map-thumbs";
import { dayColour, fanBox, fanOffsets, framePoints, googleMapsUrl, pinParts, pinStacks, routeSegments, routeSummary, stopsText } from "../travel-map";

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

type Place = TripPlace<TripItem>;
type Point = TripPoint<TripItem>;
type Pin = {
  marker: Marker;
  el: HTMLElement;
  popup: import("maplibre-gl").Popup;
  lngLat: [number, number];
  /** The place, with only what the map is showing (the chosen day's stops). */
  place: Place;
  /** The itinerary items that happen there. */
  itemIds: string[];
  /** The items of every place it stands for: its own, and those of the pins folded under it. */
  covers: string[];
  /** Writes the pin's numbers: its own, or those of the whole stack it stands for. */
  face: (stack?: Place[]) => void;
};

/** A place's pin: its stop numbers, each in its day's colour; home is a house with them beside it. */
function pinElement(place: Place, colourOf: (day: string | null) => string): Pick<Pin, "el" | "face"> {
  const el = document.createElement("button");
  el.type = "button";
  el.className = `map-pin${place.home ? " is-home" : ""}`;
  const numbers = document.createElement("span");
  numbers.className = "pin-stops";
  if (place.home) el.append(houseSvg());
  el.append(numbers);
  const face = (stack: Place[] = [place]) => {
    const stops = stack.flatMap((p) => p.stops).sort((a, b) => a.n - b.n);
    numbers.replaceChildren(
      ...pinParts(stops, colourOf, { stacked: stack.length > 1 }).map(({ text, colour }) => {
        const part = document.createElement("span");
        part.textContent = text;
        part.style.background = colour;
        return part;
      }),
    );
    // Only things with no date there: a plain dot, as they aren't in the order yet.
    el.classList.toggle("is-undated", !stops.length);
    const names = [...new Set(stack.map((p) => p.label))].join(", ");
    el.setAttribute("aria-label", stops.length ? `${stopsText(stops.map((s) => s.n))}: ${names}` : `No date yet: ${names}`);
  };
  face();
  return { el, face };
}

/** The picked item's pins in front, the rest greyed out (or none, for null). A pin standing for a stack counts for all of it. */
function markPins(pins: Pin[], itemId: string | null) {
  for (const pin of pins) {
    const mine = !!itemId && pin.covers.includes(itemId);
    pin.el.classList.toggle("is-selected", mine);
    pin.el.classList.toggle("is-dim", !!itemId && !mine);
  }
}

/** Moves the map just enough to show all of a popup just opened near its edge. */
function showWhole(m: MapLibreMap, popup: import("maplibre-gl").Popup) {
  const map = m.getContainer().getBoundingClientRect();
  const box = popup.getElement()?.getBoundingClientRect();
  if (!box) return;
  const over = (low: number, high: number, min: number, max: number) => (low < min ? low - min : high > max ? Math.min(high - max, low - min) : 0);
  const [dx, dy] = [over(box.left, box.right, map.left + 8, map.right - 8), over(box.top, box.bottom, map.top + 8, map.bottom - 8)];
  if (dx || dy) m.panBy([dx, dy], { duration: 250 });
}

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
 * Places too close to tell apart at this zoom show as one pin with the stops it covers ("2–4"),
 * home's house if it is one of them. Hovering it (or, on a phone, a first tap) fans the
 * stack out in a row beside the spot so each can be chosen; it folds back when the pointer
 * leaves, the map is tapped elsewhere, or the map moves. Stacks are worked out again whenever the zoom changes.
 */
function stackPins(L: Lib, m: MapLibreMap, pins: Pin[], picked: (itemId: string) => void, restacked: () => void): () => void {
  let stacks: number[][] = [];
  let open: number[] | null = null;
  let closing: ReturnType<typeof setTimeout> | undefined;
  const stackOf = (i: number) => stacks.find((s) => s.includes(i)) ?? [i];
  /** The pin that stands for a stack: home, if it's there, else the last. */
  const hubOf = (stack: number[]) => stack.find((i) => pins[i]!.place.home) ?? stack[stack.length - 1]!;
  // A soft disc behind a fanned stack: it keeps the eye on the stack, and the stack open while
  // the pointer crosses from one pin to another.
  const disc = document.createElement("div");
  disc.className = "map-fan-disc";
  disc.addEventListener("pointerenter", () => clearTimeout(closing));
  disc.addEventListener("pointerleave", (e) => e.pointerType === "mouse" && foldSoon());
  disc.addEventListener("click", (e) => e.stopPropagation());
  const bubble = new L.Marker({ element: disc });

  /** Which side of its pin a popup goes: `below` it or above, and clear of the map's left and right edges. */
  const anchorAt = (x: number, below: boolean) => `${below ? "top" : "bottom"}${x < 140 ? "-left" : x > m.getContainer().clientWidth - 140 ? "-right" : ""}` as const;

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
    cover();
  };
  const fan = (stack: number[]) => {
    clearTimeout(closing);
    if (open === stack) return;
    fold();
    if (stack.length < 2) return;
    // The pin you can see (under the pointer) stays put; the others line up beside it, to its
    // left unless that would run off the map.
    const hub = hubOf(stack);
    const others = stack.filter((i) => i !== hub);
    for (const i of stack) {
      pins[i]!.el.classList.remove("is-under", "is-stack");
      pins[i]!.face();
      pins[i]!.covers = pins[i]!.itemIds;
    }
    restacked();
    const centre = m.project(pins[hub]!.lngLat);
    pins[hub]!.el.classList.add("is-fanned", "is-hub");
    // Far enough apart for the widest of them (a place come back to has several numbers).
    const widest = Math.max(...stack.map((i) => pins[i]!.el.offsetWidth));
    const gap = Math.max(32, widest + 6);
    const reach = Math.min(others.length, 5) * gap + 20;
    const offsets = fanOffsets(others.length, centre.x - reach < 0 && centre.x + reach < m.getContainer().clientWidth ? 1 : -1, 5, gap);
    // Held to the hub's place while fanned, so the row stays together if the map zooms.
    const spot = pins[hub]!.lngLat;
    offsets.forEach(([dx, dy], k) => {
      const pin = pins[others[k]!]!;
      pin.marker.setLngLat(spot).setOffset([dx, dy]);
      pin.el.classList.add("is-fanned");
    });
    // Details open above or below the whole row, never over the pins just revealed.
    const { clientHeight } = m.getContainer();
    const below = centre.y < clientHeight / 2;
    const top = Math.min(0, ...offsets.map((o) => o[1]));
    [...others, hub].forEach((i, k) => {
      const dx = offsets[k]?.[0] ?? 0; // the hub is last, and has no offset
      const x = centre.x + dx;
      pins[i]!.popup.options.anchor = anchorAt(x, below);
      pins[i]!.popup.setLngLat(spot).setOffset([dx, below ? 20 : top - 20]);
    });
    const box = fanBox(offsets, 19, Math.max(19, widest / 2 + 6));
    disc.style.width = `${box.width}px`;
    disc.style.height = `${box.height}px`;
    bubble.setOffset(box.centre).setLngLat(spot).addTo(m);
    open = stack;
  };
  /** Each folded stack as one pin, with the numbers of all of it; the rest are out of sight under it. */
  const cover = () => {
    for (const p of pins) {
      p.el.classList.remove("is-under", "is-stack");
      p.face();
      p.covers = p.itemIds;
    }
    for (const s of stacks) {
      if (s.length < 2 || s === open) continue;
      const hub = hubOf(s);
      for (const i of s) if (i !== hub) pins[i]!.el.classList.add("is-under");
      pins[hub]!.el.classList.add("is-stack");
      pins[hub]!.face(s.map((i) => pins[i]!.place));
      pins[hub]!.covers = s.flatMap((i) => pins[i]!.itemIds);
    }
    restacked();
  };
  const regroup = () => {
    fold();
    stacks = pinStacks(pins.map((p) => m.project(p.lngLat)));
    cover();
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
    pin.popup.on("close", () => {
      if (!open?.includes(i)) delete pin.popup.options.anchor;
      foldSoon();
    });
    pin.el.addEventListener("click", (e) => {
      e.stopPropagation();
      const stack = stackOf(i);
      // A tap on a folded stack (no hover on a phone) fans it out first.
      if (stack.length > 1 && open !== stack) return fan(stack);
      if (pin.popup.isOpen()) pin.popup.remove();
      else {
        // On the side with more room, and staying there while the map moves to show all of it.
        const at = m.project(pin.lngLat);
        pin.popup.options.anchor ??= anchorAt(at.x, at.y < m.getContainer().clientHeight / 2);
        pin.popup.setLngLat(pin.marker.getLngLat()).addTo(m);
        showWhole(m, pin.popup);
        // One thing happens there: that's what was chosen. With more, they're listed to choose from.
        if (pin.itemIds.length === 1) picked(pin.itemIds[0]!);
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
    for (const p of pins) p.popup.remove();
    clearTimeout(closing);
    bubble.remove();
    m.off("movestart", moved);
    m.off("click", fold);
    m.off("zoomend", regroup);
    m.off("moveend", regroup);
  };
}

/** The trip on a map: its places, numbered in order through the whole trip and coloured by day, each day's route, places not found yet, and GPX/KML export. */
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
  const points = tripPoints(view.items, view.home);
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
    // One day: its journeys (one that runs into the next day belongs to both) and the hops within it.
    const legs = tripLegs(points).filter((l) => !day || (l.journey ? l.from.day === day || l.to.day === day : l.from.day === day && l.to.day === day));
    const features = routeSegments(legs).map((seg) => ({
      type: "Feature" as const,
      properties: { colour: colourOf(day ?? seg.day), flight: seg.flight, routed: seg.routed, item: seg.itemId ?? "" },
      geometry: { type: "LineString" as const, coordinates: seg.line },
    }));
    const data = { type: "FeatureCollection" as const, features };
    const source = m.getSource("routes") as GeoJSONSource | undefined;
    if (source) source.setData(data);
    else {
      m.addSource("routes", { type: "geojson", data });
      m.addLayer({
        id: "routes",
        type: "line",
        source: "routes",
        filter: ["!", ["get", "flight"]],
        paint: {
          "line-color": ["get", "colour"],
          "line-width": ["case", ["get", "routed"], 4, 3],
          "line-opacity": ["case", ["get", "routed"], 0.9, 0.7],
          // Kept to the left of the way it goes, as on the road: there and back by the same road show side by side.
          "line-offset": -2.5,
        },
      });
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
    const choose = (itemId: string) => {
      pickedHere.current = itemId;
      onSelectRef.current?.(itemId);
    };
    // The numbers are the whole trip's, whichever day is shown.
    const pins: Pin[] = tripPlaces(points, tripStops(points)).flatMap((whole) => {
      const place = day
        ? { ...whole, stops: whole.stops.filter((s) => s.days.includes(day)).map((s) => ({ ...s, points: s.points.filter((p) => p.day === day) })), undated: [] }
        : whole;
      const here = [...place.stops.flatMap((s) => s.points), ...place.undated];
      if (!here.length) return [];
      const itemIds = [...new Set(here.map((p) => p.item.id))];
      const { el, face } = pinElement(place, (d) => colourOf(day ?? d));
      const popup = new L.Popup({ offset: 16, maxWidth: "280px", focusAfterOpen: false }).setDOMContent(popupContent(place, view.home?.place ?? null, onSelectRef.current ? choose : null));
      const marker = new L.Marker({ element: el }).setLngLat([place.lng, place.lat]).addTo(m);
      markers.current.push(marker);
      return [{ marker, el, popup, lngLat: [place.lng, place.lat] as [number, number], place, itemIds, covers: itemIds, face }];
    });
    unstack.current?.();
    unstack.current = stackPins(L, m, pins, choose, () => markPins(pins, selectedRef.current));
    const fitAll = () => {
      if (!shown.length) return;
      // All days: frame the destination, not the flights home. By road or rail, or one day: everything.
      const frame = !day && features.some((f) => f.properties.flight) ? framePoints(shown) : shown;
      const b = new L.LngLatBounds();
      if (frame === shown) for (const f of features) for (const c of f.geometry.coordinates) b.extend(c as [number, number]);
      for (const p of frame) b.extend([p.lng, p.lat]);
      // Clear of the map's credits along the bottom, which take two lines on a phone.
      const bottom = m.getContainer().clientWidth < 480 ? 80 : 60;
      m.fitBounds(b, { padding: { top: 48, left: 48, right: 48, bottom }, maxZoom: 14, duration: 400 });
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
    markPins(drawn.current.pins, itemId);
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
    const pts = drawn.current.pins.filter((p) => p.itemIds.includes(itemId));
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

/**
 * A place's popup: its name, then each stop made there with what happens (chosen from there, with
 * the itinerary beside the map). Built from DOM nodes: titles can come from emails and agents, so
 * never as HTML.
 */
function popupContent(place: Place, homePlace: string | null, choose: ((itemId: string) => void) | null): HTMLElement {
  const make = (tag: string, className: string, text: string) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    el.textContent = text;
    return el;
  };
  const line = (p: Point, day: string | null) => {
    const el = make(choose ? "button" : "div", "map-popup-item", "");
    // The day is said when it isn't the heading's (a night's stay carries on into the next).
    const when = [p.day && p.day !== day ? fmtDay(p.day) : null, p.time, p.end === "to" ? "arrive" : null].filter(Boolean).join(" · ");
    const title = make("span", "", "");
    if (when) title.append(make("span", "muted", `${when} · `));
    title.append(p.item.title);
    el.append(title);
    const journey = p.end === "to" ? routeSummary(p.item) : null;
    if (journey) el.append(make("span", "muted small", journey));
    if (choose) {
      (el as HTMLButtonElement).type = "button";
      el.addEventListener("click", () => choose(p.item.id));
    }
    return el;
  };
  const root = document.createElement("div");
  root.className = "map-popup";
  root.append(make("strong", "", place.label));
  if (place.home && homePlace) root.append(make("div", "muted small", homePlace));
  const list = make("div", "map-popup-stops", "");
  for (const s of place.stops) {
    // The chosen day's part of a stop may start after the day it was reached.
    const day = s.points[0]!.day;
    list.append(make("div", "map-popup-stop small", `Stop ${s.n}${day ? ` · ${fmtDay(day)}` : ""}`), ...s.points.map((p) => line(p, day)));
  }
  if (place.undated.length) list.append(make("div", "map-popup-stop small", "No date yet"), ...place.undated.map((p) => line(p, null)));
  const link = make("a", "small", "Open in Google Maps") as HTMLAnchorElement;
  link.href = googleMapsUrl(place);
  link.target = "_blank";
  link.rel = "noreferrer";
  root.append(list, link);
  return root;
}
