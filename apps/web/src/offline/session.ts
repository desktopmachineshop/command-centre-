/**
 * Whether this device was signed in the last time it reached the server. No secret: the session
 * itself is an HttpOnly cookie the app never sees. It lets the app open while the server can't be
 * reached (offline, or mid-deploy) instead of showing the sign-in screen to someone who is still
 * signed in; only the server answering "not signed in" (401) clears it.
 */
const KEY = "cc.session";

export type SessionHint = { at: string };

export function rememberSignedIn(now = new Date()): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ at: now.toISOString() } satisfies SessionHint));
  } catch {
    // Private mode or full storage: the app then needs the server to open, as before.
  }
}

export function forgetSignedIn(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nothing kept
  }
}

export function signedInHint(): SessionHint | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const hint = JSON.parse(raw) as Partial<SessionHint>;
    return typeof hint.at === "string" ? { at: hint.at } : null;
  } catch {
    return null;
  }
}

/**
 * What a failed "am I signed in?" check means. Only a 401 from the server says the session is
 * gone; anything else (no network, a 502 while Railway deploys, a 500) says nothing about it.
 */
export function sessionVerdict(err: unknown): "signedOut" | "unknown" {
  const status = (err as { status?: unknown } | null)?.status;
  return status === 401 ? "signedOut" : "unknown";
}
