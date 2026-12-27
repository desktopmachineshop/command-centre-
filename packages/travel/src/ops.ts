import { addTodos, localDate, type PgPaStore, type TodoItem } from "@cc/pa";
import type { TravelLocator } from "./geo";
import { type CreatedBy, expandTasksTemplate, type PackingItem, type PackingLesson, type RemovedItem, type RemoveReason, type Trip, tripJobsSection } from "./model";
import type { ItemVerdict, ReviewInput, TripReview } from "./review";
import { homeAddress, type TravelHome } from "./stops";
import { type PgTravelStore, TravelInputError, type TripInput } from "./store";

/** Trips' jobs live on Dave's personal to-do list. */
export const JOBS_VERTICAL = "personal";

/**
 * What needs both stores: a trip's jobs (a section of the personal to-do list, so they get
 * reminders, voice and the Today page) kept in step with the trip, and templates applied.
 */
export class TravelOps {
  /** Finds map coordinates for new and changed places in the background; none in tests that don't need maps. */
  locator: TravelLocator | null = null;

  constructor(
    readonly store: PgTravelStore,
    readonly pa: PgPaStore,
    private readonly opts: { timeZone: string; now?: () => Date },
  ) {}

  /** Called after any change to trips (their folders on Drive are kept up to date from it). */
  onChange: (() => void) | null = null;

  /** Something about trips changed. */
  changed(): void {
    this.onChange?.();
  }

  /** Starts looking up the trip's new places (doesn't wait for it). */
  locate(tripId: string): void {
    void this.locator?.locate(tripId);
  }

  /** Sets where home is, found on the map: trips show it as a house, and "Home" works as a place. */
  async setHome(text: string): Promise<TravelHome> {
    const place = homeAddress(text) || text.trim();
    if (homeAddress(place) === "") throw new TravelInputError("give home's address, or its coordinates");
    const hit = await this.locator?.find(place).catch((err: Error) => {
      throw new TravelInputError(`couldn't look the address up just now (${err.message}): try again, or give coordinates like 38.7139, -9.1394`);
    });
    if (!hit && this.locator?.finds) throw new TravelInputError(`couldn't find "${place}" on the map: try the street, town and postcode, or coordinates like 38.7139, -9.1394`);
    const home = { place, lat: hit?.lat ?? null, lng: hit?.lng ?? null };
    await this.store.saveHome(home);
    void this.locator?.locate();
    return home;
  }

  async clearHome(): Promise<void> {
    await this.store.saveHome(null);
    void this.locator?.locate();
  }

  /** Called after a trip's review is saved (its brain note is written from it). */
  onReview: ((trip: Trip, review: TripReview) => Promise<void>) | null = null;

  /**
   * Called when it's said why something was taken off a packing list (or that there were too many),
   * and again when that's taken back: whoever's it is, their packing rules are kept from it. Returns
   * the brain note changed.
   */
  onPackingLesson: ((trip: Trip, now: PackingLesson | null, before: PackingLesson | null) => Promise<string | null>) | null = null;

  /** Takes items off a trip's packing list, with why if it was said. */
  async removePacking(tripId: string, ids: string[], by: CreatedBy, why: { reason?: RemoveReason | null; words?: string } = {}): Promise<RemovedItem[]> {
    if (why.reason === "other" && !why.words?.trim()) throw new TravelInputError("say why, or pick one of the reasons");
    const removed = await this.store.removePacking(tripId, ids, by, why);
    const trip = removed.length && why.reason ? await this.store.getTrip(tripId) : null;
    if (trip) for (const i of removed) await this.onPackingLesson?.(trip, i, null);
    return removed;
  }

  /** Why something was taken off, said (or changed) afterwards. `rules`: the packing rules it went into, if it's more than for this trip. */
  async explainRemoval(id: string, why: { reason: RemoveReason; words?: string }): Promise<{ item: RemovedItem; rules: string | null } | null> {
    if (why.reason === "other" && !why.words?.trim()) throw new TravelInputError("say why, or pick one of the reasons");
    const before = await this.store.getRemovedPacking(id);
    const item = before && (await this.store.setRemoveReason(id, why));
    const trip = item && (await this.store.getTrip(item.tripId));
    if (!trip) return null;
    const rules = (await this.onPackingLesson?.(trip, item, before.reason ? before : null)) ?? null;
    return { item, rules };
  }

  /** Too many, not unwanted: puts something taken off back with a lower number. `rules` as for explainRemoval. */
  async lowerPacking(id: string, qty: number): Promise<{ item: PackingItem; rules: string | null } | null> {
    const before = await this.store.getRemovedPacking(id);
    if (!before) return null;
    if (before.qty == null || qty >= before.qty) throw new TravelInputError(before.qty == null ? "there was no number on it to lower" : `take fewer than ${before.qty}, or undo it`);
    await this.restorePacking(id);
    const item = await this.store.updatePacking(id, { qty });
    const trip = item && (await this.store.getTrip(item.tripId));
    if (!trip) return null;
    const rules = (await this.onPackingLesson?.(trip, { ...before, reason: "too_many", instead: qty }, null)) ?? null;
    return { item, rules };
  }

  /** Puts something back on the list. What was said about it is taken back too. */
  async restorePacking(id: string): Promise<PackingItem | null> {
    const before = await this.store.getRemovedPacking(id);
    const item = before && (await this.store.restorePacking(id));
    if (item && before.reason) {
      const trip = await this.store.getTrip(item.tripId);
      if (trip) await this.onPackingLesson?.(trip, null, before);
    }
    return item;
  }

