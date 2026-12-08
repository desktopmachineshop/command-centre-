// Service worker: the whole app kept on the device (it opens offline), and web push notifications.
importScripts("/sw-notify.js"); // notifications
// Filled in by the build (vite.config.ts, "cc-precache"): this build's id and every file it needs.
const BUILD = "dev";
const PRECACHE = [];
const APP = `cc-app-${BUILD}`;
/** How long a page load waits for the server before opening the copy kept here. */
const NAV_TIMEOUT_MS = 3500;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(APP);
      // Files whose names haven't changed since the last build are already here: copy them
      // across instead of downloading them again (hashed names change only when the file does).
      await Promise.all(
        PRECACHE.map(async (path) => {
          const fresh = path === "/" || !path.startsWith("/assets/");
          const kept = fresh ? null : await caches.match(path);
          if (kept) return cache.put(path, kept);
          const res = await fetch(path, { cache: "no-cache" });
          if (!res.ok) throw new Error(`${path}: ${res.status}`);
          return cache.put(path, res);
        }),
      );
    })(),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // Keep this build and the one before it (a page still open on it may load one of its chunks);
      // drop older app copies and the old shell cache. Other caches (saved files) are left alone.
      const apps = (await caches.keys()).filter((k) => k.startsWith("cc-app-") || k.startsWith("cc-shell-"));
      const keep = new Set([APP, ...(await previousBuild(apps))]);
      await Promise.all(apps.filter((k) => !keep.has(k)).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

/** The most recently made app cache other than this one (caches.keys lists them in creation order). */
async function previousBuild(apps) {
  const others = apps.filter((k) => k !== APP && k.startsWith("cc-app-"));
  return others.length ? [others[others.length - 1]] : [];
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  // Files kept for offline (src/offline/warm.ts): trip documents, lesson recordings.
  if (TRAVEL_FILE.test(url.pathname)) return event.respondWith(fileOrKept(req));
  if (url.pathname.startsWith("/media/")) return event.respondWith(keptOrFile(req));
  // The help (/help) is the server's own pages, signed in by cookie: never this app's page.
  if (["/api", "/ws", "/mcp", "/media", "/oauth", "/help", "/version.json", "/sw.js"].some((p) => url.pathname.startsWith(p))) return;
  if (req.mode === "navigate") return event.respondWith(page(req));
  // Built files have the hash of their contents in their names: what's kept here is always right.
  if (url.pathname.startsWith("/assets/")) return event.respondWith(kept(req));
  event.respondWith(fresh(req));
});

/**
 * A page load: the server's page when it answers in time, else the copy kept here. A 502 while
 * Railway deploys or a slow, failing network counts as no answer, so the app still opens.
 */
async function page(req) {
  try {
    const res = await withTimeout(fetch(req), NAV_TIMEOUT_MS);
    if (res.ok) return res;
    if (res.status < 500) return res;
  } catch {
    // offline or too slow
  }
  return (await caches.match("/")) ?? Response.error();
}

async function kept(req) {
  const hit = await caches.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) {
    const copy = res.clone();
    caches.open(APP).then((c) => c.put(req, copy));
  }
  return res;
}

/** Icons, the manifest and the like: the server's copy when it answers, else the one kept here. */
async function fresh(req) {
  try {
    const res = await fetch(req);
    if (res.ok || res.status < 500) return res;
  } catch {
    // offline
  }
  return (await caches.match(req)) ?? Response.error();
}

// --- files kept for offline ---
/** Kept by the app (src/offline/warm.ts); this worker only reads it. */
const FILES = "cc-files";
const TRAVEL_FILE = /^\/api\/travel\/(documents|files)\/[^/]+\/file$/;

/** A trip document: the server's copy when it answers (it may have changed), else the kept one. */
async function fileOrKept(req) {
  try {
    const res = await fetch(req);
    if (res.ok || res.status < 500) return res;
  } catch {
    // offline
  }
  return (await keptFile(req)) ?? Response.error();
}

/** A recording (/media/<id>, never changes): the kept copy when there is one, else the server's. */
async function keptOrFile(req) {
  return (await keptFile(req)) ?? fetch(req);
}

/** The kept copy, as asked for: the whole file, or the bytes a media player's Range header wants. */
async function keptFile(req) {
  const cache = await caches.open(FILES);
  const hit = await cache.match(req.url, { ignoreVary: true });
  if (!hit) return null;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
  if (!range) return hit;
  const blob = await hit.blob();
  const size = blob.size;
  const start = range[1] === "" ? Math.max(0, size - Number(range[2])) : Number(range[1]);
  const end = range[1] !== "" && range[2] !== "" ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start >= size || start > end) {
    return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
  }
  return new Response(blob.slice(start, end + 1), {
    status: 206,
    headers: {
      "content-type": hit.headers.get("content-type") ?? blob.type,
      "content-range": `bytes ${start}-${end}/${size}`,
      "content-length": String(end - start + 1),
      "accept-ranges": "bytes",
    },
  });
}

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms))]);
}

// --- notifications: categories, tags, actions, badge (pure logic in sw-notify.js) ---
self.addEventListener("push", (event) => {
  let payload;
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { title: "Command Centre", body: event.data ? event.data.text() : "" };
  }
  const { title, options } = self.CCNotify.notificationOptions(payload);
  const badge =
    typeof payload.unread === "number" && self.navigator.setAppBadge
      ? (payload.unread > 0 ? self.navigator.setAppBadge(payload.unread) : self.navigator.clearAppBadge()).catch(() => {})
      : Promise.resolve();
  event.waitUntil(Promise.all([self.registration.showNotification(title, options), badge]));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  // Reminder buttons (Done, Snooze 1h) act in the background through their pre-signed link.
  const background = self.CCNotify.backgroundAction(event.notification.data, event.action);
  if (background) {
    // Offline (or the server down) the action can't be done: say so rather than lose it silently.
    event.waitUntil(
      fetch(background, { method: "POST" })
        .then((res) => {
          if (!res.ok) throw new Error(String(res.status));
        })
        .catch(() =>
          self.registration.showNotification("Couldn't reach Command Centre", {
            body: "That wasn't done. Try again when you're back online.",
            tag: "cc-offline-action",
            icon: "/icons/icon-192.png",
          }),
        ),
    );
    return;
  }
  // Approve/Reject open the confirm step in the app; nothing is approved from the lock screen.
  const target = self.CCNotify.appUrl(self.CCNotify.clickTarget(event.notification.data, event.action));
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
      const existing = wins.find((w) => new URL(w.url).origin === self.location.origin);
      if (existing) {
        return existing.focus().then((w) => (w || existing).navigate(target));
      }
      return self.clients.openWindow(target);
    }),
  );
});
// --- end notifications ---
