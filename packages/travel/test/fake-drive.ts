/** An in-memory Google Drive (and token endpoint) behind a fetch, for the travel documents tests. */
export class FakeDrive {
  files = new Map<string, { id: string; name: string; mimeType: string; parents: string[]; trashed: boolean; bytes?: Uint8Array; unreadable?: boolean; readOnly?: boolean; owner?: string }>();

  /** A file shared with Dave by someone else; `unreadable` when this account can't read it (another one can). */
  addShared(name: string, mimeType: string, text: string, opts: { unreadable?: boolean } = {}) {
    const id = `s${++this.n}xxxxxxxx`;
    this.files.set(id, { id, name, mimeType, parents: ["shared"], trashed: false, bytes: new TextEncoder().encode(text), owner: "David Mason", ...opts });
    return id;
  }
  tokenRequests: URLSearchParams[] = [];
  /** Uploads and copies made, as "METHOD path". */
  writes: string[] = [];
  private n = 0;

  /** A folder Dave has (made outside the app), as if picked in Google's picker. */
  addFolder(name: string, parent = "root", opts: { unreadable?: boolean; readOnly?: boolean } = {}) {
    const id = `f${++this.n}xxxxxxxxxx`;
    this.files.set(id, { id, name, mimeType: "application/vnd.google-apps.folder", parents: [parent], trashed: false, ...opts });
    return id;
  }

  path(id: string): string {
    const f = this.files.get(id);
    if (!f) return "?";
    const parent = f.parents[0];
    return parent && parent !== "root" ? `${this.path(parent)}/${f.name}` : f.name;
  }

  /** The same Drive as another account sees it: `all` can read files shared only with that one. */
  fetchFor = (all: boolean) => (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    const out = (f: any) => Response.json({ id: f.id, name: f.name, mimeType: f.mimeType, webViewLink: `https://drive.test/${f.id}`, trashed: f.trashed, size: f.bytes?.length, capabilities: { canAddChildren: !f.readOnly } });
    if (url.host === "oauth2.googleapis.com") {
      const body = new URLSearchParams(String(init.body));
      this.tokenRequests.push(body);
      if (body.get("refresh_token") === "revoked") return Response.json({ error: "invalid_grant" }, { status: 400 });
      // A refresh token starting "fileonly" stands for a sign-in from before Drive was asked for.
      const granted = body.get("refresh_token")?.startsWith("fileonly") ? "https://www.googleapis.com/auth/drive.file" : "https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive";
      return Response.json({ access_token: `at-${body.get("refresh_token")}-${body.get("scope") ?? "all"}`, expires_in: 3600, scope: body.get("scope") ?? granted });
    }
    const fileId = /\/files\/([^/?]+)/.exec(url.pathname)?.[1];
    if (url.pathname.startsWith("/upload/")) {
      const raw = typeof init.body === "string" ? new TextEncoder().encode(init.body) : new Uint8Array(init.body as Uint8Array);
      const text = new TextDecoder().decode(raw);
      this.writes.push(`${method} ${url.pathname}`);
      const target = /\/files\/([^/?]+)/.exec(url.pathname)?.[1];
      if (method === "PATCH" && target) {
        const f = this.files.get(target);
        if (!f || f.trashed) return Response.json({ error: { message: "File not found" } }, { status: 404 });
        const meta = JSON.parse(/\r\n\r\n(\{.*?\})\r\n/s.exec(text)![1]!);
        const body = text.slice(text.indexOf("\r\n\r\n", text.indexOf("text/html")) + 4, text.lastIndexOf("\r\n--"));
        Object.assign(f, meta, { bytes: new TextEncoder().encode(body) });
        return out(f);
      }
      const meta = JSON.parse(/\r\n\r\n(\{.*?\})\r\n/s.exec(text)![1]!);
      const ct = /content-type: ([^\r]+)\r\n\r\n(?!\{)/.exec(text)![1]!;
      const start = text.lastIndexOf(`content-type: ${ct}\r\n\r\n`) + `content-type: ${ct}\r\n\r\n`.length;
      const end = text.lastIndexOf("\r\n--");
      const id = `f${++this.n}`;
      const f = { id, name: meta.name, mimeType: meta.mimeType ?? ct, parents: meta.parents, trashed: false, bytes: new TextEncoder().encode(text.slice(start, end)) };
      this.files.set(id, f);
      return out(f);
    }
    if (method === "GET" && !fileId) {
      const q = url.searchParams.get("q")!;
      const name = /name = '((?:[^'\\]|\\.)*)'/.exec(q)![1]!.replace(/\\(.)/g, "$1");
      const parent = /'([^']+)' in parents/.exec(q)![1]!;
      const hit = [...this.files.values()].find((f) => f.name === name && f.parents.includes(parent) && !f.trashed && f.mimeType.endsWith("folder"));
      return Response.json({ files: hit ? [{ id: hit.id, name: hit.name, mimeType: hit.mimeType, webViewLink: `https://drive.test/${hit.id}`, trashed: false }] : [] });
    }
    if (method === "POST" && url.pathname.endsWith("/copy")) {
      const src = this.files.get(/\/files\/([^/?]+)\/copy/.exec(url.pathname)![1]!);
      if (!src || src.trashed || src.unreadable) return Response.json({ error: { message: "File not found" } }, { status: 404 });
      const meta = JSON.parse(String(init.body));
      const id = `f${++this.n}`;
      const f = { ...src, id, name: meta.name ?? src.name, parents: meta.parents, owner: undefined, unreadable: false };
      this.files.set(id, f);
      this.writes.push(`COPY ${src.id}`);
      return out(f);
    }
    if (method === "POST") {
      const meta = JSON.parse(String(init.body));
      const id = `f${++this.n}`;
      const f = { id, name: meta.name, mimeType: meta.mimeType, parents: meta.parents, trashed: false };
      this.files.set(id, f);
      return out(f);
    }
    const f = fileId ? this.files.get(fileId) : undefined;
    if (!f || (f.unreadable && !all)) return Response.json({ error: { message: "File not found" } }, { status: 404 });
    if (method === "PATCH") {
      Object.assign(f, JSON.parse(String(init.body)));
      return out(f);
    }
    if (url.searchParams.get("alt") === "media") return new Response(f.bytes ?? new Uint8Array(), { headers: { "content-type": f.mimeType } });
    return out(f);
  }) as typeof globalThis.fetch;

  fetch = this.fetchFor(false);
}
