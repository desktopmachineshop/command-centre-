import { useSyncExternalStore } from "react";

/**
 * Whether the app can reach the server right now, as the app has seen it: a request that failed
 * for want of a connection (or a 502/503/504 while Railway deploys) turns it offline; the next one
 * that gets through, or the live connection coming back, turns it online again. While offline the
 * pages show what was kept on the device (./store.ts) and changes are paused.
 */
export type OnlineState = {
  online: boolean;
  /** The oldest saved copy shown since going offline (ISO), if any was. */
  savedAt: string | null;
};

let state: OnlineState = { online: true, savedAt: null };
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};

export function markOffline(savedAt?: string | null): void {
  const at = savedAt && (!state.savedAt || savedAt < state.savedAt) ? savedAt : state.savedAt;
  if (!state.online && at === state.savedAt) return;
  state = { online: false, savedAt: at ?? null };
  emit();
}

/** Back online; returns whether it had been offline (so the caller can load everything again). */
export function markOnline(): boolean {
  if (state.online) return false;
  state = { online: true, savedAt: null };
  emit();
  return true;
}

export function onlineState(): OnlineState {
  return state;
}

export function subscribeOnline(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useOnline(): OnlineState {
  return useSyncExternalStore(subscribeOnline, onlineState, onlineState);
}

/**
 * Offline: a change tried (nothing was sent), or something to read that wasn't kept on this device
 * before the connection went.
 */
export class OfflineError extends Error {
  constructor(kind: "change" | "read" = "change") {
    super(
      kind === "read"
        ? "You're offline, and this wasn't saved on this device before the connection went. It will load once you're back online."
        : "You're offline, so that can't be done now. It will work again once you're back online.",
    );
    this.name = "OfflineError";
  }
}

/** A gateway error: the server is being deployed or restarted, not an answer from the app. */
export const isGatewayError = (status: number) => status === 502 || status === 503 || status === 504;

if (typeof window !== "undefined") {
  window.addEventListener("offline", () => markOffline());
}

/** The tooltip on a control that changes something, while it's paused offline. */
export const PAUSED_TITLE = "Offline: changes are paused until you're back online";

/** Whether changes are paused (offline), for disabling the controls that make them. */
export function usePaused(): boolean {
  return !useOnline().online;
}
