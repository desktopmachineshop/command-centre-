import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useHelp } from "./help";
import { useInstall } from "./install";
import { checkForUpdate, useUpdate } from "./update";
import { COOKIE_SESSION, type Connection, createApi, loadConnection, saveConnection } from "./api";
import { usd } from "./format";
import { LiveFeed, useLive, useLoad } from "./live";
import { Briefing, Notifications } from "./pages/Notifications";
import { Approvals } from "./pages/Approvals";
import { Brain } from "./pages/Brain";
import { Chat } from "./pages/Chat";
import { Connections } from "./pages/Connections";
import { Devices } from "./pages/Devices";
import { Activity } from "./pages/Activity";
import { Inbox, useWaiting, waitingCount } from "./pages/Inbox";
import { Learning } from "./pages/Learning";
import { Login } from "./pages/Login";
import { Org } from "./pages/Org";
import { Settings } from "./pages/Settings";
import { Social } from "./pages/Social";
import { Storage } from "./pages/Storage";
import { TaskView } from "./pages/TaskView";
import { Today } from "./pages/Today";
import { Travel } from "./pages/Travel";
import { CardsContext } from "./cards";
import { LiveDock } from "./device-live";
import { BrandMark, Icon, type IconName } from "./icons";
import { routeQuery, useRoute } from "./router";
import { useMedia, useTheme } from "./theme";
import { setSpeechLexicon } from "./voice/speech";
import { LessonPlayerProvider, MiniPlayer, useLessonAudio } from "./learning/global-player";
import { ThemeCycle, ThemeToggle, type VerticalInfo, VerticalsContext } from "./ui";
import { forgetSignedIn, rememberSignedIn, sessionVerdict, signedInHint } from "./offline/session";
import { markOnline, useOnline } from "./offline/online";
import { clearSaved, pruneSaved } from "./offline/store";
import { clearKeptFiles, warmOffline } from "./offline/warm";

// --- auth: cookie session (or a stored admin token), first-run setup, sign-in ---
type AuthState =
  | { kind: "checking" }
  | { kind: "signedOut"; setupRequired: boolean; error?: string; dmsid?: boolean; dmsidCode?: boolean; unreachable?: boolean }
  | { kind: "signedIn"; conn: Connection };

/** What the server's DMSid callback reports in `/?signin=` (see accounts/http.ts). */
const SIGNIN_OUTCOMES: Record<string, string> = {
  "dmsid-failed": "Signing in with DMSid didn't work. Try again.",
  "dmsid-refused": "That DMSid can't sign in to Command Centre.",
  "dmsid-locked": "Too many attempts. Try again later.",
};

/** Reads (once) and removes the `?signin=` outcome the DMSid callback left in the address bar. */
function takeSigninOutcome(): string | undefined {
  const params = new URLSearchParams(location.search);
  const outcome = params.get("signin");
  if (outcome === null) return undefined;
  params.delete("signin");
  const rest = params.toString();
  history.replaceState(history.state, "", `${location.pathname}${rest ? `?${rest}` : ""}${location.hash}`);
  return SIGNIN_OUTCOMES[outcome];
}

/**
 * Asks the server whether this browser has a session, and if not whether first-run setup is needed.
 * Only the server saying "not signed in" (401) signs the app out: when it can't be reached
 * (offline, or a 502 while Railway deploys) a device that was signed in opens as it was, with what
 * it saved, and catches up when the server answers.
 */
export async function checkSession(api = createApi(COOKIE_SESSION)): Promise<AuthState> {
  const outcome = takeSigninOutcome();
  try {
    await api.me();
    rememberSignedIn();
    return { kind: "signedIn", conn: COOKIE_SESSION };
  } catch (err) {
    if (sessionVerdict(err) !== "signedOut") {
      if (signedInHint()) return { kind: "signedIn", conn: COOKIE_SESSION };
      return { kind: "signedOut", setupRequired: false, unreachable: true, error: "Can't reach the server. Check your connection; this page tries again when it's back." };
    }
    forgetSignedIn();
  }
  try {
    const status = await api.authStatus();
    return { kind: "signedOut", setupRequired: status.setupRequired, dmsid: status.dmsid, dmsidCode: status.dmsidCodeRequired, error: outcome };
  } catch {
    return { kind: "signedOut", setupRequired: false, error: outcome };
  }
}

