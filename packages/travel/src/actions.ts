import { z } from "zod";
import { type CreatedBy, type RemovedItem, ITEM_KINDS, ITEM_STATUSES, itemLine, keptOff, lineProblem, packingName, reasonText, REMOVE_REASONS, sameThing, tagOwner, TEMPLATE_KINDS, TRIP_STATUSES, tripLine } from "./model";
import type { TravelOps } from "./ops";
import { ReviewFields, reviewText } from "./review";
import { TravelInputError } from "./store";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD");
const opt = <T extends z.ZodTypeAny>(t: T) => t.nullable().optional();

export const TripFields = z.object({
  title: z.string().trim().min(1).max(120),
  status: z.enum(TRIP_STATUSES).optional().describe("idea | planning (default) | booked | travelling | done"),
  destination: opt(z.string().max(200)),
  startDate: opt(date).describe("Day of leaving, YYYY-MM-DD"),
  endDate: opt(date).describe("Day of coming home, YYYY-MM-DD"),
  travellers: z.array(z.string().max(60)).max(20).optional().describe('Who is going, by first name, e.g. ["Dave", "Noah"]'),
  tags: z.array(z.string().max(30)).max(20).optional().describe("Kind of trip: beach, city, skiing, camping, abroad, driving, flying, kids…; templates' items can depend on them"),
  notes: z.string().max(5000).optional(),
});
export const TripUpdate = TripFields.partial().extend({ id: z.string() });

export const ItemFields = z.object({
  kind: z.enum(ITEM_KINDS),
  title: z.string().trim().min(1).max(200).describe('e.g. "TP1331 Bristol to Lisbon", "Hotel Avenida", "Sintra day trip"'),
  start: opt(z.string()).describe("YYYY-MM-DDTHH:MM in the local time where it starts, or YYYY-MM-DD for a day with no time"),
  startTz: opt(z.string()).describe('Zone where it starts, e.g. "Europe/London". Default: endTz, else UK'),
  end: opt(z.string()).describe("YYYY-MM-DDTHH:MM local to endTz (a flight's landing, a stay's check-out), or YYYY-MM-DD"),
  endTz: opt(z.string()).describe('Zone where it ends, e.g. "Europe/Lisbon". Default: startTz'),
  place: opt(z.string().max(300)).describe("Where it is, or where it leaves from"),
  toPlace: opt(z.string().max(300)).describe("Where it arrives (travel items)"),
  placeLat: opt(z.number().min(-90).max(90)).describe("Latitude of place, if you know it; otherwise it is looked up from the text"),
  placeLng: opt(z.number().min(-180).max(180)),
  toLat: opt(z.number().min(-90).max(90)).describe("Latitude of toPlace, if you know it"),
  toLng: opt(z.number().min(-180).max(180)),
  bookingRef: opt(z.string().max(100)),
  provider: opt(z.string().max(100)),
  cost: opt(z.number()),
  currency: opt(z.string().max(3)).describe("GBP, EUR…"),
  status: z.enum(ITEM_STATUSES).optional().describe("idea | planned (default) | booked"),
  notes: z.string().max(5000).optional(),
});
export const ItemsAdd = z.object({ tripId: z.string(), items: z.array(ItemFields).min(1).max(50) });
export const ItemUpdate = ItemFields.partial().extend({ id: z.string() });
export const ById = z.object({ id: z.string() });

/** What a line on a list may be: the thing itself. Everything else about it has a field of its own. */
const THING = "The thing itself and nothing else, a few words: Socks, Muslins, Phone charger. One thing a line: Toothbrush and Toothpaste are two. No brackets, reasons, rates, names of people, 'and', 'or', '/' or 'if needed'";
const AS_IS = "Only for a line that was refused and is right as it is, such as one thing with 'and' in its name";
const NOTE = "What past trips taught about it, shown when Dave points at the item: one a line, starting with the trip (\"Dublin 2026: didn't pack enough\"). Replaces the note there. Only what a review or Dave said; empty for most things";
const SECTION = "The kind of thing: Clothes, Toiletries, Tech, Documents… Never a person's name, which goes in traveller";

