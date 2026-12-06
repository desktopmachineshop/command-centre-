import { useEffect, useState } from "react";
import { useInstall } from "../install";
import { useUpdate } from "../update";
import type { Api, Narration, VoiceConfig } from "../api";
import type { LiveFeed } from "../live";
import { go } from "../router";
import { VoicePicker } from "../voice/VoicePicker";
import { NarratorPicker } from "../learning/NarratorPicker";
import { LessonAudioSettings } from "../learning/LessonAudioSettings";
import { OfflineSettings } from "../offline/OfflineSettings";
import { DriveSettings } from "../voice/drivePrefs";
import { Icon } from "../icons";
import { PageHead } from "../ui";
import { Account } from "./Account";
import { NotificationSettings } from "./NotificationSettings";
import { TravelSettings } from "./TravelDocs";

/** Settings' tabs: #/settings/<key>. The first is the default. */
export const SETTINGS_TABS = [
  { key: "general", label: "General" },
  { key: "notifications", label: "Notifications" },
  { key: "voice", label: "Voice" },
  { key: "travel", label: "Travel" },
  { key: "account", label: "Account" },
] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number]["key"];
const isTab = (t: string | undefined): t is SettingsTab => SETTINGS_TABS.some((x) => x.key === t);

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Settings, in tabs (#/settings/general, …/notifications, …/voice, …/travel, …/account). */
export function Settings({ api, feed, onSignOut, tab }: { api: Api; feed: LiveFeed; onSignOut: () => void; tab?: string }) {
  const current: SettingsTab = isTab(tab) ? tab : "general";
  const install = useInstall();
  const update = useUpdate();
  const [checking, setChecking] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [voiceConfig, setVoiceConfig] = useState<VoiceConfig | null>(null);
  /** Who records lessons (Learning): null where the server doesn't record them. */
  const [narration, setNarration] = useState<Narration | null>(null);
  useEffect(() => {
    api.voiceConfig().then(setVoiceConfig).catch(() => setVoiceConfig(null));
    api.narration().then(setNarration).catch(() => setNarration(null));
  }, [api]);

  const enablePush = async () => {
    try {
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) throw new Error("This browser does not support push. On iPhone, add the app to the home screen first.");
      const { publicKey } = await api.pushKey();
      if (!publicKey) throw new Error("Push is not configured on the server (VAPID keys missing).");
      if ((await Notification.requestPermission()) !== "granted") throw new Error("Notification permission denied.");
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) });
      await api.pushSubscribe(sub.toJSON());
      setStatus("Notifications enabled on this device.");
    } catch (e) {
      setStatus((e as Error).message);
    }
  };

  return (
    <section className="settings-page">
      <PageHead title="Settings" />
      <div className="row settings-tabs" role="tablist" aria-label="Settings">
        {SETTINGS_TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={current === t.key} className={current === t.key ? "small is-on" : "small"} onClick={() => go(`settings/${t.key}`)}>
            {t.label}
          </button>
        ))}
      </div>
      {current === "general" && (
        <div className="settings-grid">
      <div className="card">
        <div className="card-head">
          <Icon name="install" />
          <h3>App</h3>
        </div>
        {install.installed ? (
          <p className="small muted">Installed: you're using the Command Centre app.</p>
        ) : install.blocked ? (
          <p className="error small">
            Can't install from here: {install.blocked} Open{" "}
            <a href="https://command.desktopmachineshop.com">https://command.desktopmachineshop.com</a> and check Chrome shows a padlock.
          </p>
        ) : install.canInstall ? (
          <>
            <p className="small muted">Install Command Centre as an app: its own icon in your app drawer, full screen, no browser bar.</p>
            <button type="button" className="primary" onClick={() => void install.install()}>
              <Icon name="install" /> Install app
            </button>
          </>
        ) : (
          <p className="small muted">
            To install: on Android, open the Chrome menu (⋮) and tap <strong>Install app</strong>. On iPhone, tap Share, then{" "}
            <strong>Add to Home Screen</strong>. On a PC, use the install icon in the address bar.
          </p>
        )}
        <div className="row between acc-version">
          <span className="small muted">
            Version <code>{update.version.slice(0, 7)}</code>
            {checking && ` · ${checking}`}
          </span>
          {update.available ? (
            <button type="button" className="primary small" onClick={update.update}>
              <Icon name="refresh" /> Update now
            </button>
          ) : (
            <button
              type="button"
              className="small"
              onClick={async () => {
                setChecking("Checking…");
                setChecking((await update.check()) ? "Update ready" : "Up to date");
              }}
            >
              <Icon name="refresh" /> Check for updates
            </button>
          )}
        </div>
      </div>
      <div className="card">
        <div className="card-head">
          <Icon name="link" />
          <h3>Accounts</h3>
        </div>
        <p className="muted small">AI, Odoo, email, Google and social sign-ins, managed here instead of in Railway's variables.</p>
        <a className="button-link" href="#/accounts">
          Manage accounts <Icon name="chevron" size={16} />
        </a>
      </div>
      <OfflineSettings api={api} />
        </div>
      )}
      {current === "notifications" && (
        <>
          <div className="settings-grid">
      <div className="card">
        <div className="card-head">
          <Icon name="bell" />
          <h3>Notifications</h3>
        </div>
        <p className="muted small">Get a push notification when an action needs your approval.</p>
        <button className="primary" onClick={enablePush}>
          Enable on this device
        </button>
        {status && <p className="small">{status}</p>}
      </div>
          </div>
          <NotificationSettings api={api} embedded />
        </>
      )}
      {current === "voice" && <div className="settings-grid">
      <div className="card">
        <div className="card-head">
          <Icon name="mic" />
          <h3>Voice</h3>
        </div>
        <p className="muted small">The voice this device speaks with, in Converse and when reading replies aloud. Fast voices start at once; the most natural ones pause a little before each sentence.</p>
        <VoicePicker api={api} config={voiceConfig} />
        {narration && (
          <div className="settings-sub">
            <h4>Lesson narrator</h4>
            <NarratorPicker api={api} narration={narration} onChange={() => void api.narration().then(setNarration).catch(() => {})} />
          </div>
        )}
      </div>
      <LessonAudioSettings narration={narration} />
      <div className="card">
        <div className="card-head">
          <Icon name="drive" />
          <h3>Converse</h3>
        </div>
        <DriveSettings />
      </div>
</div>}
      {current === "travel" && <TravelSettings api={api} feed={feed} embedded />}
      {current === "account" && (
        <div className="settings-grid">
          <Account api={api} />
      <div className="card">
        <div className="card-head">
          <Icon name="logout" />
          <h3>Sign out</h3>
        </div>
        <p className="muted small">Signs this device out. Other devices stay signed in.</p>
        <button className="danger-text" onClick={onSignOut}>
          Sign out
        </button>
      </div>
        </div>
      )}
    </section>
  );
}
