import { speechPieces } from "./sentences";
import { speakable } from "./speakable";

/**
 * Lessons as speech (the Learning page, apps/server/src/learning-audio.ts): which parts are
 * spoken, how terms are pronounced (a lexicon kept in the brain), and the pauses that give a
 * recording its cadence. Pure and dependency-free, so the PWA imports it too (`@cc/voice/lesson`).
 */

/** One paragraph to speak, and the section it belongs to. `heading` marks a section or sub-heading. */
export type Part = { section: number; text: string; heading?: boolean };
/**
 * One block of a lesson's text as written (a heading, paragraph, list item or code block), and the
 * spoken part it is, if any: the reading view shows blocks, the recording says parts, so the two
 * can follow each other.
 */
export type Block = { source: string; part: number | null; heading?: number; figure?: "image" | "diagram" | "table" | "caption" };
export type Script = { sections: { title: string; first: number }[]; parts: Part[]; blocks: Block[] };

/** Term → how to say it, e.g. "EtherCAT" → "Ether-cat". */
export type Lexicon = Map<string, string>;

/** Sections that are for reading, not listening: exercises with code and the source list. */
const UNSPOKEN = /^(try it|exercises?|sources|references|further reading)\b/i;

/** Whether a "## " section is for reading only (exercises, sources), so the recording leaves it out. */
export const readingOnly = (heading: string) => UNSPOKEN.test(heading.trim());

/**
 * A figure's caption: a quote that starts "**Figure 2.**" (or Table, Diagram). It follows the
 * picture, diagram or table and says what it shows, so it is what a listener hears in its place.
 */
export const CAPTION = /^\s{0,3}>\s*\*\*(figure|table|diagram|chart)\s+\d+/i;
const IMAGE_LINE = /^\s*!\[[^\]]*\]\([^)]*\)\s*$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/**
 * The pronunciation note's entries: `- Term: how to say it` lines (or `| Term | Say |` table
 * rows), anywhere except under a "To check" heading, which lists terms not yet settled. Pure.
 */
