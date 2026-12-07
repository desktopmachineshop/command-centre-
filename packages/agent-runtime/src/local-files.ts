import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

/**
 * File access for the runners that have no file tools of their own (Codex without a shell,
 * Gemini), limited to what Claude Code's permission rules in `allowedTools` grant it:
 * `Read(//abs/dir/**)`, `Read(//abs/file)`, `Write(...)`, `Edit(...)`, or a bare `Read` for
 * any file. They are the task's scratch folder, Dave's attached files and the run's skills.
 * Write and Edit allow the same paths to be read: a file can't be edited unseen.
 */
export const FILES_SERVER = "files";

interface Rule {
  path: string;
  tree: boolean;
}
export interface FileRules {
  read: Rule[];
  write: Rule[];
}

const RULE = /^(Read|Write|Edit)(?:\((.*)\))?$/;
const MAX_READ_BYTES = 2_000_000;
const MAX_WRITE_BYTES = 5_000_000;
const MAX_OUTPUT = 100_000;
const MAX_LINES = 2000;
const MAX_ENTRIES = 500;

/** The file rules in a run's allowedTools; null when it grants no file access. */
export function fileRules(allowed: readonly string[]): FileRules | null {
  const rules: FileRules = { read: [], write: [] };
  for (const entry of allowed) {
    const m = RULE.exec(entry);
    if (!m) continue;
    const rule = parseRule(m[2]);
    if (!rule) continue;
    rules.read.push(rule);
    if (m[1] !== "Read") rules.write.push(rule);
  }
  return rules.read.length ? rules : null;
}

/** `//abs/dir/**` or `//abs/file` (Claude Code's spelling of an absolute path); none means anywhere. */
function parseRule(spec: string | undefined): Rule | null {
  if (spec === undefined || spec === "**" || spec === "//**") return { path: "/", tree: true };
  let path = spec.startsWith("//") ? spec.slice(1) : spec;
  if (!path.startsWith("/")) return null; // relative or ~ rules are never given here
  const tree = path.endsWith("/**");
  if (tree) path = path.slice(0, -3) || "/";
  if (/[*?[\]{}]/.test(path)) return null; // other globs: not granted rather than guessed
  return { path: real(path), tree };
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function covers(rules: Rule[], path: string): boolean {
  return rules.some((r) => (r.tree ? r.path === "/" || path === r.path || path.startsWith(`${r.path}/`) : path === r.path));
}

/** The file's real path (links followed, so none leads outside), or of where it would be made. */
function realTarget(path: string): string {
  if (existsSync(path)) return realpathSync(path);
  let dir = dirname(path);
  const rest = [basename(path)];
  while (!existsSync(dir) && dirname(dir) !== dir) {
    rest.unshift(basename(dir));
    dir = dirname(dir);
  }
  return join(realpathSync(dir), ...rest);
}

class FileToolError extends Error {}

/** The tools, in MCP's shape. */
export const FILE_TOOLS = [
  {
    name: "read",
    description:
      "Read a text file you have access to (this task's scratch folder, files Dave attached, your skills' folders). Give an absolute path. Long files come in parts: pass offset (the first line, from 1) and limit (lines) for the next part.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute path of the file" },
        offset: { type: "number", description: "First line to return, counted from 1" },
        limit: { type: "number", description: `How many lines (default and most ${MAX_LINES})` },
      },
      required: ["path"],
    },
  },
  {
    name: "list",
    description: "List a folder you have access to: its files, and its folders (ending in /).",
    inputSchema: { type: "object", properties: { path: { type: "string", description: "Absolute path of the folder" } }, required: ["path"] },
  },
  {
    name: "write",
    description: "Write a whole text file where you may write (this task's scratch folder), replacing it if it exists. Folders on the way are made.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "Absolute path of the file" }, content: { type: "string", description: "The whole new contents" } },
      required: ["path", "content"],
    },
  },
  {
    name: "edit",
    description: "Replace exact text in a file where you may write. old_string must occur exactly once unless replace_all is true.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Absolute path of the file" },
        old_string: { type: "string", description: "The exact text to replace" },
        new_string: { type: "string", description: "The text to put in its place" },
        replace_all: { type: "boolean", description: "Replace every occurrence" },
      },
      required: ["path", "old_string", "new_string"],
    },
  },
] as const;

/** Runs one file tool; the text to show the agent, or an error to report as the tool's failure. */
export async function callFileTool(rules: FileRules, cwd: string | undefined, name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  try {
    return { text: await fileTool(rules, cwd, name, args), isError: false };
  } catch (err) {
    if (err instanceof FileToolError) return { text: err.message, isError: true };
    const code = (err as NodeJS.ErrnoException).code;
    const message = code === "ENOENT" ? "No such file or folder" : code === "EISDIR" ? "That is a folder: use list" : code === "ENOTDIR" ? "That is not a folder" : (err as Error).message;
    return { text: message, isError: true };
  }
}

