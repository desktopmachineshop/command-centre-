import { createHash, randomUUID } from "node:crypto";
import type { TodoItem } from "@cc/pa";
import { type DocumentCheck, documentChecks, type TravelDocuments, type TripFile } from "./documents";
import { type DriveClient, DriveError, driveIdOf } from "./drive";
import { type CreatedBy, ITEM_KINDS, itineraryDays, type PackingItem, type Trip, type TripItem, tripNights } from "./model";
import type { TravelOps } from "./ops";
import { isUuid, type Queryable, TravelInputError } from "./store";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const fmtDay = (day: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date(`${day}T12:00:00Z`));
const short = (day: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(`${day}T12:00:00Z`));
const time = (local: string | null) => (local ? local.slice(11, 16) : "");
const zone = (tz: string | null) => (tz ? tz.split("/").pop()!.replace(/_/g, " ") : "");
const KIND_LABEL: Record<(typeof ITEM_KINDS)[number], string> = {
  flight: "Flight",
  train: "Train",
  ferry: "Ferry",
  bus: "Bus",
  car: "Car",
  stay: "Stay",
  activity: "Activity",
  food: "Food",
  note: "Note",
};

/** The trip folder's name, month first so the folders sort by date: "2027-03 Lisbon at Easter". */
export const tripFolderName = (t: Pick<Trip, "title" | "startDate">) => `${t.startDate ? `${t.startDate.slice(0, 7)} ` : ""}${t.title}`;

export interface SummaryInput {
  trip: Trip;
  items: TripItem[];
  packing: PackingItem[];
  jobs: TodoItem[];
  checks: DocumentCheck[];
  files: TripFile[];
}

function itemHtml(i: TripItem): string {
  const when = i.startLocal ? `${time(i.startLocal)}${i.endLocal && i.endLocal.slice(0, 10) === i.startLocal.slice(0, 10) ? `–${time(i.endLocal)}` : ""} ` : "";
  const where = i.place && i.toPlace ? `${i.place} → ${i.toPlace}` : (i.place ?? i.toPlace ?? "");
  const away = i.startTz && i.startTz !== "Europe/London" ? ` (${zone(i.startTz)} time)` : "";
  const lands = i.endLocal && i.endTz && i.startTz && i.endTz !== i.startTz ? `, arrives ${i.endLocal.slice(0, 10) !== i.startLocal?.slice(0, 10) ? `${short(i.endLocal.slice(0, 10))} ` : ""}${time(i.endLocal)} ${zone(i.endTz)} time` : "";
  const checkout = i.kind === "stay" && i.endLocal ? `, check out ${short(i.endLocal.slice(0, 10))}${time(i.endLocal) !== "00:00" ? ` ${time(i.endLocal)}` : ""}` : "";
  const extra = [
    i.status === "booked" ? "booked" : i.status === "idea" ? "idea" : null,
    i.bookingRef ? `ref <b>${esc(i.bookingRef)}</b>` : null,
    i.provider ? esc(i.provider) : null,
    i.routeKm != null && i.routeState === "found" ? `${Math.round(i.routeKm)} km${i.routeMinutes != null ? `, about ${i.routeMinutes} min` : ""}` : null,
  ].filter(Boolean);
  return `<li><b>${esc(when)}${esc(KIND_LABEL[i.kind])}: ${esc(i.title)}</b>${esc(away)}${where ? ` · ${esc(where)}` : ""}${esc(lands)}${esc(checkout)}${extra.length ? ` · ${extra.join(" · ")}` : ""}${i.notes ? `<br><i>${esc(i.notes)}</i>` : ""}</li>`;
}

/**
 * The trip as one page, for its Google Doc: dates and who's going, the itinerary by day, the
 * bookings with their references, what's left to do, packing progress, document checks and the
 * files in the folder. Plain HTML that Drive turns into a Doc.
 */
