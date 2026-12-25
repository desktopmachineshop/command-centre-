import { type FormEvent, useEffect, useRef, useState } from "react";
import type { Api, DocumentKind, DriveLocation, TravelDocument, TravelSettingsView, TripView } from "../api";
import { Icon } from "../icons";
import { type LiveFeed, useLoad } from "../live";
import { go } from "../router";
import { Dialog, Empty, ErrorBanner, PageHead, Skeleton } from "../ui";

type Run = (fn: () => Promise<unknown>) => Promise<void>;

export const DOCUMENT_KINDS: { value: DocumentKind; label: string }[] = [
  { value: "passport", label: "Passport" },
  { value: "licence", label: "Driving licence" },
  { value: "id-card", label: "ID card" },
  { value: "insurance", label: "Travel insurance" },
  { value: "ghic", label: "GHIC / EHIC" },
  { value: "visa", label: "Visa or travel authorisation" },
  { value: "vaccination", label: "Vaccination record" },
  { value: "other", label: "Other" },
];
const kindLabel = (k: DocumentKind) => DOCUMENT_KINDS.find((x) => x.value === k)?.label ?? k;
const fmtDate = (day: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }).format(new Date(`${day}T12:00:00Z`));
const todayUk = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date());
const monthsUntil = (day: string) => (Date.parse(`${day}T00:00:00Z`) - Date.parse(`${todayUk()}T00:00:00Z`)) / (30.44 * 86_400_000);

function useRun(reload: () => Promise<unknown>): [Run, string | null] {
  const [err, setErr] = useState<string | null>(null);
  const run: Run = async (fn) => {
    setErr(null);
    try {
      await fn();
      await reload();
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  return [run, err];
}

/**
 * Opens a document or trip file (read through the server from Drive) in a new tab. The tab is
 * opened before the download, so phones don't block it as a pop-up.
 */
export async function openTravelFile(api: Api, path: `/travel/documents/${string}/file` | `/travel/files/${string}/file`) {
  // Signed in with a session: a plain link, which the browser opens itself (PDF viewer, real filename).
  const direct = api.travelFileUrl(path);
  if (direct) {
    window.open(direct, "_blank", "noopener");
    return;
  }
  const tab = window.open("", "_blank");
  try {
    const url = URL.createObjectURL(await api.travelFile(path));
    if (tab) tab.location.href = url;
    else location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) {
    tab?.close();
    throw e;
  }
}

// --- Google's folder picker ---

let pickerLoad: Promise<any> | null = null;
/** Loads Google's picker (apis.google.com) once. */
function loadPicker(): Promise<any> {
  pickerLoad ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://apis.google.com/js/api.js";
    s.async = true;
    s.onload = () => (window as any).gapi.load("picker", { callback: () => resolve((window as any).google.picker), onerror: () => reject(new Error("Google's folder picker couldn't load")) });
    s.onerror = () => {
      pickerLoad = null;
      reject(new Error("Google's folder picker couldn't load"));
    };
    document.head.append(s);
  });
  return pickerLoad;
}

/** Google's own folder picker, signed in as the account; picking a folder lets the app use it. */
async function pickFolder(api: Api, accountId: string): Promise<{ id: string; name: string } | null> {
  const [t, picker] = await Promise.all([api.pickerToken(accountId), loadPicker()]);
  return new Promise((resolve) => {
    const view = new picker.DocsView(picker.ViewId.FOLDERS).setIncludeFolders(true).setSelectFolderEnabled(true).setMimeTypes("application/vnd.google-apps.folder").setParent("root");
    const shared = new picker.DocsView(picker.ViewId.FOLDERS).setIncludeFolders(true).setSelectFolderEnabled(true).setEnableDrives(true);
    new picker.PickerBuilder()
      .addView(view)
      .addView(shared)
      .setOAuthToken(t.accessToken)
      .setDeveloperKey(t.apiKey)
      .setAppId(t.appId)
      .setTitle("Choose a folder")
      .setCallback((data: any) => {
        if (data.action === picker.Action.PICKED) resolve({ id: data.docs[0].id, name: data.docs[0].name });
        else if (data.action === picker.Action.CANCEL) resolve(null);
      })
      .build()
      .setVisible(true);
  });
}

// --- Travel settings ---

const LOCATIONS = [
  { which: "documents" as const, title: "Documents", help: "Passports, driving licences, insurance and the like: one central folder.", path: "Travel/Documents" },
  { which: "trips" as const, title: "Trip folders", help: "Each trip gets its own folder in here, for bookings, tickets and boarding passes.", path: "Travel/Trips" },
];

