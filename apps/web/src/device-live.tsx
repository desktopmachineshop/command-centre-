import { useEffect, useState } from "react";
import type { LiveJob, NodeLive, ResourceSample } from "@cc/core";
import type { Api } from "./api";
import { Icon } from "./icons";
import { type LiveFeed, useLive, useResync } from "./live";
import { type DeviceRecording, useDeviceRecording } from "./learning/device-narrator";

/**
 * The live card: what a computer's hardware is doing while it works on something for Dave, so he
 * can see a video render or a lesson recording is getting on (and what it costs the machine).
 *
 * Two kinds of work show here. A linked PC running a job (video capture and render, DaVinci,
 * local Claude Code, installs) reports its CPU, memory, GPU and disk every couple of seconds
 * (apps/worker/src/resources.ts, `node.resources`). And this browser recording a lesson's
 * narration with its own voice (learning/device-narrator.ts) shows what a browser can know of its
 * device: the recording's progress, the page's memory, the cores and the battery.
 */

/** A report older than this means the computer stopped reporting: its card goes. */
export const STALE_MS = 15_000;

const JOB_LABELS: Record<string, string> = {
  "video.capture": "Capturing video scenes",
  "video.render": "Rendering a video",
  "davinci.render": "Rendering in DaVinci Resolve",
  "ffmpeg.run": "Running ffmpeg",
  "claude.local": "Running Claude Code",
  "setup.install": "Installing software",
  "social.reddit.browser": "Working in Reddit",
  echo: "Running a test job",
};

/** "Rendering a video", or the job's kind for one this app doesn't know yet. */
export function jobLabel(kind: string): string {
  return JOB_LABELS[kind] ?? kind;
}

/** 1.4 GB, 812 MB. */
export function size(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
}

/** ok below 60%, warn from 60%, high from 85%. */
export function level(fraction: number): "ok" | "warn" | "high" {
  return fraction >= 0.85 ? "high" : fraction >= 0.6 ? "warn" : "ok";
}

/** Drops reports older than STALE_MS (a computer that stopped reporting without saying so). */
export function fresh(nodes: NodeLive[], now = Date.now()): NodeLive[] {
  return nodes.filter((n) => now - Date.parse(n.sample.at) < STALE_MS);
}

/**
 * The computers at work now, kept current from the live feed: loaded once, then each
 * `node.resources` message adds, updates or removes one.
 */
export function useLiveNodes(api: Pick<Api, "liveNodes">, feed: LiveFeed): NodeLive[] {
  const [nodes, setNodes] = useState<Map<string, NodeLive>>(new Map());
  const [now, setNow] = useState(() => Date.now());
  const load = () =>
    api
      .liveNodes()
      .then((list) => setNodes(new Map(list.map((n) => [n.nodeId, n]))))
      .catch(() => {});
  useEffect(() => void load(), [api]);
  useResync(feed, () => void load());
  useLive(feed, (m) => {
    if (m.type !== "node.resources") return;
    setNodes((prev) => {
      const next = new Map(prev);
      if (m.live) next.set(m.nodeId, m.live);
      else next.delete(m.nodeId);
      return next;
    });
  });
  // Checks for computers that went quiet, only while some are listed.
  useEffect(() => {
    if (nodes.size === 0) return;
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, [nodes.size]);
  return fresh([...nodes.values()], now);
}

function Meter({ label, fraction, detail }: { label: string; fraction: number; detail: string }) {
  const pct = Math.round(Math.max(0, Math.min(1, fraction)) * 100);
  return (
    <div className="live-meter">
      <span className="live-meter-label">{label}</span>
      <span className={`live-bar is-${level(fraction)}`} role="meter" aria-label={label} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: `${pct}%` }} />
      </span>
      <span className="live-meter-pct">{pct}%</span>
      <span className="live-meter-detail small muted">{detail}</span>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="live-meter">
      <span className="live-meter-label">{label}</span>
      <span className="live-meter-detail small">{value}</span>
    </div>
  );
}

