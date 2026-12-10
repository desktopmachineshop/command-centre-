import { describe, expect, it } from "vitest";
import type { NodeLive } from "@cc/core";
import { fresh, jobLabel, level, recordingBusy, recordingStep, size, STALE_MS } from "../src/device-live";

const live = (nodeId: string, at: string): NodeLive => ({
  nodeId,
  name: nodeId,
  sample: { at, cpu: 0.5, cores: 8, memUsed: 1, memTotal: 2, gpu: null, disk: null },
  job: { id: "j", kind: "video.render", progress: 0.3 },
});

describe("the live card", () => {
  it("names the work in plain words", () => {
    expect(jobLabel("video.render")).toBe("Rendering a video");
    expect(jobLabel("davinci.render")).toBe("Rendering in DaVinci Resolve");
    expect(jobLabel("something.new")).toBe("something.new");
  });

  it("sizes and colours its meters", () => {
    expect(size(512)).toBe("512 B");
    expect(size(1.5 * 1024 ** 3)).toBe("1.5 GB");
    expect(size(812 * 1024 ** 2)).toBe("812 MB");
    expect([level(0.2), level(0.6), level(0.85), level(1)]).toEqual(["ok", "warn", "high", "high"]);
  });

  it("drops a computer that stopped reporting", () => {
    const now = Date.parse("2026-12-10T10:00:00Z");
    const recent = live("studio", new Date(now - 2000).toISOString());
    const quiet = live("laptop", new Date(now - STALE_MS - 1).toISOString());
    expect(fresh([recent, quiet], now)).toEqual([recent]);
  });

  it("follows a lesson recording on this device: the voice, the lines, then saving", () => {
    const base = { path: "l.md", download: null, done: 0, total: 0, error: null };
    expect(recordingBusy(null)).toBe(false);
    expect(recordingBusy({ ...base, phase: "done" })).toBe(false);
    expect(recordingBusy({ ...base, phase: "failed" })).toBe(false);
    expect(recordingStep({ ...base, phase: "voice", download: 0.25 })).toEqual({ label: "Downloading the narrator's voice", fraction: 0.25 });
    expect(recordingStep({ ...base, phase: "recording", done: 30, total: 120 })).toEqual({ label: "Recording a lesson", fraction: 0.25 });
    expect(recordingStep({ ...base, phase: "saving" })).toEqual({ label: "Saving the lesson recording", fraction: 1 });
  });
});