/** Home's address: a house on every trip's map, and what "Home" means as a place on an itinerary. */
function HomeCard({ api }: { api: Api }) {
  const [saved, setSaved] = useState<string | null>(null);
  const [place, setPlace] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => {
    api
      .travelHome()
      .then(({ home }) => {
        setSaved(home?.place ?? null);
        setPlace(home?.place ?? "");
      })
      .catch((e: Error) => setErr(e.message));
  }, [api]);
  const act = async (fn: () => Promise<string | null>, said: string) => {
    setBusy(true);
    setErr(null);
    setDone(null);
    try {
      const now = await fn();
      setSaved(now);
      setPlace(now ?? "");
      setDone(said);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card travel-location" data-help-pane="travel.settings">
      <h3>Home address</h3>
      <p className="muted small">Shown as a house on every trip's map. On an itinerary, you can type Home as the place.</p>
      <div className="travel-form">
        <form
          className="row wrap travel-add"
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => (await api.setTravelHome(place.trim())).home.place, "Saved: home is on the map.");
          }}
        >
          <input className="grow" value={place} onChange={(e) => setPlace(e.target.value)} aria-label="Home address" placeholder="1 High Street, Leeds, LS1 1AA" autoComplete="street-address" maxLength={300} />
          <button type="submit" className="primary" disabled={busy || !place.trim() || place.trim() === saved}>
            {busy ? "Finding it…" : "Save"}
          </button>
        </form>
        {saved && (
          <a className="small danger-link" onClick={() => void act(async () => (await api.clearTravelHome(), null), "Home address cleared.")}>
            Clear
          </a>
        )}
        {done && (
          <p className="row small travel-saved" role="status">
            <Icon name="check" size={16} /> {done}
          </p>
        )}
        {err && <p className="error">{err}</p>}
      </div>
    </section>
  );
}

/** Settings → Travel: where home is, and where documents and trip folders go on Google Drive. */
export function TravelSettings({ api, feed, embedded = false }: { api: Api; feed: LiveFeed; embedded?: boolean }) {
  const { data, error, reload } = useLoad(() => api.travelSettings(), feed, (m) => m.type === "integrations.updated", []);
  return (
    <section className="travel-page travel-settings">
      {embedded ? (
        <p className="muted small">Where home is, and where travel documents and trip files are kept on Google Drive.</p>
      ) : (
        <PageHead title="Travel settings" sub="Where home is, and where travel documents and trip files are kept on Google Drive." />
      )}
      <HomeCard api={api} />
      {error && <ErrorBanner>{error}</ErrorBanner>}
      {!data && !error && <Skeleton rows={2} />}
      {data && !data.accounts.length && (
        <Empty icon="link">
          No Google account is connected. <a href="#/accounts">Connect one on the Accounts page</a>, then come back here.
        </Empty>
      )}
      {data && data.accounts.length > 0 && LOCATIONS.map((l) => <LocationCard key={l.which} api={api} view={data} which={l.which} title={l.title} help={l.help} suggested={l.path} saved={reload} />)}
      {data && data.accounts.length > 0 && !data.picker && (
        <p className="muted small">
          To choose folders you already have, add a Picker API key to the Google OAuth client on the <a href="#/accounts">Accounts page</a>. Without it,
          the app makes the folders at the path you give.
        </p>
      )}
    </section>
  );
}

