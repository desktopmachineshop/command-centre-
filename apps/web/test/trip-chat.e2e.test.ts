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
  async function open(page: Page, state: { chatTaskId: string | null; items: ReturnType<typeof item>[]; posted: string[]; answered: boolean }) {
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
      if (path === `/travel/trips/${TRIP}`) {
        const days = ["2027-12-03", "2027-12-04", "2027-12-05"].map((day) => ({ day, items: state.items.filter((i) => i.day === day), staying: null }));
        return json({ trip, nights: 2, items: state.items, itinerary: { days, undated: [] }, packing: [], jobs: [], maps: { on: false, locating: 0 }, chatTaskId: state.chatTaskId });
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
      return json({ error: `unmocked ${path}` }, 404);
    });
    await page.goto(`${base}/#/travel/${TRIP}`);
    await page.locator(".trip-chat").waitFor({ timeout: 20_000 });
  }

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
