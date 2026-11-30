import { createHmac, timingSafeEqual } from "node:crypto";
import {
  addReminder,
  buildToday,
  changeReminder,
  type CalendarService,
  type ContactsService,
  isDate,
  NeedsTime,
  PaNotFound,
  type PgPaStore,
  RecurrenceError,
  snoozeUntil,
} from "@cc/pa";
import { Hono } from "hono";
import { z } from "zod";

export interface PaApiDeps {
  store: PgPaStore;
  /** Read per request (a getter in app.ts): the Accounts page can connect or swap the calendar live. */
  calendar: CalendarService | null;
  /** Google Contacts (same Google sign-ins as the calendar), or null. Read per request too. */
  contacts?: ContactsService | null;
  timeZone: string;
  /** Signs reminder notification buttons; derived from the admin token. */
  signingSecret: string;
  now?: () => Date;
}

/** How long a reminder notification's buttons keep working. */
const PUSH_LINK_TTL_MS = 7 * 86_400_000;

/**
 * HMAC for a reminder notification button, so the service worker can act without
 * the admin token. Bound to the occurrence (`dueAt`, ISO) and an expiry (`exp`, ms).
 */
export function signReminderAction(secret: string, id: string, action: string, dueAt: string, exp: number): string {
  return createHmac("sha256", secret).update(`pa-reminder:${id}:${action}:${dueAt}:${exp}`).digest("base64url");
}

/**
 * A reminder push's buttons ("Done", "Snooze 1h") and their pre-signed links in
 * `data.actionUrls`, which the service worker POSTs to (sw-notify.js `backgroundAction`).
 * `dueAt` is the reminder's current occurrence: once it moves on, the links stop working.
 */
export function reminderPushActions(secret: string, id: string, dueAt: Date, now: Date = new Date()) {
  const due = dueAt.toISOString();
  const exp = now.getTime() + PUSH_LINK_TTL_MS;
  const link = (action: string) =>
    `/api/pa/reminders/${id}/push/${action}?dueAt=${encodeURIComponent(due)}&exp=${exp}&sig=${signReminderAction(secret, id, action, due, exp)}`;
  return {
    actions: [
      { action: "done", title: "Done" },
      { action: "snooze", title: "Snooze 1h" },
    ],
    data: { reminderId: id, actionUrls: { done: link("done"), snooze: link("snooze") } },
  };
}

/** The PA calendar as the spoken briefing's calendar: the next events from now, declined ones left out. */
export function paVoiceCalendar(calendar: CalendarService) {
  return {
    async upcoming({ now, limit }: { now: Date; limit: number }) {
      const { events } = await calendar.listEvents(now, new Date(now.getTime() + 36 * 3_600_000), { vertical: "personal" });
      return events
        .filter((e) => e.response !== "declined" && (e.allDay || new Date(e.end) > now))
        .slice(0, limit)
        .map((e) => ({
          title: e.title,
          start: e.allDay ? new Date(`${e.start}T00:00:00Z`).toISOString() : e.start,
          allDay: e.allDay,
          ...(e.location ? { location: e.location } : {}),
        }));
    },
  };
}

const sigOk = (secret: string, id: string, action: string, dueAt: string | undefined, exp: string | undefined, sig: string | undefined) => {
  if (!sig || !dueAt || !exp || !/^\d+$/.test(exp)) return false;
  const want = Buffer.from(signReminderAction(secret, id, action, dueAt, Number(exp)));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
};

/** Before the admin check: notification buttons, authorised by their signature alone. */
export function paPushRoutes(deps: PaApiDeps) {
  const app = new Hono();
  app.post("/pa/reminders/:id/push/:action", async (c) => {
    const { id, action } = c.req.param();
    const { dueAt, exp, sig } = c.req.query();
    if (!["done", "snooze"].includes(action) || !sigOk(deps.signingSecret, id, action, dueAt, exp, sig)) return c.json({ error: "unauthorized" }, 401);
    const now = deps.now?.() ?? new Date();
    const due = new Date(dueAt!);
    if (now.getTime() > Number(exp) || Number.isNaN(due.getTime())) return c.json({ error: "link expired" }, 410);
    // Conditional on `dueAt`: an old notification can't act on a later occurrence.
    const r =
      action === "done"
        ? await deps.store.acknowledgeReminder(id, due)
        : await deps.store.snoozeReminder(id, snoozeUntil("1h", now, deps.timeZone), undefined, due);
    return r ? c.json(r) : c.json({ error: "reminder is not open or has moved on" }, 409);
  });
  return app;
}

const Vertical = z.string().min(1).default("personal");
/** Input errors from @cc/pa that are the caller's to fix (a 400, not a 500). */
const BAD_INPUT = /date-time|empty|not a phone number/;
const ItemInput = z.object({ text: z.string().trim().min(1).max(500), due: z.string().refine(isDate, "YYYY-MM-DD").nullable().optional() });

