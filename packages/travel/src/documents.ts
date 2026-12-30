import { randomUUID } from "node:crypto";
import { addDays, addTodos, isDate, type PgPaStore } from "@cc/pa";
import type { DriveClient, DriveFile } from "./drive";
import { DriveError, driveIdOf, driveName, driveResourceKeyOf } from "./drive";

/**
 * Why no account could see a folder, account by account: Drive answers "not found" both when it
 * isn't shared with the account and when the sign-in hasn't allowed Drive, so say which.
 */
export function cantSeeFolder(why: { label: string; access: "all" | "read" | "own" | "gone" }[]): string {
  const lines = why.map(({ label, access }) =>
    access === "own"
      ? `${label} hasn't allowed the app into Drive yet: on the Accounts page press Connect on it again, and on Google's screen leave the Drive box ticked.`
      : access === "gone"
        ? `${label} isn't connected any more.`
        : `${label} can use Drive, but this folder isn't shared with it: check it was shared with ${label.includes("@") ? "this address" : "this account"}, not another of yours.`,
  );
  return `No connected Google account can see that folder. ${lines.join(" ")}`;
}
import type { CreatedBy, Trip, TripItem } from "./model";
import { isUuid, type Queryable, TravelInputError } from "./store";
import { tripFolderName } from "./folders";

export const DOCUMENT_KINDS = ["passport", "licence", "id-card", "insurance", "ghic", "visa", "vaccination", "other"] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export const DOCUMENT_LABELS: Record<DocumentKind, string> = {
  passport: "Passport",
  licence: "Driving licence",
  "id-card": "ID card",
  insurance: "Travel insurance",
  ghic: "GHIC / EHIC",
  visa: "Visa or travel authorisation",
  vaccination: "Vaccination record",
  other: "Document",
};

/** Where on Google Drive a kind of thing goes: an account, and a folder in it. */
export interface DriveLocation {
  accountId: string;
  folderId: string;
  folderName: string;
  /** "Travel/Documents" when the app made it; null when it was picked or linked. */
  path: string | null;
  webViewLink: string | null;
  how: "picked" | "created" | "linked";
}

export interface TravelSettings {
  /** Permanent documents (passports, licences…). */
  documents: DriveLocation | null;
  /** Each trip gets a folder in here. */
  trips: DriveLocation | null;
}

export interface TravelDocument {
  id: string;
  kind: DocumentKind;
  holder: string;
  label: string;
  numberLast4: string | null;
  issuer: string | null;
  issued: string | null;
  expires: string | null;
  notes: string;
  file: { name: string; mimeType: string; size: number | null; webLink: string | null; accountId: string; fileId: string } | null;
  reminderItemId: string | null;
  createdBy: CreatedBy;
  createdAt: string;
  updatedAt: string;
}

export interface TripFile {
  id: string;
  /** upload (from the trip page) | copy (of another Drive file) | note (a Google Doc an agent keeps). */
  kind: "upload" | "copy" | "note" | "summary";
  tripId: string;
  itemId: string | null;
  name: string;
  mimeType: string;
  size: number | null;
  webLink: string | null;
  accountId: string;
  fileId: string;
  createdAt: string;
}

export interface DocumentInput {
  kind?: DocumentKind;
  holder?: string;
  label?: string;
  /** Any form: only the last 4 letters or digits are kept. */
  number?: string | null;
  issuer?: string | null;
  issued?: string | null;
  expires?: string | null;
  notes?: string;
}

export interface Upload {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v == null ? null : String(v));
const date = (v: unknown) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));
const clean = (s: string | null | undefined) => (s == null ? null : s.trim() || null);

/** The last 4 letters or digits of a document number, which is all that is kept. */
export const last4 = (n: string | null | undefined) => {
  const chars = (n ?? "").replace(/[^A-Za-z0-9]/g, "");
  return chars ? chars.slice(-4).toUpperCase() : null;
};

function documentOf(r: any): TravelDocument {
  return {
    id: r.id,
    kind: r.kind,
    holder: r.holder,
    label: r.label,
    numberLast4: r.number_last4,
    issuer: r.issuer,
    issued: date(r.issued),
    expires: date(r.expires),
    notes: r.notes,
    file: r.drive_file_id
      ? { name: r.file_name, mimeType: r.mime_type, size: r.size, webLink: r.web_link, accountId: r.drive_account, fileId: r.drive_file_id }
      : null,
    reminderItemId: r.reminder_item_id,
    createdBy: r.created_by,
    createdAt: iso(r.created_at)!,
    updatedAt: iso(r.updated_at)!,
  };
}

