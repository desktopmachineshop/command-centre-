import { z } from "zod";
import type { CalendarService } from "./calendar/service";
import type { EventInput, EventPatch, EventReminder } from "./calendar/types";
import type { ContactChange, ContactInput } from "./contacts/google";
import { type ContactsService, describeContact } from "./contacts/service";
import { addReminder, changeReminder, describeReminder, normalisePhone } from "./reminders";
import type { PgPaStore } from "./store";
import { addDays, formatUk, isDate, parseInstant } from "./time";
import { addTodos, checkTodos, findSection, missingNote } from "./todos";

/**
 * Structurally the server's `ActionExecutor`. The server passes the proposal's
 * vertical in `ctx.vertical`, so an approved write lands in the vertical that proposed it.
 */
export interface PaActionExecutor {
  description: string;
  validate?(payload: Record<string, unknown>, ctx: { vertical: string }): void | Promise<void>;
  execute(payload: Record<string, unknown>, ctx: { vertical?: string; taskId?: string | null }): Promise<unknown>;
}

function parse<T>(schema: z.ZodType<T>, payload: unknown): T {
  const r = schema.safeParse(payload);
  if (!r.success) throw new Error(`Invalid payload: ${r.error.issues.map((i) => `${i.path.join(".") || "payload"} ${i.message}`).join("; ")}`);
  return r.data;
}

const Reminders = z
  .union([
    z.literal("default"),
    z.literal("none"),
    z
      .array(z.object({ method: z.enum(["popup", "email"]).default("popup"), minutes: z.number().int().min(0).max(40_320) }))
      .max(5, "Google allows at most 5 reminders per event"),
  ])
  .optional()
  .describe('"default" (the calendar\'s own), "none", or up to 5 of {method: "popup"|"email", minutes before}');

const Target = {
  accountId: z.string().optional().describe("Calendar account id; default: this vertical's first account"),
  calendar: z.string().optional().describe('Calendar id or name; default: the account\'s first writable calendar (usually "primary")'),
};

export const CalendarCreate = z.object({
  title: z.string().min(1),
  start: z.string().min(1).describe("YYYY-MM-DDTHH:MM local UK time, or YYYY-MM-DD for an all-day event"),
  end: z.string().optional().describe("Same format as start. For all-day events, the last day (inclusive). Default: start + durationMinutes"),
  durationMinutes: z.number().int().positive().max(24 * 60 * 14).optional().describe("Used when end is omitted. Default 60"),
  location: z.string().optional(),
  description: z.string().optional(),
  reminders: Reminders,
  busy: z.boolean().optional().describe("false shows the time as free. Default true"),
  ...Target,
});

export const CalendarUpdate = z.object({
  eventId: z.string().min(1),
  title: z.string().min(1).optional(),
  start: z.string().optional(),
  end: z.string().optional(),
  durationMinutes: z.number().int().positive().max(24 * 60 * 14).optional(),
  location: z.string().optional(),
  description: z.string().optional(),
  reminders: Reminders,
  busy: z.boolean().optional(),
  ...Target,
});

export const CalendarDelete = z.object({ eventId: z.string().min(1), title: z.string().optional().describe("For the approval card only"), ...Target });

function reminderList(r: z.infer<typeof Reminders>): EventReminder[] | undefined {
  if (r === undefined || r === "default") return undefined;
  if (r === "none") return [];
  return r.map((x) => ({ method: x.method, minutes: x.minutes }));
}

type Times = Pick<EventInput, "start" | "end">;

/** Start and end in the calendar's terms; all-day `end` is inclusive for callers, exclusive for Google. */
export function resolveTimes(p: { start: string; end?: string; durationMinutes?: number }, timeZone: string): Times {
  if (isDate(p.start)) {
    const last = p.end ?? p.start;
    if (!isDate(last)) throw new Error("an all-day event (start YYYY-MM-DD) needs end as YYYY-MM-DD too");
    if (last < p.start) throw new Error("end is before start");
    return { start: { date: p.start }, end: { date: addDays(last, 1) } };
  }
  const start = parseInstant(p.start, timeZone);
  const end = p.end ? parseInstant(p.end, timeZone) : new Date(start.getTime() + (p.durationMinutes ?? 60) * 60_000);
  if (end <= start) throw new Error("end must be after start");
  return { start: { at: start }, end: { at: end } };
}

