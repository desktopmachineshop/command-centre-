import { itemStops, stopsOn, type TripStop, tripPoints, tripStops } from "@cc/travel/stops";
import { type FormEvent, Fragment, lazy, type ReactNode, Suspense, useEffect, useId, useMemo, useRef, useState } from "react";
import { LinkCards, LinkedText } from "../links";
import type { Api, ListTemplate, PackingItem, RemovedItem, RemoveReason, TemplateItem, Trip, TripInput, TripItem, TripItemInput, TripItemKind, TripStatus, TripSummary, TripView } from "../api";
import { Icon } from "../icons";
import { type LiveFeed, useLoad } from "../live";
import { go } from "../router";
import { dayColour, routeSummary, stopsText } from "../travel-map";
import { TravelDocuments, TripDocuments, TripFolderField } from "./TravelDocs";
import { TripChat } from "./TripChat";
import { TripReview } from "./TripReview";
import { tripThumbnail } from "../map-thumbs";

/** An old address that now lives elsewhere (#/travel/settings → Settings, Travel). */
function Redirect({ to }: { to: string }) {
  useEffect(() => {
    history.replaceState(null, "", `#/${to}`);
    dispatchEvent(new HashChangeEvent("hashchange"));
  }, [to]);
  return null;
}
import { Dialog, Empty, ErrorBanner, PageHead, Skeleton } from "../ui";

/** The map (and MapLibre) loads only when its tab is opened. */
const TripMap = lazy(() => import("./TripMap").then((m) => ({ default: m.TripMap })));

const HOME_TZ = "Europe/London";
const KINDS: { value: TripItemKind; label: string }[] = [
  { value: "flight", label: "Flight" },
  { value: "train", label: "Train" },
  { value: "ferry", label: "Ferry" },
  { value: "bus", label: "Bus or coach" },
  { value: "car", label: "Car or taxi" },
  { value: "stay", label: "Stay" },
  { value: "activity", label: "Activity" },
  { value: "food", label: "Food" },
  { value: "note", label: "Note" },
];
const TRAVEL_KINDS: TripItemKind[] = ["flight", "train", "ferry", "bus", "car"];
const STATUSES: { value: TripStatus; label: string }[] = [
  { value: "idea", label: "Idea" },
  { value: "planning", label: "Planning" },
  { value: "booked", label: "Booked" },
  { value: "travelling", label: "Away" },
  { value: "done", label: "Done" },
];
/** Zones offered in the item form; any IANA name can be typed. */
const ZONES = [
  "Europe/London",
  "Europe/Dublin",
  "Europe/Lisbon",
  "Europe/Madrid",
  "Europe/Paris",
  "Europe/Amsterdam",
  "Europe/Berlin",
  "Europe/Rome",
  "Europe/Zurich",
  "Europe/Vienna",
  "Europe/Prague",
  "Europe/Athens",
  "Europe/Istanbul",
  "Atlantic/Canary",
  "Atlantic/Reykjavik",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Toronto",
  "Asia/Dubai",
  "Asia/Bangkok",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
  "Pacific/Auckland",
];

type Run = (fn: () => Promise<unknown>) => Promise<void>;

const fmtDay = (day: string, opts: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short" }) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...opts }).format(new Date(`${day}T12:00:00Z`));
const todayUk = () => new Intl.DateTimeFormat("en-CA", { timeZone: HOME_TZ }).format(new Date());
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const splitList = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
/** "Lisbon" from "Europe/Lisbon". */
const zoneName = (tz: string) => tz.split("/").pop()!.replace(/_/g, " ");
const kindLabel = (k: TripItemKind) => KINDS.find((x) => x.value === k)?.label ?? k;

function datesText(t: Pick<Trip, "startDate" | "endDate">): string {
  if (!t.startDate) return "No dates yet";
  if (!t.endDate || t.endDate === t.startDate) return fmtDay(t.startDate, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const sameYear = t.startDate.slice(0, 4) === t.endDate.slice(0, 4);
  return `${fmtDay(t.startDate, sameYear ? undefined : { day: "numeric", month: "short", year: "numeric" })} – ${fmtDay(t.endDate, { weekday: "short", day: "numeric", month: "short", year: "numeric" })}`;
}

/** "in 12 days", "tomorrow", "away now", "3 weeks ago". */
function countdown(t: Pick<Trip, "startDate" | "endDate" | "status">): string | null {
  if (!t.startDate || t.status === "done") return null;
  const today = todayUk();
  const until = daysBetween(today, t.startDate);
  if (until > 1) return until > 60 ? `in ${Math.round(until / 7)} weeks` : `in ${until} days`;
  if (until === 1) return "tomorrow";
  if (until === 0) return "today";
  if (t.endDate && daysBetween(today, t.endDate) >= 0) return "away now";
  return null;
}

/** Travel: trips (#/travel), one trip (#/travel/<id>) and the re-usable templates (#/travel/templates). */
export function Travel({ api, feed, id }: { api: Api; feed: LiveFeed; id?: string }) {
  if (id === "templates") return <Templates api={api} feed={feed} />;
  if (id === "documents") return <TravelDocuments api={api} feed={feed} />;
  if (id === "settings") return <Redirect to="settings/travel" />;
  if (id) return <TripPage api={api} feed={feed} id={id} />;
  return <Trips api={api} feed={feed} />;
}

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

// --- Trips ---

function Trips({ api, feed }: { api: Api; feed: LiveFeed }) {
  const [done, setDone] = useState(false);
  const { data, error, reload } = useLoad(() => api.trips(done), feed, (m) => m.type === "travel.updated" || (m.type === "task.updated" && m.task.status !== "running"), [done]);
  const [creating, setCreating] = useState(false);
  const due = useLoad(() => api.tripsToReview(), feed, (m) => m.type === "travel.updated", []);
  return (
    <section className="travel-page">
      <PageHead title="Travel" sub="Trips and holidays: itineraries, packing lists and jobs before you go.">
        <button className="ghost" onClick={() => go("travel/documents")}>
          Documents
        </button>
        <button className="ghost" onClick={() => go("travel/templates")}>
          Templates
        </button>
        <button className="ghost icon-btn" aria-label="Travel settings" title="Travel settings" onClick={() => go("settings/travel")}>
          <Icon name="settings" />
        </button>
        <button className="primary" onClick={() => setCreating(true)}>
          <Icon name="plus" /> New trip
        </button>
      </PageHead>
      <AskTravel api={api} placeholder="Plan a week somewhere warm at half term · we've booked Lisbon 10–14 April" />
      {error && <ErrorBanner>{error}</ErrorBanner>}
      {due.data?.map((t) => (
        <a key={t.id} className="card row between trip-review-due" href={`#/travel/${t.id}`}>
          <span>
            <strong>How was {t.title}?</strong> <span className="muted small">A few questions, so the next trip is planned better.</span>
          </span>
          <span className="small">Review it</span>
        </a>
      ))}
      {!data && !error && <Skeleton />}
      {data && !data.length && (
        <Empty icon="plane">
          No {done ? "" : "upcoming "}trips. Start one with <strong>New trip</strong>, or ask the assistant above to plan one.
        </Empty>
      )}
      <div className="trip-grid">
        {data?.map((t) => <TripCard key={t.id} trip={t} />)}
      </div>
      <label className="row small muted travel-past">
        <input type="checkbox" checked={done} onChange={(e) => setDone(e.target.checked)} /> Show past trips
      </label>
      {creating && (
        <TripDialog
          title="New trip"
          close={() => setCreating(false)}
          save={async (t) => {
            const trip = await api.createTrip({ ...t, title: t.title! });
            go(`travel/${trip.id}`);
          }}
        />
      )}
    </section>
  );
}

function TripCard({ trip: t }: { trip: TripSummary }) {
  const when = countdown(t);
  const total = t.packed + t.toPack;
  return (
    <a className="card trip-card" href={`#/travel/${t.id}`}>
      <TripThumb trip={t} />
      <div className="row between">
        <strong>{t.title}</strong>
        <span className={`tag trip-status ${t.status}`}>{STATUSES.find((s) => s.value === t.status)?.label}</span>
      </div>
      {t.destination && <span className="muted small">{t.destination}</span>}
      <span className="small">
        {datesText(t)}
        {when && <span className="trip-countdown"> · {when}</span>}
      </span>
      {t.travellers.length > 0 && <span className="muted small">{t.travellers.join(", ")}</span>}
      <span className="muted small">
        {t.itemCount} on the itinerary{total ? ` · packed ${t.packed} of ${total}` : ""}
      </span>
      {total > 0 && (
        <div className="meter" aria-hidden="true">
          <span style={{ width: `${Math.round((t.packed / total) * 100)}%` }} />
        </div>
      )}
    </a>
  );
}

/**
 * A small map of the trip at the top of its card, zoomed out to fit all of it. Drawn once on a
 * hidden map (map-thumbs.ts) and kept until the trip's places change; nothing for a trip with
 * no places yet.
 */
function TripThumb({ trip }: { trip: TripSummary }) {
  const items = trip.mapItems ?? [];
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!items.length) return;
    let gone = false;
    tripThumbnail(trip.id, items, trip.startDate, trip.home)
      .then((u) => !gone && setUrl(u))
      .catch(() => !gone && setFailed(true));
    return () => {
      gone = true;
    };
  }, [trip.id, trip.startDate, JSON.stringify(items.map((i) => [i.id, i.placeLat, i.placeLng, i.toLat, i.toLng, i.startsAt, i.day, i.route?.length]))]);
  if (!items.length || failed) return null;
  return (
    <div className="trip-thumb" aria-hidden="true">
      {url && <img src={url} alt="" />}
    </div>
  );
}

