import { describe, expect, it } from "vitest";
import { applyLexicon, splitGloss, estimateMarks, lessonScript, narrationPieces, partAt, PAUSES, parseLexicon, pronounce, spokenDates, spokenYears, standardNumbers, yearWords } from "../src/lesson";

describe("lessons as speech", () => {
  it("reads the pronunciation note, skipping what's still to check", () => {
    const lex = parseLexicon("# Pronunciation\n\n## Say it like this\n- EtherCAT: Ether-cat\n- `PLC`: P L C\n| SaaS | sass |\n\n## To check\n- Beckhoff — sounded off\n");
    expect([...lex]).toEqual([
      ["EtherCAT", "Ether-cat"],
      ["PLC", "P L C"],
      ["SaaS", "sass"],
    ]);
  });

  it("says terms its way: whole words, plurals kept, longest first, case by the term", () => {
    const lex = new Map([
      ["PLC", "P L C"],
      ["TwinCAT", "Twin-cat"],
      ["TwinCAT 3", "Twin-cat three"],
      ["mm", "millimetres"],
    ]);
    expect(applyLexicon("Two PLCs run TwinCAT 3, not TwinCAT 2, on a 10 mm plate. PLCopen stays.", lex)).toBe(
      "Two P L Cs run Twin-cat three, not Twin-cat 2, on a 10 millimetres plate. PLCopen stays.",
    );
    expect(applyLexicon("MM and mm", new Map([["mm", "millimetres"]]))).toBe("millimetres and millimetres");
    expect(applyLexicon("a plc", new Map([["PLC", "P L C"]]))).toBe("a plc");
  });

  it("says an entry's explanation at the first mention only, across a whole lesson", () => {
    expect(splitGloss("wee-volver, like revolver with a W")).toEqual({ say: "wee-volver", gloss: "like revolver with a W" });
    expect(splitGloss("sill (safety integrity level)")).toEqual({ say: "sill", gloss: "safety integrity level" });
    expect(splitGloss("E L nineteen eighteen, twenty-two hundred")).toEqual({ say: "E L nineteen eighteen, twenty-two hundred" });
    const lex = new Map([["Wevolver", "wee-volver, like revolver with a W"]]);
    expect(applyLexicon("The Wevolver guide says so. Wevolver again, and Wevolver.", lex)).toBe(
      "The wee-volver, like revolver with a W, guide says so. wee-volver again, and wee-volver.",
    );
    const script = lessonScript("## One\n\nThe Wevolver guide.\n\n## Two\n\nWevolver again.\n", "T", lex);
    const spoken = script.parts.map((p) => p.text).join(" ");
    expect(spoken.match(/revolver with a W/g)).toHaveLength(1);
    expect(spoken).toContain("wee-volver again");
  });

  it("reads standards' numbers the way engineers say them", () => {
    expect(standardNumbers("IEC 61131-3 and IEC 61508, ISO 26262, EN 50128, ISO/IEC/IEEE 29148.")).toBe(
      "IEC sixty-one one thirty-one, part 3 and IEC sixty-one five oh eight, ISO twenty-six two sixty-two, EN fifty one twenty-eight, ISO/IEC/IEEE twenty-nine one forty-eight.",
    );
    expect(standardNumbers("It cost 61131 pounds; ISO 9001 stays.")).toBe("It cost 61131 pounds; ISO 9001 stays.");
  });

  it("says a year the way people do", () => {
    expect([1992, 1905, 1900, 1066, 2000, 2008, 2010, 2026].map(yearWords)).toEqual([
      "nineteen ninety-two",
      "nineteen oh five",
      "nineteen hundred",
      "ten sixty-six",
      "two thousand",
      "two thousand and eight",
      "twenty ten",
      "twenty twenty-six",
    ]);
  });

  it("reads numbers as years where the text says it's a date, and leaves amounts alone", () => {
    const said = (t: string) => spokenYears(t);
    expect(said("Founded in 1992, it was sold on 23 November 2008 and again in March 2019.")).toBe(
      "Founded in nineteen ninety-two, it was sold on 23 November two thousand and eight and again in March twenty nineteen.",
    );
    expect(said("Published November 23, 1992. See Smith (1987).")).toBe("Published November 23, nineteen ninety-two. See Smith (nineteen eighty-seven).");
    expect(said("Since 2015, and by the early 1960s, from 1939–1945, the 1990–95 boom, between 1914 and 1918.")).toBe(
      "Since twenty fifteen, and by the early nineteen sixties, from nineteen thirty-nine to nineteen forty-five, the nineteen ninety to ninety-five boom, between nineteen fourteen and nineteen eighteen.",
    );
    // Amounts, speeds, money and plain counts stay numbers.
    for (const t of ["It runs by 2000 rpm.", "Cut in 1500 mm lengths.", "From 1500 to 1600 rpm.", "It costs £1992.", "We sold 1992 units.", "A 1,992 total.", "Rated 1200 W in 1200 units.", "ISO 9001 applies.", "There were 1992 entries.", "1990 and 95 people"])
      expect(said(t)).toBe(t);
  });

  it("reads dates in figures as dates, day first", () => {
    const said = (t: string) => pronounce(t);
    expect(said("Born 14/03/1992, moved 1/2/2008.")).toBe("Born the fourteenth of March nineteen ninety-two, moved the first of February two thousand and eight.");
    expect(said("Due 14-03-2026 or 14.03.2026; logged 2026-03-14.")).toBe(
      "Due the fourteenth of March twenty twenty-six or the fourteenth of March twenty twenty-six; logged the fourteenth of March twenty twenty-six.",
    );
    expect(said("Signed 03/14/1992 (month first: no 14th month).")).toBe("Signed the fourteenth of March nineteen ninety-two (month first: no 14th month).");
    expect(said("On 14/3/92.")).toBe("On the fourteenth of March ninety-two.");
    expect(said("On 14th March 1992 and 3 May, then March 14, 1992.")).toBe(
      "On the fourteenth of March nineteen ninety-two and the third of May, then March the fourteenth, nineteen ninety-two.",
    );
    // Not dates: impossible days or months, versions, fractions, amounts.
    for (const t of ["Ratio 32/13/2020 is odd.", "Version 1.2.20 shipped.", "Use 3/4 of it.", "Set 14/03 aside.", "March 5 mm.", "May 2 people come?"]) expect(spokenDates(t)).toBe(t);
  });

  it("pronounces in one step for any spoken text, leaving letter names to the voice", () => {
    expect(pronounce("The EtherCAT drive on the Z axis meets IEC 61508.", new Map([["EtherCAT", "Ether-cat"]]))).toBe(
      "The Ether-cat drive on the Z axis meets IEC sixty-one five oh eight.",
    );
    expect(pronounce("Nothing to change here.")).toBe("Nothing to change here.");
  });

  it("applies the lexicon in the script, and gives a recording its cadence", () => {
    const script = lessonScript("# Title\n\n## One\nFirst sentence here. Second, with a comma, here.\n\nNew paragraph about a PLC.\n\n## Two\nLast one.\n", "Title", new Map([["PLC", "P L C"]]));
    expect(script.parts.map((p) => p.text)).toContain("New paragraph about a P L C.");
    const pieces = narrationPieces(script);
    expect(pieces.map((p) => [p.text, p.pause])).toEqual([
      ["Title.", PAUSES.section],
      ["One.", PAUSES.heading],
      ["First sentence here.", PAUSES.sentence],
      ["Second, with a comma, here.", PAUSES.paragraph],
      ["New paragraph about a P L C.", PAUSES.section],
      ["Two.", PAUSES.heading],
      ["Last one.", PAUSES.paragraph],
    ]);
  });

  it("gives every block of the text, each tied to the part it is when spoken (for the reading view)", () => {
    const body = "# Title\n\n## One\nFirst para.\nSame para.\n\n- Item.\n\n## Try it\n```\nx = 1\n```\nDo it.\n\n## Quiz\n1. Q?\n   **Answer:** A.\n";
    const s = lessonScript(body, "Title");
    expect(s.blocks.map((b) => [b.source, b.part, b.heading ?? null])).toEqual([
      ["# Title", 0, 1],
      ["## One", 1, 2],
      ["First para.\nSame para.", 2, null],
      ["- Item.", 3, null],
      ["## Try it", null, 2],
      ["```\nx = 1\n```", null, null],
      ["Do it.", null, null],
      ["## Quiz", 4, 2],
      ["1. Q?", 5, null],
      ["   **Answer:** A.", 6, null],
    ]);
    // Every spoken part has exactly one block, in order.
    expect(s.blocks.filter((b) => b.part !== null).map((b) => b.part)).toEqual(s.parts.map((_, i) => i));
    expect(narrationPieces(s).map((p) => p.part)).toEqual([0, 1, 2, 2, 3, 4, 5, 6]);
  });

  it("shows figures without reading them, and reads each caption in its place", () => {
    const body = [
      "# Title",
      "",
      "## One",
      "The frame passes every drive.",
      "",
      "![Four drives on one cable](https://upload.wikimedia.org/x.png)",
      "",
      "> **Figure 1. One frame, four drives.** A cable runs through four drives in a line; the frame",
      "> goes out through each and comes back.",
      "",
      "```mermaid",
      "flowchart LR",
      "  A --> B",
      "```",
      "> **Diagram 2. The loop.** A box marked A with an arrow to B.",
      "",
      "| Bus | Cycle |",
      "| --- | --- |",
      "| EtherCAT | 100 µs |",
      "",
      "> **Table 1. Cycle times.** EtherCAT is the fastest of the three.",
      "",
      "> An ordinary quote is read as it is.",
    ].join("\n");
    const s = lessonScript(body, "Title");
    expect(s.blocks.map((b) => [b.figure ?? null, b.part !== null])).toEqual([
      [null, true],
      [null, true],
      [null, true],
      ["image", false],
      ["caption", true],
      ["diagram", false],
      ["caption", true],
      ["table", false],
      ["caption", true],
      [null, true],
    ]);
    const said = s.parts.map((p) => p.text);
    expect(said).toContain("Figure 1. One frame, four drives. A cable runs through four drives in a line; the frame goes out through each and comes back.");
    expect(said).toContain("Table 1. Cycle times. EtherCAT is the fastest of the three.");
    expect(said.join(" ")).not.toMatch(/flowchart|100 µs|wikimedia/);
  });

  it("finds the part playing, and estimates part starts for old recordings", () => {
    expect(partAt([0, 4, 10], 0)).toBe(0);
    expect(partAt([0, 4, 10], 9.9)).toBe(1);
    expect(partAt([0, 4, 10], 60)).toBe(2);
    const marks = estimateMarks([{ section: 0, text: "one two" }, { section: 0, text: "three four five six seven eight" }], 100);
    expect(marks[0]).toBe(0);
    expect(marks[1]).toBeCloseTo(33.3, 0);
  });
});