function describeTimes(t: Times, timeZone: string): string {
  if ("date" in t.start) return `${t.start.date} (all day)`;
  return `${formatUk(t.start.at, timeZone)}–${formatUk((t.end as { at: Date }).at, timeZone).split(", ").pop()}`;
}

/** calendar.create / calendar.update / calendar.delete: always proposals, `draft` unless a vertical says otherwise. */
export function createCalendarExecutors(calendar: CalendarService): Record<string, PaActionExecutor> {
  const tz = calendar.timeZone;
  const target = (vertical: string | undefined, p: { accountId?: string; calendar?: string }) => calendar.resolveWritable(vertical, p.accountId, p.calendar);
  return {
    "calendar.create": {
      description:
        "Create a calendar event. payload: { title, start (YYYY-MM-DDTHH:MM UK time, or YYYY-MM-DD all day), end? | durationMinutes? (default 60), location?, description?, reminders? (\"default\" | \"none\" | [{method: popup|email, minutes}]), busy?, accountId?, calendar? }. Find a free slot with the pa tool find_free_time first.",
      validate(payload, { vertical }) {
        const p = parse(CalendarCreate, payload);
        resolveTimes(p, tz);
        target(vertical, p);
      },
      async execute(payload, { vertical }) {
        const p = parse(CalendarCreate, payload);
        const ref = target(vertical, p);
        const times = resolveTimes(p, tz);
        const event = await calendar.create(ref, {
          title: p.title,
          ...times,
          location: p.location,
          description: p.description,
          reminders: reminderList(p.reminders),
          busy: p.busy,
          timeZone: tz,
        });
        return { eventId: event.id, calendar: ref.name, when: describeTimes(times, tz), url: event.url };
      },
    },
    "calendar.update": {
      description:
        "Change a calendar event. payload: { eventId, accountId?, calendar?, and any of: title, start, end, durationMinutes, location, description, reminders, busy }. Get eventId (and calendar) from list_events.",
      validate(payload, { vertical }) {
        const p = parse(CalendarUpdate, payload);
        if (p.end && !p.start) throw new Error("give start together with end");
        if (p.start) resolveTimes({ ...p, start: p.start }, tz);
        target(vertical, p);
      },
      async execute(payload, { vertical }) {
        const p = parse(CalendarUpdate, payload);
        const ref = target(vertical, p);
        const patch: EventPatch = { timeZone: tz };
        if (p.title !== undefined) patch.title = p.title;
        if (p.location !== undefined) patch.location = p.location;
        if (p.description !== undefined) patch.description = p.description;
        if (p.busy !== undefined) patch.busy = p.busy;
        const reminders = reminderList(p.reminders);
        if (reminders !== undefined) patch.reminders = reminders;
        if (p.start) Object.assign(patch, resolveTimes({ ...p, start: p.start }, tz));
        const event = await calendar.update(ref, p.eventId, patch);
        return { eventId: event.id, calendar: ref.name, url: event.url };
      },
    },
    "calendar.delete": {
      description: "Delete a calendar event. payload: { eventId, accountId?, calendar?, title? }. For one instance of a recurring event, use that instance's eventId.",
      validate(payload, { vertical }) {
        target(vertical, parse(CalendarDelete, payload));
      },
      async execute(payload, { vertical }) {
        const p = parse(CalendarDelete, payload);
        const ref = target(vertical, p);
        await calendar.delete(ref, p.eventId);
        return { deleted: p.eventId, calendar: ref.name };
      },
    },
  };
}

// --- Contacts ---

const ContactValue = z.union([z.string().min(1), z.object({ value: z.string().min(1), type: z.string().optional().describe("mobile, home, work, other…") })]);
const ContactValues = z.array(ContactValue).max(10);
const Account = z.string().optional().describe("Google account id; default: this vertical's (Dave's) own");

/** add_contact's arguments, and the contacts.create payload. */
export const ContactCreateSchema = z.object({
  name: z.string().min(1).max(200),
  phones: ContactValues.optional(),
  emails: ContactValues.optional(),
  company: z.string().max(200).optional(),
  notes: z.string().max(2000).optional(),
  account: Account,
});

