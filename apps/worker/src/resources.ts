import { execFile } from "node:child_process";
import { statfs } from "node:fs/promises";
import { cpus, freemem, totalmem } from "node:os";
import { join } from "node:path";
import type { ResourceSample } from "@cc/core";
import { which } from "./capabilities";

/** CPU time counters, summed over all cores. */
export type CpuTimes = { busy: number; total: number };

/** Sums every core's counters (from os.cpus()). */
export function cpuTimes(list: Pick<ReturnType<typeof cpus>[number], "times">[] = cpus()): CpuTimes {
  let busy = 0;
  let total = 0;
  for (const { times } of list) {
    const all = times.user + times.nice + times.sys + times.idle + times.irq;
    total += all;
    busy += all - times.idle;
  }
  return { busy, total };
}

/** The share of CPU time in use between two readings, 0-1. */
export function cpuLoad(before: CpuTimes, after: CpuTimes): number {
  const total = after.total - before.total;
  if (total <= 0) return 0;
  return Math.max(0, Math.min(1, (after.busy - before.busy) / total));
}

/**
 * Reads `nvidia-smi --query-gpu=name,utilization.gpu,memory.used,memory.total
 * --format=csv,noheader,nounits` (memory in MiB). Several cards: the busiest one.
 */
export function parseNvidiaSmi(out: string): ResourceSample["gpu"] {
  let best: ResourceSample["gpu"] = null;
  for (const line of out.split(/\r?\n/)) {
    const [name, load, used, total] = line.split(",").map((f) => f.trim());
    if (!name || load === undefined || used === undefined || total === undefined) continue;
    const [l, u, t] = [Number(load), Number(used), Number(total)];
    if (![l, u, t].every(Number.isFinite)) continue;
    const gpu = { name, load: Math.max(0, Math.min(1, l / 100)), memUsed: u * 1024 * 1024, memTotal: t * 1024 * 1024 };
    if (!best || gpu.load > best.load) best = gpu;
  }
  return best;
}

function nvidiaSmi(): string | null {
  return (
    which("nvidia-smi") ??
    (process.platform === "win32" ? which(join(process.env.ProgramFiles ?? "C:\\Program Files", "NVIDIA Corporation", "NVSMI", "nvidia-smi.exe")) : null)
  );
}

function run(cmd: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 4000, windowsHide: true }, (err, stdout) => resolve(err ? null : stdout));
  });
}

export interface ResourceReader {
  /** One sample; CPU load is measured since the previous call (or since the reader was made). */
  sample(): Promise<ResourceSample>;
}

/**
 * Reads this computer's CPU, memory, the job drive's free space and (with an NVIDIA card) the
 * GPU, for the live card in the app. Only while a job runs: WorkerClient starts and stops it.
 * A GPU that doesn't answer once isn't asked again, so a missing driver costs one try.
 */
export function createResourceReader(opts: { workDir: string; gpu: boolean; now?: () => Date }): ResourceReader {
  let last = cpuTimes();
  let smi: string | null | undefined = opts.gpu ? undefined : null;
  const now = opts.now ?? (() => new Date());
  return {
    async sample() {
      const times = cpuTimes();
      const cpu = cpuLoad(last, times);
      last = times;
      if (smi === undefined) smi = nvidiaSmi();
      const [gpu, disk] = await Promise.all([
        smi
          ? run(smi, ["--query-gpu=name,utilization.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"]).then((out) => {
              const parsed = out ? parseNvidiaSmi(out) : null;
              if (!parsed) smi = null;
              return parsed;
            })
          : Promise.resolve(null),
        statfs(opts.workDir)
          .then((s) => ({ free: s.bavail * s.bsize, total: s.blocks * s.bsize }))
          .catch(() => null),
      ]);
      const total = totalmem();
      return { at: now().toISOString(), cpu, cores: Math.max(1, cpus().length), memUsed: Math.max(0, total - freemem()), memTotal: total, gpu, disk };
    },
  };
}
