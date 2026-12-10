import { useEffect, useState } from "react";
import type { Job, WorkerNode } from "@cc/core";
import { type Api, ApiError, type DesktopDevice } from "../api";
import { ago } from "../format";
import { Icon } from "../icons";
import { type LiveFeed, useLoad } from "../live";
import { go, useRouteQuery } from "../router";
import { Empty, ErrorBanner, PageHead, Skeleton, Status } from "../ui";
import { VideoPreview, videoOf } from "../video";
import { ErrorReport } from "../copy";
import { waitingReason } from "../jobs";
import { DeviceRoles } from "../device-roles";
import { BrowserLiveCard, NodeLiveCard, useLiveNodes } from "../device-live";

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(0)} MB`;

/** Worker nodes (desktop / laptop), the desktop app download, linked computers, and the heavy jobs. */
export function Devices({ api, feed }: { api: Api; feed: LiveFeed }) {
  const nodes = useLoad(api.nodes, feed, (m) => m.type === "node.updated");
  const jobs = useLoad(api.jobs, feed, (m) => m.type === "job.updated");
  // A computer links as soon as its worker connects, which also sends node.updated.
  const devices = useLoad(api.desktopDevices, feed, (m) => m.type === "node.updated");
  // CPU, memory, GPU and disk of each computer while it runs a job.
  const live = useLiveNodes(api, feed);
  // The newest build, to say when a computer's app is behind it.
  const [latest, setLatest] = useState<string | null>(null);
  useEffect(() => {
    api
      .desktopInstaller()
      .then((r) => setLatest(r.installer?.version.split("+")[0] ?? null))
      .catch(() => {});
  }, []);
  const query = useRouteQuery();
  const linkCode = query.get("link");
  const autoKey = query.get("auto");

  const deviceFor = (nodeId: string) => devices.data?.find((d) => d.nodeId === nodeId);
  const waiting = devices.data?.filter((d) => !d.nodeId || !nodes.data?.some((n) => n.id === d.nodeId)) ?? [];

  return (
    <section>
      <PageHead title="Devices" sub="Worker PCs that run ffmpeg, GPU and local Claude Code jobs. Install what each one needs for its role with one click." />
      {linkCode && <LinkApproval api={api} code={linkCode} autoKey={autoKey} onLinked={devices.reload} />}
      <BrowserLiveCard />
      <DesktopDownload api={api} />
      {nodes.error && <ErrorBanner>{nodes.error}</ErrorBanner>}
      {!nodes.data && !nodes.error && <Skeleton rows={1} />}
      {nodes.data?.length === 0 && waiting.length === 0 && (
        <Empty icon="devices">No computers yet. Download the desktop app above and open it on your PC to add one.</Empty>
      )}
      <ul className="list">
        {nodes.data?.map((n) => {
          const device = deviceFor(n.id);
          return (
            <li key={n.id} className="item static device-row top">
              <span className="device-icon">
                <Icon name="devices" />
              </span>
              <div className="grow">
                <div className="row between">
                  <span className="title">{n.name}</span>
                  <span className={`presence ${n.online ? "on" : ""}`}>{n.online ? "Online" : "Offline"}</span>
                </div>
                <div className="muted small">
                  {n.capabilities.join(", ") || "no capabilities"} · seen {ago(n.lastSeen)}
                </div>
                <AppVersion api={api} node={n} latest={latest} />
                {live.filter((l) => l.nodeId === n.id).map((l) => (
                  <NodeLiveCard key={l.nodeId} live={l} inline />
                ))}
                <DeviceRoles api={api} node={n} jobs={jobs.data ?? []} />
                {n.online && n.capabilities.includes("browser") && <RedditSignIn api={api} node={n} jobs={jobs.data ?? []} />}
                {device && <Unlink api={api} device={device} onDone={devices.reload} />}
              </div>
            </li>
          );
        })}
        {waiting.map((d) => (
          <li key={d.id} className="item static device-row">
            <span className="device-icon">
              <Icon name="devices" />
            </span>
            <div className="grow">
              <div className="row between">
                <span className="title">{d.name}</span>
                <span className="presence">Linked</span>
              </div>
              <div className="muted small">Linked {ago(d.createdAt)}, not connected yet</div>
              <Unlink api={api} device={d} onDone={devices.reload} />
            </div>
          </li>
        ))}
      </ul>
      <div className="section-title">
        <h3>Jobs</h3>
      </div>
      {jobs.error && <ErrorBanner>{jobs.error}</ErrorBanner>}
      {jobs.data?.length === 0 && <Empty icon="clock">No jobs.</Empty>}
      <ul className="list" data-help-pane="devices.jobs">
        {jobs.data?.map((j) => (
          <li key={j.id} className="item static">
            <div className="row between">
              <span className="title">{j.kind}</span>
              <Status value={j.status} />
            </div>
            <div className="muted small">
              needs {j.requires.join(", ") || "anything"}
              {j.nodeId && ` · on ${j.nodeId}`}
              {j.progress != null && ` · ${Math.round(j.progress * 100)}%`} · {ago(j.updatedAt)}
            </div>
            {j.status === "queued" && <QueuedJob api={api} job={j} reason={nodes.data ? waitingReason(j, nodes.data) : null} />}
            {j.status === "succeeded" && videoOf(j.result) && <VideoPreview video={videoOf(j.result)!} title={j.kind} />}
            {j.status === "failed" && (
              <ErrorReport
                title={`${j.kind} job failed`}
                error={
                  j.result && typeof j.result === "object" && typeof (j.result as { error?: unknown }).error === "string"
                    ? (j.result as { error: string }).error
                    : JSON.stringify(j.result ?? "It failed without a message.")
                }
                facts={[["Job", j.id], ["Kind", j.kind], ["Computer", j.nodeId], ["Created", j.createdAt], ["Updated", j.updatedAt], ["Needs", j.requires.join(", ")]]}
              />
            )}
            {j.progress != null && j.status === "running" && (
              <div className="progress" role="progressbar" aria-valuenow={Math.round(j.progress * 100)} aria-valuemin={0} aria-valuemax={100}>
                <span style={{ width: `${Math.round(j.progress * 100)}%` }} />
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Sign in to Reddit on this PC (Reddit accounts that post from the PC): opens the PC's own Reddit
 * window at the login page; Dave signs in there himself, and this shows who it signed in as.
 */
function RedditSignIn({ api, node, jobs }: { api: Api; node: WorkerNode; jobs: Job[] }) {
  const [state, setState] = useState<{ busy?: boolean; error?: string }>({});
  const login = jobs.find((j) => j.kind === "social.reddit.browser" && j.targetNodeId === node.id && j.payload.op === "login");
  const result = login?.result as { ok?: boolean; user?: { name: string }; message?: string; error?: string } | null | undefined;
  const waiting = login && (login.status === "queued" || login.status === "assigned" || login.status === "running");
  return (
    <div className="muted small">
      {waiting ? (
        `Waiting for you to sign in to Reddit in the window on ${node.name} (up to 5 minutes)…`
      ) : (
        <>
          <button
            type="button"
            className="link small"
            disabled={state.busy}
            onClick={async () => {
              setState({ busy: true });
              try {
                await api.redditLogin(node.id); // the job list refreshes from job.updated
                setState({});
              } catch (e) {
                setState({ error: (e as Error).message });
              }
            }}
          >
            {state.busy ? "Opening…" : "Sign in to Reddit on this PC"}
          </button>
          {login?.status === "succeeded" && result?.ok && result.user && ` · signed in as u/${result.user.name}`}
          {login?.status === "succeeded" && result?.ok === false && ` · ${result.message}`}
          {login?.status === "failed" && ` · ${result?.error ?? "it failed"}`}
        </>
      )}
      {state.error && <p className="error small">{state.error}</p>}
    </div>
  );
}

/** A job no computer has picked up: why it's waiting, and a way to cancel it. */
function QueuedJob({ api, job, reason }: { api: Api; job: { id: string; kind: string }; reason: string | null }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancel = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.cancelJob(job.id); // the list refreshes from job.updated
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="queued-job">
      {reason && <p className="small queued-reason">{reason}</p>}
      {error && <ErrorBanner>{error}</ErrorBanner>}
      <button type="button" className="small" onClick={cancel} disabled={busy} aria-label={`Cancel ${job.kind} job`}>
        <Icon name="close" size={14} /> {busy ? "Cancelling…" : "Cancel"}
      </button>
    </div>
  );
}

/**
 * The desktop app opens `#/devices?link=<code>&auto=<key>` in its own window: once you are signed
 * in, that links the computer by itself (the server checks the key and that it's the same network).
 * Without a key, or if the server says no, you approve it with the button.
 */
function LinkApproval({ api, code, autoKey, onLinked }: { api: Api; code: string; autoKey: string | null; onLinked: () => void }) {
  const [info, setInfo] = useState<{ name: string; code: string } | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "linking" | "linked" | "error">("loading");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setState("loading");
    api
      .desktopLink(code)
      .then(async (l) => {
        setInfo(l);
        if (l.approved) return setState("linked");
        if (!autoKey) return setState("ready");
        setState("linking");
        try {
          await api.approveDesktopLink(code, autoKey);
          setState("linked");
          onLinked();
        } catch {
          setState("ready"); // not allowed automatically from here: ask with the button
        }
      })
      .catch((e: Error) => {
        setError(e instanceof ApiError && e.status === 404 ? "This link code has expired. Choose Link this computer in the desktop app's tray menu to start again." : e.message);
        setState("error");
      });
  }, [code, autoKey]);

  const approve = async () => {
    setState("linking");
    try {
      await api.approveDesktopLink(code);
      setState("linked");
      onLinked();
    } catch (e) {
      setError((e as Error).message);
      setState("error");
    }
  };

  return (
    <div className="card" data-help-pane="devices.link">
      <div className="card-head">
        <Icon name="link" />
        <h3>Link a computer</h3>
      </div>
      {state === "loading" && <p className="small muted">Checking the link code…</p>}
      {state === "error" && <p className="error small">{error}</p>}
      {state === "ready" && info && (
        <>
          <p className="small">
            Link <strong>{info.name}</strong> to your command centre? Check the desktop app shows the code <code>{info.code}</code>. Once linked,
            it runs ffmpeg, GPU and Claude Code jobs while the app is open.
          </p>
          <div className="row wrap">
            <button type="button" className="primary" onClick={() => void approve()}>
              <Icon name="check" /> Link this computer
            </button>
            <button type="button" onClick={() => go("devices")}>
              Cancel
            </button>
          </div>
        </>
      )}
      {state === "linking" && <p className="small muted">Linking…</p>}
      {state === "linked" && (
        <>
          <p className="small">
            <Icon name="check" /> Linked{info ? <> {info.name}</> : null}. The desktop app connects in a few seconds; you can carry on here.
          </p>
          <button type="button" className="small" onClick={() => go("devices")}>
            Done
          </button>
        </>
      )}
    </div>
  );
}