/** Admin API for the Today page (mounted under /api after the admin check). */
export function paApiRoutes(deps: PaApiDeps) {
  const { store, timeZone } = deps;
  const now = () => deps.now?.() ?? new Date();
  const app = new Hono();
  const notFound = { error: "not found" };

  app.get("/pa/today", async (c) => {
    const day = c.req.query("day");
    if (day && !isDate(day)) return c.json({ error: "day must be YYYY-MM-DD" }, 400);
    const calendar = deps.calendar;
    return c.json({ ...(await buildToday({ store, calendar, timeZone }, { day, now: now() })), accounts: calendar?.publicAccounts() ?? [] });
  });

  // --- Reminders ---
  app.get("/pa/reminders", async (c) => {
    const status = z.enum(["open", "done", "all"]).default("open").parse(c.req.query("status") || undefined);
    const statuses = status === "open" ? (["pending", "sent"] as const) : status === "done" ? (["done"] as const) : (["pending", "sent", "done", "cancelled"] as const);
    return c.json(await store.listReminders({ statuses: [...statuses], vertical: c.req.query("vertical") || undefined }));
  });
  app.get("/pa/reminders/:id", async (c) => {
    const r = await store.getReminder(c.req.param("id"));
    return r ? c.json(r) : c.json(notFound, 404);
  });
  app.post("/pa/reminders", async (c) => {
    const body = z
      .object({
        text: z.string().min(1),
        due: z.string().min(1),
        recurrence: z.string().nullable().optional(),
        phone: z.string().max(40).nullable().optional(),
        vertical: Vertical,
        listId: z.string().nullable().optional(),
      })
      .parse(await c.req.json());
    if (body.listId && !(await store.getList(body.listId, body.vertical))) return c.json({ error: "no such section in that business" }, 400);
    try {
      return c.json(await addReminder(store, body, { vertical: body.vertical, createdBy: "dave", timeZone, now: now(), listId: body.listId ?? null }), 201);
    } catch (err) {
      if (err instanceof RecurrenceError || BAD_INPUT.test((err as Error).message)) return c.json({ error: (err as Error).message }, 400);
      throw err;
    }
  });
  /**
   * Edit an open reminder: any of text, due (local YYYY-MM-DDTHH:MM), recurrence ("none" makes it a one-off) and phone (null removes it).
   * On an open to-do without a reminder, sets one (due required).
   */
  app.patch("/pa/reminders/:id", async (c) => {
    const body = z
      .object({
        text: z.string().trim().min(1).max(500).optional(),
        due: z.string().min(1).optional(),
        recurrence: z.string().nullable().optional(),
        phone: z.string().max(40).nullable().optional(),
      })
      .refine((b) => b.text !== undefined || b.due !== undefined || b.recurrence !== undefined || b.phone !== undefined, "give text, due, recurrence or phone")
      .parse(await c.req.json());
    try {
      const r = await changeReminder(store, c.req.param("id"), body, { now: now(), timeZone });
      return r ? c.json(r) : c.json({ error: "reminder is not open" }, 409);
    } catch (err) {
      if (err instanceof RecurrenceError || err instanceof NeedsTime || BAD_INPUT.test((err as Error).message)) return c.json({ error: (err as Error).message }, 400);
      throw err;
    }
  });
  app.post("/pa/reminders/:id/complete", async (c) => {
    const r = await store.completeReminder(c.req.param("id"));
    return r ? c.json(r) : c.json({ error: "reminder is not open" }, 409);
  });
  app.post("/pa/reminders/:id/snooze", async (c) => {
    const body = z.object({ minutes: z.number().int().positive().max(60 * 24 * 60).optional(), until: z.string().optional() }).parse(await c.req.json().catch(() => ({})));
    const until = body.until ? snoozeUntil(body.until, now(), timeZone) : snoozeUntil(body.minutes ?? 60, now(), timeZone);
    if (until <= now()) return c.json({ error: "snooze must end in the future" }, 400);
    const r = await store.snoozeReminder(c.req.param("id"), until);
    return r ? c.json(r) : c.json({ error: "reminder is not open" }, 409);
  });
  /** Takes the reminder off; the to-do stays on its list (DELETE /pa/items/:id removes it). */
  app.delete("/pa/reminders/:id", async (c) => {
    const r = await store.cancelReminder(c.req.param("id"));
    return r ? c.json(r) : c.json({ error: "reminder is not open" }, 409);
  });

  // --- Contacts: the reminder editor's "find a number" (writes go through the assistant) ---
  app.get("/pa/contacts", async (c) => {
    const q = (c.req.query("q") ?? "").trim();
    if (!q) return c.json({ error: "q is required" }, 400);
    const contacts = deps.contacts;
    if (!contacts?.configured) return c.json({ configured: false, contacts: [], errors: [] });
    const { contacts: found, errors } = await contacts.search(q, { limit: 10 });
    return c.json({ configured: true, contacts: found, errors });
  });

  // --- Lists: one per business (vertical), with nested sections ---
  app.get("/pa/lists", async (c) => c.json(await store.listLists(c.req.query("vertical") || undefined)));
  /** A section: `name` under `parentId`, or a path ("Accounting / VAT") from the top of the business's list. */
  app.post("/pa/lists", async (c) => {
    const body = z.object({ name: z.string().trim().min(1).max(200), vertical: Vertical, parentId: z.string().nullable().optional() }).parse(await c.req.json());
    if (body.parentId && body.name.length > 80) return c.json({ error: "name is too long" }, 400);
    try {
      return c.json(await store.ensureList(body.vertical, body.name, body.parentId ?? null), 201);
    } catch (err) {
      if (err instanceof PaNotFound) return c.json({ error: "no such section in that business" }, 400);
      throw err;
    }
  });
  /** A to-do at the top of a business's list (POST /pa/lists/:id/items adds to a section). */
  app.post("/pa/items", async (c) => {
    const body = ItemInput.extend({ vertical: Vertical }).parse(await c.req.json());
    return c.json(await store.addItems({ vertical: body.vertical, listId: null }, [{ text: body.text, dueDate: body.due ?? null }], "dave"), 201);
  });
  app.post("/pa/lists/reorder", async (c) => {
    await store.reorderLists(z.object({ ids: z.array(z.string()) }).parse(await c.req.json()).ids);
    return c.json({ ok: true });
  });
  app.patch("/pa/lists/:id", async (c) => {
    const { name } = z.object({ name: z.string().trim().min(1).max(80) }).parse(await c.req.json());
    try {
      const list = await store.renameList(c.req.param("id"), name);
      return list ? c.json(list) : c.json(notFound, 404);
    } catch (err) {
      if ((err as { code?: string }).code === "23505") return c.json({ error: `a section called ${name} already exists there` }, 409);
      throw err;
    }
  });
  app.delete("/pa/lists/:id", async (c) => ((await store.deleteList(c.req.param("id"))) ? c.json({ ok: true }) : c.json(notFound, 404)));
  app.get("/pa/lists/:id/items", async (c) => {
    const list = await store.getList(c.req.param("id"));
    if (!list) return c.json(notFound, 404);
    return c.json(await store.listItems(list.id, { includeDone: c.req.query("done") !== "0" }));
  });
  app.post("/pa/lists/:id/items", async (c) => {
    const list = await store.getList(c.req.param("id"));
    if (!list) return c.json(notFound, 404);
    const raw = await c.req.json();
    const items = z.array(ItemInput).min(1).max(100).parse(Array.isArray(raw?.items) ? raw.items : [raw]);
    return c.json(await store.addItems(list.id, items.map((i) => ({ text: i.text, dueDate: i.due ?? null })), "dave"), 201);
  });
  app.post("/pa/lists/:id/reorder", async (c) => {
    await store.reorderItems(c.req.param("id"), z.object({ ids: z.array(z.string()) }).parse(await c.req.json()).ids);
    return c.json({ ok: true });
  });
  app.patch("/pa/items/:id", async (c) => {
    const body = z
      .object({
        text: z.string().trim().min(1).max(500).optional(),
        due: z.string().refine(isDate, "YYYY-MM-DD").nullable().optional(),
        done: z.boolean().optional(),
        /** Move to this section of its business (null: the top of the list). */
        listId: z.string().nullable().optional(),
      })
      .parse(await c.req.json());
    const id = c.req.param("id");
    if (!(await store.getItem(id))) return c.json(notFound, 404);
    if (body.listId !== undefined) {
      try {
        await store.moveItem(id, body.listId);
      } catch (err) {
        if (err instanceof PaNotFound) return c.json({ error: (err as Error).message }, 400);
        throw err;
      }
    }
    if (body.text !== undefined || body.due !== undefined) await store.updateItem(id, { text: body.text, dueDate: body.due });
    if (body.done !== undefined) await store.setItemDone(id, body.done);
    return c.json(await store.getItem(id));
  });
  /** Drag-and-drop: a to-do to a place (`index` among the open to-dos there) in a section or at the top of a business's list. */
  app.post("/pa/items/:id/move", async (c) => {
    const body = z
      .object({ listId: z.string().nullable(), vertical: z.string().min(1).optional(), index: z.number().int().min(0).optional() })
      .parse(await c.req.json());
    try {
      const item = await store.moveItem(c.req.param("id"), body);
      return item ? c.json(item) : c.json(notFound, 404);
    } catch (err) {
      if (err instanceof PaNotFound) return c.json({ error: (err as Error).message }, 400);
      throw err;
    }
  });
  /** Drag-and-drop: a section under another (`parentId`, null for the top level) of its business, at `index`. */
  app.post("/pa/lists/:id/move", async (c) => {
    const body = z.object({ parentId: z.string().nullable(), index: z.number().int().min(0).optional() }).parse(await c.req.json());
    try {
      const section = await store.moveSection(c.req.param("id"), body);
      return section ? c.json(section) : c.json(notFound, 404);
    } catch (err) {
      if (err instanceof PaNotFound) return c.json({ error: (err as Error).message }, 400);
      if ((err as { code?: string }).code === "23505") return c.json({ error: "a section with that name is already there" }, 409);
      throw err;
    }
  });
  app.delete("/pa/items/:id", async (c) => ((await store.deleteItem(c.req.param("id"))) ? c.json({ ok: true }) : c.json(notFound, 404)));

  return app;
}
