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
    expect(fake.path(rows[0].drive_folder_id)).toBe("Trips/2027-12 Dublin");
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
    expect(fake.path(rows[0].drive_folder_id)).toBe("Trips/2027-12 Dublin with John");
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

describe.skipIf(!DB_URL)("trip folders Dave links", () => {
  let pool: pg.Pool;
  let store: PgTravelStore;
  let pa: PgPaStore;
  let ops: TravelOps;
  let fake: FakeDrive;
  let docs: TravelDocuments;
  let folders: TripFolders;
  // "home" sees only its own folders; "other" (the account a friend shared with) sees everything.
  const client = (id: string) =>
    id === "home" || id === "other" || id === "fileonly" ? new DriveClient({ clientId: "c", clientSecret: "s", refreshToken: id }, { fetch: fake.fetchFor(id === "other") }) : null;

  beforeEach(async () => {
    await pool?.end();
    ({ pool, store, pa, ops } = await freshOps(new Date("2027-03-01T09:00:00Z")));
    fake = new FakeDrive();
    docs = new TravelDocuments({ db: pool, pa, timeZone: "Europe/London", drive: client, accountIds: () => ["home", "other"] });
    folders = new TripFolders({ db: pool, ops, documents: docs, drive: client, delayMs: 0 });
    await docs.setLocation("trips", { accountId: "home", folderId: fake.addFolder("Trips") });
  });
  afterAll(async () => {
    await pool?.end();
  });

  it("makes folders for new trips by itself, but not for trips from before", async () => {
    const old = await store.createTrip({ title: "Old trip" }, "dave");
    await pool.query(`update trips set drive_auto = false where id = $1`, [old.id]);
    const fresh = await store.createTrip({ title: "New trip" }, "dave");
    await folders.sweep();
    expect(await docs.tripFolderInfo(old.id)).toBeNull();
    expect(await docs.tripFolderInfo(fresh.id)).toMatchObject({ how: "created", name: "New trip", writable: true });
  });

  it("uses a shared folder linked by hand: found through the account it's shared with, never renamed", async () => {
    const trip = await store.createTrip({ title: "Dublin", startDate: "2027-12-03" }, "dave");
    await pool.query(`update trips set drive_auto = false where id = $1`, [trip.id]);
    const shared = fake.addFolder("2027-12 Dublin", "shared", { unreadable: true });
    await expect(docs.linkTripFolder(trip, "not a link")).rejects.toThrow(/isn't a Google Drive folder link/);
    // An account whose sign-in hasn't allowed Drive is told apart from one the folder isn't shared with.
    await expect(docs.linkTripFolder(trip, shared, "fileonly")).rejects.toThrow(/fileonly hasn't allowed the app into Drive yet: on the Accounts page press Connect on it again/);
    await expect(docs.linkTripFolder(trip, shared, "home")).rejects.toThrow(/home can use Drive, but this folder isn't shared with it/);
    await expect(docs.linkTripFolder(trip, shared, "gone")).rejects.toThrow(/gone isn't connected any more/);
    const linked = await docs.linkTripFolder(trip, `https://drive.google.com/drive/folders/${shared}?usp=sharing`);
    expect(linked).toMatchObject({ name: "2027-12 Dublin", accountId: "other", writable: true });
    await folders.sweep();
    const info = (await folders.links(trip.id))!;
    expect(info).toMatchObject({ how: "linked", folderName: "2027-12 Dublin", accountId: "other" });
    const summaryId = info.summary!.split("/").pop()!;
    expect(fake.files.get(summaryId)!.parents).toEqual([shared]);
    await ops.updateTrip(trip.id, { title: "Dublin with John" });
    await folders.sweep();
    expect(fake.files.get(shared)!.name).toBe("2027-12 Dublin");
    expect(fake.files.get(summaryId)!.name).toBe("Dublin with John: trip summary");

    // Unlinked: forgotten, nothing deleted, and no new folder made by itself.
    await docs.unlinkTripFolder(trip.id);
    await folders.sweep();
    expect(await docs.tripFolderInfo(trip.id)).toBeNull();
    expect(fake.files.get(shared)!.trashed).toBe(false);
  });

  it("stays unlinked when Dave unlinks the folder while a sync is under way", async () => {
    const none = { folder: null, how: null, summary: null };
    /** Runs `during` once, just before the sync's next call to this Drive method (or to read the to-dos). */
    const interrupt = async (at: "jobs" | "ensureFolder" | "putDoc", tripId: string, during: () => Promise<void>) => {
      let ran = false;
      const once = async () => {
        if (ran) return;
        ran = true;
        await during();
      };
      const drive = client("home")!;
      if (at !== "jobs") {
        const real = drive[at].bind(drive) as (...args: unknown[]) => Promise<unknown>;
        Object.assign(drive, { [at]: async (...args: unknown[]) => (await once(), real(...args)) });
      }
      const slowOps = Object.create(ops, { jobs: { value: async (t: Parameters<TravelOps["jobs"]>[0]) => (at === "jobs" && (await once()), ops.jobs(t)) } }) as TravelOps;
      const slowDocs = new TravelDocuments({ db: pool, pa, timeZone: "Europe/London", drive: () => drive });
      const slow = new TripFolders({ db: pool, ops: slowOps, documents: slowDocs, drive: () => drive });
      await slow.sync((await store.getTrip(tripId))!);
      expect(ran).toBe(true);
    };
    const mine = fake.addFolder("Holiday");
    const linkAndUnlink = (trip: Parameters<TravelDocuments["linkTripFolder"]>[0]) => async () => {
      await docs.linkTripFolder(trip, mine, "home");
      await docs.unlinkTripFolder(trip.id);
    };

    // Linked, and unlinked once the sync has decided the trip has a folder.
    const first = await store.createTrip({ title: "Rome" }, "dave");
    await docs.linkTripFolder(first, mine, "home");
    await interrupt("jobs", first.id, () => docs.unlinkTripFolder(first.id));
    expect(await folders.links(first.id)).toMatchObject(none);

    // A new trip, linked and unlinked while its own folder is being made.
    const second = await store.createTrip({ title: "Oslo" }, "dave");
    await interrupt("ensureFolder", second.id, linkAndUnlink(second));
    expect(await folders.links(second.id)).toMatchObject(none);

    // Unlinked while the summary is being written.
    const third = await store.createTrip({ title: "Bern" }, "dave");
    await docs.linkTripFolder(third, mine, "home");
    await interrupt("putDoc", third.id, () => docs.unlinkTripFolder(third.id));
    expect(await folders.links(third.id)).toMatchObject(none);

    // Later syncs leave them alone, and asking for a folder still makes one.
    await folders.sweep();
    for (const t of [first, second, third]) expect(await folders.links(t.id)).toMatchObject(none);
    expect(await docs.tripFolder(first)).toMatchObject({ accountId: "home" });
  });

  it("writes nothing into a linked folder the account can only read, and says so", async () => {
    const trip = await store.createTrip({ title: "Paris" }, "dave");
    const viewOnly = fake.addFolder("Paris bookings", "shared", { unreadable: true, readOnly: true });
    expect(await docs.linkTripFolder(trip, viewOnly, "other")).toMatchObject({ writable: false });
    await folders.sweep();
    expect((await folders.links(trip.id)).summary).toBeNull();
    await expect(folders.writeNote(trip, "Ideas", "- x", "agent")).rejects.toThrow(/read-only/);
    // A linked folder that's gone is reported, not replaced.
    fake.files.get(viewOnly)!.trashed = true;
    await expect(docs.tripFolder(trip)).rejects.toThrow(/can't be reached any more/);
  });

  it("sets the Documents and Trip folders locations from a pasted link", async () => {
    const mine = fake.addFolder("Family papers");
    expect(await docs.setLocation("documents", { accountId: "home", link: `https://drive.google.com/drive/folders/${mine}` })).toMatchObject({ how: "linked", folderName: "Family papers" });
    const theirs = fake.addFolder("Shared trips", "shared", { unreadable: true });
    await expect(docs.setLocation("trips", { accountId: "home", link: theirs })).rejects.toThrow(/home can use Drive, but this folder isn't shared with it/);
    const ro = fake.addFolder("Read only", "shared", { unreadable: true, readOnly: true });
    await expect(docs.setLocation("trips", { accountId: "other", link: ro })).rejects.toThrow(/read-only/);
  });
});