function tripFileOf(r: any): TripFile {
  return {
    id: r.id,
    kind: r.kind ?? "upload",
    tripId: r.trip_id,
    itemId: r.item_id,
    name: r.name,
    mimeType: r.mime_type,
    size: r.size,
    webLink: r.web_link,
    accountId: r.drive_account,
    fileId: r.drive_file_id,
    createdAt: iso(r.created_at)!,
  };
}

function checkDocument(d: DocumentInput) {
  if (d.kind !== undefined && !DOCUMENT_KINDS.includes(d.kind)) throw new TravelInputError(`kind must be one of ${DOCUMENT_KINDS.join(", ")}`);
  if (d.holder !== undefined && !d.holder.trim()) throw new TravelInputError("say whose document it is");
  for (const [k, v] of [["issued", d.issued], ["expires", d.expires]] as const) {
    if (v != null && v !== "" && !isDate(v)) throw new TravelInputError(`${k} must be YYYY-MM-DD, got "${v}"`);
  }
}

// --- Checks for a trip ---

export interface DocumentCheck {
  level: "bad" | "warn" | "ok" | "info";
  text: string;
  /** Who it is about, when it is one person's. */
  holder?: string;
  documentId?: string;
}

const monthsBetween = (from: string, to: string) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / (30.44 * 86_400_000);
const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const fmt = (day: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" }).format(new Date(`${day}T12:00:00Z`));

/** The newest of a person's documents of a kind (latest expiry first, undated last). */
function best(docs: TravelDocument[], holder: string, kind: DocumentKind): TravelDocument | undefined {
  return docs.filter((d) => d.kind === kind && sameName(d.holder, holder)).sort((a, b) => (b.expires ?? "0").localeCompare(a.expires ?? "0"))[0];
}

/**
 * What to sort out before a trip, from the documents on file: passports that run out before
 * the return or too soon after it (many countries want 3 or 6 months left), a missing or
 * expired licence on a trip with driving, a GHIC or insurance that ends mid-trip. Rules vary by
 * country, so near-misses are warnings to check, not verdicts.
 */
export function documentChecks(trip: Pick<Trip, "travellers" | "tags" | "startDate" | "endDate">, items: Pick<TripItem, "kind">[], docs: TravelDocument[]): DocumentCheck[] {
  const tags = trip.tags.map((t) => t.toLowerCase());
  const abroad = tags.includes("abroad") || items.some((i) => i.kind === "flight" || i.kind === "ferry");
  const driving = tags.includes("driving") || items.some((i) => i.kind === "car");
  const back = trip.endDate ?? trip.startDate;
  const out: DocumentCheck[] = [];
  if (!trip.travellers.length) {
    out.push({ level: "info", text: "Add who's going to the trip to check their documents." });
    return out;
  }
  for (const who of trip.travellers) {
    if (abroad) {
      const p = best(docs, who, "passport");
      if (!p) out.push({ level: "warn", holder: who, text: `No passport on file for ${who}.` });
      else if (!p.expires || !back) out.push({ level: "info", holder: who, documentId: p.id, text: `${who}'s passport is on file${p.expires ? ` (expires ${fmt(p.expires)})` : ", with no expiry date"}.` });
      else if (p.expires < back) out.push({ level: "bad", holder: who, documentId: p.id, text: `${who}'s passport expires ${fmt(p.expires)}, before the trip ends.` });
      else if (monthsBetween(back, p.expires) < 6)
        out.push({ level: "warn", holder: who, documentId: p.id, text: `${who}'s passport expires ${fmt(p.expires)}, under 6 months after you're back: check the destination's entry rules.` });
      else out.push({ level: "ok", holder: who, documentId: p.id, text: `${who}'s passport is valid until ${fmt(p.expires)}.` });

      const g = best(docs, who, "ghic");
      if (g?.expires && trip.startDate && g.expires < (trip.endDate ?? trip.startDate))
        out.push({ level: "warn", holder: who, documentId: g.id, text: `${who}'s GHIC/EHIC expires ${fmt(g.expires)}, before the trip ends.` });
    }
    const v = docs.filter((d) => d.kind === "visa" && sameName(d.holder, who) && d.expires && trip.startDate && d.expires < (trip.endDate ?? trip.startDate));
    for (const d of v) out.push({ level: "bad", holder: who, documentId: d.id, text: `${who}'s ${d.label || "visa"} expires ${fmt(d.expires!)}, before the trip ends.` });
  }
  if (driving) {
    const drivers = trip.travellers.filter((who) => best(docs, who, "licence"));
    if (!drivers.length) out.push({ level: "warn", text: "This trip has driving, but no driving licence is on file." });
    for (const who of drivers) {
      const l = best(docs, who, "licence")!;
      if (l.expires && back && l.expires < back) out.push({ level: "bad", holder: who, documentId: l.id, text: `${who}'s driving licence expires ${fmt(l.expires)}, before the trip ends.` });
    }
  }
  if (abroad) {
    const cover = docs.filter((d) => d.kind === "insurance");
    if (!cover.length) out.push({ level: "warn", text: "No travel insurance on file." });
    else if (trip.startDate && back && !cover.some((d) => !d.expires || d.expires >= back))
      out.push({ level: "bad", text: `Travel insurance on file ends before ${fmt(back)}.` });
  }
  return out;
}

/** When to be reminded to renew: passports 9 months ahead (to beat the 6-month rule), others a month. */
export function renewalDay(kind: DocumentKind, expires: string): string {
  const months = kind === "passport" ? 9 : kind === "licence" || kind === "id-card" ? 2 : 1;
  const [y, m, d] = expires.split("-").map(Number) as [number, number, number];
  // The same day of the month, months earlier (the 31st becomes the month's last day).
  const first = new Date(Date.UTC(y, m - 1 - months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last))).toISOString().slice(0, 10);
}