/** Natural language to the Travel role ("plan…", "add our flights…"); the reply is in Chat. */
function AskTravel({ api, placeholder, context }: { api: Api; placeholder: string; context?: string }) {
  const [text, setText] = useState("");
  const [sent, setSent] = useState<{ id: string; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const message = text.trim();
    if (!message) return;
    setError(null);
    try {
      const { task } = await api.chat(context ? `${context}\n\n${message}` : message, "personal", { role: "travel" });
      setSent({ id: task.id, text: message });
      setText("");
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <form className="card quick-add travel-ask" onSubmit={submit}>
      <label className="grow">
        <span className="muted small">Ask the travel assistant</span>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} enterKeyHint="send" />
      </label>
      <button className="primary" type="submit" disabled={!text.trim()}>
        Send
      </button>
      {sent && (
        <p className="muted small">
          Sent “{sent.text}”. <a onClick={() => go(`task/${sent.id}`)}>Follow it</a>
        </p>
      )}
      {error && <p className="error">{error}</p>}
    </form>
  );
}

function TripDialog({ title, trip, close, save, extra }: { title: string; trip?: Trip; close: () => void; save: (t: TripInput) => Promise<void>; extra?: ReactNode }) {
  const [form, setForm] = useState({
    title: trip?.title ?? "",
    destination: trip?.destination ?? "",
    startDate: trip?.startDate ?? "",
    endDate: trip?.endDate ?? "",
    travellers: trip?.travellers.join(", ") ?? "",
    tags: trip?.tags.join(", ") ?? "",
    status: trip?.status ?? ("planning" as TripStatus),
    notes: trip?.notes ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await save({
        title: form.title.trim(),
        destination: form.destination.trim() || null,
        startDate: form.startDate || null,
        endDate: form.endDate || null,
        travellers: splitList(form.travellers),
        tags: splitList(form.tags),
        status: form.status,
        notes: form.notes,
      });
      close();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={title}
      onClose={close}
      footer={
        <>
          <button type="button" className="ghost" onClick={close}>
            Cancel
          </button>
          <button type="submit" form="trip-form" className="primary" disabled={busy || !form.title.trim()}>
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <form id="trip-form" className="travel-form" onSubmit={submit}>
        <label className="field">
          <span>Name</span>
          <input value={form.title} onChange={set("title")} maxLength={120} required placeholder="Lisbon at Easter" />
        </label>
        <label className="field">
          <span>Where</span>
          <input value={form.destination} onChange={set("destination")} maxLength={200} placeholder="Lisbon, Portugal" />
        </label>
        <div className="row wrap">
          <label className="field grow">
            <span>Leave</span>
            <input type="date" value={form.startDate} onChange={set("startDate")} />
          </label>
          <label className="field grow">
            <span>Back</span>
            <input type="date" value={form.endDate} min={form.startDate || undefined} onChange={set("endDate")} />
          </label>
        </div>
        <label className="field">
          <span>Who's going</span>
          <input value={form.travellers} onChange={set("travellers")} placeholder="Dave, Noah" />
          <span className="muted small">Comma-separated. Per-person packing items are added for each.</span>
        </label>
        <label className="field">
          <span>Kind of trip</span>
          <input value={form.tags} onChange={set("tags")} placeholder="city, abroad, flying" />
          <span className="muted small">Tags like beach, city, skiing, camping, abroad, driving, kids. Template items can depend on them.</span>
        </label>
        <label className="field">
          <span>Status</span>
          <select value={form.status} onChange={set("status")}>
            {STATUSES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Notes</span>
          <textarea value={form.notes} onChange={set("notes")} rows={3} maxLength={5000} />
        </label>
        {err && <p className="error">{err}</p>}
      </form>
      {extra}
    </Dialog>
  );
}

// --- One trip ---

type Tab = "itinerary" | "map" | "packing" | "jobs" | "documents" | "review";

/** Whether there is anything to say about it yet: it's under way or over. */
const canReview = (t: Trip) => (t.startDate ? t.startDate <= todayUk() : t.status === "done");
/** Whether they're home again. */
const isOver = (t: Trip) => t.status === "done" || (!!t.startDate && (t.endDate ?? t.startDate) < todayUk());

function TripPage({ api, feed, id }: { api: Api; feed: LiveFeed; id: string }) {
  // Reloads whenever a trip changes (the agent in its chat, another device) and when a task finishes.
  const { data, error, reload } = useLoad(() => api.trip(id), feed, (m) => m.type === "travel.updated" || (m.type === "task.updated" && m.task.status !== "running"), [id]);
  // While places are being looked up for the map, check back now and then (for a minute or two).
  const checks = useRef(0);
  const locating = data?.maps.locating ?? 0;
  useEffect(() => {
    if (!locating || checks.current >= 40) return;
    const t = setTimeout(() => {
      checks.current++;
      void reload();
    }, 2500);
    return () => clearTimeout(t);
  }, [data]);
  const templates = useLoad(() => api.templates(), feed, () => false, []);
  const [run, err] = useRun(async () => {
    await reload();
    await templates.reload();
  });
  // A trip that's over and not reviewed opens on its questionnaire; otherwise the itinerary, until a tab is chosen.
  const [chosen, setTab] = useState<Tab | null>(null);
  const first = useRef<Tab | null>(null);
  const [editing, setEditing] = useState(false);
  if (error) return <ErrorBanner>{error}</ErrorBanner>;
  if (!data) return <Skeleton />;
  const { trip } = data;
  first.current ??= isOver(trip) && canReview(trip) && !data.review ? "review" : "itinerary";
  const tab = chosen ?? first.current;
  const when = countdown(trip);
  const remove = () => {
    const jobs = data.jobs.length;
    if (!confirm(`Delete ${trip.title}${jobs ? ` and its ${jobs} job${jobs === 1 ? "" : "s"} on the to-do list` : ""}?`)) return;
    void run(async () => {
      await api.deleteTrip(trip.id);
      go("travel");
    });
  };
  const packed = data.packing.filter((p) => p.packed).length;
  const openJobs = data.jobs.filter((j) => !j.done).length;
  return (
    <section className="travel-page trip-page">
      <div className="trip-layout">
      <div className="trip-main">
      <a className="small back-link" href="#/travel">
        <Icon name="back" /> All trips
      </a>
      <PageHead
        title={trip.title}
        sub={
          <>
            {trip.destination && <>{trip.destination} · </>}
            {datesText(trip)}
            {data.nights != null && data.nights > 0 && ` · ${data.nights} night${data.nights === 1 ? "" : "s"}`}
            {when && <strong className="trip-countdown"> · {when}</strong>}
          </>
        }
      >
        <button className="ghost" onClick={() => setEditing(true)}>
          <Icon name="edit" /> Edit
        </button>
        <button className="ghost danger" onClick={remove}>
          <Icon name="trash" /> Delete
        </button>
      </PageHead>
      <p className="row wrap small trip-facts">
        <span className={`tag trip-status ${trip.status}`}>{STATUSES.find((s) => s.value === trip.status)?.label}</span>
        {trip.travellers.length > 0 && <span className="muted">{trip.travellers.join(", ")}</span>}
        {trip.tags.map((t) => (
          <span key={t} className="tag">
            {t}
          </span>
        ))}
      </p>
      {trip.notes && <p className="trip-notes">{trip.notes}</p>}
      {err && <ErrorBanner>{err}</ErrorBanner>}
      <div className="row trip-tabs" role="tablist" aria-label="Trip">
        {(
          [
            ["itinerary", `Itinerary (${data.items.length})`],
            ["map", "Map"],
            ["packing", `Packing${data.packing.length ? ` (${packed}/${data.packing.length})` : ""}`],
            ["jobs", `Jobs${openJobs ? ` (${openJobs})` : ""}`],
            ["documents", `Documents${(data.documents?.checks ?? []).some((c) => c.level === "bad" || c.level === "warn") ? " (!)" : ""}`],
            ...(canReview(trip) || data.review ? [["review", "Review"]] : []),
          ] as [Tab, string][]
        ).map(([key, label]) => (
          <button key={key} role="tab" aria-selected={tab === key} className={tab === key ? "small is-on" : "small"} onClick={() => setTab(key)}>
            {label}
          </button>
        ))}
      </div>
      {tab === "itinerary" && <Itinerary api={api} view={data} run={run} />}
      {tab === "packing" && <Packing api={api} view={data} templates={templates.data ?? []} run={run} />}
      {tab === "jobs" && <Jobs api={api} view={data} templates={templates.data ?? []} run={run} />}
      {tab === "documents" && <TripDocuments api={api} view={data} run={run} />}
      {/* Kept while another tab is open, so half-written answers aren't lost. */}
      {(canReview(trip) || data.review) && (
        <div hidden={tab !== "review"}>
          <TripReview api={api} view={data} reload={reload} />
        </div>
      )}
      {tab === "map" && (
        <Suspense fallback={<Skeleton rows={1} />}>
          <TripMap api={api} view={data} run={run} />
        </Suspense>
      )}
      </div>
      <TripChat api={api} feed={feed} view={data} started={() => void reload()} />
      </div>
      {editing && (
        <TripDialog
          title="Edit trip"
          trip={trip}
          close={() => setEditing(false)}
          save={(t) => run(() => api.updateTrip(trip.id, t))}
          extra={<TripFolderField api={api} view={data} changed={() => void reload()} />}
        />
      )}
    </section>
  );
}

// --- Itinerary ---

function timeOf(local: string | null): string {
  return local ? local.slice(11, 16) : "";
}

function ItemWhen({ item }: { item: TripItem }) {
  if (!item.startLocal) return <span className="muted small trip-time">Any time</span>;
  const away = item.startTz && item.startTz !== HOME_TZ;
  // Between zones, the arrival is its own line under the title ("Lands 10:40 Lisbon time").
  const endSameDay = item.endLocal && item.endLocal.slice(0, 10) === item.startLocal.slice(0, 10) && (!item.endTz || item.endTz === item.startTz);
  return (
    <span className="trip-time">
      <time dateTime={item.startsAt ?? undefined}>{timeOf(item.startLocal)}</time>
      {item.endLocal && endSameDay && <>–{timeOf(item.endLocal)}</>}
      {away && <span className="muted small"> {zoneName(item.startTz!)}</span>}
    </span>
  );
}

type Stop = TripStop<TripItem>;

/** An item's stop on the map, numbered and coloured as its pin is: "3", or "3 → 4" for a journey. */
function StopChips({ at, colourOf }: { at: { place?: Stop; to?: Stop } | undefined; colourOf: (day: string) => string }) {
  const stops = [...new Set([at?.place, at?.to].filter((s): s is Stop => !!s))];
  if (!stops.length) return null;
  return (
    <span className="stop-chips" role="img" aria-label={stops.map((s) => `stop ${s.n}${s.home ? " (home)" : ""}`).join(" to ")}>
      {stops.map((s, n) => (
        <Fragment key={s.n}>
          {n > 0 && "→"}
          <span className="stop-chip" style={{ background: colourOf(s.days[0]!) }}>
            {s.home && <Icon name="home" size={12} />}
            {s.n}
          </span>
        </Fragment>
      ))}
    </span>
  );
}

/** Whether the item has a place on the map. */
const located = (i: TripItem) => (i.placeLat != null && i.placeLng != null) || (i.toLat != null && i.toLng != null);

/**
 * One itinerary item. With a map beside the itinerary (`onPick`), choosing an item on the map
 * shows it there and its pencil edits it; otherwise choosing it edits it.
 */
function ItemRow({ item, chips, onEdit, onPick, selected }: { item: TripItem; chips?: ReactNode; onEdit: () => void; onPick?: () => void; selected?: boolean }) {
  const travel = TRAVEL_KINDS.includes(item.kind);
  const endsLater = item.endLocal && item.startLocal && item.endLocal.slice(0, 10) !== item.startLocal.slice(0, 10);
  const pick = onPick && located(item) ? onPick : null;
  return (
    <li className={`trip-item row ${item.status}${selected ? " is-selected" : ""}`} data-item={item.id}>
      <ItemWhen item={item} />
      <button type="button" className="ghost grow trip-item-body" onClick={pick ?? onEdit} aria-pressed={pick ? !!selected : undefined} title={pick ? "Show on the map" : undefined}>
        <span className="row trip-item-head">
          {chips}
          <span className="trip-kind small">{kindLabel(item.kind)}</span>
        </span>
        <strong>{item.title}</strong>
        {(item.place || item.toPlace) && (
          <span className="muted small">{travel && item.toPlace ? `${item.place ?? "?"} → ${item.toPlace}` : (item.place ?? item.toPlace)}</span>
        )}
        {endsLater && (
          <span className="muted small">
            {item.kind === "stay" ? "Check out" : "Until"} {fmtDay(item.endLocal!.slice(0, 10))} {timeOf(item.endLocal) !== "00:00" ? timeOf(item.endLocal) : ""}
            {item.endTz && item.endTz !== item.startTz ? ` ${zoneName(item.endTz)} time` : ""}
          </span>
        )}
        {!endsLater && item.endTz && item.startTz && item.endTz !== item.startTz && <span className="muted small">Lands {timeOf(item.endLocal)} {zoneName(item.endTz)} time</span>}
        <span className="small trip-item-meta">
          {item.status === "booked" && <span className="tag good">Booked</span>}
          {item.status === "idea" && <span className="tag">Idea</span>}
          {item.bookingRef && <span className="muted">Ref {item.bookingRef}</span>}
          {item.provider && <span className="muted">{item.provider}</span>}
          {item.cost != null && <span className="muted">{new Intl.NumberFormat("en-GB", { style: "currency", currency: item.currency || "GBP" }).format(item.cost)}</span>}
        </span>
        {item.notes && <span className="muted small">{item.notes}</span>}
        {routeSummary(item) && <span className="muted small">{routeSummary(item)}</span>}
        {(item.placeGeo === "missing" || item.toGeo === "missing") && <span className="small overdue">Not found on the map</span>}
      </button>
      {pick && (
        <button type="button" className="ghost small trip-item-edit" aria-label={`Edit ${item.title}`} title="Edit" onClick={onEdit}>
          <Icon name="edit" size={16} />
        </button>
      )}
    </li>
  );
}

const MAP_SHOWN_KEY = "cc.itineraryMap";

function Itinerary({ api, view, run }: { api: Api; view: TripView; run: Run }) {
  const [editing, setEditing] = useState<TripItem | "new" | null>(null);
  const [newDay, setNewDay] = useState<string | undefined>(undefined);
  const [selected, setSelected] = useState<string | null>(null);
  const [mapShown, setMapShown] = useState(() => {
    try {
      return localStorage.getItem(MAP_SHOWN_KEY) !== "hidden";
    } catch {
      return true;
    }
  });
  const showMap = (on: boolean) => {
    setMapShown(on);
    try {
      localStorage.setItem(MAP_SHOWN_KEY, on ? "shown" : "hidden");
    } catch {
      /* not remembered: fine */
    }
  };
  const { days, undated } = view.itinerary;
  const stops = useMemo(() => tripStops(tripPoints(view.items, view.home)), [view]);
  const stopsOfItem = useMemo(() => itemStops(stops), [stops]);
  // As on the map: a colour a day.
  const colourOf = (day: string) => dayColour(days.findIndex((d) => d.day === day));
  const hasMap = view.maps.on && view.items.some(located);
  const withMap = hasMap && mapShown;
  const add = (day?: string) => {
    setNewDay(day);
    setEditing("new");
  };
  // Picked on the map: bring its row into view.
  const pickOnMap = (id: string | null) => {
    setSelected(id);
    if (id) document.querySelector(`.itinerary li[data-item="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };
  const row = (i: TripItem) => (
    <ItemRow key={i.id} item={i} chips={<StopChips at={stopsOfItem.get(i.id)} colourOf={colourOf} />} onEdit={() => setEditing(i)} onPick={withMap ? () => setSelected((s) => (s === i.id ? null : i.id)) : undefined} selected={withMap && selected === i.id} />
  );
  return (
    <div className={`itinerary${withMap ? " with-map" : ""}`} data-help-pane="travel.itinerary">
      <div className="row between wrap">
        <span className="muted small">Times are local to where each thing happens.</span>
        <span className="row">
          {hasMap && (
            <button className="ghost small" aria-pressed={mapShown} onClick={() => showMap(!mapShown)}>
              <Icon name="globe" size={16} /> {mapShown ? "Hide map" : "Show map"}
            </button>
          )}
          <button className="primary" onClick={() => add(view.trip.startDate ?? undefined)}>
            <Icon name="plus" /> Add
          </button>
        </span>
      </div>
      {withMap && (
        <div className="itinerary-map">
          <Suspense fallback={<div className="trip-map-canvas" />}>
            <TripMap api={api} view={view} run={run} compact selected={selected} onSelect={pickOnMap} />
          </Suspense>
        </div>
      )}
      {!days.length && !undated.length && <Empty icon="plane">Nothing on the itinerary yet. Add flights, stays and plans, or set the trip's dates to see its days.</Empty>}
      {days.map((d, n) => (
        <section key={d.day} className="card trip-day">
          <div className="row between">
            <h3>
              {fmtDay(d.day, { weekday: "long", day: "numeric", month: "long" })}
              {view.trip.startDate && <span className="muted small"> · Day {daysBetween(view.trip.startDate, d.day) + 1}</span>}
              {stopsOn(stops, d.day).length > 0 && <span className="muted small"> · {stopsText(stopsOn(stops, d.day).map((s) => s.n))}</span>}
            </h3>
            <button className="ghost small" aria-label={`Add to ${fmtDay(d.day)}`} onClick={() => add(d.day)}>
              <Icon name="plus" />
            </button>
          </div>
          {d.staying && (
            <p className="muted small trip-staying">
              Staying at <a onClick={() => setEditing(d.staying)}>{d.staying.title}</a>
            </p>
          )}
          {d.items.length > 0 ? (
            <ul className="list">
              {d.items.map(row)}
            </ul>
          ) : (
            !d.staying && <p className="muted small">{n === 0 || n === days.length - 1 ? "Travel day: nothing added yet." : "Free day."}</p>
          )}
        </section>
      ))}
      {undated.length > 0 && (
        <section className="card trip-day">
          <h3>No date yet</h3>
          <ul className="list">
            {undated.map(row)}
          </ul>
        </section>
      )}
      {editing && (
        <ItemDialog
          item={editing === "new" ? null : editing}
          day={newDay}
          close={() => setEditing(null)}
          save={(input) => run(() => (editing === "new" ? api.addTripItem(view.trip.id, input as TripItemInput & { kind: TripItemKind; title: string }) : api.updateTripItem(editing.id, input)))}
          remove={editing === "new" ? undefined : () => run(() => api.deleteTripItem(editing.id))}
          toJob={
            editing === "new"
              ? undefined
              : () =>
                  run(async () => {
                    // Due the day it was on.
                    const due = editing.startLocal?.slice(0, 10) ?? editing.day ?? null;
                    await api.addTripJob(view.trip.id, editing.title, due);
                    await api.deleteTripItem(editing.id);
                  })
          }
        />
      )}
    </div>
  );
}

function ItemDialog({
  item,
  day,
  close,
  save,
  remove,
  toJob,
}: {
  item: TripItem | null;
  day?: string;
  close: () => void;
  save: (i: TripItemInput) => Promise<void>;
  remove?: () => Promise<void>;
  /** It is something to do, not something that happens: make it one of the trip's jobs instead. */
  toJob?: () => Promise<void>;
}) {
  const [f, setF] = useState({
    kind: item?.kind ?? ("activity" as TripItemKind),
    title: item?.title ?? "",
    startDay: item?.startLocal?.slice(0, 10) ?? item?.day ?? day ?? "",
    startTime: item?.startLocal?.slice(11, 16) ?? "",
    startTz: item?.startTz ?? HOME_TZ,
    endDay: item?.endLocal?.slice(0, 10) ?? "",
    endTime: item?.endLocal && item.endLocal.slice(11, 16) !== "00:00" ? item.endLocal.slice(11, 16) : "",
    endTz: item?.endTz ?? item?.startTz ?? HOME_TZ,
    place: item?.place ?? "",
    toPlace: item?.toPlace ?? "",
    bookingRef: item?.bookingRef ?? "",
    provider: item?.provider ?? "",
    cost: item?.cost != null ? String(item.cost) : "",
    currency: item?.currency ?? "GBP",
    status: item?.status ?? ("planned" as TripItem["status"]),
    notes: item?.notes ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const travel = TRAVEL_KINDS.includes(f.kind);
  const stay = f.kind === "stay";
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    const start = f.startDay ? (f.startTime ? `${f.startDay}T${f.startTime}` : f.startDay) : null;
    const endDay = f.endDay || (f.endTime ? f.startDay : "");
    const end = endDay ? (f.endTime ? `${endDay}T${f.endTime}` : endDay) : null;
    try {
      await save({
        kind: f.kind,
        title: f.title.trim(),
        start,
        startTz: f.startTime ? f.startTz.trim() || HOME_TZ : null,
        end,
        endTz: end ? (travel ? f.endTz : f.startTz).trim() || HOME_TZ : null,
        place: f.place.trim() || null,
        toPlace: travel ? f.toPlace.trim() || null : null,
        bookingRef: f.bookingRef.trim() || null,
        provider: f.provider.trim() || null,
        cost: f.cost.trim() ? Number(f.cost) : null,
        currency: f.cost.trim() ? f.currency.trim().toUpperCase() || null : null,
        status: f.status,
        notes: f.notes,
      });
      close();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const zone = (k: "startTz" | "endTz", label: string) => (
    <label className="field grow">
      <span>{label}</span>
      <input list="trip-zones" value={f[k]} onChange={set(k)} placeholder={HOME_TZ} />
    </label>
  );
  return (
    <Dialog
      title={item ? "Edit" : "Add to the itinerary"}
      onClose={close}
      footer={
        <div className="row between grow">
          {remove ? (
            <span className="row">
              <button
                type="button"
                className="ghost danger"
                disabled={busy}
                onClick={() => confirm(`Remove ${item!.title}?`) && void remove().then(close)}
              >
                Remove
              </button>
              {toJob && (
                <button type="button" className="ghost" disabled={busy} title="It's something to do before or on the trip, not part of the itinerary" onClick={() => void toJob().then(close)}>
                  <Icon name="check" size={16} /> Move to jobs
                </button>
              )}
            </span>
          ) : (
            <span />
          )}
          <span className="row">
            <button type="button" className="ghost" onClick={close}>
              Cancel
            </button>
            <button type="submit" form="trip-item-form" className="primary" disabled={busy || !f.title.trim()}>
              {busy ? "Saving…" : "Save"}
            </button>
          </span>
        </div>
      }
    >
      <form id="trip-item-form" className="travel-form" onSubmit={submit}>
        <datalist id="trip-zones">
          {ZONES.map((z) => (
            <option key={z} value={z} />
          ))}
        </datalist>
        <div className="row wrap">
          <label className="field">
            <span>What</span>
            <select value={f.kind} onChange={set("kind")}>
              {KINDS.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field grow">
            <span>Title</span>
            <input value={f.title} onChange={set("title")} maxLength={200} required placeholder={travel ? "TP1331 Bristol to Lisbon" : stay ? "Hotel Avenida" : "Day trip to Sintra"} />
          </label>
        </div>
        <div className="row wrap">
          <label className="field grow">
            <span>{travel ? "Leaves" : stay ? "Check in" : "Day"}</span>
            <input type="date" value={f.startDay} onChange={set("startDay")} />
          </label>
          <label className="field">
            <span>Time</span>
            <input type="time" value={f.startTime} onChange={set("startTime")} />
          </label>
          {f.startTime && zone("startTz", travel ? "Time zone there" : "Time zone")}
        </div>
        <div className="row wrap">
          <label className="field grow">
            <span>{travel ? "Arrives" : stay ? "Check out" : "Ends"}</span>
            <input type="date" value={f.endDay} min={f.startDay || undefined} onChange={set("endDay")} />
          </label>
          <label className="field">
            <span>Time</span>
            <input type="time" value={f.endTime} onChange={set("endTime")} />
          </label>
          {travel && (f.endTime || f.endDay) && zone("endTz", "Time zone there")}
        </div>
        <div className="row wrap">
          <label className="field grow">
            <span>{travel ? "From" : "Where"}</span>
            <input value={f.place} onChange={set("place")} maxLength={300} placeholder={travel ? "Bristol Airport" : "Address or place"} />
          </label>
          {travel && (
            <label className="field grow">
              <span>To</span>
              <input value={f.toPlace} onChange={set("toPlace")} maxLength={300} placeholder="Lisbon Airport" />
            </label>
          )}
        </div>
        <div className="row wrap">
          <label className="field">
            <span>Status</span>
            <select value={f.status} onChange={set("status")}>
              <option value="idea">Idea</option>
              <option value="planned">Planned</option>
              <option value="booked">Booked</option>
            </select>
          </label>
          <label className="field grow">
            <span>Booking ref</span>
            <input value={f.bookingRef} onChange={set("bookingRef")} maxLength={100} />
          </label>
          <label className="field grow">
            <span>With</span>
            <input value={f.provider} onChange={set("provider")} maxLength={100} placeholder="TAP, Booking.com…" />
          </label>
        </div>
        <div className="row wrap">
          <label className="field grow">
            <span>Cost</span>
            <input type="number" inputMode="decimal" step="0.01" min="0" value={f.cost} onChange={set("cost")} />
          </label>
          <label className="field">
            <span>Currency</span>
            <input value={f.currency} onChange={set("currency")} maxLength={3} size={4} />
          </label>
        </div>
        <label className="field">
          <span>Notes</span>
          <textarea value={f.notes} onChange={set("notes")} rows={2} maxLength={5000} />
        </label>
        {err && <p className="error">{err}</p>}
      </form>
    </Dialog>
  );
}

// --- Packing ---

/** What the Packing tab shows: everything, one person's list, or what's shared. */
type PackingFor = { all: true } | { who: string | null };

/** Why something came off a list, as buttons (with "Too many" and "Other", which ask for more). */
const REMOVE_REASONS: { value: Exclude<RemoveReason, "other">; label: string }[] = [
  { value: "this_trip", label: "Not this trip" },
  { value: "never", label: "Never pack it" },
];
const isRemoved = (i: PackingItem): i is RemovedItem => "removedAt" in i;
const saidWhy = (i: RemovedItem) =>
  i.reason === "other" ? `“${i.words}”` : (REMOVE_REASONS.find((x) => x.value === i.reason)?.label ?? "");

/** The sections of some packing items: what has none first, then by name. */
const sectionsOf = (items: PackingItem[]) => [...new Set(items.map((i) => i.section))].sort((a, b) => a.localeCompare(b));

function Packing({ api, view, templates, run }: { api: Api; view: TripView; templates: ListTemplate[]; run: Run }) {
  const [hidePacked, setHidePacked] = useState(false);
  const [saving, setSaving] = useState<PackingItem | null>(null);
  const [show, setShow] = useState<PackingFor>({ all: true });
  const items = view.packing;
  const packed = items.filter((i) => i.packed).length;
  // What was just taken off stays in its place for a moment, to undo it or say why.
  const [justRemoved, setJustRemoved] = useState<string | null>(null);
  const [rules, setRules] = useState<string | null>(null);
  const [lowered, setLowered] = useState<{ id: string; was: number } | null>(null);
  const removed = view.packingRemoved ?? [];
  const asking = removed.find((i) => i.id === justRemoved);
  const rowsOf = (list: PackingItem[], fits: (i: PackingItem) => boolean): PackingItem[] => {
    if (!asking || !fits(asking)) return list;
    const at = list.findIndex((i) => i.position > asking.position);
    return at < 0 ? [...list, asking] : [...list.slice(0, at), asking, ...list.slice(at)];
  };
  const takeOff = (i: PackingItem) =>
    run(async () => {
      await api.deletePacking(i.id);
      setRules(null);
      setLowered(null);
      setJustRemoved(i.id);
    });
  // Everyone with something to pack has their own list, in the trip's order; what's shared goes by section after them.
  const owners = new Set([...items, ...(asking ? [asking] : [])].map((i) => i.traveller).filter((t): t is string => !!t));
  const people = [...view.trip.travellers.filter((t) => owners.has(t)), ...[...owners].filter((t) => !view.trip.travellers.includes(t))];
  const shared = rowsOf(
    items.filter((i) => !i.traveller),
    (i) => !i.traveller,
  );
  const lists: { who: string | null; name: string; items: PackingItem[] }[] = [
    ...people.map((who) => ({ who, name: who, items: rowsOf(items.filter((i) => i.traveller === who), (i) => i.traveller === who) })),
    ...(shared.length ? [{ who: null, name: "Shared", items: shared }] : []),
  ];
  // Whoever was picked may have nothing left on the list.
  const picked = "all" in show ? undefined : lists.find((l) => l.who === show.who);
  const shown = picked ? [picked] : lists;
  const visible = (list: PackingItem[]) => (hidePacked ? list.filter((i) => !i.packed || isRemoved(i)) : list);
  const packingTemplates = templates.filter((t) => t.kind === "packing");
  const rows = (list: PackingItem[]) => (
    <ul className="list">
      {list.map((i) => isRemoved(i) ? (
        <RemovedRow
          key={i.id}
          item={i}
          rules={rules}
          undo={() => run(() => api.restorePacking(i.id))}
          explain={(reason, words) => run(async () => setRules((await api.explainPackingRemoval(i.id, reason, words)).rules))}
          fewer={(qty) =>
            run(async () => {
              setRules((await api.fewerPacking(i.id, qty)).rules);
              setLowered({ id: i.id, was: i.qty! });
            })
          }
        />
      ) : (
        <li key={i.id} className="row">
          <div className="grow">
            <label className="row">
              <input type="checkbox" checked={i.packed} onChange={() => void run(() => api.updatePacking(i.id, { packed: !i.packed }))} />
              <span className={i.packed ? "muted packed" : ""}>
                {i.text}
                {i.qty ? <span className="muted"> ×{i.qty}</span> : null}
              </span>
            </label>
            {lowered?.id === i.id && (
              <p className="muted small packing-lowered" role="status">
                Was {lowered.was}. <RulesLink rules={rules} who={i.traveller} />
              </p>
            )}
          </div>
          <ItemNote of={i.text} note={i.note} />
          {!i.templateId && packingTemplates.length > 0 && (
            <a className="small" title="Add to a template for next time" onClick={() => setSaving(i)}>
              Keep
            </a>
          )}
          <button className="ghost icon-btn" aria-label={`Remove ${i.text}${i.traveller ? ` (${i.traveller})` : ""}`} onClick={() => void takeOff(i)}>
            <Icon name="x" />
          </button>
        </li>
      ))}
    </ul>
  );
  return (
    <div className="packing" data-help-pane="travel.packing">
      <GeneratePacking api={api} tripId={view.trip.id} started={items.length > 0} run={run} />
      <TemplatePicker
        folded={items.length > 0}
        templates={packingTemplates}
        empty={
          <>
            No packing templates yet. <a href="#/travel/templates">Make one</a> (Beach, Ski, Weekend…) to fill this list in one go.
          </>
        }
        apply={(ids) => run(() => api.applyTemplates(view.trip.id, ids))}
        hint="Sized for the trip's nights, travellers and tags. Applying again only adds what's missing, not what you took off."
      />
      {items.length > 0 && (
        <div className="card">
          <div className="row between">
            <strong>
              Packed {packed} of {items.length}
            </strong>
            <span className="row small">
              <label className="row">
                <input type="checkbox" checked={hidePacked} onChange={(e) => setHidePacked(e.target.checked)} /> Hide packed
              </label>
              {packed > 0 && <a onClick={() => confirm("Untick everything, to pack for the way home?") && void run(() => api.resetPacking(view.trip.id))}>Untick all</a>}
            </span>
          </div>
          <div className="meter" aria-hidden="true">
            <span style={{ width: `${Math.round((packed / items.length) * 100)}%` }} />
          </div>
        </div>
      )}
      {people.length > 0 && lists.length > 1 && (
        <div className="chips packing-people" role="group" aria-label="Whose list">
          <button type="button" className={picked ? "chip" : "chip on"} aria-pressed={!picked} onClick={() => setShow({ all: true })}>
            Everyone
          </button>
          {lists.map((l) => (
            <button key={l.name} type="button" className={picked === l ? "chip on" : "chip"} aria-pressed={picked === l} onClick={() => setShow({ who: l.who })}>
              {l.name}
              <span className="muted">
                {countOf(l.items).join("/")}
              </span>
            </button>
          ))}
        </div>
      )}
      {shown.map((l) => {
        const theirs = visible(l.items);
        if (!theirs.length) return null;
        if (l.who === null)
          return [...sectionsOf(theirs)]
            .sort((a, b) => Number(!a) - Number(!b))
            .map((s) => (
              <section key={`shared|${s}`} className="card todo-list packing-section">
                <PackingHead name={s || "Other"} items={l.items.filter((i) => i.section === s)} />
                {rows(theirs.filter((i) => i.section === s))}
              </section>
            ));
        return (
          <section key={l.who} className="card todo-list packing-section" aria-label={`${l.who}'s packing list`}>
            <PackingHead name={l.who} items={l.items} />
            {sectionsOf(theirs).map((s) => (
              <div key={s}>
                {s && <h4>{s}</h4>}
                {rows(theirs.filter((i) => i.section === s))}
              </div>
            ))}
          </section>
        );
      })}
      <TakenOff items={removed.filter((i) => i.id !== justRemoved && (!picked || (i.traveller ?? null) === picked.who))} putBack={(id) => run(() => api.restorePacking(id))} />
      <AddPacking
        key={picked?.name ?? ""}
        add={(text, section, traveller) => run(() => api.addPacking(view.trip.id, { text, section, traveller }))}
        sections={sectionsOf(items).filter(Boolean)}
        people={[...new Set([...view.trip.travellers, ...people])]}
        who={picked?.who ?? null}
      />
      {saving && (
        <Dialog title={`Keep “${saving.text}” for next time`} onClose={() => setSaving(null)}>
          <p className="muted small">Add it to a packing template, so future trips get it too.</p>
          <ul className="list">
            {packingTemplates.map((t) => (
              <li key={t.id} className="row between">
                <span>{t.name}</span>
                <button
                  className="ghost"
                  onClick={() =>
                    void run(async () => {
                      await api.packingToTemplate(saving.id, t.id);
                      setSaving(null);
                    })
                  }
                >
                  Add
                </button>
              </li>
            ))}
          </ul>
        </Dialog>
      )}
    </div>
  );
}