export const TemplateItemFields = z.object({
  text: z.string().trim().min(1).max(200).describe(`packing templates: ${THING}. tasks templates: the job`),
  section: z.string().max(60).optional().describe(SECTION),
  perPerson: z.boolean().optional().describe("One for each traveller"),
  traveller: opt(z.string().max(60)).describe("One person's (or the dog's), by first name: goes on a trip's list only when they're going. Not with perPerson"),
  perNight: opt(z.number().positive().max(20)).describe("Quantity per night away, e.g. 1 for socks"),
  maxQty: opt(z.number().int().min(1).max(99)).describe("Cap for perNight"),
  tags: z.array(z.string().max(30)).max(10).optional().describe("Only for trips with one of these tags; none: every trip"),
  daysBefore: opt(z.number().int().min(0).max(365)).describe("tasks templates: due this many days before leaving"),
  note: z.string().max(1000).optional().describe(NOTE),
});
/** As an agent writes them: checked to be one thing each (lineProblem) unless it says that one is. */
const asIs = { asIs: z.boolean().optional().describe(AS_IS) };
export const TemplateSave = z.object({
  name: z.string().trim().min(1).max(60),
  kind: z.enum(TEMPLATE_KINDS).optional().describe("packing (default for a new template) | tasks"),
  items: z.array(TemplateItemFields.extend(asIs)).max(200).default([]),
});
export const TemplatesApply = z.object({ tripId: z.string(), templates: z.array(z.string()).min(1).max(10).describe("Template names or ids") });
export const PackingFields = z.object({
  text: z.string().trim().min(1).max(200).describe(THING),
  section: z.string().max(60).optional().describe(SECTION),
  traveller: opt(z.string().max(60)).describe("Whose it is, by first name (the dog too): it goes on their own list. Clothes, coats, hats, gloves, toothbrushes, deodorant: always somebody's, a line each. None only for something really shared, like toothpaste"),
  qty: opt(z.number().int().min(1).max(999)).describe("How many to take for the whole trip, worked out from its nights and days, spares included; none for just one"),
  note: z.string().max(1000).optional().describe(NOTE),
});
export const PackingAdd = z.object({
  tripId: z.string(),
  items: z.array(PackingFields.extend(asIs)).min(1).max(100),
  putBack: z.boolean().optional().describe("Only when Dave asks for something back that was taken off this trip's list; without it, those are left off"),
});
export const PackingTick = z.object({ tripId: z.string(), ids: z.array(z.string()).min(1).max(200), packed: z.boolean().default(true) });
export const PackingUpdate = z.object({
  tripId: z.string(),
  items: z.array(PackingFields.partial().extend({ id: z.string(), ...asIs })).min(1).max(200).describe("Each item's id (packing_list has them) with only the fields to change"),
});
/** Why something is taken off, by Dave with its cross or by an agent he told. */
export const RemoveWhy = z.object({
  reason: z.enum(REMOVE_REASONS).describe("this_trip: not wanted this time; never: never pack it; other: in words"),
  words: z.string().trim().max(300).optional().describe("For other: why, as Dave said it"),
});
export const PackingRemove = RemoveWhy.partial().extend({
  tripId: z.string(),
  ids: z.array(z.string()).min(1).max(200),
});
export const JobsAdd = z.object({ tripId: z.string(), items: z.array(z.object({ text: z.string().trim().min(1).max(500), due: opt(date) })).min(1).max(50) });

export const ReviewSave = ReviewFields.extend({ tripId: z.string() });

interface TravelAction<S extends z.ZodTypeAny> {
  description: string;
  schema: S;
  /** What to put right first, when it's refused: also before it waits for Dave as a proposal. */
  check?(ops: TravelOps, p: z.infer<S>): Promise<string | null>;
  run(ops: TravelOps, p: z.infer<S>, createdBy: CreatedBy): Promise<string>;
}
const action = <S extends z.ZodTypeAny>(a: TravelAction<S>) => a;

/** "Wool hat (Dave): never pack it". */
export const removedText = (i: RemovedItem) => `${packingName(i)}${reasonText(i) ? `: ${reasonText(i)}` : ""}`;

/** Refuses packing lines that aren't one actual thing on the right person's list, saying what to do with each. */
function refuse(lines: { text: string; owned: boolean; asIs?: boolean }[]): string | null {
  const wrong = lines.flatMap(({ text, owned, asIs }) => {
    const problem = asIs ? null : lineProblem(text, owned);
    return problem ? [`- "${text}": ${problem}`] : [];
  });
  return wrong.length ? `Nothing was saved. Put these right and send them all again:\n${wrong.join("\n")}` : null;
}

