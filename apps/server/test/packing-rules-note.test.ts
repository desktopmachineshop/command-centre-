import type { Brain } from "@cc/brain";
import { BrainConflictError } from "@cc/brain";
import type { PackingLesson, Trip } from "@cc/travel";
import { describe, expect, it } from "vitest";
import { withLine, withoutLine, writePackingRule } from "../src/packing-rules-note";

const trip = { title: "Scotland", startDate: "2026-12-28", endDate: "2026-12-31" } as Trip;
const item = (over: Partial<PackingLesson>) => ({ text: "Potty", traveller: "Sam", qty: null, reason: "never", words: "", removedBy: "dave", ...over }) as PackingLesson;

/** One note, with versions as the live brain keeps them; `edits` are saved by someone else just before our write. */
function notes(body: string | null, edits: string[] = []) {
  const state = { body, version: body === null ? 0 : 1, paths: [] as string[] };
  const brain = {
    read: async (path: string) => (state.body === null ? null : { path, frontmatter: { tags: ["packing"] }, body: state.body, version: state.version }),
    write: async (path: string, content: { body: string }, options: { expectedVersion?: number }) => {
      const edit = edits.shift();
      if (edit !== undefined) Object.assign(state, { body: edit, version: state.version + 1 });
      if (options.expectedVersion !== state.version) throw new BrainConflictError(path, state.version);
      Object.assign(state, { body: content.body, version: state.version + 1 });
      state.paths.push(path);
    },
  } as unknown as Brain;
  return { brain, state };
}

const RULES = "# Packing rules: Sam\n\n| Item | How many |\n| --- | --- |\n| Outfits | 2 a day |\n\n## Never pack\n\n- Formula: on cow's milk (Dave, Mar 2026)\n\n## Notes\n\nMine.\n";

describe("packing rules from what's taken off a list", () => {
  it("adds a line to its section, and takes only that line away", () => {
    const line = "- Potty (Dave, Scotland 2026)";
    const added = withLine(RULES, "## Never pack", line);
    expect(added).toBe(RULES.replace("(Dave, Mar 2026)\n", `(Dave, Mar 2026)\n${line}\n`));
    expect(withLine(added, "## Never pack", line)).toBe(added);
    expect(withoutLine(added, "## Never pack", line)).toBe(RULES);
    // A section that wasn't there comes and goes with its only line.
    const said = withLine(RULES, "## Taken off packing lists", "- Socks: 9 was too many");
    expect(said).toBe(`${RULES}\n## Taken off packing lists\n\n- Socks: 9 was too many\n`);
    expect(withoutLine(said, "## Taken off packing lists", "- Socks: 9 was too many")).toBe(RULES);
    // Reworded since: left as it is.
    expect(withoutLine(RULES, "## Never pack", line)).toBe(RULES);
  });

  it("starts a person's note, puts shared things in a note of their own, and leaves a reason for this trip out", async () => {
    const { brain, state } = notes(null);
    expect(await writePackingRule(brain, trip, item({ reason: "this_trip" }), null)).toBeNull();
    expect(state.body).toBeNull();
    expect(await writePackingRule(brain, trip, item({}), null)).toBe("personal/packing/sam.md");
    expect(state.body).toBe("# Packing rules: Sam\n\n## Never pack\n\n- Potty (Dave, Scotland 2026)\n");
    const shared = notes(null);
    expect(await writePackingRule(shared.brain, trip, item({ text: "Kettle", traveller: null, reason: "other", words: "There's one there" }), null)).toBe("personal/packing/shared.md");
    expect(shared.state.body).toContain('## Taken off packing lists\n\n- Kettle: "There\'s one there" (Dave, Scotland 2026)\n');
  });

  it("swaps a changed reason, takes back an undone one, and keeps what was saved in between", async () => {
    const edited = RULES.replace("2 a day", "3 a day");
    const { brain, state } = notes(RULES, [edited]);
    expect(await writePackingRule(brain, trip, item({ text: "Socks", qty: 9, instead: 6, reason: "too_many" }), null)).toBe("personal/packing/sam.md");
    expect(state.body).toBe(`${edited}\n## Taken off packing lists\n\n- Socks: 9 was too many for 3 nights, 6 instead (Dave, Scotland 2026)\n`);
    await writePackingRule(brain, trip, item({ text: "Socks", qty: 9 }), item({ text: "Socks", qty: 9, instead: 6, reason: "too_many" }));
    expect(state.body).toContain("- Formula: on cow's milk (Dave, Mar 2026)\n- Socks (Dave, Scotland 2026)\n");
    expect(state.body).not.toContain("too many");
    expect(await writePackingRule(brain, trip, null, item({ text: "Socks", qty: 9 }))).toBeNull();
    expect(state.body).toBe(edited);
  });
});
