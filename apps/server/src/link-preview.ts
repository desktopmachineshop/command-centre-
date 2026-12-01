import { extractPage, safeFetch, type SafeFetchOptions } from "@cc/research";
import { Hono } from "hono";

/** What a link card on the Today page shows about a URL in a to-do. */
export interface LinkPreview {
  url: string;
  host: string;
  title: string | null;
  description: string | null;
  siteName: string | null;
}

const host = (u: URL) => u.hostname.replace(/^www\./, "");

/**
 * Looks up a link's page title for its card, through the research tools' safe fetch (public
 * addresses only, small and quick). Never throws: a page that can't be read still gets a card,
 * just without a title. Results are kept for a day, failures for an hour.
 */
export class LinkPreviews {
  private cache = new Map<string, { at: number; value: LinkPreview }>();
  constructor(
    private fetchOptions: SafeFetchOptions = {},
    private now: () => number = Date.now,
  ) {}

  async get(raw: string): Promise<LinkPreview | null> {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return null;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const key = url.toString();
    const hit = this.cache.get(key);
    const ttl = hit?.value.title ? 86_400_000 : 3_600_000;
    if (hit && this.now() - hit.at < ttl) return hit.value;

    const value: LinkPreview = { url: key, host: host(url), title: null, description: null, siteName: null };
    try {
      const res = await safeFetch(key, { maxBytes: 400_000, timeoutMs: 8_000, ...this.fetchOptions });
      if (res.status < 400 && /html/i.test(res.contentType)) {
        const page = extractPage(res.text, res.url, { maxText: 0, maxLinks: 0 });
        value.title = page.title?.slice(0, 200) ?? null;
        value.description = page.description?.slice(0, 300) ?? null;
        value.siteName = page.siteName?.slice(0, 80) ?? null;
      }
    } catch {
      // Unreachable, private or not a web page: the card shows the address alone.
    }
    if (this.cache.size > 500) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, { at: this.now(), value });
    return value;
  }
}

/** GET /link-preview?url=…, behind the admin check. */
export function linkPreviewRoutes(previews: LinkPreviews) {
  const app = new Hono();
  app.get("/link-preview", async (c) => {
    const url = c.req.query("url") ?? "";
    if (url.length > 2_000) return c.json({ error: "url too long" }, 400);
    const p = await previews.get(url);
    if (!p) return c.json({ error: "url must be an http(s) address" }, 400);
    c.header("cache-control", "private, max-age=3600");
    return c.json(p);
  });
  return app;
}
