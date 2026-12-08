import { existsSync } from "node:fs";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type MiddlewareHandler } from "hono";

/**
 * The in-app help at /help: the user guide in docs/, packaged by OpenD into static pages at
 * build time (scripts/help-site.sh, HELP_SITE_DIR), for signed-in users only. The PWA's "?"
 * button and F1 open the page for the screen in use (apps/web/src/help.ts).
 *
 * The pages have no scripts, so the policy below allows none; OpenD writes their styles inline.
 */
export const HELP_CSP =
  "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'";

export function helpSiteRoutes(opts: { dir?: string; signedIn: MiddlewareHandler }) {
  const app = new Hono();
  app.get("/help", (c) => c.redirect("/help/", 301));
  app.use("/help/*", opts.signedIn);
  app.use("/help/*", async (c, next) => {
    await next();
    c.header("content-security-policy", HELP_CSP);
    c.header("x-content-type-options", "nosniff");
    // Pages change only with a deploy: always check, so a new deploy's pages show at once.
    c.header("cache-control", "no-cache");
  });

  const dir = opts.dir && existsSync(opts.dir) ? opts.dir : null;
  if (dir) app.use("/help/*", serveStatic({ root: dir, rewriteRequestPath: (p) => p.replace(/^\/help/, "") }));
  app.get("/help/*", (c) =>
    c.text(dir ? "There is no help page here." : "The help isn't installed on this server: build it with scripts/help-site.sh and set HELP_SITE_DIR.", 404),
  );
  return app;
}