/** update_contact's arguments, and the contacts.update payload. */
export const ContactChangeSchema = z.object({
  id: z.string().min(1).describe("people/c… from search_contacts"),
  account: Account,
  name: z.string().min(1).max(200).optional(),
  phones: ContactValues.optional().describe("Replaces every number"),
  addPhones: ContactValues.optional().describe("Added to the numbers already there"),
  emails: ContactValues.optional().describe("Replaces every address"),
  addEmails: ContactValues.optional().describe("Added to the addresses already there"),
  company: z.string().max(200).optional(),
  notes: z.string().max(2000).optional(),
});

type Values = z.infer<typeof ContactValues>;
const phonesOf = (list: Values | undefined) =>
  list?.map((v) => {
    const { value, type } = typeof v === "string" ? { value: v, type: undefined } : v;
    return { value: normalisePhone(value) ?? value, type: type ?? null };
  });
const emailsOf = (list: Values | undefined) =>
  list?.map((v) => {
    const { value, type } = typeof v === "string" ? { value: v, type: undefined } : v;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())) throw new Error(`"${value}" is not an email address`);
    return { value: value.trim(), type: type ?? null };
  });
const defined = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

/** Checked contact fields from add_contact's arguments; throws a readable error for a bad number or address. */
export function contactInputOf(p: z.infer<typeof ContactCreateSchema>): ContactInput {
  return defined({ name: p.name.trim(), phones: phonesOf(p.phones), emails: emailsOf(p.emails), company: p.company, notes: p.notes });
}

/** The change in update_contact's arguments (only what was given). */
export function contactChangeOf(p: z.infer<typeof ContactChangeSchema>): ContactChange {
  return defined({
    name: p.name?.trim(),
    phones: phonesOf(p.phones),
    addPhones: phonesOf(p.addPhones),
    emails: emailsOf(p.emails),
    addEmails: emailsOf(p.addEmails),
    company: p.company,
    notes: p.notes,
  });
}

/**
 * contacts.create / contacts.update: proposed when a task started by outside
 * input asks to change Dave's contacts (trusted tasks use the pa tools directly).
 */
export function createContactsExecutors(contacts: ContactsService): Record<string, PaActionExecutor> {
  return {
    "contacts.create": {
      description:
        "Add a Google contact (only needed when the pa tools say a proposal is required). payload: { name, phones?: [string | {value, type}], emails?, company?, notes?, account? }",
      validate(payload) {
        contactInputOf(parse(ContactCreateSchema, payload));
      },
      async execute(payload, { vertical }) {
        const p = parse(ContactCreateSchema, payload);
        return describeContact(await contacts.create(contactInputOf(p), { vertical, accountId: p.account }));
      },
    },
    "contacts.update": {
      description:
        "Change a Google contact. payload: { id (people/c…), account?, and any of: name, phones, addPhones, emails, addEmails, company, notes }",
      validate(payload) {
        const change = contactChangeOf(parse(ContactChangeSchema, payload));
        if (!Object.keys(change).length) throw new Error("nothing to change");
      },
      async execute(payload, { vertical }) {
        const p = parse(ContactChangeSchema, payload);
        return describeContact(await contacts.update(p.id, contactChangeOf(p), { vertical, accountId: p.account }));
      },
    },
  };
}

const ReminderAdd = z.object({
  text: z.string().min(1),
  due: z.string().min(1),
  recurrence: z.string().optional().nullable(),
  phone: z.string().optional().nullable(),
  /** Section path to file it in; default the top of the business's list. */
  list: z.string().optional().nullable(),
});
const ReminderUpdate = z.object({
  id: z.string().min(1),
  text: z.string().optional(),
  due: z.string().optional(),
  recurrence: z.string().optional().nullable(),
  phone: z.string().optional().nullable(),
});
const ById = z.object({ id: z.string().min(1) });
const ReminderCancel = z.object({ id: z.string().min(1), keepTodo: z.boolean().optional() });
const ItemsAdd = z.object({
  list: z.string().optional().nullable(),
  items: z
    .array(
      z.object({
        text: z.string().min(1),
        due: z.string().optional().nullable(),
        remind: z.string().optional().nullable(),
        recurrence: z.string().optional().nullable(),
        phone: z.string().optional().nullable(),
      }),
    )
    .min(1)
    .max(100),
});

