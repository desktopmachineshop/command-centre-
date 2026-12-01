import {
  ItemFields,
  needsRoute,
  tripGpx,
  tripKml,
  itineraryDays,
  PackingFields,
  TemplateItemFields,
  TEMPLATE_KINDS,
  type TravelOps,
  TripFields,
  tripNights,
} from "@cc/travel";
import { Hono } from "hono";
import { z } from "zod";

export interface TravelApiDeps {
  ops: TravelOps;
  /** Whether places are looked up for the map (GEOCODER_URL isn't off). */
  mapsOn?: boolean;
}

/** Admin API for the Travel page (mounted under /api after the admin check). A TravelInputError is a 400 (api.ts). */
export function travelApiRoutes({ ops, mapsOn = false }: TravelApiDeps) {
  const { store } = ops;
  const app = new Hono();
  const notFound = { error: "not found" };

  // --- Trips ---
  app.get("/travel/trips", async (c) => c.json(await store.listTrips({ includeDone: c.req.query("done") === "1" })));
  app.post("/travel/trips", async (c) => c.json(await store.createTrip(TripFields.parse(await c.req.json()), "dave"), 201));
  /** A trip with everything on its page: itinerary by day, packing list, jobs. */
  app.get("/travel/trips/:id", async (c) => {
    const trip = await store.getTrip(c.req.param("id"));
    if (!trip) return c.json(notFound, 404);
    const [items, packing, jobs] = await Promise.all([store.listItems(trip.id), store.listPacking(trip.id), ops.jobs(trip)]);
    // Places not looked up yet (null) are on their way: the page checks back while there are some.
    const routes = ops.locator?.routes;
    const locating = items.filter((i) => (mapsOn && ((i.place && !i.placeGeo) || (i.toPlace && !i.toGeo))) || needsRoute(i, routes)).length;
    if (locating) ops.locate(trip.id);
    return c.json({ trip, nights: tripNights(trip), items, itinerary: itineraryDays(trip, items), packing, jobs, maps: { on: mapsOn, locating } });
  });
  app.patch("/travel/trips/:id", async (c) => {
    const trip = await ops.updateTrip(c.req.param("id"), TripFields.partial().parse(await c.req.json()));
    return trip ? c.json(trip) : c.json(notFound, 404);
  });
  app.delete("/travel/trips/:id", async (c) => ((await ops.deleteTrip(c.req.param("id"), { keepJobs: c.req.query("keepJobs") === "1" })) ? c.json({ ok: true }) : c.json(notFound, 404)));

  // --- Itinerary ---
  app.post("/travel/trips/:id/items", async (c) => {
    const raw = await c.req.json();
    const items = z.array(ItemFields).min(1).max(50).parse(Array.isArray(raw?.items) ? raw.items : [raw]);
    const added = await store.addItems(c.req.param("id"), items, "dave");
    ops.locate(c.req.param("id"));
    return c.json(added, 201);
  });
  app.patch("/travel/items/:id", async (c) => {
    const item = await store.updateItem(c.req.param("id"), ItemFields.partial().parse(await c.req.json()));
    if (item) ops.locate(item.tripId);
    return item ? c.json(item) : c.json(notFound, 404);
  });
  app.delete("/travel/items/:id", async (c) => ((await store.deleteItem(c.req.param("id"))) ? c.json({ ok: true }) : c.json(notFound, 404)));

  // --- Map ---
  /** Tries the places that weren't found again (after editing them, or if the lookup service was down). */
  app.post("/travel/trips/:id/locate", async (c) => {
    if (!(await store.getTrip(c.req.param("id")))) return c.json(notFound, 404);
    const retried = await store.retryMissing(c.req.param("id"));
    ops.locate(c.req.param("id"));
    return c.json({ retried });
  });
  /** The located places as GPX (waypoints and a route) or KML (a folder per day), for map and navigation apps. */
  app.get("/travel/trips/:id/export/:format{gpx|kml}", async (c) => {
    const trip = await store.getTrip(c.req.param("id"));
    if (!trip) return c.json(notFound, 404);
    const items = await store.listItems(trip.id);
    const gpx = c.req.param("format") === "gpx";
    const name = `${trip.title.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") || "trip"}.${gpx ? "gpx" : "kml"}`;
    return c.body(gpx ? tripGpx(trip, items) : tripKml(trip, items), 200, {
      "content-type": gpx ? "application/gpx+xml" : "application/vnd.google-earth.kml+xml",
      "content-disposition": `attachment; filename="${name}"`,
    });
  });

  // --- Packing and jobs ---
  app.post("/travel/trips/:id/packing", async (c) => {
    const raw = await c.req.json();
    const items = z.array(PackingFields).min(1).max(100).parse(Array.isArray(raw?.items) ? raw.items : [raw]);
    return c.json(await store.addPacking(c.req.param("id"), items), 201);
  });
  /** Untick the whole list (packing for the way home). */
  app.post("/travel/trips/:id/packing/reset", async (c) => c.json({ changed: await store.resetPacking(c.req.param("id")) }));
  app.patch("/travel/packing/:id", async (c) => {
    const item = await store.updatePacking(c.req.param("id"), PackingFields.partial().extend({ packed: z.boolean().optional() }).parse(await c.req.json()));
    return item ? c.json(item) : c.json(notFound, 404);
  });
  app.delete("/travel/packing/:id", async (c) => ((await store.deletePacking(c.req.param("id"))) ? c.json({ ok: true }) : c.json(notFound, 404)));
  app.post("/travel/trips/:id/apply", async (c) => {
    const { templates } = z.object({ templates: z.array(z.string()).min(1).max(10) }).parse(await c.req.json());
    return c.json(await ops.applyTemplates(c.req.param("id"), templates, "dave"));
  });
  app.post("/travel/trips/:id/jobs", async (c) => {
    const trip = await store.getTrip(c.req.param("id"));
    if (!trip) return c.json(notFound, 404);
    const { text, due } = z.object({ text: z.string().trim().min(1).max(500), due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional() }).parse(await c.req.json());
    return c.json(await ops.addJobs(trip, [{ text, due }], "dave"), 201);
  });

  // --- Templates ---
  app.get("/travel/templates", async (c) => c.json(await store.listTemplates()));
  app.post("/travel/templates", async (c) => {
    const { name, kind } = z.object({ name: z.string().trim().min(1).max(60), kind: z.enum(TEMPLATE_KINDS).default("packing") }).parse(await c.req.json());
    return c.json(await store.createTemplate(name, kind), 201);
  });
  app.patch("/travel/templates/:id", async (c) => {
    const { name } = z.object({ name: z.string().trim().min(1).max(60) }).parse(await c.req.json());
    const t = await store.renameTemplate(c.req.param("id"), name);
    return t ? c.json(t) : c.json(notFound, 404);
  });
  app.delete("/travel/templates/:id", async (c) => ((await store.deleteTemplate(c.req.param("id"))) ? c.json({ ok: true }) : c.json(notFound, 404)));
  app.post("/travel/templates/:id/items", async (c) => {
    const raw = await c.req.json();
    const items = z.array(TemplateItemFields).min(1).max(200).parse(Array.isArray(raw?.items) ? raw.items : [raw]);
    return c.json(await store.addTemplateItems(c.req.param("id"), items), 201);
  });
  app.patch("/travel/template-items/:id", async (c) => {
    const item = await store.updateTemplateItem(c.req.param("id"), TemplateItemFields.partial().parse(await c.req.json()));
    return item ? c.json(item) : c.json(notFound, 404);
  });
  app.delete("/travel/template-items/:id", async (c) => ((await store.deleteTemplateItem(c.req.param("id"))) ? c.json({ ok: true }) : c.json(notFound, 404)));
  /** Copies a trip's packing item into a template ("add this to Beach for next time"). */
  app.post("/travel/packing/:id/to-template", async (c) => {
    const { templateId } = z.object({ templateId: z.string() }).parse(await c.req.json());
    const template = await store.getTemplate(templateId);
    if (!template || template.kind !== "packing") return c.json({ error: "no such packing template" }, 404);
    const item = await store.getPacking(c.req.param("id"));
    if (!item) return c.json(notFound, 404);
    const dup = template.items.some((i) => i.text.toLowerCase() === item.text.toLowerCase() && i.section.toLowerCase() === item.section.toLowerCase());
    if (dup) return c.json({ added: [] });
    return c.json({ added: await store.addTemplateItems(template.id, [{ text: item.text, section: item.section, perPerson: !!item.traveller }]) }, 201);
  });

  return app;
}
