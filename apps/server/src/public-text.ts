/**
 * What the server takes out of text before it goes on a GitHub issue or comment, which anyone may
 * be able to read (and whose edit history keeps what was first posted). The agent is told to write
 * a clean version itself; this is the check that doesn't depend on it having done so.
 *
 * Out: names of contacts, customers and suppliers (Odoo's contacts and the brain's people notes),
 * email addresses, phone numbers, postcodes, money, order, quote and invoice references, and
 * credentials. What an agent's run cost stays: the Software Lead's cost findings are about that.
 */

export interface PublicText {
  text: string;
  /** What was taken out and how often, e.g. { name: 2, amount: 1 }. Never the text itself. */
  removed: Record<string, number>;
}

/** Names that are never private: Dave's own businesses, and the services and carriers the app works with. */
const KEEP = new Set(
  [
    "Dave", "Command Centre", "Desktop Machine Shop", "desktopmachineshop", "DMS", "DMSid", "OpenV", "OpenD", "openGym", "3dpandme", "Personal",
    "Amazon", "Anthropic", "Apple", "ChatGPT", "Chrome", "Claude", "Claude Code", "Cloudflare", "Codex", "eBay", "ElevenLabs", "Etsy", "Facebook", "Gemini", "GitHub",
    "Gmail", "Google", "Instagram", "LinkedIn", "Linux", "Meta", "Microsoft", "Notion", "Odoo", "OdooBot", "OpenAI", "OpenRouter", "PayPal", "Postgres", "Railway", "Reddit",
    "Sendcloud", "Shopify", "Stripe", "TikTok", "Windows", "X", "YouTube", "DHL", "DPD", "Evri", "FedEx", "Parcelforce", "Royal Mail", "UPS",
    // Contacts Odoo creates itself, and one-word contacts that are ordinary words.
    "Administrator", "Admin", "Contact", "Company", "Customer", "Delivery", "Guest", "Invoice", "Order", "Portal", "Public", "Public user", "Supplier", "Support", "Test", "User", "Vendor", "Website",
    "Default User Template", "Portal User Template",
  ].map((n) => n.toLowerCase()),
);

const COMPANY_SUFFIX = /[\s,]+(?:ltd|limited|llp|llc|plc|inc|corp|gmbh|b\.?v|s\.?a|s\.?r\.?l|pty|co)\.?$/i;

