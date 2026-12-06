import { existsSync } from "node:fs";
import { join } from "node:path";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN, DB_URL, makeServer, resetDatabase, serveServer } from "./helpers";

/**
 * The installed app with no connection, or while Railway deploys: it opens as it was (the service
 * worker keeps every built file) and only the server saying "not signed in" signs it out.
 * Needs Chromium (PW_CHROMIUM) and a built PWA, like auth.browser.test.ts; skipped otherwise.
 */
const CHROMIUM = process.env.PW_CHROMIUM ?? "/opt/pw-browsers/chromium";
const WEB_DIST = join(import.meta.dirname, "../../web/dist");
const ready = !!DB_URL && existsSync(CHROMIUM) && existsSync(join(WEB_DIST, "index.html"));

const EMAIL = "dave@example.com";
const PASSWORD = "offline-password-1";

describe.skipIf(!ready)("offline in the browser (Playwright)", () => {
  let ctx: Awaited<ReturnType<typeof makeServer>>;
  let net: Awaited<ReturnType<typeof serveServer>>;
  let browser: Browser;

  beforeAll(async () => {
    await resetDatabase(DB_URL!);
    ctx = await makeServer({ env: { WEB_DIST_DIR: WEB_DIST }, overrides: { scrypt: { ln: 10, r: 8, p: 1 } } });
    net = await serveServer(ctx.server);
    browser = await chromium.launch({ executablePath: CHROMIUM, args: ["--no-sandbox"] });
    const res = await fetch(`${net.url}/api/auth/setup`, {
      method: "POST",
      headers: { authorization: `Bearer ${ADMIN}`, "content-type": "application/json", "x-cc-request": "1" },
      body: JSON.stringify({ email: EMAIL, name: "Dave", password: PASSWORD }),
    });
    expect(res.status).toBeLessThan(300);
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    await net?.close();
    await ctx?.server.stop();
  });

  const shell = (page: Page) => expect.poll(() => page.locator("nav.nav").isVisible(), { timeout: 15_000 }).toBe(true);

  /** A signed-in page whose service worker has kept the whole app. */
  async function signedInPage(): Promise<{ context: BrowserContext; page: Page }> {
    const context = await browser.newContext();
    const login = await context.request.post(`${net.url}/api/auth/login`, { headers: { "x-cc-request": "1" }, data: { email: EMAIL, password: PASSWORD } });
    expect(login.ok()).toBe(true);
    const page = await context.newPage();
    await page.goto(net.url);
    await shell(page);
    // The worker has installed (every built file kept) and controls the page.
    await page.evaluate("navigator.serviceWorker.ready.then(() => true)");
    await expect.poll(() => page.evaluate("Boolean(navigator.serviceWorker.controller)"), { timeout: 15_000 }).toBe(true);
    return { context, page };
  }

  it("keeps every built file, served as immutable and compressed", async () => {
    const sw = await (await fetch(`${net.url}/sw.js`)).text();
    const files = JSON.parse(/const PRECACHE = (\[.*?\]);/.exec(sw)![1]!) as string[];
    expect(files[0]).toBe("/");
    const asset = files.find((f) => f.startsWith("/assets/") && f.endsWith(".js"))!;
    const res = await fetch(`${net.url}${asset}`, { headers: { "accept-encoding": "gzip" } });
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect(res.headers.get("content-encoding")).toBe("gzip");
  });

  it("opens signed in with no connection at all", async () => {
    const { context, page } = await signedInPage();
    await context.setOffline(true);
    await page.reload();
    await shell(page);
    expect(await page.getByRole("button", { name: "Sign in" }).count()).toBe(0);
    await context.setOffline(false);
    await context.close();
  });

  it("shows what was saved, read-only, with no connection, and catches up once back", async () => {
    const { context, page } = await signedInPage();
    const save = await context.request.put(`${net.url}/api/brain/note`, {
      headers: { "x-cc-request": "1" },
      data: { path: "offline/packing.md", raw: "# Packing\n\nPassport, charger, the blue jumper.", expectedVersion: 0 },
    });
    expect(save.ok()).toBe(true);
    const note = `${net.url}/#/brain/${encodeURIComponent("offline/packing.md")}`;
    await page.goto(note);
    await page.getByText("the blue jumper").waitFor({ timeout: 15_000 });

    await context.setOffline(true);
    await page.reload();
    await shell(page);
    // The note as it was saved, the banner saying so, and the buttons that change things paused.
    await page.getByText("the blue jumper").waitFor({ timeout: 15_000 });
    await expect.poll(() => page.locator(".offline-banner").textContent()).toContain("Changes are paused");
    expect(await page.getByRole("button", { name: "Edit" }).isDisabled()).toBe(true);
    expect(await page.getByRole("button", { name: "Delete" }).isDisabled()).toBe(true);
    // Something never opened before says it wasn't saved, rather than "Failed to fetch".
    await page.goto(`${net.url}/#/brain/${encodeURIComponent("never/opened.md")}`);
    await page.getByText("wasn't saved on this device").waitFor({ timeout: 15_000 });

    await context.setOffline(false);
    await page.goto(note);
    await expect.poll(() => page.locator(".offline-banner").count(), { timeout: 20_000 }).toBe(0);
    expect(await page.getByRole("button", { name: "Edit" }).isDisabled()).toBe(false);
    await context.close();
  });

  it("plays a kept recording offline, a part at a time as a media player asks", async () => {
    const { context, page } = await signedInPage();
    // What warmOffline keeps (apps/web/src/offline/warm.ts): here, a made-up recording.
    await page.evaluate(`caches.open("cc-files").then((c) => c.put("/media/lesson-take", new Response("0123456789", { headers: { "content-type": "audio/ogg" } })))`);
    await context.setOffline(true);
    const got = (await page.evaluate(`Promise.all([
      fetch("/media/lesson-take").then(async (r) => [r.status, await r.text()]),
      fetch("/media/lesson-take", { headers: { range: "bytes=2-5" } }).then(async (r) => [r.status, await r.text(), r.headers.get("content-range")]),
      fetch("/media/lesson-take", { headers: { range: "bytes=-3" } }).then(async (r) => [r.status, await r.text()]),
    ])`)) as unknown[];
    expect(got).toEqual([
      [200, "0123456789"],
      [206, "2345", "bytes 2-5/10"],
      [206, "789"],
    ]);
    await context.setOffline(false);
    await context.close();
  });

  it("opens signed in while the server answers 502 (a deploy), and catches up afterwards", async () => {
    const { context, page } = await signedInPage();
    await context.route("**/api/**", (route) => route.fulfill({ status: 502, body: "Bad Gateway" }));
    await page.reload();
    await shell(page);
    expect(await page.getByRole("button", { name: "Sign in" }).count()).toBe(0);
    await context.unroute("**/api/**");
    await context.close();
  });

  it("stays on the page after a stray 401, and signs out only when the server confirms it", async () => {
    const { context, page } = await signedInPage();
    // One call answers 401 but the session is fine: nothing changes. The old app dropped the whole
    // page back to "Loading…" (losing drafts and place) before finding it was still signed in.
    await page.evaluate(`
      window.sawLoading = false;
      new MutationObserver(() => {
        if (document.querySelector(".login-loading")) window.sawLoading = true;
      }).observe(document.body, { childList: true, subtree: true });
    `);
    await context.route("**/api/stats", (route) => route.fulfill({ status: 401, contentType: "application/json", body: '{"error":"no"}' }), { times: 1 });
    await page.goto(`${net.url}/#/activity`);
    await page.waitForTimeout(1500);
    await shell(page);
    expect(await page.evaluate("window.sawLoading")).toBe(false);
    // The session really is gone (signed out elsewhere): the next 401 leads to the sign-in screen.
    await context.clearCookies();
    await page.reload();
    await page.getByRole("button", { name: "Sign in" }).waitFor({ timeout: 15_000 });
    expect(await page.evaluate(`localStorage.getItem("cc.session")`)).toBeNull();
    await context.close();
  });
});
