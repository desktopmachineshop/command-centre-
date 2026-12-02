/**
 * A small Google Drive client for travel documents: folders, uploads, downloads. It uses the
 * `drive.file` permission the Google sign-in already has, so it sees only folders and files the
 * app created, or that Dave picked with Google's own folder picker.
 * API: https://developers.google.com/workspace/drive/api/reference/rest/v3
 */

export interface GoogleCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  webViewLink: string | null;
  size: number | null;
  trashed: boolean;
  /** For a folder: whether this account can put files in it. */
  canAdd: boolean;
}

export const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const FOLDER_MIME = "application/vnd.google-apps.folder";
const FIELDS = "id,name,mimeType,webViewLink,size,trashed,capabilities(canAddChildren)";

/** A file or folder as listed for reading. */
export interface DriveEntry extends DriveFile {
  modifiedTime: string | null;
  owner: string | null;
  sharedWithMe: boolean;
  /** Drive's preview image of the file (any image type, HEIC included), when it has one. */
  thumbnailLink: string | null;
}

const ENTRY_FIELDS = "id,name,mimeType,webViewLink,size,trashed,modifiedTime,sharedWithMeTime,owners(displayName,emailAddress),thumbnailLink";

const entryOf = (f: any): DriveEntry => ({
  ...fileOf(f),
  modifiedTime: f.modifiedTime ?? null,
  owner: f.owners?.[0]?.displayName ?? f.owners?.[0]?.emailAddress ?? null,
  sharedWithMe: !!f.sharedWithMeTime,
  thumbnailLink: f.thumbnailLink ?? null,
});

/** Read-only access to all of Drive, "Shared with me" included. */
export const DRIVE_READONLY_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
/** All of Drive, read and write (asked for when a Google account is connected). */
export const DRIVE_FULL_SCOPE = "https://www.googleapis.com/auth/drive";

/** The resource key in an older shared link (…?resourcekey=0-abc), or null. */
export function driveResourceKeyOf(link: string): string | null {
  return /[?&]resourcekey=([A-Za-z0-9_-]+)/i.exec(link)?.[1] ?? null;
}

/**
 * The file or folder id in a Drive link (…/folders/ID, …/file/d/ID, …/document/d/ID, …?id=ID), or
 * the text itself when it already looks like an id; null otherwise.
 */
export function driveIdOf(linkOrId: string): string | null {
  const t = linkOrId.trim();
  const m = /\/(?:folders|file\/d|document\/d|spreadsheets\/d|presentation\/d|drive\/u\/\d+\/folders)\/([A-Za-z0-9_-]{10,})/.exec(t) ?? /[?&]id=([A-Za-z0-9_-]{10,})/.exec(t);
  if (m) return m[1]!;
  return /^[A-Za-z0-9_-]{10,}$/.test(t) ? t : null;
}