/** A contact's name as people write it: no "(customer)", no "Ltd". Null when it is too short, or not private. */
function plainName(raw: string): string | null {
  let name = raw.replace(/\s*[([].*$/, "").replace(/\s+/g, " ").trim();
  while (COMPANY_SUFFIX.test(name)) name = name.replace(COMPANY_SUFFIX, "");
  if (name.length < 3 || (name.match(/\p{L}/gu)?.length ?? 0) < 2 || name.includes("@") || KEEP.has(name.toLowerCase())) return null;
  return name;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Finds a name however it is written. Several words match in any case and joined by anything ("Jane
 * Doe", "jane-doe.md"); a single word only as it is spelt, since many are ordinary words in lower case.
 */
function namePattern(name: string): RegExp {
  const words = name.split(/[\s_-]+/).filter(Boolean);
  const suffix = "(?:,?\\s+(?:ltd|limited|llp|llc|plc|inc|gmbh)\\b)?";
  return new RegExp(`(?<![\\p{L}\\p{N}])${words.map(escape).join("[\\s_-]+")}${suffix}(?![\\p{L}\\p{N}])`, words.length > 1 ? "giu" : "gu");
}

const SECRETS = [
  /\b(?:sk|pk|rk|whsec)[-_][A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+/g,
  /(?<=\bBearer\s)[\w.~+/=-]{16,}/gi,
  /(?<=[?&](?:access_token|token|key|api_key|apikey|sig|signature|code|secret|password)=)[^&\s"'`)<>]+/gi,
];
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}/g;
const PHONE = /(?<![\w./-])(?:\+|0)\d[\d ()-]{7,16}\d(?![\w-])/g;
const POSTCODE = /\b[A-Z]{1,2}\d[A-Z\d]? \d[A-Z]{2}\b/g;
/** Odoo's own numbers (S00042, P00042, INV/2026/00042, WH/OUT/00042), "order 1042" and record ids ("partner 28"). */
const REFERENCES = [
  /\b(?:SO|PO|S|P)\d{4,6}\b/g,
  /\b(?:R?INV|R?BILL|WH)\/[\w/-]*\d/g,
  /(?<=\b(?:order|quote|quotation|invoice|RFQ|PO)s?\s(?:(?:no\.?|number|ref)\s)?#?)\d{3,}\b/gi,
  /(?<=\b(?:partner|customer|contact|vendor|supplier)(?:_id)?(?:\s(?:id\s)?#?|=|:\s?))\d+\b/gi,
];
const NUMBER = "\\d+(?:,\\d{3})*(?:\\.\\d+)?";
const MONEY = new RegExp(`(?:(?:\\b(?:US|AU|CA))?[$£€]|\\b(?:GBP|EUR|USD)) ?${NUMBER}(?: ?[km]\\b)?(?: ?[-–] ?[$£€]?${NUMBER})?|\\b${NUMBER} ?(?:GBP|EUR|USD|pounds|euros|dollars)\\b`, "gi");

/** A sentence about what the agents' runs cost, and one about trade: an amount stays only in the first. */
const RUN_COST = /\b(?:runs?|sessions?|tokens?|turns?|(?:total_)?cost_usd)\b/i;
const TRADE =
  /\b(?:quot\w*|orders?|invoices?|bills?|rfqs?|suppliers?|vendors?|customers?|contacts?|buyers?|clients?|pric(?:e|es|ed|ing)|units?|parts?|per (?:item|piece|kg|metre|m|hour)|deliver\w*|shipp\w*|postage|refund\w*|paid|pay|payments?|sales?|sold|stock|purchas\w*|production|print|batch|runs? of)\b/i;

function sentenceAt(text: string, at: number): string {
  const before = text.slice(0, at);
  const start = Math.max(before.lastIndexOf("\n"), ...[". ", "! ", "? "].map((s) => before.lastIndexOf(s)));
  const end = text.slice(at).search(/[.!?]\s|\n/);
  return text.slice(start + 1, end < 0 ? undefined : at + end);
}

function inCode(text: string, at: number): boolean {
  const before = text.slice(0, at);
  if ((before.match(/```/g)?.length ?? 0) % 2) return true;
  return ((before.slice(before.lastIndexOf("\n") + 1).match(/`/g)?.length ?? 0) % 2) === 1;
}

/** `text` with everything private taken out, each piece replaced by what it was: [name], [amount], [email]… */
export function publicText(text: string, names: readonly string[] = []): PublicText {
  const removed: Record<string, number> = {};
  let out = text;
  const take = (kind: string, pattern: RegExp, only?: (match: string, at: number, whole: string) => boolean) => {
    out = out.replace(pattern, (...args) => {
      const match = args[0] as string;
      // (match, …groups, offset, whole): these patterns have no capturing groups.
      if (only && !only(match, args[1] as number, args[2] as string)) return match;
      removed[kind] = (removed[kind] ?? 0) + 1;
      return `[${kind}]`;
    });
  };

  for (const p of SECRETS) take("secret", p);
  take("email", EMAIL);
  take("phone", PHONE, (m) => {
    const digits = m.replace(/\D/g, "").length;
    return digits >= 10 && digits <= 15;
  });
  take("postcode", POSTCODE);
  for (const p of REFERENCES) take("reference", p);
  take("amount", MONEY, (m, at, whole) => {
    if (/^\$\d+$/.test(m) && inCode(whole, at)) return false; // a SQL or shell placeholder ($1)
    const sentence = sentenceAt(whole, at);
    return !(/\$|USD/i.test(m) && RUN_COST.test(sentence) && !TRADE.test(sentence));
  });

  // Longest first, so "Jane Doe Engineering" goes whole rather than leaving "Engineering".
  const plain = [...new Set(names.map(plainName).filter((n): n is string => !!n))].sort((a, b) => b.length - a.length);
  const shortened = new Set<string>();
  for (const name of plain) {
    const before = removed.name ?? 0;
    take("name", namePattern(name));
    // Named in full once, then "Jane said…": the first word goes too, in this text.
    const first = name.split(/[\s_-]+/)[0]!;
    if ((removed.name ?? 0) > before && first !== name && first.length > 3 && !KEEP.has(first.toLowerCase())) shortened.add(first);
  }
  for (const first of shortened) take("name", namePattern(first));
  return { text: out, removed };
}

/** The notes that are about a person or a company: `people/…` in the brain or in a business's folder. */
const PEOPLE_NOTE = /(?:^|\/)(?:people|customers|suppliers)\/([^/]+)\.md$/i;

/** The name a people note goes by: its title, and its file name ("jane-doe"). */
export function namesOfNote(path: string, title: string): string[] {
  const file = PEOPLE_NOTE.exec(path)?.[1];
  if (!file || /^readme$/i.test(file)) return [];
  // A one-word file name is lower case, so it only says something with its capital: "spindles" → "Spindles".
  return [title, file.includes("-") ? file.replace(/-/g, " ") : file[0]!.toUpperCase() + file.slice(1)];
}

/**
 * The names to keep off GitHub, read at most every `ttlMs`. If they can't be read, the last list
 * is used; if there has been none, it throws, so nothing is posted unchecked.
 */
export function privateNames(sources: (() => Promise<string[]>)[], ttlMs = 10 * 60_000, now: () => number = Date.now): () => Promise<string[]> {
  let last: { at: number; names: string[] } | undefined;
  return async () => {
    if (last && now() - last.at < ttlMs) return last.names;
    try {
      last = { at: now(), names: (await Promise.all(sources.map((read) => read()))).flat() };
    } catch (err) {
      if (!last) {
        throw new Error(
          `Nothing was sent to GitHub: the text couldn't be checked for customer and supplier names (${(err as Error).message}). Leave it in the brain's issue log and file it on a later run.`,
        );
      }
      console.warn(`[code] using the last list of private names: ${(err as Error).message}`);
    }
    return last.names;
  };
}
