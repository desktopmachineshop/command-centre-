import {
  DOCUMENT_KINDS,
  DRIVE_FILE_SCOPE,
  type DriveClient,
  documentChecks,
  type TravelDocuments,
  type TripFolders,
  TravelInputError,
  type Upload,
  ItemFields,
  needsRoute,
  tripGpx,
  tripKml,
  itineraryDays,
  PackingFields,
  RemoveWhy,
  ReviewFields,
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
  /** Documents and trip files on Google Drive (Travel settings say where). */
  documents?: TravelDocuments;
  /** Each trip's Drive folder and its summary Doc, kept up to date. */
  folders?: TripFolders;
  drive?: (accountId: string) => DriveClient | null;
  /** The connected Google accounts, and Google's folder picker when its API key is set. */
  google?: () => { accounts: { id: string; email: string | null }[]; pickerApiKey: string | null; appId: string | null };
}

/** Every so many points of a line, keeping both ends: enough for a thumbnail. */
function thinLine(line: [number, number][], max: number): [number, number][] {
  if (line.length <= max) return line;
  const step = (line.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, n) => line[Math.round(n * step)]!);
}

/** Largest document or trip file taken (a scan, a PDF ticket). */
const MAX_FILE = 25 * 1024 * 1024;

/** The `file` part of a multipart form, if there is one. */
async function fileFrom(form: FormData): Promise<Upload | null> {
  const f = form.get("file");
  if (!f || typeof f === "string") return null;
  if (f.size > MAX_FILE) throw new TravelInputError("That file is over 25 MB");
  return { name: f.name || "file", mimeType: f.type || "application/octet-stream", bytes: new Uint8Array(await f.arrayBuffer()) };
}

/** The other fields of a multipart form (or a JSON body), as strings; empty means "clear it". */
async function fieldsOf(c: { req: { header: (n: string) => string | undefined; formData: () => Promise<FormData>; json: () => Promise<any> } }) {
  if ((c.req.header("content-type") ?? "").startsWith("multipart/form-data")) {
    const form = await c.req.formData();
    const fields: Record<string, string> = {};
    form.forEach((v, k) => {
      if (typeof v === "string") fields[k] = v;
    });
    return { fields, file: await fileFrom(form) };
  }
  return { fields: (await c.req.json()) as Record<string, string>, file: null };
}

const DocumentFields = z.object({
  kind: z.enum(DOCUMENT_KINDS).optional(),
  holder: z.string().trim().min(1).max(60).optional(),
  label: z.string().max(100).optional(),
  number: z.string().max(60).nullable().optional(),
  issuer: z.string().max(100).nullable().optional(),
  issued: z.string().nullable().optional(),
  expires: z.string().nullable().optional(),
  notes: z.string().max(2000).optional(),
});

