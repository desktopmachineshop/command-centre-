import { randomUUID } from "node:crypto";
import { DEFAULT_TIMEZONE, isDate } from "@cc/pa";
import {
  type CreatedBy,
  expandPackingTemplate,
  isLocalDateTime,
  isTimeZone,
  ITEM_KINDS,
  ITEM_STATUSES,
  type ItemKind,
  type ItemStatus,
  type ListTemplate,
  localInstant,
  type PackingItem,
  type PackingLine,
  TEMPLATE_KINDS,
  type TemplateItem,
  type TemplateKind,
  type Trip,
  TRIP_STATUSES,
  type TripItem,
  type TripStatus,
  type TripSummary,
  keptOff,
  type RemovedItem,
  type RemoveReason,
  sameThing,
  tagOwner,
} from "./model";
import { NO_ANSWERS, type ReviewAnswers, type ReviewedTrip, type TripReview } from "./review";
import type { TravelHome } from "./stops";

/** What PgTravelStore needs from a pg Pool (or client): parameterised queries. */
export interface Queryable {
  query(text: string, params?: unknown[]): Promise<{ rows: any[]; rowCount?: number | null }>;
}

/** A mistake in what was asked for (a bad date, an unknown kind): the caller's to fix. */
export class TravelInputError extends Error {}

export interface TripInput {
  title?: string;
  status?: TripStatus;
  destination?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  travellers?: string[];
  tags?: string[];
  notes?: string;
}

export interface TripItemInput {
  kind?: ItemKind;
  title?: string;
  /** "YYYY-MM-DDTHH:MM" local to startTz, or a bare date (then it is `day`, with no time). */
  start?: string | null;
  /** Zone of the start, e.g. "Europe/Lisbon". Default: the end's zone, else the trip's home zone. */
  startTz?: string | null;
  end?: string | null;
  endTz?: string | null;
  place?: string | null;
  toPlace?: string | null;
  /** Coordinates of place / toPlace when known; otherwise they are looked up from the text. */
  placeLat?: number | null;
  placeLng?: number | null;
  toLat?: number | null;
  toLng?: number | null;
  bookingRef?: string | null;
  provider?: string | null;
  cost?: number | null;
  currency?: string | null;
  status?: ItemStatus;
  notes?: string;
}

export interface TemplateItemInput {
  text: string;
  section?: string;
  perPerson?: boolean;
  traveller?: string | null;
  perNight?: number | null;
  maxQty?: number | null;
  tags?: string[];
  daysBefore?: number | null;
  note?: string;
}

export interface PackingInput {
  text: string;
  section?: string;
  traveller?: string | null;
  qty?: number | null;
  note?: string;
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));
const date = (v: unknown) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const num = (v: unknown) => (v == null ? null : Number(v));
const clean = (s: string | null | undefined) => (s == null ? null : s.trim() || null);
const cleanList = (xs: string[] | undefined) => [...new Set((xs ?? []).map((x) => x.trim()).filter(Boolean))];

/** On one line; only "other" has words. */
const wordsOf = (why: { reason?: RemoveReason | null; words?: string }) => (why.reason === "other" ? (why.words ?? "").replace(/\s+/g, " ").trim() : "");

function tripOf(r: any): Trip {
  return {
    id: r.id,
    title: r.title,
    status: r.status,
    destination: r.destination,
    startDate: date(r.start_date),
    endDate: date(r.end_date),
    travellers: r.travellers ?? [],
    tags: r.tags ?? [],
    notes: r.notes,
    jobsListId: r.jobs_list_id,
    createdBy: r.created_by,
    createdAt: iso(r.created_at)!,
    updatedAt: iso(r.updated_at)!,
  };
}

function itemOf(r: any): TripItem {
  return {
    id: r.id,
    tripId: r.trip_id,
    kind: r.kind,
    title: r.title,
    startLocal: r.start_local,
    startTz: r.start_tz,
    startsAt: iso(r.starts_at),
    endLocal: r.end_local,
    endTz: r.end_tz,
    endsAt: iso(r.ends_at),
    day: date(r.day),
    place: r.place,
    toPlace: r.to_place,
    placeLat: r.place_lat ?? null,
    placeLng: r.place_lng ?? null,
    placeGeo: r.place_geo ?? null,
    toLat: r.to_lat ?? null,
    toLng: r.to_lng ?? null,
    toGeo: r.to_geo ?? null,
    route: r.route ?? null,
    routeKey: r.route_key ?? null,
    routeState: r.route_state ?? null,
    routeKm: r.route_km ?? null,
    routeMinutes: r.route_minutes ?? null,
    bookingRef: r.booking_ref,
    provider: r.provider,
    cost: num(r.cost),
    currency: r.currency,
    status: r.status,
    notes: r.notes,
    createdBy: r.created_by,
    createdAt: iso(r.created_at)!,
    updatedAt: iso(r.updated_at)!,
  };
}

function templateItemOf(r: any): TemplateItem {
  return {
    id: r.id,
    templateId: r.template_id,
    text: r.text,
    section: r.section,
    perPerson: r.per_person,
    traveller: r.traveller,
    perNight: num(r.per_night),
    maxQty: r.max_qty,
    tags: r.tags ?? [],
    daysBefore: r.days_before,
    note: r.note,
    position: r.position,
  };
}