export function parseLexicon(body: string): Lexicon {
  const out: Lexicon = new Map();
  let skip = false;
  for (const line of body.replace(/<!--[\s\S]*?-->/g, "").split("\n")) {
    const h = /^\s*#{1,6}\s+(.*)$/.exec(line);
    if (h) {
      skip = /^to check\b/i.test(h[1]!.trim());
      continue;
    }
    if (skip) continue;
    const item = /^\s*[-*]\s+`?([^`:|]+?)`?\s*:\s+(.+?)\s*$/.exec(line);
    const row = /^\s*\|\s*`?([^`|]+?)`?\s*\|\s*([^|]+?)\s*\|\s*$/.exec(line);
    const [term, say] = item ? [item[1]!, item[2]!] : row ? [row[1]!, row[2]!] : [];
    if (!term || !say || /^-+$/.test(say) || /^(term|say|word)$/i.test(term)) continue;
    out.set(term.trim(), say.trim().replace(/^["']|["']$/g, ""));
  }
  return out;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * An entry's respelling and, apart from it, any explanation it carries ("wee-volver, like revolver
 * with a W", "sill (safety integrity level)"): the explanation is said the first time only. Commas
 * on their own are pauses ("E L nineteen eighteen, twenty-two hundred"), not explanations. Pure.
 */
export function splitGloss(say: string): { say: string; gloss?: string } {
  const m =
    /^(.*?\S)\s*([,;:\u2013\u2014]|\s-)\s*((?:like|as in|as|rhymes with|short for|stands for|meaning|which|that is|i\.e\.|e\.g\.)\b.*)$/i.exec(say) ??
    /^(.*?\S)\s*\(([^)]*)\)\s*$/.exec(say);
  if (!m) return { say };
  const gloss = (m.length === 4 ? m[3] : m[2])!.trim();
  return gloss ? { say: m[1]!.trim(), gloss } : { say };
}

/**
 * Says each lexicon term its way, whole words only (a plural "s" kept), longest terms first so
 * "TwinCAT 3" wins over "TwinCAT". A term with a capital matches its case exactly; an all
 * lower-case term matches any case. An entry's explanation ("…, like revolver with a W") is said
 * only at the term's first mention: `said` remembers the terms already explained, so a whole lesson
 * passes one set through every paragraph. Pure apart from `said`.
 */
export function applyLexicon(text: string, lexicon: Lexicon | undefined, said: Set<string> = new Set()): string {
  if (!lexicon?.size) return text;
  let out = text;
  for (const term of [...lexicon.keys()].sort((a, b) => b.length - a.length)) {
    const { say, gloss } = splitGloss(lexicon.get(term)!);
    const flags = /[A-Z]/.test(term) ? "g" : "gi";
    out = out.replace(new RegExp(`(?<![\\w-])${escape(term)}(s?)(?![\\w-])`, flags), (m: string, s: string, at: number, all: string) => {
      if (!gloss || said.has(term)) return `${say}${s}`;
      said.add(term);
      // A comma closes the aside unless the sentence already pauses or ends there.
      return `${say}${s}, ${gloss}${/^\s*(?:[,.;:!?)\u2013\u2014]|$)/.test(all.slice(at + m.length)) ? "" : ","}`;
    });
  }
  return out;
}

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
/** "61" → "sixty-one", "08" → "oh eight". */
const pair = (d: string): string => {
  const n = Number(d);
  if (d.length === 2 && d[0] === "0") return `oh ${ONES[n]}`;
  if (n < 20) return ONES[n]!;
  return `${TENS[Math.floor(n / 10)]}${n % 10 ? `-${ONES[n % 10]}` : ""}`;
};
/** "131" → "one thirty-one", "508" → "five oh eight". */
const triple = (d: string) => `${ONES[Number(d[0])]} ${pair(d.slice(1))}`;

/**
 * Standards' numbers the way engineers say them, not as amounts: "IEC 61131-3" is "I E C
 * sixty-one one thirty-one, part 3", not "sixty-one thousand one hundred and thirty-one".
 * Five-digit numbers after a standards body (IEC, ISO, EN, IEEE, DIN, BS, UL, ASTM, ANSI, VDI) or
 * joined to one ("ISO/IEC/IEEE 29148"). Pure.
 */
export function standardNumbers(text: string): string {
  return text.replace(/\b((?:IEC|ISO|EN|IEEE|DIN|BS|UL|ASTM|ANSI|VDI)(?:\/(?:IEC|ISO|EN|IEEE|DIN))*)[ -](\d{5})(?:-(\d{1,2}))?\b/g, (_m, body: string, n: string, part?: string) => {
    const said = `${pair(n.slice(0, 2))} ${triple(n.slice(2))}`;
    return `${body} ${said}${part ? `, part ${part}` : ""}`;
  });
}

/** A year the way people say it: "nineteen ninety-two", "nineteen oh five", "two thousand and eight", "twenty twenty-six". */
export function yearWords(y: number): string {
  if (y === 2000) return "two thousand";
  if (y > 2000 && y < 2010) return `two thousand and ${ONES[y - 2000]}`;
  const hi = pair(String(Math.floor(y / 100)));
  const lo = y % 100;
  return lo === 0 ? `${hi} hundred` : `${hi} ${pair(String(lo).padStart(2, "0"))}`;
}

/** "nineteen ninety" → "nineteen nineties", "nineteen hundred" → "nineteen hundreds". */
const plural = (words: string) => words.replace(/(\w+)$/, (w) => (w.endsWith("y") ? `${w.slice(0, -1)}ies` : `${w}s`));

const MONTH = "January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec";
/** Words that, just before a four-digit number, say it's a year ("in 1992", "since 2008", "May 1945"). */
const YEAR_CUE = new RegExp(
  `(?:\\b(?:${MONTH})\\.?(?: \\d{1,2}(?:st|nd|rd|th)?,?| the [a-z]+(?:-[a-z]+)?,?)?|\\b(?:in|since|by|from|until|till|during|before|after|around|circa|c\\.|ca\\.|early|mid|late|year|summer|winter|spring|autumn|of the year)|\\b\\d{1,2}(?:st|nd|rd|th)? (?:${MONTH})\\.?|\\()\\s*$`,
  "i",
);
/** What, just after a number, makes it a quantity, not a year ("by 2000 rpm", "in 1500 mm"). */
const QUANTITY_AFTER = /^\s*(?:%|°|(?:mm|cm|km|m|kg|g|mg|t|rpm|kW|MW|W|kV|V|mA|A|Hz|kHz|MHz|GHz|ms|µs|µm|nm|Nm|N|bar|psi|lb|lbs|ft|kWh|MWh|GB|MB|TB|px)\b|(?:units?|people|staff|employees|words|hours?|minutes?|seconds?|days?|metres?|meters?|pounds?|dollars?|euros?|times|pieces|parts|rows|lines|steps|items|users|customers|tonnes?|tons?|miles?|feet|cycles|revolutions)\b)/;
const CENTURY_DECADE = "(?:1[1-9]|20)\\d";
const YEAR = `${CENTURY_DECADE}\\d`;
const NUM_EDGE_BEFORE = "(?<![\\d,.£$€#/-])";
const NUM_EDGE_AFTER = "(?![\\d]|[.,]\\d)";

/**
 * Years read as years when the text says it's a date: "in 1992" is "in nineteen ninety-two", not
 * "one thousand nine hundred and ninety-two". A year counts when a date word comes before it (a
 * month, "in", "since", "by", "until", "early", a bracket as in "Smith (1992)"), when it is one end
 * of a span ("1990–1995", "1990–95", "between 1990 and 1995"), or as a decade ("the 1990s").
 * A number followed by a unit or count ("by 2000 rpm", "in 1500 units") is left alone. Pure.
 */
export function spokenYears(text: string): string {
  let out = text.replace(new RegExp(`${NUM_EDGE_BEFORE}\\b(${CENTURY_DECADE})0'?s\\b`, "g"), (_m, d: string) => plural(yearWords(Number(`${d}0`))));
  // Spans: both ends are years when the second follows the first within two centuries.
  out = out.replace(
    new RegExp(`${NUM_EDGE_BEFORE}\\b(${YEAR})(\\s*[–—-]\\s*|\\s+(?:to|and|until|till)\\s+)(${YEAR}|\\d\\d)${NUM_EDGE_AFTER}\\b`, "g"),
    (m, a: string, sep: string, b: string, at: number, all: string) => {
      // "1990-95" is a span; "1990 and 95 people" isn't. Nor is "1500 to 1600 rpm".
      if (b.length === 2 && !/[–—-]/.test(sep)) return m;
      if (QUANTITY_AFTER.test(all.slice(at + m.length, at + m.length + 20))) return m;
      const from = Number(a);
      const to = b.length === 2 ? Math.floor(from / 100) * 100 + Number(b) : Number(b);
      if (to <= from || to - from > 200) return m;
      const joint = /[–—-]/.test(sep) ? " to " : sep;
      return `${yearWords(from)}${joint}${b.length === 2 ? pair(b) : yearWords(to)}`;
    },
  );
  return out.replace(new RegExp(`${NUM_EDGE_BEFORE}\\b(${YEAR})${NUM_EDGE_AFTER}\\b`, "g"), (m, y: string, at: number, all: string) => {
    if (!YEAR_CUE.test(all.slice(Math.max(0, at - 40), at))) return m;
    // The unit may come after the other end of a range ("from 1500 to 1600 rpm").
    const after = all.slice(at + m.length, at + m.length + 30).replace(/^\s*(?:[–—-]|to|and|until|till)\s*\d[\d,.]*/, "");
    if (QUANTITY_AFTER.test(after)) return m;
    return yearWords(Number(y));
  });
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ORDINALS = ["", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth", "sixteenth", "seventeenth", "eighteenth", "nineteenth", "twentieth", "twenty-first", "twenty-second", "twenty-third", "twenty-fourth", "twenty-fifth", "twenty-sixth", "twenty-seventh", "twenty-eighth", "twenty-ninth", "thirtieth", "thirty-first"];
const FULL_MONTH = "January|February|March|April|May|June|July|August|September|October|November|December";
const monthIndex = (name: string) => MONTHS.findIndex((m) => m.slice(0, 3).toLowerCase() === name.slice(0, 3).toLowerCase());

/** A date as it's said: "the fourteenth of March nineteen ninety-two". */
const sayDate = (day: number, month: number, year?: string) =>
  `the ${ORDINALS[day]} of ${MONTHS[month - 1]}${year ? ` ${year.length === 2 ? pair(year) : yearWords(Number(year))}` : ""}`;

/**
 * Dates written in figures read as dates: "14/03/1992" (also 14-03-1992, 14.03.1992, 14/3/92) is
 * "the fourteenth of March nineteen ninety-two", day first the UK way unless only month-first makes
 * sense (03/14/1992); "1992-03-14" likewise. Day-and-month names are said the same way: "14 March"
 * and "14th March" as "the fourteenth of March", "March 14" as "March the fourteenth". Anything that
 * isn't a real day and month is left alone. Pure.
 */
export function spokenDates(text: string): string {
  let out = text.replace(/(?<![\d/.-])(\d{4})-(\d{2})-(\d{2})(?![\d/-]|\.\d)/g, (m, y: string, mo: string, d: string) => {
    const [day, month] = [Number(d), Number(mo)];
    return day >= 1 && day <= 31 && month >= 1 && month <= 12 && /^(1[1-9]|20)/.test(y) ? sayDate(day, month, y) : m;
  });
  out = out.replace(/(?<![\d/.-])(\d{1,2})([/.-])(\d{1,2})\2(\d{4}|\d{2})(?![\d/-]|\.\d)/g, (m, a: string, sep: string, b: string, y: string) => {
    // Two-digit years only with slashes: "1.2.20" is more likely a version than a date.
    if (y.length === 2 && sep !== "/") return m;
    let [day, month] = [Number(a), Number(b)];
    if (month > 12 && day <= 12) [day, month] = [month, day];
    return day >= 1 && day <= 31 && month >= 1 && month <= 12 ? sayDate(day, month, y) : m;
  });
  out = out.replace(new RegExp(`(?<![\\d/.-])\\b(?:the )?(\\d{1,2})(?:st|nd|rd|th)?(?: of)? (${FULL_MONTH}|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\\b\\.?`, "g"), (m, d: string, mo: string) => {
    const day = Number(d);
    return day >= 1 && day <= 31 ? sayDate(day, monthIndex(mo) + 1) : m;
  });
  return out.replace(new RegExp(`\\b(${FULL_MONTH}|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\\.? (?:the )?(\\d{1,2})(?:st|nd|rd|th)?\\b(?![\\d:.]\\d| ?(?:%|[a-zA-Zµ]))`, "g"), (m, mo: string, d: string) => {
    const day = Number(d);
    return day >= 1 && day <= 31 ? `${MONTHS[monthIndex(mo)]} the ${ORDINALS[day]}` : m;
  });
}

/**
 * Everything the voice should say differently from how it's written, in one step: the
 * pronunciation list (Learning's learning/pronunciation.md), standards' numbers, dates, then years.
 * Accent and letter names ("zed" or "zee") are the voice's own. Used for lessons, Converse replies
 * and anything else read aloud. Pure.
 */
export function pronounce(text: string, lexicon?: Lexicon, said?: Set<string>): string {
  return spokenYears(spokenDates(standardNumbers(applyLexicon(text, lexicon, said))));
}

/**
 * A lesson as a list of spoken paragraphs, by section. The title is the first part; "Try it" and
 * "Sources" are left out (they are for reading); lists are read as one paragraph per item; the
 * lexicon, then standards' numbers, are applied before anything else touches the words.
 *
 * Figures are for the eye: pictures, diagrams (```mermaid) and tables are shown but not read; the
 * caption under each ("> **Figure 2. Title.** What it shows") is read in their place. Pure.
 */
export function lessonScript(body: string, title?: string, lexicon?: Lexicon): Script {
  const lines = body.replace(/\r\n?/g, "\n").replace(/^---\n[\s\S]*?\n---\n/, "").replace(/<!--[\s\S]*?-->/g, "").split("\n");
  const sections: Script["sections"] = [];
  const parts: Part[] = [];
  const blocks: Block[] = [];
  /** Terms whose explanation has been said: only their first mention in the lesson carries it. */
  const said = new Set<string>();
  let skip = false;
  let para: string[] = [];
  /** One block of the text; spoken (a part) when it has words to say outside a reading-only section. */
  const add = (source: string[], say: string[] | null, extra: { heading?: number; figure?: Block["figure"] } = {}) => {
    const src = source.join("\n");
    if (!src.trim()) return;
    let part: number | null = null;
    if (say && !skip) {
      const text = speakable(pronounce(say.join("\n"), lexicon, said), { maxChars: 6000 });
      if (text) {
        if (sections.length === 0) sections.push({ title: title ?? "Introduction", first: parts.length });
        part = parts.length;
        parts.push({ section: sections.length - 1, text, ...(extra.heading ? { heading: true } : {}) });
      }
    }
    blocks.push({ source: src, part, ...(extra.heading ? { heading: extra.heading } : {}), ...(extra.figure ? { figure: extra.figure } : {}) });
  };
  const flush = () => {
    if (para.length) {
      // A paragraph of nothing but pictures is for the eye.
      if (para.every((l) => IMAGE_LINE.test(l))) add(para, null, { figure: "image" });
      else add(para, para);
    }
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = /^\s*(```|~~~)\s*([\w+-]*)/.exec(line);
    if (fence) {
      flush();
      const block = [line];
      for (i++; i < lines.length && !new RegExp(`^\\s*${fence[1]}\\s*$`).test(lines[i]!); i++) block.push(lines[i]!);
      if (i < lines.length) block.push(lines[i]!);
      add(block, null, fence[2] === "mermaid" ? { figure: "diagram" } : {});
      continue;
    }
    const h = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      flush();
      const level = h[1]!.length;
      const heading = h[2]!.trim();
      if (level <= 2) {
        skip = level === 2 && UNSPOKEN.test(heading);
        if (!skip) sections.push({ title: heading, first: parts.length });
      }
      add([line], [`${heading}.`], { heading: level });
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    // A table is shown, not read: its caption says what it shows.
    if (line.includes("|") && lines[i + 1] !== undefined && TABLE_SEP.test(lines[i + 1]!)) {
      flush();
      const table = [line];
      for (i++; i < lines.length && lines[i]!.includes("|") && lines[i]!.trim(); i++) table.push(lines[i]!);
      i--;
      add(table, null, { figure: "table" });
      continue;
    }
    if (CAPTION.test(line)) {
      flush();
      const caption = [line];
      for (; i + 1 < lines.length && /^\s{0,3}>/.test(lines[i + 1]!) && lines[i + 1]!.replace(/^\s{0,3}>\s?/, "").trim(); i++) caption.push(lines[i + 1]!);
      // One sentence may run over several quoted lines.
      add(caption, [caption.map((l) => l.replace(/^\s{0,3}>\s?/, "").trim()).join(" ")], { figure: "caption" });
      continue;
    }
    // A list item or a quiz answer starts a paragraph of its own.
    if (/^\s*([-*+]|\d{1,3}[.)])\s+/.test(line) || /^\s*\*\*answer/i.test(line)) flush();
    para.push(line);
  }
  flush();
  return { sections, parts, blocks };
}

/**
 * Where each spoken part starts in a recording made before recordings kept their own marks:
 * spread by words over its length. Pure.
 */
export function estimateMarks(parts: Part[], seconds: number): number[] {
  const words = parts.map((p) => p.text.split(/\s+/).length + 2); // + a pause's worth
  const total = words.reduce((a, b) => a + b, 0) || 1;
  let at = 0;
  return words.map((w) => {
    const start = (at / total) * seconds;
    at += w;
    return Math.round(start * 10) / 10;
  });
}

/** The part playing at `t` seconds, given each part's start. Pure. */
export function partAt(marks: number[], t: number): number {
  let i = 0;
  for (let j = 0; j < marks.length; j++) if (marks[j]! <= t + 0.05) i = j;
  return i;
}

/** Rough minutes left from part `from` at the voices' pace (165 words a minute). Pure. */
export function minutesLeft(parts: Part[], from: number): number {
  const words = parts.slice(from).reduce((n, p) => n + p.text.split(/\s+/).length, 0);
  return Math.ceil(words / 165);
}

/** Seconds of silence after a piece: the cadence of a narrated lesson. */
export const PAUSES = { sentence: 0.3, paragraph: 0.75, heading: 0.9, section: 1.5 } as const;

/** One sentence of a recording: what to say, the silence after it, and its section. */
export type NarrationPiece = { section: number; part: number; text: string; pause: number };

/**
 * The recording's pieces: each paragraph split into sentences (never mid-sentence at a comma,
 * as live speech does to start sooner), with a short pause after a sentence, a longer one after a
 * paragraph or heading, and the longest before a new section. Pure.
 */
export function narrationPieces(script: Script): NarrationPiece[] {
  const out: NarrationPiece[] = [];
  script.parts.forEach((part, i) => {
    const next = script.parts[i + 1];
    const sentences = speechPieces(part.text, { firstMinChars: 100_000, maxChars: 400 });
    sentences.forEach((text, j) => {
      const last = j === sentences.length - 1;
      const pause = !last
        ? PAUSES.sentence
        : next && next.section !== part.section
          ? PAUSES.section
          : part.heading
            ? PAUSES.heading
            : PAUSES.paragraph;
      out.push({ section: part.section, part: i, text, pause });
    });
  });
  return out;
}