function LocationCard({
  api,
  view,
  which,
  title,
  help,
  suggested,
  saved,
}: {
  api: Api;
  view: TravelSettingsView;
  which: "documents" | "trips";
  title: string;
  help: string;
  suggested: string;
  saved: () => Promise<unknown>;
}) {
  const current: DriveLocation | null = view[which];
  const [account, setAccount] = useState(current?.accountId ?? view.accounts[0]!.id);
  const [path, setPath] = useState(current?.path ?? suggested);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /** Said once a folder is saved, so it's plain that it worked. */
  const [done, setDone] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>, said?: (r: unknown) => string | null) => {
    setBusy(true);
    setErr(null);
    setDone(null);
    try {
      const r = await fn();
      await saved();
      setDone(said?.(r) ?? null);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const accountName = (id: string) => view.accounts.find((a) => a.id === id)?.email ?? id;
  const savedText = (r: unknown) => {
    const l = r as DriveLocation | null;
    return l ? `Saved: ${title.toLowerCase()} now go in ${l.path ?? l.folderName}.` : null;
  };
  return (
    <section className="card travel-location" data-help-pane="travel.settings">
      <h3>{title}</h3>
      <p className="muted small">{help}</p>
      {current ? (
        <p className="row wrap travel-current">
          <Icon name="storage" />
          <span className="grow">
            <strong>{current.path ?? current.folderName}</strong>
            <span className="muted small"> · {accountName(current.accountId)}</span>
          </span>
          {current.webViewLink && (
            <a className="small" href={current.webViewLink} target="_blank" rel="noreferrer">
              Open in Drive
            </a>
          )}
        </p>
      ) : (
        <p className="small overdue">Not set yet.</p>
      )}
      <div className="travel-form">
        <label className="field">
          <span>Google account</span>
          <select value={account} onChange={(e) => setAccount(e.target.value)}>
            {view.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.email ?? a.id}
              </option>
            ))}
          </select>
        </label>
        {view.picker && (
          <div className="row wrap">
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  const folder = await pickFolder(api, account);
                  return folder ? api.setTravelLocation(which, { accountId: account, folderId: folder.id }) : null;
                }, savedText)
              }
            >
              <Icon name="storage" /> Choose a folder in Google Drive…
            </button>
            <span className="muted small">or paste a folder link, or make one:</span>
          </div>
        )}
        <form
          className="row wrap travel-add"
          onSubmit={(e) => {
            e.preventDefault();
            if (link.trim())
              void act(
                () =>
                  api.setTravelLocation(which, { accountId: account, link: link.trim() }).then((l) => {
                    setLink("");
                    return l;
                  }),
                savedText,
              );
          }}
        >
          <input className="grow" value={link} onChange={(e) => setLink(e.target.value)} aria-label={`${title}: Drive folder link`} placeholder="Paste a link to a folder you already have" />
          <button type="submit" disabled={busy || !link.trim()}>
            Use this folder
          </button>
        </form>
        <form
          className="row wrap travel-add"
          onSubmit={(e) => {
            e.preventDefault();
            void act(() => api.setTravelLocation(which, { accountId: account, path }), savedText);
          }}
        >
          <input className="grow" value={path} onChange={(e) => setPath(e.target.value)} aria-label={`${title}: folder path in My Drive`} placeholder={suggested} maxLength={300} />
          <button type="submit" className="primary" disabled={busy || !path.trim()}>
            {busy ? "Saving…" : "Use this path"}
          </button>
        </form>
        <span className="muted small">A path in My Drive, such as {suggested}. Folders that don't exist are made.</span>
        {current && (
          <a className="small danger-link" onClick={() => confirm(`Stop keeping ${title.toLowerCase()} on Drive? Files already there stay where they are.`) && void act(() => api.clearTravelLocation(which))}>
            Clear
          </a>
        )}
        {done && (
          <p className="row small travel-saved" role="status">
            <Icon name="check" size={16} /> {done}
          </p>
        )}
        {err && <p className="error">{err}</p>}
      </div>
    </section>
  );
}

// --- Documents ---

function ExpiryTag({ expires }: { expires: string | null }) {
  if (!expires) return <span className="muted small">No expiry</span>;
  const m = monthsUntil(expires);
  const cls = m < 0 ? "tag bad" : m < 6 ? "tag warn" : "muted small";
  return <span className={cls}>{m < 0 ? `Expired ${fmtDate(expires)}` : `Expires ${fmtDate(expires)}`}</span>;
}

