/**
 * What the app last loaded from the server, kept on this device (IndexedDB) so pages still show it
 * with no connection. Keyed by the API path (with its query). Cleared on sign-out.
 */
const DB = "cc-offline";
const STORE = "responses";
/** Copies not refreshed for this long are dropped. */
const KEEP_MS = 45 * 24 * 3600_000;

export type Saved<T = unknown> = { key: string; data: T; at: string };

let opening: Promise<IDBDatabase | null> | null = null;

function db(): Promise<IDBDatabase | null> {
  opening ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "key" });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null); // no IndexedDB (private mode in some browsers): nothing is kept
    }
  });
  return opening;
}

function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  return db().then(
    (d) =>
      new Promise<T | null>((resolve) => {
        if (!d) return resolve(null);
        try {
          const req = fn(d.transaction(STORE, mode).objectStore(STORE));
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      }),
  );
}

export async function saveResponse(key: string, data: unknown, now = new Date()): Promise<void> {
  await run("readwrite", (s) => s.put({ key, data, at: now.toISOString() } satisfies Saved));
}

export async function savedResponse<T>(key: string): Promise<Saved<T> | null> {
  return ((await run("readonly", (s) => s.get(key))) as Saved<T> | undefined) ?? null;
}

/** Everything kept (sign-out). */
export async function clearSaved(): Promise<void> {
  await run("readwrite", (s) => s.clear());
}

/** Drops copies that haven't been refreshed in KEEP_MS. */
export async function pruneSaved(now = Date.now()): Promise<void> {
  const all = ((await run("readonly", (s) => s.getAll())) ?? []) as Saved[];
  const old = all.filter((r) => now - Date.parse(r.at) > KEEP_MS).map((r) => r.key);
  for (const key of old) await run("readwrite", (s) => s.delete(key));
}

/**
 * API reads worth keeping for offline: what Dave reads. Not sign-in, accounts and secrets,
 * storage and device admin, or anything live-only.
 */
const NOT_KEPT = ["/auth", "/integrations", "/storage", "/desktop", "/jobs", "/nodes", "/push", "/voice/", "/help/search", "/link-preview"];

export function keepsOffline(path: string): boolean {
  return !NOT_KEPT.some((p) => path.startsWith(p));
}
