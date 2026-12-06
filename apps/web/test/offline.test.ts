import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { precacheList } from "../scripts/precache";
import type { Lesson, TripSummary } from "../src/api";
import { createApi, OfflineError } from "../src/api";
import { markOnline, onlineState } from "../src/offline/online";
import { keepsOffline } from "../src/offline/store";
import { lessonsToKeep, overCap, upcomingTrips } from "../src/offline/warm";

const conn = { baseUrl: "https://cc.test", token: null };

afterEach(() => {
  vi.unstubAllGlobals();
  markOnline();
});

describe("the API offline", () => {
  it("refuses a change with OfflineError when the server can't be reached, and goes offline", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    const api = createApi(conn as never);
    await expect(api.approve("p1")).rejects.toBeInstanceOf(OfflineError);
    expect(onlineState().online).toBe(false);
  });

  it("treats a 502 while Railway deploys as offline, not as the server's answer", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Bad Gateway", { status: 502 })));
    const api = createApi(conn as never);
    await expect(api.approve("p1")).rejects.toThrow(/You're offline, so that can't be done now/);
    // A read with nothing kept says so, rather than "Failed to fetch".
    await expect(api.stats()).rejects.toThrow(/wasn't saved on this device/);
  });

  it("is back online with the next reply that gets through", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue(Response.json({ ok: true })));
    const api = createApi(conn as never);
    await expect(api.stats()).rejects.toBeInstanceOf(OfflineError);
    expect(onlineState().online).toBe(false);
    await api.stats();
    expect(onlineState().online).toBe(true);
  });

  it("keeps what Dave reads, never sign-in, accounts or live-only replies", () => {
    for (const p of ["/pa/today", "/learning", "/travel/trips/t1", "/brain/note?path=a.md", "/proposals?status=pending", "/notifications?limit=100"]) expect(keepsOffline(p)).toBe(true);
    for (const p of ["/auth/me", "/integrations", "/storage", "/push/devices", "/voice/config", "/link-preview?url=x"]) expect(keepsOffline(p)).toBe(false);
  });
});

describe("what's kept for offline", () => {
  const trip = (id: string, startDate: string | null, endDate: string | null, status: TripSummary["status"] = "booked") =>
    ({ id, title: id, status, destination: null, startDate, endDate, travellers: [], tags: [], notes: "", jobsListId: null, itemCount: 0, packed: 0, toPack: 0 }) as TripSummary;

  it("keeps the files of trips under way or starting within two months", () => {
    const trips = [
      trip("now", "2026-12-01", "2026-12-10"),
      trip("soon", "2027-01-20", "2027-01-27"),
      trip("later", "2027-06-01", "2027-06-10"),
      trip("past", "2026-11-01", "2026-11-05"),
      trip("done", "2026-12-01", "2026-12-10", "done"),
      trip("undated", null, null),
    ];
    expect(upcomingTrips(trips, "2026-12-06").map((t) => t.id)).toEqual(["now", "soon", "undated"]);
  });

  it("keeps today's recording, then the newest lessons not done", () => {
    const audio = { id: "a", url: "/media/a", voice: "v", seconds: 60, chapters: [], recorded: "", checked: 0, flagged: [] };
    const l = (path: string, status: string, rec = true) => ({ path, status, audio: rec ? { ...audio, url: `/media/${path}` } : null }) as unknown as Lesson;
    const lessons = [l("a", "new"), l("b", "done"), l("c", "new", false), l("d", "started"), l("e", "new"), l("f", "new"), l("g", "new"), l("h", "new")];
    expect(lessonsToKeep(l("e", "new"), lessons).map((x) => x.path)).toEqual(["e", "a", "d", "f", "g"]);
    expect(lessonsToKeep(null, lessons)).toHaveLength(5);
  });

  it("drops the oldest files over the cap, but not what was just asked for", () => {
    const index = {
      "/media/old": { bytes: 100, at: "2026-11-01T00:00:00Z" },
      "/media/mid": { bytes: 100, at: "2026-11-15T00:00:00Z" },
      "/media/new": { bytes: 100, at: "2026-12-01T00:00:00Z" },
      "/media/wanted": { bytes: 100, at: "2026-10-01T00:00:00Z" },
    };
    expect(overCap(index, new Set(["/media/wanted"]), 250)).toEqual(["/media/old", "/media/mid"]);
    expect(overCap(index, new Set(), 400)).toEqual([]);
  });
});

describe("the app kept on the device", () => {
  it("keeps every built file but the lesson voice's runtime, which downloads only when used", () => {
    const dist = mkdtempSync(join(tmpdir(), "cc-dist-"));
    mkdirSync(join(dist, "assets"));
    mkdirSync(join(dist, "screenshots"));
    for (const f of ["index.html", "sw.js", "version.json", "manifest.webmanifest", "assets/index-abc.js", "assets/index-abc.js.map", "assets/maplibre-gl-x.js", "assets/kokoro-DH.js", "assets/ort-wasm-simd-threaded.jsep-B0.wasm", "screenshots/wide.png"]) {
      writeFileSync(join(dist, f), "x");
    }
    expect(precacheList(dist)).toEqual(["/", "/assets/index-abc.js", "/assets/maplibre-gl-x.js", "/manifest.webmanifest"]);
  });
});
