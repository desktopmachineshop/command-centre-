import { createContext, type FormEvent, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import type { Api, BusinessList, CalendarEvent, Contact, Reminder, TodayView, TodoItem, TodoSection } from "../api";
import { LinkCards, LinkedText } from "../links";
import { type LiveFeed, useLoad } from "../live";
import { PAUSED_TITLE, usePaused } from "../offline/online";
import { go, useRouteQuery } from "../router";
import { type DragSource, type DropAction, dragHandle } from "../sortable";
import { Dialog, VerticalsContext } from "../ui";

const TZ = "Europe/London";
const time = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
const when = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: TZ, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
const dayTitle = (day: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(`${day}T12:00:00Z`));
const shiftDay = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** A `tel:` link for a number as typed: digits, a leading + kept, a "+44 (0)…" zero dropped (as @cc/pa telHref). */
export const telHref = (phone: string) => {
  const intl = phone.trim().startsWith("+");
  return `tel:${intl ? "+" : ""}${(intl ? phone.replace(/\(0\)/g, "") : phone).replace(/\D/g, "")}`;
};

/**
 * Today: the agenda, then Focus (what is due or overdue that day, reminders included), then each
 * business's list. Everything on the lists can be dragged into place, edited in place, or moved
 * with "Move to…"; the quick-add box asks the assistant.
 */
export function Today({ api, feed }: { api: Api; feed: LiveFeed }) {
  const [day, setDay] = useState<string | undefined>(undefined);
  // Agent runs add reminders and items, so reload when a task finishes.
  const { data, error, reload } = useLoad(() => api.today(day), feed, (m) => m.type === "task.updated" && m.task.status !== "running", [day]);
  const [err, setErr] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    }
    await reload();
  };
  useCloseMenus();

  return (
    <section className="today-page">
      <div className="row between">
        <h2>{data ? dayTitle(data.day) : "Today"}</h2>
        <span className="row">
          {data && (
            <>
              <button aria-label="Previous day" onClick={() => setDay(shiftDay(data.day, -1))}>‹</button>
              {day && <button onClick={() => setDay(undefined)}>Today</button>}
              <button aria-label="Next day" onClick={() => setDay(shiftDay(data.day, 1))}>›</button>
            </>
          )}
        </span>
      </div>
      <QuickAdd api={api} />
      {(error || err) && <p className="error">{error ?? err}</p>}
      {data && (
        <ListsProvider api={api} run={run} view={data}>
          <Agenda view={data} />
          <Focus view={data} />
          <CallPrompt run={run} api={api} />
          <Lists lists={data.lists} />
        </ListsProvider>
      )}
    </section>
  );
}