export function tripSummaryHtml({ trip, items, packing, jobs, checks, files }: SummaryInput): string {
  const nights = tripNights(trip);
  const { days, undated } = itineraryDays(trip, items);
  const booked = items.filter((i) => i.bookingRef || i.status === "booked");
  const open = jobs.filter((j) => !j.done);
  const packed = packing.filter((p) => p.packed).length;
  const out: string[] = [`<h1>${esc(trip.title)}</h1>`];
  out.push(
    `<p>${[
      trip.destination ? esc(trip.destination) : null,
      trip.startDate ? `${esc(fmtDay(trip.startDate))}${trip.endDate && trip.endDate !== trip.startDate ? ` to ${esc(fmtDay(trip.endDate))}` : ""}${nights ? ` (${nights} night${nights === 1 ? "" : "s"})` : ""}` : "No dates yet",
      trip.travellers.length ? `Going: ${esc(trip.travellers.join(", "))}` : null,
    ]
      .filter(Boolean)
      .join("<br>")}</p>`,
  );
  if (trip.notes) out.push(`<p><i>${esc(trip.notes)}</i></p>`);
  out.push("<h2>Itinerary</h2>");
  if (!days.length && !undated.length) out.push("<p>Nothing planned yet.</p>");
  for (const d of days) {
    out.push(`<h3>${esc(fmtDay(d.day))}</h3>`);
    const lines = [...(d.staying ? [`<li>Staying at ${esc(d.staying.title)}${d.staying.place ? `, ${esc(d.staying.place)}` : ""}</li>`] : []), ...d.items.map(itemHtml)];
    out.push(lines.length ? `<ul>${lines.join("")}</ul>` : "<p>Free day.</p>");
  }
  if (undated.length) out.push("<h3>No date yet</h3>", `<ul>${undated.map(itemHtml).join("")}</ul>`);
  if (booked.length) {
    out.push(
      "<h2>Bookings</h2>",
      `<table><tr><th>What</th><th>When</th><th>With</th><th>Reference</th></tr>${booked
        .map((i) => `<tr><td>${esc(i.title)}</td><td>${esc(i.startLocal ? `${short(i.startLocal.slice(0, 10))} ${time(i.startLocal)}` : i.day ? short(i.day) : "")}</td><td>${esc(i.provider ?? "")}</td><td>${esc(i.bookingRef ?? "")}</td></tr>`)
        .join("")}</table>`,
    );
  }
  out.push("<h2>Before we go</h2>");
  out.push(open.length ? `<ul>${open.map((j) => `<li>${esc(j.text)}${j.dueDate ? ` (by ${esc(short(j.dueDate))})` : ""}</li>`).join("")}</ul>` : jobs.length ? "<p>All done.</p>" : "<p>Nothing on the list.</p>");
  if (packing.length) out.push("<h2>Packing</h2>", `<p>${packed} of ${packing.length} packed.</p>`);
  const flagged = checks.filter((c) => c.level === "bad" || c.level === "warn");
  if (checks.length) {
    out.push("<h2>Documents</h2>", `<ul>${(flagged.length ? flagged : checks).map((c) => `<li>${c.level === "bad" ? "✗ " : c.level === "warn" ? "! " : "✓ "}${esc(c.text)}</li>`).join("")}</ul>`);
  }
  const others = files.filter((f) => f.kind !== "summary");
  if (others.length) out.push("<h2>In this folder</h2>", `<ul>${others.map((f) => `<li>${f.webLink ? `<a href="${esc(f.webLink)}">${esc(f.name)}</a>` : esc(f.name)}</li>`).join("")}</ul>`);
  out.push(`<p><i>Kept up to date by Command Centre from the trip. Changes made in this document are overwritten; keep your own notes in another document in this folder.</i></p>`);
  return out.join("\n");
}

