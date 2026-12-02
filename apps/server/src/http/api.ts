import { BrainConflictError, parseNote, type PgBrain, serializeNote } from "@cc/brain";
import { AgentChoice, Capability, cardRefs, ProposalStatus, ROOT_ROLE_ID, SetupRoleId, TaskStatus } from "@cc/core";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { authRoutes, type AuthHttpOptions, requireApiAuth } from "../accounts/http";
import type { AuthService } from "../accounts/service";
import { type ActionService, ProposalInvalidError, ProposalStateError } from "../actions";
import { ReplyStateError } from "../voice/conversations";
import { tokenMatches } from "../auth";
import type { BudgetService } from "../budget";
import type { AgentModelCatalog } from "../agent-models";
import { ChatFileError, ChatFileIds, chatFileRoutes, type ChatFiles } from "../chat-files";
import { dayStart, isDay } from "../days";
import type { Store } from "../db/store";
import type { DigestService } from "../digest";
import { buildOrgTree } from "../org";
import { OrgConflictError, type OrgConfigService } from "../org-config";
import { OrgError, type VerticalRegistry } from "@cc/verticals";
import { notificationRoutes } from "../notifications/routes";
import type { NotificationService } from "../notifications/service";
import type { Pipeline } from "../pipeline";
import type { Notifier } from "../push";
import { SetupError, type WorkerService } from "../workers";
import type { CardService } from "../cards";
import { type DavinciRenders, DavinciRequestError } from "../davinci";
import { type IntegrationService, integrationRoutes } from "../integrations";
import type { ClaudeSetup } from "../integrations/claude-setup";
import type { CodexSetup } from "../integrations/codex-setup";
import { type PaApiDeps, paApiRoutes, paPushRoutes } from "./pa";
import { type TravelApiDeps, travelApiRoutes } from "./travel";
import { DriveError, TravelInputError } from "@cc/travel";
import { type SocialApiDeps, socialApiRoutes } from "./social";
import { type StorageApiDeps, storageApiRoutes } from "./storage";
import { type VoiceApiDeps, voiceApiRoutes } from "./voice";
import { type DesktopApiDeps, desktopApiRoutes } from "./desktop";
import { type HelpConfig, helpRoutes } from "./help";
import { type LearningDeps, learningRoutes } from "../learning";
import { type LinkPreviews, linkPreviewRoutes } from "../link-preview";

export interface ApiDeps {
  store: Store;
  pipeline: Pipeline;
  actions: ActionService;
  workers: WorkerService;
  brain: PgBrain;
  verticals: VerticalRegistry;
  notifier: Notifier;
  budget: BudgetService;
  digests: DigestService;
  adminToken: string;
  webhookSecret?: string;
  /** Social page API and media uploads (see ./social.ts). */
  social?: SocialApiDeps;
  /** /storage: direct uploads, file list, migration (see ./storage.ts). */
  storage?: StorageApiDeps;
  /** Email + password sign-in (src/accounts). */
  auth: { service: AuthService; options: AuthHttpOptions };
  /** Drive mode: speech, briefing, approvals by voice, task replies (see ./voice.ts). */
  voice?: VoiceApiDeps;
  /** Notification centre, preferences and devices (see ../notifications/routes.ts). */
  notifications?: NotificationService;
  /** Today page API and reminder notification buttons (see ./pa.ts). */
  pa?: PaApiDeps;
  /** Travel page: trips, itineraries, packing lists and templates (see ./travel.ts). */
  travel?: TravelApiDeps;
  /** Accounts page: platform credentials (see ../integrations). */
  integrations?: IntegrationService;
  /** "Connect Claude" (runs `claude setup-token` on the server). */
  claudeSetup?: ClaudeSetup;
  /** The model picker's choices (../agent-models.ts). */
  agentModels?: AgentModelCatalog;
  /** "Connect ChatGPT" (runs `codex login --device-auth` on the server). */
  codexSetup?: CodexSetup;
  /** Org page editing: roles and policies over the code manifests (see ../org-config.ts). */
  org?: OrgConfigService;
  /** Desktop app: approving a computer's link, linked computers, installer download (see ./desktop.ts). */
  desktop?: DesktopApiDeps;
  /** In-app help: the OpenD docs site and embed tokens for its help panel (see ./help.ts). */
  help?: HelpConfig;
  /** Link cards on to-dos: a linked page's title (see ../link-preview.ts). */
  linkPreviews?: LinkPreviews;
  /** Files pasted, dropped or attached in the chat box (see ../chat-files.ts). */
  chatFiles?: ChatFiles;
  /** DaVinci Resolve renders on a desktop worker (see ../davinci.ts). */
  davinci?: DavinciRenders;
  /** Cards: live records for the references in agents' ```card blocks (see ../cards.ts). */
  cards?: CardService;
  /** Learning page: lessons, the scoreboard, lesson requests (see ../learning.ts). */
  learning?: Omit<LearningDeps, "brain" | "pipeline">;
}

