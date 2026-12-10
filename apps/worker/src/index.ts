import { dirname, join } from "node:path";
import type { Capability } from "@cc/core";
import { prepareCapture } from "./browser";
import { defaultPython, detectCapabilities, resolveEnv, which } from "./capabilities";
import { WorkerClient, type WorkerStatus } from "./client";
import { DEFAULT_DAVINCI_PRESETS, type WorkerConfig } from "./config";
import { claudeHandler } from "./handlers/claude";
import { davinciRenderHandler } from "./handlers/davinci";
import { echoHandler } from "./handlers/echo";
import { ffmpegHandler } from "./handlers/ffmpeg";
import { RedditBrowser, redditBrowserHandler } from "./handlers/reddit";
import { HandlerRegistry } from "./handlers/registry";
import { videoCaptureHandler, videoRenderHandler } from "./handlers/video";
import { detectSetup, refreshProcessPath, setupHandler } from "./setup";

export * from "./browser";
export * from "./capabilities";
export * from "./client";
export * from "./config";
export * from "./handlers/registry";
export * from "./setup";
export * from "./resources";
export * from "./storage";
export { claudeHandler, davinciRenderHandler, echoHandler, ffmpegHandler, videoCaptureHandler, videoRenderHandler };
export { DavinciRenderPayload } from "./handlers/davinci";
export { RedditBrowser, redditBrowserHandler } from "./handlers/reddit";

/** The Reddit window's own Chrome profile, beside worker.json: never Dave's everyday profile. */
export const redditProfileDir = (config: Pick<WorkerConfig, "configPath">): string => join(dirname(config.configPath), "reddit-profile");

/** The built-in job kinds. Add new handlers here. */
export function defaultRegistry(
  config: Pick<WorkerConfig, "ffmpegBin" | "claudeBin" | "claudeDirs" | "workDir"> &
    Partial<Pick<WorkerConfig, "chromiumBin" | "captureProfiles" | "pythonBin" | "davinciPresets">> & {
      /** Posts to Reddit from this PC's browser (one window for the worker's life). */
      reddit?: RedditBrowser;
    },
  capabilities: Capability[] = [],
): HandlerRegistry {
  const ffmpegBin = which(config.ffmpegBin) ?? config.ffmpegBin;
  const video = {
    ffmpegBin,
    chromiumBin: config.chromiumBin ? (which(config.chromiumBin) ?? config.chromiumBin) : undefined,
    captureProfiles: config.captureProfiles,
    gpu: capabilities.includes("gpu"),
  };
  const registry = new HandlerRegistry()
    .register(echoHandler)
    .register(ffmpegHandler(ffmpegBin))
    .register(claudeHandler({ bin: which(config.claudeBin) ?? config.claudeBin, allowedDirs: [config.workDir, ...config.claudeDirs] }))
    .register(videoCaptureHandler(video))
    .register(videoRenderHandler(video))
    // Needs `browser`, so the server only sends it to a PC that offers it.
    .register(redditBrowserHandler(config.reddit ?? { chromiumBin: video.chromiumBin, profileDir: join(config.workDir, "reddit-profile") }))
    .register(setupHandler());
  // Only offered where Resolve and its scripting module were found (or worker.json forces it on).
  if (capabilities.includes("davinci")) {
    const pythonBin = config.pythonBin ?? defaultPython();
    registry.register(
      davinciRenderHandler({
        python: which(pythonBin) ?? pythonBin,
        env: resolveEnv(process.platform, process.env),
        presets: config.davinciPresets ?? DEFAULT_DAVINCI_PRESETS,
        mediaDir: join(config.workDir, "davinci-media"),
      }),
    );
  }
  return registry;
}

/** Detects capabilities and builds a ready-to-start client from resolved config. */
export async function createWorker(
  config: WorkerConfig,
  options: { onStatus?: (s: WorkerStatus) => void; log?: (line: string) => void; onUpdate?: () => void } = {},
) {
  const log = options.log ?? ((line: string) => console.log(line));
  // One Reddit window for the worker's life, whatever re-detection finds; it uses the browser found last.
  let redditChromium: string | null = config.chromiumBin;
  const reddit = new RedditBrowser({
    get chromiumBin() {
      return redditChromium;
    },
    profileDir: redditProfileDir(config),
    window: config.redditWindow,
    log,
  });
  /** What this computer can do now; run again after a setup.install job installed something. */
  const probe = async () => {
    // Windows: pick up programs installed since the desktop app started (e.g. ffmpeg by winget).
    await refreshProcessPath();
    // Screen capture: find a browser and Playwright, and fetch its recorder once. `browser` is
    // only offered when all of it is in place (browser.ts), unless worker.json switches it off.
    const captureOff = config.capabilityOverrides.browser === false || (config.capabilities !== null && !config.capabilities.includes("browser"));
    const capture = captureOff ? { chromiumBin: null, ready: false, why: "switched off in the worker's settings" } : await prepareCapture(config.chromiumBin, { log, ffmpegBin: config.ffmpegBin });
    log(capture.ready ? `[capture] screen capture ready with ${capture.chromiumBin}` : `[capture] screen capture off: ${capture.why}`);
    const capabilities =
      config.capabilities ??
      (await detectCapabilities({
        ffmpegBin: config.ffmpegBin,
        claudeBin: config.claudeBin,
        pythonBin: config.pythonBin,
        chromiumBin: capture.ready ? capture.chromiumBin : null,
        overrides: config.capabilityOverrides,
      }));
    const setup = await detectSetup({ capture: { ready: capture.ready, why: capture.why }, appVersion: config.appVersion, remoteUpdate: !!options.onUpdate && !!config.appVersion, ffmpegBin: config.ffmpegBin, claudeBin: config.claudeBin, chromiumBin: config.chromiumBin, capabilities });
    redditChromium = capture.chromiumBin ?? config.chromiumBin;
    const registry = defaultRegistry({ ...config, chromiumBin: capture.chromiumBin ?? config.chromiumBin, reddit }, capabilities);
    return { capabilities, setup, registry };
  };
  const first = await probe();
  return new WorkerClient({
    wsUrl: config.wsUrl,
    token: config.token,
    node: { id: config.nodeId, name: config.nodeName, capabilities: first.capabilities, setup: first.setup },
    registry: first.registry,
    redetect: probe,
    workDir: config.workDir,
    ...options,
  });
}
