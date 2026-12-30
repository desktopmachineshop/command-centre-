import { describe, expect, it } from "vitest";
import { namesOfNote, privateNames, publicText } from "../src/public-text";

const clean = (text: string, names: string[] = []) => publicText(text, names).text;

describe("publicText", () => {
  it("takes out contacts' names however they are written", () => {
    const names = ["Jane Doe", "Spindle Supplies Ltd", "Kestrel", "Zoë Müller (accounts)"];
    expect(clean("Quote for Jane Doe at Spindle Supplies Limited.", names)).toBe("Quote for [name] at [name].");
    expect(clean("JANE DOE, dms/people/jane-doe.md, spindle_supplies", names)).toBe("[name], dms/people/[name].md, [name]");
    expect(clean("Zoë Müller rang", names)).toBe("[name] rang");
    // Named in full once, then by first name.
    expect(clean("Jane Doe rang. Jane wants a refund.", names)).toBe("[name] rang. [name] wants a refund.");
    // One word: only as it is spelt, and not inside another word.
    expect(clean("Kestrel rang about the kestrel in KestrelService.ts", names)).toBe("[name] rang about the kestrel in KestrelService.ts");
  });

  it("takes the longest name first", () => {
    expect(clean("Jane Doe Engineering rang", ["Jane Doe", "Jane Doe Engineering"])).toBe("[name] rang");
  });

  it("keeps Dave, his businesses and the services the app uses, even when they are contacts", () => {
    const text = "Dave asked Desktop Machine Shop to post it with UPS from the Command Centre; Odoo and GitHub failed. An Order was made.";
    expect(publicText(text, ["Dave", "Desktop Machine Shop", "UPS", "Command Centre", "Odoo", "GitHub Inc.", "Order", "Al", "42"])).toEqual({ text, removed: {} });
  });

  it("copes with names that hold regex characters", () => {
    expect(clean("From A+B (Tools) and C.O.G. today", ["A+B", "C.O.G."])).toBe("From [name] (Tools) and [name] today");
  });

  it("takes out contact details", () => {
    expect(clean("jane.doe+x@mail.example.co.uk, +44 7700 900123 or 01632 960 123, LS1 4AP")).toBe("[email], [phone] or [phone], [postcode]");
  });

  it("takes out references and record ids", () => {
    expect(clean("S00042, RFQ P00042, INV/2026/00042, WH/OUT/00042, order #1042, partner 28, partner_id=28")).toBe(
      "[reference], RFQ [reference], [reference], [reference], order #[reference], partner [reference], partner_id=[reference]",
    );
  });

  it("takes out amounts", () => {
    expect(clean("20 at £7.25, $9.75 each, €1,250.00, £3k, £10-£12 or 50 GBP")).toBe("20 at [amount], [amount] each, [amount], [amount], [amount] or [amount]");
  });

  it("keeps what a run cost, but not a price that mentions a run", () => {
    const cost = "Four runs recorded $1.14 and $1.18.\nEach pair cost about $0.08-0.16 per run. The session's total was $5.84.";
    expect(clean(cost)).toBe(cost);
    expect(clean("The run updated the supplier's quote to $9.75.")).toBe("The run updated the supplier's quote to [amount].");
    expect(clean("A production run at $400.")).toBe("A production run at [amount].");
    expect(clean("The run took £4.")).toBe("The run took [amount]."); // runs are billed in dollars
    expect(clean("Four runs cost $1.14. It sold for $31.50.")).toBe("Four runs cost $1.14. It sold for [amount].");
  });

  it("takes out credentials", () => {
    const token = `ghp_${"a1B2".repeat(9)}`;
    expect(clean(`token ${token}, Bearer abcdefghijklmnop1234, https://x.test/cb?code=abc123&state=1`)).toBe("token [secret], Bearer [secret], https://x.test/cb?code=[secret]&state=1");
  });

  it("leaves technical text alone", () => {
    const text = [
      "Task 4cc34f8b-37fb-4d29-be24-cd2497264e12, commit 0123456789abcdef, 2026-12-28T10:00:00Z, port 5432, HTTP 403, #1042.",
      "`apps/server/src/code.ts:210`, `select path from brain_notes where $1 = '' or left(path, length($1)) = $1`, `0024_server_log`",
      "```sh\necho $1 $12\n```",
      "claude-code@2.1.356, @cc/server, S3, P1, `packages/pa/src/contacts/service.ts`, 20 x 3 lines, 10.0.0.1",
    ].join("\n");
    expect(publicText(text, ["Jane Doe"])).toEqual({ text, removed: {} });
  });
});

describe("namesOfNote", () => {
  it("reads people, customer and supplier notes, and nothing else", () => {
    expect(namesOfNote("people/jane-doe.md", "Jane Doe (customer)")).toEqual(["Jane Doe (customer)", "jane doe"]);
    expect(namesOfNote("dms/suppliers/kestrel.md", "Kestrel Ltd")).toEqual(["Kestrel Ltd", "Kestrel"]);
    expect(namesOfNote("dms/people/README.md", "People")).toEqual([]);
    expect(namesOfNote("dms/products/collet.md", "Collet")).toEqual([]);
  });
});

describe("privateNames", () => {
  it("joins the sources and keeps the list for a while", async () => {
    let now = 0;
    let reads = 0;
    const names = privateNames([async () => [`Jane ${++reads}`], async () => ["Kestrel"]], 1000, () => now);
    expect(await names()).toEqual(["Jane 1", "Kestrel"]);
    now = 999;
    expect(await names()).toEqual(["Jane 1", "Kestrel"]);
    now = 1000;
    expect(await names()).toEqual(["Jane 2", "Kestrel"]);
  });

  it("refuses when the names can't be read, unless there is an earlier list", async () => {
    let now = 0;
    let down = true;
    const names = privateNames([async () => (down ? Promise.reject(new Error("Odoo is down")) : ["Jane Doe"])], 1000, () => now);
    await expect(names()).rejects.toThrow(/Nothing was sent to GitHub.*Odoo is down/);
    down = false;
    expect(await names()).toEqual(["Jane Doe"]);
    down = true;
    now = 5000;
    expect(await names()).toEqual(["Jane Doe"]);
  });
});