/** Natural language goes to the assistant in Chat ("remind me…", "add milk to shopping"). */
function QuickAdd({ api }: { api: Api }) {
  const [text, setText] = useState("");
  const [sent, setSent] = useState<{ id: string; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const message = text.trim();
    if (!message) return;
    setError(null);
    try {
      const { task } = await api.chat(message, "personal");
      setSent({ id: task.id, text: message });
      setText("");
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <form className="card quick-add" data-help-pane="today.quick-add" onSubmit={submit}>
      <label className="grow">
        <span className="muted small">Ask the assistant</span>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Remind me to call the garage at 4pm · add milk to shopping" enterKeyHint="send" />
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

function Agenda({ view }: { view: TodayView }) {
  return (
    <section className="card" data-help-pane="today.agenda" aria-labelledby="agenda-h">
      <h3 id="agenda-h">Agenda</h3>
      {!view.calendarConfigured && <p className="muted small">
          No calendar connected. <a href="#/accounts">Connect a Google account</a> in Accounts.
        </p>}
      {view.calendarErrors.map((e) => (
        <p key={e} className="error small">
          {e}
        </p>
      ))}
      {view.calendarConfigured && view.events.length === 0 && <p className="muted">Nothing in the calendar.</p>}
      <ul className="list">
        {view.events.map((e) => (
          <EventRow key={`${e.calendarId}/${e.id}`} event={e} many={new Set(view.events.map((x) => x.calendarId)).size > 1} />
        ))}
      </ul>
    </section>
  );
}

function EventRow({ event: e, many }: { event: CalendarEvent; many: boolean }) {
  return (
    <li className={`item row ${e.response === "declined" ? "muted" : ""}`}>
      <time className="muted small" dateTime={e.start}>
        {e.allDay ? "All day" : `${time(e.start)}–${time(e.end)}`}
      </time>
      <span className="grow">
        {e.url ? (
          <a href={e.url} target="_blank" rel="noreferrer">
            {e.title}
          </a>
        ) : (
          e.title
        )}
        {e.location && <span className="muted small"> · {e.location}</span>}
        {e.response === "declined" && <span className="muted small"> · declined</span>}
      </span>
      {many && <span className="tag">{e.calendarName}</span>}
    </li>
  );
}

// --- Reminder editor ---

const DAYS = [
  ["mon", "Mon"],
  ["tue", "Tue"],
  ["wed", "Wed"],
  ["thu", "Thu"],
  ["fri", "Fri"],
  ["sat", "Sat"],
  ["sun", "Sun"],
] as const;
const RRULE_DAYS: Record<string, string> = { MO: "mon", TU: "tue", WE: "wed", TH: "thu", FR: "fri", SA: "sat", SU: "sun" };

type Repeat = { kind: "none" | "daily" | "weekdays" | "weekly" | "monthly"; days: string[] };

/** The stored RRULE as the editor's choice. */
function repeatOf(rrule: string | null): Repeat {
  const r = rrule ?? "";
  if (/^FREQ=DAILY$/.test(r)) return { kind: "daily", days: [] };
  const weekly = /^FREQ=WEEKLY;BYDAY=([A-Z,]+)$/.exec(r);
  if (weekly) {
    const days = weekly[1]!.split(",").map((d) => RRULE_DAYS[d]!).filter(Boolean);
    return days.join() === "mon,tue,wed,thu,fri" ? { kind: "weekdays", days } : { kind: "weekly", days };
  }
  if (/^FREQ=MONTHLY;BYMONTHDAY=\d+$/.test(r)) return { kind: "monthly", days: [] };
  return { kind: "none", days: [] };
}

/** "weekdays", "every Mon, Thu", "monthly on the 15th", "every day". */
function repeatLabel(rrule: string): string {
  const r = repeatOf(rrule);
  if (r.kind === "daily") return "every day";
  if (r.kind === "weekdays") return "weekdays";
  if (r.kind === "weekly") return `every ${r.days.map((d) => DAYS.find(([k]) => k === d)![1]).join(", ")}`;
  const n = /BYMONTHDAY=(\d+)/.exec(rrule)?.[1];
  return r.kind === "monthly" ? `monthly on day ${n}` : "repeats";
}

/** An instant as the London wall-clock value a datetime-local input takes: YYYY-MM-DDTHH:MM. */
function localInput(iso: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(iso))
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/**
 * Edit (or add) a reminder: what, when (London time) and how it repeats. A reminder
 * is a to-do with a time, so `item` puts a time on a to-do that has none yet.
 */
function ReminderDialog({ api, reminder, item, close, saved }: { api: Api; reminder: Reminder | null; item?: TodoItem; close: () => void; saved: () => void }) {
  const verticals = useContext(VerticalsContext);
  const [vertical, setVertical] = useState("personal");
  const [text, setText] = useState(reminder?.text ?? item?.text ?? "");
  const [due, setDue] = useState(() => localInput(reminder?.dueAt ?? new Date(Date.now() + 3_600_000).toISOString()));
  const [repeat, setRepeat] = useState<Repeat>(() => repeatOf(reminder?.recurrence ?? null));
  const [phone, setPhone] = useState(reminder?.phone ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const recurrence = (r: Repeat = repeat, day: string = due): string => {
    switch (r.kind) {
      case "none":
        return "none";
      case "weekly":
        return `weekly:${r.days.join(",")}`;
      case "monthly":
        return `monthly:${Number(day.slice(8, 10))}`;
      default:
        return r.kind;
    }
  };
  // What the form opened with, so a save sends only the changes.
  const [initial] = useState(() => ({ due, recurrence: recurrence() }));

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      saved();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    if (repeat.kind === "weekly" && !repeat.days.length) return setError("Pick at least one day.");
    const rec = recurrence();
    if (!reminder && item) {
      return void act(() =>
        api.updateReminder(item.id, { ...(text.trim() !== item.text ? { text: text.trim() } : {}), due, ...(rec !== "none" ? { recurrence: rec } : {}), phone: phone.trim() || null }),
      );
    }
    if (!reminder) return void act(() => api.addReminder({ text: text.trim(), due, recurrence: rec === "none" ? null : rec, phone: phone.trim() || null, vertical }));
    // Send only what changed: a text-only edit keeps the schedule (and any snooze) as it is.
    const change: { text?: string; due?: string; recurrence?: string; phone?: string | null } = {};
    if (text.trim() !== reminder.text) change.text = text.trim();
    if (phone.trim() !== (reminder.phone ?? "")) change.phone = phone.trim() || null;
    if (due !== initial.due) change.due = due;
    if (rec !== initial.recurrence) change.recurrence = rec;
    if (!Object.keys(change).length) return close();
    void act(() => api.updateReminder(reminder.id, change));
  };

  const toggleDay = (d: string) =>
    setRepeat((r) => ({ ...r, days: r.days.includes(d) ? r.days.filter((x) => x !== d) : DAYS.map(([k]) => k).filter((k) => k === d || r.days.includes(k)) }));

  return (
    <Dialog
      title={reminder ? "Edit reminder" : item ? "Remind me" : "New reminder"}
      onClose={close}
      footer={
        <div className="row between">
          {reminder ? (
            <span className="row">
              <button type="button" className="ghost" disabled={busy} title="Keep it on the list, without a time" onClick={() => void act(() => api.cancelReminder(reminder.id))}>
                Remove time
              </button>
              <button
                type="button"
                className="ghost danger"
                disabled={busy}
                onClick={() => confirm(`Delete "${reminder.text}"${reminder.recurrence ? " and all its repeats" : ""}?`) && void act(() => api.deleteItem(reminder.id))}
              >
                Delete
              </button>
            </span>
          ) : (
            <span />
          )}
          <span className="row">
            <button type="button" className="ghost" onClick={close}>
              Cancel
            </button>
            <button type="submit" form="reminder-form" className="primary" disabled={busy || !text.trim() || !due}>
              {busy ? "Saving…" : "Save"}
            </button>
          </span>
        </div>
      }
    >
      <form id="reminder-form" data-help-pane="today.reminders" onSubmit={save}>
        <label className="field">
          <span>Reminder</span>
          <input value={text} onChange={(e) => setText(e.target.value)} maxLength={500} required placeholder="Put the bins out" />
        </label>
        {!reminder && !item && Object.keys(verticals).length > 1 && (
          <label className="field">
            <span>List</span>
            <select value={vertical} onChange={(e) => setVertical(e.target.value)}>
              {businessOrder(Object.keys(verticals), verticals).map((v) => (
                <option key={v} value={v}>
                  {verticals[v]?.name ?? v}
                </option>
              ))}
            </select>
            <span className="muted small">It goes at the top of that list, like any to-do.</span>
          </label>
        )}
        <label className="field">
          <span>{repeat.kind === "none" ? "When" : "Starts (and time of day)"}</span>
          <input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} required />
          <span className="muted small">UK time</span>
        </label>
        <label className="field">
          <span>Repeats</span>
          <select value={repeat.kind} onChange={(e) => setRepeat({ kind: e.target.value as Repeat["kind"], days: repeat.days.length ? repeat.days : [DAYS[(new Date(`${due.slice(0, 10)}T12:00:00Z`).getUTCDay() + 6) % 7]![0]] })}>
            <option value="none">Doesn't repeat</option>
            <option value="daily">Every day</option>
            <option value="weekdays">Weekdays (Mon–Fri)</option>
            <option value="weekly">Weekly on…</option>
            <option value="monthly">Monthly on day {Number(due.slice(8, 10)) || "…"}</option>
          </select>
        </label>
        {repeat.kind === "weekly" && (
          <div className="chips" role="group" aria-label="Days">
            {DAYS.map(([key, label]) => (
              <label key={key} className={`chip ${repeat.days.includes(key) ? "on" : ""}`}>
                <input type="checkbox" checked={repeat.days.includes(key)} onChange={() => toggleDay(key)} />
                {label}
              </label>
            ))}
          </div>
        )}
        <label className="field">
          <span>Number to call (optional)</span>
          <input type="tel" inputMode="tel" autoComplete="off" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} placeholder="07700 900123" />
          <span className="muted small">The notification and this page then offer a Call button.</span>
        </label>
        <ContactPicker api={api} pick={(number, name) => {
          setPhone(number);
          if (!text.trim()) setText(`Call ${name}`);
        }} />
        {error && <p className="error">{error}</p>}
      </form>
    </Dialog>
  );
}

/** Finds a number in Google Contacts for the reminder. Adding or changing contacts goes through the assistant. */
function ContactPicker({ api, pick }: { api: Api; pick: (phone: string, name: string) => void }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Contact[] | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const search = async () => {
    if (!q.trim()) return;
    setNote(null);
    try {
      const r = await api.searchContacts(q.trim());
      if (!r.configured) setNote("No Google account is connected. Connect one in Accounts to look up numbers.");
      else if (r.errors.length && !r.contacts.length) setNote(r.errors.join(" "));
      setFound(r.contacts.filter((c) => c.phones.length));
    } catch (err) {
      setNote((err as Error).message);
    }
  };
  return (
    <div className="field">
      <span>Find a number in Google Contacts</span>
      <span className="row">
        <input
          className="grow"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void search();
            }
          }}
          placeholder="Name, company or number"
          aria-label="Search contacts"
        />
        <button type="button" onClick={() => void search()} disabled={!q.trim()}>
          Search
        </button>
      </span>
      {note && <p className="muted small">{note}</p>}
      {found && !found.length && !note && <p className="muted small">No contact with a phone number matches.</p>}
      {found && found.length > 0 && (
        <ul className="list small">
          {found.flatMap((c) =>
            c.phones.map((p) => (
              <li key={`${c.id}/${p.value}`} className="row between">
                <span>
                  {c.name}
                  {c.company && <span className="muted"> · {c.company}</span>}
                  <span className="muted">
                    {" "}
                    · {p.type ? `${p.type} ` : ""}
                    {p.value}
                  </span>
                </span>
                <button type="button" className="link" onClick={() => pick(p.value, c.name)}>
                  Use
                </button>
              </li>
            )),
          )}
        </ul>
      )}
    </div>
  );
}

