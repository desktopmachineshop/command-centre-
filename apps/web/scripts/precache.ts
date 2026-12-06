import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

/** Built files the service worker doesn't keep: itself, what must always come fresh, and the install-prompt screenshots. */
const SKIP = new Set(["sw.js", "version.json", "index.html"]);
const SKIP_DIRS = new Set(["screenshots"]);

/**
 * Every file under `dist` the app may need offline, as site paths, with "/" for index.html. Pure
 * apart from reading the folder.
 */
export function precacheList(dist: string): string[] {
  const out: string[] = ["/"];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      const rel = relative(dist, full).split(sep).join("/");
      if (statSync(full).isDirectory()) {
        if (!SKIP_DIRS.has(rel)) walk(full);
      } else if (!SKIP.has(rel) && !name.endsWith(".map")) out.push(`/${rel}`);
    }
  };
  walk(dist);
  return out;
}