function packingOf(r: any): PackingItem {
  return {
    id: r.id,
    tripId: r.trip_id,
    text: r.text,
    section: r.section,
    traveller: r.traveller,
    qty: r.qty,
    note: r.note,
    packed: r.packed,
    templateId: r.template_id,
    templateItemId: r.template_item_id,
    position: r.position,
  };
}

const removedOf = (r: any): RemovedItem => ({ ...packingOf(r), removedAt: iso(r.removed_at)!, removedBy: r.removed_by, reason: r.removed_reason, words: r.removed_words });

function reviewOf(r: any): TripReview {
  return { ...NO_ANSWERS, ...r.answers, tripId: r.trip_id, createdBy: r.created_by, createdAt: iso(r.created_at)!, updatedAt: iso(r.updated_at)! };
}

function checkTrip(t: TripInput) {
  if (t.title !== undefined && !t.title.trim()) throw new TravelInputError("a trip needs a title");
  if (t.status !== undefined && !TRIP_STATUSES.includes(t.status)) throw new TravelInputError(`status must be one of ${TRIP_STATUSES.join(", ")}`);
  for (const [k, v] of [["startDate", t.startDate], ["endDate", t.endDate]] as const) {
    if (v != null && !isDate(v)) throw new TravelInputError(`${k} must be YYYY-MM-DD, got "${v}"`);
  }
}

/** The columns for an item's when: local times with their zones and the instants, or a bare day. */
function whenColumns(input: TripItemInput, defaultTz: string) {
  const startTz = clean(input.startTz) ?? clean(input.endTz) ?? defaultTz;
  const endTz = clean(input.endTz) ?? startTz;
  for (const tz of [startTz, endTz]) if (!isTimeZone(tz)) throw new TravelInputError(`"${tz}" is not a time zone (use names like Europe/Lisbon)`);
  const start = clean(input.start);
  const end = clean(input.end);
  for (const v of [start, end]) {
    if (v != null && !isDate(v) && !isLocalDateTime(v)) throw new TravelInputError(`times must be YYYY-MM-DDTHH:MM (local time where it happens) or YYYY-MM-DD, got "${v}"`);
  }
  // A bare start date is a day with no time; a bare end date is the last day (a stay's check-out).
  const timed = start != null && isLocalDateTime(start);
  const endLocal = end == null ? null : isLocalDateTime(end) ? end : `${end}T00:00`;
  const startsAt = timed ? localInstant(start!, startTz) : null;
  const endsAt = endLocal ? localInstant(endLocal, endTz) : null;
  if (startsAt && endsAt && endsAt < startsAt) throw new TravelInputError("the end is before the start");
  return {
    start_local: timed ? start : null,
    start_tz: timed ? startTz : null,
    starts_at: startsAt,
    end_local: endLocal,
    end_tz: endLocal ? endTz : null,
    ends_at: endsAt,
    day: timed ? null : start,
  };
}

function checkItem(i: TripItemInput) {
  if (i.kind !== undefined && !ITEM_KINDS.includes(i.kind)) throw new TravelInputError(`kind must be one of ${ITEM_KINDS.join(", ")}`);
  if (i.status !== undefined && !ITEM_STATUSES.includes(i.status)) throw new TravelInputError(`status must be one of ${ITEM_STATUSES.join(", ")}`);
  if (i.title !== undefined && !i.title.trim()) throw new TravelInputError("an itinerary item needs a title");
  if (i.cost != null && !Number.isFinite(i.cost)) throw new TravelInputError("cost must be a number");
  for (const [lat, lng, what] of [[i.placeLat, i.placeLng, "place"], [i.toLat, i.toLng, "toPlace"]] as const) {
    if (lat === undefined && lng === undefined) continue;
    if ((lat == null) !== (lng == null)) throw new TravelInputError(`give both latitude and longitude for ${what}, or neither`);
    if (lat != null && !(Math.abs(lat) <= 90 && Math.abs(lng!) <= 180)) throw new TravelInputError(`${what}'s coordinates are out of range`);
  }
}

/** Columns for one end's coordinates: given ones are "set"; none means "look it up" (null). */
function geoColumns(lat: number | null | undefined, lng: number | null | undefined) {
  return lat != null && lng != null ? { lat, lng, geo: "set" } : { lat: null, lng: null, geo: null };
}

/** Trips, itineraries, packing lists and the re-usable templates, in Postgres. */
export class PgTravelStore {
  constructor(
    private readonly db: Queryable,
    /** The zone of times given without one: home. */
    readonly homeTimeZone: string = DEFAULT_TIMEZONE,
  ) {}

  // --- Trips ---

  /** Trips, soonest first (undated last); `done` trips only when asked. */
  async listTrips(opts: { includeDone?: boolean; status?: TripStatus } = {}): Promise<TripSummary[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (opts.status) where.push(`t.status = $${params.push(opts.status)}`);
    else if (!opts.includeDone) where.push(`t.status <> 'done'`);
    const { rows } = await this.db.query(
      `select t.*,
        (select count(*) from trip_items i where i.trip_id = t.id)::int as item_count,
        (select count(*) from trip_list_items p where p.trip_id = t.id and p.removed_at is null and p.packed)::int as packed,
        (select count(*) from trip_list_items p where p.trip_id = t.id and p.removed_at is null and not p.packed)::int as to_pack
       from trips t ${where.length ? `where ${where.join(" and ")}` : ""}
       order by t.start_date asc nulls last, t.created_at desc`,
      params,
    );
    return rows.map((r) => ({ ...tripOf(r), itemCount: r.item_count, packed: r.packed, toPack: r.to_pack }));
  }