/** A Drive request that failed; `status` 404 means the file is gone or the app can't see it. */
export class DriveError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** A Drive search string literal (backslash-escapes `\` and `'`). */
const lit = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

/** A file or folder name Drive is happy with: no slashes, trimmed, not empty. */
export const driveName = (s: string) => s.replace(/[/\\]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 200) || "Untitled";

const fileOf = (f: any): DriveFile => ({
  id: f.id,
  name: f.name,
  mimeType: f.mimeType,
  webViewLink: f.webViewLink ?? null,
  size: f.size != null ? Number(f.size) : null,
  trashed: !!f.trashed,
  // Unknown (the field wasn't asked for) counts as yes.
  canAdd: f.capabilities?.canAddChildren ?? true,
});

export class DriveClient {
  private readonly fetch: typeof fetch;
  private tokens = new Map<string, { token: string; expiresAt: number }>();
  /** The permissions the sign-in has, as Google said when it last gave a token (null until then). */
  private granted: string[] | null = null;

  constructor(
    private readonly creds: GoogleCredentials,
    opts: { fetch?: typeof fetch } = {},
  ) {
    this.fetch = opts.fetch ?? fetch;
  }

  /**
   * An access token; with `scope`, one narrowed to that scope (Google lets a refresh ask for a
   * subset), which is what the browser gets for the folder picker: Drive files only, not the
   * calendar or Gmail the same sign-in also allows.
   */
  async accessToken(scope?: string): Promise<{ token: string; expiresAt: number }> {
    const key = scope ?? "";
    const cached = this.tokens.get(key);
    if (cached && Date.now() < cached.expiresAt) return cached;
    const body = new URLSearchParams({ client_id: this.creds.clientId, client_secret: this.creds.clientSecret, refresh_token: this.creds.refreshToken, grant_type: "refresh_token" });
    if (scope) body.set("scope", scope);
    const res = await this.fetch(TOKEN_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: body.toString() });
    const json = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string; scope?: string };
    if (!res.ok || !json.access_token) throw new DriveError(`Google sign-in failed (${json.error ?? res.status}): reconnect the account on the Accounts page`, 401);
    if (!scope && json.scope) this.granted = json.scope.split(/\s+/);
    const fresh = { token: json.access_token, expiresAt: Date.now() + ((json.expires_in ?? 3600) - 60) * 1000 };
    this.tokens.set(key, fresh);
    return fresh;
  }

  private async call(url: string, init: RequestInit = {}, retried = false): Promise<Response> {
    const { token } = await this.accessToken();
    const res = await this.fetch(url, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${token}` } });
    if (res.status === 401 && !retried) {
      this.tokens.delete("");
      return this.call(url, init, true);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const message = /"message":\s*"([^"]+)"/.exec(text)?.[1] ?? res.statusText;
      throw new DriveError(`Google Drive: ${message} (${res.status})`, res.status);
    }
    return res;
  }

  /**
   * What the sign-in can do on Drive: "all" (read and write anything shared with it), "read"
   * (read anything), or "own" (only what the app made or was picked), from what Google granted.
   */
  async driveAccess(): Promise<"all" | "read" | "own"> {
    if (!this.granted) {
      this.tokens.delete("");
      await this.accessToken();
    }
    const g = this.granted ?? [];
    return g.includes(DRIVE_FULL_SCOPE) ? "all" : g.includes(DRIVE_READONLY_SCOPE) ? "read" : "own";
  }

  /**
   * A file or folder by id, or null when it's gone (or the account can't see it). `resourceKey`
   * is the key older shared links carry (…?resourcekey=…), which Drive wants for those files.
   */
  async get(id: string, resourceKey?: string | null): Promise<DriveFile | null> {
    try {
      const headers: Record<string, string> = resourceKey ? { "x-goog-drive-resource-keys": `${id}/${resourceKey}` } : {};
      return fileOf(await (await this.call(`${API}/files/${encodeURIComponent(id)}?fields=${FIELDS}&supportsAllDrives=true`, { headers })).json());
    } catch (err) {
      if (err instanceof DriveError && err.status === 404) return null;
      throw err;
    }
  }

  /** A folder called `name` in `parentId` that the app can see, made if there isn't one. */
  async ensureFolder(parentId: string, name: string): Promise<DriveFile> {
    const n = driveName(name);
    const q = `name = ${lit(n)} and ${lit(parentId)} in parents and mimeType = ${lit(FOLDER_MIME)} and trashed = false`;
    const found = (await (await this.call(`${API}/files?q=${encodeURIComponent(q)}&fields=files(${FIELDS})&pageSize=1&supportsAllDrives=true&includeItemsFromAllDrives=true`)).json()) as { files?: unknown[] };
    if (found.files?.[0]) return fileOf(found.files[0]);
    const res = await this.call(`${API}/files?fields=${FIELDS}&supportsAllDrives=true`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: n, mimeType: FOLDER_MIME, parents: [parentId] }),
    });
    return fileOf(await res.json());
  }

  /** "Travel/Documents" from My Drive (or from `parentId`): each folder found or made. */
  async ensurePath(path: string, parentId = "root"): Promise<DriveFile> {
    const parts = path.split("/").map((p) => p.trim()).filter(Boolean);
    if (!parts.length) throw new DriveError("give a folder name", 400);
    let folder: DriveFile | null = null;
    for (const part of parts) folder = await this.ensureFolder(folder?.id ?? parentId, part);
    return folder!;
  }

  /** Uploads a file into a folder (multipart: fine for documents up to a few tens of MB). */
  async upload(parentId: string, name: string, mimeType: string, bytes: Uint8Array): Promise<DriveFile> {
    const boundary = `cc${Math.random().toString(36).slice(2)}`;
    const meta = JSON.stringify({ name: driveName(name), parents: [parentId] });
    const head = new TextEncoder().encode(`--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\ncontent-type: ${mimeType}\r\n\r\n`);
    const tail = new TextEncoder().encode(`\r\n--${boundary}--`);
    const body = new Uint8Array(head.length + bytes.length + tail.length);
    body.set(head, 0);
    body.set(bytes, head.length);
    body.set(tail, head.length + bytes.length);
    const res = await this.call(`${UPLOAD}/files?uploadType=multipart&fields=${FIELDS}&supportsAllDrives=true`, {
      method: "POST",
      headers: { "content-type": `multipart/related; boundary=${boundary}` },
      body,
    });
    return fileOf(await res.json());
  }

  /** A file's details for reading: who owns it, when it changed, and whether it's in "Shared with me". */
  async describe(id: string): Promise<DriveEntry | null> {
    try {
      return entryOf(await (await this.call(`${API}/files/${encodeURIComponent(id)}?fields=${ENTRY_FIELDS}&supportsAllDrives=true`)).json());
    } catch (err) {
      if (err instanceof DriveError && err.status === 404) return null;
      throw err;
    }
  }

  /** What's in a folder (needs read access to it: the drive.readonly permission, or a folder the app can see). */
  async list(folderId: string, limit = 200): Promise<DriveEntry[]> {
    const q = `${lit(folderId)} in parents and trashed = false`;
    return this.query(q, limit, "folder,name");
  }

  /**
   * Files whose name or contents match `text`, anywhere the account can read, "Shared with me"
   * included (needs drive.readonly).
   */
  async search(text: string, limit = 25): Promise<DriveEntry[]> {
    const t = text.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
    return this.query(`(name contains '${t}' or fullText contains '${t}') and trashed = false`, limit, "modifiedTime desc");
  }

  private async query(q: string, limit: number, orderBy: string): Promise<DriveEntry[]> {
    const out: DriveEntry[] = [];
    let page: string | undefined;
    do {
      const url = `${API}/files?q=${encodeURIComponent(q)}&fields=nextPageToken,files(${ENTRY_FIELDS})&pageSize=${Math.min(100, limit)}&orderBy=${encodeURIComponent(orderBy)}&supportsAllDrives=true&includeItemsFromAllDrives=true&corpora=allDrives${page ? `&pageToken=${page}` : ""}`;
      const body = (await (await this.call(url)).json()) as { files?: unknown[]; nextPageToken?: string };
      out.push(...(body.files ?? []).map(entryOf));
      page = body.nextPageToken;
    } while (page && out.length < limit);
    return out.slice(0, limit);
  }

  /** A Google Doc, Sheet or Slides as text, CSV or text (Drive's export). */
  async exportAs(id: string, mimeType: string): Promise<string> {
    return (await this.call(`${API}/files/${encodeURIComponent(id)}/export?mimeType=${encodeURIComponent(mimeType)}`)).text();
  }

  /** A Google Doc, Sheet or Slides exported as bytes (a PDF, say: pictures and layout included). */
  async exportBytes(id: string, mimeType: string): Promise<Uint8Array> {
    return new Uint8Array(await (await this.call(`${API}/files/${encodeURIComponent(id)}/export?mimeType=${encodeURIComponent(mimeType)}`)).arrayBuffer());
  }

  /**
   * Drive's preview of a file as a JPEG, up to `size` pixels on its longest side: how photos
   * in formats a model can't read (HEIC from an iPhone, TIFF) or too big to send are seen.
   */
  async preview(entry: { thumbnailLink: string | null }, size = 1600): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
    if (!entry.thumbnailLink) return null;
    const url = /=s\d+$/.test(entry.thumbnailLink) ? entry.thumbnailLink.replace(/=s\d+$/, `=s${size}`) : `${entry.thumbnailLink}=s${size}`;
    const res = await this.call(url).catch(() => null);
    if (!res) return null;
    return { bytes: new Uint8Array(await res.arrayBuffer()), mimeType: res.headers.get("content-type")?.split(";")[0] || "image/jpeg" };
  }

  /** The file's bytes, as Drive's response (stream it on). */
  download(id: string): Promise<Response> {
    return this.call(`${API}/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`);
  }

  async rename(id: string, name: string): Promise<DriveFile> {
    const res = await this.call(`${API}/files/${encodeURIComponent(id)}?fields=${FIELDS}&supportsAllDrives=true`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: driveName(name) }),
    });
    return fileOf(await res.json());
  }

  /** Copies a file the account can read into `parentId` (a folder it can write to). */
  async copy(id: string, parentId: string, name?: string): Promise<DriveFile> {
    const res = await this.call(`${API}/files/${encodeURIComponent(id)}/copy?fields=${FIELDS}&supportsAllDrives=true`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ parents: [parentId], ...(name ? { name: driveName(name) } : {}) }),
    });
    return fileOf(await res.json());
  }

  /**
   * A Google Doc made from HTML: a new one in `parentId`, or `existingId`'s content (and name)
   * replaced. Drive converts the HTML to a Doc, keeping headings, lists, tables and links.
   */
  async putDoc(parentId: string, name: string, html: string, existingId?: string | null): Promise<DriveFile> {
    const meta = existingId ? { name: driveName(name) } : { name: driveName(name), parents: [parentId], mimeType: "application/vnd.google-apps.document" };
    const boundary = `cc${Math.random().toString(36).slice(2)}`;
    const body = `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\ncontent-type: text/html; charset=UTF-8\r\n\r\n${html}\r\n--${boundary}--`;
    const url = existingId
      ? `${UPLOAD}/files/${encodeURIComponent(existingId)}?uploadType=multipart&fields=${FIELDS}&supportsAllDrives=true`
      : `${UPLOAD}/files?uploadType=multipart&fields=${FIELDS}&supportsAllDrives=true`;
    const res = await this.call(url, { method: existingId ? "PATCH" : "POST", headers: { "content-type": `multipart/related; boundary=${boundary}` }, body });
    return fileOf(await res.json());
  }

  /** Moves a file to Drive's bin (recoverable there for 30 days), never deletes it outright. */
  async trash(id: string): Promise<void> {
    try {
      await this.call(`${API}/files/${encodeURIComponent(id)}?supportsAllDrives=true`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ trashed: true }) });
    } catch (err) {
      if (!(err instanceof DriveError && err.status === 404)) throw err;
    }
  }
}