// --- The service ---

export interface TravelDocumentsDeps {
  db: Queryable;
  pa: PgPaStore;
  /** A Drive client for a connected Google account, or null when there's no such account. */
  drive: (accountId: string) => DriveClient | null;
  /** The connected Google accounts' ids, to find the one a linked folder is shared with. */
  accountIds?: () => string[];
  /** How to name an account in messages (its email). */
  accountLabel?: (accountId: string) => string;
  timeZone: string;
  now?: () => Date;
}

/** Drive isn't set up, or the account is gone: the page says what to do. */
export class DriveSetupError extends TravelInputError {}

/**
 * Travel settings, permanent documents and trip files, with the files on Google Drive. The
 * database keeps what is needed to list and check them (and the Drive ids); the files stay on
 * Drive, read through the server when the app opens one.
 */
export class TravelDocuments {
  constructor(private readonly deps: TravelDocumentsDeps) {}

  private get db() {
    return this.deps.db;
  }

  // --- Settings ---

  async settings(): Promise<TravelSettings> {
    const { rows } = await this.db.query(`select key, value from travel_settings where key in ('documents', 'trips')`);
    const get = (k: string) => (rows.find((r) => r.key === k)?.value as DriveLocation | undefined) ?? null;
    return { documents: get("documents"), trips: get("trips") };
  }

  private client(accountId: string): DriveClient {
    const c = this.deps.drive(accountId);
    if (!c) throw new DriveSetupError("That Google account isn't connected any more: connect it on the Accounts page, or pick another in Settings, Travel");
    return c;
  }