/** Whose list, or which shared section, and how far through it they are. */
function PackingHead({ name, items }: { name: string; items: PackingItem[] }) {
  return (
    <div className="row between">
      <h3>{name}</h3>
      <span className="muted small">{countOf(items).join(" of ")}</span>
    </div>
  );
}

/** How many are packed, of how many: what was just taken off isn't counted. */
function countOf(items: PackingItem[]): [number, number] {
  const on = items.filter((i) => !isRemoved(i));
  return [on.filter((i) => i.packed).length, on.length];
}

/** Where what was said about an item went. */
function RulesLink({ rules, who }: { rules: string | null; who: string | null }) {
  if (!rules) return <>Kept with this trip, for the travel assistant.</>;
  return (
    <>
      Added to <a href={`#/brain/${encodeURIComponent(rules)}`}>{who ? `${who}'s` : "the shared"} packing rules</a>.
    </>
  );
}

type RemovedRowProps = {
  item: RemovedItem;
  rules: string | null;
  undo: () => Promise<void>;
  explain: (reason: RemoveReason, words?: string) => Promise<void>;
  fewer: (qty: number) => Promise<void>;
};

/** Where an item was, just after its cross: undo it, or say why so the next list is better. Saying nothing is fine. */
function RemovedRow({ item: i, rules, undo, explain, fewer }: RemovedRowProps) {
  const [words, setWords] = useState<string | null>(null);
  const [count, setCount] = useState<string | null>(null);
  const most = (i.qty ?? 1) - 1;
  const enough = /^\d+$/.test(count ?? "") && Number(count) >= 1 && Number(count) <= most;
  const box = useRef<HTMLLIElement>(null);
  // The cross that was pressed is gone: carry on from here with the keyboard.
  useEffect(() => box.current?.focus({ preventScroll: true }), []);
  return (
    <li ref={box} tabIndex={-1} className="packing-removed" aria-label={`Took ${i.text} off the list`}>
      <div className="row between">
        <span className="muted">
          Took off <strong>{i.text}</strong>
        </span>
        <button type="button" className="small" onClick={() => void undo()}>
          Undo
        </button>
      </div>
      {i.reason ? (
        <p className="muted small" role="status">
          {saidWhy(i)}.{" "}
          {i.reason === "this_trip" ? "It stays off this list." : <RulesLink rules={rules} who={i.traveller} />}
        </p>
      ) : count !== null ? (
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            if (enough) void fewer(Number(count));
          }}
        >
          <label className="row grow">
            <span>How many instead of {i.qty}?</span>
            <input type="number" inputMode="numeric" min={1} max={most} className="packing-count" autoFocus value={count} onChange={(e) => setCount(e.target.value)} />
          </label>
          <button type="submit" disabled={!enough}>
            Save
          </button>
        </form>
      ) : words === null ? (
        <div className="chips" role="group" aria-label={`Why take ${i.text} off?`}>
          {REMOVE_REASONS.map((x) => (
            <button key={x.value} type="button" className="chip" onClick={() => void explain(x.value)}>
              {x.label}
            </button>
          ))}
          {most > 0 && (
            <button type="button" className="chip" onClick={() => setCount("")}>
              Too many
            </button>
          )}
          <button type="button" className="chip" onClick={() => setWords("")}>
            Other…
          </button>
        </div>
      ) : (
        <form
          className="row"
          onSubmit={(e) => {
            e.preventDefault();
            if (words.trim()) void explain("other", words.trim());
          }}
        >
          <input className="grow" autoFocus value={words} onChange={(e) => setWords(e.target.value)} maxLength={300} placeholder="There's one at Mum's" aria-label={`Why take ${i.text} off?`} />
          <button type="submit" disabled={!words.trim()}>
            Save
          </button>
        </form>
      )}
    </li>
  );
}