function JobLine({ job }: { job: LiveJob | null }) {
  if (!job) return <div className="small muted">Finishing a job…</div>;
  const pct = Math.round(job.progress * 100);
  return (
    <>
      <div className="row between small">
        <span>{jobLabel(job.kind)}</span>
        <span className="muted">{pct}%</span>
      </div>
      <div className="progress" role="progressbar" aria-label={`${jobLabel(job.kind)} progress`} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: `${pct}%` }} />
      </div>
    </>
  );
}

/** The card's top line: Live, what is at work, and (docked) the Hide button. */
function LiveHead({ icon, name, onHide }: { icon: "devices" | "learn"; name: string | null; onHide?: () => void }) {
  return (
    <div className="live-head">
      <span className="live-badge">Live</span>
      {name && (
        <>
          <Icon name={icon} size={16} />
          <strong className="clip">{name}</strong>
        </>
      )}
      {onHide && (
        <button type="button" className="ghost icon-btn live-hide" onClick={onHide} aria-label="Hide the live cards" title="Hide">
          <Icon name="close" size={14} />
        </button>
      )}
    </div>
  );
}

type CardProps = {
  /** Docked: tighter, with a shadow. */
  compact?: boolean;
  /** In the computer's own row (the Devices page): its name is already there. */
  inline?: boolean;
  onHide?: () => void;
};

/** The card for one linked PC at work. */
export function NodeLiveCard({ live, compact, inline, onHide }: { live: NodeLive } & CardProps) {
  const s: ResourceSample = live.sample;
  return (
    <section className={`card live-card${compact ? " is-compact" : ""}`} aria-label={`${live.name} at work`} data-help-pane="devices.live">
      <LiveHead icon="devices" name={inline ? null : live.name} onHide={onHide} />
      <JobLine job={live.job} />
      <div className="live-meters">
        <Meter label="CPU" fraction={s.cpu} detail={`${s.cores} cores`} />
        <Meter label="Memory" fraction={s.memTotal ? s.memUsed / s.memTotal : 0} detail={`${size(s.memUsed)} of ${size(s.memTotal)}`} />
        {s.gpu && <Meter label="GPU" fraction={s.gpu.load} detail={s.gpu.memTotal ? `${size(s.gpu.memUsed)} of ${size(s.gpu.memTotal)} video memory` : s.gpu.name} />}
        {s.disk && <Meter label="Disk" fraction={s.disk.total ? 1 - s.disk.free / s.disk.total : 0} detail={`${size(s.disk.free)} free`} />}
      </div>
    </section>
  );
}

// --- this browser, recording a lesson ---

type BrowserFacts = { heapUsed: number | null; heapLimit: number | null; cores: number | null; memoryGb: number | null; battery: { level: number; charging: boolean } | null };

type BatteryManager = EventTarget & { level: number; charging: boolean };

/** What a browser can tell about its device: Chrome's page memory, the cores, its memory class and battery. */
function readFacts(battery: BatteryManager | null): BrowserFacts {
  const mem = (performance as Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
  const nav = navigator as Navigator & { deviceMemory?: number };
  return {
    heapUsed: mem?.usedJSHeapSize ?? null,
    heapLimit: mem?.jsHeapSizeLimit ?? null,
    cores: nav.hardwareConcurrency || null,
    memoryGb: nav.deviceMemory ?? null,
    battery: battery ? { level: battery.level, charging: battery.charging } : null,
  };
}

/** Whether this browser is busy recording a lesson (not done or failed). */
export function recordingBusy(r: DeviceRecording | null): r is DeviceRecording {
  return !!r && (r.phase === "voice" || r.phase === "recording" || r.phase === "saving");
}

/** How far the lesson recording is: the voice download first, then the sentences, then saving. */
export function recordingStep(r: DeviceRecording): { label: string; fraction: number } {
  if (r.phase === "voice") return { label: "Downloading the narrator's voice", fraction: r.download ?? 0 };
  if (r.phase === "saving") return { label: "Saving the lesson recording", fraction: 1 };
  return { label: "Recording a lesson", fraction: r.total ? r.done / r.total : 0 };
}

function useBrowserFacts(active: boolean): BrowserFacts | null {
  const [facts, setFacts] = useState<BrowserFacts | null>(null);
  useEffect(() => {
    if (!active) return setFacts(null);
    let battery: BatteryManager | null = null;
    const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryManager> };
    nav
      .getBattery?.()
      .then((b) => (battery = b))
      .catch(() => {});
    const read = () => setFacts(readFacts(battery));
    read();
    const t = setInterval(read, 2000);
    return () => clearInterval(t);
  }, [active]);
  return facts;
}

