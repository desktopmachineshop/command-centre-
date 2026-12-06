import { spawn } from "node:child_process";

/**
 * A helper process for the speech engines (sherpa-onnx). The models run in their own process,
 * not in the server's, because the native memory they take is not given back when a model is
 * dropped: in the server's own process the resident size only ever grew (0.6 → 2 GB over four
 * days of daily narration). A child process that exits when idle hands all of it back.
 *
 * Shaped like a worker thread (postMessage / on / terminate), so the engine treats both alike.
 */
export interface HostLike<M = unknown> {
  postMessage(message: unknown, transfer?: ArrayBuffer[]): void;
  on(event: "message", listener: (message: M) => void): unknown;
  on(event: "error" | "exit", listener: (arg: unknown) => void): unknown;
  terminate(): Promise<number> | void;
}

/**
 * The lines a helper's source starts with: `parentPort` and `workerData` as a worker thread has
 * them, backed by the IPC channel, and an exit when the server goes away.
 */
export const HOST_PREAMBLE = `
const workerData = JSON.parse(process.env.CC_HOST_DATA || "{}");
const parentPort = {
  postMessage: (m) => { if (process.connected) process.send(m); },
  on: (event, fn) => process.on(event, fn),
};
process.on("disconnect", () => process.exit(0));
`;

/** Starts `source` (plain CommonJS, after HOST_PREAMBLE) in a new Node process. */
export function spawnHost<M>(source: string, data: unknown): HostLike<M> {
  const proc = spawn(process.execPath, ["-e", HOST_PREAMBLE + source], {
    stdio: ["ignore", "inherit", "inherit", "ipc"],
    // "advanced" carries typed arrays (audio) across, which JSON can't.
    serialization: "advanced",
    env: { ...process.env, CC_HOST_DATA: JSON.stringify(data) },
  });
  return {
    postMessage: (message) => {
      if (proc.connected) proc.send(message as never);
    },
    // Typed loosely here: HostLike's overloads give each event its listener shape.
    on: (event: string, listener: (arg: any) => void) => proc.on(event, listener),
    terminate: () => {
      proc.kill();
    },
  };
}

/** Speaks in the helper process: loads voices on request and keeps them until told to drop them. */
export const TTS_HOST = `
const so = require(workerData.sherpa);
const voices = new Map();
const fail = (err) => String((err && err.message) || err);
parentPort.on("message", async (m) => {
  if (m.type === "load") {
    const started = Date.now();
    try {
      const tts = await so.OfflineTts.createAsync(m.config);
      voices.set(m.key, tts);
      parentPort.postMessage({ type: "loaded", key: m.key, ms: Date.now() - started, sampleRate: tts.sampleRate, rss: Math.round(process.memoryUsage().rss / 1e6) });
    } catch (err) {
      parentPort.postMessage({ type: "failed", key: m.key, message: fail(err) });
    }
  } else if (m.type === "drop") voices.delete(m.key);
  else if (m.type === "generate") {
    const tts = voices.get(m.key);
    if (!tts) return parentPort.postMessage({ type: "error", id: m.id, message: "that voice isn't loaded" });
    try {
      const a = await tts.generateAsync({ text: m.text, sid: m.sid, speed: m.speed });
      parentPort.postMessage({ type: "audio", id: m.id, samples: a.samples, sampleRate: a.sampleRate });
    } catch (err) {
      parentPort.postMessage({ type: "error", id: m.id, message: fail(err) });
    }
  }
});
`;

export type TtsHostMessage =
  | { type: "loaded"; key: string; ms: number; sampleRate: number; rss: number }
  | { type: "failed"; key: string; message: string }
  | { type: "audio"; id: number; samples: Float32Array; sampleRate: number }
  | { type: "error"; id: number; message: string };
