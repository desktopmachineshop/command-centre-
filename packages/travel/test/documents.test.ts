import type { PgPaStore } from "@cc/pa";
import type pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { DriveClient, documentChecks, last4, type PgTravelStore, renewalDay, type TravelDocument, TravelDocuments } from "../src";
import { DB_URL, freshOps } from "./db";
import { FakeDrive } from "./fake-drive";

const doc = (over: Partial<TravelDocument>): TravelDocument => ({
  id: "d",
  kind: "passport",
  holder: "Dave",
  label: "",
  numberLast4: null,
  issuer: null,
  issued: null,
  expires: null,
  notes: "",
  file: null,
  reminderItemId: null,
  createdBy: "dave",
  createdAt: "",
  updatedAt: "",
  ...over,
});

describe("document checks", () => {
  const trip = { travellers: ["Dave", "Noah"], tags: ["abroad"], startDate: "2027-04-10", endDate: "2027-04-14" };

  it("flags passports that run out too soon, and missing ones", () => {
    const checks = documentChecks(trip, [], [doc({ id: "p1", holder: "Dave", expires: "2027-08-01" }), doc({ id: "p2", holder: "noah", expires: "2027-04-12" }), doc({ kind: "insurance", holder: "Dave", expires: "2028-01-01" })]);
    expect(checks.map((c) => `${c.level}: ${c.text}`)).toEqual([
      "warn: Dave's passport expires 1 Aug 2027, under 6 months after you're back: check the destination's entry rules.",
      "bad: Noah's passport expires 12 Apr 2027, before the trip ends.",
    ]);
    expect(documentChecks(trip, [], []).map((c) => c.text)).toEqual(["No passport on file for Dave.", "No passport on file for Noah.", "No travel insurance on file."]);
  });

  it("wants a licence on a trip with driving, and nothing abroad-only at home", () => {
    const home = { ...trip, tags: ["driving"] };
    expect(documentChecks(home, [], []).map((c) => c.text)).toEqual(["This trip has driving, but no driving licence is on file."]);
    expect(documentChecks(home, [], [doc({ kind: "licence", holder: "Dave", expires: "2027-04-11" })]).map((c) => c.level)).toEqual(["bad"]);
    expect(documentChecks({ ...trip, tags: [] }, [{ kind: "flight" }], [doc({ expires: "2035-01-01" }), doc({ holder: "Noah", expires: "2035-01-01" }), doc({ kind: "insurance" })]).every((c) => c.level === "ok")).toBe(true);
  });

  it("keeps only the last 4 of a number, and reminds well ahead for passports", () => {
    expect(last4("123 456 789")).toBe("6789");
    expect(last4("ab-12")).toBe("AB12");
    expect(last4("")).toBeNull();
    expect(renewalDay("passport", "2028-03-12")).toBe("2027-06-12");
    expect(renewalDay("insurance", "2028-03-12")).toBe("2028-02-12");
    expect(renewalDay("insurance", "2028-03-31")).toBe("2028-02-29");
    expect(renewalDay("licence", "2028-01-15")).toBe("2027-11-15");
  });
});

describe("Drive client", () => {
  it("narrows the browser's token to Drive files", async () => {
    const fake = new FakeDrive();
    const drive = new DriveClient({ clientId: "c", clientSecret: "s", refreshToken: "rt" }, { fetch: fake.fetch });
    expect((await drive.accessToken("https://www.googleapis.com/auth/drive.file")).token).toBe("at-rt-https://www.googleapis.com/auth/drive.file");
    expect((await drive.accessToken()).token).toBe("at-rt-all");
    // Folders are found, not duplicated.
    const a = await drive.ensurePath("Travel/Documents");
    const b = await drive.ensurePath(" Travel / Documents ");
    expect(a.id).toBe(b.id);
    expect(fake.path(a.id)).toBe("Travel/Documents");
    await expect(new DriveClient({ clientId: "c", clientSecret: "s", refreshToken: "revoked" }, { fetch: fake.fetch }).get("x")).rejects.toThrow(/reconnect/);
  });
});

