/** An in-memory Google Drive (and token endpoint) behind a fetch, for the travel documents tests. */
export class FakeDrive {
  files = new Map<string, { id: string; name: string; mimeType: string; parents: string[]; trashed: boolean; bytes?: Uint8Array }>();
  tokenRequests: URLSearchParams[] = [];
  private n = 0;

  /** A folder Dave has (made outside the app), as if picked in Google's picker. */
  addFolder(name: string, parent = "root") {
    const id = `f${++this.n}`;
    this.files.set(id, { id, name, mimeType: "application/vnd.google-apps.folder", parents: [parent], trashed: false });
    return id;
  }

  path(id: string): string {
    const f = this.files.get(id);
    if (!f) return "?";
    const parent = f.parents[0];
    return parent && parent !== "root" ? `${this.path(parent)}/${f.name}` : f.name;
  }

  fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? "GET";
    const out = (f: any) => Response.json({ id: f.id, name: f.name, mimeType: f.mimeType, webViewLink: `https://drive.test/${f.id}`, trashed: f.trashed, size: f.bytes?.length });
    if (url.host === "oauth2.googleapis.com") {
      const body = new URLSearchParams(String(init.body));
      this.tokenRequests.push(body);
      if (body.get("refresh_token") === "revoked") return Response.json({ error: "invalid_grant" }, { status: 400 });
      return Response.json({ access_token: `at-${body.get("refresh_token")}-${body.get("scope") ?? "all"}`, expires_in: 3600 });
    }
    const fileId = /\/files\/([^/?]+)/.exec(url.pathname)?.[1];
    if (url.pathname.startsWith("/upload/")) {
      const raw = new Uint8Array(init.body as Uint8Array);
      const text = new TextDecoder().decode(raw);
      const meta = JSON.parse(/\r\n\r\n(\{.*?\})\r\n/s.exec(text)![1]!);
      const ct = /content-type: ([^\r]+)\r\n\r\n(?!\{)/.exec(text)![1]!;
      const start = text.lastIndexOf(`content-type: ${ct}\r\n\r\n`) + `content-type: ${ct}\r\n\r\n`.length;
      const end = text.lastIndexOf("\r\n--");
      const id = `f${++this.n}`;
      const f = { id, name: meta.name, mimeType: ct, parents: meta.parents, trashed: false, bytes: new TextEncoder().encode(text.slice(start, end)) };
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
    if (method === "POST") {
      const meta = JSON.parse(String(init.body));
      const id = `f${++this.n}`;
      const f = { id, name: meta.name, mimeType: meta.mimeType, parents: meta.parents, trashed: false };
      this.files.set(id, f);
      return out(f);
    }
    const f = fileId ? this.files.get(fileId) : undefined;
    if (!f) return Response.json({ error: { message: "File not found" } }, { status: 404 });
    if (method === "PATCH") {
      Object.assign(f, JSON.parse(String(init.body)));
      return out(f);
    }
    if (url.searchParams.get("alt") === "media") return new Response(f.bytes ?? new Uint8Array(), { headers: { "content-type": f.mimeType } });
    return out(f);
  }) as typeof globalThis.fetch;
}