/**
 * Opened from a reminder notification with a number (`#/today?call=<id>`): one tap
 * opens the phone's dialler. Browsers only open the dialler from a tap, so the
 * notification can't dial by itself.
 */
function CallPrompt({ run, api }: { run: (fn: () => Promise<unknown>) => void; api: Api }) {
  const id = useRouteQuery().get("call");
  const [r, setR] = useState<Reminder | null>(null);
  useEffect(() => {
    setR(null);
    if (id) api.getReminder(id).then(setR, () => setR(null));
  }, [id]);
  if (!id || r?.id !== id || !r.phone) return null;
  const close = () => go("today");
  // Done ends a one-off; a repeating reminder's next occurrence is already scheduled, so it only closes.
  const open = r.status === "pending" || r.status === "sent";
  return (
    <Dialog
      title={r.text}
      onClose={close}
      footer={
        <div className="row between">
          <button type="button" className="ghost" onClick={close}>
            Not now
          </button>
          {open && !r.recurrence && (
            <button type="button" onClick={() => run(async () => {
              await api.completeReminder(r.id);
              close();
            })}>
              Mark done
            </button>
          )}
        </div>
      }
    >
      <p>
        <a className="button-link primary call-button" href={telHref(r.phone)}>
          Call {r.phone}
        </a>
      </p>
    </Dialog>
  );
}