/** Markdown-ish notes (headings, lists, bold, links, paragraphs) to HTML for a Google Doc. */
export function notesToHtml(md: string): string {
  const inline = (s: string) =>
    esc(s)
      .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');
  const out: string[] = [];
  let list: "ul" | "ol" | null = null;
  const close = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  for (const raw of md.replace(/\r/g, "").split("\n")) {
    const line = raw.trimEnd();
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    const ul = /^\s*[-*]\s+(.*)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (h) {
      close();
      out.push(`<h${h[1]!.length}>${inline(h[2]!)}</h${h[1]!.length}>`);
    } else if (ul || ol) {
      const want = ul ? "ul" : "ol";
      if (list !== want) {
        close();
        out.push(`<${want}>`);
        list = want;
      }
      out.push(`<li>${inline((ul ?? ol)![1]!)}</li>`);
    } else if (!line.trim()) close();
    else {
      close();
      out.push(`<p>${inline(line)}</p>`);
    }
  }
  close();
  return out.join("\n");
}

export interface TripFoldersDeps {
  db: Queryable;
  ops: TravelOps;
  documents: TravelDocuments;
  drive: (accountId: string) => DriveClient | null;
  /** Clients for every connected Google account, to read a file to copy (it may be shared with any of them). */
  readers?: () => DriveClient[];
  log?: (line: string) => void;
  /** How long to wait after a change before writing (changes come in bursts). */
  delayMs?: number;
}

/**
 * Keeps every active trip's Drive folder up to date: made when the trip is, renamed with it, and
 * holding a "Trip summary" Google Doc rewritten whenever the trip changes (only when it did).
 * Also what agents use to put files and notes there. Does nothing until Trip folders are set.
 */
export class TripFolders {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> = Promise.resolve();

  constructor(private readonly deps: TripFoldersDeps) {}

