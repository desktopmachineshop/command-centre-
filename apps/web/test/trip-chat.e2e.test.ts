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
  async function open(page: Page, state: { chatTaskId: string | null; items: ReturnType<typeof item>[]; posted: string[]; answered: boolean; busy?: boolean; packing?: unknown[]; removed?: unknown[]; said?: unknown[]; list?: boolean; maps?: boolean; home?: { place: string; lat: number; lng: number } }) {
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
        return json({ trip, nights: 2, items: state.items, itinerary: { days, undated: [] }, packing: state.packing ?? [], packingRemoved: state.removed ?? [], jobs: [], maps: { on: !!state.maps, locating: 0 }, home: state.home ?? null, chatTaskId: state.chatTaskId });
      }
      const pack = /^\/travel\/packing\/([^/]+)(\/removed|\/restore|\/fewer)?$/.exec(path);
      if (pack) {
        type P = { id: string; position: number; traveller: string | null };
        const [on, off] = [(state.packing ?? []) as P[], (state.removed ?? []) as P[]];
        const it = [...on, ...off].find((p) => p.id === pack[1])!;
        const without = (l: P[]) => l.filter((p) => p !== it);
        if (route.request().method() === "DELETE") {
          state.packing = without(on);
          state.removed = [{ ...it, removedAt: now, removedBy: "dave", reason: null, words: "" }, ...off];
          return json((state.removed as P[])[0]);
        }
        const rules = `personal/packing/${(it.traveller ?? "shared").toLowerCase()}.md`;
        if (pack[2] === "/restore" || pack[2] === "/fewer") {
          const { removedAt: _at, removedBy: _by, reason: _why, words: _words, ...back } = it as P & Record<string, unknown>;
          state.removed = without(off);
          const now = pack[2] === "/fewer" ? { ...back, ...(route.request().postDataJSON() as { qty: number }) } : back;
          state.packing = [...on, now].sort((a, b) => a.position - b.position);
          return json(pack[2] === "/fewer" ? { item: now, rules } : now);
        }
        const why = route.request().postDataJSON() as { reason: string; words?: string };
        (state.said ??= []).push(why);
        const said = { ...it, reason: why.reason, words: why.words ?? "" };
        state.removed = off.map((p) => (p === it ? said : p));
        return json({ item: said, rules: why.reason === "this_trip" ? null : rules });
      }
      if (path === `/travel/trips/${TRIP}/chat` && route.request().method() === "POST") {
        if (state.busy) return json({ error: "The agent is still answering: send this once it has." }, 409);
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

  it("shows places too close to tell apart as one pin with their stops, fanned out when hovered", async () => {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    const at = (id: string, title: string, day: string, lat: number, lng: number) => ({ ...item(id, title, day), place: title, placeLat: lat, placeLng: lng, placeGeo: "found" as const });
    const state = {
      chatTaskId: null,
      items: [at("a", "Walking tour", "2027-12-03", 53.3438, -6.2546), at("b", "Book of Kells", "2027-12-04", 53.344, -6.257), at("d", "Howth Head", "2027-12-04", 53.3736, -6.0657), at("c", "Long Room", "2027-12-05", 53.3447, -6.2555)],
      posted: [] as string[],
      answered: false,
    };
    await open(page, state as never);
    await page.getByRole("tab", { name: "Map" }).click();
    const top = page.locator("button.map-pin.is-stack");
    await top.waitFor({ timeout: 30_000 });
    // Once the map has zoomed to the trip, only the three at Trinity College are together.
    await expect.poll(() => top.textContent(), { timeout: 10_000 }).toBe("1–2·4");
    expect(await page.locator("button.map-pin:visible").count()).toBe(2);
    const names = ["Walking tour", "Book of Kells", "Long Room"];
    const where = async () => Promise.all(names.map(async (n, i) => (await page.locator(`button.map-pin[aria-label="Stop ${[1, 2, 4][i]}: ${n}"]`).boundingBox())!));
    const before = (await top.boundingBox())!;
    await top.hover();
    await page.waitForTimeout(200);
    const after = await where();
    for (let a = 0; a < 3; a++) for (let b = a + 1; b < 3; b++) expect(Math.hypot(after[a]!.x - after[b]!.x, after[a]!.y - after[b]!.y)).toBeGreaterThan(24);
    // The one that stood for them stays under the pointer, with its own number again; the others line up beside it.
    const middle = (x: { x: number; width: number }) => x.x + x.width / 2;
    expect(Math.abs(middle(after[2]!) - middle(before))).toBeLessThan(2);
    await page.locator(".map-fan-disc").waitFor();
    expect(await page.locator("button.map-pin.is-stack").count()).toBe(0);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/map-fanned.png` });
    // Pick one from the row: its details open.
    await page.getByRole("button", { name: "Stop 2: Book of Kells" }).click();
    await page.locator(".maplibregl-popup").getByText("Stop 2").waitFor({ timeout: 5000 });
    await page.close();
  }, 60_000);

  it("numbers each place once through the whole trip, on the map and the itinerary, with home as a house", async () => {
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    type At = [string, number, number];
    const HOME: At = ["1 High Street, Leeds", 53.8, -1.55];
    const SERVICES: At = ["Lancaster Services", 53.9614, -2.7597];
    const TOWN: At = ["Cumnock", 55.4541, -4.2661];
    const go = (id: string, title: string, day: string, time: string, from: At, to: At, until: string) => ({
      ...item(id, title, day), kind: "car", day: null, startLocal: `${day}T${time}`, startsAt: `${day}T${time}:00.000Z`, endLocal: `${day}T${until}`, endsAt: `${day}T${until}:00.000Z`,
      place: from[0], placeLat: from[1], placeLng: from[2], placeGeo: "found", toPlace: to[0], toLat: to[1], toLng: to[2], toGeo: "found",
    });
    const at = (id: string, title: string, day: string, time: string, where: At) => ({
      ...item(id, title, day), day: null, startLocal: `${day}T${time}`, startsAt: `${day}T${time}:00.000Z`, place: where[0], placeLat: where[1], placeLng: where[2], placeGeo: "found",
    });
    const state = {
      chatTaskId: null,
      items: [
        go("a", "Drive to the services", "2027-12-03", "07:00", HOME, SERVICES, "08:30"),
        at("b", "Charge stop", "2027-12-03", "08:30", SERVICES),
        go("c", "Drive to Cumnock", "2027-12-03", "09:00", SERVICES, TOWN, "12:00"),
        at("d", "Day in Cumnock", "2027-12-04", "10:00", TOWN),
        go("e", "Back to the services", "2027-12-05", "09:00", TOWN, SERVICES, "12:00"),
        go("f", "Drive home", "2027-12-05", "12:30", SERVICES, HOME, "14:00"),
      ],
      posted: [] as string[],
      answered: false,
      maps: true,
      home: { place: HOME[0], lat: HOME[1], lng: HOME[2] },
    };
    // The mock puts items on days by `day`; these are timed, so by their start.
    for (const i of state.items) Object.assign(i, { day: i.startLocal.slice(0, 10) });
    await open(page, state as never);
    const map = page.locator(".itinerary-map");
    await map.locator("button.map-pin").first().waitFor({ timeout: 30_000 });
    // Six entries, ten ends: three places.
    await expect.poll(() => map.locator("button.map-pin:visible").count(), { timeout: 10_000 }).toBe(3);
    const house = map.getByRole("button", { name: "Stops 1 and 5: Home" });
    expect(await house.locator("svg").count()).toBe(1);
    expect(await house.locator(".pin-stops span").allTextContents()).toEqual(["1", "5"]);
    expect(await map.getByRole("button", { name: "Stops 2 and 4: Lancaster Services" }).locator("svg").count()).toBe(0);
    expect(await map.getByRole("button", { name: "Stop 3: Cumnock" }).textContent()).toBe("3");

    // The itinerary has the same numbers.
    const chips = await page.locator(".trip-item .stop-chips").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
    expect(chips).toEqual(["stop 1 (home) to stop 2", "stop 2", "stop 2 to stop 3", "stop 3", "stop 3 to stop 4", "stop 4 to stop 5 (home)"]);
    expect(await page.locator(".trip-day h3").allInnerTexts()).toEqual([expect.stringContaining("Stops 1–3"), expect.stringContaining("Stop 3"), expect.stringContaining("Stops 3–5")]);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/itinerary-stops.png` });

    // Everything that happens at a place is in its details; choosing one picks it on the itinerary.
    await map.getByRole("button", { name: "Stops 2 and 4: Lancaster Services" }).click();
    const popup = page.locator(".map-popup");
    expect(await popup.locator(".map-popup-stop").allTextContents()).toEqual([expect.stringMatching(/^Stop 2 · /), expect.stringMatching(/^Stop 4 · /)]);
    expect(await popup.locator(".map-popup-item").count()).toBe(5);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/map-popup.png` });
    await popup.getByRole("button", { name: "Charge stop" }).click();
    await expect.poll(() => page.locator(".trip-item.is-selected").getAttribute("data-item")).toBe("b");
    // Zoomed right out, the pin that stands for the stack it's in stays lit.
    for (let n = 0; n < 5; n++) {
      await map.locator(".maplibregl-ctrl-zoom-out").click();
      await page.waitForTimeout(450);
    }
    await expect.poll(() => map.locator("button.map-pin:visible").evaluateAll((els) => els.map((e) => `${e.getAttribute("aria-label")} ${e.className.match(/is-(selected|dim)/)?.[1]}`))).toEqual(["Stops 1–5: Home, Lancaster Services, Cumnock selected"]);
    expect(await map.locator("button.map-pin:visible svg").count()).toBe(1);

    // One day keeps the trip's numbers.
    await page.getByRole("tab", { name: "Map" }).click();
    await page.getByRole("button", { name: "Day 3" }).click();
    const tab = page.locator(".trip-map-tab");
    await tab.getByRole("button", { name: "Stop 5: Home" }).waitFor({ timeout: 30_000 });
    await expect.poll(async () => (await tab.locator("button.map-pin:visible").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")))).sort()).toEqual(["Stop 3: Cumnock", "Stop 4: Lancaster Services", "Stop 5: Home"]);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/map-day.png` });
    // Details left open don't outlast the day they were for.
    await tab.getByRole("button", { name: "Stop 3: Cumnock" }).click();
    await page.locator(".map-popup").waitFor();
    await page.getByRole("button", { name: "All days" }).click();
    await expect.poll(() => page.locator(".map-popup").count()).toBe(0);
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
    const pinX = async (name: string) => (await map.locator(`button.map-pin[aria-label$=": ${name}"]`).boundingBox())!;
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

  it("makes a template's item one person's, the dog's too", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
    await page.addInitScript(() => localStorage.setItem("cc.connection", JSON.stringify({ baseUrl: "", token: "test-token" })));
    const lead = { id: "l1", templateId: "t1", text: "Lead", section: "", perPerson: true, traveller: null as string | null, perNight: null, maxQty: null, tags: [], daysBefore: null, note: "" };
    const saved: Record<string, unknown>[] = [];
    await page.route("**/api/**", async (route) => {
      const path = new URL(route.request().url()).pathname.replace(/^\/api/, "");
      const json = (data: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(data) });
      if (path === "/travel/templates") return json([{ id: "t1", name: "Dog", kind: "packing", items: [lead] }]);
      if (path === "/travel/trips") return json([{ id: TRIP, title: "Dublin", travellers: ["Dave", "Bourbon"] }]);
      if (path === "/travel/template-items/l1") {
        saved.push(route.request().postDataJSON());
        Object.assign(lead, saved[0]);
        return json(lead);
      }
      if (path === "/stats") return json({ pendingApprovals: 0, costTodayUsd: 0 });
      return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: `unmocked ${path}` }) });
    });
    await page.goto(`${base}/#/travel/templates`);
    await page.locator(".template-card summary").click();
    await page.getByRole("button", { name: "Lead · each person" }).click();
    const whose = page.getByRole("dialog").getByLabel("Whose");
    expect(await whose.inputValue()).toBe("each");
    expect(await whose.locator("option").allInnerTexts()).toEqual(["Shared by everyone", "One for each person", "Bourbon", "Dave"]);
    await whose.selectOption({ label: "Bourbon" });
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/template-whose-phone.png` });
    await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
    await page.locator(".template-card .tag").getByText("Bourbon").waitFor();
    expect(saved).toMatchObject([{ text: "Lead", perPerson: false, traveller: "Bourbon" }]);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/template-tag-phone.png` });
    await page.close();
  }, 60_000);

  it("says plainly that a pasted trips folder was saved (Settings, Travel)", async () => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    await page.addInitScript(() => localStorage.setItem("cc.connection", JSON.stringify({ baseUrl: "", token: "test-token" })));
    let trips: unknown = null;
    await page.route("**/api/**", async (route) => {
      const path = new URL(route.request().url()).pathname.replace(/^\/api/, "");
      const json = (data: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(data) });
      if (path === "/travel/home") return json({ home: null });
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

  for (const [name, viewport] of [["desktop", { width: 1400, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
    it(`asks the agent for the packing list from the Packing tab (${name})`, async () => {
      const page = await browser.newPage({ viewport, hasTouch: name === "phone", isMobile: name === "phone" });
      const state = { chatTaskId: null as string | null, items: [] as ReturnType<typeof item>[], posted: [] as string[], answered: false, busy: false, packing: [] as unknown[] };
      await open(page, state);
      await page.getByRole("tab", { name: "Packing" }).click();
      const generate = page.getByRole("button", { name: "Generate packing list" });
      await generate.waitFor();
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/packing-empty-${name}.png` });
      await generate.click();
      await page.getByRole("status").getByText("Sent to the trip chat.").waitFor();
      expect(state.posted).toHaveLength(1);
      expect(state.posted[0]).toContain("Generate the packing list for this trip.");
      expect(state.posted[0]).not.toContain("on it already");
      // What was asked shows in the trip's chat.
      await page.locator(".trip-chat .bubble.me").getByText("Generate the packing list for this trip.").waitFor();

      // The agent adds to the list: it shows here as it happens.
      state.packing = [["Swimwear", "Clothes"], ["Passport", "Documents"]].map(([text, section]) => ({ id: text, tripId: TRIP, text, section, traveller: null, qty: null, note: text === "Swimwear" ? "Lisbon 2026: never used\nDublin 2026: didn't pack enough for the week, and ran out on the Thursday" : "", packed: false, templateId: null, templateItemId: null, position: 0 }));
      state.answered = true;
      await page.evaluate(() => (window as unknown as { __push: (m: unknown) => void }).__push({ type: "travel.updated" }));
      await page.locator(".packing").getByText("Swimwear").waitFor({ timeout: 5000 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/packing-list-${name}.png`, fullPage: true });

      // What past trips taught about an item is behind its history mark: pointed at, or tapped on a phone.
      expect(await page.locator(".packing .item-note").count()).toBe(1);
      const mark = page.getByRole("button", { name: "Swimwear: from past trips" });
      const note = page.getByRole("tooltip");
      expect(await note.isVisible()).toBe(false);
      if (name === "desktop") await mark.hover();
      else await mark.tap();
      await note.getByText("Lisbon 2026: never used").waitFor();
      const box = (await note.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/packing-note-${name}.png` });
      if (name === "desktop") await page.mouse.move(5, 5);
      else await page.getByText("Packed 0 of 2").tap();
      await expect.poll(() => note.isVisible()).toBe(false);

      // On a list already begun, what's there is to be left alone; while the agent is answering, it says so.
      state.busy = true;
      await generate.click();
      await page.getByText("The agent is still answering: send this once it has.").waitFor();
      expect(await page.getByText("Sent to the trip chat.").count()).toBe(0);
      state.busy = false;
      await generate.click();
      await expect.poll(() => state.posted.length).toBe(2);
      expect(state.posted[1]).toContain("leave them there, put right any numbers and comments in them, add only what's missing");

      // Each person has their own list, the dog too, with what's shared after them in its own categories.
      state.packing = [
        ["Toothpaste", "Toiletries", null], ["Socks", "Clothes", "Noah"], ["Muslins", "", "Noah"], ["Socks", "Clothes", "Dave"], ["Lead", "", "Bourbon"], ["Power bank", "Tech", null],
      ].map(([text, section, traveller], n) => ({ id: `p${n}`, tripId: TRIP, text, section, traveller, qty: text === "Socks" ? 4 : null, note: "", packed: text === "Lead", templateId: null, templateItemId: null, position: n }));
      await page.evaluate(() => (window as unknown as { __push: (m: unknown) => void }).__push({ type: "travel.updated" }));
      const heads = page.locator(".packing-section h3");
      await expect.poll(() => heads.allInnerTexts()).toEqual(["Dave", "Noah", "Bourbon", "Tech", "Toiletries"]);
      const noah = page.getByRole("region", { name: "Noah's packing list" });
      expect((await noah.innerText()).replace(/\s+/g, " ")).toBe("Noah 0 of 2 Muslins Clothes Socks ×4");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/packing-people-${name}.png`, fullPage: true });
      // One list at a time, and what's added there is theirs.
      const pick = page.getByRole("group", { name: "Whose list" });
      expect((await pick.innerText()).replace(/\s+/g, " ")).toBe("Everyone Dave 0/1 Noah 0/2 Bourbon 1/1 Shared 0/2");
      await pick.getByRole("button", { name: "Bourbon" }).click();
      await expect.poll(() => heads.allInnerTexts()).toEqual(["Bourbon"]);
      expect(await page.getByLabel("Whose it is").inputValue()).toBe("Bourbon");
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/packing-bourbon-${name}.png`, fullPage: true });
      await pick.getByRole("button", { name: "Shared" }).click();
      await expect.poll(() => heads.allInnerTexts()).toEqual(["Tech", "Toiletries"]);
      await page.close();
    }, 60_000);
  }

  for (const [name, viewport] of [["desktop", { width: 1400, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
    it(`takes an item off with one press, then offers to undo it or say why (${name})`, async () => {
      const page = await browser.newPage({ viewport, hasTouch: name === "phone", isMobile: name === "phone" });
      const packing = [["Toothpaste", "Toiletries", null, null], ["Potty", "Bathroom", "Noah", null], ["Socks", "Clothes", "Noah", 9], ["Vests", "Clothes", "Noah", 4], ["Jumper", "Clothes", "Dave", 2]].map(([text, section, traveller, qty], position) => ({
        id: text as string, tripId: TRIP, text, section, traveller, qty, note: "", packed: false, templateId: null, templateItemId: null, position,
      }));
      const state = { chatTaskId: null as string | null, items: [] as ReturnType<typeof item>[], posted: [] as string[], answered: false, packing: packing as unknown[], removed: [] as unknown[], said: [] as unknown[] };
      await open(page, state);
      await page.getByRole("tab", { name: "Packing" }).click();
      const noah = page.getByRole("region", { name: "Noah's packing list" });
      const text = async () => (await noah.innerText()).replace(/\s+/g, " ");
      await noah.getByText("Socks").waitFor();
      const before = await text();

      // Gone at once, with the bar where it was; the numbers no longer count it.
      await page.getByRole("button", { name: "Remove Socks (Noah)" }).click();
      const bar = page.getByRole("listitem", { name: "Took Socks off the list" });
      await bar.waitFor();
      expect(await text()).toBe("Noah 0 of 2 Bathroom Potty Clothes Took off Socks Undo Not this trip Never pack it Too many Other… Vests ×4");
      expect(await bar.evaluate((el) => el === document.activeElement)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/packing-off-${name}.png`, fullPage: true });
      // Big enough to press on a phone.
      if (name === "phone") for (const b of await bar.getByRole("button").all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(32);
      await bar.getByRole("button", { name: "Undo" }).click();
      await expect.poll(text).toBe(before);
      expect(state.said).toEqual([]);

      // Too many: it goes back with fewer, and that's in Noah's packing rules.
      await page.getByRole("button", { name: "Remove Socks (Noah)" }).click();
      await bar.getByRole("button", { name: "Too many" }).click();
      const save = bar.getByRole("button", { name: "Save" });
      for (const [n, ok] of [["9", false], ["0", false], ["6", true]] as const) {
        await bar.getByLabel("How many instead of 9?").fill(n);
        expect(await save.isEnabled()).toBe(ok);
      }
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/packing-fewer-${name}.png`, fullPage: true });
      await save.click();
      await noah.getByRole("status").getByText("Was 9. Added to Noah's packing rules.").waitFor();
      expect(await text()).toBe("Noah 0 of 3 Bathroom Potty Clothes Socks ×6 Was 9. Added to Noah's packing rules. Vests ×4");
      expect(await noah.getByRole("link", { name: "Noah's packing rules" }).getAttribute("href")).toBe(`#/brain/${encodeURIComponent("personal/packing/noah.md")}`);

      // Never: in one press.
      await page.getByRole("button", { name: "Remove Socks (Noah)" }).click();
      await bar.getByRole("button", { name: "Never pack it" }).click();
      await bar.getByText("Never pack it. Added to Noah's packing rules.").waitFor();
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/packing-why-${name}.png`, fullPage: true });

      // The next one: the last is put away. "Too many" isn't asked of a single thing.
      await page.getByRole("button", { name: "Remove Toothpaste" }).click();
      const paste = page.getByRole("listitem", { name: "Took Toothpaste off the list" });
      await paste.waitFor();
      expect(await bar.count()).toBe(0);
      expect(await paste.getByRole("button").allInnerTexts()).toEqual(["Undo", "Not this trip", "Never pack it", "Other…"]);
      await paste.getByRole("button", { name: "Other…" }).click();
      await paste.getByLabel("Why take Toothpaste off?").fill("There's some at Mum's");
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/packing-words-${name}.png`, fullPage: true });
      await paste.getByRole("button", { name: "Save" }).click();
      await paste.getByText("“There's some at Mum's”. Added to the shared packing rules.").waitFor();
      expect(state.said).toEqual([{ reason: "never" }, { reason: "other", words: "There's some at Mum's" }]);

      // Not this trip, and no reason at all.
      await page.getByRole("button", { name: "Remove Jumper (Dave)" }).click();
      await page.getByRole("listitem", { name: "Took Jumper off the list" }).getByRole("button", { name: "Not this trip" }).click();
      await page.getByText("Not this trip. It stays off this list.").waitFor();
      await page.getByRole("button", { name: "Remove Potty (Noah)" }).click();
      await page.getByRole("listitem", { name: "Took Potty off the list" }).waitFor();

      // What's gone is folded away at the bottom, to put back.
      const fold = page.locator(".packing-off");
      expect(await fold.locator("summary").innerText()).toBe("Taken off (3)");
      await fold.locator("summary").click();
      expect((await fold.locator("li").allInnerTexts()).map((t) => t.replace(/\s+/g, " "))).toEqual(["Jumper ×2 Dave Not this trip Put back", "Toothpaste “There's some at Mum's” Put back", "Socks ×6 Noah Never pack it Put back"]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/packing-off-list-${name}.png`, fullPage: true });
      await fold.getByRole("button", { name: "Put Socks (Noah) back" }).click();
      await page.getByRole("button", { name: "Remove Socks (Noah)" }).waitFor();
      expect(await fold.locator("summary").innerText()).toBe("Taken off (2)");
      await page.close();
    }, 60_000);
  }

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
