import { execFile } from "node:child_process";
import { access, constants, readdir, realpath, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join, sep } from "node:path";
import { promisify } from "node:util";

/**
 * Handing back the file cache of big files the server only uses now and then.
 *
 * Linux keeps the pages of a program or model it has read in memory after the process that read
 * them exits, and a container is charged for them: a one-minute agent run left about 380 MB
 * (mostly the Claude Code binary) on Railway's meter for up to three hours. The kernel frees
 * them only under memory pressure, which a container far below its limit never has.
 *
 * `dd iflag=nocache count=0` reads nothing: it asks the kernel to forget the file's cached pages
 * (posix_fadvise DONTNEED, which Node has no call for). Pages a running process has mapped are
 * left alone, so it is safe at any time; the next run reads the file from disk again.
 */

/** Smaller files aren't worth a process each. */
const MIN_BYTES = 1_000_000;

const run = promisify(execFile);

async function find(bin: string, path: string): Promise<string | null> {
  const candidates = isAbsolute(bin) || bin.includes(sep) ? [bin] : path.split(delimiter).filter(Boolean).map((dir) => join(dir, bin));
  for (const file of candidates) {
    try {
      await access(file, constants.X_OK);
      return await realpath(file);
    } catch {
      // not here
    }
  }
  return null;
}

/** The npm package a file belongs to (`…/node_modules/@openai/codex`), or null outside one. */
export function packageDir(file: string): string | null {
  const marker = `${sep}node_modules${sep}`;
  const at = file.indexOf(marker);
  if (at < 0) return null;
  const [scope, name] = file.slice(at + marker.length).split(sep);
  if (!scope || !name) return null;
  return file.slice(0, at + marker.length) + (scope.startsWith("@") ? join(scope, name) : scope);
}

async function bigFiles(root: string, minBytes: number): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
  const files: string[] = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    const file = join(e.parentPath, e.name);
    const size = await stat(file).then((s) => s.size, () => 0);
    if (size >= minBytes) files.push(file);
  }
  return files;
}

/**
 * The files to let go of: each program (by name or path) with the big files of its npm package,
 * where a launcher script keeps the real binary, and everything big under `dirs`.
 */
export async function cachedFiles(options: { bins: string[]; dirs: string[]; path?: string; minBytes?: number }): Promise<string[]> {
  const min = options.minBytes ?? MIN_BYTES;
  const files = new Set<string>();
  for (const bin of options.bins) {
    const file = await find(bin, options.path ?? process.env.PATH ?? "");
    if (!file) continue;
    const pkg = packageDir(file);
    if (pkg) for (const f of await bigFiles(pkg, min)) files.add(f);
    else if ((await stat(file)).size >= min) files.add(file);
  }
  for (const dir of options.dirs) for (const f of await bigFiles(dir, min)) files.add(f);
  return [...files];
}

/** Asks the kernel to forget these files' cached pages. Returns how many it was asked about. */
export async function dropFileCache(files: string[], platform: NodeJS.Platform = process.platform): Promise<number> {
  if (platform !== "linux") return 0;
  let dropped = 0;
  for (const file of files) {
    // One that has gone (an update, a removed voice) is no reason to keep the rest.
    await run("dd", [`if=${file}`, "iflag=nocache", "count=0", "status=none"]).then(
      () => dropped++,
      () => {},
    );
  }
  return dropped;
}