type Run = (fn: () => Promise<unknown>) => void;

/** Personal first, then the businesses by name. */
function businessOrder(ids: string[], names: Record<string, { name: string }>): string[] {
  const label = (v: string) => names[v]?.name ?? v;
  return [...new Set(ids)].sort((a, b) => (a === "personal" ? -1 : b === "personal" ? 1 : label(a).localeCompare(label(b))));
}

const countOpen = (b: { items: TodoItem[]; sections: TodoSection[] }): number => b.items.filter((i) => !i.done).length + b.sections.reduce((n, s) => n + countOpen(s), 0);
const countDone = (b: { items: TodoItem[]; sections: TodoSection[] }): number => b.items.filter((i) => i.done).length + b.sections.reduce((n, s) => n + countDone(s), 0);

/** Every place a to-do can go: the top of each business's list and each of its sections, in order. */
export function placesOf(lists: BusinessList[], order: string[]): { vertical: string; listId: string | null; label: string; depth: number }[] {
  const byVertical = new Map(lists.map((b) => [b.vertical, b]));
  const out: { vertical: string; listId: string | null; label: string; depth: number }[] = [];
  const walk = (vertical: string, sections: TodoSection[], depth: number) => {
    for (const s of sections) {
      out.push({ vertical, listId: s.id, label: s.name, depth });
      walk(vertical, s.sections, depth + 1);
    }
  };
  for (const v of order) {
    out.push({ vertical: v, listId: null, label: "Top of the list", depth: 0 });
    walk(v, byVertical.get(v)?.sections ?? [], 0);
  }
  return out;
}

// --- Shared state for the lists: the API, what's open, and the dialogs ---

type Lists = {
  api: Api;
  run: Run;
  view: TodayView;
  drop: (a: DropAction) => void;
  /** Opens the reminder editor for a to-do (or a reminder from Coming up, or a new one). */
  remind: (target: TodoItem | Reminder | "new") => void;
  move: (item: TodoItem) => void;
  due: (item: TodoItem) => void;
  isOpen: (key: string, fallback: boolean) => boolean;
  setOpen: (key: string, open: boolean) => void;
};
const ListsContext = createContext<Lists | null>(null);
const useLists = () => useContext(ListsContext)!;

const OPEN_KEY = "cc.today.open";
const readOpen = (): Record<string, boolean> => {
  try {
    const v = JSON.parse(localStorage.getItem(OPEN_KEY) ?? "{}") as unknown;
    return v && typeof v === "object" ? (v as Record<string, boolean>) : {};
  } catch {
    return {};
  }
};

function ListsProvider({ api, run, view, children }: { api: Api; run: Run; view: TodayView; children: ReactNode }) {
  const verticals = useContext(VerticalsContext);
  const [open, setOpenState] = useState<Record<string, boolean>>(readOpen);
  const [remind, setRemind] = useState<TodoItem | Reminder | "new" | null>(null);
  const [moving, setMoving] = useState<TodoItem | null>(null);
  const [dating, setDating] = useState<TodoItem | null>(null);
  const setOpen = (key: string, value: boolean) =>
    setOpenState((o) => {
      const next = { ...o, [key]: value };
      try {
        localStorage.setItem(OPEN_KEY, JSON.stringify(next));
      } catch {
        // Private mode: it just isn't remembered.
      }
      return next;
    });
  const drop = (a: DropAction) =>
    run(() => (a.type === "item" ? api.moveItem(a.id, a.to) : a.type === "due-today" ? api.updateItem(a.id, { due: view.day }) : api.moveSection(a.id, a.to)));
  const value: Lists = { api, run, view, drop, remind: setRemind, move: setMoving, due: setDating, isOpen: (k, f) => open[k] ?? f, setOpen };
  const item = remind && remind !== "new" && "done" in remind ? remind : null;
  const reminder = remind && remind !== "new" && !("done" in remind) ? remind : null;
  const order = businessOrder([...Object.keys(verticals), ...view.lists.map((b) => b.vertical)], verticals);
  return (
    <ListsContext.Provider value={value}>
      {children}
      {remind && (
        <ReminderDialog
          api={api}
          reminder={item ? item.reminder : reminder}
          item={item ?? undefined}
          close={() => setRemind(null)}
          saved={() => run(async () => setRemind(null))}
        />
      )}
      {moving && <MoveDialog item={moving} places={placesOf(view.lists, order)} names={verticals} close={() => setMoving(null)} />}
      {dating && <DueDialog item={dating} close={() => setDating(null)} />}
    </ListsContext.Provider>
  );
}

