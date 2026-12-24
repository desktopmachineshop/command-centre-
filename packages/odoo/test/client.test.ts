import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FIELD_CACHE_MAX_AGE_MS, MemoryOdooFieldCache, OdooAuthError, OdooClient, OdooHttpError, OdooRpcError, OdooTimeoutError } from "../src";
import { pythonLiteral } from "../src/mcp-transport";
import { demoModels, FakeOdoo } from "../src/testing";

let odoo: FakeOdoo;
beforeAll(async () => {
  odoo = new FakeOdoo({ models: demoModels() });
  await odoo.start();
});
afterAll(() => odoo.stop());
beforeEach(() => {
  odoo.calls.length = 0;
  odoo.delayMs = 0;
});

const client = (over: Partial<ConstructorParameters<typeof OdooClient>[0]> = {}) =>
  new OdooClient({ url: `${odoo.url}/`, db: "testdb", username: "bot@example.com", apiKey: "test-api-key", mcpKey: "test-mcp-key", ...over });

describe.each(["jsonrpc", "json2", "mcp"] as const)("OdooClient (%s)", (api) => {
  it("authenticates and caches the uid", async () => {
    const c = client({ api });
    const [a, b] = await Promise.all([c.authenticate(), c.authenticate()]);
    expect(a).toBe(7);
    expect(b).toBe(7);
    await c.searchRead("res.partner", [], ["name"]);
    await c.searchRead("res.partner", [], ["name"]);
    // jsonrpc logs in through `common` (not recorded); json2 looks the user up once.
    expect(odoo.calls.filter((x) => x.model === "res.users")).toHaveLength(api === "jsonrpc" ? 0 : 1);
  });

  it("search_reads with limit, order and domain", async () => {
    const rows = await client({ api }).searchRead("product.product", [["qty_available", ">", 0]], ["default_code"], { limit: 1, order: "default_code desc" });
    expect(rows).toEqual([{ id: 2, default_code: "SP-300W" }]);
    expect(odoo.calls.at(-1)).toMatchObject({ api, method: "search_read", params: { limit: 1, order: "default_code desc" } });
  });

  it("reads, counts, creates and writes", async () => {
    const c = client({ api });
    expect(await c.read("res.partner", [10], ["email"])).toEqual([{ id: 10, email: "jane@example.com" }]);
    expect(await c.searchCount("sale.order", [["state", "=", "sale"]])).toBe(1);
    const id = await c.create("res.partner", { name: `New ${api}` });
    expect(typeof id).toBe("number");
    expect(await c.write("res.partner", [id], { email: "new@example.com" })).toBe(true);
    expect((await c.read("res.partner", [id], ["name", "email"]))[0]).toMatchObject({ name: `New ${api}`, email: "new@example.com" });
  });

  it("calls arbitrary methods and reports field lists", async () => {
    const c = client({ api });
    expect(await c.call("res.partner", "message_post", [[10]], { body: "hi" })).toBeTypeOf("number");
    expect((await c.fields("res.partner"))?.has("mobile")).toBe(false);
    expect(await c.fields("helpdesk.ticket")).toBeNull();
  });

  it("keeps field lists in the field cache, so a new client (a restart) doesn't ask Odoo again", async () => {
    const fieldCache = new MemoryOdooFieldCache();
    const first = client({ api, fieldCache });
    expect((await first.fields("res.partner"))?.has("email")).toBe(true);
    expect((await first.fieldDefs("res.partner"))?.email?.type).toBe("char");
    expect(odoo.callsTo("fields_get")).toHaveLength(2);

    const second = client({ api, fieldCache });
    expect((await second.fields("res.partner"))?.has("email")).toBe(true);
    expect((await second.fieldDefs("res.partner"))?.email?.type).toBe("char");
    expect(odoo.callsTo("fields_get")).toHaveLength(2);

    // A model that isn't installed is asked about again after a restart, so installing its app shows up.
    expect(await second.fields("helpdesk.ticket")).toBeNull();
    expect(await client({ api, fieldCache }).fields("helpdesk.ticket")).toBeNull();
    expect(odoo.callsTo("fields_get")).toHaveLength(4);
  });

  it("reads a saved field list again once it is a week old, or when Odoo says a field is missing", async () => {
    const fieldCache = new MemoryOdooFieldCache();
    await client({ api, fieldCache }).fields("res.partner");
    const key = [...fieldCache.entries.keys()][0]!;
    fieldCache.entries.get(key)!.savedAt = new Date(Date.now() - FIELD_CACHE_MAX_AGE_MS - 1000);
    await client({ api, fieldCache }).fields("res.partner");
    expect(odoo.callsTo("fields_get")).toHaveLength(2);

    // An out-of-date list names a field Odoo no longer has: the next ask reads it afresh.
    fieldCache.entries.set(key, { value: { name: {}, email: {}, mobile: {} }, savedAt: new Date() });
    const c = client({ api, fieldCache });
    expect((await c.fields("res.partner"))?.has("mobile")).toBe(true);
    await expect(c.searchRead("res.partner", [], ["mobile"])).rejects.toMatchObject({ kind: "missing_field" });
    await new Promise((r) => setTimeout(r, 0));
    expect((await c.fields("res.partner"))?.has("mobile")).toBe(false);
    expect(fieldCache.entries.get(key)?.value).not.toHaveProperty("mobile");
  });

  it("classifies Odoo errors", async () => {
    const c = client({ api });
    const missingField = await c.searchRead("res.partner", [], ["mobile"]).catch((e) => e);
    expect(missingField).toBeInstanceOf(OdooRpcError);
    expect(missingField.kind).toBe("missing_field");
    const missingModel = await c.searchRead("helpdesk.ticket", [], ["name"]).catch((e) => e);
    expect(missingModel).toMatchObject({ kind: "missing_model" });
  });

  it("rejects a bad API key", async () => {
    await expect(client({ api, apiKey: "wrong", mcpKey: "wrong" }).searchRead("res.partner", [], ["name"])).rejects.toBeInstanceOf(OdooAuthError);
  });

  it("times out", async () => {
    odoo.delayMs = 300;
    await expect(client({ api, timeoutMs: 50 }).authenticate()).rejects.toBeInstanceOf(OdooTimeoutError);
  });
});

