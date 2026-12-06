import { useState } from "react";
import type { Api } from "../api";
import { Icon } from "../icons";
import { PAUSED_TITLE, usePaused } from "./online";
import { clearSaved } from "./store";
import { clearKeptFiles, keptFilesBytes, warmOffline } from "./warm";

/**
 * Settings › General › Offline: what this device keeps so the app works with no connection
 * (offline/warm.ts), how much room the files take, and a way to clear or refresh it.
 */
export function OfflineSettings({ api }: { api: Api }) {
  const [bytes, setBytes] = useState(keptFilesBytes);
  const [busy, setBusy] = useState<"clear" | "refresh" | null>(null);
  const paused = usePaused();
  const mb = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;
  const clear = async () => {
    setBusy("clear");
    await clearSaved();
    await clearKeptFiles();
    setBytes(0);
    setBusy(null);
  };
  const refresh = async () => {
    setBusy("refresh");
    await warmOffline(api, { force: true });
    setBytes(keptFilesBytes());
    setBusy(null);
  };
  return (
    <div className="card" data-help-key="offline">
      <div className="card-head">
        <Icon name="storage" />
        <h3>Offline</h3>
      </div>
      <p className="muted small">
        This device keeps what you have opened, plus upcoming trips with their files and the newest lessons with their recordings, so the app still works with no connection (read-only). Files take {mb(bytes)} of at most 300 MB.
      </p>
      <p className="row wrap">
        <button className="small" disabled={!!busy || paused} title={paused ? PAUSED_TITLE : undefined} onClick={() => void refresh()}>
          {busy === "refresh" ? "Saving…" : "Save for offline now"}
        </button>
        <button className="small ghost" disabled={!!busy} onClick={() => void clear()}>
          {busy === "clear" ? "Clearing…" : "Clear what's saved"}
        </button>
      </p>
    </div>
  );
}
