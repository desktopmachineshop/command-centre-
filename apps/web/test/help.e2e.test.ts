/**
 * Context-sensitive help (src/help.ts): every help key in the app exists in the docs, and the
 * header "?" and F1 open the help page for the route and the focused field in a new tab, from
 * the server's /help. The browser part runs in real Chromium with the server mocked, and is
 * skipped when no Chromium is installed.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Page } from "playwright-core";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { helpTopics } from "../scripts/help-topics";
import { helpPath, topicUrl, viewKey } from "../src/help";
import TOPICS from "../src/help-topics.json";

const CHROMIUM = process.env.PW_CHROMIUM ?? "/opt/pw-browsers/chromium";
const SHOTS = process.env.HELP_SHOTS; // a folder for screenshots, when set
const DOCS = "/help";
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

const files = (dir: string, ext: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p, ext) : p.endsWith(ext) ? [p] : [];
  });

describe("help keys", () => {
  const docKeys = new Set(
    files(here("../../../docs/topics"), ".dita").flatMap((f) =>
      [...readFileSync(f, "utf8").matchAll(/<resourceid appname="command-centre" appid="([^"]+)"/g)].map((m) => m[1]!),
    ),
  );
  /** A key is covered by its own topic or, failing that, a parent's. */
  const covered = (key: string) => key.split(".").some((_, i, parts) => docKeys.has(parts.slice(0, parts.length - i).join(".")));

  it("every data-help-key and data-help-pane in the app has its own topic in docs/", () => {
    const used = files(here("../src"), ".tsx").flatMap((f) =>
      [...readFileSync(f, "utf8").matchAll(/data-help-(?:key|pane)="([^"]+)"/g)].map((m) => m[1]!),
    );
    expect(used.length).toBeGreaterThan(20);
    expect(used.filter((k) => !docKeys.has(k))).toEqual([]);
  });

  it("every page in NAV has a route in help-contexts.yaml that resolves to a topic", () => {
    const routes = Object.fromEntries(
      [...readFileSync(here("../../../docs/help-contexts.yaml"), "utf8").matchAll(/^ {6}(\/[^:\s]*(?::\w+)?[^:\s]*): ([\w.-]+)$/gm)].map((m) => [m[1]!, m[2]!]),
    );
    const nav = [...readFileSync(here("../src/App.tsx"), "utf8").matchAll(/\{ key: "([\w-]+)", label:/g)].map((m) => m[1]!);
    expect(nav.length).toBeGreaterThan(10);
    for (const page of nav) {
      const key = routes[`/${page}`] ?? routes[`/${page}/**`];
      expect(key, `route for /${page}`).toBeTruthy();
      expect(covered(key!), `topic for ${key}`).toBe(true);
    }
  });

  it("help-topics.json is up to date with docs/ (pnpm --filter @cc/web help-topics)", () => {
    expect(TOPICS).toEqual(helpTopics());
  });

  it("maps hash routes to pages, and signals to sections, falling back to parents", () => {
    expect(helpPath("")).toBe("/inbox");
    expect(helpPath("#/task/abc?n=1")).toBe("/task/abc");
    expect(helpPath("#/brain/dms%2Fnote.md")).toBe("/brain/dms%2Fnote.md");
    expect(viewKey("/task/abc")).toBe("inbox.task");
    expect(topicUrl(DOCS, "/approvals", { focus: "approvals.revise" })).toBe(`${DOCS}/topics/work/approvals.html#revise`);
    expect(topicUrl(DOCS, "/approvals", { focus: "approvals.revise.note" })).toBe(`${DOCS}/topics/work/approvals.html#revise`);
    expect(topicUrl(DOCS, "/org", { pane: "org.policies" })).toBe(`${DOCS}/topics/business/org.html#policies`);
    expect(topicUrl(DOCS, "/task/abc")).toBe(`${DOCS}/topics/work/task.html`);
    expect(topicUrl(DOCS, "/nowhere")).toBe(`${DOCS}/`);
    // Every page in NAV, and the routes without one, open a real page.
    const nav = [...readFileSync(here("../src/App.tsx"), "utf8").matchAll(/\{ key: "([\w-]+)", label:/g)].map((m) => m[1]!);
    for (const page of [...nav, "task/x", "briefing/x", ""]) expect(topicUrl(DOCS, `/${page}`), page).not.toBe(`${DOCS}/`);
  });
});

describe.skipIf(!existsSync(CHROMIUM))("help button (Playwright)", () => {
  let vite: ViteDevServer;
  let browser: Browser;
  let base: string;

  beforeAll(async () => {
    process.env.CC_SERVER_URL ??= "http://127.0.0.1:9";
    vite = await createServer({ root: here(".."), logLevel: "error", server: { port: 0, host: "127.0.0.1" } });
    await vite.listen();
    base = `http://127.0.0.1:${(vite.httpServer!.address() as AddressInfo).port}`;
    browser = await chromium.launch({ executablePath: CHROMIUM });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await vite?.close();
  });

  async function open(page: Page, hash = "#/inbox") {
    await page.addInitScript(() => {
      (window as unknown as { WebSocket: unknown }).WebSocket = class {
        send() {}
        close() {}
      };
      window.open = ((url: string) => {
        (window as unknown as { __opened: string[] }).__opened = [...((window as unknown as { __opened?: string[] }).__opened ?? []), url];
        return null;
      }) as typeof window.open;
    });
    await page.route("**/api/**", async (route) => {
      const path = new URL(route.request().url()).pathname.replace(/^\/api/, "");
      const json = (data: unknown, code = 200) => route.fulfill({ status: code, contentType: "application/json", body: JSON.stringify(data) });
      if (path === "/auth/me") return json({ via: "session", user: { id: "u1", email: "dave@example.com", name: "Dave" } });
      if (path === "/stats") return json({ day: "2026-11-03", pendingApprovals: 1, costTodayUsd: 0.4, costTodayByVertical: {}, budgets: { globalUsd: 5, verticals: {} } });
      if (path === "/verticals") return json([{ id: "dms", name: "Desktop Machine Shop" }]);
      if (path === "/proposals") return json([]);
      if (path === "/tasks") return json([]);
      if (path === "/digest") return json({ totals: { costUsd: 0.4, counts: { done: 3, failed: 0, deferred: 0, autoActions: 1, pendingApprovals: 1, jobs: 0 } }, digests: [] });
      if (path === "/notifications/unread-count") return json({ unread: 0 });
      return json({ error: `unmocked ${path}` }, 404);
    });
    await page.goto(`${base}/${hash}`);
    await page.getByRole("button", { name: /Help for this page/ }).waitFor({ timeout: 20_000 });
  }
  const opened = (page: Page) => page.evaluate(() => (window as unknown as { __opened?: string[] }).__opened ?? []);

  it("? opens the help page for the route in a new tab", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await open(page, "#/approvals");
    await page.getByRole("button", { name: /Help for this page/ }).click();
    expect(await opened(page)).toEqual([`${DOCS}/topics/work/approvals.html`]);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/help-button-desktop.png` });
    expect(errors).toEqual([]);
  }, 60_000);

  it("F1 opens the focused field's section", async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await open(page, "#/chat");
    await page.getByRole("combobox", { name: "Send to" }).focus();
    await page.keyboard.press("F1");
    expect(await opened(page)).toEqual([`${DOCS}/topics/work/chat.html#send-to`]);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/help-button-phone.png` });
  }, 60_000);
});