/** What was taken off a list, folded away: any of it can go back on. */
function TakenOff({ items, putBack }: { items: RemovedItem[]; putBack: (id: string) => Promise<void> }) {
  if (!items.length) return null;
  return (
    <details className="card todo-list template-fold packing-off">
      <summary className="small">Taken off ({items.length})</summary>
      <ul className="list">
        {items.map((i) => (
          <li key={i.id} className="row">
            <span className="grow">
              {i.text}
              {i.qty ? <span className="muted"> ×{i.qty}</span> : null} {i.traveller && <span className="tag">{i.traveller}</span>}
              {i.reason && <span className="muted small packing-why">{saidWhy(i)}</span>}
            </span>
            <button type="button" className="small" aria-label={`Put ${i.text}${i.traveller ? ` (${i.traveller})` : ""} back`} onClick={() => void putBack(i.id)}>
              Put back
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** What past trips taught about an item ("Dublin 2026: didn't pack enough"): point at it, tab to it or tap it. */
function ItemNote({ of, note }: { of: string; note?: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const id = useId();
  // Opened by a tap or a click: a press anywhere else, or Escape, puts it away.
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", away);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", away);
    };
  }, [open]);
  const lines = (note ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return null;
  return (
    <span ref={box} className={open ? "item-note is-open" : "item-note"}>
      <button type="button" className="ghost icon-btn" aria-label={`${of}: from past trips`} aria-describedby={id} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name="history" size={16} />
      </button>
      <span role="tooltip" id={id} className="item-note-pop small">
        {lines.map((l, n) => (
          <span key={n}>{l}</span>
        ))}
      </span>
    </span>
  );
}

const PACKING_ASK =
  "Generate the packing list for this trip. Base it on where we're going, the usual weather then, who's going and their packing rules, the itinerary, my templates and past trips. One actual thing to a line, with how many to take worked out, and what past trips taught us in the notes.";
/** What Dave sees he has asked for, in the trip's chat: a list already begun is added to, never swept away. */
const packingAsk = (started: boolean) =>
  `${PACKING_ASK} ${started ? "There are things on it already: leave them there, give anything grouped on one line a line each, put right any numbers, comments and whose things are, add only what's missing and not what I took off, and tell me about anything that looks doubled up or doesn't suit the trip." : "Tell me in a line or two what you based it on."}`;

/** Asks the travel agent, in the trip's own chat, to write the packing list; it fills in here as the agent works. */
function GeneratePacking({ api, tripId, started, run }: { api: Api; tripId: string; started: boolean; run: Run }) {
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const generate = async () => {
    setBusy(true);
    setSent(false);
    await run(async () => {
      await api.tripChat(tripId, packingAsk(started));
      setSent(true);
    });
    setBusy(false);
  };
  return (
    <div className="card row between wrap packing-generate">
      <span className="muted small grow" role="status">
        {sent
          ? "Sent to the trip chat. The list fills in here as the assistant works."
          : started
            ? "The travel assistant adds what's missing for this trip. What's on the list stays."
            : "The travel assistant writes the list from the trip: where, when, who's going, your plans and your templates."}
      </span>
      <button type="button" className={started ? "" : "primary"} disabled={busy} onClick={() => void generate()}>
        <Icon name="spark" /> Generate packing list
      </button>
    </div>
  );
}

function AddPacking({ add, sections, people, who }: { add: (text: string, section: string, traveller: string | null) => Promise<void>; sections: string[]; people: string[]; who: string | null }) {
  const [text, setText] = useState("");
  const [traveller, setTraveller] = useState(who ?? "");
  const [section, setSection] = useState("");
  return (
    <form
      className="card row wrap travel-add"
      onSubmit={(e) => {
        e.preventDefault();
        if (!text.trim()) return;
        void add(text.trim(), section.trim(), traveller || null).then(() => setText(""));
      }}
    >
      <input className="grow" value={text} onChange={(e) => setText(e.target.value)} placeholder="Add something to pack" aria-label="Add something to pack" maxLength={200} />
      <input list="packing-sections" value={section} onChange={(e) => setSection(e.target.value)} placeholder="Section" aria-label="Section" maxLength={60} size={10} />
      <datalist id="packing-sections">
        {sections.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
      {people.length > 0 && (
        <select value={traveller} onChange={(e) => setTraveller(e.target.value)} aria-label="Whose it is">
          <option value="">Shared</option>
          {people.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      )}
      <button type="submit" disabled={!text.trim()}>
        Add
      </button>
    </form>
  );
}

/** Templates to apply; folded away under "Add from a template" once the list has something in it. */
function TemplatePicker({
  templates,
  apply,
  empty,
  hint,
  folded,
  bare,
}: {
  templates: ListTemplate[];
  apply: (ids: string[]) => Promise<void>;
  empty: ReactNode;
  hint: string;
  folded?: boolean;
  /** Inside the fold: no card of its own. */
  bare?: boolean;
}) {
  const [chosen, setChosen] = useState<string[]>([]);
  if (!templates.length) return folded ? null : <p className="muted small">{empty}</p>;
  if (folded)
    return (
      <details className="card template-fold">
        <summary className="small">Add from a template</summary>
        <TemplatePicker templates={templates} apply={apply} empty={empty} hint={hint} bare />
      </details>
    );
  return (
    <form
      className={bare ? "template-picker" : "card template-picker"}
      onSubmit={(e) => {
        e.preventDefault();
        if (chosen.length) void apply(chosen).then(() => setChosen([]));
      }}
    >
      <div className="chips" role="group" aria-label="Templates">
        {templates.map((t) => (
          <label key={t.id} className={`chip ${chosen.includes(t.id) ? "on" : ""}`}>
            <input type="checkbox" checked={chosen.includes(t.id)} onChange={() => setChosen(chosen.includes(t.id) ? chosen.filter((x) => x !== t.id) : [...chosen, t.id])} />
            {t.name}
          </label>
        ))}
      </div>
      <div className="row between">
        <span className="muted small">{hint}</span>
        <button type="submit" disabled={!chosen.length}>
          Apply
        </button>
      </div>
    </form>
  );
}

// --- Jobs ---

function Jobs({ api, view, templates, run }: { api: Api; view: TripView; templates: ListTemplate[]; run: Run }) {
  const [text, setText] = useState("");
  const [due, setDue] = useState("");
  const tasks = templates.filter((t) => t.kind === "tasks");
  return (
    <div className="jobs" data-help-pane="travel.jobs">
      <TemplatePicker
        folded={view.jobs.length > 0}
        templates={tasks}
        empty={
          <>
            No task templates yet. <a href="#/travel/templates">Make one</a> ("Before going abroad": order currency, book parking…) with how many days before leaving each is due.
          </>
        }
        apply={(ids) => run(() => api.applyTemplates(view.trip.id, ids))}
        hint="Due dates count back from the day you leave."
      />
      <section className="card todo-list">
        <p className="muted small">
          Jobs are on your to-do list under {view.jobs[0]?.listName ?? `Trips / ${view.trip.title}`}, so they show on Today and can have reminders.
        </p>
        {view.jobs.length > 0 && (
          <ul className="list">
            {view.jobs.map((j) => (
              <li key={j.id} className="row">
                <label className="row grow">
                  <input type="checkbox" checked={j.done} onChange={() => void run(() => api.setItemDone(j.id, !j.done))} />
                  <span className={j.done ? "muted packed" : ""}>
                    <LinkedText text={j.text} />
                    {j.dueDate && <span className={`muted small ${!j.done && j.dueDate < todayUk() ? "overdue" : ""}`}> · by {fmtDay(j.dueDate)}</span>}
                    {!j.done && <LinkCards api={api} text={j.text} />}
                  </span>
                </label>
                <button className="ghost icon-btn" aria-label={`Delete ${j.text}`} onClick={() => void run(() => api.deleteItem(j.id))}>
                  <Icon name="x" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <form
          className="row wrap travel-add"
          onSubmit={(e) => {
            e.preventDefault();
            if (!text.trim()) return;
            void run(() => api.addTripJob(view.trip.id, text.trim(), due || null)).then(() => {
              setText("");
              setDue("");
            });
          }}
        >
          <input className="grow" value={text} onChange={(e) => setText(e.target.value)} placeholder="Add a job: book airport parking" aria-label="Add a job" maxLength={500} />
          <input type="date" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Due" />
          <button type="submit" disabled={!text.trim()}>
            Add
          </button>
        </form>
      </section>
    </div>
  );
}

// --- Templates ---

function Templates({ api, feed }: { api: Api; feed: LiveFeed }) {
  const { data, error, reload } = useLoad(() => api.templates(), feed, (m) => m.type === "task.updated" && m.task.status !== "running", []);
  const [run, err] = useRun(reload);
  // Who an item can be for: everyone who has been, or is going, on a trip.
  const { data: trips } = useLoad(() => api.trips(true), feed, () => false, []);
  const people = [...new Set([...(trips ?? []).flatMap((t) => t.travellers), ...(data ?? []).flatMap((t) => t.items.flatMap((i) => i.traveller ?? []))])].sort((a, b) => a.localeCompare(b));
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"packing" | "tasks">("packing");
  return (
    <section className="travel-page">
      <a className="small back-link" href="#/travel">
        <Icon name="back" /> All trips
      </a>
      <PageHead title="Templates" sub="Re-usable lists. Packing templates fill a trip's packing list; task templates add its jobs before leaving." />
      {(error || err) && <ErrorBanner>{(error ?? err)!}</ErrorBanner>}
      <form
        className="card row wrap travel-add"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) void run(() => api.createTemplate(name.trim(), kind)).then(() => setName(""));
        }}
      >
        <input className="grow" value={name} onChange={(e) => setName(e.target.value)} placeholder="New template: Beach, Ski, Weekend city…" aria-label="New template name" maxLength={60} />
        <select value={kind} onChange={(e) => setKind(e.target.value as "packing" | "tasks")} aria-label="Kind">
          <option value="packing">Packing</option>
          <option value="tasks">Tasks</option>
        </select>
        <button type="submit" className="primary" disabled={!name.trim()}>
          Create
        </button>
      </form>
      {!data && !error && <Skeleton />}
      {data && !data.length && <Empty icon="plane">No templates yet. Start with the things you always pack, then one per kind of trip.</Empty>}
      {data?.map((t) => <TemplateCard key={t.id} api={api} template={t} people={people} run={run} />)}
    </section>
  );
}

function rulesOf(i: TemplateItem): string[] {
  return [
    i.perPerson ? "each person" : null,
    i.perNight != null ? `${i.perNight} a night${i.maxQty ? `, max ${i.maxQty}` : ""}` : null,
    i.tags.length ? `only ${i.tags.join(" / ")}` : null,
    i.daysBefore != null ? (i.daysBefore === 0 ? "on the day" : `${i.daysBefore} day${i.daysBefore === 1 ? "" : "s"} before`) : null,
  ].filter((x): x is string => !!x);
}

function TemplateCard({ api, template: t, people, run }: { api: Api; template: ListTemplate; people: string[]; run: Run }) {
  const [editing, setEditing] = useState<TemplateItem | "new" | null>(null);
  const sections = [...new Set(t.items.map((i) => i.section))];
  const rename = () => {
    const next = prompt("Rename template", t.name);
    if (next?.trim() && next.trim() !== t.name) void run(() => api.renameTemplate(t.id, next.trim()));
  };
  return (
    <details className="card todo-list template-card">
      <summary className="row between">
        <strong>{t.name}</strong>
        <span className="row small">
          <span className="tag">{t.kind === "packing" ? "Packing" : "Tasks"}</span>
          <span className="muted">
            {t.items.length} item{t.items.length === 1 ? "" : "s"}
          </span>
        </span>
      </summary>
      {sections.map((s) => (
        <div key={s} className="template-section">
          {s && <h4>{s}</h4>}
          <ul className="list">
            {t.items
              .filter((i) => i.section === s)
              .map((i) => (
                <li key={i.id} className="row">
                  <button type="button" className="ghost grow template-item" onClick={() => setEditing(i)}>
                    <span>
                      {i.text}
                      {i.traveller && <span className="tag">{i.traveller}</span>}
                    </span>
                    {rulesOf(i).length > 0 && <span className="muted small"> · {rulesOf(i).join(" · ")}</span>}
                  </button>
                  <ItemNote of={i.text} note={i.note} />
                  <button className="ghost icon-btn" aria-label={`Delete ${i.text}`} onClick={() => void run(() => api.deleteTemplateItem(i.id))}>
                    <Icon name="x" />
                  </button>
                </li>
              ))}
          </ul>
        </div>
      ))}
      <div className="row small template-actions">
        <button onClick={() => setEditing("new")}>
          <Icon name="plus" /> Add item
        </button>
        <a onClick={rename}>Rename</a>
        <a className="danger" onClick={() => confirm(`Delete the template ${t.name}? Trips that used it keep their lists.`) && void run(() => api.deleteTemplate(t.id))}>
          Delete
        </a>
      </div>
      {editing && (
        <TemplateItemDialog
          kind={t.kind}
          item={editing === "new" ? null : editing}
          sections={sections.filter(Boolean)}
          people={people}
          close={() => setEditing(null)}
          save={(input) => run(() => (editing === "new" ? api.addTemplateItem(t.id, { ...input, text: input.text! }) : api.updateTemplateItem(editing.id, input)))}
        />
      )}
    </details>
  );
}

function TemplateItemDialog({
  kind,
  item,
  sections,
  people,
  close,
  save,
}: {
  kind: "packing" | "tasks";
  item: TemplateItem | null;
  sections: string[];
  people: string[];
  close: () => void;
  save: (i: Partial<TemplateItem>) => Promise<void>;
}) {
  const [f, setF] = useState({
    text: item?.text ?? "",
    section: item?.section ?? "",
    // Shared, one each, or one person's ("for:Noah").
    whose: item?.perPerson ? "each" : item?.traveller ? `for:${item.traveller}` : "",
    perNight: item?.perNight != null ? String(item.perNight) : "",
    maxQty: item?.maxQty != null ? String(item.maxQty) : "",
    tags: item?.tags.join(", ") ?? "",
    daysBefore: item?.daysBefore != null ? String(item.daysBefore) : "",
    note: item?.note ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await save({
        text: f.text.trim(),
        section: f.section.trim(),
        tags: splitList(f.tags),
        note: f.note.trim(),
        ...(kind === "packing"
          ? { perPerson: f.whose === "each", traveller: f.whose.startsWith("for:") ? f.whose.slice(4) : null, perNight: f.perNight ? Number(f.perNight) : null, maxQty: f.perNight && f.maxQty ? Number(f.maxQty) : null }
          : { daysBefore: f.daysBefore ? Number(f.daysBefore) : null }),
      });
      close();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={item ? "Edit item" : "Add to template"}
      onClose={close}
      footer={
        <>
          <button type="button" className="ghost" onClick={close}>
            Cancel
          </button>
          <button type="submit" form="template-item-form" className="primary" disabled={busy || !f.text.trim()}>
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <form id="template-item-form" className="travel-form" onSubmit={submit}>
        <label className="field">
          <span>{kind === "packing" ? "Item" : "Job"}</span>
          <input value={f.text} onChange={set("text")} maxLength={200} required placeholder={kind === "packing" ? "Swimwear" : "Book airport parking"} />
        </label>
        <label className="field">
          <span>Section</span>
          <input list="template-sections" value={f.section} onChange={set("section")} maxLength={60} placeholder={kind === "packing" ? "Clothes, Toiletries, Tech, Documents…" : "Optional"} />
          <datalist id="template-sections">
            {sections.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        </label>
        {kind === "packing" ? (
          <>
            <label className="field">
              <span>Whose</span>
              <select value={f.whose} onChange={set("whose")}>
                <option value="">Shared by everyone</option>
                <option value="each">One for each person</option>
                {people.map((p) => (
                  <option key={p} value={`for:${p}`}>
                    {p}
                  </option>
                ))}
              </select>
              <span className="muted small">One person's goes on their own list, and only when they're going.</span>
            </label>
            <div className="row wrap">
              <label className="field grow">
                <span>Per night</span>
                <input type="number" inputMode="decimal" min="0.25" step="0.25" value={f.perNight} onChange={set("perNight")} placeholder="e.g. 1 for socks" />
              </label>
              <label className="field grow">
                <span>At most</span>
                <input type="number" inputMode="numeric" min="1" step="1" value={f.maxQty} onChange={set("maxQty")} disabled={!f.perNight} placeholder="7" />
              </label>
            </div>
          </>
        ) : (
          <label className="field">
            <span>Days before leaving</span>
            <input type="number" inputMode="numeric" min="0" max="365" step="1" value={f.daysBefore} onChange={set("daysBefore")} placeholder="21" />
            <span className="muted small">0 is the day itself. Left empty, the job has no due date.</span>
          </label>
        )}
        <label className="field">
          <span>Only for</span>
          <input value={f.tags} onChange={set("tags")} placeholder="beach, skiing" />
          <span className="muted small">Trip tags, comma-separated. Empty: every trip.</span>
        </label>
        {kind === "packing" && (
          <label className="field">
            <span>From past trips</span>
            <textarea value={f.note} onChange={set("note")} rows={2} maxLength={1000} placeholder="Dublin 2026: didn't pack enough" />
            <span className="muted small">One a line. Shown when you point at the item on a trip's list.</span>
          </label>
        )}
        {err && <p className="error">{err}</p>}
      </form>
    </Dialog>
  );
}
