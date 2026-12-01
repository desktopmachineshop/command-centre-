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
}

export const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
export const FOLDER_MIME = "application/vnd.google-apps.folder";
const FIELDS = "id,name,mimeType,webViewLink,size,trashed";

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
});

export class DriveClient {
  private readonly fetch: typeof fetch;
  private tokens = new Map<string, { token: string; expiresAt: number }>();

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
    const json = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
    if (!res.ok || !json.access_token) throw new DriveError(`Google sign-in failed (${json.error ?? res.status}): reconnect the account on the Accounts page`, 401);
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

  /** A file or folder by id, or null when it's gone (or the app can't see it). */
  async get(id: string): Promise<DriveFile | null> {
    try {
      return fileOf(await (await this.call(`${API}/files/${encodeURIComponent(id)}?fields=${FIELDS}&supportsAllDrives=true`)).json());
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

  /** Moves a file to Drive's bin (recoverable there for 30 days), never deletes it outright. */
  async trash(id: string): Promise<void> {
    try {
      await this.call(`${API}/files/${encodeURIComponent(id)}?supportsAllDrives=true`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ trashed: true }) });
    } catch (err) {
      if (!(err instanceof DriveError && err.status === 404)) throw err;
    }
  }
}
