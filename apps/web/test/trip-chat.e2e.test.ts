/**
 * A trip's page with its own chat, in real Chromium with the server mocked: the chat beside the
 * trip on a wide screen and under it on a phone, its first message starting the conversation,
 * and the agent's change showing on the page when the trip changes. Skipped when no Chromium is
 * installed (set PW_CHROMIUM to point at one).
 */
import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Page } from "playwright-core";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const CHROMIUM = process.env.PW_CHROMIUM ?? "/opt/pw-browsers/chromium";
const SHOTS = process.env.TASK_SHOTS; // a folder for screenshots, when set

describe.skipIf(!existsSync(CHROMIUM))("Trip chat (Playwright)", () => {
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
  const TASK = "33333333-3333-4333-8333-333333333333";
  const now = new Date().toISOString();
  const item = (id: string, title: string, day: string) => ({
    id, tripId: TRIP, kind: "activity", title, startLocal: day, startTz: "Europe/Dublin", startsAt: null, endLocal: null, endTz: null, day, place: null, toPlace: null,
    placeLat: null, placeLng: null, placeGeo: null, toLat: null, toLng: null, toGeo: null, route: null, routeState: null, routeKm: null, routeMinutes: null,
    bookingRef: null, provider: null, cost: null, currency: null, status: "idea", notes: "", createdBy: "agent",
  });

  /** The trip page with the server mocked; `state` is changed by the test as the "server" moves on. */
  async function open(page: Page, state: { chatTaskId: string | null; items: ReturnType<typeof item>[]; posted: string[]; answered: boolean; list?: boolean; maps?: boolean }) {
    await page.addInitScript(() => {
      // A live feed the test can push messages into (window.__push).
      (window as unknown as { WebSocket: unknown }).WebSocket = class {
        onmessage: ((e: { data: string }) => void) | null = null;
        onopen: (() => void) | null = null;
        readyState = 1;
        constructor() {
          ((window as unknown as { __ws: unknown[] }).__ws ??= []).push(this);
          setTimeout(() => this.onopen?.(), 0);
        }
        send() {}
        close() {}
      };
      (window as unknown as { __push: (m: unknown) => void }).__push = (m) =>
        (window as unknown as { __ws: { onmessage: ((e: { data: string }) => void) | null }[] }).__ws?.forEach((w) => w.onmessage?.({ data: JSON.stringify(m) }));
      localStorage.setItem("cc.connection", JSON.stringify({ baseUrl: "", token: "test-token" }));
    });
    const trip = { id: TRIP, title: "Dublin", status: "booked", destination: "Dublin", startDate: "2027-12-03", endDate: "2027-12-05", travellers: ["Dave", "Noah"], tags: [], notes: "", jobsListId: null };
    const task = () => ({
      id: TASK, eventId: "e1", vertical: "personal", intent: "plan", route: "agent", urgency: 0.5, status: state.answered ? "done" : "running", role: "travel",
      prompt: `${state.posted[0] ?? ""}\n\nTRIP CHAT: Dave wrote this in the chat on the page of his trip "Dublin" (trip id ${TRIP}).`, note: null, createdAt: now, updatedAt: now,
    });
    await page.route("**/api/**", async (route) => {
      const url = new URL(route.request().url());
      const path = url.pathname.replace(/^\/api/, "");
      const json = (data: unknown, code = 200) => route.fulfill({ status: code, contentType: "application/json", body: JSON.stringify(data) });
      if (path === "/stats") return json({ pendingApprovals: 0, costTodayUsd: 0 });
      if (path === "/verticals") return json([{ id: "personal", name: "Personal" }]);
      if (path === "/travel/templates") return json([]);
      if (path === "/travel/trips") {
        const fl = (id: string, day: string, from: [number, number], to: [number, number]) => ({ ...item(id, id, day), kind: "flight", place: "x", toPlace: "y", placeLat: from[0], placeLng: from[1], placeGeo: "set", toLat: to[0], toLng: to[1], toGeo: "set", startLocal: `${day}T08:00`, startsAt: `${day}T08:00:00.000Z` });
        const DUB: [number, number] = [53.4264, -6.2499];
        const MAN: [number, number] = [53.365, -2.2727];
        return json([
          { ...trip, itemCount: 2, packed: 0, toPack: 0, mapItems: [fl("out", "2027-12-03", MAN, DUB), fl("back", "2027-12-05", DUB, MAN)] },
          { ...trip, id: "44444444-4444-4444-8444-444444444444", title: "Somewhere", destination: null, itemCount: 0, packed: 0, toPack: 0, mapItems: [] },
        ]);
      }
      if (path === `/travel/trips/${TRIP}`) {
        const days = ["2027-12-03", "2027-12-04", "2027-12-05"].map((day) => ({ day, items: state.items.filter((i) => i.day === day), staying: null }));
        return json({ trip, nights: 2, items: state.items, itinerary: { days, undated: [] }, packing: [], jobs: [], maps: { on: !!state.maps, locating: 0 }, chatTaskId: state.chatTaskId });
      }
      if (path === `/travel/trips/${TRIP}/chat` && route.request().method() === "POST") {
        state.posted.push((route.request().postDataJSON() as { text: string }).text);
        state.chatTaskId = TASK;
        return json({ task: task() }, 201);
      }
      if (path === `/tasks/${TASK}`) {
        const runs = state.answered
          ? [{ id: "r1", taskId: TASK, runner: "claude-code", status: "succeeded", result: "Added Saturday's walk.", error: null, costUsd: 0.02, sessionId: "s", startedAt: now, finishedAt: now, messages: [{ type: "text", text: "I've added a walking tour of Trinity College on Saturday morning, as an idea for you to confirm." }] }]
          : [];
        return json({ task: task(), event: { id: "e1", source: "chat", kind: "message", payload: { text: state.posted[0] } }, runs, proposals: [] });
      }
      if (path.startsWith(`/tasks/${TASK}/read`)) return json({ ok: true });
      if (path === `/travel/trips/${TRIP}/jobs` && route.request().method() === "POST") {
        (state as { jobs?: unknown[] }).jobs = [...((state as { jobs?: unknown[] }).jobs ?? []), route.request().postDataJSON()];
        return json([], 201);
      }
      if (path.startsWith("/travel/items/") && route.request().method() === "DELETE") {
        state.items = state.items.filter((i) => i.id !== path.split("/").pop());
        return json({ ok: true });
      }
      return json({ error: `unmocked ${path}` }, 404);
    });
    await page.goto(`${base}/#/travel${state.list ? "" : `/${TRIP}`}`);
    await page.locator(state.list ? ".trip-card" : ".trip-chat").first().waitFor({ timeout: 20_000 });
  }

  it("fans out pins stacked on one spot when hovered, so each can be chosen", async () => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    const at = (id: string, title: string, day: string) => ({ ...item(id, title, day), place: "Trinity College", placeLat: 53.3438, placeLng: -6.2546, placeGeo: "found" as const });
    const state = { chatTaskId: null, items: [at("a", "Walking tour", "2027-12-03"), at("b", "Book of Kells", "2027-12-04"), at("c", "Long Room", "2027-12-05"), { ...item("d", "Guinness Storehouse", "2027-12-04"), place: "x", placeLat: 53.3419, placeLng: -6.2867, placeGeo: "found" as const }], posted: [] as string[], answered: false };
    await open(page, state as never);
    await page.getByRole("tab", { name: "Map" }).click();
    const top = page.locator("button.map-pin[data-stack]");
    await top.waitFor({ timeout: 30_000 });
    // Once the map has zoomed to the trip, only the three at Trinity College are a stack.
    await expect.poll(() => top.getAttribute("data-stack"), { timeout: 10_000 }).toBe("3");
    const where = async () => Promise.all([0, 1, 2].map(async (n) => (await page.getByRole("button", { name: ["Walking tour", "Book of Kells", "Long Room"][n]! }).boundingBox())!));
    const before = await where();
    expect(Math.hypot(before[0]!.x - before[1]!.x, before[0]!.y - before[1]!.y)).toBeLessThan(10);
    await top.hover();
    await page.waitForTimeout(200);
    const after = await where();
    for (let a = 0; a < 3; a++) for (let b = a + 1; b < 3; b++) expect(Math.hypot(after[a]!.x - after[b]!.x, after[a]!.y - after[b]!.y)).toBeGreaterThan(24);
    // The one on top (the last) stays under the pointer; the others ring it, on a disc.
    expect(Math.hypot(after[2]!.x - before[2]!.x, after[2]!.y - before[2]!.y)).toBeLessThan(2);
    await page.locator(".map-fan-disc").waitFor();
    expect(await page.locator("button.map-pin[data-stack]").count()).toBe(0);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/map-fanned.png` });
    // Pick one from the ring: its details open.
    await page.getByRole("button", { name: "Book of Kells" }).click();
    await page.locator(".maplibregl-popup").getByText("Book of Kells").waitFor({ timeout: 5000 });
    await page.close();
  }, 60_000);

  it("shows the map above the itinerary, framing and highlighting the item chosen", async () => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    const at = (id: string, title: string, day: string, lat: number, lng: number) => ({ ...item(id, title, day), place: title, placeLat: lat, placeLng: lng, placeGeo: "found" as const });
    const state = {
      chatTaskId: null,
      items: [at("a", "Trinity College", "2027-12-03", 53.3438, -6.2546), at("b", "Guinness Storehouse", "2027-12-04", 53.3419, -6.2867), at("c", "Howth Head", "2027-12-05", 53.3736, -6.0657)],
      posted: [] as string[],
      answered: false,
      maps: true,
    };
    await open(page, state as never);
    const map = page.locator(".itinerary-map");
    await map.locator("button.map-pin").first().waitFor({ timeout: 30_000 });
    // The map and the days are both on the screen.
    const box = (await map.boundingBox())!;
    expect(box.height).toBeGreaterThan(200);
    expect(box.y + box.height).toBeLessThan(900);
    await page.locator(".trip-item").first().waitFor();
    // Zoom, fit and full screen controls.
    for (const c of [".maplibregl-ctrl-zoom-in", "button.map-fit", ".maplibregl-ctrl-fullscreen"]) await map.locator(c).waitFor();

    // Choose Howth Head: the others go grey, it is ringed, and the map moves to it.
    const pinX = async (name: string) => (await map.getByRole("button", { name, exact: true }).boundingBox())!;
    const before = await pinX("Trinity College");
    await page.locator(".trip-item", { hasText: "Howth Head" }).locator(".trip-item-body").click();
    await expect.poll(() => page.locator(".trip-item.is-selected").count()).toBe(1);
    await expect.poll(() => map.locator("button.map-pin.is-selected").count()).toBe(1);
    expect(await map.locator("button.map-pin.is-dim").count()).toBe(2);
    await page.waitForTimeout(800);
    const howth = await pinX("Howth Head");
    expect(Math.abs(howth.x + howth.width / 2 - (box.x + box.width / 2))).toBeLessThan(30);
    expect(Math.abs((await pinX("Trinity College")).x - before.x)).toBeGreaterThan(30);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/itinerary-map-selected.png` });
    // Scrolled: the map stays put and the days go under it.
    await page.mouse.move(600, 700);
    await page.mouse.wheel(0, 260);
    await page.waitForTimeout(400);
    const still = (await map.boundingBox())!;
    expect(still.height).toBeGreaterThan(200);
    expect(still.y).toBeLessThan(80);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/itinerary-map-scrolled.png` });

    // Fit shows the whole trip again, in colour.
    await map.locator("button.map-fit").click();
    await expect.poll(() => map.locator("button.map-pin.is-dim").count()).toBe(0);
    expect(await page.locator(".trip-item.is-selected").count()).toBe(0);
    // The pencil still edits the item; a to-do on the itinerary moves to the trip's jobs.
    await page.getByRole("button", { name: "Edit Howth Head" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Move to jobs" }).click();
    await expect.poll(() => (state as { jobs?: unknown[] }).jobs).toEqual([{ text: "Howth Head", due: "2027-12-05" }]);
    await expect.poll(() => state.items.map((i) => i.id)).toEqual(["a", "b"]);
    await page.close();
  }, 60_000);

  it("says plainly that a pasted trips folder was saved (Settings, Travel)", async () => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    await page.addInitScript(() => localStorage.setItem("cc.connection", JSON.stringify({ baseUrl: "", token: "test-token" })));
    let trips: unknown = null;
    await page.route("**/api/**", async (route) => {
      const path = new URL(route.request().url()).pathname.replace(/^\/api/, "");
      const json = (data: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(data) });
      if (path === "/travel/settings") return json({ documents: null, trips, accounts: [{ id: "g1", email: "me@example.com" }], picker: null });
      if (path === "/travel/settings/trips") {
        trips = { accountId: "g1", folderId: "F1", folderName: "Family trips", path: null, webViewLink: null, how: "linked" };
        return json(trips);
      }
      if (path === "/stats") return json({ pendingApprovals: 0, costTodayUsd: 0 });
      return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: `unmocked ${path}` }) });
    });
    await page.goto(`${base}/#/settings/travel`);
    const input = page.getByLabel("Trip folders: Drive folder link");
    await input.fill("https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp?usp=sharing");
    await page.getByRole("button", { name: "Use this folder" }).nth(1).click();
    await page.getByRole("status").getByText("Saved: trip folders now go in Family trips.").waitFor({ timeout: 5000 });
    expect(await input.inputValue()).toBe("");
    await page.close();
  }, 60_000);

  it("shows a little map of each trip that has places on the trips page", async () => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    await open(page, { chatTaskId: null, items: [], posted: [], answered: false, list: true });
    const img = page.locator(".trip-card .trip-thumb img");
    await img.waitFor({ timeout: 30_000 });
    expect(await img.getAttribute("src")).toMatch(/^data:image\/jpeg;base64,/);
    // The trip with no places yet has no map.
    expect(await page.locator(".trip-card").nth(1).locator(".trip-thumb").count()).toBe(0);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/trips-thumbs.png` });
    await page.close();
  }, 60_000);

  it("sits beside the trip on a wide screen, starts the chat, and shows the agent's change on the page", async () => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    const state = { chatTaskId: null as string | null, items: [] as ReturnType<typeof item>[], posted: [] as string[], answered: false };
    await open(page, state);
    const main = (await page.locator(".trip-main").boundingBox())!;
    const chat = (await page.locator(".trip-chat").boundingBox())!;
    expect(chat.x).toBeGreaterThan(main.x + main.width - 1);
    expect(chat.y).toBeLessThan(main.y + 50);
    // The whole chat, its message box included, fits on the screen.
    expect(chat.y + chat.height).toBeLessThanOrEqual(900);

    await page.locator(".trip-chat textarea").fill("Plan something for Saturday morning");
    await page.locator(".trip-chat button.send").click();
    // Dave's words, without the note for the agent; the agent is working.
    await page.locator(".trip-chat .bubble.me").waitFor();
    expect(await page.locator(".trip-chat .bubble.me").first().innerText()).toContain("Plan something for Saturday morning");
    expect(await page.locator(".trip-chat").innerText()).not.toContain("TRIP CHAT");
    expect(state.posted).toEqual(["Plan something for Saturday morning"]);

    // The agent adds an item and answers: the itinerary shows it without a reload.
    state.items.push(item("i1", "Walking tour of Trinity College", "2027-12-04"));
    state.answered = true;
    await page.evaluate(() => (window as unknown as { __push: (m: unknown) => void }).__push({ type: "travel.updated" }));
    await page.locator(".trip-main").getByText("Walking tour of Trinity College").waitFor({ timeout: 5000 });
    await page.evaluate((t) => (window as unknown as { __push: (m: unknown) => void }).__push({ type: "task.updated", task: t }), { id: TASK, eventId: "e1", vertical: "personal", intent: "plan", route: "agent", urgency: 0.5, status: "done", role: "travel", prompt: "x", note: null, createdAt: now, updatedAt: now });
    await page.locator(".trip-chat .bubble.agent").getByText("walking tour of Trinity College").waitFor({ timeout: 5000 });
    await page.locator(".trip-chat .task-reply textarea").waitFor();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/trip-chat-wide.png` });
    await page.close();
  }, 60_000);

  it("goes under the trip on a phone, carrying on the chat it already has", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
    const state = { chatTaskId: TASK as string | null, items: [item("i1", "Walking tour of Trinity College", "2027-12-04")], posted: ["Plan something for Saturday morning"], answered: true };
    await open(page, state);
    await page.locator(".trip-chat .bubble.agent").first().waitFor();
    const main = (await page.locator(".trip-main").boundingBox())!;
    const chat = (await page.locator(".trip-chat").boundingBox())!;
    expect(chat.y).toBeGreaterThanOrEqual(main.y + main.height - 1);
    expect(chat.width).toBeLessThanOrEqual(390);
    // No sideways scrolling.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    if (SHOTS) {
      await page.screenshot({ path: `${SHOTS}/trip-chat-phone.png`, fullPage: true });
    }
    await page.close();
  }, 60_000);
});
