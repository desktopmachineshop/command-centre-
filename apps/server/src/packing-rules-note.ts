import { type Brain, BrainConflictError, slugify } from "@cc/brain";
import { type PackingLesson, type Trip, tripNights } from "@cc/travel";

const NEVER = "## Never pack";
/** Said while packing, for the travel agent to work into the rules' table. */
const SAID = "## Taken off packing lists";

/** The section and line a lesson adds to someone's packing rules; null when it's only about this trip. */
export function ruleLine(trip: Pick<Trip, "title" | "startDate" | "endDate">, i: PackingLesson): { heading: string; line: string } | null {
  const text = i.text.replace(/\s+/g, " ").trim();
  const year = trip.startDate?.slice(0, 4);
  const from = `(Dave, ${trip.title}${year && !trip.title.includes(year) ? ` ${year}` : ""})`;
  if (i.reason === "never") return { heading: NEVER, line: `- ${text} ${from}` };
  if (i.reason === "too_many") {
    const nights = tripNights(trip);
    return { heading: SAID, line: `- ${text}: ${i.qty} was too many${nights ? ` for ${nights} night${nights === 1 ? "" : "s"}` : ""}, ${i.instead} instead ${from}` };
  }
  if (i.reason === "other") return { heading: SAID, line: `- ${text}: "${i.words}" ${from}` };
  return null;
}

/** `body` with a line at the end of a section, which is added after the rest if it isn't there. */
export function withLine(body: string, heading: string, line: string): string {
  const lines = body.trimEnd().split("\n");
  if (lines.some((l) => l.trim() === line)) return body;
  const start = lines.findIndex((l) => l.trim().toLowerCase() === heading.toLowerCase());
  if (start < 0) return `${lines.join("\n")}\n\n${heading}\n\n${line}\n`;
  const next = lines.findIndex((l, n) => n > start && /^#{1,2}\s/.test(l));
  let end = next < 0 ? lines.length : next;
  while (end > start + 1 && !lines[end - 1]!.trim()) end--;
  return `${[...lines.slice(0, end), ...(end === start + 1 ? [""] : []), line, ...(next < 0 ? [] : ["", ...lines.slice(next)])].join("\n")}\n`;
}

/** `body` without a line, and without its section if that was all it had. */
export function withoutLine(body: string, heading: string, line: string): string {
  const lines = body.split("\n");
  const at = lines.findIndex((l) => l.trim() === line);
  if (at < 0) return body;
  lines.splice(at, 1);
  const start = lines.findIndex((l) => l.trim().toLowerCase() === heading.toLowerCase());
  const next = lines.findIndex((l, n) => n > start && /^#{1,2}\s/.test(l));
  const end = next < 0 ? lines.length : next;
  if (start >= 0 && lines.slice(start + 1, end).every((l) => !l.trim())) lines.splice(start, end - start);
  return `${lines.join("\n").trimEnd()}\n`;
}

/**
 * Keeps someone's packing rules (personal/packing/<name>.md, or shared.md) from what Dave says when
 * he takes something off a list: `now` is added, `before` (what he'd said first, or takes back) is
 * removed. The travel agent and Dave write in the same note, so only that line changes. Returns the
 * note it's now in.
 */
export async function writePackingRule(brain: Brain, trip: Trip, now: PackingLesson | null, before: PackingLesson | null): Promise<string | null> {
  const item = now ?? before;
  if (!item) return null;
  const who = item.traveller ?? "Shared";
  const path = `personal/packing/${slugify(who)}.md`;
  const add = now && ruleLine(trip, now);
  const drop = before && ruleLine(trip, before);
  if (!add && !drop) return null;
  for (let tries = 1; ; tries++) {
    const note = await brain.read(path);
    if (!note && !add) return null;
    const old = note?.body ?? `# Packing rules: ${who}\n`;
    let body = drop ? withoutLine(old, drop.heading, drop.line) : old;
    if (add) body = withLine(body, add.heading, add.line);
    if (note && body === old) return add ? path : null;
    const version = note ? (note as { version?: number }).version : 0;
    try {
      await brain.write(
        path,
        { frontmatter: note?.frontmatter ?? { type: "note", vertical: "personal", tags: ["packing", slugify(who)] }, body },
        { message: `packing rules: ${item.text} (${trip.title})`, author: item.removedBy, expectedVersion: version },
      );
      return add ? path : null;
    } catch (err) {
      // The agent saved the note in between: work from what it says now.
      if (!(err instanceof BrainConflictError) || tries >= 3) throw err;
    }
  }
}
