import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cpuLoad, cpuTimes, createResourceReader, parseNvidiaSmi } from "../src/resources";

const core = (user: number, idle: number) => ({ times: { user, nice: 0, sys: 0, idle, irq: 0 } });

describe("this computer's resources, for the app's live card", () => {
  it("measures CPU load between two readings, over every core", () => {
    const before = cpuTimes([core(100, 900), core(100, 900)]);
    const after = cpuTimes([core(400, 1100), core(200, 1300)]);
    // 400 busy of 1000 in the interval
    expect(cpuLoad(before, after)).toBeCloseTo(0.4);
    expect(cpuLoad(after, after)).toBe(0);
  });

  it("reads nvidia-smi, keeping the busiest card", () => {
    const out = "NVIDIA GeForce RTX 3060, 12, 1024, 12288\r\nNVIDIA GeForce RTX 4090, 87, 20000, 24564\r\n";
    expect(parseNvidiaSmi(out)).toEqual({ name: "NVIDIA GeForce RTX 4090", load: 0.87, memUsed: 20000 * 1024 * 1024, memTotal: 24564 * 1024 * 1024 });
    expect(parseNvidiaSmi("")).toBeNull();
    expect(parseNvidiaSmi("NVIDIA-SMI has failed because it couldn't communicate with the NVIDIA driver.")).toBeNull();
  });

  it("samples memory and the job drive, with no GPU on a computer without one", async () => {
    const reader = createResourceReader({ workDir: mkdtempSync(join(tmpdir(), "cc-res-")), gpu: false, now: () => new Date("2026-12-10T10:00:00Z") });
    const s = await reader.sample();
    expect(s.at).toBe("2026-12-10T10:00:00.000Z");
    expect(s.cpu).toBeGreaterThanOrEqual(0);
    expect(s.cpu).toBeLessThanOrEqual(1);
    expect(s.cores).toBeGreaterThan(0);
    expect(s.memTotal).toBeGreaterThan(0);
    expect(s.memUsed).toBeGreaterThan(0);
    expect(s.memUsed).toBeLessThanOrEqual(s.memTotal);
    expect(s.gpu).toBeNull();
    expect(s.disk!.total).toBeGreaterThan(0);
    expect(s.disk!.free).toBeLessThanOrEqual(s.disk!.total);
  });
});
