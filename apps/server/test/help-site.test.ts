import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HELP_CSP } from "../src/http/help-site";
import { ADMIN, DB_URL, makeServer, resetDatabase } from "./helpers";

const FAST = { ln: 10, r: 8, p: 1 };

// The in-app help at /help: the packaged docs (scripts/help-site.sh), for signed-in users only.
describe.skipIf(!DB_URL)("help site", () => {
  let ctx: Awaited<ReturnType<typeof makeServer>>;
  let cookie: string;

  beforeAll(async () => {
    const site = mkdtempSync(join(tmpdir(), "cc-help-"));
    mkdirSync(join(site, "topics", "work"), { recursive: true });
    writeFileSync(join(site, "index.html"), "<!doctype html><title>Command Centre overview</title>");
    writeFileSync(join(site, "topics", "work", "approvals.html"), "<!doctype html><title>Approvals</title>");
    writeFileSync(join(site, "_theme.css"), "body{}");
    const dist = mkdtempSync(join(tmpdir(), "cc-dist-"));
    writeFileSync(join(dist, "index.html"), "<!doctype html><title>cc app</title>");
    await resetDatabase(DB_URL!);
    ctx = await makeServer({ env: { HELP_SITE_DIR: site, WEB_DIST_DIR: dist }, overrides: { scrypt: FAST } });
    const res = await ctx.server.app.request("/api/auth/setup", {
      method: "POST",
      headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" },
      body: JSON.stringify({ email: "dave@example.com", name: "Dave", password: "correct horse battery" }),
    });
    expect(res.status).toBe(201);
    cookie = res.headers.getSetCookie().find((c) => c.startsWith("cc_session="))!.split(";")[0]!;
  });
  afterAll(() => ctx?.server.stop());

  const get = (path: string, headers: Record<string, string> = {}) => ctx.server.app.request(path, { headers });

  it("sends anyone not signed in to the app's sign-in, and shows them nothing", async () => {
    for (const path of ["/help/", "/help/topics/work/approvals.html", "/help/_theme.css", "/help/missing.html"]) {
      const res = await get(path);
      expect(res.status, path).toBe(302);
      expect(res.headers.get("location"), path).toBe("/");
      expect(await res.text(), path).not.toContain("Approvals");
    }
    // A forged or expired cookie is no better.
    expect((await get("/help/", { cookie: "cc_session=not-a-real-session-token-000000000000000000" })).status).toBe(302);
    // The admin token is for the API, not for pages.
    expect((await get("/help/", { authorization: `Bearer ${ADMIN}` })).status).toBe(302);
  });

  it("serves the pages to a signed-in user, with no scripts allowed", async () => {
    const page = await get("/help/topics/work/approvals.html", { cookie });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("<title>Approvals</title>");
    expect(page.headers.get("content-type")).toMatch(/^text\/html/);
    expect(page.headers.get("content-security-policy")).toBe(HELP_CSP);
    expect(HELP_CSP).toContain("script-src 'none'");
    expect(page.headers.get("cache-control")).toBe("no-cache");

    const front = await get("/help/", { cookie });
    expect(front.status).toBe(200);
    expect(await front.text()).toContain("Command Centre overview");
    expect((await get("/help/_theme.css", { cookie })).headers.get("content-type")).toMatch(/^text\/css/);
  });

  it("answers a missing page with a 404, not the app", async () => {
    const res = await get("/help/topics/nowhere.html", { cookie });
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("cc app");
    // Nothing outside the help folder, however the path is spelt.
    for (const path of ["/help/%2e%2e/%2e%2e/etc/passwd", "/help/..%2f..%2fetc%2fpasswd", "/help/%2e%2e%2f%2e%2e%2fetc%2fpasswd"]) {
      const out = await get(path, { cookie });
      expect(await out.text(), path).not.toContain("root:");
    }
  });

  it("redirects /help to /help/", async () => {
    const res = await get("/help", { cookie });
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("/help/");
  });
});

describe.skipIf(!DB_URL)("help site, not installed", () => {
  it("says so instead of serving the app", async () => {
    await resetDatabase(DB_URL!);
    const ctx = await makeServer({ overrides: { scrypt: FAST } });
    try {
      const res = await ctx.server.app.request("/api/auth/setup", {
        method: "POST",
        headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json" },
        body: JSON.stringify({ email: "dave@example.com", name: "Dave", password: "correct horse battery" }),
      });
      const cookie = res.headers.getSetCookie().find((c) => c.startsWith("cc_session="))!.split(";")[0]!;
      const page = await ctx.server.app.request("/help/", { headers: { cookie } });
      expect(page.status).toBe(404);
      expect(await page.text()).toMatch(/HELP_SITE_DIR/);
    } finally {
      await ctx.server.stop();
    }
  });
});
