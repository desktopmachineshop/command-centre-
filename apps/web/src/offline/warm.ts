import type { Api, Lesson, TripSummary } from "../api";

/**
 * Keeps what Dave is likely to want offline on the device before the connection goes: loading it
 * through the API saves the replies (store.ts), and the files behind them (upcoming trips'
 * documents, the newest lessons' recordings) go into the `cc-files` cache, which the service worker
 * answers from when the server can't be reached (public/sw.js). Runs in the background, at most
 * every few hours, and keeps the files under a size cap, dropping the oldest first.
 */
export const FILES = "cc-files";
const INDEX = "cc.files";
const LAST = "cc.warmed";
/** How often to fetch it all again. */
const EVERY_MS = 4 * 3600_000;
/** Files kept for offline, at most. */
export const FILES_CAP_BYTES = 300 * 1024 * 1024;
/** Trips starting within this many days (or under way) have their files kept. */
const TRIP_DAYS = 60;
/** Lessons whose recordings are kept: the newest few not done yet. */
const LESSONS = 5;

type FileIndex = Record<string, { bytes: number; at: string }>;

function readIndex(): FileIndex {
  try {
    return JSON.parse(localStorage.getItem(INDEX) ?? "{}") as FileIndex;
  } catch {
    return {};
  }
}
function writeIndex(index: FileIndex): void {
  try {
    localStorage.setItem(INDEX, JSON.stringify(index));
  } catch {
    // full storage: the cap still applies next time
  }
}

/** The trips worth having offline: under way, or starting within TRIP_DAYS. */
export function upcomingTrips(trips: TripSummary[], today: string): TripSummary[] {
  const until = new Date(Date.parse(`${today}T00:00:00Z`) + TRIP_DAYS * 86_400_000).toISOString().slice(0, 10);
  return trips.filter((t) => t.status !== "done" && (!t.endDate || t.endDate >= today) && (!t.startDate || t.startDate <= until));
}

/** The lessons whose recordings to keep: today's, then the newest not done yet. */
export function lessonsToKeep(todays: Lesson | null, lessons: Lesson[]): Lesson[] {
  const open = lessons.filter((l) => l.status !== "done" && l.audio);
  const pick = todays?.audio ? [todays, ...open.filter((l) => l.path !== todays.path)] : open;
  return pick.slice(0, LESSONS);
}

/**
 * Which kept files to drop so the rest fit under `cap`: the oldest first, never one of `keep`
 * (what this round just asked for) unless those alone are over the cap.
 */
export function overCap(index: FileIndex, keep: Set<string>, cap = FILES_CAP_BYTES): string[] {
  let total = Object.values(index).reduce((n, f) => n + f.bytes, 0);
  const drop: string[] = [];
  const oldest = Object.entries(index).sort(([ua, a], [ub, b]) => Number(keep.has(ua)) - Number(keep.has(ub)) || a.at.localeCompare(b.at));
  for (const [url, f] of oldest) {
    if (total <= cap) break;
    drop.push(url);
    total -= f.bytes;
  }
  return drop;
}

/** Keeps one file (same-origin URL) in `cc-files`, unless it's already there. */
async function keepFile(cache: Cache, url: string, index: FileIndex): Promise<void> {
  if (index[url] && (await cache.match(url))) return;
  const res = await fetch(url, { credentials: "include" });
  if (!res.ok) return;
  const blob = await res.blob();
  await cache.put(url, new Response(blob, { headers: { "content-type": res.headers.get("content-type") ?? blob.type, "content-length": String(blob.size) } }));
  index[url] = { bytes: blob.size, at: new Date().toISOString() };
}

/** Same-origin path of a recording's URL (absolute or not); null for another host's. */
function samePath(url: string): string | null {
  try {
    const u = new URL(url, location.origin);
    return u.origin === location.origin ? u.pathname + u.search : null;
  } catch {
    return null;
  }
}

/** Keeps one file for offline now (a recording this device just made), within the cap. */
export async function keepFileNow(url: string): Promise<void> {
  const path = samePath(url);
  if (!path || typeof caches === "undefined") return;
  try {
    const cache = await caches.open(FILES);
    const index = readIndex();
    await keepFile(cache, path, index);
    for (const old of overCap(index, new Set([path]))) {
      await cache.delete(old);
      delete index[old];
    }
    writeIndex(index);
  } catch {
    // kept next time warmOffline runs
  }
}

/** How much is kept for offline on this device, in bytes (Settings). */
export function keptFilesBytes(): number {
  return Object.values(readIndex()).reduce((n, f) => n + f.bytes, 0);
}

let running = false;

/** Fetches it all, if it hasn't been done in the last few hours (or `force`). Never throws. */
export async function warmOffline(api: Api, { force = false, now = new Date() } = {}): Promise<void> {
  if (running || !navigator.onLine) return;
  const last = Number(localStorage.getItem(LAST) ?? 0);
  if (!force && now.getTime() - last < EVERY_MS) return;
  running = true;
  const soft = <T>(p: Promise<T>) => p.catch(() => null);
  try {
    // Ask the browser not to clear what's kept when space runs low (granted to installed apps).
    void navigator.storage?.persist?.().catch(() => false);
    const today = now.toISOString().slice(0, 10);
    // The replies themselves are saved by the API as they load.
    // The same calls the pages make (the saved copy is found by its exact path): Inbox, Today,
    // Notifications, Activity, Travel, Brain and Learning as they first open.
    const [trips, learning, docs] = await Promise.all([
      soft(api.trips()),
      soft(api.learning()),
      soft(api.travelDocuments()),
      soft(api.today()),
      soft(api.brainList()),
      soft(api.proposals("pending")),
      soft(api.tasks("failed", { feed: "1" })),
      soft(api.tasks("awaiting_approval")),
      soft(api.tasks(undefined, { feed: "1" })),
      soft(api.notifications({ unread: true, limit: 100 })),
      soft(api.notifications({ limit: 100 })),
      soft(api.digest()),
      soft(api.stats()),
    ]);
    const files: string[] = [];
    for (const t of upcomingTrips(trips ?? [], today)) {
      const view = await soft(api.trip(t.id));
      for (const f of view?.documents?.files ?? []) if (f.kind !== "note") files.push(`/api/travel/files/${f.id}/file`);
    }
    for (const d of docs ?? []) if (d.file) files.push(`/api/travel/documents/${d.id}/file`);
    if (learning) {
      for (const l of lessonsToKeep(learning.todays, learning.lessons)) {
        await soft(api.lesson(l.path));
        const audio = l.audio && samePath(l.audio.url);
        if (audio) files.push(audio);
      }
    }
    if (typeof caches !== "undefined") {
      const cache = await caches.open(FILES);
      const index = readIndex();
      for (const url of files) await soft(keepFile(cache, url, index));
      for (const url of overCap(index, new Set(files))) {
        await cache.delete(url);
        delete index[url];
      }
      writeIndex(index);
    }
    localStorage.setItem(LAST, String(now.getTime()));
  } catch {
    // Offline part-way, or storage refused: try again next time.
  } finally {
    running = false;
  }
}

/** Everything kept for offline (sign-out). */
export async function clearKeptFiles(): Promise<void> {
  try {
    localStorage.removeItem(INDEX);
    localStorage.removeItem(LAST);
    if (typeof caches !== "undefined") await caches.delete(FILES);
  } catch {
    // nothing kept
  }
}