  async getTrip(id: string): Promise<Trip | null> {
    if (!isUuid(id)) return null;
    const { rows } = await this.db.query(`select * from trips where id = $1`, [id]);
    return rows[0] ? tripOf(rows[0]) : null;
  }

  async createTrip(input: TripInput & { title: string }, createdBy: CreatedBy): Promise<Trip> {
    checkTrip(input);
    if (input.startDate && input.endDate && input.endDate < input.startDate) throw new TravelInputError("the trip ends before it starts");
    const { rows } = await this.db.query(
      `insert into trips (id, title, status, destination, start_date, end_date, travellers, tags, notes, created_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning *`,
      [
        randomUUID(),
        input.title.trim(),
        input.status ?? "planning",
        clean(input.destination),
        input.startDate ?? null,
        input.endDate ?? null,
        cleanList(input.travellers),
        cleanList(input.tags).map((t) => t.toLowerCase()),
        input.notes ?? "",
        createdBy,
      ],
    );
    return tripOf(rows[0]);
  }

  async updateTrip(id: string, patch: TripInput): Promise<Trip | null> {
    checkTrip(patch);
    const current = await this.getTrip(id);
    if (!current) return null;
    const startDate = patch.startDate !== undefined ? patch.startDate : current.startDate;
    const endDate = patch.endDate !== undefined ? patch.endDate : current.endDate;
    if (startDate && endDate && endDate < startDate) throw new TravelInputError("the trip ends before it starts");
    const cols: Record<string, unknown> = {};
    if (patch.title !== undefined) cols.title = patch.title.trim();
    if (patch.status !== undefined) cols.status = patch.status;
    if (patch.destination !== undefined) cols.destination = clean(patch.destination);
    if (patch.startDate !== undefined) cols.start_date = patch.startDate;
    if (patch.endDate !== undefined) cols.end_date = patch.endDate;
    if (patch.travellers !== undefined) cols.travellers = cleanList(patch.travellers);
    if (patch.tags !== undefined) cols.tags = cleanList(patch.tags).map((t) => t.toLowerCase());
    if (patch.notes !== undefined) cols.notes = patch.notes;
    return this.patchRow("trips", id, cols, tripOf);
  }

  /** Records the trip's section of the to-do list. */
  async setJobsList(id: string, listId: string | null): Promise<void> {
    await this.db.query(`update trips set jobs_list_id = $2 where id = $1`, [id, listId]);
  }

  /** The task the trip's chat is on, or null before its first message. */
  async tripChat(id: string): Promise<string | null> {
    if (!isUuid(id)) return null;
    const { rows } = await this.db.query(`select chat_task_id from trips where id = $1`, [id]);
    return (rows[0]?.chat_task_id as string | null | undefined) ?? null;
  }

  /** Puts the trip's chat on `taskId`, unless someone else did since it was `was` (two first messages at once). */
  async setTripChat(id: string, taskId: string | null, was: string | null): Promise<boolean> {
    const r = await this.db.query(`update trips set chat_task_id = $2 where id = $1 and chat_task_id is not distinct from $3`, [id, taskId, was]);
    return (r.rowCount ?? 0) > 0;
  }

  async deleteTrip(id: string): Promise<boolean> {
    if (!isUuid(id)) return false;
    return ((await this.db.query(`delete from trips where id = $1`, [id])).rowCount ?? 0) > 0;
  }

  // --- Reviews (the questionnaire after a trip) ---

  async getReview(tripId: string): Promise<TripReview | null> {
    if (!isUuid(tripId)) return null;
    const { rows } = await this.db.query(`select * from trip_reviews where trip_id = $1`, [tripId]);
    return rows[0] ? reviewOf(rows[0]) : null;
  }

  /** Saves the answers given, keeping the others. */
  async saveReview(tripId: string, answers: Partial<ReviewAnswers>, createdBy: CreatedBy): Promise<TripReview> {
    if (!(await this.getTrip(tripId))) throw new TravelInputError("no such trip");
    const { rows } = await this.db.query(
      `insert into trip_reviews (trip_id, answers, created_by) values ($1, $2::jsonb, $3)
       on conflict (trip_id) do update set answers = trip_reviews.answers || excluded.answers, updated_at = now() returning *`,
      [tripId, JSON.stringify(answers), createdBy],
    );
    return reviewOf(rows[0]);
  }

  /** Every reviewed trip, latest first. */
  async listReviews(): Promise<ReviewedTrip[]> {
    const { rows } = await this.db.query(
      `select t.*, to_jsonb(r) as review from trip_reviews r join trips t on t.id = r.trip_id order by t.start_date desc nulls last, r.created_at desc`,
    );
    return rows.map((r) => ({ trip: tripOf(r), review: reviewOf(r.review) }));
  }

  /** Trips that ended in the `days` before `today` and have no review yet, latest first. */
  async tripsToReview(today: string, days = 30): Promise<Trip[]> {
    const { rows } = await this.db.query(
      `select t.* from trips t
       where t.status <> 'idea' and coalesce(t.end_date, t.start_date) < $1::date and coalesce(t.end_date, t.start_date) >= $1::date - $2::int
         and not exists (select 1 from trip_reviews r where r.trip_id = t.id)
       order by coalesce(t.end_date, t.start_date) desc`,
      [today, days],
    );
    return rows.map(tripOf);
  }