export function App() {
  const [auth, setAuth] = useState<AuthState>(() => {
    const stored = loadConnection();
    return stored ? { kind: "signedIn", conn: stored } : { kind: "checking" };
  });

  useEffect(() => {
    if (auth.kind === "checking") void checkSession().then(setAuth);
  }, [auth.kind]);
  // The sign-in screen shown only because the server couldn't be reached tries again by itself.
  const unreachable = auth.kind === "signedOut" && auth.unreachable;
  useEffect(() => {
    if (!unreachable) return;
    const retry = () => setAuth({ kind: "checking" });
    window.addEventListener("online", retry);
    const t = setInterval(retry, 30_000);
    return () => {
      window.removeEventListener("online", retry);
      clearInterval(t);
    };
  }, [unreachable]);
  // A 401 on some call: ask the server once more before signing out, so one odd answer (or one
  // that arrives as the network drops) doesn't throw away the page Dave is on.
  const confirming = useRef(false);
  const confirmSignedOut = async (conn: Connection) => {
    if (conn.token || confirming.current) return;
    confirming.current = true;
    try {
      await createApi(conn).me();
    } catch (err) {
      if (sessionVerdict(err) === "signedOut") {
        forgetSignedIn();
        void clearSaved();
        void clearKeptFiles();
        setAuth({ kind: "checking" });
      }
    } finally {
      confirming.current = false;
    }
  };

  if (auth.kind === "checking") {
    return (
      <div className="login">
        <div className="login-loading" aria-busy="true">
          <BrandMark size={44} />
          <p className="muted">Loading…</p>
        </div>
      </div>
    );
  }
  if (auth.kind === "signedOut") {
    return (
      <Login
        notice={auth.error}
        setupRequired={auth.setupRequired}
        dmsid={auth.dmsid}
        dmsidCode={auth.dmsidCode}
        onSignedIn={(c) => {
          // Only the admin-token flow stores anything; a cookie session keeps no secret in the browser.
          saveConnection(c.token ? c : null);
          if (!c.token) rememberSignedIn();
          setAuth({ kind: "signedIn", conn: c });
        }}
      />
    );
  }
  const { conn } = auth;
  return (
    <Shell
      conn={conn}
      onUnauthorized={() => {
        // The session expired or was signed out from another device (confirmed before acting).
        void confirmSignedOut(conn);
      }}
      onSignOut={async () => {
        if (conn.token) saveConnection(null);
        else await createApi(conn).logout().catch(() => {});
        forgetSignedIn();
        // What was kept for offline goes with the session.
        await clearSaved();
        await clearKeptFiles();
        setAuth({ kind: "checking" });
      }}
    />
  );
}
// --- end auth ---

/**
 * Navigation, data-driven: the sidebar (desktop), the bottom tab bar and its "More"
 * sheet (phone) are all built from NAV. To add a page, add ONE entry here, e.g.
 *
 *   { key: "today", label: "Today", icon: "today", group: "Work", mobilePrimary: true },
 *
 * and a `case "today":` in Shell's switch below that renders the page. `key` is the
 * hash route (#/today); `icon` is a name from icons.tsx (today, drive and bell exist
 * already); `group` is the sidebar heading (groups appear in NAV order, a new name
 * makes a new group); `mobilePrimary` puts it in the phone tab bar (at most 4, then
 * "More"; everything else goes in the More sheet). A badge count goes in `badges`.
 */
export type NavItem = { key: string; label: string; icon: IconName; group: string; mobilePrimary?: boolean };

export const NAV: NavItem[] = [
  { key: "inbox", label: "Inbox", icon: "inbox", group: "Work", mobilePrimary: true },
  { key: "chat", label: "Chat", icon: "chat", group: "Work", mobilePrimary: true },
  { key: "activity", label: "Activity", icon: "pulse", group: "Work", mobilePrimary: true },
  { key: "today", label: "Today", icon: "today", group: "Work", mobilePrimary: true },
  { key: "travel", label: "Travel", icon: "plane", group: "Work" },
  { key: "approvals", label: "Approvals", icon: "approvals", group: "Work" },
  { key: "notifications", label: "Notifications", icon: "bell", group: "Work" },
  { key: "converse", label: "Converse", icon: "drive", group: "Work" },
  { key: "social", label: "Social", icon: "social", group: "Business" },
  { key: "org", label: "Businesses", icon: "org", group: "Business" },
  { key: "learning", label: "Learning", icon: "learn", group: "Knowledge" },
  { key: "brain", label: "Brain", icon: "brain", group: "Knowledge" },
  { key: "accounts", label: "Accounts", icon: "link", group: "System" },
  { key: "devices", label: "Devices", icon: "devices", group: "System" },
  { key: "storage", label: "Storage", icon: "storage", group: "System" },
  { key: "settings", label: "Settings", icon: "settings", group: "System" },
];