/**
 * PA writes proposed by a task that outside input (email, webhook, social)
 * triggered. Trusted tasks and Dave write directly through the pa MCP tools;
 * these exist so an untrusted task's request waits for Dave's approval.
 */
export function createPaExecutors(store: PgPaStore, options: { timeZone: string; now?: () => Date }): Record<string, PaActionExecutor> {
  const vertical = (ctx: { vertical?: string }) => ctx.vertical ?? "personal";
  return {
    "pa.reminder.add": {
      description:
        "Add a reminder: a to-do with a time (only needed when the pa tools say a proposal is required). payload: { text, due, recurrence?, phone? (a number to call), list? (section path, default the top of the list) }",
      validate(payload) {
        parse(ReminderAdd, payload);
      },
      async execute(payload, ctx) {
        const p = parse(ReminderAdd, payload);
        const { section, missing } = await findSection(store, vertical(ctx), p.list);
        const r = await addReminder(store, p, { vertical: vertical(ctx), createdBy: "agent", taskId: ctx.taskId ?? null, timeZone: options.timeZone, now: options.now?.(), listId: section?.id ?? null });
        return `${missingNote(missing)}${missing ? "it went at the top of the list: " : ""}${describeReminder(r)}`;
      },
    },
    "pa.reminder.complete": {
      description: "Mark a reminder done. payload: { id }",
      validate(payload) {
        parse(ById, payload);
      },
      async execute(payload, ctx) {
        const r = await store.completeReminder(parse(ById, payload).id, vertical(ctx));
        if (!r) throw new Error("no open reminder with that id");
        return describeReminder(r);
      },
    },
    "pa.reminder.update": {
      description:
        "Change a reminder's text, time, recurrence or number to call, or set a reminder on a to-do that has none (due required). payload: { id, text?, due?, recurrence? (\"none\" for a one-off), phone? (\"\" removes it) }",
      validate(payload) {
        parse(ReminderUpdate, payload);
      },
      async execute(payload, ctx) {
        const { id, ...change } = parse(ReminderUpdate, payload);
        const r = await changeReminder(store, id, change, { vertical: vertical(ctx), now: options.now?.(), timeZone: options.timeZone });
        if (!r) throw new Error("no open to-do with that id");
        return describeReminder(r);
      },
    },
    "pa.reminder.cancel": {
      description: "Cancel a reminder; the to-do goes too unless keepTodo. payload: { id, keepTodo? }",
      validate(payload) {
        parse(ReminderCancel, payload);
      },
      async execute(payload, ctx) {
        const p = parse(ReminderCancel, payload);
        const r = await store.cancelReminder(p.id, vertical(ctx));
        if (!r) throw new Error("no open reminder with that id");
        if (!p.keepTodo) await store.deleteItem(p.id, vertical(ctx));
        return describeReminder(r);
      },
    },
    "pa.items.add": {
      description:
        "Add to-dos to the business's list, in an existing section list (a path like \"Accounting / VAT\"; an unknown one means the top) or at the top. payload: { list?, items: [{ text, due? (YYYY-MM-DD), remind? (YYYY-MM-DDTHH:MM), recurrence?, phone? }] }",
      validate(payload) {
        checkTodos(parse(ItemsAdd, payload).items, options.timeZone, options.now?.() ?? new Date());
      },
      async execute(payload, ctx) {
        const p = parse(ItemsAdd, payload);
        const added = await addTodos(store, { vertical: vertical(ctx), list: p.list, items: p.items }, { createdBy: "agent", taskId: ctx.taskId ?? null, timeZone: options.timeZone, now: options.now?.() });
        return `${missingNote(added.missing)}${added.items.length} added to ${added.section?.path ?? "the top of the list"}`;
      },
    },
    "pa.item.complete": {
      description: "Tick off a to-do item. payload: { id }",
      validate(payload) {
        parse(ById, payload);
      },
      async execute(payload, ctx) {
        const item = await store.setItemDone(parse(ById, payload).id, true, vertical(ctx));
        if (!item) throw new Error("no item with that id");
        return `${item.text} done`;
      },
    },
  };
}