  /** The brain note a trip's review is written to, once it has one. */
  async reviewNotePath(tripId: string): Promise<string | null> {
    const { rows } = await this.db.query(`select brain_path from trip_reviews where trip_id = $1`, [tripId]);
    return (rows[0]?.brain_path as string | null | undefined) ?? null;
  }

  async setReviewNotePath(tripId: string, path: string): Promise<void> {
    await this.db.query(`update trip_reviews set brain_path = $2 where trip_id = $1`, [tripId, path]);
  }

  // --- Itinerary ---

  async listItems(tripId: string): Promise<TripItem[]> {
    if (!isUuid(tripId)) return [];
    const { rows } = await this.db.query(`select * from trip_items where trip_id = $1 order by coalesce(starts_at, day::timestamptz) nulls last, title`, [tripId]);
    return rows.map(itemOf);
  }

  async getItem(id: string): Promise<TripItem | null> {
    if (!isUuid(id)) return null;
    const { rows } = await this.db.query(`select * from trip_items where id = $1`, [id]);
    return rows[0] ? itemOf(rows[0]) : null;
  }

  async addItems(tripId: string, inputs: (TripItemInput & { kind: ItemKind; title: string })[], createdBy: CreatedBy): Promise<TripItem[]> {
    if (!(await this.getTrip(tripId))) throw new TravelInputError("no such trip");
    // Check every item before writing any, so a bad one doesn't leave half a booking behind.
    const prepared = inputs.map((i) => {
      checkItem(i);
      return { i, when: whenColumns(i, this.homeTimeZone) };
    });
    const out: TripItem[] = [];
    for (const { i, when } of prepared) {
      const { rows } = await this.db.query(
        `insert into trip_items (id, trip_id, kind, title, start_local, start_tz, starts_at, end_local, end_tz, ends_at, day,
           place, to_place, booking_ref, provider, cost, currency, status, notes, created_by,
           place_lat, place_lng, place_geo, to_lat, to_lng, to_geo)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26) returning *`,
        [
          randomUUID(),
          tripId,
          i.kind,
          i.title.trim(),
          when.start_local,
          when.start_tz,
          when.starts_at,
          when.end_local,
          when.end_tz,
          when.ends_at,
          when.day,
          clean(i.place),
          clean(i.toPlace),
          clean(i.bookingRef),
          clean(i.provider),
          i.cost ?? null,
          clean(i.currency)?.toUpperCase() ?? null,
          i.status ?? "planned",
          i.notes ?? "",
          createdBy,
          ...Object.values(geoColumns(i.placeLat, i.placeLng)),
          ...Object.values(geoColumns(i.toLat, i.toLng)),
        ],
      );
      out.push(itemOf(rows[0]));
    }
    return out;
  }

  /** Changes an item; any of start, end and their zones re-works the times from what is now set. */
  async updateItem(id: string, patch: TripItemInput): Promise<TripItem | null> {
    checkItem(patch);
    const current = await this.getItem(id);
    if (!current) return null;
    const cols: Record<string, unknown> = {};
    if (["start", "startTz", "end", "endTz"].some((k) => k in patch && (patch as Record<string, unknown>)[k] !== undefined)) {
      const merged: TripItemInput = {
        start: patch.start !== undefined ? patch.start : (current.startLocal ?? current.day),
        startTz: patch.startTz !== undefined ? patch.startTz : current.startTz,
        end: patch.end !== undefined ? patch.end : current.endLocal,
        endTz: patch.endTz !== undefined ? patch.endTz : current.endTz,
      };
      Object.assign(cols, whenColumns(merged, this.homeTimeZone));
    }
    if (patch.kind !== undefined) cols.kind = patch.kind;
    if (patch.title !== undefined) cols.title = patch.title.trim();
    if (patch.place !== undefined) cols.place = clean(patch.place);
    if (patch.toPlace !== undefined) cols.to_place = clean(patch.toPlace);
    // New coordinates are kept; a changed place without them is looked up again.
    for (const [end, text, lat, lng, was] of [
      ["place", patch.place, patch.placeLat, patch.placeLng, current.place],
      ["to", patch.toPlace, patch.toLat, patch.toLng, current.toPlace],
    ] as const) {
      const changed = text !== undefined && clean(text) !== was;
      if (lat !== undefined || changed) {
        const g = geoColumns(lat, lng);
        cols[`${end}_lat`] = g.lat;
        cols[`${end}_lng`] = g.lng;
        cols[`${end}_geo`] = g.geo;
      }
    }
    if (patch.bookingRef !== undefined) cols.booking_ref = clean(patch.bookingRef);
    if (patch.provider !== undefined) cols.provider = clean(patch.provider);
    if (patch.cost !== undefined) cols.cost = patch.cost;
    if (patch.currency !== undefined) cols.currency = clean(patch.currency)?.toUpperCase() ?? null;
    if (patch.status !== undefined) cols.status = patch.status;
    if (patch.notes !== undefined) cols.notes = patch.notes;
    return this.patchRow("trip_items", id, cols, itemOf);
  }