const limit = z.coerce.number().int().min(1).max(200).default(50);

/** JSON API for the PWA and desktop app. Everything except webhooks and sign-in needs a session cookie or the admin token. */
export function apiRoutes(deps: ApiDeps) {
  const { store, pipeline, actions, workers, brain, verticals } = deps;
  const app = new Hono();

  app.onError((err, c) => {
    if (err instanceof z.ZodError) return c.json({ error: "invalid request", issues: err.issues }, 400);
    if (err instanceof ProposalStateError) return c.json({ error: err.message }, 409);
    if (err instanceof ProposalInvalidError) return c.json({ error: err.message }, 400);
    if (err instanceof ReplyStateError) return c.json({ error: err.message }, 409);
    if (err instanceof ChatFileError) return c.json({ error: err.message }, 400);
    if (err instanceof TravelInputError) return c.json({ error: err.message }, 400);
    // Google Drive said no (a revoked sign-in, a folder that's gone): the page shows why.
    if (err instanceof DriveError) return c.json({ error: err.message }, err.status === 404 ? 404 : err.status === 401 ? 400 : 502);
    if (err instanceof BrainConflictError) return c.json({ error: err.message, version: err.currentVersion }, 409);
    if (err instanceof OrgConflictError) return c.json({ error: err.message, version: err.currentVersion }, 409);
    if (err instanceof OrgError) return c.json({ error: err.message, issues: err.issues }, 400);
    if (/^(Path outside brain|Brain notes must be \.md)/.test(err.message)) return c.json({ error: err.message }, 400);
    console.error("[api]", err);
    return c.json({ error: err.message }, 500);
  });

  // Webhook ingress authenticates with its own shared secret, so it sits before the admin check.
  app.post("/ingress/webhook/:vertical", async (c) => {
    if (!deps.webhookSecret || !tokenMatches(c.req.header("x-cc-webhook-secret"), deps.webhookSecret)) {
      return c.json({ error: "unauthorized" }, 401);
    }
    const vertical = c.req.param("vertical");
    if (!verticals.get(vertical)) return c.json({ error: `unknown vertical ${vertical}` }, 404);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const result = await pipeline.ingest({
      source: "webhook",
      vertical,
      kind: c.req.query("kind") ?? "webhook",
      title: typeof body.title === "string" ? body.title : `Webhook for ${vertical}`,
      payload: body,
      dedupeKey: c.req.header("x-cc-dedupe-key") ?? null,
    });
    return c.json(result ?? { duplicate: true }, result ? 201 : 200);
  });

  // Reminder notification buttons carry their own signature, so they sit before the admin check too.
  if (deps.pa) app.route("/", paPushRoutes(deps.pa));

  // --- auth: /api/auth/* (sign-in, sessions, 2FA), then everything else needs a session cookie OR the admin Bearer token ---
  app.route("/auth", authRoutes(deps.auth.service, deps.auth.options));
  app.use("*", requireApiAuth(deps.auth.service, deps.auth.options));
  // --- end auth ---

  app.get("/verticals", (c) => c.json(verticals.all()));

  // Cards: GET /cards?refs=odoo.product:42,odoo.order:S00042 → one result per reference, in order.
  app.get("/cards", async (c) => {
    const refs = cardRefs(c.req.query("refs") ?? "");
    return c.json({ cards: deps.cards ? await deps.cards.resolve(refs) : refs.map((ref) => ({ ref, error: "Cards are not set up" })) });
  });

  /** The providers and models the chat's model picker and the specialists' setting offer. */
  app.get("/agents/models", async (c) => (deps.agentModels ? c.json(await deps.agentModels.list()) : c.json({ route: ["claude"], providers: [] })));

  app.post("/chat", async (c) => {
    // `role` (optional) asks a specific org role, as a "role: ..." prefix would.
    // `voice: true` (Drive mode) asks the agent for a short spoken answer; see agent-context voicePrompt.
    // `files` (optional): ids from POST /chat/files, handed to the agent with the message (../chat-files.ts).
    // `agent` (optional): {provider, model?} from the model picker; the route still falls back from it.
    const body = z
      .object({ text: z.string().min(1), vertical: z.string().optional(), role: z.string().optional(), voice: z.boolean().optional(), files: ChatFileIds.optional(), agent: AgentChoice.optional() })
      .parse(await c.req.json());
    if (body.files?.length && !deps.chatFiles) return c.json({ error: "file attachments are not available on this server" }, 400);
    const attached = body.files?.length && deps.chatFiles ? await deps.chatFiles.context(body.files) : null;
    const result = await pipeline.ingest({
      source: "chat",
      vertical: body.vertical ?? null,
      kind: "message",
      title: body.text.slice(0, 120),
      payload: {
        text: body.text,
        ...(body.role ? { role: body.role } : {}),
        ...(body.voice ? { voice: true } : {}),
        // The model picker: the provider and model this chat's runs try first.
        ...(body.agent ? { agent: body.agent } : {}),
        ...(attached ? { files: attached.files, filesPrompt: attached.prompt } : {}),
      },
    });
    // storage by vertical: the files belong to the vertical the message was routed to.
    if (attached && result?.task) await deps.chatFiles!.tag(attached.files.map((f) => f.id), result.task.vertical);
    return c.json(result, 201);
  });

  app.get("/events", async (c) => c.json(await store.listEvents(limit.parse(c.req.query("limit")))));

  /** `?status=`, plus `?vertical=` and `?role=` (an org role id) to narrow to one role's tasks. */
  app.get("/tasks", async (c) => {
    const status = c.req.query("status") ? TaskStatus.parse(c.req.query("status")) : undefined;
    const role = c.req.query("role") || undefined;
    let vertical = c.req.query("vertical") || undefined;
    if (vertical && !verticals.get(vertical)) return c.json({ error: `unknown vertical ${vertical}` }, 404);
    // The assistant's tasks run in every business; tasks from before roles existed are its too.
    const includeUnassigned = role === ROOT_ROLE_ID;
    // `feed=1` is the Activity page's list: everything but mail filtering and dropped duplicates.
    return c.json(await store.listTasks({ status, vertical, role, includeUnassigned, feed: c.req.query("feed") === "1", limit: limit.parse(c.req.query("limit")) }));
  });

  /** Who made a change from the app, for brain and org history. */
  const editor = (c: Context) => {
    const p = c.get("principal");
    return p.kind === "user" ? p.user.name || p.user.email : "admin";
  };

  // --- org roles (docs/ORG.md) ---
  /** The org chart with live numbers per role over the last 7 days. */
  app.get("/org", async (c) => {
    const windowDays = 7;
    const since = new Date(Date.now() - windowDays * 86_400_000);
    return c.json(buildOrgTree(verticals, await store.roleStats(since), windowDays));
  });
  // Editing: `:unit` is a vertical id or chief-of-staff. A save sends the whole unit (every role of the vertical
  // and its policies) with the version it started from; the whole org is checked before anything is stored.
  const org = deps.org;
  if (org) {
    app.get("/org/config", async (c) => c.json(await org.config()));
    app.put("/org/config/:unit", async (c) => {
      const body = z.object({ data: z.record(z.string(), z.unknown()), expectedVersion: z.number().int().min(0) }).parse(await c.req.json());
      await org.save(c.req.param("unit"), body.data, { author: editor(c), expectedVersion: body.expectedVersion });
      return c.json(await org.config());
    });
    /** Back to the code manifest. The saved versions are kept, so it can be restored. */
    app.delete("/org/config/:unit", async (c) => {
      const expectedVersion = z.coerce.number().int().min(0).parse(c.req.query("expectedVersion"));
      await org.save(c.req.param("unit"), null, { author: editor(c), expectedVersion });
      return c.json(await org.config());
    });
    app.get("/org/config/:unit/history", async (c) => c.json(await org.history(c.req.param("unit"))));
    app.get("/org/config/:unit/versions/:version", async (c) => {
      const data = await org.readVersion(c.req.param("unit"), z.coerce.number().int().parse(c.req.param("version")));
      return data === undefined ? c.json({ error: "not found" }, 404) : c.json({ data });
    });
    app.post("/org/config/:unit/restore", async (c) => {
      const body = z.object({ version: z.number().int().min(1) }).parse(await c.req.json());
      const ok = await org.restore(c.req.param("unit"), body.version, { author: editor(c) });
      return ok ? c.json(await org.config()) : c.json({ error: "not found" }, 404);
    });
  }
  // --- end org roles ---

  app.get("/tasks/:id", async (c) => {
    const task = await store.getTask(c.req.param("id"));
    if (!task) return c.json({ error: "not found" }, 404);
    const responses = (await deps.voice?.conversations.responses(task.id)) ?? new Map();
    const runs = await Promise.all(
      (await store.listRuns(task.id)).map(async (run) => ({
        ...run,
        response: responses.get(run.id) ?? null,
        messages: await store.listRunMessages(run.id),
      })),
    );
    const event = await store.getEvent(task.eventId);
    const proposals = await store.listProposals({ taskId: task.id });
    // The handover note (../handover.ts): hidden context for agents, shown behind "Show handover".
    const handover = await store.getHandover(task.id);
    return c.json({ task, event, runs, proposals, handover });
  });

  /** The proposals of a task and of everything it handed off: a chat shows them inline. */
  app.get("/tasks/:id/chain-proposals", async (c) => {
    const id = z.uuid().safeParse(c.req.param("id"));
    if (!id.success || !(await store.getTask(id.data))) return c.json({ error: "not found" }, 404);
    return c.json(await store.chainProposals(id.data));
  });

  /** Re-runs a failed or deferred task now. An explicit retry ignores the daily budget once. */
  app.post("/tasks/:id/retry", async (c) => {
    const id = c.req.param("id");
    if (!(await store.getTask(id))) return c.json({ error: "not found" }, 404);
    const task = await pipeline.retry(id);
    return task ? c.json(task) : c.json({ error: "only failed or deferred tasks can be retried" }, 409);
  });

  /** Stop: ends the task's run (or takes it off the queue) and the open work it handed off. */
  app.post("/tasks/:id/stop", async (c) => {
    const id = z.uuid().safeParse(c.req.param("id"));
    if (!id.success || !(await store.getTask(id.data))) return c.json({ error: "not found" }, 404);
    return c.json({ stopped: await pipeline.stop(id.data) });
  });

  /** Stop all agents: every running, queued or deferred task. */
  app.post("/tasks/stop-all", async (c) => c.json({ stopped: await pipeline.stopAll() }));

  app.get("/proposals", async (c) => {
    const status = c.req.query("status") ? ProposalStatus.parse(c.req.query("status")) : undefined;
    return c.json(await store.listProposals({ status, limit: limit.parse(c.req.query("limit")) }));
  });
  app.post("/proposals/:id/approve", async (c) => c.json(await actions.approve(c.req.param("id"))));
  /** Try again: runs an action that failed once more, unchanged. */
  app.post("/proposals/:id/retry", async (c) => c.json(await actions.retry(c.req.param("id"))));
  app.post("/proposals/:id/reject", async (c) => c.json(await actions.reject(c.req.param("id"))));
  /** A batch (propose_batch): every item, oldest first, so Dave sees each recipient and message before deciding. */
  app.get("/batches/:id", async (c) => {
    const id = z.string().uuid().safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "not found" }, 404);
    const items = await store.listProposals({ batchId: id.data, limit: 200 });
    if (!items.length) return c.json({ error: "not found" }, 404);
    return c.json({ id: id.data, proposals: items.reverse() });
  });
  /** Approves (or rejects) every item of a batch still pending, in one go. */
  for (const decision of ["approve", "reject"] as const) {
    app.post(`/batches/:id/${decision}`, async (c) => {
      const id = z.string().uuid().safeParse(c.req.param("id"));
      if (!id.success) return c.json({ error: "not found" }, 404);
      return c.json(await (decision === "approve" ? actions.approveBatch(id.data) : actions.rejectBatch(id.data)));
    });
  }
  /** Dave edits what a pending proposal will do (e.g. the email text) before approving it. */
  app.patch("/proposals/:id", async (c) => {
    const body = z.object({ payload: z.record(z.string(), z.unknown()) }).parse(await c.req.json());
    return c.json(await actions.edit(c.req.param("id"), body.payload));
  });
  /**
   * "Ask for changes": rejects the proposal and sends Dave's feedback to the agent
   * that proposed it, continuing its task so it can propose a revised version.
   */
  app.post("/proposals/:id/revise", async (c) => {
    const { feedback } = z.object({ feedback: z.string().trim().min(1).max(4000) }).parse(await c.req.json());
    const proposal = await store.getProposal(c.req.param("id"));
    if (!proposal || proposal.status !== "pending") return c.json({ error: "proposal is not pending" }, 409);
    const conversations = deps.voice?.conversations;
    if (!proposal.taskId || !conversations) return c.json({ error: "no agent task to send feedback to; reject it instead" }, 409);
    // A run still in progress can't take a reply yet: say so before rejecting anything.
    const owner = await store.getTask(proposal.taskId);
    if (owner?.status === "queued" || owner?.status === "running") return c.json({ error: "the agent is still working on this task; try again when it has finished" }, 409);
    const rejected = await actions.reject(proposal.id);
    const message = [
      `Dave did not approve your proposed ${proposal.actionType} ("${proposal.summary}") and asked for changes:`,
      "",
      feedback,
      "",
      "Revise it and propose it again with propose_action, or explain why you can't.",
    ].join("\n");
    const task = await conversations.reply(proposal.taskId, message, false);
    return c.json({ proposal: rejected, task });
  });

  app.get("/nodes", async (c) => c.json(await store.listNodes()));
  /** Installs what a role (media, claude) is missing on that computer: a setup.install job for it alone. */
  app.post("/nodes/:id/setup", async (c) => {
    const { role } = z.object({ role: SetupRoleId }).parse(await c.req.json().catch(() => ({})));
    try {
      return c.json(await workers.installRole(c.req.param("id"), role), 201);
    } catch (err) {
      if (err instanceof SetupError) return c.json({ error: err.message }, err.status);
      throw err;
    }
  });
  /** Sign in to Reddit on this PC: its Reddit window opens at the login page for Dave to sign in himself. */
  app.post("/nodes/:id/reddit-login", async (c) => {
    try {
      return c.json(await workers.redditLogin(c.req.param("id")), 201);
    } catch (err) {
      if (err instanceof SetupError) return c.json({ error: err.message }, err.status);
      throw err;
    }
  });
  /** Update now: that computer's desktop app installs its newest build (after any running job). */
  app.post("/nodes/:id/update", async (c) => {
    try {
      await workers.requestUpdate(c.req.param("id"));
      return c.json({ requested: true }, 202);
    } catch (err) {
      if (err instanceof SetupError) return c.json({ error: err.message }, err.status);
      throw err;
    }
  });
  app.get("/jobs", async (c) => c.json(await store.listJobs({ limit: limit.parse(c.req.query("limit")) })));
  app.post("/jobs", async (c) => {
    const body = z
      .object({ kind: z.string().min(1), requires: z.array(Capability).default([]), payload: z.record(z.string(), z.unknown()).default({}) })
      .parse(await c.req.json());
    return c.json(await workers.submit(body), 201);
  });
  /** Renders clips in DaVinci Resolve on a PC with the `davinci` capability; Dave is notified when it's done. */
  app.post("/davinci/render", async (c) => {
    if (!deps.davinci) return c.json({ error: "DaVinci renders are not set up on this server" }, 404);
    try {
      return c.json(await deps.davinci.start(await c.req.json().catch(() => null)), 201);
    } catch (err) {
      if (err instanceof DavinciRequestError) return c.json({ error: err.message }, 400);
      throw err;
    }
  });
  /** Cancels a job no computer has picked up (409 once it has started or finished). */
  app.post("/jobs/:id/cancel", async (c) => {
    const id = z.uuid().safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "not found" }, 404);
    const job = await workers.cancel(id.data);
    if (job) return c.json(job);
    const existing = (await store.listJobs({ limit: 500 })).find((j) => j.id === id.data);
    return existing ? c.json({ error: `The job is ${existing.status}, so it can't be cancelled.` }, 409) : c.json({ error: "not found" }, 404);
  });

  app.get("/brain/search", async (c) => c.json(await brain.search(c.req.query("q") ?? "", { folder: c.req.query("folder") })));
  app.get("/brain/list", async (c) => c.json(await brain.list(c.req.query("folder") ?? "")));
  /** The note plus `raw`: the editable file, without the automatic `updated` key. */
  app.get("/brain/note", async (c) => {
    const note = await brain.read(c.req.query("path") ?? "");
    if (!note) return c.json({ error: "not found" }, 404);
    const { updated: _updated, ...frontmatter } = note.frontmatter;
    return c.json({ ...note, raw: serializeNote({ frontmatter, body: note.body }) });
  });
  // --- brain editing: saves from the app, with history and restore; `expectedVersion` refuses stale saves (409) ---
  /** `raw` is the whole file (YAML frontmatter fence + markdown); `expectedVersion` 0 creates a new note. */
  app.put("/brain/note", async (c) => {
    const body = z
      .object({ path: z.string().min(1), raw: z.string(), expectedVersion: z.number().int().min(0).optional(), message: z.string().optional() })
      .parse(await c.req.json());
    const parsed = parseNote(body.path, body.raw);
    const note = await brain.write(body.path, parsed, { author: editor(c), message: body.message, expectedVersion: body.expectedVersion });
    return c.json(note);
  });
  app.delete("/brain/note", async (c) => {
    const expected = c.req.query("expectedVersion");
    const deleted = await brain.delete(c.req.query("path") ?? "", {
      author: editor(c),
      expectedVersion: expected === undefined ? undefined : z.coerce.number().int().parse(expected),
    });
    return deleted ? c.json({ deleted: true }) : c.json({ error: "not found" }, 404);
  });
  app.get("/brain/history", async (c) => c.json(await brain.history(c.req.query("path") ?? "")));
  app.get("/brain/version", async (c) => {
    const note = await brain.readVersion(c.req.query("path") ?? "", z.coerce.number().int().parse(c.req.query("version")));
    return note ? c.json(note) : c.json({ error: "not found" }, 404);
  });
  app.post("/brain/restore", async (c) => {
    const body = z.object({ path: z.string().min(1), version: z.number().int().min(1) }).parse(await c.req.json());
    const note = await brain.restore(body.path, body.version, { author: editor(c) });
    return note ? c.json(note) : c.json({ error: "not found" }, 404);
  });
  // --- end brain editing ---

  app.get("/stats", async (c) => {
    const { budget } = deps;
    const today = budget.today();
    const pending = await store.listProposals({ status: "pending", limit: 200 });
    return c.json({
      day: today,
      costTodayUsd: await store.costSince(dayStart(today, budget.options.timezone)),
      costTodayByVertical: await budget.spentToday(),
      budgets: budget.limits(),
      pendingApprovals: pending.length,
      // Agent work under way or about to start: the top bar's "Stop all" shows while there is some.
      activeTasks: (await store.listOpenTasks()).filter((t) => t.status === "running" || t.status === "queued").length,
    });
  });

  /** Deterministic daily digest: `?date=YYYY-MM-DD` (default today), `?vertical=` to narrow it to one. */
  app.get("/digest", async (c) => {
    const date = c.req.query("date") || deps.digests.today();
    if (!isDay(date)) return c.json({ error: "date must be YYYY-MM-DD" }, 400);
    const vertical = c.req.query("vertical");
    if (vertical && !verticals.get(vertical)) return c.json({ error: `unknown vertical ${vertical}` }, 404);
    return c.json(await deps.digests.buildAll(date, { only: vertical }));
  });

  app.get("/push/key", (c) => c.json({ publicKey: deps.notifier.publicKey }));
  app.post("/push/subscribe", async (c) => {
    const sub = z
      .object({ endpoint: z.string().url(), keys: z.object({ p256dh: z.string(), auth: z.string() }) })
      .passthrough()
      .parse(await c.req.json());
    await store.savePushSubscription(sub);
    return c.json({ ok: true }, 201);
  });

  // /notifications/*, behind the admin check above.
  if (deps.notifications) app.route("/", notificationRoutes(deps.notifications));

  // /social/* and /media, behind the admin check above.
  if (deps.social) app.route("/", socialApiRoutes(deps.social));
  if (deps.storage) app.route("/", storageApiRoutes(deps.storage)); // storage
  if (deps.chatFiles) app.route("/", chatFileRoutes(deps.chatFiles)); // chat files
  if (deps.desktop) app.route("/", desktopApiRoutes(deps.desktop)); // desktop
  // /voice/* and /tasks/:id/reply, behind the admin check above.
  if (deps.voice) {
    // A request the voice front hands on becomes the same chat task POST /chat makes in voice mode.
    const handOff = async (r: { text: string; vertical?: string; role?: string; context?: string }) => {
      const result = await pipeline.ingest({
        source: "chat",
        vertical: r.vertical ?? null,
        kind: "message",
        title: r.text.slice(0, 120),
        payload: { text: r.text, ...(r.role ? { role: r.role } : {}), ...(r.context ? { heard: r.context } : {}), voice: true },
      });
      return { taskId: result?.task.id ?? null };
    };
    app.route("/", voiceApiRoutes({ handOff, ...deps.voice, chatFiles: deps.chatFiles }));
  }
  // /pa/*: the Today page.
  if (deps.pa) app.route("/", paApiRoutes(deps.pa));
  // /travel/*: the Travel page.
  if (deps.travel) app.route("/", travelApiRoutes(deps.travel));
  // travel: each trip's own chat with the travel agent, one conversation kept on a task (trips.chat_task_id).
  // The first message starts it; later ones continue it, resuming the agent's session, so it keeps the context.
  const travel = deps.travel;
  const conversations = deps.voice?.conversations;
  if (travel && conversations) {
    app.post("/travel/trips/:id/chat", async (c) => {
      const body = z.object({ text: z.string().trim().min(1).max(4000), files: ChatFileIds.optional(), agent: AgentChoice.optional() }).parse(await c.req.json());
      const trip = await travel.ops.store.getTrip(c.req.param("id"));
      if (!trip) return c.json({ error: "not found" }, 404);
      if (body.files?.length && !deps.chatFiles) return c.json({ error: "file attachments are not available on this server" }, 400);
      const attached = body.files?.length && deps.chatFiles ? await deps.chatFiles.context(body.files) : null;
      const current = await travel.ops.store.tripChat(trip.id);
      if (current) {
        try {
          const task = await conversations.reply(current, body.text, false, attached ?? undefined, body.agent);
          if (task) {
            if (attached) await deps.chatFiles!.tag(attached.files.map((f) => f.id), task.vertical);
            return c.json({ task }, 202);
          }
          // The task is gone (deleted with old activity): the chat starts again.
        } catch (err) {
          if (err instanceof ReplyStateError) return c.json({ error: "The agent is still answering: send this once it has." }, 409);
          throw err;
        }
      }
      const result = await pipeline.ingest({
        source: "chat",
        vertical: "personal",
        kind: "message",
        title: `${trip.title}: ${body.text}`.slice(0, 120),
        payload: {
          text: body.text,
          role: "travel",
          tripChat: { id: trip.id, title: trip.title },
          ...(body.agent ? { agent: body.agent } : {}),
          ...(attached ? { files: attached.files, filesPrompt: attached.prompt } : {}),
        },
      });
      const task = result?.task;
      if (!task) return c.json({ error: "The message wasn't taken: try again." }, 500);
      if (attached) await deps.chatFiles!.tag(attached.files.map((f) => f.id), task.vertical);
      await travel.ops.store.setTripChat(trip.id, task.id, current);
      return c.json({ task }, 201);
    });
  }
  if (deps.learning) app.route("/", learningRoutes({ ...deps.learning, brain, pipeline })); // learning
  if (deps.integrations) app.route("/", integrationRoutes(deps.integrations, deps.claudeSetup, deps.codexSetup));
  if (deps.help) app.route("/", helpRoutes(deps.help));
  if (deps.linkPreviews) app.route("/", linkPreviewRoutes(deps.linkPreviews));

  return app;
}