export function TravelDocuments({ api, feed }: { api: Api; feed: LiveFeed }) {
  const { data, error, reload } = useLoad(() => Promise.all([api.travelDocuments(), api.travelSettings(), api.trips(true)]), feed, (m) => m.type === "task.updated" && m.task.status !== "running", []);
  const [run, err] = useRun(reload);
  const [editing, setEditing] = useState<TravelDocument | "new" | null>(null);
  const [docs, settings, trips] = data ?? [null, null, null];
  const holders = [...new Set([...(docs ?? []).map((d) => d.holder), ...(trips ?? []).flatMap((t) => t.travellers)])].sort();
  const byHolder = new Map<string, TravelDocument[]>();
  for (const d of docs ?? []) byHolder.set(d.holder, [...(byHolder.get(d.holder) ?? []), d]);
  return (
    <section className="travel-page">
      <a className="small back-link" href="#/travel">
        <Icon name="back" /> All trips
      </a>
      <PageHead title="Documents" sub="Passports, licences, insurance and more. The scans are kept on Google Drive; you get a reminder before each one expires.">
        <button className="primary" onClick={() => setEditing("new")} disabled={!settings?.documents}>
          <Icon name="plus" /> Add document
        </button>
      </PageHead>
      {(error || err) && <ErrorBanner>{(error ?? err)!}</ErrorBanner>}
      {settings && !settings.documents && (
        <p className="card">
          Choose where documents go on Google Drive first: <a onClick={() => go("settings/travel")}>Settings, Travel</a>.
        </p>
      )}
      {!data && !error && <Skeleton />}
      {docs && !docs.length && settings?.documents && <Empty icon="file">No documents yet. Add a passport or driving licence: a photo or PDF of it, and when it expires.</Empty>}
      {[...byHolder.entries()].map(([holder, list]) => (
        <section key={holder} className="card todo-list">
          <h3>{holder}</h3>
          <ul className="list">
            {list.map((d) => (
              <li key={d.id} className="row travel-doc">
                <button type="button" className="ghost grow template-item" onClick={() => setEditing(d)}>
                  <strong>{d.label || kindLabel(d.kind)}</strong>
                  <span className="muted small">
                    {[d.issuer, d.numberLast4 ? `ending ${d.numberLast4}` : null].filter(Boolean).join(" · ")}
                  </span>
                  <ExpiryTag expires={d.expires} />
                </button>
                {d.file ? (
                  <button className="small" onClick={() => void run(() => openTravelFile(api, `/travel/documents/${d.id}/file`))}>
                    View
                  </button>
                ) : (
                  <span className="muted small">No scan</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {editing && settings && (
        <DocumentDialog
          api={api}
          doc={editing === "new" ? null : editing}
          holders={holders}
          close={() => setEditing(null)}
          saved={() => run(async () => setEditing(null))}
        />
      )}
    </section>
  );
}

function DocumentDialog({ api, doc, holders, close, saved }: { api: Api; doc: TravelDocument | null; holders: string[]; close: () => void; saved: () => void }) {
  const [f, setF] = useState({
    kind: doc?.kind ?? ("passport" as DocumentKind),
    holder: doc?.holder ?? holders[0] ?? "",
    label: doc?.label ?? "",
    number: "",
    issuer: doc?.issuer ?? "",
    issued: doc?.issued ?? "",
    expires: doc?.expires ?? "",
    notes: doc?.notes ?? "",
  });
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const form = new FormData();
    form.set("kind", f.kind);
    form.set("holder", f.holder.trim());
    form.set("label", f.label.trim());
    if (f.number.trim() || !doc) form.set("number", f.number.trim());
    form.set("issuer", f.issuer.trim());
    form.set("issued", f.issued);
    form.set("expires", f.expires);
    form.set("notes", f.notes);
    const picked = file.current?.files?.[0];
    if (picked) form.set("file", picked);
    try {
      await api.saveTravelDocument(doc?.id ?? null, form);
      saved();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!doc || !confirm(`Delete ${doc.holder}'s ${(doc.label || kindLabel(doc.kind)).toLowerCase()}?${doc.file ? " Its scan goes to the bin in Google Drive." : ""}`)) return;
    setBusy(true);
    try {
      await api.deleteTravelDocument(doc.id);
      saved();
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={doc ? "Edit document" : "Add a document"}
      onClose={close}
      footer={
        <div className="row between grow">
          {doc ? (
            <button type="button" className="ghost danger" disabled={busy} onClick={() => void remove()}>
              Delete
            </button>
          ) : (
            <span />
          )}
          <span className="row">
            <button type="button" className="ghost" onClick={close}>
              Cancel
            </button>
            <button type="submit" form="document-form" className="primary" disabled={busy || !f.holder.trim()}>
              {busy ? "Saving…" : "Save"}
            </button>
          </span>
        </div>
      }
    >
      <form id="document-form" className="travel-form" onSubmit={submit} data-help-pane="travel.documents">
        <div className="row wrap">
          <label className="field">
            <span>What</span>
            <select value={f.kind} onChange={set("kind")}>
              {DOCUMENT_KINDS.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field grow">
            <span>Whose</span>
            <input list="document-holders" value={f.holder} onChange={set("holder")} maxLength={60} required placeholder="Dave" />
            <datalist id="document-holders">
              {holders.map((h) => (
                <option key={h} value={h} />
              ))}
            </datalist>
          </label>
        </div>
        {(f.kind === "other" || f.kind === "visa" || f.kind === "insurance") && (
          <label className="field">
            <span>Name</span>
            <input value={f.label} onChange={set("label")} maxLength={100} placeholder={f.kind === "visa" ? "US ESTA" : f.kind === "insurance" ? "Annual multi-trip, Aviva" : ""} />
          </label>
        )}
        <div className="row wrap">
          <label className="field grow">
            <span>Number</span>
            <input value={f.number} onChange={set("number")} maxLength={60} autoComplete="off" placeholder={doc?.numberLast4 ? `ending ${doc.numberLast4}` : ""} />
          </label>
          <label className="field grow">
            <span>Issued by</span>
            <input value={f.issuer} onChange={set("issuer")} maxLength={100} placeholder={f.kind === "insurance" ? "Insurer" : "United Kingdom"} />
          </label>
        </div>
        <span className="muted small">Only the last 4 characters of the number are kept here; the full number is on the scan.</span>
        <div className="row wrap">
          <label className="field grow">
            <span>Issued</span>
            <input type="date" value={f.issued} onChange={set("issued")} />
          </label>
          <label className="field grow">
            <span>Expires</span>
            <input type="date" value={f.expires} onChange={set("expires")} />
          </label>
        </div>
        <label className="field">
          <span>{doc?.file ? "Replace the scan" : "Scan or photo"}</span>
          <input ref={file} type="file" accept="image/*,application/pdf" />
          {doc?.file && <span className="muted small">Now: {doc.file.name}</span>}
        </label>
        <label className="field">
          <span>Notes</span>
          <textarea value={f.notes} onChange={set("notes")} rows={2} maxLength={2000} />
        </label>
        {err && <p className="error">{err}</p>}
      </form>
    </Dialog>
  );
}

// --- A trip's documents ---

const MARK = { bad: "alert", warn: "alert", ok: "check", info: "spark" } as const;

export function TripDocuments({ api, view, run }: { api: Api; view: TripView; run: Run }) {
  const docs = view.documents;
  const input = useRef<HTMLInputElement>(null);
  if (!docs) return null;
  const openFolder = () =>
    void run(async () => {
      const tab = window.open("", "_blank");
      const { link } = await api.tripFolder(view.trip.id);
      if (tab && link) tab.location.href = link;
      else tab?.close();
    });
  return (
    <div className="trip-docs" data-help-pane="travel.trip-documents">
      <section className="card">
        <div className="row between">
          <h3>Everyone's documents</h3>
          <a className="small" onClick={() => go("travel/documents")}>
            All documents
          </a>
        </div>
        {docs.checks.length ? (
          <ul className="list doc-checks">
            {docs.checks.map((c, n) => (
              <li key={n} className={`row doc-check ${c.level}`}>
                <Icon name={MARK[c.level]} />
                <span className="grow">{c.text}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted small">Nothing to check: no travel abroad or driving on this trip.</p>
        )}
        <p className="muted small">Entry rules differ by country: for anything flagged, check the destination's official requirements.</p>
      </section>
      <section className="card">
        <div className="row between">
          <h3>Bookings and tickets</h3>
          {docs.canKeepFiles && (
            <a className="small" onClick={openFolder}>
              Open folder in Drive
            </a>
          )}
        </div>
        {!docs.canKeepFiles ? (
          <p className="small">
            Choose where trip folders go on Google Drive to keep files here: <a onClick={() => go("settings/travel")}>Settings, Travel</a>.
          </p>
        ) : (
          <>
            {docs.drive?.summary && (
              <p className="row trip-summary-link">
                <Icon name="file" />
                <a className="grow" href={docs.drive.summary} target="_blank" rel="noreferrer">
                  Trip summary
                </a>
                <span className="muted small">
                  Google Doc, kept up to date{docs.drive.syncedAt ? ` · ${new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(docs.drive.syncedAt))}` : ""}
                </span>
              </p>
            )}
            {docs.files.length > 0 ? (
              <ul className="list">
                {docs.files.map((f) => (
                  <li key={f.id} className="row">
                    <Icon name="file" />
                    {(f.kind === "note" || f.mimeType.startsWith("application/vnd.google-apps.")) && f.webLink ? (
                      <a className="grow" href={f.webLink} target="_blank" rel="noreferrer">
                        {f.name} {f.kind === "note" && <span className="muted small">· note</span>}
                      </a>
                    ) : (
                      <a className="grow" onClick={() => void run(() => openTravelFile(api, `/travel/files/${f.id}/file`))}>
                        {f.name}
                        {f.kind === "copy" && <span className="muted small"> · copy</span>}
                      </a>
                    )}
                    <button className="ghost icon-btn" aria-label={`Remove ${f.name}`} onClick={() => confirm(`Remove ${f.name}? It goes to the bin in Google Drive.`) && void run(() => api.deleteTripFile(f.id))}>
                      <Icon name="x" />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted small">Confirmations, tickets and boarding passes for this trip, kept in its own Drive folder. The travel assistant can save copies here from a Drive link, and keep notes.</p>
            )}
            <input
              ref={input}
              type="file"
              hidden
              multiple
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = "";
                void run(async () => {
                  for (const f of files) await api.uploadTripFile(view.trip.id, f);
                });
              }}
            />
            <button onClick={() => input.current?.click()}>
              <Icon name="attach" /> Add files
            </button>
          </>
        )}
      </section>
    </div>
  );
}

// --- A trip's Drive folder (in the trip's Edit details) ---

/**
 * The trip's Google Drive folder: open it, use one Dave already has (paste its link: any folder a
 * connected Google account can see, one a friend shared included), make one, or unlink it.
 */
export function TripFolderField({ api, view, changed }: { api: Api; view: TripView; changed: () => void }) {
  const drive = view.documents?.drive ?? null;
  const [accounts, setAccounts] = useState<TravelSettingsView["accounts"] | null>(null);
  const [link, setLink] = useState("");
  const [account, setAccount] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    api.travelSettings().then((s) => setAccounts(s.accounts)).catch(() => setAccounts([]));
  }, [api]);
  const act = async (fn: () => Promise<string | null>) => {
    setBusy(true);
    setErr(null);
    setNote(null);
    try {
      setNote(await fn());
      changed();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const name = (id: string | null) => accounts?.find((a) => a.id === id)?.email ?? id;
  return (
    <section className="trip-folder-field" data-help-pane="travel.trip-folder">
      <h4>Google Drive folder</h4>
      {drive?.folder ? (
        <p className="row wrap travel-current">
          <Icon name="storage" />
          <span className="grow">
            <a href={drive.folder} target="_blank" rel="noreferrer">
              {drive.folderName ?? "Trip folder"}
            </a>
            <span className="muted small">
              {" "}
              · {drive.how === "linked" ? "linked" : "made by the app"}
              {drive.accountId ? ` · ${name(drive.accountId)}` : ""}
            </span>
          </span>
          <a
            className="small danger-link"
            onClick={() =>
              confirm("Stop using this folder for the trip? Nothing in it is deleted.") &&
              void act(async () => {
                await api.unlinkTripFolder(view.trip.id);
                return "Unlinked.";
              })
            }
          >
            Unlink
          </a>
        </p>
      ) : (
        <p className="muted small">No folder yet.</p>
      )}
      {drive?.folder && !drive.writable && <p className="small overdue">That account can only view this folder, so the trip summary and copies can't be kept in it.</p>}
      <form
        className="row wrap travel-add"
        onSubmit={(e) => {
          e.preventDefault();
          if (!link.trim()) return;
          void act(async () => {
            const r = await api.linkTripFolder(view.trip.id, link.trim(), account || null);
            setLink("");
            return r.writable ? `Using ${r.name}. The trip summary will appear there shortly.` : `Using ${r.name}, view only: nothing will be written there.`;
          });
        }}
      >
        <input className="grow" value={link} onChange={(e) => setLink(e.target.value)} placeholder="Paste a Drive folder link" aria-label="Drive folder link" />
        {accounts && accounts.length > 1 && (
          <select value={account} onChange={(e) => setAccount(e.target.value)} aria-label="Google account">
            <option value="">Any account</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.email ?? a.id}
              </option>
            ))}
          </select>
        )}
        <button type="submit" disabled={busy || !link.trim()}>
          Use this folder
        </button>
      </form>
      {!drive?.folder && (
        <button
          type="button"
          className="small"
          disabled={busy}
          onClick={() =>
            void act(async () => {
              await api.tripFolder(view.trip.id);
              return "Folder made.";
            })
          }
        >
          Make a folder in Trip folders
        </button>
      )}
      {note && <p className="small muted">{note}</p>}
      {err && <p className="error">{err}</p>}
    </section>
  );
}
