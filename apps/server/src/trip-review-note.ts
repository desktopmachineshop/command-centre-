import { type Brain, slugify } from "@cc/brain";
import { type PgTravelStore, reviewText, type Trip, type TripReview } from "@cc/travel";

const HEADING = "## Dave's review";

/** `body` with its review section replaced (or added at the end); the rest of the note is left alone. */
export function withReview(body: string, review: string): string {
  const section = `${HEADING}\n\n${review}\n`;
  const lines = body.split("\n");
  const start = lines.findIndex((l) => l.trim() === HEADING);
  if (start < 0) return `${body.trimEnd()}\n\n${section}`;
  const after = lines.findIndex((l, n) => n > start && /^#{1,2}\s/.test(l));
  return [...lines.slice(0, start), section, ...(after < 0 ? [] : lines.slice(after))].join("\n");
}

/**
 * Writes a trip's review into its brain note (personal/trips/<year>-<place>.md), so every agent
 * that searches the brain finds it. The agent may keep notes of its own in the same file; only
 * the review's section is replaced. The path is remembered, so renaming the trip doesn't start another.
 */
export async function writeReviewNote(brain: Brain, store: PgTravelStore, trip: Trip, review: TripReview): Promise<string> {
  let path = await store.reviewNotePath(trip.id);
  if (!path) {
    const base = `personal/trips/${(trip.startDate ?? review.createdAt).slice(0, 4)}-${slugify(trip.destination || trip.title)}`;
    // A second trip to the same place in a year gets a note of its own.
    for (let n = 1; ; n++) {
      path = `${base}${n > 1 ? `-${n}` : ""}.md`;
      const there = await brain.read(path);
      if (!there || !there.frontmatter.trip || there.frontmatter.trip === trip.id) break;
    }
  }
  const note = await brain.read(path);
  const dates = trip.startDate ? `${trip.startDate}${trip.endDate ? ` to ${trip.endDate}` : ""}` : null;
  const facts = [trip.destination, dates, trip.travellers.join(", ")].filter(Boolean).join(" · ");
  await brain.write(
    path,
    {
      frontmatter: { type: "note", vertical: "personal", ...note?.frontmatter, tags: [...new Set([...(Array.isArray(note?.frontmatter.tags) ? note.frontmatter.tags : []), "trip", ...trip.tags])], trip: trip.id },
      body: withReview(note?.body ?? `# ${trip.title}\n${facts ? `\n${facts}\n` : ""}`, reviewText(review) || "No answers."),
    },
    { message: `trip review: ${trip.title}`, author: review.createdBy },
  );
  await store.setReviewNotePath(trip.id, path);
  return path;
}