/** Admin API for the Travel page (mounted under /api after the admin check). A TravelInputError is a 400 (api.ts). */
export function travelApiRoutes({ ops, mapsOn = false, documents, folders, drive, google }: TravelApiDeps) {
  const { store } = ops;
  const app = new Hono();
  const notFound = { error: "not found" };
  // Any change made here keeps the trips' Drive folders up to date (a few seconds later).
  app.use("/travel/*", async (c, next) => {
    await next();
    if (c.req.method !== "GET" && c.res.status < 400) ops.changed();
  });

  // --- Trips ---
  /** Each trip with its located places and routes (`mapItems`), for the thumbnail maps on the trips page. */
  app.get("/travel/trips", async (c) => {
    const trips = await store.listTrips({ includeDone: c.req.query("done") === "1" });
    const [home, ...items] = await Promise.all([store.home(), ...trips.map((t) => store.listItems(t.id))]);
    return c.json(
      trips.map((t, n) => ({
        ...t,
        home,
        mapItems: items[n]!
          .filter((i) => (i.placeLat != null && i.placeLng != null) || (i.toLat != null && i.toLng != null))
          .map((i) => ({ ...i, route: i.route ? thinLine(i.route, 80) : null })),
      })),
    );
  });
  app.post("/travel/trips", async (c) => c.json(await store.createTrip(TripFields.parse(await c.req.json()), "dave"), 201));
  /** A trip with everything on its page: itinerary by day, packing list, jobs. */
  app.get("/travel/trips/:id", async (c) => {
    const trip = await store.getTrip(c.req.param("id"));
    if (!trip) return c.json(notFound, 404);
    const [items, packing, packingRemoved, jobs, home] = await Promise.all([store.listItems(trip.id), store.listPacking(trip.id), store.listRemovedPacking(trip.id), ops.jobs(trip), store.home()]);
    // Places not looked up yet (null) are on their way: the page checks back while there are some.
    const routes = ops.locator?.routes;
    const locating = items.filter((i) => (mapsOn && ((i.place && !i.placeGeo) || (i.toPlace && !i.toGeo))) || needsRoute(i, routes)).length;
    if (locating) ops.locate(trip.id);
    const [docs, files, settings] = documents ? await Promise.all([documents.list(), documents.tripFiles(trip.id), documents.settings()]) : [[], [], null];
    return c.json({
      trip,
      nights: tripNights(trip),
      items,
      itinerary: itineraryDays(trip, items),
      packing,
      packingRemoved,
      jobs,
      maps: { on: mapsOn, locating },
      home,
      // The task the trip's chat is on (POST /travel/trips/:id/chat), null before its first message.
      chatTaskId: await store.tripChat(trip.id),
      // The questionnaire after the trip, null until it's filled in.
      review: await store.getReview(trip.id),
      documents: { checks: documentChecks(trip, items, docs), files, canKeepFiles: !!settings?.trips, drive: folders ? await folders.links(trip.id) : null },
    });
  });
  app.patch("/travel/trips/:id", async (c) => {
    const trip = await ops.updateTrip(c.req.param("id"), TripFields.partial().parse(await c.req.json()));
    return trip ? c.json(trip) : c.json(notFound, 404);
  });
  app.delete("/travel/trips/:id", async (c) => ((await ops.deleteTrip(c.req.param("id"), { keepJobs: c.req.query("keepJobs") === "1" })) ? c.json({ ok: true }) : c.json(notFound, 404)));

  // --- The questionnaire after a trip ---
  /** Trips that ended in the last month and haven't been reviewed. */
  app.get("/travel/reviews/due", async (c) => c.json(await store.tripsToReview(ops.today())));
  /** Saves the answers sent, keeping the others. */
  app.patch("/travel/trips/:id/review", async (c) => {
    if (!(await store.getTrip(c.req.param("id")))) return c.json(notFound, 404);
    return c.json(await ops.saveReview(c.req.param("id"), ReviewFields.parse(await c.req.json()), "dave"));
  });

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
    const [items, home] = await Promise.all([store.listItems(trip.id), store.home()]);
    const gpx = c.req.param("format") === "gpx";
    const name = `${trip.title.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") || "trip"}.${gpx ? "gpx" : "kml"}`;
    return c.body(gpx ? tripGpx(trip, items, home) : tripKml(trip, items, home), 200, {
      "content-type": gpx ? "application/gpx+xml" : "application/vnd.google-earth.kml+xml",
      "content-disposition": `attachment; filename="${name}"`,
    });
  });

  // --- Home: a house on every trip's map, and "Home" as a place ---
  app.get("/travel/home", async (c) => c.json({ home: await store.home() }));
  app.put("/travel/home", async (c) => c.json({ home: await ops.setHome(z.object({ place: z.string().trim().min(1).max(300) }).parse(await c.req.json()).place) }));
  app.delete("/travel/home", async (c) => {
    await ops.clearHome();
    return c.json({ home: null });
  });

  // --- Settings, documents and trip files (Google Drive) ---
  if (documents && drive && google) {
    app.get("/travel/settings", async (c) => {
      const g = google();
      return c.json({ ...(await documents.settings()), accounts: g.accounts, picker: g.pickerApiKey && g.appId ? { apiKey: g.pickerApiKey, appId: g.appId } : null });
    });
    /** Where documents or trip folders go: a picked folder (folderId) or a path the app makes. */
    app.put("/travel/settings/:which{documents|trips}", async (c) => {
      const body = z
        .object({ accountId: z.string().min(1), folderId: z.string().max(200).optional(), link: z.string().max(500).optional(), path: z.string().max(300).optional() })
        .parse(await c.req.json());
      return c.json(await documents.setLocation(c.req.param("which") as "documents" | "trips", body));
    });
    app.delete("/travel/settings/:which{documents|trips}", async (c) => {
      await documents.clearLocation(c.req.param("which") as "documents" | "trips");
      return c.json({ ok: true });
    });
    /**
     * A short-lived token for Google's folder picker in the browser, narrowed to Drive files the app
     * can see (not the calendar or Gmail the same sign-in allows).
     */
    app.post("/travel/settings/picker-token", async (c) => {
      const { accountId } = z.object({ accountId: z.string().min(1) }).parse(await c.req.json());
      const g = google();
      if (!g.pickerApiKey || !g.appId) return c.json({ error: "Google's folder picker needs a Picker API key (Accounts → Google OAuth client)" }, 400);
      const client = drive(accountId);
      if (!client) return c.json({ error: "That Google account isn't connected" }, 400);
      const { token, expiresAt } = await client.accessToken(DRIVE_FILE_SCOPE);
      return c.json({ accessToken: token, expiresAt, apiKey: g.pickerApiKey, appId: g.appId });
    });

    app.get("/travel/documents", async (c) => c.json(await documents.list()));
    app.post("/travel/documents", async (c) => {
      const { fields, file } = await fieldsOf(c);
      const d = DocumentFields.required({ kind: true, holder: true }).parse(fields);
      return c.json(await documents.create(d, file, "dave"), 201);
    });
    app.patch("/travel/documents/:id", async (c) => {
      const { fields, file } = await fieldsOf(c);
      const d = await documents.update(c.req.param("id"), DocumentFields.parse(fields), file);
      return d ? c.json(d) : c.json(notFound, 404);
    });
    app.delete("/travel/documents/:id", async (c) => ((await documents.remove(c.req.param("id"), { keepFile: c.req.query("keepFile") === "1" })) ? c.json({ ok: true }) : c.json(notFound, 404)));
    /** The scan, read through the server from Drive (so it opens on a phone not signed in to that Google account). */
    app.get("/travel/documents/:id/file", async (c) => {
      const d = await documents.get(c.req.param("id"));
      if (!d?.file) return c.json(notFound, 404);
      return streamFrom(await documents.download(d.file), d.file.name, d.file.mimeType);
    });

    app.post("/travel/trips/:id/files", async (c) => {
      const trip = await store.getTrip(c.req.param("id"));
      if (!trip) return c.json(notFound, 404);
      const form = await c.req.formData();
      const file = await fileFrom(form);
      if (!file) return c.json({ error: "no file" }, 400);
      const itemId = form.get("itemId");
      return c.json(await documents.addTripFile(trip, file, "dave", typeof itemId === "string" ? itemId : null), 201);
    });
    /** The trip's Drive folder (made now if it has none yet), to open in Drive. */
    app.post("/travel/trips/:id/folder", async (c) => {
      const trip = await store.getTrip(c.req.param("id"));
      if (!trip) return c.json(notFound, 404);
      return c.json(await documents.tripFolder(trip));
    });
    /** Uses a folder Dave already has for the trip, from its link (any connected account that can see it, or the one given). */
    app.put("/travel/trips/:id/folder", async (c) => {
      const trip = await store.getTrip(c.req.param("id"));
      if (!trip) return c.json(notFound, 404);
      const { link, accountId } = z.object({ link: z.string().trim().min(1).max(500), accountId: z.string().optional() }).parse(await c.req.json());
      return c.json(await documents.linkTripFolder(trip, link, accountId || null));
    });
    /** Forgets the trip's folder (nothing on Drive is deleted). */
    app.delete("/travel/trips/:id/folder", async (c) => {
      if (!(await store.getTrip(c.req.param("id")))) return c.json(notFound, 404);
      await documents.unlinkTripFolder(c.req.param("id"));
      return c.json({ ok: true });
    });
    app.delete("/travel/files/:id", async (c) => ((await documents.removeTripFile(c.req.param("id"), { keepFile: c.req.query("keepFile") === "1" })) ? c.json({ ok: true }) : c.json(notFound, 404)));
    app.get("/travel/files/:id/file", async (c) => {
      const f = await documents.tripFile(c.req.param("id"));
      if (!f) return c.json(notFound, 404);
      return streamFrom(await documents.download(f), f.name, f.mimeType);
    });
  }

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
  /** Off the list, but kept with the trip: it can be put back, and nothing else puts it back. */
  app.delete("/travel/packing/:id", async (c) => {
    const item = await store.getPacking(c.req.param("id"));
    const [removed] = item ? await ops.removePacking(item.tripId, [item.id], "dave") : [];
    return removed ? c.json(removed) : c.json(notFound, 404);
  });
  /** Why it was taken off. What isn't only for this trip goes in that person's packing rules (rules: the brain note). */
  app.post("/travel/packing/:id/removed", async (c) => {
    const done = await ops.explainRemoval(c.req.param("id"), RemoveWhy.parse(await c.req.json()));
    return done ? c.json(done) : c.json(notFound, 404);
  });
  /** There were too many of it: back on the list with a lower number, which goes in the packing rules too. */
  app.post("/travel/packing/:id/fewer", async (c) => {
    const { qty } = z.object({ qty: z.number().int().min(1) }).parse(await c.req.json());
    const done = await ops.lowerPacking(c.req.param("id"), qty);
    return done ? c.json(done) : c.json(notFound, 404);
  });
  app.post("/travel/packing/:id/restore", async (c) => {
    const item = await ops.restorePacking(c.req.param("id"));
    return item ? c.json(item) : c.json(notFound, 404);
  });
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
    const same = (a: string | null, b: string | null) => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();
    const dup = template.items.some((i) => same(i.text, item.text) && same(i.section, item.section) && (i.perPerson || same(i.traveller, item.traveller)));
    if (dup) return c.json({ added: [] });
    return c.json({ added: await store.addTemplateItems(template.id, [{ text: item.text, section: item.section, traveller: item.traveller, note: item.note }]) }, 201);
  });

  return app;
}

/**
 * Passes a Drive download on to the browser, private and uncached. PDFs and images open in the
 * app; anything else (whatever type the uploader claimed) is a download, so nothing uploaded is
 * ever shown as a page on the app's own address.
 */
export function streamFrom(res: Response, name: string, mimeType: string): Response {
  const viewable = /^(application\/pdf|image\/(png|jpeg|gif|webp|heic|heif))$/i.test(mimeType);
  const ascii = name.replace(/["\\\r\n]/g, "_").replace(/[^\x20-\x7e]/g, "_");
  return new Response(res.body, {
    headers: {
      "content-type": viewable ? mimeType : "application/octet-stream",
      "content-disposition": `${viewable ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
