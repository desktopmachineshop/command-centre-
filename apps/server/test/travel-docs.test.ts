import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeDrive } from "../../../packages/travel/test/fake-drive";
import { ADMIN, DB_URL, makeServer, resetDatabase } from "./helpers";

describe.skipIf(!DB_URL)("travel documents on Drive (server)", () => {
  let ctx: Awaited<ReturnType<typeof makeServer>>;
  const drive = new FakeDrive();
  const form = (fields: Record<string, string>, file?: { name: string; type: string; text: string }) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.set(k, v);
    if (file) f.set("file", new File([file.text], file.name, { type: file.type }));
    return f;
  };
  const send = (path: string, method: string, body: FormData) => ctx.server.app.request(path, { method, body, headers: { authorization: `Bearer ${ADMIN}` } });
  const get = (path: string) => ctx.server.app.request(path, { headers: { authorization: `Bearer ${ADMIN}` } });

  beforeAll(async () => {
    await resetDatabase(DB_URL!);
    ctx = await makeServer({
      env: {
        GOOGLE_CLIENT_ID: "123456789012-abc.apps.googleusercontent.com",
        GOOGLE_CLIENT_SECRET: "csecret",
        GOOGLE_REFRESH_TOKEN: "1//refresh",
        CALENDAR_ACCOUNTS: JSON.stringify([{ id: "google", provider: "google", vertical: "personal", calendars: ["primary"] }]),
        GOOGLE_PICKER_API_KEY: "picker-key",
      },
      overrides: { googleFetch: drive.fetch, calendarFetch: drive.fetch, tripFolderDelayMs: 0 },
    });
  });
  afterAll(async () => ctx?.server.stop());

  it("sets the Drive account and folders, and hands the picker a Drive-only token", async () => {
    const empty = (await ctx.api("/api/travel/settings")).body;
    expect(empty).toEqual({ documents: null, trips: null, accounts: [{ id: "google", email: null }], picker: { apiKey: "picker-key", appId: "123456789012" } });
    const token = (await ctx.api("/api/travel/settings/picker-token", { method: "POST", json: { accountId: "google" } })).body;
    expect(token).toMatchObject({ accessToken: "at-1//refresh-https://www.googleapis.com/auth/drive.file", apiKey: "picker-key", appId: "123456789012" });
    const picked = drive.addFolder("Passports and things");
    expect((await ctx.api("/api/travel/settings/documents", { method: "PUT", json: { accountId: "google", folderId: picked } })).body).toMatchObject({ folderName: "Passports and things", how: "picked" });
    expect((await ctx.api("/api/travel/settings/trips", { method: "PUT", json: { accountId: "google", path: "Travel/Trips" } })).body).toMatchObject({ path: "Travel/Trips" });
    const bad = await ctx.api("/api/travel/settings/trips", { method: "PUT", json: { accountId: "nobody", path: "x" } });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/isn't connected/);
  });

  it("keeps a passport scan on Drive and shows it through the server", async () => {
    const res = await send("/api/travel/documents", "POST", form({ kind: "passport", holder: "Dave", number: "533380112", expires: "2032-06-30" }, { name: "passport.pdf", type: "application/pdf", text: "%PDF scan" }));
    expect(res.status).toBe(201);
    const doc = (await res.json()) as any;
    expect(doc).toMatchObject({ numberLast4: "0112", file: { name: "Dave - Passport (expires 2032-06-30).pdf" } });
    const file = await get(`/api/travel/documents/${doc.id}/file`);
    expect(file.headers.get("content-type")).toBe("application/pdf");
    expect(file.headers.get("content-disposition")).toMatch(/^inline;/);
    expect(await file.text()).toBe("%PDF scan");
    // Anything that isn't a PDF or picture downloads, whatever type it claimed.
    const html = (await (await send("/api/travel/documents", "POST", form({ kind: "other", holder: "Dave" }, { name: "x.html", type: "text/html", text: "<script>1</script>" }))).json()) as any;
    const served = await get(`/api/travel/documents/${html.id}/file`);
    expect(served.headers.get("content-type")).toBe("application/octet-stream");
    expect(served.headers.get("content-disposition")).toMatch(/^attachment;/);
    // The renewal reminder is on the personal list.
    expect((await ctx.api("/api/pa/lists?vertical=personal")).body.map((l: any) => l.path)).toContain("Travel documents");
  });

  it("checks a trip's documents and keeps its files in the trip's own folder", async () => {
    const trip = (await ctx.api("/api/travel/trips", { method: "POST", json: { title: "Lisbon", startDate: "2032-04-10", endDate: "2032-04-14", travellers: ["Dave", "Noah"], tags: ["abroad"] } })).body;
    let view = (await ctx.api(`/api/travel/trips/${trip.id}`)).body;
    expect(view.documents.canKeepFiles).toBe(true);
    expect(view.documents.checks.map((c: any) => `${c.level} ${c.text}`)).toEqual([
      "warn Dave's passport expires 30 Jun 2032, under 6 months after you're back: check the destination's entry rules.",
      "warn No passport on file for Noah.",
      "warn No travel insurance on file.",
    ]);
    const up = await send(`/api/travel/trips/${trip.id}/files`, "POST", form({}, { name: "boarding-pass.pdf", type: "application/pdf", text: "BP" }));
    expect(up.status).toBe(201);
    view = (await ctx.api(`/api/travel/trips/${trip.id}`)).body;
    expect(view.documents.files).toMatchObject([{ name: "boarding-pass.pdf" }]);
    const folder = (await ctx.api(`/api/travel/trips/${trip.id}/folder`, { method: "POST" })).body;
    expect(drive.path(folder.folderId)).toBe("Travel/Trips/Lisbon (2032-04)");
    expect(await (await get(`/api/travel/files/${view.documents.files[0].id}/file`)).text()).toBe("BP");
    expect((await ctx.api(`/api/travel/files/${view.documents.files[0].id}`, { method: "DELETE" })).body).toEqual({ ok: true });
  });

  it("keeps each trip's Drive folder and summary up to date as the trip changes", async () => {
    const trip = (await ctx.api("/api/travel/trips", { method: "POST", json: { title: "Dublin", startDate: "2032-12-03", endDate: "2032-12-06" } })).body;
    const summary = async () => {
      for (let n = 0; n < 50; n++) {
        const d = (await ctx.api(`/api/travel/trips/${trip.id}`)).body.documents.drive;
        if (d?.summary) return d;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error("no summary");
    };
    const first = await summary();
    const docId = first.summary.split("/").pop();
    const folderId = first.folder.split("/").pop();
    expect(drive.path(folderId)).toBe("Travel/Trips/Dublin (2032-12)");
    await ctx.api(`/api/travel/trips/${trip.id}/items`, { method: "POST", json: { kind: "stay", title: "John's house", start: "2032-12-03" } });
    const text = () => new TextDecoder().decode(drive.files.get(docId)!.bytes);
    for (let n = 0; n < 50 && !text().includes("John's house"); n++) await new Promise((r) => setTimeout(r, 20));
    expect(text()).toContain("Stay: John's house");
  });

  it("links a trip to a folder by hand, and unlinks it", async () => {
    const trip = (await ctx.api("/api/travel/trips", { method: "POST", json: { title: "Old trip" } })).body;
    const mine = drive.addFolder("Holiday 2019");
    const bad = await ctx.api(`/api/travel/trips/${trip.id}/folder`, { method: "PUT", json: { link: "https://drive.google.com/drive/folders/doesnotexist000" } });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/No connected Google account can see that folder\. google can use Drive, but this folder isn't shared with it/);
    const linked = (await ctx.api(`/api/travel/trips/${trip.id}/folder`, { method: "PUT", json: { link: `https://drive.google.com/drive/folders/${mine}` } })).body;
    expect(linked).toMatchObject({ name: "Holiday 2019", writable: true, accountId: "google" });
    expect((await ctx.api(`/api/travel/trips/${trip.id}`)).body.documents.drive).toMatchObject({ how: "linked", folderName: "Holiday 2019" });
    expect((await ctx.api(`/api/travel/trips/${trip.id}/folder`, { method: "DELETE" })).body).toEqual({ ok: true });
    expect((await ctx.api(`/api/travel/trips/${trip.id}`)).body.documents.drive).toMatchObject({ folder: null, how: null });
  });
});
