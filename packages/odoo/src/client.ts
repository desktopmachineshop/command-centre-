/**
 * Odoo external API client. Odoo Online allows no custom modules, so everything
 * goes through the external API with an API key in place of the password.
 *
 * - `jsonrpc` (default): `POST /jsonrpc` with the `common` and `object` services.
 *   Works on Odoo 14+, deprecated from 19 (removal planned for Odoo 22 / Online 21.1).
 * - `json2`: Odoo 19+ `POST /json/2/<model>/<method>` with a bearer API key and named args.
 * - `mcp`: Odoo 20+. Records are read through Odoo's own MCP server (`/mcp`, ./mcp-transport.ts)
 *   with an MCP key. That server can't call a record's methods (confirm, post, validate, send), add
 *   order lines, pass a context or list every field, so those go over `json2` with the API key, as
 *   do reads its tools refuse (ir.* models, for example).
 */
import { ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { MCP_PAGE_SIZE, OdooMcp, OdooMcpToolError } from "./mcp-transport";

export const ODOO_APIS = ["jsonrpc", "json2", "mcp"] as const;
export type OdooApi = (typeof ODOO_APIS)[number];
export type Domain = unknown[];
export type OdooRecord = Record<string, unknown> & { id: number };
export type OdooContext = Record<string, unknown>;

export interface OdooClientOptions {
  /** Instance URL, e.g. https://mycompany.odoo.com (no trailing slash needed). */
  url: string;
  db: string;
  username: string;
  apiKey: string;
  api?: OdooApi;
  /** Key with the MCP scope, for `api: "mcp"` (an MCP key only opens /mcp, so `apiKey` is still needed). */
  mcpKey?: string;
  /** Told once per model when a read had to go over JSON-2 because Odoo's MCP tools refused it. */
  onMcpFallback?: (model: string, reason: string) => void;
  /** Per-request timeout. Default 30s. */
  timeoutMs?: number;
  fetch?: typeof fetch;
  /**
   * Where field lists (`fields_get`) are kept between restarts, so a deploy doesn't re-read every
   * model's fields. Without one they are cached in memory only.
   */
  fieldCache?: OdooFieldCache;
}

/**
 * Field lists kept between restarts. Keys include the instance URL and database, so another Odoo
 * starts fresh. Values are as Odoo gave them; the cache stamps when each was saved.
 */
export interface OdooFieldCache {
  get(key: string): Promise<{ value: unknown; savedAt: Date } | null>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

/** Saved field lists older than this are read again, to pick up fields a module or upgrade added. */
export const FIELD_CACHE_MAX_AGE_MS = 7 * 86_400_000;

export class MemoryOdooFieldCache implements OdooFieldCache {
  readonly entries = new Map<string, { value: unknown; savedAt: Date }>();
  async get(key: string) {
    return this.entries.get(key) ?? null;
  }
  async set(key: string, value: unknown) {
    this.entries.set(key, { value: structuredClone(value), savedAt: new Date() });
  }
  async delete(key: string) {
    this.entries.delete(key);
  }
}

export interface SearchReadOptions {
  limit?: number;
  offset?: number;
  order?: string;
  context?: OdooContext;
}

/** What read-only consumers (the MCP server) may use. Writes go through executors. */
export type OdooReader = Pick<OdooClient, "searchRead" | "read" | "searchCount" | "fields" | "fieldDefs">;

/** What `fields_get` says about one field (the attributes the generic tools and actions use). */
export interface OdooFieldDef {
  type: string;
  /** The label Odoo shows. */
  string?: string;
  required?: boolean;
  /** True for computed fields without an inverse and for fields Odoo sets itself. */
  readonly?: boolean;
  /** The other model of a many2one, one2many or many2many. */
  relation?: string;
  /** `[value, label]` pairs of a selection field. */
  selection?: [string | number, string][];
  /** False for fields that aren't columns (computed on read). */
  store?: boolean;
}
export type OdooFieldDefs = Record<string, OdooFieldDef>;
const FIELD_ATTRIBUTES = ["type", "string", "required", "readonly", "relation", "selection", "store"];

export class OdooError extends Error {
  override name = "OdooError";
}
/** Network failure, non-2xx without an Odoo error body, or an unparseable response. */
export class OdooHttpError extends OdooError {
  override name = "OdooHttpError";
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}
export class OdooTimeoutError extends OdooError {
  override name = "OdooTimeoutError";
}
/** Wrong database, login or API key. */
export class OdooAuthError extends OdooError {
  override name = "OdooAuthError";
}

export type OdooRpcErrorKind = "missing_field" | "missing_model" | "access" | "user" | "server";

/** An exception raised inside Odoo, classified so callers can degrade instead of failing. */
export class OdooRpcError extends OdooError {
  override name = "OdooRpcError";
  constructor(
    message: string,
    readonly kind: OdooRpcErrorKind,
    /** Odoo's exception class, e.g. "odoo.exceptions.AccessError". */
    readonly odooName: string,
    readonly debug?: string,
  ) {
    super(message);
  }
}

function classify(odooName: string, message: string): OdooRpcErrorKind | "auth" {
  if (/AccessDenied|Unauthorized/.test(odooName) || /invalid api ?key/i.test(message)) return "auth";
  if (/AccessError/.test(odooName)) return "access";
  if (/Invalid field|Unknown field|has no attribute|no field/i.test(message)) return "missing_field";
  if (/KeyError/.test(odooName) || /doesn't exist|does not exist|Unknown model|model not found/i.test(message)) return "missing_model";
  if (/UserError|ValidationError|MissingError/.test(odooName)) return "user";
  return "server";
}

function rpcError(odooName: string, message: string, debug?: string): OdooError {
  const kind = classify(odooName, message);
  if (kind === "auth") return new OdooAuthError(message || "Odoo rejected the credentials");
  return new OdooRpcError(message || odooName, kind, odooName, debug);
}

/** Odoo's 'False' for an empty value is noise for agents: make it null. */
export function clean<T>(value: T): T | null {
  return value === false ? null : value;
}

export class OdooClient {
  readonly api: OdooApi;
  private readonly url: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private uid?: Promise<number>;
  private readonly fieldNames = new Map<string, Promise<Set<string> | null>>();
  private readonly defCache = new Map<string, Promise<OdooFieldDefs | null>>();
  private readonly mcp?: OdooMcp;
  /** Models Odoo keeps from its MCP tools: read over JSON-2 without asking again. */
  private readonly mcpBlocked = new Set<string>();
  private readonly mcpReported = new Set<string>();
  private nextId = 1;

  constructor(private readonly options: OdooClientOptions) {
    this.api = options.api ?? "jsonrpc";
    this.url = options.url.replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.fetchFn = options.fetch ?? fetch;
    if (this.api === "mcp") {
      if (!options.mcpKey) throw new OdooError("Reading Odoo over MCP needs an MCP key");
      this.mcp = new OdooMcp({ url: this.url, key: options.mcpKey, timeoutMs: this.timeoutMs, fetch: this.fetchFn });
    }
  }

  /** The user id for the API key. Cached; concurrent callers share one request. */
  authenticate(): Promise<number> {
    this.uid ??= this.login().catch((err) => {
      this.uid = undefined;
      throw err;
    });
    return this.uid;
  }

  async searchRead(model: string, domain: Domain, fields: string[], options: SearchReadOptions = {}): Promise<OdooRecord[]> {
    // No fields means "all of them", which the MCP search tool can't do; nor can it take a context.
    if (fields.length && !options.context) {
      const rows = await this.viaMcp(model, (mcp) => this.mcpSearch(mcp, model, domain, fields, options));
      if (rows) return rows;
    }
    const kwargs = { fields, ...stripUndefined(options) };
    if (this.api !== "jsonrpc") return (await this.json2(model, "search_read", { domain, ...kwargs })) as OdooRecord[];
    return (await this.executeKw(model, "search_read", [domain], kwargs)) as OdooRecord[];
  }

  async searchCount(model: string, domain: Domain, context?: OdooContext): Promise<number> {
    if (!context) {
      const total = await this.viaMcp(model, async (mcp) => (await mcp.search({ model, domain, fields: ["id"], limit: 1 })).total);
      if (total !== undefined) return total;
    }
    return (await this.call(model, "search_count", [], { domain, ...stripUndefined({ context }) })) as number;
  }

  async read(model: string, ids: number[], fields: string[], context?: OdooContext): Promise<OdooRecord[]> {
    if (ids.length && fields.length && !context) {
      const rows = await this.viaMcp(model, (mcp) => this.mcpSearch(mcp, model, [["id", "in", ids]], fields, {}));
      const byId = new Map(rows?.map((r) => [r.id, r]));
      const found = ids.map((id) => byId.get(id)).filter((r): r is OdooRecord => !!r);
      // A search leaves out archived records, a read doesn't: when any is missing, JSON-2 has the last word.
      if (found.length === ids.length) return found;
    }
    return (await this.call(model, "read", [ids], { fields, ...stripUndefined({ context }) })) as OdooRecord[];
  }

  async create(model: string, values: Record<string, unknown>, context?: OdooContext): Promise<number> {
    if (this.api !== "jsonrpc") {
      const ids = (await this.json2(model, "create", { vals_list: [values], ...stripUndefined({ context }) })) as number[] | number;
      return Array.isArray(ids) ? ids[0]! : ids;
    }
    return (await this.executeKw(model, "create", [values], stripUndefined({ context }))) as number;
  }

  async write(model: string, ids: number[], values: Record<string, unknown>, context?: OdooContext): Promise<boolean> {
    return (await this.call(model, "write", [ids], { vals: values, ...stripUndefined({ context }) })) as boolean;
  }

  /**
   * Any model method. `args[0]` may be the record ids; everything else should
   * be named in `kwargs` so the call works on both APIs.
   */
  async call(model: string, method: string, args: unknown[] = [], kwargs: Record<string, unknown> = {}): Promise<unknown> {
    if (this.api !== "jsonrpc") {
      if (args.length > 1) throw new OdooError(`json2 calls take ids plus named arguments; pass ${method}'s arguments in kwargs`);
      return this.json2(model, method, args.length ? { ids: args[0], ...kwargs } : kwargs);
    }
    return this.executeKw(model, method, args, kwargs);
  }

  /**
   * The model's field names, cached (and kept in `fieldCache` between restarts), or null when the
   * model isn't installed. Tools use it to ask only for fields this Odoo version and its modules have.
   */
  fields(model: string): Promise<Set<string> | null> {
    let cached = this.fieldNames.get(model);
    if (!cached) {
      cached = this.fieldsGet<Record<string, unknown>>("names", model, ["type"]).then((defs) => (defs ? new Set(Object.keys(defs)) : null));
      this.fieldNames.set(model, cached);
      cached.catch(() => this.fieldNames.delete(model));
    }
    return cached;
  }

  /**
   * The model's fields with their type, label, required/readonly flags, relation and selection
   * choices (cached like `fields`), or null when the model isn't installed. Heavier than `fields`:
   * only the generic tools and actions (describe_model, odoo.record.*) ask for it.
   */
  fieldDefs(model: string): Promise<OdooFieldDefs | null> {
    let cached = this.defCache.get(model);
    if (!cached) {
      cached = this.fieldsGet<OdooFieldDefs>("defs", model, FIELD_ATTRIBUTES);
      this.defCache.set(model, cached);
      cached.catch(() => this.defCache.delete(model));
    }
    return cached;
  }

  /**
   * Forgets what is cached about a model's fields, here and in `fieldCache`. Done by itself when
   * Odoo says a field is missing (an upgrade or an uninstalled module took it away).
   */
  async forgetFields(model: string): Promise<void> {
    this.fieldNames.delete(model);
    this.defCache.delete(model);
    const store = this.options.fieldCache;
    if (store) await Promise.all([store.delete(this.fieldKey("names", model)), store.delete(this.fieldKey("defs", model))]).catch(() => {});
  }

  private fieldKey(kind: "names" | "defs", model: string): string {
    return `${this.url}|${this.options.db}|${kind}|${model}`;
  }

  /**
   * `fields_get`, from `fieldCache` while its copy is fresh. Null when the model isn't installed;
   * that answer is not saved, so installing the app shows up after a restart.
   */
  private async fieldsGet<T>(kind: "names" | "defs", model: string, attributes: string[]): Promise<T | null> {
    const store = this.options.fieldCache;
    const key = this.fieldKey(kind, model);
    if (store) {
      const saved = await store.get(key).catch(() => null);
      if (saved && saved.value && typeof saved.value === "object" && Date.now() - saved.savedAt.getTime() < FIELD_CACHE_MAX_AGE_MS) return saved.value as T;
    }
    let defs: T;
    try {
      defs = (await this.call(model, "fields_get", [], { attributes })) as T;
    } catch (err) {
      if (err instanceof OdooRpcError && err.kind === "missing_model") return null;
      throw err;
    }
    if (store) await store.set(key, defs).catch(() => {});
    return defs;
  }

  private async login(): Promise<number> {
    const { db, username, apiKey } = this.options;
    if (this.api !== "jsonrpc") {
      const ids = (await this.json2("res.users", "search", { domain: [["login", "=", username]], limit: 1 })) as number[];
      if (!ids[0]) throw new OdooAuthError(`No Odoo user with login ${username}`);
      return ids[0];
    }
    const uid = await this.jsonrpc("common", "authenticate", [db, username, apiKey, {}]);
    if (typeof uid !== "number" || !uid) throw new OdooAuthError(`Odoo rejected login ${username} on database ${db}`);
    return uid;
  }

  private async executeKw(model: string, method: string, args: unknown[], kwargs: Record<string, unknown>): Promise<unknown> {
    const uid = await this.authenticate();
    try {
      return await this.jsonrpc("object", "execute_kw", [this.options.db, uid, this.options.apiKey, model, method, args, kwargs]);
    } catch (err) {
      if (err instanceof OdooAuthError) this.uid = undefined; // key revoked or rotated
      this.staleFields(model, err);
      throw err;
    }
  }

  /** Checks that the MCP server takes the MCP key and answers a search, with no fallback to hide a problem. */
  async checkMcp(): Promise<void> {
    if (!this.mcp) throw new OdooError("Odoo is not set to use MCP");
    try {
      await this.mcp.search({ model: "res.partner", domain: [], fields: ["id"], limit: 1 });
    } catch (err) {
      throw err instanceof OdooMcpToolError ? new OdooError(err.message) : this.mcpError(err);
    }
  }

  /** Runs a read over MCP. Undefined when it isn't in use or its tools refuse this read, so the caller uses JSON-2. */
  private async viaMcp<T>(model: string, run: (mcp: OdooMcp) => Promise<T>): Promise<T | undefined> {
    if (!this.mcp || this.mcpBlocked.has(model)) return undefined;
    try {
      return await run(this.mcp);
    } catch (err) {
      // A rejected key or an unreachable server is reported, not papered over.
      if (!(err instanceof OdooMcpToolError)) throw this.mcpError(err);
      if (/cannot be used by AI/i.test(err.message)) this.mcpBlocked.add(model);
      if (!this.mcpReported.has(model)) {
        this.mcpReported.add(model);
        this.options.onMcpFallback?.(model, err.message.slice(0, 300));
      }
      return undefined;
    }
  }

  private async mcpSearch(mcp: OdooMcp, model: string, domain: Domain, fields: string[], { limit, offset = 0, order }: SearchReadOptions): Promise<OdooRecord[]> {
    const wanted = limit || Infinity;
    // Pages need a fixed order, or rows that sort equal can repeat or go missing between them.
    const stable = order && wanted > MCP_PAGE_SIZE && !/\bid\b/.test(order) ? `${order}, id` : order;
    const rows: OdooRecord[] = [];
    while (rows.length < wanted) {
      const page = await mcp.search({ model, domain, fields, limit: Math.min(MCP_PAGE_SIZE, wanted - rows.length), offset: offset + rows.length, order: stable });
      rows.push(...page.records);
      if (!page.records.length || offset + rows.length >= page.total) break;
    }
    return rows;
  }

  private mcpError(err: unknown): OdooError {
    if (err instanceof OdooError) return err;
    const { code, message } = err as { code?: unknown; message: string };
    if (code === 401 || code === 403) return new OdooAuthError("Odoo's MCP server rejected the MCP key (it may have expired)");
    if (code === ErrorCode.RequestTimeout) return new OdooTimeoutError(`Odoo's MCP server did not answer within ${this.timeoutMs}ms`);
    return new OdooHttpError(`Could not reach Odoo's MCP server: ${message}`, typeof code === "number" && code > 0 ? code : undefined);
  }

  /** A missing field means the saved field list is out of date: read it again next time. */
  private staleFields(model: string, err: unknown): void {
    if (err instanceof OdooRpcError && err.kind === "missing_field") void this.forgetFields(model);
  }

  private async jsonrpc(service: string, method: string, args: unknown[]): Promise<unknown> {
    const body = { jsonrpc: "2.0", method: "call", params: { service, method, args }, id: this.nextId++ };
    const { status, json } = await this.post(`${this.url}/jsonrpc`, body, {});
    if (!json || typeof json !== "object") throw new OdooHttpError(`Odoo returned HTTP ${status} without JSON`, status);
    const res = json as { result?: unknown; error?: { message?: string; data?: { name?: string; message?: string; debug?: string } } };
    if (res.error) {
      const data = res.error.data ?? {};
      throw rpcError(data.name ?? "", data.message ?? res.error.message ?? "Odoo error", data.debug);
    }
    if (status >= 400) throw new OdooHttpError(`Odoo returned HTTP ${status}`, status);
    return res.result;
  }

  private async json2(model: string, method: string, body: Record<string, unknown>): Promise<unknown> {
    try {
      return await this.json2Request(model, method, body);
    } catch (err) {
      this.staleFields(model, err);
      throw err;
    }
  }

  private async json2Request(model: string, method: string, body: Record<string, unknown>): Promise<unknown> {
    const headers = { Authorization: `bearer ${this.options.apiKey}`, "X-Odoo-Database": this.options.db };
    const { status, json } = await this.post(`${this.url}/json/2/${model}/${method}`, body, headers);
    if (status >= 400) {
      const err = (json ?? {}) as { name?: string; message?: string; debug?: string };
      if (status === 401) throw new OdooAuthError(err.message || "Odoo rejected the API key");
      if (err.name || err.message) throw rpcError(err.name ?? "", err.message ?? "", err.debug);
      if (status === 404) throw new OdooRpcError(`Unknown model or method ${model}.${method}`, "missing_model", "NotFound");
      throw new OdooHttpError(`Odoo returned HTTP ${status}`, status);
    }
    return json;
  }

  private async post(url: string, body: unknown, headers: Record<string, string>): Promise<{ status: number; json: unknown }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchFn(url, {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8", "user-agent": "command-centre", ...headers },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await res.text();
      let json: unknown = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        if (res.ok) throw new OdooHttpError(`Odoo returned invalid JSON (HTTP ${res.status})`, res.status);
      }
      return { status: res.status, json };
    } catch (err) {
      if (err instanceof OdooError) throw err;
      if (controller.signal.aborted) throw new OdooTimeoutError(`Odoo did not answer within ${this.timeoutMs}ms`);
      throw new OdooHttpError(`Could not reach Odoo: ${(err as Error).message}`);
    } finally {
      clearTimeout(timer);
    }
  }
}

function stripUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}