const must = <T>(v: T | null, what: string): T => {
  if (v == null) throw new TravelInputError(`no ${what} with that id`);
  return v;
};

/** Every travel write, by action type: run directly for Dave and trusted tasks, or as an approved proposal. */
export const TRAVEL_ACTIONS = {
  "travel.trip.create": action({
    description: "Create a trip. payload: { title, status?, destination?, startDate?, endDate?, travellers?, tags?, notes? }",
    schema: TripFields,
    run: async (ops, p, by) => `Created ${tripLine(await ops.store.createTrip(p, by)).slice(2)}`,
  }),
  "travel.trip.update": action({
    description: "Change a trip. payload: { id, title?, status?, destination?, startDate?, endDate?, travellers?, tags?, notes? }",
    schema: TripUpdate,
    run: async (ops, { id, ...patch }) => `Updated ${tripLine(must(await ops.updateTrip(id, patch), "trip")).slice(2)}`,
  }),
  "travel.items.add": action({
    description:
      "Add itinerary items (flights, stays, activities…) to a trip. payload: { tripId, items: [{ kind, title, start?, startTz?, end?, endTz?, place?, toPlace?, bookingRef?, provider?, cost?, currency?, status?, notes? }] }",
    schema: ItemsAdd,
    run: async (ops, p, by) => {
      const added = await ops.store.addItems(p.tripId, p.items, by);
      ops.locate(p.tripId);
      return `Added to the itinerary:\n${added.map((i) => itemLine(i)).join("\n")}`;
    },
  }),
  "travel.item.update": action({
    description: "Change an itinerary item. payload: { id, …any item field }",
    schema: ItemUpdate,
    run: async (ops, { id, ...patch }) => {
      const item = must(await ops.store.updateItem(id, patch), "itinerary item");
      ops.locate(item.tripId);
      return `Updated ${itemLine(item).slice(2)}`;
    },
  }),
  "travel.item.remove": action({
    description: "Remove an itinerary item. payload: { id }",
    schema: ById,
    run: async (ops, { id }) => {
      const item = must(await ops.store.getItem(id), "itinerary item");
      await ops.store.deleteItem(id);
      return `Removed ${item.title} from the itinerary.`;
    },
  }),
  "travel.template.save": action({
    description:
      "Create a re-usable list template, or add and change items on one. payload: { name, kind? (packing | tasks), items: [{ text, section?, perPerson?, traveller?, perNight?, maxQty?, tags?, daysBefore?, note? }] }",
    schema: TemplateSave,
    check: async (ops, p) => {
      const t = await ops.store.findTemplate(p.name);
      if ((t?.kind ?? p.kind ?? "packing") !== "packing") return null;
      const names = await ops.store.travellerNames();
      // A line it already has can still be given a rule or a note.
      const known = new Set(t?.items.map((i) => i.text.trim().toLowerCase()));
      return refuse(
        p.items
          .filter((i) => !known.has(i.text.toLowerCase()))
          .map((i) => ({ ...(i.perPerson ? i : tagOwner(i, names)), asIs: i.asIs }))
          .map((i) => ({ text: i.text, owned: !!(i.perPerson || i.traveller), asIs: i.asIs })),
      );
    },
    run: async (ops, p) => {
      let t = await ops.store.findTemplate(p.name);
      const made = !t;
      if (!t) t = await ops.store.createTemplate(p.name, p.kind ?? "packing");
      else if (p.kind && p.kind !== t.kind) throw new TravelInputError(`${t.name} is a ${t.kind} template`);
      // An item already on it gets the rules and note given; the rest of it stays. It's the same one if its
      // text and section match, or its text alone when no section was given and only one item has that text.
      // Two people's are different things; one that was nobody's becomes theirs.
      const { items } = t;
      const names = t.kind === "packing" ? await ops.store.travellerNames() : [];
      const lower = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
      const existing = (item: { text: string; section?: string; traveller?: string | null }) => {
        const named = items.filter((i) => lower(i.text) === lower(item.text));
        const theirs = item.traveller === undefined ? named : named.filter((i) => lower(i.traveller) === lower(item.traveller));
        const from = theirs.length ? theirs : named.filter((i) => !i.traveller && !i.perPerson);
        if (!item.section && from.length === 1) return from[0];
        return from.find((i) => lower(i.section) === lower(item.section));
      };
      const fresh: typeof p.items = [];
      let changed = 0;
      let same = 0;
      for (const { asIs: _asIs, ...given } of p.items) {
        const item = given.perPerson ? given : tagOwner(given, names);
        const old = existing(item);
        const { text: _text, section: _section, ...rules } = item;
        if (!old) fresh.push(item);
        else if (Object.entries(rules).some(([k, v]) => v !== undefined && JSON.stringify(v) !== JSON.stringify(old[k as keyof typeof rules]))) {
          await ops.store.updateTemplateItem(old.id, rules);
          changed++;
        } else same++;
      }
      const added = await ops.store.addTemplateItems(t.id, fresh);
      return `${made ? "Created" : "Updated"} the ${t.kind} template ${t.name}: ${added.length} item${added.length === 1 ? "" : "s"} added${changed ? `, ${changed} changed` : ""}${same ? `, ${same} already on it` : ""}.`;
    },
  }),
  "travel.templates.apply": action({
    description: "Apply templates to a trip: packing ones onto its packing list, tasks ones onto its to-do section with due dates. payload: { tripId, templates: [names] }",
    schema: TemplatesApply,
    run: async (ops, p, by) => {
      const r = await ops.applyTemplates(p.tripId, p.templates, by);
      return `Applied ${r.applied.join(", ")}: ${r.packing.length} packing item${r.packing.length === 1 ? "" : "s"} and ${r.jobs.length} job${r.jobs.length === 1 ? "" : "s"} added (anything already there was skipped).`;
    },
  }),
  "travel.packing.add": action({
    description: "Add items to a trip's packing list. payload: { tripId, items: [{ text, section?, traveller?, qty?, note? }], putBack? }",
    schema: PackingAdd,
    check: async (ops, p) => {
      const names = (await ops.store.getTrip(p.tripId))?.travellers ?? [];
      return refuse(p.items.map((i) => tagOwner(i, names)).map((i) => ({ text: i.text, owned: !!i.traveller, asIs: i.asIs })));
    },
    run: async (ops, p) => {
      const trip = must(await ops.store.getTrip(p.tripId), "trip");
      const off = p.putBack ? [] : keptOff(await ops.store.listRemovedPacking(p.tripId));
      const left = new Set<RemovedItem>();
      const items = p.items.filter((i) => {
        const gone = off.find((x) => sameThing(x, tagOwner(i, trip.travellers)));
        if (gone) left.add(gone);
        return !gone;
      });
      const added = await ops.store.addPacking(p.tripId, items);
      const kept = left.size ? ` Left off, because they were taken off this list: ${[...left].map(removedText).join("; ")}. If Dave asks for one back, add it with putBack.` : "";
      return `Added ${added.length} item${added.length === 1 ? "" : "s"} to the packing list.${kept}`;
    },
  }),
  "travel.packing.tick": action({
    description: "Tick (or untick, packed: false) packing items. payload: { tripId, ids, packed? }",
    schema: PackingTick,
    run: async (ops, p) => `${await ops.store.setPacked(p.tripId, p.ids, p.packed)} item(s) marked ${p.packed ? "packed" : "not packed"}.`,
  }),
  "travel.packing.update": action({
    description: "Change items on a trip's packing list. payload: { tripId, items: [{ id, text?, section?, traveller?, qty?, note? }] }",
    schema: PackingUpdate,
    check: async (ops, p) => {
      const trip = await ops.store.getTrip(p.tripId);
      const list = new Map((await ops.store.listPacking(p.tripId)).map((i) => [i.id, i]));
      // Only what it's called and whose it is: a number or a note can be put right on any line.
      const named = p.items.filter((i) => i.text !== undefined || i.traveller !== undefined);
      return refuse(
        named.flatMap(({ id, asIs, text, section, traveller }) => {
          const now = list.get(id);
          if (!now) return [];
          const next = tagOwner({ text: text ?? now.text, section: section ?? now.section, traveller: traveller === undefined ? now.traveller : traveller }, trip?.travellers ?? []);
          return [{ text: next.text, owned: !!next.traveller, asIs }];
        }),
      );
    },
    run: async (ops, p) => {
      const list = new Set((await ops.store.listPacking(p.tripId)).map((i) => i.id));
      const missing = p.items.filter((i) => !list.has(i.id));
      if (missing.length) throw new TravelInputError(`nothing changed: not on this trip's packing list (packing_list has the ids): ${missing.map((i) => i.id).join(", ")}`);
      const changed = [];
      for (const { id, asIs: _asIs, ...patch } of p.items) changed.push(must(await ops.store.updatePacking(id, patch), "packing item"));
      return `Changed ${changed.length} item${changed.length === 1 ? "" : "s"} on the packing list: ${changed.map(packingName).join(", ")}.`;
    },
  }),
  "travel.packing.remove": action({
    description: "Take items off a trip's packing list. payload: { tripId, ids, reason? (this_trip | never | other), words? }",
    schema: PackingRemove,
    run: async (ops, p, by) => {
      const removed = await ops.removePacking(p.tripId, p.ids, by, { reason: p.reason ?? (p.words ? "other" : null), words: p.words });
      if (!removed.length) throw new TravelInputError("none of those ids are on this trip's packing list (packing_list has them)");
      const missing = new Set(p.ids).size - removed.length;
      return `Removed ${removed.length} item${removed.length === 1 ? "" : "s"} from the packing list: ${removed.map(packingName).join(", ")}.${missing ? ` ${missing} of the ids weren't on it.` : ""}`;
    },
  }),
  "travel.jobs.add": action({
    description: "Add jobs to do before a trip (onto its section of the personal to-do list). payload: { tripId, items: [{ text, due? (YYYY-MM-DD) }] }",
    schema: JobsAdd,
    run: async (ops, p, by) => {
      const trip = must(await ops.store.getTrip(p.tripId), "trip");
      const added = await ops.addJobs(trip, p.items, by);
      return `Added ${added.length} job${added.length === 1 ? "" : "s"} to ${added[0]?.listName ?? "the trip's to-do section"}.`;
    },
  }),
  "travel.review.save": action({
    description:
      "Save answers to a trip's questionnaire (what went well, what was forgotten). Only the answers given change; a list replaces the one there. payload: { tripId, rating?, wentWell?, wentBadly?, forgotToPack?, notUsed?, forgotToOrganise?, pace? (too-busy | right | too-quiet), items?: [{ itemId, verdict (again | fine | skip), note? }], nextTime? }",
    schema: ReviewSave,
    run: async (ops, { tripId, ...answers }, by) => `Saved. The trip's review is now:\n\n${reviewText(await ops.saveReview(tripId, answers, by)) || "(no answers)"}`,
  }),
} as const;