  /**
   * Sets where one kind of thing goes: a folder picked in Google's picker (by id), or a path the
   * app makes in My Drive ("Travel/Documents"). The folder is checked on Drive before it's saved.
   */
  async setLocation(which: "documents" | "trips", to: { accountId: string; folderId?: string; link?: string; path?: string }): Promise<DriveLocation> {
    const drive = this.client(to.accountId);
    let folder: DriveFile | null;
    const linked = to.link?.trim() ? driveIdOf(to.link) : null;
    const key = to.link ? driveResourceKeyOf(to.link) : null;
    if (to.link?.trim() && !linked) throw new TravelInputError("That isn't a Google Drive folder link");
    const id = to.folderId ?? linked;
    if (id) {
      folder = await this.checkFolder(drive, id, to.link ? "link" : "pick", key, this.deps.accountLabel?.(to.accountId) ?? to.accountId);
      if (!folder.canAdd) throw new TravelInputError(`${folder.name} is read-only for that account: it needs to be able to add files there`);
    } else if (to.path?.trim()) folder = await drive.ensurePath(to.path);
    else throw new TravelInputError("Pick a folder, paste a folder link, or give a path such as Travel/Documents");
    const location: DriveLocation = {
      accountId: to.accountId,
      folderId: folder.id,
      folderName: folder.name,
      path: id ? null : to.path!.split("/").map((p) => p.trim()).filter(Boolean).join("/"),
      webViewLink: folder.webViewLink,
      how: to.folderId ? "picked" : linked ? "linked" : "created",
    };
    await this.db.query(
      `insert into travel_settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value, updated_at = now()`,
      [which, JSON.stringify(location)],
    );
    return location;
  }

  /** A folder by id, checked: there, not in the bin, and a folder. */
  private async checkFolder(drive: DriveClient, id: string, how: "link" | "pick", key: string | null = null, label = "That account"): Promise<DriveFile> {
    const folder = await drive.get(id, key);
    if (!folder || folder.trashed) {
      if (how === "pick") throw new TravelInputError("That folder can't be reached: pick it again");
      throw new TravelInputError(cantSeeFolder([{ label, access: await drive.driveAccess().catch(() => "own" as const) }]));
    }
    if (folder.mimeType !== "application/vnd.google-apps.folder") throw new TravelInputError("That's a file, not a folder");
    return folder;
  }

  async clearLocation(which: "documents" | "trips"): Promise<void> {
    await this.db.query(`delete from travel_settings where key = $1`, [which]);
  }

  // --- Permanent documents ---

  async list(): Promise<TravelDocument[]> {
    const { rows } = await this.db.query(`select * from travel_documents order by lower(holder), kind, expires desc nulls last`);
    return rows.map(documentOf);
  }

  async get(id: string): Promise<TravelDocument | null> {
    if (!isUuid(id)) return null;
    const { rows } = await this.db.query(`select * from travel_documents where id = $1`, [id]);
    return rows[0] ? documentOf(rows[0]) : null;
  }

  /** The Drive file's name: "Noah - Passport (expires 2031-03-12).pdf". */
  private fileName(d: Pick<TravelDocument, "holder" | "kind" | "label" | "expires">, original: string): string {
    const ext = /\.([A-Za-z0-9]{1,8})$/.exec(original)?.[1]?.toLowerCase();
    const what = d.label || DOCUMENT_LABELS[d.kind];
    return driveName(`${d.holder} - ${what}${d.expires ? ` (expires ${d.expires})` : ""}${ext ? `.${ext}` : ""}`);
  }

  private async documentsFolder(): Promise<{ location: DriveLocation; drive: DriveClient }> {
    const location = (await this.settings()).documents;
    if (!location) throw new DriveSetupError("Choose where documents go on Google Drive first (Settings, Travel)");
    return { location, drive: this.client(location.accountId) };
  }

