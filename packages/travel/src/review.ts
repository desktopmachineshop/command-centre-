import { z } from "zod";
import { type CreatedBy, type ItemKind, type Trip, tripNights } from "./model";

/** How busy the trip was. */
export const PACES = ["too-busy", "right", "too-quiet"] as const;
export type Pace = (typeof PACES)[number];

/** What Dave thought of one thing on the itinerary: do it again, it was fine, or skip it next time. */
export const VERDICTS = ["again", "fine", "skip"] as const;
export type Verdict = (typeof VERDICTS)[number];

/** An itinerary item's verdict, with what it was, so it still reads if the item is deleted later. */
export interface ItemVerdict {
  itemId: string;
  title: string;
  kind: ItemKind;
  place: string | null;
  verdict: Verdict;
  note: string;
}

/** The answers to the questionnaire filled in after a trip. */
export interface ReviewAnswers {
  /** 1 (poor) to 5 (great). */
  rating: number | null;
  wentWell: string;
  wentBadly: string;
  /** Things we should have packed and didn't. */
  forgotToPack: string[];
  /** Things packed and never used. */
  notUsed: string[];
  /** Things we should have booked, bought or sorted out before leaving. */
  forgotToOrganise: string[];
  pace: Pace | null;
  items: ItemVerdict[];
  nextTime: string;
}

export interface TripReview extends ReviewAnswers {
  tripId: string;
  createdBy: CreatedBy;
  createdAt: string;
  updatedAt: string;
}

/** A review with the trip it is about. */
export interface ReviewedTrip {
  trip: Trip;
  review: TripReview;
}

export const NO_ANSWERS: ReviewAnswers = { rating: null, wentWell: "", wentBadly: "", forgotToPack: [], notUsed: [], forgotToOrganise: [], pace: null, items: [], nextTime: "" };

const things = z
  .array(z.string().trim().max(200))
  .max(100)
  .transform((xs) => [...new Map(xs.filter(Boolean).map((x) => [x.toLowerCase(), x])).values()]);

/** Answers to save: only the ones given change; a list replaces the one there. */
export const ReviewFields = z.object({
  rating: z.number().int().min(1).max(5).nullable().optional().describe("The trip overall, 1 (poor) to 5 (great)"),
  wentWell: z.string().trim().max(5000).optional(),
  wentBadly: z.string().trim().max(5000).optional().describe("What didn't go well"),
  forgotToPack: things.optional().describe("Things they should have packed and didn't, one each"),
  notUsed: things.optional().describe("Things packed and never used"),
  forgotToOrganise: things.optional().describe("Things that should have been booked, bought or sorted before leaving"),
  pace: z.enum(PACES).nullable().optional().describe("How busy the itinerary was"),
  items: z
    .array(z.object({ itemId: z.string(), verdict: z.enum(VERDICTS), note: z.string().trim().max(500).optional() }))
    .max(200)
    .optional()
    .describe("Itinerary items: again (do it again), fine, or skip (not next time)"),
  nextTime: z.string().trim().max(5000).optional().describe("What to do differently next time"),
});
export type ReviewInput = z.infer<typeof ReviewFields>;

const PACE_TEXT: Record<Pace, string> = { "too-busy": "too busy", right: "about right", "too-quiet": "too quiet" };
const VERDICT_TEXT: Record<Verdict, string> = { again: "Would do again", fine: "Fine", skip: "Skip next time" };

/** Free text on the lines of a note: no headings of its own, so the note's sections stay as they are. */
const plain = (s: string) =>
  s
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^#+\s*/, ""))
    .filter(Boolean)
    .join("\n");

/** The answers as markdown lines, leaving out what wasn't answered. */
export function reviewText(r: ReviewAnswers): string {
  const out: string[] = [];
  const say = (label: string, value: string) => value && out.push(`**${label}:** ${value}`);
  if (r.rating) say("Overall", `${r.rating} out of 5`);
  say("Went well", plain(r.wentWell));
  say("Didn't go well", plain(r.wentBadly));
  say("Forgot to pack", r.forgotToPack.join("; "));
  say("Packed but not used", r.notUsed.join("; "));
  say("Forgot to organise", r.forgotToOrganise.join("; "));
  if (r.pace) say("Pace", PACE_TEXT[r.pace]);
  for (const v of VERDICTS) {
    say(
      VERDICT_TEXT[v],
      r.items
        .filter((i) => i.verdict === v)
        .map((i) => `${i.title}${i.place ? ` (${i.place})` : ""}${i.note ? `: ${plain(i.note).replace(/\n/g, " ")}` : ""}`)
        .join("; "),
    );
  }
  say("Next time", plain(r.nextTime));
  return out.join("\n\n");
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** How alike a past trip is to the one being planned: shared tags, the same destination, shared travellers. */
export function likeness(past: Trip, next: Pick<Trip, "destination" | "tags" | "travellers">): number {
  const tags = past.tags.filter((t) => next.tags.some((x) => same(x, t))).length;
  const who = past.travellers.filter((t) => next.travellers.some((x) => same(x, t))).length;
  const place = past.destination && next.destination && same(past.destination, next.destination) ? 5 : 0;
  return place + tags * 2 + (who ? 1 : 0);
}

/** The same thing named on several trips, most often first: "Travel adapter (2 trips: Lisbon, Paris)". */
function tally(reviews: ReviewedTrip[], pick: (r: TripReview) => string[]): string[] {
  const seen = new Map<string, { text: string; trips: string[] }>();
  for (const { trip, review } of reviews) {
    for (const text of pick(review)) {
      const key = text.trim().toLowerCase();
      const had = seen.get(key);
      if (had) had.trips.push(trip.title);
      else seen.set(key, { text, trips: [trip.title] });
    }
  }
  return [...seen.values()]
    .sort((a, b) => b.trips.length - a.trips.length)
    .map((x) => `- ${x.text} (${x.trips.length > 1 ? `${x.trips.length} trips: ` : ""}${x.trips.join(", ")})`);
}

/**
 * What past trips taught, for an agent planning the next one: what was forgotten, unused and left
 * unorganised across all of them, then each trip's answers, the most like `next` first.
 */
export function lessonsText(reviews: ReviewedTrip[], next: Pick<Trip, "destination" | "tags" | "travellers"> | null, limit = 8): string {
  const told = reviews.filter((r) => reviewText(r.review));
  if (!told.length) return "No trip has been reviewed yet, so there is nothing to learn from.";
  // `reviews` come newest first, and the sort is stable.
  const ranked = next ? [...told].sort((a, b) => likeness(b.trip, next) - likeness(a.trip, next)) : told;
  const out: string[] = [];
  const list = (heading: string, lines: string[]) => lines.length && out.push(`## ${heading}`, ...lines, "");
  list("Forgotten when packing", tally(ranked, (r) => r.forgotToPack));
  list("Packed but not used", tally(ranked, (r) => r.notUsed));
  list("Not organised in time", tally(ranked, (r) => r.forgotToOrganise));
  for (const { trip, review } of ranked.slice(0, limit)) {
    const nights = tripNights(trip);
    const facts = [trip.destination, trip.startDate, nights != null ? `${nights} night${nights === 1 ? "" : "s"}` : null, trip.travellers.join(", "), trip.tags.join(", ")].filter(Boolean);
    out.push(`## ${trip.title}${facts.length ? ` (${facts.join(" · ")})` : ""}`, reviewText(review), "");
  }
  if (ranked.length > limit) out.push(`${ranked.length - limit} more reviewed trip(s) not shown: ask with a higher limit.`);
  return out.join("\n").trim();
}