describe("OdooClient transport", () => {
  it("sends JSON-RPC execute_kw with db, uid and key", async () => {
    const bodies: any[] = [];
    const fetchSpy: typeof fetch = async (url, init) => {
      bodies.push({ url, body: JSON.parse(String(init?.body)) });
      return fetch(url, init);
    };
    await client({ fetch: fetchSpy }).searchRead("res.partner", [["id", "=", 10]], ["name"]);
    expect(bodies[0].body.params).toEqual({ service: "common", method: "authenticate", args: ["testdb", "bot@example.com", "test-api-key", {}] });
    expect(bodies[1].url).toBe(`${odoo.url}/jsonrpc`);
    expect(bodies[1].body.params.args).toEqual(["testdb", 7, "test-api-key", "res.partner", "search_read", [[["id", "=", 10]]], { fields: ["name"] }]);
  });

  it("sends JSON-2 calls with a bearer key and named args", async () => {
    const seen: { url: string; headers: Headers; body: any }[] = [];
    const fetchSpy: typeof fetch = async (url, init) => {
      seen.push({ url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
      return fetch(url, init);
    };
    await client({ api: "json2", fetch: fetchSpy }).read("res.partner", [10], ["name"]);
    expect(seen[0]!.url).toBe(`${odoo.url}/json/2/res.partner/read`);
    expect(seen[0]!.headers.get("authorization")).toBe("bearer test-api-key");
    expect(seen[0]!.headers.get("x-odoo-database")).toBe("testdb");
    expect(seen[0]!.body).toEqual({ ids: [10], fields: ["name"] });
  });

  it("rejects bad logins, and retries login after a failure", async () => {
    await expect(client({ username: "nobody" }).authenticate()).rejects.toBeInstanceOf(OdooAuthError);
    let fail = true;
    const flaky: typeof fetch = async (url, init) => {
      if (fail) {
        fail = false;
        throw new TypeError("fetch failed");
      }
      return fetch(url, init);
    };
    const c = client({ fetch: flaky });
    await expect(c.authenticate()).rejects.toBeInstanceOf(OdooHttpError);
    expect(await c.authenticate()).toBe(7);
  });

  it("reports non-JSON responses as HTTP errors", async () => {
    const html: typeof fetch = async () => new Response("<html>502</html>", { status: 502 });
    await expect(client({ fetch: html }).authenticate()).rejects.toMatchObject({ name: "OdooHttpError", status: 502 });
  });
});

describe("OdooClient over Odoo's MCP server", () => {
  const apis = () => odoo.calls.map((c) => `${c.api} ${c.model} ${c.method}`);

  it("reads over MCP, and writes and calls methods over JSON-2", async () => {
    const c = client({ api: "mcp" });
    await c.searchRead("res.partner", [["email", "!=", false]], ["name"]);
    await c.searchCount("res.partner", []);
    await c.read("res.partner", [10], ["name"]);
    expect(odoo.calls.map((x) => x.api)).toEqual(["mcp", "mcp", "mcp"]);
    odoo.calls.length = 0;
    await c.write("res.partner", [10], { name: "Jane" });
    await c.call("res.partner", "message_post", [[10]], { body: "hi" });
    expect(apis()).toEqual(["json2 res.partner write", "json2 res.partner message_post"]);
  });

  it("reads past Odoo's 200-row pages, with an order that keeps pages apart", async () => {
    const big = new FakeOdoo({ models: { "res.country": { fields: ["code"], records: Array.from({ length: 450 }, (_, i) => ({ id: i + 1, code: "X" })) } } });
    await big.start();
    try {
      const c = client({ api: "mcp", url: big.url });
      const all = await c.searchRead("res.country", [], ["code"], { order: "code" });
      expect(new Set(all.map((r) => r.id)).size).toBe(450);
      expect(big.calls.map((x) => [x.params.offset ?? 0, x.params.limit, x.params.order])).toEqual([0, 200, 400].map((o) => [o, 200, "code, id"]));
      big.calls.length = 0;
      expect((await c.searchRead("res.country", [], ["code"], { limit: 250, offset: 10 })).map((r) => r.id)).toEqual(Array.from({ length: 250 }, (_, i) => i + 11));
      expect(big.calls.map((x) => x.params.limit)).toEqual([200, 50]);
    } finally {
      await big.stop();
    }
  });

  it("reads archived records by id, in the order asked for", async () => {
    const shop = new FakeOdoo({ models: { "loyalty.program": { fields: ["name", "active"], records: [{ id: 1, name: "A", active: true }, { id: 2, name: "B", active: false }, { id: 3, name: "C", active: true }] } } });
    await shop.start();
    try {
      const c = client({ api: "mcp", url: shop.url });
      expect((await c.read("loyalty.program", [3, 1], ["name"])).map((r) => r.name)).toEqual(["C", "A"]);
      expect(shop.calls.map((x) => x.api)).toEqual(["mcp"]);
      expect((await c.read("loyalty.program", [2, 1], ["name"])).map((r) => r.name)).toEqual(["B", "A"]);
      // A context (active_test) is something the MCP tools can't take.
      expect(await c.searchRead("loyalty.program", [], ["name"], { context: { active_test: false } })).toHaveLength(3);
      expect(shop.calls.at(-1)!.api).toBe("json2");
    } finally {
      await shop.stop();
    }
  });

  it("falls back to JSON-2 for models Odoo keeps from its MCP tools, and says so once", async () => {
    const it_ = new FakeOdoo({ models: { "ir.model": { fields: ["model"], records: [{ id: 1, model: "res.partner" }] } } });
    await it_.start();
    try {
      const told: string[] = [];
      const c = client({ api: "mcp", url: it_.url, onMcpFallback: (m, why) => told.push(`${m}: ${why}`) });
      for (let i = 0; i < 2; i++) expect(await c.searchRead("ir.model", [], ["model"])).toEqual([{ id: 1, model: "res.partner" }]);
      expect(told).toHaveLength(1);
      expect(told[0]).toMatch(/ir\.model: .*cannot be used by AI Agents/);
    } finally {
      await it_.stop();
    }
  });

  it("reports a rejected MCP key instead of quietly using JSON-2, and needs one", async () => {
    const c = client({ api: "mcp", mcpKey: "expired" });
    await expect(c.searchRead("res.partner", [], ["name"])).rejects.toThrow(/rejected the MCP key/);
    await expect(c.checkMcp()).rejects.toBeInstanceOf(OdooAuthError);
    expect(odoo.calls).toEqual([]);
    expect(() => client({ api: "mcp", mcpKey: undefined })).toThrow(/needs an MCP key/);
  });

  it("times out, then recovers", async () => {
    const c = client({ api: "mcp", timeoutMs: 100 });
    odoo.delayMs = 300;
    await expect(c.searchRead("res.partner", [], ["name"])).rejects.toBeInstanceOf(OdooTimeoutError);
    odoo.delayMs = 0;
    expect((await c.searchRead("res.partner", [], ["name"])).length).toBeGreaterThan(0);
  });

  it("writes domains as Python literals", () => {
    expect(pythonLiteral(["|", ["active", "=", true], ["ref", "=", null], ["name", "ilike", 'True "x"\n\\ é'], ["id", "in", [1, 2.5]], ["x", "!=", false]])).toBe(
      '["|", ["active", "=", True], ["ref", "=", None], ["name", "ilike", "True \\"x\\"\\n\\\\ é"], ["id", "in", [1, 2.5]], ["x", "!=", False]]',
    );
  });
});
