/**
 * The live card in real Chromium with the server mocked: a PC rendering a video shows its CPU,
 * memory, GPU and disk docked on every page, in place on the Devices page, and goes when the job
 * ends. Skipped when no Chromium is installed. LIVE_SHOTS=<dir> keeps screenshots.
 */
import { existsSync, mkdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Browser, chromium, type Page } from "playwright-core";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const CHROMIUM = process.env.PW_CHROMIUM ?? "/opt/pw-browsers/chromium";
const SHOTS = process.env.LIVE_SHOTS;
const GB = 1024 ** 3;

describe.skipIf(!existsSync(CHROMIUM))("live device card (Playwright)", () => {
  let vite: ViteDevServer;
  let browser: Browser;
  let base: string;

  beforeAll(async () => {
    process.env.CC_SERVER_URL ??= "http://127.0.0.1:9";
    vite = await createServer({ root: fileURLToPath(new URL("..", import.meta.url)), logLevel: "error", server: { port: 0, host: "127.0.0.1" } });
    await vite.listen();
    base = `http://127.0.0.1:${(vite.httpServer!.address() as AddressInfo).port}`;
    browser = await chromium.launch({ executablePath: CHROMIUM });
    if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await vite?.close();
  });

  const live = () => ({
    nodeId: "studio",
    name: "Studio PC",
    sample: {
      at: new Date().toISOString(),
      cpu: 0.72,
      cores: 16,
      memUsed: 21.4 * GB,
      memTotal: 32 * GB,
      gpu: { name: "NVIDIA GeForce RTX 4070", load: 0.91, memUsed: 7.1 * GB, memTotal: 12 * GB },
      disk: { free: 212 * GB, total: 1000 * GB },
    },
    job: { id: "j1", kind: "video.render", progress: 0.42 },
  });

  /** A page whose WebSocket the test drives: `window.__push(msg)` delivers a live message. */
  async function open(path: string, opts: { width: number; height: number; dark?: boolean }): Promise<{ page: Page; errors: string[] }> {
    const page = await browser.newPage({ viewport: { width: opts.width, height: opts.height }, colorScheme: opts.dark ? "dark" : "light" });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => {
      const w = window as unknown as { WebSocket: unknown; __push: (m: unknown) => void };
      // Every socket the app opened (development mode can open more than one).
      const socks: { onmessage?: (e: { data: string }) => void }[] = [];
      w.__push = (m) => {
        for (const s of socks) s.onmessage?.({ data: JSON.stringify(m) });
      };
      w.WebSocket = class {
        static OPEN = 1;
        readyState = 1;
        onopen?: () => void;
        onmessage?: (e: { data: string }) => void;
        constructor() {
          socks.push(this);
          setTimeout(() => {
            this.onopen?.();
            this.onmessage?.({ data: JSON.stringify({ type: "welcome", role: "client" }) });
          }, 0);
        }
        send() {}
        close() {}
      };
      localStorage.setItem("cc.connection", JSON.stringify({ baseUrl: "", token: "test-token" }));
    });
    const now = new Date().toISOString();
    await page.route("**/api/**", async (route) => {
      const p = new URL(route.request().url()).pathname.replace(/^\/api/, "");
      const json = (data: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
      if (p === "/stats") return json({ pendingApprovals: 0, costTodayUsd: 0, activeTasks: 0 });
      if (p === "/verticals") return json([]);
      if (p === "/nodes/live") return json([live()]);
      if (p === "/nodes") return json([{ id: "studio", name: "Studio PC", capabilities: ["ffmpeg", "gpu", "browser"], online: true, lastSeen: now }]);
      if (p === "/jobs") return json([{ id: "j1", kind: "video.render", requires: ["ffmpeg"], payload: {}, status: "running", nodeId: "studio", progress: 0.42, result: null, createdAt: now, updatedAt: now }]);
      if (p === "/desktop/devices") return json([]);
      if (p === "/desktop/installer") return json({ installer: null });
      return json({ error: `unmocked ${p}` }, 404);
    });
    await page.goto(`${base}/#/${path}`);
    return { page, errors };
  }

  it("docks the card on any page while a PC renders, and takes it away when the job ends", async () => {
    const { page, errors } = await open("settings/general", { width: 1440, height: 900 });
    const dock = page.getByRole("region", { name: "Devices at work" });
    const card = dock.getByRole("region", { name: "Studio PC at work" });
    await card.waitFor({ timeout: 20_000 });
    expect(await card.textContent()).toContain("Rendering a video");
    expect(await card.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("42");
    expect(await card.getByRole("meter", { name: "CPU" }).getAttribute("aria-valuenow")).toBe("72");
    expect(await card.getByRole("meter", { name: "GPU" }).getAttribute("aria-valuenow")).toBe("91");
    expect(await card.textContent()).toContain("21.4 GB of 32.0 GB");
    expect(await card.textContent()).toContain("212 GB free");
    if (SHOTS) await page.screenshot({ path: join(SHOTS, "dock-desktop-light.png") });

    // A newer report moves the meters.
    await page.evaluate((m) => (window as unknown as { __push: (m: unknown) => void }).__push(m), {
      type: "node.resources",
      nodeId: "studio",
      live: { ...live(), sample: { ...live().sample, cpu: 0.3 }, job: { id: "j1", kind: "video.render", progress: 0.8 } },
    });
    await expect.poll(() => card.getByRole("meter", { name: "CPU" }).getAttribute("aria-valuenow")).toBe("30");

    // Hide folds it to a button, which brings it back.
    await dock.getByRole("button", { name: "Hide the live cards" }).click();
    const pill = page.getByRole("button", { name: /Show what's at work: 1 device/ });
    await pill.waitFor();
    expect(await card.count()).toBe(0);
    await pill.click();
    await card.waitFor();

    // The job ends: the card goes.
    await page.evaluate(() => (window as unknown as { __push: (m: unknown) => void }).__push({ type: "node.resources", nodeId: "studio", live: null }));
    await dock.waitFor({ state: "detached" });
    expect(errors).toEqual([]);
    await page.close();
  }, 60_000);

  it("shows the card in place on the Devices page instead of docked", async () => {
    const { page, errors } = await open("devices", { width: 390, height: 844 });
    const row = page.locator(".device-row", { hasText: "Studio PC" });
    await row.getByRole("region", { name: "Studio PC at work" }).waitFor({ timeout: 20_000 });
    expect(await page.getByRole("region", { name: "Devices at work" }).count()).toBe(0);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, "devices-phone-light.png"), fullPage: true });
    expect(errors).toEqual([]);
    await page.close();
  }, 60_000);

  it.runIf(!!SHOTS)("looks right on a phone and in the dark", async () => {
    for (const [name, size, dark] of [
      ["dock-phone-dark", { width: 390, height: 844 }, true],
      ["dock-desktop-dark", { width: 1440, height: 900 }, true],
      ["dock-phone-light", { width: 390, height: 844 }, false],
    ] as const) {
      const { page } = await open("settings/general", { ...size, dark });
      await page.getByRole("region", { name: "Studio PC at work" }).waitFor({ timeout: 20_000 });
      await page.screenshot({ path: join(SHOTS!, `${name}.png`) });
      await page.close();
    }
  }, 90_000);
});