  /** Today where Dave is, YYYY-MM-DD. */
  today = () => localDate(this.now(), this.opts.timeZone);

  /** Saves the answers given to the questionnaire after a trip, keeping the others. */
  async saveReview(tripId: string, input: ReviewInput, createdBy: CreatedBy): Promise<TripReview> {
    const trip = await this.store.getTrip(tripId);
    if (!trip) throw new TravelInputError("no such trip");
    if (trip.startDate && trip.startDate > this.today()) throw new TravelInputError(`${trip.title} hasn't started yet: review it once it's under way or over`);
    const { items: verdicts, ...answers } = input;
    let items: ItemVerdict[] | undefined;
    if (verdicts) {
      const [now, before] = await Promise.all([this.store.listItems(tripId), this.store.getReview(tripId)]);
      items = [...new Map(verdicts.map((v) => [v.itemId, v])).values()].map(({ itemId, verdict, note }) => {
        // An item deleted since it was first reviewed keeps what was said about it.
        const item = now.find((i) => i.id === itemId);
        const known = item ? { title: item.title, kind: item.kind, place: item.toPlace ?? item.place } : before?.items.find((i) => i.itemId === itemId);
        if (!known) throw new TravelInputError(`no itinerary item ${itemId} on this trip`);
        return { itemId, title: known.title, kind: known.kind, place: known.place, verdict, note: note ?? "" };
      });
    }
    const review = await this.store.saveReview(tripId, { ...answers, ...(items ? { items } : {}) }, createdBy);
    await this.onReview?.(trip, review);
    return review;
  }

  private now = () => this.opts.now?.() ?? new Date();

  /** The trip's section of the to-do list, made on first use. */
  async jobsSection(trip: Trip) {
    if (trip.jobsListId) {
      const list = await this.pa.getList(trip.jobsListId, JOBS_VERTICAL);
      if (list) return list;
    }
    const list = await this.pa.ensureList(JOBS_VERTICAL, tripJobsSection(trip));
    await this.store.setJobsList(trip.id, list.id);
    return list;
  }

  /** The trip's jobs, open first. */
  async jobs(trip: Trip): Promise<TodoItem[]> {
    if (!trip.jobsListId) return [];
    const list = await this.pa.getList(trip.jobsListId, JOBS_VERTICAL);
    if (!list) return [];
    const items = await this.pa.listItems(list.id, { vertical: JOBS_VERTICAL, includeDone: true, descendants: true });
    return items.sort((a, b) => Number(a.done) - Number(b.done) || (a.dueDate ?? "9999").localeCompare(b.dueDate ?? "9999"));
  }

  async addJobs(trip: Trip, items: { text: string; due?: string | null }[], createdBy: CreatedBy): Promise<TodoItem[]> {
    if (!items.length) return [];
    const section = await this.jobsSection(trip);
    const { items: added } = await addTodos(this.pa, { vertical: JOBS_VERTICAL, list: section.path, items }, { createdBy, timeZone: this.opts.timeZone, now: this.now() });
    return added;
  }

  /** Renames the trip's to-do section with the trip. */
  async updateTrip(id: string, patch: TripInput): Promise<Trip | null> {
    const trip = await this.store.updateTrip(id, patch);
    if (trip && patch.title !== undefined && trip.jobsListId) {
      const leaf = tripJobsSection(trip).split(" / ").pop()!;
      await this.pa.renameList(trip.jobsListId, leaf, JOBS_VERTICAL).catch(() => null);
    }
    return trip;
  }

  /** Deletes a trip; its jobs go too unless `keepJobs`. */
  async deleteTrip(id: string, opts: { keepJobs?: boolean } = {}): Promise<boolean> {
    const trip = await this.store.getTrip(id);
    if (!trip) return false;
    if (trip.jobsListId && !opts.keepJobs) await this.pa.deleteList(trip.jobsListId, JOBS_VERTICAL);
    return this.store.deleteTrip(id);
  }

  /**
   * Templates by id or name onto a trip: packing ones onto its packing list (sized for it),
   * tasks ones onto its to-do section with due dates counted back from the start.
   */
  async applyTemplates(tripId: string, templates: string[], createdBy: CreatedBy): Promise<{ packing: PackingItem[]; jobs: TodoItem[]; applied: string[] }> {
    const trip = await this.store.getTrip(tripId);
    if (!trip) throw new TravelInputError("no such trip");
    const found = [];
    for (const name of templates) {
      const t = await this.store.findTemplate(name);
      if (!t) throw new TravelInputError(`no template called "${name}"`);
      found.push(t);
    }
    const packing: PackingItem[] = [];
    const jobs: TodoItem[] = [];
    const today = localDate(this.now(), this.opts.timeZone);
    for (const t of found) {
      if (t.kind === "packing") packing.push(...(await this.store.applyPackingTemplate(trip.id, t.id)));
      else {
        // Skip jobs the trip already has (same text), so applying twice doesn't double them.
        const have = new Set((await this.jobs(await this.fresh(trip.id))).map((j) => j.text.trim().toLowerCase()));
        const lines = expandTasksTemplate(t.items, trip, today).filter((l) => !have.has(l.text.trim().toLowerCase()));
        jobs.push(...(await this.addJobs(await this.fresh(trip.id), lines, createdBy)));
      }
    }
    return { packing, jobs, applied: found.map((t) => t.name) };
  }

  private async fresh(id: string): Promise<Trip> {
    const t = await this.store.getTrip(id);
    if (!t) throw new TravelInputError("no such trip");
    return t;
  }
}