  async create(input: DocumentInput & { kind: DocumentKind; holder: string }, file: Upload | null, createdBy: CreatedBy): Promise<TravelDocument> {
    checkDocument(input);
    // Upload first: a document whose file didn't reach Drive isn't saved half-way.
    const id = randomUUID();
    const base = { holder: input.holder.trim(), kind: input.kind, label: input.label?.trim() ?? "", expires: clean(input.expires) };
    const stored = file ? await this.store(base, file) : null;
    await this.db.query(
      `insert into travel_documents (id, kind, holder, label, number_last4, issuer, issued, expires, notes, drive_account, drive_file_id, file_name, mime_type, size, web_link, created_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [
        id,
        base.kind,
        base.holder,
        base.label,
        last4(input.number),
        clean(input.issuer),
        clean(input.issued),
        base.expires,
        input.notes ?? "",
        stored?.accountId ?? null,
        stored?.file.id ?? null,
        stored?.file.name ?? null,
        stored ? file!.mimeType : null,
        stored ? file!.bytes.length : null,
        stored?.file.webViewLink ?? null,
        createdBy,
      ],
    );
    await this.syncReminder(id);
    return (await this.get(id))!;
  }

  private async store(d: Pick<TravelDocument, "holder" | "kind" | "label" | "expires">, file: Upload) {
    const { location, drive } = await this.documentsFolder();
    const f = await drive.upload(location.folderId, this.fileName(d, file.name), file.mimeType, file.bytes);
    return { accountId: location.accountId, file: f };
  }

  /** Changes a document; a new file replaces the old one on Drive (the old goes to Drive's bin). */
  async update(id: string, patch: DocumentInput, file: Upload | null): Promise<TravelDocument | null> {
    checkDocument(patch);
    const current = await this.get(id);
    if (!current) return null;
    const next = {
      kind: patch.kind ?? current.kind,
      holder: patch.holder?.trim() ?? current.holder,
      label: patch.label !== undefined ? patch.label.trim() : current.label,
      expires: patch.expires !== undefined ? clean(patch.expires) : current.expires,
    };
    const cols: Record<string, unknown> = {
      kind: next.kind,
      holder: next.holder,
      label: next.label,
      expires: next.expires,
    };
    if (patch.number !== undefined) cols.number_last4 = last4(patch.number);
    if (patch.issuer !== undefined) cols.issuer = clean(patch.issuer);
    if (patch.issued !== undefined) cols.issued = clean(patch.issued);
    if (patch.notes !== undefined) cols.notes = patch.notes;
    if (file) {
      const stored = await this.store(next, file);
      Object.assign(cols, { drive_account: stored.accountId, drive_file_id: stored.file.id, file_name: stored.file.name, mime_type: file.mimeType, size: file.bytes.length, web_link: stored.file.webViewLink });
      if (current.file) await this.deps.drive(current.file.accountId)?.trash(current.file.fileId).catch(() => undefined);
    } else if (current.file && (next.holder !== current.holder || next.kind !== current.kind || next.label !== current.label || next.expires !== current.expires)) {
      // Keep the Drive file's name in step ("Noah - Passport (expires …)").
      const renamed = await this.deps.drive(current.file.accountId)?.rename(current.file.fileId, this.fileName(next, current.file.name)).catch(() => null);
      if (renamed) cols.file_name = renamed.name;
    }
    const keys = Object.keys(cols);
    await this.db.query(`update travel_documents set ${keys.map((k, n) => `${k} = $${n + 2}`).join(", ")}, updated_at = now() where id = $1`, [id, ...keys.map((k) => cols[k])]);
    await this.syncReminder(id);
    return this.get(id);
  }

  /** Removes a document; its file goes to Drive's bin unless `keepFile`. */
  async remove(id: string, opts: { keepFile?: boolean } = {}): Promise<boolean> {
    const d = await this.get(id);
    if (!d) return false;
    if (d.file && !opts.keepFile) await this.deps.drive(d.file.accountId)?.trash(d.file.fileId);
    if (d.reminderItemId) await this.deps.pa.deleteItem(d.reminderItemId, "personal").catch(() => false);
    await this.db.query(`delete from travel_documents where id = $1`, [id]);
    return true;
  }

  /** The file's bytes from Drive, to show in the app. */
  async download(file: { accountId: string; fileId: string }): Promise<Response> {
    return this.client(file.accountId).download(file.fileId);
  }

  /**
   * A renewal to-do with a reminder on the personal list ("Travel documents"), at renewalDay:
   * remade when the expiry changes, removed when there is none. Past dates remind tomorrow.
   */
  private async syncReminder(id: string): Promise<void> {
    const d = (await this.get(id))!;
    if (d.reminderItemId) await this.deps.pa.deleteItem(d.reminderItemId, "personal").catch(() => false);
    let itemId: string | null = null;
    if (d.expires) {
      const now = this.deps.now?.() ?? new Date();
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: this.deps.timeZone }).format(now);
      if (d.expires >= today) {
        const day = renewalDay(d.kind, d.expires);
        const when = day > today ? day : addDays(today, 1);
        const what = d.label || DOCUMENT_LABELS[d.kind].toLowerCase();
        // addTodos only files into sections that exist: make this one first.
        await this.deps.pa.ensureList("personal", "Travel documents");
        const { items } = await addTodos(
          this.deps.pa,
          { vertical: "personal", list: "Travel documents", items: [{ text: `Renew ${d.holder}'s ${what} (expires ${fmt(d.expires)})`, due: d.expires, remind: `${when}T09:00` }] },
          { createdBy: "agent", timeZone: this.deps.timeZone, now },
        );
        itemId = items[0]?.id ?? null;
      }
    }
    await this.db.query(`update travel_documents set reminder_item_id = $2 where id = $1`, [id, itemId]);
  }

  // --- Trip files ---

  async tripFiles(tripId: string): Promise<TripFile[]> {
    if (!isUuid(tripId)) return [];
    const { rows } = await this.db.query(`select * from trip_files where trip_id = $1 order by created_at`, [tripId]);
    return rows.map(tripFileOf);
  }

  async tripFile(id: string): Promise<TripFile | null> {
    if (!isUuid(id)) return null;
    const { rows } = await this.db.query(`select * from trip_files where id = $1`, [id]);
    return rows[0] ? tripFileOf(rows[0]) : null;
  }

  /** The trip's Drive folder, made in the trips location the first time ("2026-12 Lisbon at Easter"). */
  async tripFolder(trip: Trip): Promise<{ accountId: string; folderId: string; link: string | null }> {
    return (await this.folderOf(trip, false))!;
  }

  /**
   * The same for a sync nobody asked for: null when the trip has no folder and doesn't get one by
   * itself. Dave can unlink a folder while a sync is under way, so that is checked again as the
   * new folder is saved, not only when the sync starts.
   */
  async tripFolderByItself(trip: Trip): Promise<{ accountId: string; folderId: string; link: string | null } | null> {
    return this.folderOf(trip, true);
  }

  private async folderOf(trip: Trip, byItself: boolean): Promise<{ accountId: string; folderId: string; link: string | null } | null> {
    const { rows } = await this.db.query(`select drive_account, drive_folder_id, drive_folder_link, drive_folder_how, drive_auto from trips where id = $1`, [trip.id]);
    const r = rows[0];
    if (r?.drive_folder_id) {
      const drive = this.deps.drive(r.drive_account);
      const still = drive ? await drive.get(r.drive_folder_id).catch(() => null) : null;
      if (still && !still.trashed) return { accountId: r.drive_account, folderId: r.drive_folder_id, link: r.drive_folder_link };
      // A folder Dave linked is his to fix: never quietly replaced with a new one.
      if (r.drive_folder_how === "linked") throw new TravelInputError("The trip's linked Drive folder can't be reached any more (unshared, or in the bin): link it again or unlink it in the trip's details");
    } else if (byItself && !r?.drive_auto) return null;
    const location = (await this.settings()).trips;
    if (!location) throw new DriveSetupError("Choose where trip folders go on Google Drive first (Settings, Travel)");
    const drive = this.client(location.accountId);
    const name = tripFolderName(trip);
    const folder = await drive.ensureFolder(location.folderId, name);
    // Only if the trip's folder didn't change meanwhile (Dave linked one, say); otherwise use that.
    const { rowCount } = await this.db.query(
      `update trips set drive_account = $2, drive_folder_id = $3, drive_folder_link = $4, drive_folder_name = $5, drive_folder_how = 'created', drive_folder_writable = true,
         summary_doc_id = null, summary_hash = null
       where id = $1 and drive_folder_id is not distinct from $6 and (drive_folder_id is not null or drive_auto or not $7::boolean)`,
      [trip.id, location.accountId, folder.id, folder.webViewLink, folder.name, r?.drive_folder_id ?? null, byItself],
    );
    if (!rowCount) return this.folderOf(trip, byItself);
    return { accountId: location.accountId, folderId: folder.id, link: folder.webViewLink };
  }

  /** Where a trip's folder is (or null): what it is called, how it came to be, and whether the summary can be written there. */
  async tripFolderInfo(tripId: string): Promise<{ accountId: string; folderId: string; link: string | null; name: string | null; how: "created" | "linked"; writable: boolean } | null> {
    if (!isUuid(tripId)) return null;
    const { rows } = await this.db.query(`select drive_account, drive_folder_id, drive_folder_link, drive_folder_name, drive_folder_how, drive_folder_writable from trips where id = $1`, [tripId]);
    const r = rows[0];
    if (!r?.drive_folder_id) return null;
    return { accountId: r.drive_account, folderId: r.drive_folder_id, link: r.drive_folder_link, name: r.drive_folder_name, how: r.drive_folder_how === "linked" ? "linked" : "created", writable: r.drive_folder_writable !== false };
  }

  /**
   * Uses a folder Dave already has (any folder a connected Google account can see: one a friend
   * shared, say) as the trip's folder, from its link. With no account given, the first that can
   * see it. It's never renamed; when the account can't add files there, nothing is written to it.
   */
  async linkTripFolder(trip: Trip, link: string, accountId?: string | null): Promise<{ name: string; link: string | null; writable: boolean; accountId: string }> {
    const id = driveIdOf(link);
    if (!id) throw new TravelInputError("That isn't a Google Drive folder link");
    const key = driveResourceKeyOf(link);
    const ids = accountId ? [accountId] : (this.deps.accountIds?.() ?? []);
    if (!ids.length) throw new DriveSetupError("No Google account is connected (Accounts page)");
    let found: { accountId: string; folder: DriveFile } | null = null;
    // Why each account couldn't, so the message says what to do.
    const why: { label: string; access: "all" | "read" | "own" | "gone" }[] = [];
    for (const a of ids) {
      const drive = this.deps.drive(a);
      const label = this.deps.accountLabel?.(a) ?? a;
      if (!drive) {
        why.push({ label, access: "gone" });
        continue;
      }
      const folder = await drive.get(id, key).catch((err) => {
        if (err instanceof DriveError && (err.status === 403 || err.status === 404)) return null;
        throw err;
      });
      if (folder && !folder.trashed) {
        found = { accountId: a, folder };
        if (folder.canAdd) break;
      } else why.push({ label, access: await drive.driveAccess().catch(() => "own" as const) });
    }
    if (!found) throw new TravelInputError(cantSeeFolder(why));
    if (found.folder.mimeType !== "application/vnd.google-apps.folder") throw new TravelInputError("That's a file, not a folder");
    await this.db.query(
      `update trips set drive_account = $2, drive_folder_id = $3, drive_folder_link = $4, drive_folder_name = $5, drive_folder_how = 'linked',
         drive_folder_writable = $6, summary_doc_id = null, summary_doc_link = null, summary_hash = null, summary_synced_at = null where id = $1`,
      [trip.id, found.accountId, found.folder.id, found.folder.webViewLink, found.folder.name, found.folder.canAdd],
    );
    return { name: found.folder.name, link: found.folder.webViewLink, writable: found.folder.canAdd, accountId: found.accountId };
  }

  /** Forgets the trip's folder (the folder and what's in it stay on Drive); no new one is made by itself. */
  async unlinkTripFolder(tripId: string): Promise<void> {
    if (!isUuid(tripId)) return;
    await this.db.query(
      `update trips set drive_account = null, drive_folder_id = null, drive_folder_link = null, drive_folder_name = null, drive_folder_how = null,
         drive_folder_writable = null, drive_auto = false, summary_doc_id = null, summary_doc_link = null, summary_hash = null, summary_synced_at = null where id = $1`,
      [tripId],
    );
  }

  async addTripFile(trip: Trip, file: Upload, createdBy: CreatedBy, itemId: string | null = null): Promise<TripFile> {
    const folder = await this.tripFolder(trip);
    const f = await this.client(folder.accountId).upload(folder.folderId, file.name, file.mimeType, file.bytes);
    const id = randomUUID();
    await this.db.query(
      `insert into trip_files (id, trip_id, item_id, name, mime_type, size, drive_account, drive_file_id, web_link, created_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [id, trip.id, itemId && isUuid(itemId) ? itemId : null, f.name, file.mimeType, file.bytes.length, folder.accountId, f.id, f.webViewLink, createdBy],
    );
    return (await this.tripFile(id))!;
  }

  async removeTripFile(id: string, opts: { keepFile?: boolean } = {}): Promise<boolean> {
    const f = await this.tripFile(id);
    if (!f) return false;
    if (!opts.keepFile) await this.deps.drive(f.accountId)?.trash(f.fileId);
    await this.db.query(`delete from trip_files where id = $1`, [id]);
    return true;
  }
}
