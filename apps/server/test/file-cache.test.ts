import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { cachedFiles, dropFileCache, packageDir } from "../src/file-cache";

const root = () => realpathSync(mkdtempSync(join(tmpdir(), "file-cache-")));
const put = (file: string, bytes: number) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.alloc(bytes, 1));
  chmodSync(file, 0o755);
  return file;
};

describe("file cache", () => {
  it("names the npm package a file is in", () => {
    expect(packageDir("/usr/local/lib/node_modules/@openai/codex/bin/codex.js")).toBe("/usr/local/lib/node_modules/@openai/codex");
    expect(packageDir("/usr/local/lib/node_modules/tool/cli.js")).toBe("/usr/local/lib/node_modules/tool");
    expect(packageDir("/usr/bin/git")).toBeNull();
  });

  it("finds the binary behind a launcher script, and the big files of a folder", async () => {
    const dir = root();
    const launcher = put(join(dir, "lib/node_modules/@openai/codex/bin/codex.js"), 10);
    const real = put(join(dir, "lib/node_modules/@openai/codex/node_modules/@openai/codex-linux-x64/codex"), 5000);
    put(join(dir, "lib/node_modules/other/big"), 5000);
    mkdirSync(join(dir, "bin"));
    symlinkSync(launcher, join(dir, "bin/codex"));
    const plain = put(join(dir, "bin/claude"), 5000);
    const model = put(join(dir, "models/voice/a.onnx"), 5000);
    put(join(dir, "models/voice/tokens.txt"), 10);

    const files = await cachedFiles({ bins: ["codex", "claude", "missing"], dirs: [join(dir, "models"), join(dir, "nowhere")], path: join(dir, "bin"), minBytes: 1000 });
    expect(files.sort()).toEqual([real, plain, model].sort());
  });

  it.skipIf(process.platform !== "linux")("leaves the files as they were and passes over one that has gone", async () => {
    const file = put(join(root(), "with space"), 5000);
    expect(await dropFileCache([`${file}.gone`, file])).toBe(1);
    expect(readFileSync(file)).toEqual(Buffer.alloc(5000, 1));
  });

  it("does nothing away from Linux", async () => {
    expect(await dropFileCache(["/any"], "win32")).toBe(0);
  });
});
