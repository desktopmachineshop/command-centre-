import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { callFileTool, fileRules, serveFiles } from "../src/local-files";

/** A scratch folder (read and write), an attached file (read only) and a file outside both. */
function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "files-")));
  const scratch = join(root, "scratch");
  mkdirSync(scratch);
  writeFileSync(join(root, "attached.txt"), "Dave's file");
  writeFileSync(join(root, "secret.txt"), "not yours");
  const rules = fileRules(["Skill", "WebSearch", "mcp__brain", `Read(/${scratch}/**)`, `Write(/${scratch}/**)`, `Edit(/${scratch}/**)`, `Read(/${join(root, "attached.txt")})`])!;
  return { root, scratch, rules };
}

describe("file tools", () => {
  it("finds no file access in a run without file rules", () => {
    expect(fileRules(["Skill", "WebSearch", "mcp__brain", "Bash(git:*)"])).toBeNull();
    // A bare Read reads anywhere; a glob other than /** grants nothing rather than a guess.
    expect(fileRules(["Read"])).toEqual({ read: [{ path: "/", tree: true }], write: [] });
    expect(fileRules(["Read(//data/*.md)"])).toBeNull();
  });

  it("reads, writes and edits inside the scratch folder", async () => {
    const { scratch, rules } = setup();
    const file = join(scratch, "deep", "draft.md");
    expect(await callFileTool(rules, undefined, "write", { path: file, content: "one\ntwo\ntwo\n" })).toMatchObject({ isError: false });
    expect(readFileSync(file, "utf8")).toBe("one\ntwo\ntwo\n");
    expect((await callFileTool(rules, undefined, "edit", { path: file, old_string: "two", new_string: "2" })).text).toMatch(/occurs 2 times/);
    expect(await callFileTool(rules, undefined, "edit", { path: file, old_string: "one", new_string: "1" })).toMatchObject({ isError: false });
    expect(await callFileTool(rules, undefined, "edit", { path: file, old_string: "two", new_string: "$&2", replace_all: true })).toMatchObject({ text: expect.stringMatching(/2 changes/) });
    expect(readFileSync(file, "utf8")).toBe("1\n$&2\n$&2\n");
    expect((await callFileTool(rules, undefined, "read", { path: file, offset: 2, limit: 1 })).text).toBe("(lines 2-2 of 4)\n$&2");
    expect((await callFileTool(rules, undefined, "list", { path: scratch })).text).toBe("deep/");
    // A relative path is taken from the run's folder.
    expect((await callFileTool(rules, scratch, "read", { path: "deep/draft.md" })).text).toBe("1\n$&2\n$&2\n");
  });

  it("reads an attached file but doesn't write it, and reaches nothing else", async () => {
    const { root, scratch, rules } = setup();
    expect(await callFileTool(rules, undefined, "read", { path: join(root, "attached.txt") })).toEqual({ text: "Dave's file", isError: false });
    expect(await callFileTool(rules, undefined, "write", { path: join(root, "attached.txt"), content: "x" })).toEqual({ text: expect.stringMatching(/write access.*only read/), isError: true });
    expect(await callFileTool(rules, undefined, "read", { path: join(root, "secret.txt") })).toMatchObject({ isError: true });
    expect(await callFileTool(rules, undefined, "read", { path: join(scratch, "..", "secret.txt") })).toMatchObject({ isError: true });
    expect(await callFileTool(rules, undefined, "write", { path: `${scratch}-other/x`, content: "x" })).toMatchObject({ isError: true });
    // A link in the scratch folder doesn't lead out of it.
    symlinkSync(root, join(scratch, "out"));
    expect(await callFileTool(rules, undefined, "read", { path: join(scratch, "out", "secret.txt") })).toMatchObject({ isError: true });
    expect(await callFileTool(rules, undefined, "write", { path: join(scratch, "out", "new.txt"), content: "x" })).toMatchObject({ isError: true });
  });

  it("serves the tools over HTTP only to a caller with the run's token", async () => {
    const { scratch, rules } = setup();
    const files = await serveFiles(rules, scratch);
    try {
      const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
      const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
      expect((await fetch(files.url, { method: "POST", headers, body })).status).toBe(401);
      expect((await fetch(files.url, { method: "POST", headers: { ...headers, authorization: "Bearer wrong" }, body })).status).toBe(401);
      const ok = await fetch(files.url, { method: "POST", headers: { ...headers, authorization: `Bearer ${files.token}` }, body });
      expect(ok.status).toBe(200);
      expect(((await ok.json()) as any).result.tools.map((t: { name: string }) => t.name)).toEqual(["read", "list", "write", "edit"]);
    } finally {
      await files.close();
    }
    await expect(fetch(files.url, { method: "POST" })).rejects.toThrow();
  });
});