/** Routes without their own nav entry, and the entry they highlight. */
const PARENT: Record<string, string> = { task: "activity", briefing: "notifications", drive: "converse", "notification-settings": "settings" };


const PHONE = "(max-width: 759.98px)";

function NavLink({ item, active, badge, onClick }: { item: NavItem; active: boolean; badge?: number; onClick?: () => void }) {
  return (
    <a href={`#/${item.key}`} className={active ? "active" : ""} aria-current={active ? "page" : undefined} onClick={onClick}>
      <Icon name={item.icon} />
      <span className="nav-text">{item.label}</span>
      {badge ? (
        <span className="badge" aria-label={`${badge} pending`}>
          {badge > 99 ? "99+" : badge}
        </span>
      ) : null}
    </a>
  );
}

function Shell({ conn, onSignOut, onUnauthorized }: { conn: Connection; onSignOut: () => void; onUnauthorized: () => void }) {
  const api = useMemo(() => createApi(conn, onUnauthorized), [conn]);
  const feed = useMemo(() => new LiveFeed(api), [api]);
  const [online, setOnline] = useState(false);
  const [page, id] = useRoute();
  const [theme, setTheme] = useTheme();
  const phone = useMedia(PHONE);
  const [moreOpen, setMoreOpen] = useState(false);
  const install = useInstall();
  const update = useUpdate();
  const [verticals, setVerticals] = useState<Record<string, VerticalInfo>>({});
  // Context-sensitive help: the "?" button and F1 open the help for this page (see help.ts).
  const openHelp = useHelp(conn);

  useEffect(() => {
    let warming: ReturnType<typeof setTimeout> | undefined;
    feed.onStatus = (connected) => {
      setOnline(connected);
      if (connected) markOnline();
      // Connected: once things settle, keep what's likely wanted offline (every few hours at most).
      clearTimeout(warming);
      if (connected) warming = setTimeout(() => void warmOffline(api), 15_000);
      // A deploy restarts the server, so a reconnect is the moment a new version may be out.
      if (connected) void checkForUpdate();
    };
    const wake = () => feed.wake();
    window.addEventListener("online", wake);
    return () => {
      clearTimeout(warming);
      window.removeEventListener("online", wake);
      feed.close();
    };
  }, [feed]);
  // Offline, pages show what was kept on this device; back online, every page loads afresh.
  const net = useOnline();
  const wasOffline = useRef(false);
  useEffect(() => {
    if (net.online && wasOffline.current) feed.resyncNow();
    wasOffline.current = !net.online;
  }, [net.online, feed]);
  useEffect(() => void pruneSaved(), []);
  // The pronunciation list for this device's own voice (the server's voice applies it itself).
  useEffect(() => {
    const load = () => void api.pronunciation().then((p) => setSpeechLexicon(p.entries)).catch(() => {});
    load();
    // Hourly is plenty: it changes when a word is fixed, and each reconnect reloads the app's data anyway.
    const t = setInterval(load, 60 * 60_000);
    return () => clearInterval(t);
  }, [api]);
  useEffect(() => {
    api
      .verticals()
      .then((vs) => setVerticals(Object.fromEntries(vs.map((v) => [v.id, { id: v.id, name: v.name, color: v.color }]))))
      .catch(() => {});
  }, [api]);
  // Close the "More" sheet on navigation.
  useEffect(() => setMoreOpen(false), [page, id]);

  const stats = useLoad(api.stats, feed, (m) => m.type === "proposal.updated" || m.type === "task.updated");
  const pending = stats.data?.pendingApprovals ?? 0;
  const unread = useUnread(api, feed, page);
  /**
   * Badge counts by nav key. The notifications page adds its unread count here
   * (`notifications: unread`), which also badges the header bell.
   */
  // The Inbox's badge is everything waiting in it: approvals, what didn't finish, messages for him.
  const { waiting } = useWaiting(api, feed);
  const badges: Record<string, number> = { inbox: waiting ? waitingCount(waiting) : pending, approvals: pending, notifications: unread };
  const liveLabel = !net.online ? "Offline" : online ? "Live" : "Reconnecting…";

  let body;
  switch (page) {
    case "today":
      body = <Today api={api} feed={feed} />;
      break;
    case "travel":
      body = <Travel api={api} feed={feed} id={id ? decodeURIComponent(id) : undefined} />;
      break;
    // Converse is the chat with its composer grown to hold it (pages/Chat.tsx, pages/Drive.tsx).
    // The same element as "chat" below, so going between them keeps the chat and animates the
    // composer. #/drive is its old name, kept so links and the installed shortcut still work.
    case "converse":
    case "drive":
      body = <Chat api={api} feed={feed} drive />;
      break;
    // --- notifications ---
    case "notifications":
      body = <Notifications api={api} feed={feed} />;
      break;
    // Notification settings moved into Settings (its Notifications tab); the old address still opens it.
    case "notification-settings":
      body = <Settings api={api} feed={feed} onSignOut={onSignOut} tab="notifications" />;
      break;
    case "briefing":
      body = <Briefing api={api} feed={feed} id={id} />;
      break;
    // --- end notifications ---
    case "activity":
      body = <Activity api={api} feed={feed} />;
      break;
    case "task":
      body = <TaskView api={api} feed={feed} id={id!} />;
      break;
    case "approvals":
      body = <Approvals api={api} feed={feed} id={id} />;
      break;
    case "chat":
      body = <Chat api={api} feed={feed} />;
      break;
    case "social":
      body = <Social api={api} feed={feed} />;
      break;
    case "learning":
      body = <Learning api={api} feed={feed} path={id ? decodeURIComponent(id) : undefined} />;
      break;
    case "brain":
      body = <Brain api={api} path={id ? decodeURIComponent(id) : undefined} />;
      break;
    case "org":
      body = <Org api={api} feed={feed} />;
      break;
    case "accounts":
      body = <Connections api={api} feed={feed} />;
      break;
    case "devices":
      body = <Devices api={api} feed={feed} />;
      break;
    case "storage":
      body = <Storage api={api} />;
      break;
    case "settings":
      body = <Settings api={api} feed={feed} onSignOut={onSignOut} tab={id} />;
      break;
    default:
      body = <Inbox api={api} feed={feed} />;
  }

  const activeKey = PARENT[page ?? ""] ?? (NAV.some((n) => n.key === page) ? page! : "inbox");
  const current = NAV.find((n) => n.key === activeKey);
  const primary = NAV.filter((n) => n.mobilePrimary).slice(0, 4);
  const rest = NAV.filter((n) => !primary.includes(n));
  const groups = [...new Set(NAV.map((n) => n.group))];
  const spend = stats.data ? usd(stats.data.costTodayUsd) : null;

  return (
    <LessonPlayerProvider api={api}>
    <VerticalsContext.Provider value={verticals}>
     <CardsContext.Provider value={api.cards}>
      <ShellFrame className={`shell ${phone ? "is-phone" : "is-desktop"} page-${page || "inbox"}`} lessonPage={page === "learning" && id ? decodeURIComponent(id) : null}>
        {!phone && (
          <aside className="sidebar">
            <a className="brand" href="#/inbox">
              <BrandMark />
              <span>Command Centre</span>
            </a>
            <nav className="nav" aria-label="Main">
              {groups.map((g) => (
                <div key={g} className="nav-group">
                  <div className="nav-label">{g}</div>
                  {NAV.filter((n) => n.group === g).map((n) => (
                    <NavLink key={n.key} item={n} active={n.key === activeKey} badge={badges[n.key]} />
                  ))}
                </div>
              ))}
            </nav>
            {spend && (
              <div className="sidebar-foot small">
                <span className="muted">Spent today</span>
                <strong>{spend}</strong>
              </div>
            )}
          </aside>
        )}
        <div className="column">
          <header className="topbar">
            {phone ? (
              <a className="brand" href="#/inbox" aria-label="Command Centre, go to Inbox">
                <BrandMark size={28} />
                <span>{current?.label ?? "Command Centre"}</span>
              </a>
            ) : (
              <div className="crumbs small">
                <span className="muted">{current?.group}</span>
                <Icon name="chevron" size={14} className="muted" />
                {page === "task" ? (
                  <>
                    <a href="#/activity">Activity</a>
                    <Icon name="chevron" size={14} className="muted" />
                    <strong>Conversation</strong>
                  </>
                ) : (
                  <strong>{current?.label}</strong>
                )}
              </div>
            )}
            <div className="topbar-end">
              <StopAll api={api} active={stats.data?.activeTasks ?? 0} onStopped={stats.reload} phone={phone} />
              <a
                href="#/notifications"
                className={`bell icon-link ${activeKey === "notifications" ? "active" : ""}`}
                aria-label={`Notifications, ${unread} unread`}
                title="Notifications"
              >
                <Icon name="bell" />
                {unread > 0 && <span className="badge">{unread > 99 ? "99+" : unread}</span>}
              </a>
              <button
                type="button"
                className="ghost icon-btn icon-link help-btn"
                onClick={openHelp}
                aria-label="Help for this page (F1)"
                title="Help for this page (opens in a new tab, F1)"
              >
                <Icon name="help" />
              </button>
              <span className="live" title={liveLabel} role="status" aria-label={liveLabel}>
                <span className={`dot ${online && net.online ? "on" : ""}`} />
                {!phone && <span className="small muted">{liveLabel}</span>}
              </span>
              {phone ? <ThemeCycle value={theme} onChange={setTheme} /> : <ThemeToggle value={theme} onChange={setTheme} />}
            </div>
          </header>
          <main className="main">
            {!net.online && (
              <div className="install-banner card offline-banner" role="status" aria-label="Offline" data-help-key="offline">
                <Icon name="alert" />
                <div className="grow">
                  <strong>Offline</strong>
                  <div className="small muted">
                    {net.savedAt ? `Showing what was saved ${savedWhen(net.savedAt)}.` : "Showing what was saved on this device."} Changes are paused until you're back
                    online; new notifications arrive then.
                  </div>
                </div>
              </div>
            )}
            {update.available && (
              <div className="install-banner card" role="region" aria-label="Update available">
                <Icon name="refresh" />
                <div className="grow">
                  <strong>A new version of Command Centre is ready</strong>
                  <div className="small muted">Update to get the latest changes.</div>
                </div>
                <button type="button" className="primary small" onClick={update.update}>
                  Update
                </button>
              </div>
            )}
            {phone && install.showBanner && page !== "settings" && (
              <div className="install-banner card" role="region" aria-label="Install app">
                <Icon name="install" />
                <div className="grow">
                  <strong>Install Command Centre</strong>
                  <div className="small muted">Its own icon, full screen, faster to open.</div>
                </div>
                <button type="button" className="primary small" onClick={() => void install.install()}>
                  Install
                </button>
                <button type="button" className="ghost icon-btn" aria-label="Not now" onClick={install.dismissBanner}>
                  <Icon name="close" />
                </button>
              </div>
            )}
            {body}
          </main>
        </div>
        {phone && (
          <nav className="tabbar" aria-label="Main">
            {primary.map((n) => (
              <NavLink key={n.key} item={n} active={!moreOpen && n.key === activeKey} badge={badges[n.key]} />
            ))}
            <button
              type="button"
              className={moreOpen || !primary.some((n) => n.key === activeKey) ? "active" : ""}
              aria-expanded={moreOpen}
              aria-haspopup="dialog"
              onClick={() => setMoreOpen((o) => !o)}
            >
              <Icon name="more" />
              <span className="nav-text">More</span>
              {rest.some((n) => badges[n.key]) && <span className="badge dot-badge" aria-hidden="true" />}
            </button>
          </nav>
        )}
        {phone && moreOpen && (
          <MoreSheet items={rest} activeKey={activeKey} badges={badges} onClose={() => setMoreOpen(false)}>
            <div className="sheet-row">
              <span className="small muted">Theme</span>
              <ThemeToggle value={theme} onChange={setTheme} />
            </div>
            {install.canInstall && (
              <div className="sheet-row">
                <span className="small muted">App</span>
                <button type="button" className="primary small" onClick={() => void install.install()}>
                  <Icon name="install" /> Install app
                </button>
              </div>
            )}
          </MoreSheet>
        )}
        <LiveDock api={api} feed={feed} hidden={page === "devices"} />
      </ShellFrame>
     </CardsContext.Provider>
    </VerticalsContext.Provider>
    </LessonPlayerProvider>
  );
}