  async deleteItem(id: string): Promise<boolean> {
    if (!isUuid(id)) return false;
    return ((await this.db.query(`delete from trip_items where id = $1`, [id])).rowCount ?? 0) > 0;
  }

  // --- Places (maps) ---

  /** Items with a place not looked up yet, oldest first. */
  async itemsToLocate(opts: { tripId?: string; limit?: number } = {}): Promise<TripItem[]> {
    const params: unknown[] = [opts.limit ?? 50];
    const trip = opts.tripId && isUuid(opts.tripId) ? `and trip_id = $${params.push(opts.tripId)}` : "";
    const { rows } = await this.db.query(
      `select * from trip_items where ((place is not null and place_geo is null) or (to_place is not null and to_geo is null)) ${trip}
       order by created_at limit $1`,
      params,
    );
    return rows.map(itemOf);
  }

  /** Records what a lookup found for one end of an item, if its text hasn't changed meanwhile. */
  async setLocated(id: string, end: "place" | "to", text: string, at: { lat: number; lng: number } | null): Promise<boolean> {
    const col = end === "place" ? "place" : "to_place";
    const { rowCount } = await this.db.query(
      `update trip_items set ${end}_lat = $3, ${end}_lng = $4, ${end}_geo = $5 where id = $1 and ${col} = $2 and ${end}_geo is null`,
      [id, text, at?.lat ?? null, at?.lng ?? null, at ? "found" : "missing"],
    );
    return (rowCount ?? 0) > 0;
  }

  /** Car, bus and train items with both ends located: the ones that can have a route (callers check routeKey). */
  async routable(opts: { tripId?: string; limit?: number } = {}): Promise<TripItem[]> {
    const params: unknown[] = [opts.limit ?? 200];
    const trip = opts.tripId && isUuid(opts.tripId) ? `and trip_id = $${params.push(opts.tripId)}` : "";
    const { rows } = await this.db.query(
      `select * from trip_items where kind in ('car', 'bus', 'train') and place_lat is not null and to_lat is not null ${trip}
       order by created_at limit $1`,
      params,
    );
    return rows.map(itemOf);
  }

  /** Records a route (or that there is none) for what `key` describes. */
  async setRoute(id: string, key: string, route: { line: [number, number][]; km: number; minutes: number | null; source: string } | null): Promise<void> {
    await this.db.query(
      `update trip_items set route = $3, route_key = $2, route_state = $4, route_km = $5, route_minutes = $6, route_source = $7 where id = $1`,
      [id, key, route ? JSON.stringify(route.line) : null, route ? "found" : "missing", route?.km ?? null, route?.minutes ?? null, route?.source ?? null],
    );
  }

  /** Puts an item's misses back to "not looked up", so they are tried again. */
  async retryMissing(tripId: string): Promise<number> {
    if (!isUuid(tripId)) return 0;
    const a = await this.db.query(`update trip_items set place_geo = null where trip_id = $1 and place_geo = 'missing'`, [tripId]);
    const b = await this.db.query(`update trip_items set to_geo = null where trip_id = $1 and to_geo = 'missing'`, [tripId]);
    const c = await this.db.query(`update trip_items set route_key = null, route_state = null where trip_id = $1 and route_state = 'missing'`, [tripId]);
    return (a.rowCount ?? 0) + (b.rowCount ?? 0) + (c.rowCount ?? 0);
  }

  async cachedPlace(query: string): Promise<{ found: boolean; name: string | null; lat: number | null; lng: number | null; provider: string | null; cachedAt: string } | null> {
    const { rows } = await this.db.query(`select * from places where query = $1`, [query]);
    return rows[0] ? { found: rows[0].found, name: rows[0].name, lat: rows[0].lat, lng: rows[0].lng, provider: rows[0].provider ?? null, cachedAt: iso(rows[0].cached_at)! } : null;
  }

  /**
   * Places given as an Eircode that weren't found, or were "found" outside Ireland (a text
   * search that matched something else): put back to "not looked up", for the Eircode lookup.
   * Pinned-by-hand ends are left alone. Safe to run on every start.
   */
  async relocateEircodes(): Promise<number> {
    const eircode = `'(^|[^A-Za-z0-9])([AC-FHKNPRTV-Y][0-9]{2}|D6W) ?[0-9AC-FHKNPRTV-Y]{4}([^A-Za-z0-9]|$)'`;
    let n = 0;
    for (const [end, col] of [["place", "place"], ["to", "to_place"]] as const) {
      const { rowCount } = await this.db.query(
        `update trip_items set ${end}_geo = null, ${end}_lat = null, ${end}_lng = null
          where ${col} ~* ${eircode} and (${end}_geo = 'missing' or (${end}_geo = 'found' and not (${end}_lat between 51.2 and 55.5 and ${end}_lng between -10.8 and -5.3)))`,
      );
      n += rowCount ?? 0;
    }
    return n;
  }

  /** Where Dave lives (Settings, Travel), or null until he says. */
  async home(): Promise<TravelHome | null> {
    const { rows } = await this.db.query(`select value from travel_settings where key = 'home'`);
    return (rows[0]?.value as TravelHome | undefined) ?? null;
  }