/** The card for this browser while it records a lesson; nothing otherwise. */
export function BrowserLiveCard({ compact, onHide }: CardProps) {
  const recording = useDeviceRecording();
  const busy = recordingBusy(recording);
  const facts = useBrowserFacts(busy);
  if (!busy || !facts) return null;
  const step = recordingStep(recording);
  const pct = Math.round(step.fraction * 100);
  return (
    <section className={`card live-card${compact ? " is-compact" : ""}`} aria-label="This device at work" data-help-pane="devices.live">
      <LiveHead icon="learn" name="This device" onHide={onHide} />
      <div className="row between small">
        <span>{step.label}</span>
        <span className="muted">{recording.phase === "recording" && recording.total ? `${recording.done} of ${recording.total} lines` : `${pct}%`}</span>
      </div>
      <div className="progress" role="progressbar" aria-label={`${step.label} progress`} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: `${pct}%` }} />
      </div>
      <div className="live-meters">
        {facts.heapUsed !== null && facts.heapLimit ? (
          <Meter label="Memory" fraction={facts.heapUsed / facts.heapLimit} detail={`this page: ${size(facts.heapUsed)} of ${size(facts.heapLimit)}`} />
        ) : facts.memoryGb ? (
          <Fact label="Memory" value={`about ${facts.memoryGb} GB in this device`} />
        ) : null}
        {facts.cores && <Fact label="CPU" value={`${facts.cores} cores`} />}
        {facts.battery && <Meter label="Battery" fraction={facts.battery.level} detail={facts.battery.charging ? "charging" : "on battery"} />}
      </div>
      <p className="small muted live-note">Browsers don't show CPU or GPU load. Keep this page open until it's done.</p>
    </section>
  );
}

/**
 * The live cards, docked at the bottom right of every page while something is at work (above the
 * lesson player and the phone's tab bar). Hide (on the top card) folds them to a small "at work" button for the
 * rest of the visit. The Devices page shows the same cards in place, so the dock stays out of its way.
 */
export function LiveDock({ api, feed, hidden }: { api: Pick<Api, "liveNodes">; feed: LiveFeed; hidden: boolean }) {
  const nodes = useLiveNodes(api, feed);
  const recording = recordingBusy(useDeviceRecording());
  const [folded, setFolded] = useState(false);
  const count = nodes.length + (recording ? 1 : 0);
  if (hidden || count === 0) return null;
  if (folded) {
    return (
      <div className="live-dock">
        <button type="button" className="live-pill" onClick={() => setFolded(false)} aria-label={`Show what's at work: ${count === 1 ? "1 device" : `${count} devices`}`}>
          <span className="live-dot" aria-hidden="true" /> {count === 1 ? "1 device at work" : `${count} devices at work`}
        </button>
      </div>
    );
  }
  return (
    <div className="live-dock" role="region" aria-label="Devices at work">
      {nodes.map((n, i) => (
        <NodeLiveCard key={n.nodeId} live={n} compact onHide={i === 0 ? () => setFolded(true) : undefined} />
      ))}
      {recording && <BrowserLiveCard compact onHide={nodes.length === 0 ? () => setFolded(true) : undefined} />}
    </div>
  );
}