describe.skipIf(!DB_URL)("travel documents", () => {
  let pool: pg.Pool;
  let store: PgTravelStore;
  let pa: PgPaStore;
  let fake: FakeDrive;
  let docs: TravelDocuments;
  const now = new Date("2027-03-01T09:00:00Z");
  const creds = (refreshToken: string) => ({ clientId: "c", clientSecret: "s", refreshToken });
  const pdf = (text: string) => ({ name: "scan.PDF", mimeType: "application/pdf", bytes: new TextEncoder().encode(text) });

  beforeEach(async () => {
    await pool?.end();
    ({ pool, store, pa } = await freshOps(now));
    fake = new FakeDrive();
    const accounts: Record<string, string> = { home: "rt-home", work: "rt-work" };
    docs = new TravelDocuments({ db: pool, pa, timeZone: "Europe/London", now: () => now, drive: (id) => (accounts[id] ? new DriveClient(creds(accounts[id]!), { fetch: fake.fetch }) : null) });
  });
  afterAll(async () => {
    await pool?.end();
  });

  it("needs a location before keeping documents, and checks a picked folder", async () => {
    await expect(docs.create({ kind: "passport", holder: "Dave" }, pdf("x"), "dave")).rejects.toThrow(/Settings, Travel/);
    await expect(docs.setLocation("documents", { accountId: "gone", path: "Travel" })).rejects.toThrow(/isn't connected/);
    await expect(docs.setLocation("documents", { accountId: "home", folderId: "nope" })).rejects.toThrow(/pick it again/);
    const picked = fake.addFolder("Family papers");
    expect(await docs.setLocation("documents", { accountId: "home", folderId: picked })).toMatchObject({ folderId: picked, folderName: "Family papers", how: "picked", path: null });
    const made = await docs.setLocation("trips", { accountId: "work", path: "Travel / Trips" });
    expect(made).toMatchObject({ how: "created", path: "Travel/Trips", folderName: "Trips" });
    expect(fake.path(made.folderId)).toBe("Travel/Trips");
    expect(await docs.settings()).toMatchObject({ documents: { folderId: picked }, trips: { accountId: "work" } });
  });

  it("keeps a passport's scan on Drive with a renewal reminder, and keeps both up to date", async () => {
    const folder = fake.addFolder("Documents");
    await docs.setLocation("documents", { accountId: "home", folderId: folder });
    const p = await docs.create({ kind: "passport", holder: "Noah", number: "533 380 112", issuer: "GB", expires: "2031-03-12" }, pdf("passport scan"), "dave");
    expect(p).toMatchObject({ numberLast4: "0112", file: { name: "Noah - Passport (expires 2031-03-12).pdf", accountId: "home" } });
    expect(fake.files.get(p.file!.fileId)).toMatchObject({ parents: [folder] });
    expect(await (await docs.download(p.file!)).text()).toBe("passport scan");
    const reminder = (await pa.getItem(p.reminderItemId!))!;
    expect(reminder).toMatchObject({ text: "Renew Noah's passport (expires 12 Mar 2031)", listName: "Travel documents", dueDate: "2031-03-12" });
    expect(reminder.reminder!.dueAt).toBe("2030-06-12T08:00:00.000Z");

    // A new expiry renames the Drive file and moves the reminder; a new scan replaces the old one.
    const renewed = await docs.update(p.id, { expires: "2036-05-01" }, null);
    expect(renewed!.file!.name).toBe("Noah - Passport (expires 2036-05-01).pdf");
    expect(fake.files.get(p.file!.fileId)!.name).toBe("Noah - Passport (expires 2036-05-01).pdf");
    expect(await pa.getItem(p.reminderItemId!)).toBeNull();
    expect((await pa.getItem(renewed!.reminderItemId!))!.dueDate).toBe("2036-05-01");
    const rescanned = await docs.update(p.id, {}, pdf("new scan"));
    expect(fake.files.get(p.file!.fileId)!.trashed).toBe(true);
    expect(await (await docs.download(rescanned!.file!)).text()).toBe("new scan");

    // Expired: no reminder. Removing puts the scan in Drive's bin and drops the reminder.
    const old = await docs.create({ kind: "licence", holder: "Dave", expires: "2026-01-01" }, null, "dave");
    expect(old.reminderItemId).toBeNull();
    expect(await docs.remove(p.id)).toBe(true);
    expect(fake.files.get(rescanned!.file!.fileId)!.trashed).toBe(true);
    expect(await pa.getItem(rescanned!.reminderItemId!)).toBeNull();
  });

  it("gives each trip its own Drive folder for its files", async () => {
    const trips = fake.addFolder("Trips");
    const trip = await store.createTrip({ title: "Lisbon at Easter", startDate: "2027-04-10" }, "dave");
    await expect(docs.addTripFile(trip, pdf("x"), "dave")).rejects.toThrow(/trip folders/);
    await docs.setLocation("trips", { accountId: "home", folderId: trips });
    const ticket = await docs.addTripFile(trip, { name: "boarding pass.pdf", mimeType: "application/pdf", bytes: new TextEncoder().encode("BP") }, "dave");
    const folder = await docs.tripFolder(trip);
    expect(fake.path(folder.folderId)).toBe("Trips/Lisbon at Easter (2027-04)");
    expect(ticket).toMatchObject({ name: "boarding pass.pdf", accountId: "home" });
    await docs.addTripFile(trip, pdf("hotel"), "dave");
    expect((await docs.tripFiles(trip.id)).map((f) => f.name)).toEqual(["boarding pass.pdf", "scan.PDF"]);
    // The folder went to the bin: a new one is made next time.
    fake.files.get(folder.folderId)!.trashed = true;
    expect((await docs.tripFolder(trip)).folderId).not.toBe(folder.folderId);
    expect(await docs.removeTripFile(ticket.id)).toBe(true);
    expect(fake.files.get(ticket.fileId)!.trashed).toBe(true);
  });
});
