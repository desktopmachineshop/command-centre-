import { execSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { precacheList } from "./scripts/precache";

const server = process.env.CC_SERVER_URL ?? "http://localhost:8080";

/** Which build this is: the commit Railway builds, else the local one, else the build time. */
function buildId(): string {
  const fromEnv = process.env.CC_BUILD_ID || process.env.RAILWAY_GIT_COMMIT_SHA;
  if (fromEnv) return fromEnv.slice(0, 12);
  try {
    return execSync("git rev-parse --short=12 HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return `t${Date.now().toString(36)}`;
  }
}
const BUILD_ID = buildId();

/** dist/version.json: the installed app compares it with its own id to notice a deploy (src/update.ts). */
const versionFile: Plugin = {
  name: "cc-version",
  apply: "build",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: "version.json", source: `${JSON.stringify({ id: BUILD_ID })}\n` });
  },
};

/**
 * dist/sw.js gets this build's id and the list of every file the app needs, so the service worker
 * keeps a complete copy and the app opens offline (public/sw.js). Its bytes change with every
 * build, which is also what makes the browser install the new worker after a deploy.
 */
const precache: Plugin = {
  name: "cc-precache",
  apply: "build",
  closeBundle() {
    const dist = resolve(import.meta.dirname, "dist");
    const files = precacheList(dist);
    const swPath = join(dist, "sw.js");
    const sw = readFileSync(swPath, "utf8");
    const marker = 'const BUILD = "dev";\nconst PRECACHE = [];';
    if (!sw.includes(marker)) throw new Error("public/sw.js lost its BUILD/PRECACHE placeholder");
    writeFileSync(swPath, sw.replace(marker, `const BUILD = ${JSON.stringify(BUILD_ID)};\nconst PRECACHE = ${JSON.stringify(files)};`));
  },
};

export default defineConfig({
  plugins: [react(), versionFile, precache],
  define: { __BUILD_ID__: JSON.stringify(BUILD_ID) },
  // Workers as ES modules: MapLibre starts its tile worker with { type: "module" } (pages/TripMap.tsx).
  worker: { format: "es" },
  server: {
    port: 5173,
    // In dev the PWA talks to a local server through the Vite proxy.
    proxy: {
      "/api": server,
      "/media": server,
      "/ws": { target: server.replace(/^http/, "ws"), ws: true },
    },
  },
});