/** Download card for the Windows desktop app, built by the Desktop GitHub workflow. */
function DesktopDownload({ api }: { api: Api }) {
  const [installer, setInstaller] = useState<Awaited<ReturnType<Api["desktopInstaller"]>>["installer"] | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .desktopInstaller()
      .then((r) => setInstaller(r.installer))
      .catch((e: Error) => setError(e.message));
  }, []);

  /** An admin-token connection can't authenticate a plain link, so it fetches the file instead. */
  const downloadWithToken = async () => {
    setBusy(true);
    try {
      const blob = await api.desktopDownload();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = installer?.filename ?? "Command Centre setup.exe";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card" data-help-pane="devices.download">
      <div className="card-head">
        <Icon name="install" />
        <h3>Desktop app for Windows</h3>
      </div>
      <p className="small muted">
        Your command centre in a window, and this PC as a worker for video, GPU and Claude Code jobs. Open it, sign in with your email and password,
        and approve the computer. There's nothing to set up in Railway.
      </p>
      {error && <p className="error small">{error}</p>}
      {installer === undefined && !error && <Skeleton rows={1} />}
      {installer === null && (
        <p className="small muted">
          Not built yet. In GitHub, run <strong>Actions → Desktop → Run workflow</strong>; the download appears here when it finishes.
        </p>
      )}
      {installer && (
        <div className="row wrap between">
          {api.token ? (
            <button type="button" className="primary" disabled={busy} onClick={() => void downloadWithToken()}>
              <Icon name="install" /> {busy ? "Downloading…" : "Download for Windows"}
            </button>
          ) : (
            <a className="button-link primary" href={api.desktopDownloadUrl} download={installer.filename}>
              <Icon name="install" /> Download for Windows
            </a>
          )}
          <span className="small muted">
            Version {installer.version}
            {installer.commit && (
              <>
                {" "}
                (<code>{installer.commit.slice(0, 7)}</code>)
              </>
            )}{" "}
            · {mb(installer.size)} · built {ago(installer.uploadedAt)}
          </span>
        </div>
      )}
      {installer && (
        <p className="small muted">
          Windows may warn that the installer isn't signed: choose <strong>More info → Run anyway</strong>.
        </p>
      )}
    </div>
  );
}