/** Closes an open "⋯" menu when you tap anywhere else. */
function useCloseMenus() {
  useEffect(() => {
    const close = (e: Event) => {
      for (const m of document.querySelectorAll<HTMLDetailsElement>("details.menu[open]")) if (!m.contains(e.target as Node)) m.open = false;
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);
}

/**
 * Where a "⋯" menu opens: down when it fits between the button and the bars at the bottom of the
 * screen, else up when there is more room above, capped to the room on that side (it then scrolls).
 * `band` is the part of the window no fixed bar covers. Pure.
 */
export function menuDirection(button: { top: number; bottom: number }, popHeight: number, band: { top: number; bottom: number }): { dir: "down" | "up"; maxHeight: number } {
  const GAP = 8;
  const below = band.bottom - button.bottom - GAP;
  const above = button.top - band.top - GAP;
  if (popHeight <= below || below >= above) return { dir: "down", maxHeight: Math.max(below, 0) };
  return { dir: "up", maxHeight: Math.max(above, 0) };
}

/** The part of the window the top bar, tab bar and lesson player leave uncovered. */
function visibleBand(): { top: number; bottom: number } {
  let top = 0;
  let bottom = window.innerHeight;
  for (const el of document.querySelectorAll<HTMLElement>(".topbar")) {
    const r = el.getBoundingClientRect();
    if (r.height && getComputedStyle(el).position !== "static") top = Math.max(top, r.bottom);
  }
  for (const el of document.querySelectorAll<HTMLElement>(".tabbar, .mini-player")) {
    const r = el.getBoundingClientRect();
    if (r.height && r.top < bottom && r.bottom > window.innerHeight / 2) bottom = r.top;
  }
  return { top, bottom };
}

/** A "⋯" menu; choosing an entry closes it. Near the bottom of the screen it opens upwards. */
function Menu({ label, children }: { label: string; children: ReactNode }) {
  const place = (menu: HTMLDetailsElement) => {
    const pop = menu.querySelector<HTMLElement>(".menu-pop");
    if (!pop) return;
    menu.classList.remove("up");
    pop.style.maxHeight = "";
    if (!menu.open) return;
    const { dir, maxHeight } = menuDirection(menu.querySelector("summary")!.getBoundingClientRect(), pop.scrollHeight, visibleBand());
    menu.classList.toggle("up", dir === "up");
    if (pop.scrollHeight > maxHeight) pop.style.maxHeight = `${maxHeight}px`;
  };
  return (
    <details className="menu" onClick={(e) => e.stopPropagation()} onToggle={(e) => place(e.currentTarget)}>
      <summary aria-label={label} title={label}>
        ⋯
      </summary>
      <div className="menu-pop" role="menu" onClick={(e) => ((e.currentTarget.parentElement as HTMLDetailsElement).open = false)}>
        {children}
      </div>
    </details>
  );
}

const MenuItem = ({ onClick, danger, children }: { onClick: () => void; danger?: boolean; children: ReactNode }) => (
  <button type="button" role="menuitem" className={`menu-item ${danger ? "danger-text" : ""}`} onClick={onClick}>
    {children}
  </button>
);

/** The drag handle (⋮⋮). Pressing it doesn't open or close a section. */
function Handle({ label, source }: { label: string; source: () => DragSource }) {
  const { drop } = useLists();
  return (
    <span className="drag-handle" aria-hidden="true" title={label} onClick={(e) => e.preventDefault()} {...dragHandle(source, drop)}>
      ⋮⋮
    </span>
  );
}

// --- Focus: what is due or overdue that day ---

/** "Sat 28 Nov" for a YYYY-MM-DD date. */
const formatDate = (d: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(`${d}T12:00:00Z`));

function Focus({ view }: { view: TodayView }) {
  const { remind } = useLists();
  return (
    <section className="card focus-card" data-help-pane="today.focus" data-drop="focus" aria-labelledby="focus-h">
      <div className="row between">
        <h3 id="focus-h">Focus</h3>
        <button className="ghost" onClick={() => remind("new")}>
          New reminder
        </button>
      </div>
      {view.focus.length === 0 && <p className="muted small">Nothing due. Drag a to-do here to do it {view.day === localToday() ? "today" : "that day"}.</p>}
      {view.focus.length > 0 && (
        <ul className="list todo-items">
          {view.focus.map((i) => (
            <ItemRow key={i.id} item={i} index={null} focus />
          ))}
        </ul>
      )}
      {view.upcoming.length > 0 && <ComingUp upcoming={view.upcoming} />}
    </section>
  );
}

const localToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());

function ComingUp({ upcoming }: { upcoming: Reminder[] }) {
  const { remind } = useLists();
  return (
    <details className="coming-up">
      <summary className="muted small">Coming up ({upcoming.length})</summary>
      <ul className="list small">
        {upcoming.map((r) => (
          <li key={r.id} className="row between">
            <span>
              <LinkedText text={r.text} />
              {r.recurrence ? <span className="muted"> · {repeatLabel(r.recurrence)}</span> : null}
            </span>
            <span className="row">
              <span className="muted">{when(r.dueAt)}</span>
              <button className="link" onClick={() => remind(r)} aria-label={`Edit ${r.text}`}>
                Edit
              </button>
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

// --- The lists: one card per business, sections inside ---

function Lists({ lists }: { lists: BusinessList[] }) {
  const verticals = useContext(VerticalsContext);
  const { isOpen, setOpen } = useLists();
  const byVertical = new Map(lists.map((b) => [b.vertical, b]));
  const order = businessOrder([...Object.keys(verticals), ...lists.map((b) => b.vertical)], verticals);
  const listOf = (v: string): BusinessList => byVertical.get(v) ?? { vertical: v, items: [], sections: [] };
  // A business with nothing on its list stays out of the way until it's asked for.
  const has = (b: BusinessList) => countOpen(b) > 0 || b.sections.length > 0;
  const shown = order.filter((v) => has(listOf(v)) || isOpen(`show:${v}`, false));
  const hidden = order.filter((v) => !shown.includes(v));
  return (
    <section aria-labelledby="lists-h" data-help-pane="today.lists">
      <div className="row between lists-head">
        <h3 id="lists-h">Lists</h3>
        {hidden.length > 0 && (
          <select
            className="inbox-filter"
            value=""
            aria-label="Show a list"
            onChange={(e) => {
              if (e.target.value) setOpen(`show:${e.target.value}`, true);
            }}
          >
            <option value="">+ List for…</option>
            {hidden.map((v) => (
              <option key={v} value={v}>
                {verticals[v]?.name ?? v}
              </option>
            ))}
          </select>
        )}
      </div>
      {shown.map((v) => (
        <BusinessCard key={v} name={verticals[v]?.name ?? v} list={listOf(v)} />
      ))}
    </section>
  );
}

function BusinessCard({ name, list }: { name: string; list: BusinessList }) {
  const { api, run, isOpen, setOpen } = useLists();
  const [showDone, setShowDone] = useState(false);
  const [adding, setAdding] = useState(false);
  const open = countOpen(list);
  const done = countDone(list);
  const key = `b:${list.vertical}`;
  const newSection = () => {
    const section = prompt(`New section in ${name}`);
    if (section?.trim()) run(() => api.createList(section.trim(), list.vertical));
  };
  return (
    <details className="card todo-list" open={isOpen(key, true)} onToggle={(e) => setOpen(key, e.currentTarget.open)}>
      <summary className="row between" data-drop="business" data-vertical={list.vertical}>
        <strong>{name}</strong>
        <span className="row small">
          <span className="muted">{open ? `${open} open` : "nothing open"}</span>
          <Menu label={`${name} options`}>
            <MenuItem onClick={() => setAdding(true)}>Add a to-do</MenuItem>
            <MenuItem onClick={newSection}>New section</MenuItem>
            {done > 0 && <MenuItem onClick={() => setShowDone(!showDone)}>{showDone ? "Hide done" : `Show done (${done})`}</MenuItem>}
            {open === 0 && !list.sections.length && <MenuItem onClick={() => setOpen(`show:${list.vertical}`, false)}>Hide this list</MenuItem>}
          </Menu>
        </span>
      </summary>
      <Items items={list.items} showDone={showDone} vertical={list.vertical} listId={null} />
      {list.sections.map((s, n) => (
        <Section key={s.id} section={s} index={n} showDone={showDone} />
      ))}
      <AddRow label={`Add to ${name}`} button="Add" autoFocus={adding} onAdd={(text) => api.addItem({ listId: null, vertical: list.vertical }, text)} done={() => setAdding(false)} />
    </details>
  );
}

function Section({ section: s, index, showDone }: { section: TodoSection; index: number; showDone: boolean }) {
  const { api, run, isOpen, setOpen } = useLists();
  const [adding, setAdding] = useState(false);
  const open = countOpen(s);
  const key = `s:${s.id}`;
  // A section with nothing open folds away (and is drawn quieter) unless opened.
  const expanded = adding || isOpen(key, open > 0);
  const rename = () => {
    const next = prompt("Rename section", s.name);
    if (next?.trim() && next.trim() !== s.name) run(() => api.renameList(s.id, next.trim()));
  };
  const addSub = () => {
    const name = prompt(`New section inside ${s.name}`);
    if (name?.trim()) run(() => api.createList(name.trim(), s.vertical, s.id));
  };
  const remove = () => {
    const all = open + countDone(s);
    const subs = s.sections.length ? ` its ${s.sections.length} sub-section${s.sections.length > 1 ? "s" : ""},` : "";
    if (confirm(`Delete ${s.path} with${subs} and its ${all} to-do${all === 1 ? "" : "s"}?`)) run(() => api.deleteList(s.id));
  };
  return (
    <details className={`todo-section ${open ? "" : "quiet"}`} open={expanded} onToggle={(e) => setOpen(key, e.currentTarget.open)} data-drag-row>
      <summary className="row between" data-drop="section" data-id={s.id} data-vertical={s.vertical} data-parent={s.parentId ?? ""} data-index={index}>
        <span className="row grow">
          <Handle label={`Drag ${s.name}`} source={() => ({ kind: "section", id: s.id, vertical: s.vertical, parentId: s.parentId, index })} />
          <strong>{s.name}</strong>
        </span>
        <span className="row small">
          <span className="muted">{open || ""}</span>
          <button
            type="button"
            className="ghost small icon-button"
            aria-label={`Add to ${s.path}`}
            title={`Add to ${s.name}`}
            onClick={(e) => {
              e.preventDefault();
              setAdding(true);
            }}
          >
            +
          </button>
          <Menu label={`${s.name} options`}>
            <MenuItem onClick={addSub}>New section inside</MenuItem>
            <MenuItem onClick={rename}>Rename</MenuItem>
            {s.parentId && <MenuItem onClick={() => run(() => api.moveSection(s.id, { parentId: null }))}>Move to the top level</MenuItem>}
            <MenuItem danger onClick={remove}>
              Delete
            </MenuItem>
          </Menu>
        </span>
      </summary>
      <Items items={s.items} showDone={showDone} vertical={s.vertical} listId={s.id} />
      {s.sections.map((c, n) => (
        <Section key={c.id} section={c} index={n} showDone={showDone} />
      ))}
      {adding && <AddRow label={`Add to ${s.path}`} button="Add" autoFocus onAdd={(text) => api.addItem({ listId: s.id, vertical: s.vertical }, text)} done={() => setAdding(false)} />}
    </details>
  );
}

function Items({ items, showDone, vertical, listId }: { items: TodoItem[]; showDone: boolean; vertical: string; listId: string | null }) {
  const open = items.filter((i) => !i.done);
  const done = showDone ? items.filter((i) => i.done) : [];
  if (!open.length && !done.length) return null;
  return (
    <ul className="list todo-items" data-vertical={vertical} data-list={listId ?? ""}>
      {open.map((i, n) => (
        <ItemRow key={i.id} item={i} index={n} />
      ))}
      {done.map((i) => (
        <ItemRow key={i.id} item={i} index={null} />
      ))}
    </ul>
  );
}

/**
 * One to-do: a handle to drag it, the box to tick, its words (tap to edit), what's due and a "⋯" menu.
 * In Focus (`focus`) it also says which list it is on, and a reminder that has gone off offers Snooze.
 */
function ItemRow({ item: i, index, focus }: { item: TodoItem; index: number | null; focus?: boolean }) {
  const { api, run, view, remind, move, due } = useLists();
  const verticals = useContext(VerticalsContext);
  const [editing, setEditing] = useState(false);
  const paused = usePaused();
  const r = i.reminder;
  const fired = r && (r.status === "sent" || Date.parse(r.snoozedUntil ?? r.dueAt) <= Date.now());
  const overdue = !!i.dueDate && i.dueDate < view.day;
  const drop = !i.done && !focus ? { "data-drop": "item", "data-id": i.id, "data-vertical": i.vertical, "data-list": i.listId ?? "", "data-index": index ?? 0 } : {};
  const save = (text: string) => {
    setEditing(false);
    if (text.trim() && text.trim() !== i.text) run(() => api.updateItem(i.id, { text: text.trim() }));
  };
  return (
    <li className={`todo-row row ${i.done ? "is-done" : ""}`} data-drag-row {...drop}>
      {!i.done ? <Handle label={`Drag ${i.text}`} source={() => ({ kind: "item", id: i.id, vertical: i.vertical, listId: i.listId, index })} /> : <span className="drag-space" />}
      <input type="checkbox" checked={i.done} disabled={paused} title={paused ? PAUSED_TITLE : undefined} aria-label={i.done ? `Not done: ${i.text}` : `Done: ${i.text}`} onChange={() => run(() => api.setItemDone(i.id, !i.done))} />
      <span className="grow todo-text">
        {editing ? (
          <InlineEdit value={i.text} save={save} cancel={() => setEditing(false)} />
        ) : (
          <span className="todo-words" role="button" tabIndex={0} title="Tap to edit" onClick={() => !i.done && setEditing(true)} onKeyDown={(e) => e.key === "Enter" && !i.done && setEditing(true)}>
            {i.done ? (
              <s>
                <LinkedText text={i.text} />
              </s>
            ) : (
              <LinkedText text={i.text} />
            )}
          </span>
        )}
        {!editing && !i.done && <LinkCards api={api} text={i.text} />}
        <span className="todo-meta muted small">
          {focus && <span className="tag">{[verticals[i.vertical]?.name ?? i.vertical, i.listName].filter(Boolean).join(" · ")}</span>}
          {r && !i.done && (
            <span className={fired ? "due-now" : ""}>
              ⏰ {focus && Date.parse(r.snoozedUntil ?? r.dueAt) >= Date.parse(`${view.day}T00:00:00Z`) - 3_600_000 ? time(r.snoozedUntil ?? r.dueAt) : when(r.snoozedUntil ?? r.dueAt)}
              {r.recurrence ? `, ${repeatLabel(r.recurrence)}` : ""}
            </span>
          )}
          {i.dueDate && !i.done && <span className={overdue ? "overdue" : ""}>{overdue ? `overdue, was due ${formatDate(i.dueDate)}` : i.dueDate === view.day ? "due today" : `due ${formatDate(i.dueDate)}`}</span>}
          {i.createdBy === "agent" && i.taskId && (
            <a href={`#/task/${i.taskId}`} title="The task that added it">
              added by the assistant
            </a>
          )}
        </span>
      </span>
      <span className="todo-actions">
        {r?.phone && !i.done && (
          <a className="button-link small" href={telHref(r.phone)} aria-label={`Call ${r.phone}`}>
            Call
          </a>
        )}
        {focus && fired && !i.done && (
          <button className="small" onClick={() => run(() => api.snoozeReminder(i.id, 60))}>
            Snooze 1h
          </button>
        )}
        {focus && !r && i.dueDate && (
          <button className="small ghost" title="Take the due date off" onClick={() => run(() => api.updateItem(i.id, { due: null }))}>
            Not today
          </button>
        )}
      </span>
      <Menu label={`${i.text}: options`}>
        {!i.done && <MenuItem onClick={() => setEditing(true)}>Edit</MenuItem>}
        <MenuItem onClick={() => move(i)}>Move to…</MenuItem>
        {!i.done && <MenuItem onClick={() => run(() => api.updateItem(i.id, { due: view.day }))}>Due {view.day === localToday() ? "today" : "this day"}</MenuItem>}
        {!i.done && <MenuItem onClick={() => due(i)}>Due date…</MenuItem>}
        {!i.done && <MenuItem onClick={() => remind(i)}>{r ? "Edit reminder" : "Remind me…"}</MenuItem>}
        <MenuItem danger onClick={() => run(() => api.deleteItem(i.id))}>
          Delete
        </MenuItem>
      </Menu>
    </li>
  );
}

/** Edits a to-do's words where they are: Enter or leaving the box saves, Escape cancels. */
function InlineEdit({ value, save, cancel }: { value: string; save: (v: string) => void; cancel: () => void }) {
  const [text, setText] = useState(value);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <input
      ref={ref}
      className="inline-edit"
      value={text}
      maxLength={500}
      aria-label="Edit to-do"
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          done.current = true;
          save(text);
        } else if (e.key === "Escape") {
          e.preventDefault();
          done.current = true;
          cancel();
        }
      }}
      onBlur={() => !done.current && save(text)}
    />
  );
}

/** "Move to…": every business and section, for when dragging isn't handy (or possible). */
function MoveDialog({ item, places, names, close }: { item: TodoItem; places: ReturnType<typeof placesOf>; names: Record<string, { name: string }>; close: () => void }) {
  const { api, run } = useLists();
  const here = `${item.vertical}|${item.listId ?? ""}`;
  const [choice, setChoice] = useState(here);
  const groups = [...new Set(places.map((p) => p.vertical))];
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (choice === here) return close();
    const [vertical, listId] = choice.split("|") as [string, string];
    close();
    run(() => api.moveItem(item.id, { vertical, listId: listId || null }));
  };
  return (
    <Dialog
      title="Move to…"
      onClose={close}
      footer={
        <div className="row between">
          <span />
          <span className="row">
            <button type="button" className="ghost" onClick={close}>
              Cancel
            </button>
            <button type="submit" form="move-form" className="primary">
              Move
            </button>
          </span>
        </div>
      }
    >
      <form id="move-form" onSubmit={submit}>
        <p className="muted small">{item.text}</p>
        <label className="field">
          <span>Where</span>
          <select value={choice} onChange={(e) => setChoice(e.target.value)} size={Math.min(12, places.length + groups.length)}>
            {groups.map((v) => (
              <optgroup key={v} label={names[v]?.name ?? v}>
                {places
                  .filter((p) => p.vertical === v)
                  .map((p) => (
                    <option key={`${v}|${p.listId ?? ""}`} value={`${v}|${p.listId ?? ""}`}>
                      {`${"  ".repeat(p.depth)}${p.label}`}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>
      </form>
    </Dialog>
  );
}

/** A due date for a to-do: it then shows in Focus that day (no alert; a reminder alerts). */
function DueDialog({ item, close }: { item: TodoItem; close: () => void }) {
  const { api, run, view } = useLists();
  const [date, setDate] = useState(item.dueDate ?? view.day);
  const set = (due: string | null) => {
    close();
    run(() => api.updateItem(item.id, { due }));
  };
  return (
    <Dialog
      title="Due date"
      onClose={close}
      footer={
        <div className="row between">
          {item.dueDate ? (
            <button type="button" className="ghost" onClick={() => set(null)}>
              No due date
            </button>
          ) : (
            <span />
          )}
          <span className="row">
            <button type="button" className="ghost" onClick={close}>
              Cancel
            </button>
            <button type="submit" form="due-form" className="primary" disabled={!date}>
              Save
            </button>
          </span>
        </div>
      }
    >
      <form
        id="due-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (date) set(date);
        }}
      >
        <p className="muted small">{item.text}</p>
        <label className="field">
          <span>Due</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          <span className="muted small">It shows in Focus from that day. For an alert, use Remind me.</span>
        </label>
      </form>
    </Dialog>
  );
}

function AddRow({ label, button, onAdd, autoFocus, done }: { label: string; button: string; onAdd: (text: string) => Promise<unknown>; autoFocus?: boolean; done?: () => void }) {
  const { run } = useLists();
  const [text, setText] = useState("");
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  return (
    <form
      className="row add-row"
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) run(() => onAdd(text.trim()).then(() => setText("")));
      }}
    >
      <input
        ref={ref}
        className="grow"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === "Escape" && done?.()}
        onBlur={() => !text.trim() && done?.()}
        placeholder={label}
        aria-label={label}
      />
      <button type="submit" disabled={!text.trim()}>
        {button}
      </button>
    </form>
  );
}
