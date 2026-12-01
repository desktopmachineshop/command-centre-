/**
 * Today page in real Chromium with the server mocked: Focus, the lists, dragging to-dos and
 * sections into place, editing in place and "Move to…", at desktop and phone widths. Skipped when
 * no Chromium is installed (set PW_CHROMIUM to point at one).
 */
import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Locator, type Page } from "playwright-core";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const CHROMIUM = process.env.PW_CHROMIUM ?? "/opt/pw-browsers/chromium";
const SHOTS = process.env.TODAY_SHOTS; // a folder for screenshots, when set

/** The page's day is today in London, so "Due today" reads as it would for Dave. */
const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date());
const now = new Date().toISOString();
const item = (id: string, text: string, vertical: string, listId: string | null, listName: string | null, extra: Record<string, unknown> = {}) => ({
  id, text, vertical, listId, listName, done: false, doneAt: null, position: 0, dueDate: null, createdBy: "dave", taskId: null, createdAt: now, updatedAt: now, reminder: null, ...extra,
});
const section = (id: string, vertical: string, name: string, parentId: string | null, items: unknown[], sections: unknown[] = []) => ({
  id, vertical, name, parentId, path: name, position: 0, openCount: items.length, doneCount: 0, items, sections,
});
const reminder = (id: string, text: string, dueAt: string, extra: Record<string, unknown> = {}) => ({
  id, text, dueAt, recurrence: null, vertical: "personal", createdBy: "dave", status: "pending", snoozedUntil: null, phone: null, listId: null, listName: null, ...extra,
});

const garage = item("garage", "Call the garage about the MOT", "personal", null, null, {
  reminder: reminder("garage", "Call the garage about the MOT", `${DAY}T09:00:00Z`, { status: "sent", phone: "01632 960123" }),
});
const invoice = item("invoice", "Pay the window cleaner", "personal", null, null, { dueDate: "2026-11-28" });
const VIEW = {
  day: DAY,
  timeZone: "Europe/London",
  calendarConfigured: true,
  calendarErrors: [],
  events: [{ accountId: "g", calendarId: "primary", calendarName: "Primary", id: "e1", title: "School run", start: `${DAY}T08:15:00Z`, end: `${DAY}T08:45:00Z`, allDay: false, location: null, busy: true, response: null, url: null }],
  focus: [garage, invoice],
  upcoming: [reminder("bins", "Put the bins out", "2026-12-02T19:00:00Z", { recurrence: "FREQ=WEEKLY;BYDAY=WE" })],
  lists: [
    {
      vertical: "personal",
      items: [garage, invoice],
      sections: [
        section("home", "personal", "Home", null, [item("gate", "Fix the gate", "personal", "home", "Home"), item("shed", "Paint the shed", "personal", "home", "Home")]),
        section("garden", "personal", "Garden", null, []),
        section("shopping", "personal", "Shopping", null, [item("milk", "Milk", "personal", "shopping", "Shopping")]),
      ],
    },
    {
      vertical: "dms",
      items: [
        item("chase", "Chase the spindle supplier for a delivery date", "dms", null, null, { createdBy: "agent", taskId: "t1" }),
        item("checkin", "Check in online for EI205. Site: https://webcheckin.aerlingus.com/html/checkIn Booking ref 25WJDW", "dms", null, null),
      ],
      sections: [section("acc", "dms", "Accounting", null, [], [section("vat", "dms", "VAT", "acc", [item("q3", "File the Q3 VAT return", "dms", "vat", "Accounting / VAT")])])],
    },
  ],
  accounts: [],
};