  /** Sets (or, with null, forgets) home, and has places typed as "Home" looked up again. */
  async saveHome(home: TravelHome | null): Promise<void> {
    if (home) await this.db.query(`insert into travel_settings (key, value) values ('home', $1) on conflict (key) do update set value = excluded.value, updated_at = now()`, [JSON.stringify(home)]);
    else await this.db.query(`delete from travel_settings where key = 'home'`);
    for (const [end, col] of [["place", "place"], ["to", "to_place"]] as const) {
      await this.db.query(`update trip_items set ${end}_geo = null, ${end}_lat = null, ${end}_lng = null where ${col} ~* '^\\s*home\\s*([,:]|$)' and ${end}_geo in ('found', 'missing')`);
    }
  }

  async cachePlace(query: string, hit: { name: string; lat: number; lng: number } | null, provider: string): Promise<void> {
    await this.db.query(
      `insert into places (query, found, name, lat, lng, provider) values ($1, $2, $3, $4, $5, $6)
       on conflict (query) do update set found = excluded.found, name = excluded.name, lat = excluded.lat, lng = excluded.lng, provider = excluded.provider, cached_at = now()`,
      [query, !!hit, hit?.name ?? null, hit?.lat ?? null, hit?.lng ?? null, provider],
    );
  }

  // --- Templates ---

  async listTemplates(): Promise<ListTemplate[]> {
    const { rows } = await this.db.query(`select * from list_templates order by kind, position, lower(name)`);
    const { rows: items } = await this.db.query(`select * from template_items order by position, created_at`);
    return rows.map((r) => ({ id: r.id, name: r.name, kind: r.kind, position: r.position, items: items.filter((i) => i.template_id === r.id).map(templateItemOf) }));
  }

  async getTemplate(id: string): Promise<ListTemplate | null> {
    if (!isUuid(id)) return null;
    return (await this.listTemplates()).find((t) => t.id === id) ?? null;
  }

  /** A template by id or by name (any case). */
  async findTemplate(idOrName: string): Promise<ListTemplate | null> {
    const all = await this.listTemplates();
    return all.find((t) => t.id === idOrName) ?? all.find((t) => t.name.toLowerCase() === idOrName.trim().toLowerCase()) ?? null;
  }

  async createTemplate(name: string, kind: TemplateKind): Promise<ListTemplate> {
    if (!name.trim()) throw new TravelInputError("a template needs a name");
    if (!TEMPLATE_KINDS.includes(kind)) throw new TravelInputError(`kind must be one of ${TEMPLATE_KINDS.join(", ")}`);
    try {
      const { rows } = await this.db.query(
        `insert into list_templates (id, name, kind, position) values ($1, $2, $3, (select coalesce(max(position), -1) + 1 from list_templates)) returning *`,
        [randomUUID(), name.trim(), kind],
      );
      return { id: rows[0].id, name: rows[0].name, kind: rows[0].kind, position: rows[0].position, items: [] };
    } catch (err) {
      if ((err as { code?: string }).code === "23505") throw new TravelInputError(`there is already a template called ${name.trim()}`);
      throw err;
    }
  }

  async renameTemplate(id: string, name: string): Promise<ListTemplate | null> {
    if (!name.trim()) throw new TravelInputError("a template needs a name");
    if (!isUuid(id)) return null;
    try {
      const { rowCount } = await this.db.query(`update list_templates set name = $2, updated_at = now() where id = $1`, [id, name.trim()]);
      return rowCount ? this.getTemplate(id) : null;
    } catch (err) {
      if ((err as { code?: string }).code === "23505") throw new TravelInputError(`there is already a template called ${name.trim()}`);
      throw err;
    }
  }

  async deleteTemplate(id: string): Promise<boolean> {
    if (!isUuid(id)) return false;
    return ((await this.db.query(`delete from list_templates where id = $1`, [id])).rowCount ?? 0) > 0;
  }

  async addTemplateItems(templateId: string, items: TemplateItemInput[]): Promise<TemplateItem[]> {
    const template = await this.getTemplate(templateId);
    if (!template) throw new TravelInputError("no such template");
    for (const i of items) checkTemplateItem(i);
    const names = template.kind === "packing" ? await this.travellerNames() : [];
    const out: TemplateItem[] = [];
    for (const given of items) {
      const i = given.perPerson ? given : tagOwner(given, names);
      const { rows } = await this.db.query(
        `insert into template_items (id, template_id, text, section, per_person, per_night, max_qty, tags, days_before, note, traveller, position)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, (select coalesce(max(position), -1) + 1 from template_items where template_id = $2)) returning *`,
        [randomUUID(), templateId, i.text.trim(), i.section?.trim() ?? "", i.perPerson ?? false, i.perNight ?? null, i.maxQty ?? null, cleanList(i.tags).map((t) => t.toLowerCase()), i.daysBefore ?? null, i.note?.trim() ?? "", i.perPerson ? null : clean(i.traveller)],
      );
      out.push(templateItemOf(rows[0]));
    }
    return out;
  }