async function fileTool(rules: FileRules, cwd: string | undefined, name: string, args: Record<string, unknown>): Promise<string> {
  const given = typeof args.path === "string" ? args.path.trim() : "";
  if (!given) throw new FileToolError("Give the path of the file");
  const path = realTarget(isAbsolute(given) ? given : resolve(cwd ?? "/", given));
  const writing = name === "write" || name === "edit";
  if (!covers(writing ? rules.write : rules.read, path)) {
    throw new FileToolError(`You don't have ${writing ? "write" : "read"} access to ${given}.${writing && covers(rules.read, path) ? " You can only read it." : ""}`);
  }
  switch (name) {
    case "read": {
      const info = await stat(path);
      if (info.isDirectory()) throw new FileToolError("That is a folder: use list");
      if (info.size > MAX_READ_BYTES) throw new FileToolError(`The file is too large to read here (${info.size} bytes)`);
      const bytes = await readFile(path);
      if (bytes.subarray(0, 8192).includes(0)) throw new FileToolError(`This is a binary file (${info.size} bytes), which can't be read as text`);
      const lines = bytes.toString("utf8").split("\n");
      const from = Math.max(1, Math.floor(Number(args.offset) || 1));
      const count = Math.min(MAX_LINES, Math.max(1, Math.floor(Number(args.limit) || MAX_LINES)));
      let text = lines.slice(from - 1, from - 1 + count).join("\n");
      let to = Math.min(lines.length, from - 1 + count);
      if (text.length > MAX_OUTPUT) {
        text = text.slice(0, MAX_OUTPUT);
        to = from - 1 + text.split("\n").length;
      }
      return to < lines.length || from > 1 ? `(lines ${from}-${to} of ${lines.length})\n${text}` : text;
    }
    case "list": {
      const entries = await readdir(path, { withFileTypes: true });
      const names = entries.map((e) => (e.isDirectory() ? `${e.name}/` : e.name)).sort();
      if (!names.length) return "(empty)";
      return names.length > MAX_ENTRIES ? `${names.slice(0, MAX_ENTRIES).join("\n")}\n(and ${names.length - MAX_ENTRIES} more)` : names.join("\n");
    }
    case "write": {
      if (typeof args.content !== "string") throw new FileToolError("Give the content to write");
      if (Buffer.byteLength(args.content) > MAX_WRITE_BYTES) throw new FileToolError("That is too much to write in one file");
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, args.content);
      return `Wrote ${given} (${Buffer.byteLength(args.content)} bytes)`;
    }
    case "edit": {
      const old = args.old_string;
      if (typeof old !== "string" || !old) throw new FileToolError("Give old_string, the exact text to replace");
      if (typeof args.new_string !== "string") throw new FileToolError("Give new_string");
      const text = await readFile(path, "utf8");
      const found = text.split(old).length - 1;
      if (!found) throw new FileToolError("old_string isn't in the file (it must match exactly, spaces and line breaks included)");
      if (found > 1 && args.replace_all !== true) throw new FileToolError(`old_string occurs ${found} times: add more of the text around it, or set replace_all`);
      const next = args.replace_all === true ? text.split(old).join(args.new_string) : text.replace(old, () => args.new_string as string);
      if (Buffer.byteLength(next) > MAX_WRITE_BYTES) throw new FileToolError("The file would be too large");
      await writeFile(path, next);
      return `Edited ${given} (${found} ${found === 1 ? "change" : "changes"})`;
    }
    default:
      throw new FileToolError(`There is no file tool called ${name}`);
  }
}

/** The file tools as an MCP server, for the length of one run. */
function mcpServer(rules: FileRules, cwd: string | undefined): Server {
  const server = new Server({ name: FILES_SERVER, version: "1.0.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: FILE_TOOLS.map((t) => ({ ...t })) as any }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { text, isError } = await callFileTool(rules, cwd, req.params.name, (req.params.arguments ?? {}) as Record<string, unknown>);
    return { content: [{ type: "text", text }], isError };
  });
  return server;
}

export interface FilesEndpoint {
  url: string;
  /** Bearer token the endpoint requires (random, for this run only). */
  token: string;
  close(): Promise<void>;
}

/**
 * Serves the file tools over streamable HTTP on 127.0.0.1, on a port of its own, for a runner
 * whose agent only reaches tools as MCP servers (Codex). Only a caller with the token gets in.
 */
export async function serveFiles(rules: FileRules, cwd: string | undefined): Promise<FilesEndpoint> {
  const token = randomBytes(24).toString("hex");
  const expected = Buffer.from(`Bearer ${token}`);
  const http = createServer(async (req, res) => {
    const given = Buffer.from(req.headers.authorization ?? "");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      res.writeHead(401).end();
      return;
    }
    try {
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      await mcpServer(rules, cwd).connect(transport);
      res.on("close", () => void transport.close());
      await transport.handleRequest(req, res);
    } catch (err) {
      if (!res.headersSent) res.writeHead(500).end((err as Error).message);
    }
  });
  await new Promise<void>((ok, fail) => {
    http.once("error", fail);
    http.listen(0, "127.0.0.1", () => ok());
  });
  const { port } = http.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    token,
    close: () =>
      new Promise((done) => {
        http.closeAllConnections();
        http.close(() => done());
      }),
  };
}
