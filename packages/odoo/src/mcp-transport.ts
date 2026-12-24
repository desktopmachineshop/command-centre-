import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";

/**
 * Odoo 20's own MCP server (`POST <url>/mcp`), used by OdooClient for reads when `api` is "mcp".
 * Its search tool takes the domain as a Python literal, returns at most 200 rows a call, has no
 * `context`, and refuses some technical models (ir.*).
 */

/** The most rows Odoo's search tool returns in one call. */
export const MCP_PAGE_SIZE = 200;

/** The tool itself failed (blocked model, unknown field, tool not exposed): the same read may still work over JSON-2. */
export class OdooMcpToolError extends Error {
  override name = "OdooMcpToolError";
}

export interface McpSearch {
  model: string;
  domain: unknown[];
  fields: string[];
  limit: number;
  offset?: number;
  order?: string;
}

export class OdooMcp {
  private connection?: Promise<Client>;

  constructor(private readonly options: { url: string; key: string; timeoutMs: number; fetch: typeof fetch }) {}

  /** One page of records, and how many match in all. */
  async search({ model, domain, fields, limit, offset, order }: McpSearch): Promise<{ records: ({ id: number } & Record<string, unknown>)[]; total: number }> {
    const answer = await this.tool("ai_tool_search", {
      model_name: model,
      domain: pythonLiteral(domain),
      fields,
      limit,
      ...(offset ? { offset } : {}),
      ...(order ? { order } : {}),
    });
    const { records, total_count: total } = ((answer as { response?: unknown } | null)?.response ?? {}) as { records?: unknown; total_count?: unknown };
    if (!Array.isArray(records) || typeof total !== "number") throw new OdooMcpToolError("Odoo's MCP search answered in a form this version doesn't know");
    return { records, total };
  }

  private async tool(name: string, args: Record<string, unknown>, retry = true): Promise<unknown> {
    const connection = this.connect();
    let result: Awaited<ReturnType<Client["callTool"]>>;
    try {
      result = await (await connection).callTool({ name, arguments: args }, undefined, { timeout: this.options.timeoutMs });
    } catch (err) {
      if (err instanceof McpError && err.code !== ErrorCode.RequestTimeout && err.code !== ErrorCode.ConnectionClosed) throw new OdooMcpToolError(err.message);
      // The connection may be the problem (expired session, restarted server): start a new one next time.
      if (this.connection === connection) this.connection = undefined;
      void connection.then((c) => c.close()).catch(() => {});
      // 404: Odoo has forgotten the session (it restarted, or it expired). Reads are safe to repeat.
      if (retry && (err as { code?: unknown }).code === 404) return this.tool(name, args, false);
      throw err;
    }
    const text = (Array.isArray(result.content) ? result.content : []).map((c) => (c.type === "text" ? c.text : "")).join("");
    if (result.isError) throw new OdooMcpToolError(text || `${name} failed`);
    if (result.structuredContent) return result.structuredContent;
    try {
      return JSON.parse(text);
    } catch {
      throw new OdooMcpToolError(text.slice(0, 300) || `${name} returned nothing`);
    }
  }

  private connect(): Promise<Client> {
    this.connection ??= (async () => {
      const client = new Client({ name: "command-centre", version: "1.0.0" });
      const transport = new StreamableHTTPClientTransport(new URL(`${this.options.url}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${this.options.key}` } },
        fetch: this.options.fetch,
      });
      await client.connect(transport, { timeout: this.options.timeoutMs });
      return client;
    })();
    return this.connection;
  }
}

/** A JSON value as the Python literal Odoo's tools parse (`True`, `False` and `None`; JSON's string escapes are Python's too). */
export function pythonLiteral(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(pythonLiteral).join(", ")}]`;
  throw new OdooMcpToolError(`A domain can't hold ${typeof value === "number" ? value : `a ${typeof value}`}`);
}
