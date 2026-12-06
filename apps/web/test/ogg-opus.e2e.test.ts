/**
 * A lesson recording made on the device, as it leaves the device: the browser's own Opus encoder
 * (WebCodecs) and our Ogg pages must make a file ffmpeg (the server's converter) reads back at the
 * right length. Needs Chromium (PW_CHROMIUM) and ffmpeg; skipped otherwise.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { type Browser, chromium } from "playwright-core";
import { createServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const CHROMIUM = process.env.PW_CHROMIUM ?? "/opt/pw-browsers/chromium";
const ready = existsSync(CHROMIUM) && spawnSync("ffmpeg", ["-version"]).status === 0;

describe.skipIf(!ready)("a device's recording in Ogg Opus (Chromium, ffmpeg)", () => {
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

  it("encodes 30 seconds of speech-like sound that ffmpeg reads back at the same length, small", async () => {
    const page = await browser.newPage();
    await page.goto(`${base}/manifest.webmanifest`); // any page on the dev server's origin
    const b64 = (await page.evaluate(`(async () => {
      const { encodeOggOpus } = await import("/src/learning/ogg-opus.ts");
      const rate = 24000, n = rate * 30, s = new Float32Array(n);
      for (let i = 0; i < n; i++) s[i] = 0.3 * Math.sin((2 * Math.PI * (180 + 40 * Math.sin(i / 4000)) * i) / rate);
      const ogg = await encodeOggOpus(s, rate);
      if (!ogg) return null;
      let bin = "";
      for (const b of ogg) bin += String.fromCharCode(b);
      return btoa(bin);
    })()`)) as string | null;
    expect(b64).not.toBeNull();
    const ogg = Buffer.from(b64!, "base64");
    // 32 kbit/s: about 4 KB a second, against 48 KB as PCM.
    expect(ogg.length).toBeLessThan(30 * 6000);
    const pcm = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-f", "s16le", "-ac", "1", "-ar", "24000", "pipe:1"], { input: ogg, maxBuffer: 1 << 26 });
    expect(pcm.status, pcm.stderr.toString()).toBe(0);
    expect(pcm.stdout.length / 2 / 24000).toBeCloseTo(30, 1);
    await page.close();
  }, 60_000);
});
