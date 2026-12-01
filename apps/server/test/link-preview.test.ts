import { fetchTransport } from "@cc/research";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { LinkPreviews, linkPreviewRoutes } from "../src/link-preview";

/** A tiny web: one page with a title, one that fails. */
function web() {
  let hits = 0;
  const fetch: typeof globalThis.fetch = async (input) => {
    hits++;
    const url = new URL(input.toString());
    if (url.pathname === "/checkin")
      return new Response(`<html><head><title>Online check-in | Aer Lingus</title><meta property="og:site_name" content="Aer Lingus"></head><body>Hi</body></html>`, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    return new Response("nope", { status: 500, headers: { "content-type": "text/plain" } });
  };
  return { fetch, hits: () => hits };
}

describe("link previews", () => {
  const make = () => {
    const w = web();
    const lookup = async (host: string) => (host === "intranet.example.com" ? ["10.0.0.5"] : ["93.184.216.34"]);
    return { w, previews: new LinkPreviews({ transport: fetchTransport(w.fetch), lookup }) };
  };

  it("reads a page's title and site name, and remembers it", async () => {
    const { w, previews } = make();
    const p = await previews.get("https://webcheckin.aerlingus.com/checkin");
    expect(p).toMatchObject({ host: "webcheckin.aerlingus.com", title: "Online check-in | Aer Lingus", siteName: "Aer Lingus" });
    await previews.get("https://webcheckin.aerlingus.com/checkin");
    expect(w.hits()).toBe(1);
  });

  it("still gives a card, without a title, for a page it can't read or won't fetch", async () => {
    const { w, previews } = make();
    expect(await previews.get("https://example.com/broken")).toMatchObject({ host: "example.com", title: null });
    expect(await previews.get("http://intranet.example.com/secret")).toMatchObject({ title: null });
    expect(w.hits()).toBe(1); // the private address was never fetched
    expect(await previews.get("ftp://example.com/x")).toBeNull();
    expect(await previews.get("not a url")).toBeNull();
  });

  it("answers GET /link-preview", async () => {
    const app = new Hono().route("/api", linkPreviewRoutes(make().previews));
    const ok = await app.request(`/api/link-preview?url=${encodeURIComponent("https://webcheckin.aerlingus.com/checkin")}`);
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { title: string }).title).toBe("Online check-in | Aer Lingus");
    expect((await app.request("/api/link-preview?url=javascript:alert(1)")).status).toBe(400);
  });
});