  async updateTemplateItem(id: string, patch: Partial<TemplateItemInput>): Promise<TemplateItem | null> {
    if (!isUuid(id)) return null;
    checkTemplateItem({ text: "x", ...patch });
    const cols: Record<string, unknown> = {};
    if (patch.text !== undefined) cols.text = patch.text.trim();
    if (patch.section !== undefined) cols.section = patch.section.trim();
    // One person's or one each, never both.
    if (patch.perPerson !== undefined) cols.per_person = patch.perPerson;
    if (patch.traveller !== undefined) cols.traveller = clean(patch.traveller);
    if (cols.traveller) cols.per_person = false;
    else if (cols.per_person) cols.traveller = null;
    if (patch.perNight !== undefined) cols.per_night = patch.perNight;
    if (patch.maxQty !== undefined) cols.max_qty = patch.maxQty;
    if (patch.tags !== undefined) cols.tags = cleanList(patch.tags).map((t) => t.toLowerCase());
    if (patch.daysBefore !== undefined) cols.days_before = patch.daysBefore;
    if (patch.note !== undefined) cols.note = patch.note.trim();
    return this.patchRow("template_items", id, cols, templateItemOf, false);
  }

  /** Everyone who has been, or is going, on a trip. */
  async travellerNames(): Promise<string[]> {
    const { rows } = await this.db.query(`select distinct unnest(travellers) as name from trips order by name`);
    return rows.map((r: { name: string }) => r.name);
  }

  async deleteTemplateItem(id: string): Promise<boolean> {
    if (!isUuid(id)) return false;
    return ((await this.db.query(`delete from template_items where id = $1`, [id])).rowCount ?? 0) > 0;
  }

  // --- Packing ---

  async listPacking(tripId: string): Promise<PackingItem[]> {
    if (!isUuid(tripId)) return [];
    const { rows } = await this.db.query(`select * from trip_list_items where trip_id = $1 and removed_at is null order by position, created_at`, [tripId]);
    return rows.map(packingOf);
  }

  async getPacking(id: string): Promise<PackingItem | null> {
    if (!isUuid(id)) return null;
    const { rows } = await this.db.query(`select * from trip_list_items where id = $1 and removed_at is null`, [id]);
    return rows[0] ? packingOf(rows[0]) : null;
  }

  async addPacking(tripId: string, items: (PackingInput & { templateId?: string | null; templateItemId?: string | null })[]): Promise<PackingItem[]> {
    const trip = await this.getTrip(tripId);
    if (!trip) throw new TravelInputError("no such trip");
    for (const i of items) {
      if (!i.text.trim()) throw new TravelInputError("a packing item needs some text");
      if (i.qty != null && (!Number.isInteger(i.qty) || i.qty < 1)) throw new TravelInputError("qty must be a whole number from 1");
    }
    const out: PackingItem[] = [];
    // Taken off before and wanted after all: it's on the list, so no longer among what was taken off.
    const removed = await this.listRemovedPacking(tripId);
    for (const i of items.map((x) => tagOwner(x, trip.travellers))) {
      const back = removed.filter((x) => sameThing(x, i)).map((x) => x.id);
      if (back.length) await this.db.query(`delete from trip_list_items where id = any($1::uuid[]) and removed_at is not null`, [back]);
      const { rows } = await this.db.query(
        `insert into trip_list_items (id, trip_id, text, section, traveller, qty, template_id, template_item_id, note, position)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, (select coalesce(max(position), -1) + 1 from trip_list_items where trip_id = $2)) returning *`,
        [randomUUID(), tripId, i.text.trim(), i.section?.trim() ?? "", clean(i.traveller), i.qty ?? null, i.templateId ?? null, i.templateItemId ?? null, i.note?.trim() ?? ""],
      );
      out.push(packingOf(rows[0]));
    }
    return out;
  }

  /**
   * A packing template onto a trip, sized for its dates, travellers and tags. Lines the trip
   * already has (from the same template item, or the same thing for that person) are skipped, so it
   * can be applied again after adding a traveller or changing the dates. So is what was taken off
   * the trip's list, whichever template it's on.
   */
  async applyPackingTemplate(tripId: string, templateId: string): Promise<PackingItem[]> {
    const trip = await this.getTrip(tripId);
    if (!trip) throw new TravelInputError("no such trip");
    const template = await this.getTemplate(templateId);
    if (!template) throw new TravelInputError("no such template");
    if (template.kind !== "packing") throw new TravelInputError(`${template.name} is a tasks template: its items go on the to-do list`);
    const removed = await this.listRemovedPacking(tripId);
    const off = keptOff(removed);
    const list = await this.listPacking(tripId);
    const existing = [...list, ...removed].filter((p) => p.templateItemId);
    // A line that isn't one each is there already whoever it has since been given to.
    const each = new Set(template.items.filter((i) => i.perPerson).map((i) => i.id));
    const has = (l: PackingLine) => existing.some((p) => p.templateItemId === l.templateItemId && (l.traveller == null || !each.has(l.templateItemId) || p.traveller === l.traveller));
    const lines = expandPackingTemplate(template.items, trip).filter((l) => !has(l) && ![...list, ...off].some((x) => sameThing(x, l)));
    return this.addPacking(tripId, lines.map((l) => ({ ...l, templateId: template.id })));
  }