/** "at 10:42", or "on 3 Dec at 10:42" for an older copy. */
export function savedWhen(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === now.toDateString() ? `at ${time}` : `on ${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} at ${time}`;
}

/**
 * The shell's frame, with the lesson mini player docked at the bottom while a lesson is loaded and
 * Dave is anywhere but that lesson's page (`has-mini-player` leaves room for it).
 */
function ShellFrame({ className, lessonPage, children }: { className: string; lessonPage: string | null; children: ReactNode }) {
  const player = useLessonAudio();
  const showMini = Boolean(player.loaded && (player.loaded.path !== lessonPage || !player.fullPlayerVisible));
  return (
    <div className={`${className}${showMini ? " has-mini-player" : ""}`}>
      {children}
      <MiniPlayer hidden={!showMini} />
    </div>
  );
}

/** The phone's "More" sheet: every destination not in the tab bar. */
function MoreSheet({
  items,
  activeKey,
  badges,
  onClose,
  children,
}: {
  items: NavItem[];
  activeKey: string;
  badges: Record<string, number>;
  onClose: () => void;
  children?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>(".sheet-grid a")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div ref={ref} className="sheet" role="dialog" aria-modal="true" aria-label="More" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <strong>More</strong>
          <button type="button" className="ghost icon-btn" aria-label="Close" onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <nav className="sheet-grid" aria-label="More pages">
          {items.map((n) => (
            <NavLink key={n.key} item={n} active={n.key === activeKey} badge={badges[n.key]} onClick={onClose} />
          ))}
        </nav>
        {children}
      </div>
    </div>
  );
}