describe.skipIf(!existsSync(CHROMIUM))("Today page (Playwright)", () => {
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

  /** Opens Today; every write the page sends is recorded as "METHOD path body". */
  async function open(page: Page): Promise<string[]> {
    const writes: string[] = [];
    // The page's "today" is the fixture's day, whatever the real date is ("Due today" vs "Due this day").
    await page.clock.setFixedTime(new Date(`${DAY}T10:00:00Z`));
    await page.addInitScript(() => {
      (window as unknown as { WebSocket: unknown }).WebSocket = class {
        send() {}
        close() {}
      };
      localStorage.setItem("cc.connection", JSON.stringify({ baseUrl: "", token: "test-token" }));
    });
    await page.route("**/api/**", async (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname.replace(/^\/api/, "");
      const json = (data: unknown, code = 200) => route.fulfill({ status: code, contentType: "application/json", body: JSON.stringify(data) });
      if (req.method() !== "GET") {
        writes.push(`${req.method()} ${path} ${req.postData() ?? ""}`);
        return json({ ok: true });
      }
      if (path === "/pa/today") return json(VIEW);
      if (path === "/link-preview") {
        const url = new URL(req.url()).searchParams.get("url")!;
        return json({ url, host: new URL(url).hostname, title: "Online check-in | Aer Lingus", description: null, siteName: "Aer Lingus" });
      }
      if (path === "/stats") return json({ pendingApprovals: 0, costTodayUsd: 0 });
      if (path === "/verticals") return json([
        { id: "personal", name: "Personal" },
        { id: "dms", name: "Desktop Machine Shop" },
        { id: "openv", name: "OpenV" },
      ]);
      return json({ error: `unmocked ${path}` }, 404);
    });
    await page.goto(`${base}/#/today`);
    await page.locator(".focus-card").waitFor({ timeout: 20_000 });
    return writes;
  }

  /** Drags `from` (its handle) to a point in `to`: `at` is how far down it (0 top, 1 bottom). */
  async function drag(page: Page, from: Locator, to: Locator, at = 0.5) {
    await from.scrollIntoViewIfNeeded();
    const a = (await from.boundingBox())!;
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2 + 10, { steps: 3 });
    await to.scrollIntoViewIfNeeded();
    const b = (await to.boundingBox())!;
    await page.mouse.move(b.x + Math.min(b.width / 2, 120), b.y + b.height * at, { steps: 8 });
    await page.mouse.up();
  }
  const handle = (page: Page, text: string) => page.locator(".todo-row", { hasText: text }).first().locator(".drag-handle");
  const row = (page: Page, text: string) => page.locator(".todo-row", { hasText: text }).first();
  const sectionHead = (page: Page, name: string) => page.locator(".todo-section > summary", { hasText: name }).first();
  const last = async (writes: string[], n = 1) => {
    await expect.poll(() => writes.length).toBeGreaterThanOrEqual(n);
    return writes[n - 1]!;
  };

  it("shows Focus, the lists that have something, and folds empty sections", async () => {
    for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
      const page = await browser.newPage({ viewport, deviceScaleFactor: 2 });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await open(page);
      // Focus: what is due today or overdue, saying which list it's on; the Reminders card is gone.
      expect(await page.locator(".focus-card .todo-row .todo-words").allTextContents()).toEqual(["Call the garage about the MOT", "Pay the window cleaner"]);
      expect(await page.locator(".focus-card .todo-row").first().locator(".tag").textContent()).toBe("Personal");
      expect(await page.locator(".focus-card").textContent()).toContain("overdue, was due Sat 28 Nov");
      expect(await page.locator(".focus-card").getByRole("button", { name: "Snooze 1h" }).count()).toBe(1);
      expect(await page.locator("#reminders-h").count()).toBe(0);
      // A business with nothing on its list is left out, and offered in "+ List for…".
      expect(await page.locator(".todo-list > summary strong").allTextContents()).toEqual(["Personal", "Desktop Machine Shop"]);
      expect(await page.getByLabel("Show a list").locator("option").allTextContents()).toEqual(["+ List for…", "OpenV"]);
      // An empty section starts folded and quiet; the others open.
      expect(await page.locator(".todo-section.quiet > summary strong").allTextContents()).toEqual(["Garden", "Accounting"].filter((n) => n !== "Accounting"));
      expect(await sectionHead(page, "Garden").evaluate((el) => (el.parentElement as HTMLDetailsElement).open)).toBe(false);
      expect(await sectionHead(page, "Home").evaluate((el) => (el.parentElement as HTMLDetailsElement).open)).toBe(true);
      expect(await page.locator(".todo-row", { hasText: "Chase the spindle" }).getByRole("link", { name: "added by the assistant" }).getAttribute("href")).toBe("#/task/t1");
      // Nothing runs off the side on a phone.
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/today-${viewport.width}.png`, fullPage: true });
      expect(errors).toEqual([]);
      await page.close();
    }
  }, 90_000);

  it("shows a link in a to-do as a card that opens the page, without starting an edit", async () => {
    for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
      const page = await browser.newPage({ viewport, deviceScaleFactor: 2 });
      // The site's icon isn't reachable here: the card falls back to its letter.
      await page.route("https://webcheckin.aerlingus.com/**", (route) => route.fulfill({ status: 404, body: "" }));
      const writes = await open(page);
      const r = row(page, "Check in online");
      // In the words, the address is a short link named by its host.
      const inline = r.locator(".todo-words a.inline-link");
      expect(await inline.textContent()).toBe("webcheckin.aerlingus.com");
      expect(await inline.getAttribute("href")).toBe("https://webcheckin.aerlingus.com/html/checkIn");
      // Under them, a card with the page's title that opens it in a new tab.
      const card = r.locator("a.link-card");
      await expect.poll(() => card.locator(".link-card-title").textContent()).toBe("Online check-in | Aer Lingus");
      expect(await card.getAttribute("href")).toBe("https://webcheckin.aerlingus.com/html/checkIn");
      expect(await card.getAttribute("target")).toBe("_blank");
      expect(await card.locator(".link-card-url").textContent()).toBe("webcheckin.aerlingus.com/html/checkIn");
      // Following the link opens a tab, and leaves the to-do as it was (not in edit mode).
      const [popup] = await Promise.all([page.waitForEvent("popup"), inline.click()]);
      await popup.close();
      expect(await r.locator("input.inline-edit").count()).toBe(0);
      expect(writes).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      if (SHOTS) await r.screenshot({ path: `${SHOTS}/link-card-${viewport.width}.png` });
      await page.close();
    }
  }, 60_000);

  it("drags to-dos into place: within a section, into another, onto a business and onto Focus", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const writes = await open(page);
    // Fix the gate below Paint the shed: index 1 among Home's open to-dos.
    await drag(page, handle(page, "Fix the gate"), row(page, "Paint the shed"), 0.8);
    expect(await last(writes, 1)).toBe(`POST /pa/items/gate/move {"listId":"home","vertical":"personal","index":1}`);
    // Into a folded section, by its name.
    await drag(page, handle(page, "Milk"), sectionHead(page, "Garden"));
    expect(await last(writes, 2)).toBe(`POST /pa/items/milk/move {"listId":"garden","vertical":"personal"}`);
    // Onto another business: the top of its list.
    await drag(page, handle(page, "Paint the shed"), page.locator(".todo-list > summary", { hasText: "Desktop Machine Shop" }));
    expect(await last(writes, 3)).toBe(`POST /pa/items/shed/move {"listId":null,"vertical":"dms"}`);
    // Onto Focus: due today.
    await drag(page, handle(page, "File the Q3 VAT return"), page.locator(".focus-card h3"));
    expect(await last(writes, 4)).toBe(`PATCH /pa/items/q3 {"due":"${DAY}"}`);
    // Escape cancels a drag.
    await handle(page, "Milk").scrollIntoViewIfNeeded();
    const a = (await handle(page, "Milk").boundingBox())!;
    await page.mouse.move(a.x + 5, a.y + 5);
    await page.mouse.down();
    await page.mouse.move(a.x + 5, a.y + 80, { steps: 5 });
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await page.waitForTimeout(200);
    expect(writes).toHaveLength(4);
    await page.close();
  }, 60_000);

  it("drags a section inside another, and reorders sections", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const writes = await open(page);
    await drag(page, sectionHead(page, "Garden").locator(".drag-handle"), sectionHead(page, "Home"), 0.5);
    expect(await last(writes, 1)).toBe(`POST /pa/lists/garden/move {"parentId":"home"}`);
    await drag(page, sectionHead(page, "Shopping").locator(".drag-handle"), sectionHead(page, "Home"), 0.1);
    expect(await last(writes, 2)).toBe(`POST /pa/lists/shopping/move {"parentId":null,"index":0}`);
    // A section can't go into another business.
    await drag(page, sectionHead(page, "Shopping").locator(".drag-handle"), sectionHead(page, "Accounting"), 0.5);
    await page.waitForTimeout(200);
    expect(writes).toHaveLength(2);
    await page.close();
  }, 60_000);

  it("edits a to-do in place, and moves one with Move to… instead of dragging", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const writes = await open(page);
    await row(page, "Fix the gate").locator(".todo-words").click();
    const edit = page.getByLabel("Edit to-do");
    await edit.fill("Fix the gate latch");
    await edit.press("Enter");
    expect(await last(writes, 1)).toBe(`PATCH /pa/items/gate {"text":"Fix the gate latch"}`);

    await row(page, "Milk").locator("details.menu > summary").click();
    await page.getByRole("menuitem", { name: "Move to…" }).click();
    const dialog = page.getByRole("dialog", { name: "Move to…" });
    await dialog.getByLabel("Where").selectOption("dms|vat");
    await page.waitForTimeout(400); // the sheet slides up
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/today-move-390.png` });
    await dialog.getByRole("button", { name: "Move" }).click();
    expect(await last(writes, 2)).toBe(`POST /pa/items/milk/move {"vertical":"dms","listId":"vat"}`);

    await row(page, "Paint the shed").locator("details.menu > summary").click();
    await page.getByRole("menuitem", { name: "Due today" }).click();
    expect(await last(writes, 3)).toBe(`PATCH /pa/items/shed {"due":"${DAY}"}`);
    await page.close();
  }, 60_000);

  it("opens a menu near the bottom of a phone screen upwards, above the tab bar", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await open(page);
    const prompts: string[] = [];
    page.on("dialog", (d) => {
      prompts.push(d.message());
      void d.dismiss();
    });
    // VAT's header just above the tab bar.
    const head = sectionHead(page, "VAT");
    await head.evaluate((el) => {
      const bar = document.querySelector(".tabbar")!.getBoundingClientRect().top;
      window.scrollBy(0, el.getBoundingClientRect().bottom - bar + 12);
    });
    await head.locator("details.menu > summary").click();
    const box = await head.evaluate((el) => {
      const pop = el.querySelector(".menu-pop")!.getBoundingClientRect();
      return { up: el.querySelector("details.menu")!.classList.contains("up"), top: pop.top, bottom: pop.bottom, bar: document.querySelector(".tabbar")!.getBoundingClientRect().top };
    });
    expect(box.up).toBe(true);
    expect(box.bottom).toBeLessThanOrEqual(box.bar);
    expect(box.top).toBeGreaterThan(0);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/today-menu-up-390.png` });
    // Every entry can be reached: the last one, Delete, is above the bar too.
    await page.getByRole("menuitem", { name: "Rename" }).click();
    expect(prompts).toEqual(["Rename section"]);

    // A menu high on the screen still opens downwards.
    await page.evaluate(() => window.scrollTo(0, 0));
    const first = page.locator(".todo-list > summary", { hasText: "Personal" });
    await first.locator("details.menu > summary").click();
    expect(await first.locator("details.menu").evaluate((el) => el.classList.contains("up"))).toBe(false);
    await page.close();
  }, 60_000);
});
