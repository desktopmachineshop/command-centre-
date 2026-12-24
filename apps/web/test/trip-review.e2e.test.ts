/**
 * The questionnaire after a trip, in real Chromium with the server mocked: the Travel page asks
 * about a trip that's over, its page opens on the questions, only the answers changed are sent,
 * and half-written answers survive a change of tab. Skipped when no Chromium is installed (set
 * PW_CHROMIUM to point at one).
 */
import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Page } from "playwright-core";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const CHROMIUM = process.env.PW_CHROMIUM ?? "/opt/pw-browsers/chromium";
const SHOTS = process.env.TASK_SHOTS; // a folder for screenshots, when set

describe.skipIf(!existsSync(CHROMIUM))("Trip review (Playwright)", () => {
  let vite: ViteDevServer;
  let browser: Browser;
  let base: string;

  beforeAll(async () => {
    process.env.CC_SERVER_URL ??= "http://127.0.0.1:9";
    vite = await createServer({ root: fileURLToPath(new URL("..", import.meta.url)), logLevel: "error", server: { port: 0, host: "127.0.0.1" } });
    await vite.listen();
    base = `http://127.0.0.1:${(vite.httpServer!.address() as AddressInfo).port}`;
    browser = await chromium.launch({ executablePath: CHROMIUM });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await vite?.close();
  });

  const TRIP = "22222222-2222-4222-8222-222222222222";
  const trip = { id: TRIP, title: "Dublin", status: "booked", destination: "Dublin", startDate: "2025-12-03", endDate: "2025-12-05", travellers: ["Dave", "Noah"], tags: [], notes: "", jobsListId: null };
  const item = (id: string, title: string, status: string) => ({
    id, tripId: TRIP, kind: "activity", title, startLocal: null, startTz: null, startsAt: null, endLocal: null, endTz: null, day: "2025-12-04", place: null, toPlace: null,
    placeLat: null, placeLng: null, placeGeo: null, toLat: null, toLng: null, toGeo: null, route: null, routeState: null, routeKm: null, routeMinutes: null,
    bookingRef: null, provider: null, cost: null, currency: null, status, notes: "", createdBy: "agent",
  });
  const items = [item("zoo", "Dublin Zoo", "booked"), item("maybe", "Howth walk", "idea")];
  const packing = ["Umbrella", "Swimwear"].map((text) => ({ id: text, tripId: TRIP, text, section: "", traveller: null, qty: null, packed: true, templateId: null }));

  async function open(page: Page, server: { review: Record<string, unknown> | null; patches: Record<string, unknown>[]; chats: string[] }, hash: string) {
    await page.addInitScript(() => localStorage.setItem("cc.connection", JSON.stringify({ baseUrl: "", token: "test-token" })));
    await page.route("**/api/**", async (route) => {
      const path = new URL(route.request().url()).pathname.replace(/^\/api/, "");
      const json = (data: unknown, code = 200) => route.fulfill({ status: code, contentType: "application/json", body: JSON.stringify(data) });
      if (path === "/stats") return json({ pendingApprovals: 0, costTodayUsd: 0 });
      if (path === "/verticals") return json([{ id: "personal", name: "Personal" }]);
      if (path === "/travel/templates" || path === "/travel/trips") return json([]);
      if (path === "/travel/reviews/due") return json(server.review ? [] : [trip]);
      if (path === `/travel/trips/${TRIP}`)
        return json({ trip, nights: 2, items, itinerary: { days: [{ day: "2025-12-04", items, staying: null }], undated: [] }, packing, jobs: [], maps: { on: false, locating: 0 }, chatTaskId: null, review: server.review });
      if (path === `/travel/trips/${TRIP}/review`) {
        const patch = route.request().postDataJSON() as Record<string, unknown>;
        server.patches.push(patch);
        const blank = { tripId: TRIP, rating: null, wentWell: "", wentBadly: "", forgotToPack: [], notUsed: [], forgotToOrganise: [], pace: null, items: [], nextTime: "" };
        const verdicts = (patch.items as { itemId: string }[] | undefined)?.map((v) => ({ ...v, title: "Dublin Zoo", kind: "activity", place: null }));
        server.review = { ...blank, ...server.review, ...patch, ...(verdicts ? { items: verdicts } : {}), updatedAt: new Date().toISOString() };
        return json(server.review);
      }
      if (path === `/travel/trips/${TRIP}/chat`) {
        server.chats.push((route.request().postDataJSON() as { text: string }).text);
        return json({ task: { id: "t1" } }, 201);
      }
      return json({ error: `unmocked ${path}` }, 404);
    });
    await page.goto(`${base}/#/${hash}`);
  }

  for (const [name, viewport] of [["desktop", { width: 1400, height: 1000 }], ["phone", { width: 390, height: 844 }]] as const) {
    it(`asks about a trip that's over and saves only what was answered (${name})`, async () => {
      const page = await browser.newPage({ viewport });
      const server = { review: null as Record<string, unknown> | null, patches: [] as Record<string, unknown>[], chats: [] as string[] };
      await open(page, server, "travel");
      const ask = page.getByRole("link", { name: /How was Dublin\?/ });
      await ask.waitFor({ timeout: 20_000 });
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/review-due-${name}.png` });
      await ask.click();

      const save = page.getByRole("button", { name: "Save", exact: true });
      await save.waitFor();
      expect(await page.getByRole("tab", { name: "Review" }).getAttribute("aria-selected")).toBe("true");
      expect(await save.isDisabled()).toBe(true);
      await page.getByText("Good", { exact: true }).click();
      await page.getByLabel("What did you forget to pack?").fill("Travel adapter\n\n Plasters ");
      await page.getByText("Umbrella", { exact: true }).click();
      // Only what was on the plan is asked about, not a suggestion nobody took up.
      expect(await page.locator(".trip-review-item").count()).toBe(1);
      await page.getByLabel("Dublin Zoo: do it again?").selectOption("again");
      await page.getByLabel("Dublin Zoo: why?").fill("Noah loved it");

      // Another tab and back: nothing lost.
      await page.getByRole("tab", { name: /Packing/ }).click();
      expect(await save.isVisible()).toBe(false);
      await page.getByRole("tab", { name: "Review" }).click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/review-${name}.png`, fullPage: true });
      await save.click();
      await page.getByRole("status").getByText("Saved.").waitFor();
      expect(server.patches).toEqual([{ rating: 4, forgotToPack: ["Travel adapter", "Plasters"], notUsed: ["Umbrella"], items: [{ itemId: "zoo", verdict: "again", note: "Noah loved it" }] }]);

      // A later answer goes on its own.
      await page.getByLabel("What went well?").fill("The tram");
      await save.click();
      await expect.poll(() => server.patches.at(-1)).toEqual({ wentWell: "The tram" });
      await page.getByRole("button", { name: "Update my templates from this" }).click();
      await expect.poll(() => server.chats.length).toBe(1);
      expect(server.chats[0]).toContain("update my packing and task templates");
      await page.close();
    }, 60_000);
  }
});
