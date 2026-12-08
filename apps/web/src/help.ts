/**
 * Context-sensitive help: the user guide (the DITA sources in docs/ at the repo root), packaged
 * into static pages at build time and served by this app's own server at /help, to signed-in
 * users (apps/server/src/http/help-site.ts). The "?" button and F1 open the page for what is in
 * use in a new tab: the focused field's help, else the pane's, else the page's
 * (help-topics.json, generated from docs/ by scripts/help-topics.ts).
 *
 * Markup: `data-help-key="approvals.revise"` on a field, button or group, and
 * `data-help-pane="org.edit"` on a tab, pane or dialog. Keys are dot-separated and fall back to
 * their parents, so a key without its own topic opens the page's help. Every key used here must
 * exist in docs/ (a topic's resourceid).
 */
import { useCallback, useEffect } from "react";
import type { Connection } from "./api";
import TOPICS from "./help-topics.json";

/** Where the server serves the packaged help. */
export const HELP_PATH = "/help";

/** The app path the docs' help-contexts.yaml routes match: the hash route without "#" or query. */
export function helpPath(hash: string = location.hash): string {
  const route = hash.replace(/^#\/?/, "").split("?")[0] || "inbox";
  return `/${route}`;
}

/** The nearest `data-help-key`, else `data-help-pane`, around an element. */
export function helpSignals(el: Element | null): { focus?: string; pane?: string } {
  const key = el?.closest("[data-help-key]")?.getAttribute("data-help-key") ?? undefined;
  const pane = el?.closest("[data-help-pane]")?.getAttribute("data-help-pane") ?? undefined;
  return { ...(key ? { focus: key } : {}), ...(pane ? { pane } : {}) };
}

/** Hash routes whose help key isn't the route's own name (see docs/help-contexts.yaml). */
const ROUTE_KEYS: Record<string, string> = { "": "inbox", task: "inbox.task", briefing: "notifications.briefing" };

/** The help key of the page at an app path, e.g. "/task/123" → "inbox.task". */
export function viewKey(path: string): string {
  const page = path.replace(/^\//, "").split("/")[0] ?? "";
  return ROUTE_KEYS[page] ?? page;
}

/**
 * The docs page for the first signal that has help (focus, then pane, then the view), each
 * falling back to its parents (approvals.revise → approvals), else the docs' front page.
 */
export function topicUrl(docsUrl: string, path: string, signals: { focus?: string; pane?: string } = {}, topics: Record<string, string> = TOPICS): string {
  for (const key of [signals.focus, signals.pane, viewKey(path)]) {
    const parts = key ? key.split(".") : [];
    for (let n = parts.length; n > 0; n--) {
      const hit = topics[parts.slice(0, n).join(".")];
      if (hit) return `${docsUrl}/${hit}`;
    }
  }
  return `${docsUrl}/`;
}

/**
 * The "?" button's action, and F1 bound to it: opens the help for the focused field, pane or
 * page in a new tab. `conn.baseUrl` is the server the app talks to (empty for its own origin).
 */
export function useHelp(conn: Connection): () => void {
  const open = useCallback(() => {
    window.open(topicUrl(`${conn.baseUrl}${HELP_PATH}`, helpPath(), helpSignals(document.activeElement)), "_blank", "noopener");
  }, [conn]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "F1") return;
      e.preventDefault();
      open();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [open]);

  return open;
}
