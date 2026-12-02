import { addTodos, localDate, type PgPaStore, type TodoItem } from "@cc/pa";
import type { TravelLocator } from "./geo";
import { type CreatedBy, expandTasksTemplate, type PackingItem, type Trip, tripJobsSection } from "./model";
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
