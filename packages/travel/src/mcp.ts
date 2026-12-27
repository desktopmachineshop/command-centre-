import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { formatUkDate } from "@cc/pa";
import { z } from "zod";
import { checkTravelAction, runTravelAction, TRAVEL_ACTIONS, type TravelActionType, removedText } from "./actions";
import { DOCUMENT_LABELS, documentChecks, type TravelDocuments } from "./documents";
import type { TripFolders } from "./folders";
import type { Geocoder } from "./geo";
import { itineraryText, type PackingItem, keptOff, lineProblem, packingName, tripLine, tripNights } from "./model";
import type { TravelOps } from "./ops";
import { lessonsText, reviewText } from "./review";
import { distanceKm, tripPoints, tripStops } from "./stops";
import { TravelInputError } from "./store";

/** Who is calling, and whether their writes may happen directly (as for the pa server). */
export interface TravelCaller {
  taskId?: string | null;
  createdBy: "dave" | "agent";
  /** Null when the caller may write directly; otherwise the untrusted source whose writes must wait for approval. */
  untrustedSource: () => Promise<string | null>;
}

export interface TravelMcpDeps {
  ops: TravelOps;
  caller: TravelCaller;
  /** Place lookups (OpenStreetMap), for find_place; null when maps are off. */
  geocoder?: Geocoder | null;
  /** Documents and trip files on Drive: agents see what is on file and when it expires, never the files. */
  documents?: TravelDocuments | null;
  /** Each trip's Drive folder: its summary kept up to date, and where agents put copies and notes. */
  folders?: TripFolders | null;
  /** A trip chat's conversation so far, as text (null: the trip has no chat yet). */
  chatHistory?: (tripId: string, limit: number) => Promise<string | null>;
  /** Files a proposal (the server's ActionService). */
  propose: (p: { vertical: string; taskId: string | null; actionType: string; summary: string; payload: Record<string, unknown> }) => Promise<{ id: string; status: string }>;
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const fail = (t: string) => ({ content: [{ type: "text" as const, text: t }], isError: true });

/** An item's note, on the end of its line. */
const noteText = (note: string) => (note ? ` note: ${note.split("\n").join("; ")}` : "");

/** The packing list as text: each person's own, then what's shared, by section, with each line's id. */
export function packingText(items: PackingItem[], opts: { unpackedOnly?: boolean } = {}): string {
  const shown = opts.unpackedOnly ? items.filter((i) => !i.packed) : items;
  if (!shown.length) return items.length ? "Everything is packed." : "The packing list is empty. Apply the templates that fit (list_templates, apply_templates), then add items.";
  const people = [...new Set(shown.map((i) => i.traveller))].sort((a, b) => Number(!a) - Number(!b));
  const out: string[] = [];
  for (const who of people) {
    const theirs = shown.filter((i) => i.traveller === who);
    for (const s of new Set(theirs.map((i) => i.section))) {
      out.push(`${who ?? "Shared"}${s ? `, ${s}` : ""}:`);
      for (const i of theirs.filter((x) => x.section === s)) {
        out.push(`- ${i.packed ? "[x]" : "[ ]"} ${packingName({ ...i, traveller: null })} (id ${i.id})${noteText(i.note)}`);
      }
    }
  }
  const packed = items.filter((i) => i.packed).length;
  out.push(`${packed} of ${items.length} packed.`);
  return out.join("\n");
}

/**
 * The `travel` MCP server: trips, their itineraries, packing lists and jobs, and the re-usable
 * list templates. Reads are open; writes happen directly for Dave and trusted tasks, and become
 * `travel.*` proposals for a task started by outside input (a booking email, say).
 */
export function createTravelMcpServer(deps: TravelMcpDeps): McpServer {
  const { ops, caller } = deps;
  const { store } = ops;
  const server = new McpServer({ name: "travel", version: "0.1.0" });

  const write = async (type: TravelActionType, payload: Record<string, unknown>, summary: string) => {
    try {
      const source = await caller.untrustedSource();
      if (!source) return text(await runTravelAction(ops, type, payload, caller.createdBy));
      // Check it now, so a bad proposal fails here rather than when Dave approves it.
      const parsed = (TRAVEL_ACTIONS[type].schema as z.ZodTypeAny).safeParse(payload);
      if (!parsed.success) return fail(`Invalid: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}`);
      const wrong = await checkTravelAction(ops, type, payload);
      if (wrong) return fail(wrong);
      const p = await deps.propose({ vertical: "personal", taskId: caller.taskId ?? null, actionType: type, summary, payload });
      return text(
        `This task was triggered by outside (${source}) input, so the change was not made: it is proposal ${p.id} (${p.status === "pending" ? "waiting for Dave's approval" : p.status}).`,
      );
    } catch (err) {
      if (err instanceof TravelInputError) return fail(err.message);
      throw err;
    }
  };

  // --- Reads ---

  server.registerTool(
    "list_trips",
    { description: "Dave's trips, soonest first, with dates, who is going, status and packing progress.", inputSchema: { includeDone: z.boolean().default(false).describe("Include past (done) trips") } },
    async ({ includeDone }) => {
      const trips = await store.listTrips({ includeDone });
      return text(trips.length ? trips.map(tripLine).join("\n") : "No trips yet. create_trip adds one.");
    },
  );

  server.registerTool(
    "get_trip",
    {
      description: "One trip: details, the itinerary day by day (times are local where each thing happens; 'stop 3' and 'stop 3 → 4' are the numbers Dave sees on the map and the itinerary, which shift when stops are added or moved), jobs before leaving and packing progress.",
      inputSchema: { id: z.string() },
    },
    async ({ id }) => {
      const trip = await store.getTrip(id);
      if (!trip) return fail("No trip with that id (list_trips).");
      const [items, packing, jobs, reviews, home] = await Promise.all([store.listItems(id), store.listPacking(id), ops.jobs(trip), store.listReviews(), store.home()]);
      const review = reviews.find((r) => r.trip.id === id)?.review;
      const nights = tripNights(trip);
      const out = [
        `# ${trip.title}`,
        `Status: ${trip.status}`,
        trip.destination ? `Destination: ${trip.destination}` : null,
        trip.startDate ? `Dates: ${formatUkDate(trip.startDate)}${trip.endDate ? ` to ${formatUkDate(trip.endDate)}` : ""}${nights != null ? ` (${nights} night${nights === 1 ? "" : "s"})` : ""}` : "Dates: not set",
        trip.travellers.length ? `Travellers: ${trip.travellers.join(", ")}` : null,
        trip.tags.length ? `Tags: ${trip.tags.join(", ")}` : null,
        trip.notes ? `Notes: ${trip.notes}` : null,
        home ? `Dave's home: ${home.place} (give it as the place "Home")` : null,
        "",
        "## Itinerary",
        itineraryText(trip, items, home),
        "",
        "## Jobs before leaving",
        jobs.length ? jobs.map((j) => `- ${j.done ? "[x]" : "[ ]"} ${j.text}${j.dueDate ? ` (due ${formatUkDate(j.dueDate)})` : ""} (id ${j.id})`).join("\n") : "None yet.",
        "",
        "## Packing",
        packing.length ? `${packing.filter((p) => p.packed).length} of ${packing.length} packed (packing_list for the items).` : "Empty.",
        ...(review ? ["", "## Dave's review of the trip", reviewText(review) || "(no answers yet)"] : []),
        ...(!review && trip.status !== "done" && reviews.length ? ["", `${reviews.length} past trip${reviews.length === 1 ? " has" : "s have"} a review: read trip_lessons (tripId ${id}) before planning the itinerary, packing or jobs.`] : []),
      ];
      return text(out.filter((l) => l !== null).join("\n"));
    },
  );

  server.registerTool(
    "trip_lessons",
    {
      description:
        "What past trips taught, from the questionnaire Dave fills in after each one: what was forgotten, packed and never used, or not organised in time, what to do again or skip, and what to change. Read it before building an itinerary, packing list or jobs, and use it.",
      inputSchema: {
        tripId: z.string().optional().describe("The trip being planned: past trips most like it (destination, tags, who went) come first"),
        limit: z.number().int().min(1).max(50).default(8).describe("How many trips to show in full"),
      },
    },
    async ({ tripId, limit }) => {
      const trip = tripId ? await store.getTrip(tripId) : null;
      if (tripId && !trip) return fail("No trip with that id (list_trips).");
      return text(lessonsText((await store.listReviews()).filter((r) => r.trip.id !== tripId), trip, limit));
    },
  );

  server.registerTool(
    "trip_chat_history",
    {
      description:
        "What was said in a trip's own chat (on its page in the app), oldest first: Dave's messages and the answers. For looking back at what he asked for or decided about the trip earlier.",
      inputSchema: { tripId: z.string(), limit: z.number().int().min(1).max(200).default(40).describe("How many of the latest messages") },
    },
    async ({ tripId, limit }) => {
      if (!deps.chatHistory) return fail("Trip chats aren't available here.");
      if (!(await store.getTrip(tripId))) return fail("No trip with that id (list_trips).");
      return text((await deps.chatHistory(tripId, limit)) ?? "This trip has no chat yet.");
    },
  );

  server.registerTool(
    "packing_list",
    { description: "A trip's packing list: each person's own by section, then what's shared, each line with its id (for tick_packing, update_packing_items and remove_packing_items) and its note, and what was taken off it and why.", inputSchema: { tripId: z.string(), unpackedOnly: z.boolean().default(false) } },
    async ({ tripId, unpackedOnly }) => {
      if (!(await store.getTrip(tripId))) return fail("No trip with that id (list_trips).");
      const off = keptOff(await store.listRemovedPacking(tripId));
      const gone = off.length ? `\n\nTaken off this list; leave them off unless Dave asks for them back:\n${off.map((i) => `- ${removedText(i)}`).join("\n")}` : "";
      const list = await store.listPacking(tripId);
      const odd = list.flatMap((i) => {
        const problem = i.packed ? null : lineProblem(i.text, !!i.traveller);
        return problem ? [`- ${packingName(i)} (id ${i.id}): ${problem}`] : [];
      });
      const fix = odd.length ? `\n\nThese don't look right. When you're working on this list, fix the ones that are wrong (rename the line to its first thing, then add the others):\n${odd.join("\n")}` : "";
      return text(packingText(list, { unpackedOnly }) + gone + fix);
    },
  );

  server.registerTool(
    "list_templates",
    { description: "The re-usable lists: packing templates (ticked off per trip) and tasks templates (jobs before a trip, with days before leaving).", inputSchema: {} },
    async () => {
      const all = await store.listTemplates();
      if (!all.length) return text("No templates yet. save_template makes one.");
      const out: string[] = [];
      for (const t of all) {
        out.push(`${t.name} (${t.kind}, ${t.items.length} item${t.items.length === 1 ? "" : "s"}, id ${t.id}):`);
        for (const i of t.items) {
          const rules = [
            i.section || null,
            i.perPerson ? "each person" : i.traveller ? `for ${i.traveller}` : null,
            i.perNight != null ? `${i.perNight} a night${i.maxQty ? `, max ${i.maxQty}` : ""}` : null,
            i.tags.length ? `only ${i.tags.join("/")}` : null,
            i.daysBefore != null ? `${i.daysBefore} days before` : null,
          ].filter(Boolean);
          out.push(`  - ${i.text}${rules.length ? ` (${rules.join("; ")})` : ""}${noteText(i.note)}`);
        }
      }
      return text(out.join("\n"));
    },
  );

  server.registerTool(
    "trip_map",
    {
      description:
        "Where a trip's itinerary is on the map: located places by day in order, with their stop numbers (one for each place it goes to, through the whole trip), straight-line distances between them, and the places not found yet (fix those by giving coordinates with update_trip_item).",
      inputSchema: { tripId: z.string() },
    },
    async ({ tripId }) => {
      const trip = await store.getTrip(tripId);
      if (!trip) return fail("No trip with that id (list_trips).");
      const [items, home] = await Promise.all([store.listItems(tripId), store.home()]);
      const pts = tripPoints(items, home);
      const stopOf = new Map(tripStops(pts).flatMap((s) => s.points.map((p) => [p, s.n] as const)));
      const out: string[] = [];
      let day: string | null | undefined;
      let prev: (typeof pts)[number] | null = null;
      for (const p of pts) {
        if (p.day !== day) {
          day = p.day;
          prev = null;
          out.push(`${day ?? "No date"}:`);
        }
        const it = p.item;
        const routed = p.end === "to" && it.routeState === "found" && it.routeKm != null;
        const km = routed
          ? ` (by ${it.kind === "train" ? "rail" : "road"}: ${it.routeKm!.toFixed(0)} km${it.routeMinutes != null ? `, about ${it.routeMinutes} min` : ""})`
          : prev
            ? ` (${distanceKm(prev, p).toFixed(1)} km from the last, straight line)`
            : "";
        out.push(`- ${p.time ? `${p.time} ` : ""}${p.end === "to" ? "arrive " : ""}${it.title}: ${p.home ? "home, " : ""}${p.label} [${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}]${km}${stopOf.has(p) ? ` · stop ${stopOf.get(p)}` : ""}`);
        prev = p;
      }
      const waiting = items.filter((i) => (i.place && !i.placeGeo) || (i.toPlace && !i.toGeo));
      const missing = items.flatMap((i) => [i.placeGeo === "missing" ? `${i.title}: "${i.place}"` : null, i.toGeo === "missing" ? `${i.title}: "${i.toPlace}"` : null]).filter(Boolean);
      if (waiting.length) out.push(`Still being looked up: ${waiting.map((i) => i.title).join(", ")}.`);
      if (missing.length) out.push(`Not found on the map (give a fuller address, or coordinates): ${missing.join("; ")} (ids: ${items.filter((i) => i.placeGeo === "missing" || i.toGeo === "missing").map((i) => i.id).join(", ")}).`);
      return text(out.join("\n") || "Nothing on this trip has a place yet.");
    },
  );

  server.registerTool(
    "find_place",
    {
      description: "Look a place up on OpenStreetMap: its full name and coordinates. Results are cached; lookups are slow (one a second), so don't loop over many.",
      inputSchema: { query: z.string().trim().min(2).max(300).describe('An address, a venue with its town ("Rossio station, Lisbon"), or an airport code') },
    },
    async ({ query }) => {
      if (!deps.geocoder) return fail("Place lookups are off on this server.");
      try {
        const hit = await deps.geocoder.lookup(query);
        return text(hit ? `${hit.name} [${hit.lat.toFixed(5)}, ${hit.lng.toFixed(5)}]` : `Nothing found for "${query}".`);
      } catch (err) {
        return fail((err as Error).message);
      }
    },
  );

  server.registerTool(
    "list_documents",
    {
      description:
        "Travel documents on file (passports, licences, insurance, GHIC, visas…): whose, expiry, issuer and the last 4 of the number. The scans are on Google Drive and aren't shown here.",
      inputSchema: { holder: z.string().optional().describe("Only this person's") },
    },
    async ({ holder }) => {
      if (!deps.documents) return fail("Documents aren't set up on this server.");
      const all = (await deps.documents.list()).filter((d) => !holder || d.holder.toLowerCase() === holder.trim().toLowerCase());
      if (!all.length) return text(holder ? `Nothing on file for ${holder}.` : "No documents on file yet (Travel → Documents).");
      return text(
        all
          .map((d) => `- ${d.holder}: ${d.label || DOCUMENT_LABELS[d.kind]}${d.issuer ? ` (${d.issuer})` : ""}${d.numberLast4 ? ` ending ${d.numberLast4}` : ""}, ${d.expires ? `expires ${d.expires}` : "no expiry date"}${d.file ? "" : ", no scan"} (id ${d.id})`)
          .join("\n"),
      );
    },
  );

  server.registerTool(
    "trip_documents",
    {
      description: "For a trip: whether everyone's documents are in order (passports valid long enough, licence for driving, GHIC, insurance), and the files kept for it (bookings, tickets).",
      inputSchema: { tripId: z.string() },
    },
    async ({ tripId }) => {
      if (!deps.documents) return fail("Documents aren't set up on this server.");
      const trip = await store.getTrip(tripId);
      if (!trip) return fail("No trip with that id (list_trips).");
      const [items, docs, files] = await Promise.all([store.listItems(tripId), deps.documents.list(), deps.documents.tripFiles(tripId)]);
      const checks = documentChecks(trip, items, docs);
      const mark = { bad: "✗", warn: "!", ok: "✓", info: "·" } as const;
      return text(
        [
          "Documents:",
          ...(checks.length ? checks.map((c) => `${mark[c.level]} ${c.text}`) : ["· Nothing to check (no travel abroad or driving on this trip)."]),
          "",
          "Files kept for this trip:",
          ...(files.length ? files.map((f) => `- ${f.name}`) : ["- none yet"]),
          "Rules differ by country: for anything marked !, check the destination's official entry requirements.",
        ].join("\n"),
      );
    },
  );

  // Each trip's Google Drive folder. Writes here go straight to Dave's own folder (nothing is sent
  // to anyone), so they are made directly, as brain notes are, even after reading outside input.
  const folderTool = async (tripId: string, then: (trip: NonNullable<Awaited<ReturnType<typeof store.getTrip>>>, f: TripFolders) => Promise<string>) => {
    if (!deps.folders) return fail("Trip folders on Google Drive aren't set up on this server.");
    const trip = await store.getTrip(tripId);
    if (!trip) return fail("No trip with that id (list_trips).");
    try {
      return text(await then(trip, deps.folders));
    } catch (err) {
      return fail((err as Error).message);
    }
  };

  server.registerTool(
    "trip_folder",
    {
      description:
        "A trip's own Google Drive folder: its link, the trip summary document in it (kept up to date from the trip by itself) and the files kept there. Makes the folder if it doesn't exist yet.",
      inputSchema: { tripId: z.string() },
    },
    async ({ tripId }) =>
      folderTool(tripId, async (trip, f) => {
        const synced = await f.sync(trip, { create: true });
        const files = await deps.documents!.tripFiles(trip.id);
        return [
          `Folder: ${synced.folderLink ?? "(no link)"}`,
          `Trip summary (rewritten from the trip whenever it changes): ${synced.summaryLink ?? "(none)"}`,
          "Files:",
          ...(files.length ? files.map((x) => `- ${x.name} [${x.kind}]${x.webLink ? ` ${x.webLink}` : ""} (id ${x.id})`) : ["- none yet"]),
        ].join("\n");
      }),
  );

  server.registerTool(
    "link_trip_folder",
    {
      description:
        "Use a Google Drive folder Dave already has as the trip's folder, from its link (a folder a friend shared with the trip's bookings, say): the trip summary and saved copies go there from then on. Any connected Google account that can see it is used. The folder is never renamed.",
      inputSchema: { tripId: z.string(), folder: z.string().describe("A Drive folder link or id") },
    },
    async ({ tripId, folder }) =>
      folderTool(tripId, async (trip) => {
        const r = await deps.documents!.linkTripFolder(trip, folder);
        deps.folders?.schedule();
        return r.writable
          ? `The trip now uses "${r.name}" (${r.link ?? "no link"}). Its summary will appear there shortly.`
          : `The trip now uses "${r.name}", but its Google account can only view it, so nothing will be written there. Tell Dave: it needs edit access to that folder.`;
      }),
  );

  server.registerTool(
    "save_to_trip_folder",
    {
      description:
        "Put a copy of a Google Drive file (a link or id: a booking confirmation in a folder someone shared, say) in the trip's Drive folder, so everything for the trip is in one place. Copies, never moves.",
      inputSchema: { tripId: z.string(), file: z.string().describe("A Drive file link or id"), name: z.string().max(200).optional().describe("Name for the copy; default the original's") },
    },
    async ({ tripId, file, name }) =>
      folderTool(tripId, async (trip, f) => {
        const saved = await f.saveCopy(trip, file, name ?? null, caller.createdBy);
        return `Saved "${saved.name}" in the trip's folder${saved.webLink ? `: ${saved.webLink}` : ""}.`;
      }),
  );

  server.registerTool(
    "write_trip_note",
    {
      description:
        "Write a note as a Google Doc in the trip's Drive folder (headings with #, lists with -, **bold**, [links](https://…)). Writing a note with the same title again replaces it, so use it for documents you keep up to date: plan options, a day-by-day guide, restaurant ideas. The trip summary is already kept by itself.",
      inputSchema: { tripId: z.string(), title: z.string().trim().min(1).max(120), text: z.string().max(50_000) },
    },
    async ({ tripId, title, text: body }) =>
      folderTool(tripId, async (trip, f) => {
        const note = await f.writeNote(trip, title, body, caller.createdBy);
        return `Wrote "${note.name}" in the trip's folder${note.webLink ? `: ${note.webLink}` : ""}.`;
      }),
  );

  // --- Writes ---

  server.registerTool(
    "create_trip",
    { description: TRAVEL_ACTIONS["travel.trip.create"].description.split(" payload")[0]!, inputSchema: TRAVEL_ACTIONS["travel.trip.create"].schema.shape },
    async (p) => write("travel.trip.create", p, `New trip: ${p.title}`),
  );
  server.registerTool(
    "update_trip",
    { description: "Change a trip's title, dates, travellers, tags, status or notes. Mark it done once home.", inputSchema: TRAVEL_ACTIONS["travel.trip.update"].schema.shape },
    async (p) => write("travel.trip.update", p, `Update trip ${p.title ?? ""}`.trim()),
  );
  server.registerTool(
    "add_trip_items",
    {
      description:
        "Add to a trip's itinerary: flights, trains, stays, activities, meals, notes: what happens on the trip, drawn on its map. Not for things Dave has to do (check or buy tickets, book, renew, confirm): those are jobs, add_trip_jobs. Give times as local where each thing happens, with its zone (a flight: start in the departure zone, end in the arrival zone). Use status idea for suggestions Dave hasn't agreed to (a draft).",
      inputSchema: TRAVEL_ACTIONS["travel.items.add"].schema.shape,
    },
    async (p) => write("travel.items.add", p, `Add ${p.items.length} itinerary item${p.items.length === 1 ? "" : "s"}: ${p.items.map((i) => i.title).join(", ").slice(0, 200)}`),
  );
  server.registerTool(
    "update_trip_item",
    { description: "Change an itinerary item (a new time, a booking reference, idea → booked…).", inputSchema: TRAVEL_ACTIONS["travel.item.update"].schema.shape },
    async (p) => write("travel.item.update", p, `Update itinerary item ${p.title ?? p.id}`),
  );
  server.registerTool(
    "remove_trip_item",
    { description: "Remove an itinerary item.", inputSchema: TRAVEL_ACTIONS["travel.item.remove"].schema.shape },
    async (p) => write("travel.item.remove", p, "Remove an itinerary item"),
  );
  server.registerTool(
    "save_template",
    {
      description:
        "Create a re-usable list (packing or tasks), or add items to an existing one by name. Packing items can be per person or for one person (traveller, the dog too), per night (with a cap) and only for some trip tags; tasks items have daysBefore. An item already on it (same text, and same section if you give one) is changed: only the rules and note given.",
      inputSchema: TRAVEL_ACTIONS["travel.template.save"].schema.shape,
    },
    async (p) => write("travel.template.save", p, `Template ${p.name}: add ${p.items?.length ?? 0} item(s)`),
  );
  server.registerTool(
    "apply_templates",
    {
      description: "Put templates onto a trip: packing templates onto its packing list (sized for its nights, travellers and tags, but with no spares: check the numbers after), tasks templates onto its jobs with due dates. Safe to repeat.",
      inputSchema: TRAVEL_ACTIONS["travel.templates.apply"].schema.shape,
    },
    async (p) => write("travel.templates.apply", p, `Apply ${p.templates.join(", ")} to a trip`),
  );
  server.registerTool(
    "add_packing_items",
    {
      description:
        "Add items to a trip's packing list (not to a template). Each line is one actual thing with the number to take (Toothbrush and Toothpaste are two lines), on the list of whoever it belongs to: clothes, coats, gloves, hats and toothbrushes are never shared. Do the sums for the trip's nights and days first and put the total in qty, for each person who needs it. Never a rate (\"1 per day\") or a comment in the text: past trips' lessons go in note, things to do (lock up the house) are add_trip_jobs. Lines that break this are refused. Something Dave took off this list is left off, unless he asks for it back (putBack).",
      inputSchema: TRAVEL_ACTIONS["travel.packing.add"].schema.shape,
    },
    async (p) => write("travel.packing.add", p, `Pack: ${p.items.map((i) => i.text).join(", ").slice(0, 200)}`),
  );
  server.registerTool(
    "tick_packing",
    { description: "Mark packing items packed (or not, with packed: false).", inputSchema: TRAVEL_ACTIONS["travel.packing.tick"].schema.shape },
    async (p) => write("travel.packing.tick", p, `Tick ${p.ids.length} packing item(s)`),
  );
  server.registerTool(
    "update_packing_items",
    {
      description:
        "Change items already on a trip's packing list, by id: the number to take, the wording, whose it is, its section or its note. Ticks stay as they are. Use it to put right a number, or a line that isn't just the thing itself.",
      inputSchema: TRAVEL_ACTIONS["travel.packing.update"].schema.shape,
    },
    async (p) => {
      const list = await store.listPacking(p.tripId);
      const names = p.items.flatMap(({ id, ...patch }) => list.filter((i) => i.id === id).map((i) => packingName({ ...i, ...patch })));
      return write("travel.packing.update", p, `Change on the packing list: ${names.join(", ").slice(0, 200) || `${p.items.length} item(s)`}`);
    },
  );
  server.registerTool(
    "remove_packing_items",
    {
      description:
        "Take items off a trip's packing list, by id (packing_list has them): duplicates, things that don't suit the trip, or whatever Dave asks to remove. When Dave asks, always give the reason (this_trip if he didn't say): it stays off this list, and any reason but this_trip is added to that person's packing rules in the brain for you. Your own tidying needs none. Too many of a thing: lower its number with update_packing_items. To say something is in the bag, use tick_packing. The templates stay as they are.",
      inputSchema: TRAVEL_ACTIONS["travel.packing.remove"].schema.shape,
    },
    async (p) => {
      // By name, so Dave can see what he is approving when it waits for him.
      const names = (await store.listPacking(p.tripId)).filter((i) => p.ids.includes(i.id)).map(packingName);
      return write("travel.packing.remove", p, `Take off the packing list: ${names.join(", ").slice(0, 200) || `${p.ids.length} item(s)`}`);
    },
  );
  server.registerTool(
    "add_trip_jobs",
    {
      description: "Add jobs to do before a trip (book parking, order currency, check in online). They go on the trip's section of the personal to-do list, so pa tools can set reminders on them.",
      inputSchema: TRAVEL_ACTIONS["travel.jobs.add"].schema.shape,
    },
    async (p) => write("travel.jobs.add", p, `Trip jobs: ${p.items.map((i) => i.text).join(", ").slice(0, 200)}`),
  );

  server.registerTool(
    "save_trip_review",
    {
      description:
        "Save what Dave says about a trip once it has happened (what went well, what they forgot to pack or organise, what to do again or skip) in its questionnaire. Only the answers given change, but a list replaces the one there: read get_trip first and send the whole list. Record only what Dave said, never your own guesses.",
      inputSchema: TRAVEL_ACTIONS["travel.review.save"].schema.shape,
    },
    async (p) => write("travel.review.save", p, "Save a trip's review"),
  );

  return server;
}
