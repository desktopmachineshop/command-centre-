import type { PgPaStore } from "@cc/pa";
import type pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createTravelMcpServer, DriveClient, notesToHtml, type PgTravelStore, TravelDocuments, TripFolders, type TravelOps, tripSummaryHtml } from "../src";
import { DB_URL, freshOps } from "./db";
import { FakeDrive } from "./fake-drive";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

describe("notes and summaries as HTML", () => {
  it("turns notes into headings, lists, bold and links, and escapes the rest", () => {
    expect(notesToHtml("# Ideas\n- **Pena** palace\n- [Tram 28](https://example.com/t)\n\n1. one\n<script>x</script>")).toBe(
      ['<h1>Ideas</h1>', "<ul>", "<li><b>Pena</b> palace</li>", '<li><a href="https://example.com/t">Tram 28</a></li>', "</ul>", "<ol>", "<li>one</li>", "</ol>", "<p>&lt;script&gt;x&lt;/script&gt;</p>"].join("\n"),
    );
  });
});

describe.skipIf(!DB_URL)("trip folders on Drive", () => {
  let pool: pg.Pool;
  let store: PgTravelStore;
  let pa: PgPaStore;
  let ops: TravelOps;
  let fake: FakeDrive;
  let docs: TravelDocuments;
  let folders: TripFolders;
  const now = new Date("2027-03-01T09:00:00Z");
  const client = (all: boolean) => new DriveClient({ clientId: "c", clientSecret: "s", refreshToken: all ? "other" : "home" }, { fetch: fake.fetchFor(all) });

  beforeEach(async () => {
    await pool?.end();
    ({ pool, store, pa, ops } = await freshOps(now));
    fake = new FakeDrive();
    docs = new TravelDocuments({ db: pool, pa, timeZone: "Europe/London", now: () => now, drive: (id) => (id === "home" ? client(false) : null) });
    folders = new TripFolders({ db: pool, ops, documents: docs, drive: (id) => (id === "home" ? client(false) : null), readers: () => [client(false), client(true)], delayMs: 0 });
  });
  afterAll(async () => {
    await pool?.end();
  });

  const setUp = async () => {
    const trips = fake.addFolder("Trips");
    await docs.setLocation("trips", { accountId: "home", folderId: trips });
    return trips;
  };
  const docText = (id: string) => new TextDecoder().decode(fake.files.get(id)!.bytes);

  it("gives every trip a folder with a summary, rewritten only when the trip changes", async () => {
    const trip = await store.createTrip({ title: "Dublin", destination: "Dublin", startDate: "2027-12-03", endDate: "2027-12-06", travellers: ["Dave"] }, "dave");
    await folders.sweep(); // no Trip folders location yet: nothing happens
    expect(fake.writes).toEqual([]);
    const trips = await setUp();
    await store.addItems(trip.id, [{ kind: "flight", title: "FR 662", start: "2027-12-03T06:40", startTz: "Europe/London", end: "2027-12-03T07:55", endTz: "Europe/Dublin", place: "BRS", toPlace: "DUB", bookingRef: "QX7P2L", provider: "Ryanair", status: "booked" }], "dave");
    await folders.sweep();
    const links = await folders.links(trip.id);
    const { rows } = await pool.query(`select drive_folder_id, summary_doc_id from trips where id = $1`, [trip.id]);
    expect(fake.path(rows[0].drive_folder_id)).toBe("Trips/Dublin (2027-12)");
    expect(fake.files.get(rows[0].summary_doc_id)).toMatchObject({ name: "Dublin: trip summary", mimeType: "application/vnd.google-apps.document" });
    expect(links.summary).toBe(`https://drive.test/${rows[0].summary_doc_id}`);
    const html = docText(rows[0].summary_doc_id);
    expect(html).toContain("<h1>Dublin</h1>");
    expect(html).toContain("Flight: FR 662</b>");
    expect(html).toContain("<td>QX7P2L</td>");
    expect(html).toContain("No passport on file for Dave.");

    // Nothing changed: nothing written.
    const before = fake.writes.length;
    await folders.sweep();
    expect(fake.writes.length).toBe(before);

    // Renamed: the folder follows, the summary is rewritten in place.
    await ops.updateTrip(trip.id, { title: "Dublin with John" });
    await folders.sweep();
    expect(fake.path(rows[0].drive_folder_id)).toBe("Trips/Dublin with John (2027-12)");
    expect(fake.files.get(rows[0].summary_doc_id)!.name).toBe("Dublin with John: trip summary");
    expect(docText(rows[0].summary_doc_id)).toContain("<h1>Dublin with John</h1>");
    expect([...fake.files.values()].filter((f) => f.parents.includes(trips))).toHaveLength(1);
  });

  it("copies files into the trip folder, through whichever account can read them, and keeps notes", async () => {
    await setUp();
    const trip = await store.createTrip({ title: "Dublin", startDate: "2027-12-03" }, "dave");
    const readable = fake.addShared("Ryanair booking.pdf", "application/pdf", "%PDF flights");
    const elsewhere = fake.addShared("Parking.pdf", "application/pdf", "%PDF parking", { unreadable: true });
    const doc = fake.addShared("Plan", "application/vnd.google-apps.document", "plan", { unreadable: true });

    const a = await folders.saveCopy(trip, `https://drive.google.com/file/d/${readable}/view`, null, "agent");
    expect(a).toMatchObject({ name: "Ryanair booking.pdf", kind: "copy" });
    expect(fake.writes).toContain(`COPY ${readable}`);
    const b = await folders.saveCopy(trip, elsewhere, "Airport parking.pdf", "agent");
    expect(b).toMatchObject({ name: "Airport parking.pdf", kind: "copy", mimeType: "application/pdf" });
    expect(docText(b.fileId)).toBe("%PDF parking");
    await expect(folders.saveCopy(trip, doc, null, "agent")).rejects.toThrow(/shared with another account/);
    await expect(folders.saveCopy(trip, "nope", null, "agent")).rejects.toThrow(/isn't a Google Drive link/);

    const note = await folders.writeNote(trip, "Things to do", "# Ideas\n- Guinness Storehouse", "agent");
    expect(note).toMatchObject({ kind: "note", mimeType: "application/vnd.google-apps.document" });
    const again = await folders.writeNote(trip, "things to do", "- Phoenix Park", "agent");
    expect(again.id).toBe(note.id);
    expect(docText(note.fileId)).toContain("Phoenix Park");
    expect((await docs.tripFiles(trip.id)).map((f) => `${f.kind} ${f.name}`)).toEqual(["copy Ryanair booking.pdf", "copy Airport parking.pdf", "note Things to do"]);

    // The summary lists what's in the folder.
    await folders.sweep();
    const { rows } = await pool.query(`select summary_doc_id from trips where id = $1`, [trip.id]);
    expect(docText(rows[0].summary_doc_id)).toContain("Airport parking.pdf</a>");
  });

  it("lets agents use the folder even after reading outside input", async () => {
    await setUp();
    const trip = await store.createTrip({ title: "Dublin" }, "dave");
    const shared = fake.addShared("Ryanair booking.pdf", "application/pdf", "%PDF");
    const server = createTravelMcpServer({ ops, documents: docs, folders, caller: { createdBy: "agent", untrustedSource: async () => "drive" }, propose: async () => ({ id: "p", status: "pending" }) });
    const [x, y] = InMemoryTransport.createLinkedPair();
    const c = new Client({ name: "t", version: "1" });
    await Promise.all([server.connect(x), c.connect(y)]);
    const call = async (name: string, args: Record<string, unknown>) => ((await c.callTool({ name, arguments: args })) as { content: { text: string }[] }).content[0]!.text;
    expect(await call("save_to_trip_folder", { tripId: trip.id, file: shared })).toMatch(/^Saved "Ryanair booking.pdf" in the trip's folder/);
    expect(await call("write_trip_note", { tripId: trip.id, title: "Ideas", text: "- Zoo" })).toMatch(/^Wrote "Ideas"/);
    const folder = await call("trip_folder", { tripId: trip.id });
    expect(folder).toMatch(/^Folder: https:\/\/drive.test\//);
    expect(folder).toContain("Trip summary (rewritten from the trip whenever it changes): https://drive.test/");
    expect(folder).toContain("- Ryanair booking.pdf [copy]");
  });
});

describe("summary of an empty trip", () => {
  it("still reads well", () => {
    const html = tripSummaryHtml({
      trip: { id: "t", title: "Somewhere", status: "idea", destination: null, startDate: null, endDate: null, travellers: [], tags: [], notes: "", jobsListId: null, createdBy: "dave", createdAt: "", updatedAt: "" },
      items: [],
      packing: [],
      jobs: [],
      checks: [],
      files: [],
    });
    expect(html).toContain("No dates yet");
    expect(html).toContain("Nothing planned yet.");
    expect(html).toContain("Nothing on the list.");
  });
});