export type TravelActionType = keyof typeof TRAVEL_ACTIONS;

function parse<T>(schema: z.ZodType<T>, payload: unknown): T {
  const r = schema.safeParse(payload);
  if (!r.success) throw new TravelInputError(`Invalid payload: ${r.error.issues.map((i) => `${i.path.join(".") || "payload"} ${i.message}`).join("; ")}`);
  return r.data;
}

/** Runs a travel action now and describes what it did. */
export async function runTravelAction(ops: TravelOps, type: TravelActionType, payload: unknown, createdBy: CreatedBy): Promise<string> {
  const wrong = await checkTravelAction(ops, type, payload);
  if (wrong) throw new TravelInputError(wrong);
  return executeTravelAction(ops, type, payload, createdBy);
}

/** What an agent has to put right before this is done, or waits for Dave; null when it's fine. */
export async function checkTravelAction(ops: TravelOps, type: TravelActionType, payload: unknown): Promise<string | null> {
  const a = TRAVEL_ACTIONS[type] as TravelAction<z.ZodTypeAny>;
  return (await a.check?.(ops, parse(a.schema, payload))) ?? null;
}

async function executeTravelAction(ops: TravelOps, type: TravelActionType, payload: unknown, createdBy: CreatedBy): Promise<string> {
  const a = TRAVEL_ACTIONS[type] as TravelAction<z.ZodTypeAny>;
  const done = await a.run(ops, parse(a.schema, payload), createdBy);
  ops.changed();
  return done;
}

/** Executors for the ActionService: travel writes that came as proposals (from a task started by outside input). */
export function createTravelExecutors(ops: TravelOps) {
  return Object.fromEntries(
    (Object.keys(TRAVEL_ACTIONS) as TravelActionType[]).map((type) => [
      type,
      {
        description: TRAVEL_ACTIONS[type].description,
        validate(payload: Record<string, unknown>) {
          parse(TRAVEL_ACTIONS[type].schema as z.ZodTypeAny, payload);
        },
        // Checked when it was proposed: what Dave has approved is done as it stands.
        execute: (payload: Record<string, unknown>) => executeTravelAction(ops, type, payload, "agent"),
      },
    ]),
  );
}