/**
 * "Stop all" in the top bar, shown while agents are working (tasks running or queued): after a
 * confirm it stops every running, queued and deferred task (POST /api/tasks/stop-all).
 */
function StopAll({ api, active, onStopped, phone }: { api: ReturnType<typeof createApi>; active: number; onStopped: () => void; phone: boolean }) {
  const [busy, setBusy] = useState(false);
  if (!active && !busy) return null;
  const stop = async () => {
    if (!window.confirm(`Stop all agents? ${active === 1 ? "The task that is running or queued" : `All ${active} tasks running or queued`} will stop. You can retry or reply to any of them later.`)) return;
    setBusy(true);
    try {
      await api.stopAll();
    } catch (e) {
      window.alert(`Couldn't stop the agents: ${(e as Error).message}`);
    } finally {
      setBusy(false);
      onStopped();
    }
  };
  return (
    <button type="button" className="danger stop-all" onClick={stop} disabled={busy} aria-label={`Stop all agents (${active} working)`} title="Stop all agents">
      <Icon name="stop" size={16} />
      {!phone && <span>{busy ? "Stopping…" : `Stop all (${active})`}</span>}
    </button>
  );
}

// --- notifications ---
/**
 * The notification centre's unread count, live, mirrored to the app icon
 * badge (Badging API) where supported. A route opened from a push carries
 * `n=<id>`, which marks that notification read.
 */
function useUnread(api: ReturnType<typeof createApi>, feed: LiveFeed, page: string | undefined): number {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    api.unreadCount().then((r) => setUnread(r.unread), () => {});
  }, [api]);
  useLive(feed, (m) => {
    if (m.type === "notifications.updated") setUnread(m.unread);
  });
  useEffect(() => {
    const n = routeQuery().get("n");
    if (n) api.markRead(n).then((r) => setUnread(r.unread), () => {});
  }, [api, page, location.hash]);
  useEffect(() => {
    const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (!nav.setAppBadge) return;
    (unread > 0 ? nav.setAppBadge(unread) : nav.clearAppBadge!()).catch(() => {});
  }, [unread]);
  return unread;
}
// --- end notifications ---
