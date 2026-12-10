import { z } from "zod";
import { AgentMessage, Capability, Event, Job, Proposal, Task, WorkerNode } from "./domain";
import { NodeSetup } from "./setup";

/** Voice mode: the spoken answer of a run. `converse` waits for Dave's reply, `final` is done. */
export const VoiceResponse = z.object({ text: z.string(), type: z.enum(["converse", "final"]), structured: z.boolean() });
export type VoiceResponse = z.infer<typeof VoiceResponse>;

/**
 * WebSocket protocol between the server and its clients (PWA / desktop UI)
 * and worker nodes (desktop daemon). Every frame is one JSON message.
 */

export const ClientHello = z.object({
  type: z.literal("hello"),
  role: z.enum(["client", "worker"]),
  token: z.string(),
  /** Workers only: stable node id, display name and capabilities. */
  node: z
    .object({ id: z.string(), name: z.string(), capabilities: z.array(Capability), setup: NodeSetup.optional() })
    .optional(),
});

/**
 * App clients only: whether the app is on screen. While it is, Dave can see an answer arrive, so
 * the server doesn't also push it to his devices (Pipeline.notifyOutcome).
 */
export const ClientPresence = z.object({ type: z.literal("client.presence"), visible: z.boolean() });

export const WorkerHeartbeat = z.object({ type: z.literal("worker.heartbeat") });
/** Workers only: capabilities and setup changed while connected (e.g. after a setup.install job). */
export const WorkerCapabilities = z.object({ type: z.literal("worker.capabilities"), capabilities: z.array(Capability), setup: NodeSetup.optional() });
export const JobProgress = z.object({
  type: z.literal("job.progress"),
  jobId: z.string(),
  progress: z.number().min(0).max(1),
  message: z.string().optional(),
});
/**
 * What a computer's own hardware is doing, sampled by its worker every few seconds while it runs a
 * job (apps/worker/src/resources.ts). Fractions are 0-1; sizes in bytes. `gpu` is null on a
 * computer without an NVIDIA card (or whose driver doesn't answer), `disk` is the drive jobs
 * work on.
 */
export const ResourceSample = z.object({
  at: z.string(),
  cpu: z.number().min(0).max(1),
  cores: z.number().int().positive(),
  memUsed: z.number().nonnegative(),
  memTotal: z.number().nonnegative(),
  gpu: z.object({ name: z.string(), load: z.number().min(0).max(1), memUsed: z.number().nonnegative(), memTotal: z.number().nonnegative() }).nullable(),
  disk: z.object({ free: z.number().nonnegative(), total: z.number().nonnegative() }).nullable(),
});
export type ResourceSample = z.infer<typeof ResourceSample>;

/** The job a computer is running while it reports its resources. */
export const LiveJob = z.object({ id: z.string(), kind: z.string(), progress: z.number().min(0).max(1) });
export type LiveJob = z.infer<typeof LiveJob>;

/** Workers only: a resource sample while a job runs; `sample: null` once it has finished. */
export const WorkerResources = z.object({ type: z.literal("worker.resources"), sample: ResourceSample.nullable(), job: LiveJob.nullable() });

/** A computer at work, as the app shows it in its live card (GET /api/nodes/live, `node.resources`). */
export const NodeLive = z.object({ nodeId: z.string(), name: z.string(), sample: ResourceSample, job: LiveJob.nullable() });
export type NodeLive = z.infer<typeof NodeLive>;

export const JobComplete = z.object({ type: z.literal("job.complete"), jobId: z.string(), result: z.unknown() });
export const JobFail = z.object({ type: z.literal("job.fail"), jobId: z.string(), error: z.string() });

export const InboundMessage = z.discriminatedUnion("type", [
  ClientHello,
  ClientPresence,
  WorkerHeartbeat,
  WorkerCapabilities,
  WorkerResources,
  JobProgress,
  JobComplete,
  JobFail,
]);
export type InboundMessage = z.infer<typeof InboundMessage>;

export const OutboundMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("welcome"), role: z.enum(["client", "worker"]) }),
  z.object({ type: z.literal("error"), message: z.string() }),
  // Clients only, every few seconds of quiet: keeps proxies from closing an idle connection, and
  // lets the app notice a dead one (apps/web/src/live.ts).
  z.object({ type: z.literal("ping") }),
  z.object({ type: z.literal("event.created"), event: Event }),
  z.object({ type: z.literal("task.updated"), task: Task }),
  z.object({ type: z.literal("run.message"), runId: z.string(), taskId: z.string(), message: AgentMessage }),
  z.object({ type: z.literal("proposal.updated"), proposal: Proposal }),
  z.object({ type: z.literal("job.updated"), job: Job }),
  z.object({ type: z.literal("job.assign"), job: Job }),
  // Workers only: Dave pressed Update on the Devices page. The worker asks its desktop app to
  // install the newest signed build once its current job is done (WorkerService.requestUpdate).
  z.object({ type: z.literal("app.update") }),
  z.object({ type: z.literal("node.updated"), node: WorkerNode }),
  // Clients only: a computer's live resources while it runs a job; `live: null` when it stops.
  z.object({ type: z.literal("node.resources"), nodeId: z.string(), live: NodeLive.nullable() }),
  // Voice mode: a finished run's structured spoken answer (see @cc/voice parseVoiceResponse).
  z.object({ type: z.literal("run.response"), runId: z.string(), taskId: z.string(), response: VoiceResponse }),
  // notifications: the notification centre's unread count changed
  z.object({ type: z.literal("notifications.updated"), unread: z.number().int() }),
  // integrations: the Accounts page saved or removed credentials (refetch /api/integrations)
  z.object({ type: z.literal("integrations.updated") }),
  // The org (roles, policies) changed on the Org page.
  z.object({ type: z.literal("org.updated") }),
  // travel: a trip, its itinerary, lists or documents changed (the Travel page reloads).
  z.object({ type: z.literal("travel.updated") }),
]);
export type OutboundMessage = z.infer<typeof OutboundMessage>;

export function parseInbound(raw: string): InboundMessage | null {
  try {
    const result = InboundMessage.safeParse(JSON.parse(raw));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