  /** Something changed: sync soon (several changes together make one sync). */
  schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.sweep();
    }, this.deps.delayMs ?? 5000);
    this.timer.unref?.();
  }

  /** Syncs every trip not done yet, one sync at a time; resolves when this one is done. */
  sweep(): Promise<void> {
    this.running = this.running.then(() => this.syncAll().catch((err) => this.deps.log?.(`[travel] keeping trip folders up to date failed: ${(err as Error).message}`)));
    return this.running;
  }

  private async syncAll() {
    const location = (await this.deps.documents.settings()).trips;
    // Trips with a folder (made or linked), and new trips, which get one made.
    const { rows } = await this.deps.db.query(`select id from trips where status <> 'done' and (drive_folder_id is not null or drive_auto)`);
    const wanted = new Set(rows.map((r) => r.id as string));
    for (const trip of await this.deps.ops.store.listTrips()) {
      if (!wanted.has(trip.id)) continue;
      const info = await this.deps.documents.tripFolderInfo(trip.id);
      if (!info && !location) continue;
      try {
        await this.sync(trip);
      } catch (err) {
        this.deps.log?.(`[travel] trip folder for "${trip.title}": ${(err as Error).message}`);
      }
    }
  }

  /**
   * One trip: its folder made (or renamed), and its summary rewritten if anything in it changed.
   * A folder is made only for a trip that gets one by itself (new trips), or with `create` (an
   * agent asked for the trip's folder); never for one Dave unlinked or set up before.
   */
  async sync(trip: Trip, opts: { create?: boolean } = {}): Promise<{ folderLink: string | null; summaryLink: string | null; wrote: boolean }> {
    const { rows: now } = await this.deps.db.query(`select drive_folder_id, drive_auto from trips where id = $1`, [trip.id]);
    if (!now[0] || (!now[0].drive_folder_id && !now[0].drive_auto && !opts.create)) return { folderLink: null, summaryLink: null, wrote: false };
    const { store } = this.deps.ops;
    const [items, packing, jobs, docs, files] = await Promise.all([
      store.listItems(trip.id),
      store.listPacking(trip.id),
      this.deps.ops.jobs(trip),
      this.deps.documents.list(),
      this.deps.documents.tripFiles(trip.id),
    ]);
    const html = tripSummaryHtml({ trip, items, packing, jobs, checks: documentChecks(trip, items, docs), files });
    const name = tripFolderName(trip);
    const hash = createHash("sha256").update(`${name}\n${html}`).digest("hex");
    const { rows } = await this.deps.db.query(`select drive_folder_id, drive_folder_link, drive_folder_name, summary_doc_id, summary_doc_link, summary_hash from trips where id = $1`, [trip.id]);
    const row = rows[0] ?? {};
    if (row.drive_folder_id && row.summary_doc_id && row.summary_hash === hash) return { folderLink: row.drive_folder_link, summaryLink: row.summary_doc_link, wrote: false };
    const folder = opts.create ? await this.deps.documents.tripFolder(trip) : await this.deps.documents.tripFolderByItself(trip);
    if (!folder) return { folderLink: null, summaryLink: null, wrote: false }; // unlinked since the check above
    const info = await this.deps.documents.tripFolderInfo(trip.id);
    // A linked folder the account can only read: nothing is written there.
    if (info && !info.writable) return { folderLink: folder.link, summaryLink: null, wrote: false };
    const drive = this.deps.drive(folder.accountId);
    if (!drive) throw new TravelInputError("The trip folder's Google account isn't connected any more");
    // Only folders the app made follow the trip's name; a linked one is Dave's (or a friend's) to name.
    if (info?.how === "created" && row.drive_folder_name && row.drive_folder_name !== name && folder.folderId === row.drive_folder_id) await drive.rename(folder.folderId, name).catch(() => null);
    // A new folder (the old one went to the bin) needs a new summary too.
    const existing = folder.folderId === row.drive_folder_id ? row.summary_doc_id : null;
    let doc;
    try {
      doc = await drive.putDoc(folder.folderId, `${trip.title}: trip summary`, html, existing);
    } catch (err) {
      if (!(existing && err instanceof DriveError && err.status === 404)) throw err;
      doc = await drive.putDoc(folder.folderId, `${trip.title}: trip summary`, html, null);
    }
    // Only while it is still the trip's folder: it may have been unlinked, or another linked, meanwhile.
    await this.deps.db.query(
      `update trips set drive_folder_name = case when drive_folder_how = 'linked' then drive_folder_name else $2 end, summary_doc_id = $3, summary_doc_link = $4,
         summary_hash = $5, summary_synced_at = now() where id = $1 and drive_folder_id = $6`,
      [trip.id, name, doc.id, doc.webViewLink, hash, folder.folderId],
    );
    return { folderLink: folder.link, summaryLink: doc.webViewLink, wrote: true };
  }

  /** The trip's folder and summary, for the page and agents. */
  async links(tripId: string): Promise<{
    folder: string | null;
    folderName: string | null;
    how: "created" | "linked" | null;
    writable: boolean;
    accountId: string | null;
    summary: string | null;
    syncedAt: string | null;
  }> {
    const none = { folder: null, folderName: null, how: null, writable: true, accountId: null, summary: null, syncedAt: null };
    if (!isUuid(tripId)) return none;
    const { rows } = await this.deps.db.query(`select drive_folder_link, drive_folder_name, drive_folder_how, drive_folder_writable, drive_account, summary_doc_link, summary_synced_at from trips where id = $1`, [tripId]);
    const r = rows[0];
    if (!r) return none;
    return {
      folder: r.drive_folder_link ?? null,
      folderName: r.drive_folder_name ?? null,
      how: r.drive_folder_link ? (r.drive_folder_how === "linked" ? "linked" : "created") : null,
      writable: r.drive_folder_writable !== false,
      accountId: r.drive_account ?? null,
      summary: r.summary_doc_link ?? null,
      syncedAt: r.summary_synced_at ? new Date(r.summary_synced_at).toISOString() : null,
    };
  }

  /**
   * Puts a copy of a Drive file (a link or id: a booking in a folder someone shared, say) in the
   * trip's folder. Drive copies it directly when the trip folders' account can read it;
   * otherwise it's read with whichever connected account can, and uploaded.
   */
  private async writableFolder(trip: Trip) {
    const folder = await this.deps.documents.tripFolder(trip);
    const info = await this.deps.documents.tripFolderInfo(trip.id);
    if (info && !info.writable) throw new TravelInputError(`The trip's folder (${info.name ?? "linked"}) is read-only for its Google account, so nothing can be saved in it`);
    return folder;
  }

  async saveCopy(trip: Trip, linkOrId: string, name: string | null, createdBy: CreatedBy): Promise<TripFile> {
    const id = driveIdOf(linkOrId);
    if (!id) throw new TravelInputError("That isn't a Google Drive link or file id");
    const folder = await this.writableFolder(trip);
    const drive = this.deps.drive(folder.accountId)!;
    let copied;
    try {
      copied = await drive.copy(id, folder.folderId, name ?? undefined);
    } catch (err) {
      if (!(err instanceof DriveError && (err.status === 403 || err.status === 404))) throw err;
      copied = null;
    }
    let mimeType: string;
    let size: number | null;
    if (copied) {
      mimeType = copied.mimeType;
      size = copied.size;
    } else {
      // Another account can see it: read it there, upload it here.
      let found: { client: DriveClient; meta: NonNullable<Awaited<ReturnType<DriveClient["describe"]>>> } | null = null;
      for (const client of this.deps.readers?.() ?? []) {
        const meta = await client.describe(id).catch(() => null);
        if (meta && !meta.trashed) {
          found = { client, meta };
          break;
        }
      }
      if (!found) throw new TravelInputError("None of the connected Google accounts can read that file");
      if (found.meta.mimeType.startsWith("application/vnd.google-apps.")) {
        throw new TravelInputError(`${found.meta.name} is a Google ${found.meta.mimeType.split(".").pop()} shared with another account: it can only be copied by the account it's shared with. Set that account for Trip folders in Settings, Travel, or download it as a PDF first`);
      }
      const bytes = new Uint8Array(await (await found.client.download(id)).arrayBuffer());
      mimeType = found.meta.mimeType;
      size = bytes.length;
      copied = await drive.upload(folder.folderId, name ?? found.meta.name, mimeType, bytes);
    }
    return this.record(trip.id, { name: copied.name, mimeType, size, accountId: folder.accountId, fileId: copied.id, webLink: copied.webViewLink, kind: "copy" }, createdBy);
  }

  /** A note (markdown-ish text) as a Google Doc in the trip's folder; the same title updates it. */
  async writeNote(trip: Trip, title: string, text: string, createdBy: CreatedBy): Promise<TripFile> {
    if (!title.trim()) throw new TravelInputError("A note needs a title");
    const folder = await this.writableFolder(trip);
    const drive = this.deps.drive(folder.accountId)!;
    const { rows } = await this.deps.db.query(`select * from trip_files where trip_id = $1 and kind = 'note' and lower(name) = lower($2) limit 1`, [trip.id, title.trim()]);
    const existing = rows[0];
    const html = `<h1>${esc(title.trim())}</h1>\n${notesToHtml(text)}`;
    let doc;
    try {
      doc = await drive.putDoc(folder.folderId, title.trim(), html, existing?.drive_file_id ?? null);
    } catch (err) {
      if (!(existing && err instanceof DriveError && err.status === 404)) throw err;
      doc = await drive.putDoc(folder.folderId, title.trim(), html, null);
    }
    if (existing) {
      await this.deps.db.query(`update trip_files set drive_file_id = $2, web_link = $3, drive_account = $4 where id = $1`, [existing.id, doc.id, doc.webViewLink, folder.accountId]);
      this.schedule();
      return (await this.deps.documents.tripFile(existing.id))!;
    }
    return this.record(trip.id, { name: title.trim(), mimeType: "application/vnd.google-apps.document", size: null, accountId: folder.accountId, fileId: doc.id, webLink: doc.webViewLink, kind: "note" }, createdBy);
  }

  private async record(tripId: string, f: { name: string; mimeType: string; size: number | null; accountId: string; fileId: string; webLink: string | null; kind: string }, createdBy: CreatedBy): Promise<TripFile> {
    const id = randomUUID();
    await this.deps.db.query(
      `insert into trip_files (id, trip_id, name, mime_type, size, drive_account, drive_file_id, web_link, created_by, kind) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [id, tripId, f.name, f.mimeType, f.size, f.accountId, f.fileId, f.webLink, createdBy, f.kind],
    );
    this.schedule();
    return (await this.deps.documents.tripFile(id))!;
  }
}