/** Compares x.y.z versions. */
export function newer(a: string, b: string): boolean {
  const parts = (v: string) => v.split(/[+-]/)[0]!.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

/**
 * Which desktop app version the computer runs, and whether a newer build is waiting for it.
 * When it is, Update now pushes it: the app installs it (after any running job) and restarts,
 * and the version here changes when it reconnects.
 */
function AppVersion({ api, node, latest }: { api: Api; node: WorkerNode; latest: string | null }) {
  const version = node.setup?.appVersion ?? null;
  const [state, setState] = useState<{ busy?: boolean; sent?: string; error?: string }>({});
  // A new version reported back: the update is done.
  useEffect(() => setState({}), [version]);
  if (!version) return <div className="muted small">Desktop app version unknown (older apps don't report it: install the latest download once)</div>;
  const behind = latest && newer(latest, version);
  const canPush = node.online && node.setup?.remoteUpdate;
  return (
    <div className="muted small device-version">
      Desktop app {version}
      {behind ? (
        <span className="device-version-behind">
          {" "}
          · {latest} available
          {canPush ? (
            state.sent === latest ? (
              ": updating (it restarts when its current job is done)"
            ) : (
              <>
                {" "}
                <button
                  type="button"
                  className="link small"
                  disabled={state.busy}
                  onClick={async () => {
                    setState({ busy: true });
                    try {
                      await api.updateApp(node.id);
                      setState({ sent: latest });
                    } catch (e) {
                      setState({ error: (e as Error).message });
                    }
                  }}
                >
                  {state.busy ? "Sending…" : "Update now"}
                </button>
              </>
            )
          ) : node.online ? (
            ": choose Check for updates in its tray menu"
          ) : (
            ": it installs it itself the next time the app starts"
          )}
        </span>
      ) : latest ? (
        " · up to date"
      ) : null}
      {state.error && <p className="error small">{state.error}</p>}
    </div>
  );
}

function Unlink({ api, device, onDone }: { api: Api; device: DesktopDevice; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="danger-text small"
      disabled={busy}
      onClick={async () => {
        if (!confirm(`Unlink ${device.name}? It stops taking jobs until you link it again from the desktop app.`)) return;
        setBusy(true);
        try {
          await api.unlinkDesktop(device.id);
          onDone();
        } catch (e) {
          alert((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      Unlink
    </button>
  );
}