  async updatePacking(id: string, patch: Partial<PackingInput> & { packed?: boolean }): Promise<PackingItem | null> {
    if (!isUuid(id)) return null;
    if (patch.text !== undefined && !patch.text.trim()) throw new TravelInputError("a packing item needs some text");
    if (patch.qty != null && (!Number.isInteger(patch.qty) || patch.qty < 1)) throw new TravelInputError("qty must be a whole number from 1");
    const cols: Record<string, unknown> = {};
    const now = await this.getPacking(id);
    if (!now) return null;
    if (patch.text !== undefined || patch.section !== undefined || patch.traveller !== undefined) {
      const next = tagOwner(
        { text: patch.text ?? now.text, section: patch.section ?? now.section, traveller: patch.traveller === undefined ? now.traveller : patch.traveller },
        (await this.getTrip(now.tripId))?.travellers ?? [],
      );
      Object.assign(cols, { text: next.text.trim(), section: next.section.trim(), traveller: clean(next.traveller) });
    }
    if (patch.qty !== undefined) cols.qty = patch.qty;
    if (patch.note !== undefined) cols.note = patch.note.trim();
    if (patch.packed !== undefined) cols.packed = patch.packed;
    return this.patchRow("trip_list_items", id, cols, packingOf);
  }

  /** Ticks (or unticks) packing items, only on this trip. Returns how many changed. */
  async setPacked(tripId: string, ids: string[], packed: boolean): Promise<number> {
    const valid = ids.filter(isUuid);
    if (!valid.length || !isUuid(tripId)) return 0;
    const { rowCount } = await this.db.query(`update trip_list_items set packed = $3, updated_at = now() where trip_id = $1 and id = any($2::uuid[]) and removed_at is null and packed <> $3`, [tripId, valid, packed]);
    return rowCount ?? 0;
  }

  /** Unticks everything on a trip's list (for the journey home). */
  async resetPacking(tripId: string): Promise<number> {
    if (!isUuid(tripId)) return 0;
    const { rowCount } = await this.db.query(`update trip_list_items set packed = false, updated_at = now() where trip_id = $1 and removed_at is null and packed`, [tripId]);
    return rowCount ?? 0;
  }

  /** Takes items off a trip's packing list, only this trip's. Returns the ones that were taken off. */
  async removePacking(tripId: string, ids: string[], by: CreatedBy, why: { reason?: RemoveReason | null; words?: string } = {}): Promise<RemovedItem[]> {
    const valid = ids.filter(isUuid);
    if (!valid.length || !isUuid(tripId)) return [];
    const { rows } = await this.db.query(
      `update trip_list_items set removed_at = now(), removed_by = $3, removed_reason = $4, removed_words = $5, updated_at = now()
       where trip_id = $1 and id = any($2::uuid[]) and removed_at is null returning *`,
      [tripId, valid, by, why.reason ?? null, wordsOf(why)],
    );
    return rows.map(removedOf).sort((x, y) => x.position - y.position);
  }

  /** What was taken off a trip's packing list, latest first. */
  async listRemovedPacking(tripId: string): Promise<RemovedItem[]> {
    if (!isUuid(tripId)) return [];
    const { rows } = await this.db.query(`select * from trip_list_items where trip_id = $1 and removed_at is not null order by removed_at desc, position`, [tripId]);
    return rows.map(removedOf);
  }

  async getRemovedPacking(id: string): Promise<RemovedItem | null> {
    if (!isUuid(id)) return null;
    const { rows } = await this.db.query(`select * from trip_list_items where id = $1 and removed_at is not null`, [id]);
    return rows[0] ? removedOf(rows[0]) : null;
  }

  /** Why something was taken off, said afterwards. */
  async setRemoveReason(id: string, why: { reason: RemoveReason; words?: string }): Promise<RemovedItem | null> {
    if (!isUuid(id)) return null;
    const { rows } = await this.db.query(`update trip_list_items set removed_reason = $2, removed_words = $3 where id = $1 and removed_at is not null returning *`, [id, why.reason, wordsOf(why)]);
    return rows[0] ? removedOf(rows[0]) : null;
  }

  /** Puts something taken off back where it was, tick and all. */
  async restorePacking(id: string): Promise<PackingItem | null> {
    if (!isUuid(id)) return null;
    const { rows } = await this.db.query(
      `update trip_list_items set removed_at = null, removed_by = null, removed_reason = null, removed_words = '', updated_at = now() where id = $1 and removed_at is not null returning *`,
      [id],
    );
    return rows[0] ? packingOf(rows[0]) : null;
  }

  private async patchRow<T>(table: string, id: string, cols: Record<string, unknown>, map: (r: any) => T, touch = true): Promise<T | null> {
    if (!isUuid(id)) return null;
    const keys = Object.keys(cols);
    const sets = keys.map((k, n) => `${k} = $${n + 2}`);
    if (touch) sets.push("updated_at = now()");
    if (!sets.length) {
      const { rows } = await this.db.query(`select * from ${table} where id = $1`, [id]);
      return rows[0] ? map(rows[0]) : null;
    }
    const { rows } = await this.db.query(`update ${table} set ${sets.join(", ")} where id = $1 returning *`, [id, ...keys.map((k) => cols[k])]);
    return rows[0] ? map(rows[0]) : null;
  }
}

function checkTemplateItem(i: TemplateItemInput) {
  if (!i.text.trim()) throw new TravelInputError("a template item needs some text");
  if (i.perNight != null && !(i.perNight > 0)) throw new TravelInputError("perNight must be more than 0");
  if (i.maxQty != null && (!Number.isInteger(i.maxQty) || i.maxQty < 1)) throw new TravelInputError("maxQty must be a whole number from 1");
  if (i.daysBefore != null && (!Number.isInteger(i.daysBefore) || i.daysBefore < 0 || i.daysBefore > 365)) throw new TravelInputError("daysBefore must be a whole number of days, 0 to 365");
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: string) => UUID.test(s);
