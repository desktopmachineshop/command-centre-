import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type AgentRunner, ClaudeCodeRunner, CodexRunner, GeminiRunner, isUnavailable, isUsageLimit, RoutedRunner, ScriptedRunner } from "@cc/agent-runtime";
import { auditIssues, ISSUES_README, PgBrain } from "@cc/brain";
import { type CardProvider, ROOT_ROLE_ID } from "@cc/core";
import { diskSpace, storageHousekeeping, uploadRefusal } from "./storage-housekeeping";
import { configureEmailOAuth, createEmailExecutors, createMailMcpServer, type EmailAccount, EmailPoller, type ImapConnector, imapflowConnector } from "@cc/email";
import { AnsweredElsewhere } from "./email-replies";
import { createOdooExecutors, createOdooMcpServer, OdooClient, OdooEventPoller, odooCardProviders } from "@cc/odoo";
import { odooPassSchedule } from "./odoo-schedule";
import { CalendarService, ContactsService, createCalendarExecutors, createContactsExecutors, createPaExecutors, createPaMcpServer, deliverDueReminders, PgPaStore } from "@cc/pa";
import {
  type AdapterMap,
  adapters as socialPlatformAdapters,
  createRedditAdapter,
  createSocialExecutors,
  accountSpeaksFor,
  accountVerticals,
  isRedditBrowserAccount,
  isRedditSessionAccount,
  redditApiReadAuth,
  parseSessionCookie,
  platformLabel,
  publishDueScheduledPosts,
  sendDueSubmissions,
  sendQueuedSubmission,
  sessionCookieHeader,
  SocialInbound,
  type SocialAccount,
  validateSocialCredentials,
} from "@cc/social";
import { createRedditMcpServer, createResearchMcpServer, RedditReader, type SafeFetchOptions } from "@cc/research";
import type { Triager } from "@cc/triage";
import { DAILY_LESSON_ID, VerticalRegistry } from "@cc/verticals";
import { createGoogleTokenProvider, type GoogleTokenProvider, mediaIdsIn } from "@cc/storage";
import { createVoiceProviders, type SpeechToText, type TextToSpeech } from "@cc/voice";
import { createNodeWebSocket } from "@hono/node-ws";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { serveStatic } from "@hono/node-server/serve-static";
import { compress } from "hono/compress";
import { type Context, Hono } from "hono";
import { requirePageSession, sessionFromUpgrade } from "./accounts/http";
import type { ScryptParams } from "./accounts/password";
import { DmsIdSignIn } from "./accounts/dmsid";
import { AuthService } from "./accounts/service";
import { type ActionExecutor, ActionService, builtinExecutors } from "./actions";
import { BudgetService } from "./budget";
import { cardGuide, CardService } from "./cards";
import { socialAccountsGuide } from "./social-guide";
import { AGENT_NAMES, type AgentName, type Config, parseAgentRoute } from "./config";
import { addDays } from "./days";
import { createPool, migrate } from "./db/pool";
import { Store } from "./db/store";
import { type CodeOptions, createCodeExecutors, sweepMergedCheckouts } from "./code";
import { namesOfNote, privateNames } from "./public-text";
import { DigestService } from "./digest";
import type { OdooLateNow, OdooStockNow } from "./odoo-digest";
import { ShippingNotes } from "./shipping-notes";
import { createSendcloudMcpServer, ShippingService } from "@cc/sendcloud";
import { createOpenGymMcpServer, GymService, isPairingCode } from "@cc/opengym";
import { createTravelExecutors, createTravelMcpServer, DriveClient, Geocoder, PgTravelStore, RouteFinder, TravelDocuments, TravelLocator, TravelOps, TripFolders } from "@cc/travel";
import { apiRoutes } from "./http/api";
import { mediaRoutes } from "./http/social";
import { storagePublicRoutes } from "./http/storage";
import { createStorage, videoMediaFromStorage } from "./storage";
import { ChatFiles } from "./chat-files";
import { type WorkerAuth, wsHandler } from "./http/ws";
import { desktopPublicRoutes } from "./http/desktop";
import { DesktopService } from "./desktop";
import { createGithubOidcVerifier, type GithubOidcVerifier } from "./github-oidc";
import { tokenMatches } from "./auth";
import { Hub } from "./hub";
import { paVoiceCalendar, reminderPushActions } from "./http/pa";
import { type Caller, mcpRoutes } from "./mcp/endpoints";
import { createOpsMcpServer, ServerLog } from "./ops";
import { createGithubMcpServer } from "./github-mcp";
import { createHelpMcpServer, HelpDocs } from "./help-docs";
import { helpSiteRoutes } from "./http/help-site";
import { seedHowWeWork } from "./how-we-work";
import { Pipeline } from "./pipeline";
import { NotificationService, startNotificationJobs, teeNotifier } from "./notifications/service";
import { NotificationStore } from "./notifications/store";
import { type Notifier, type PushTransport, WebPushTransport } from "./push";
import { PgBossTaskQueue, type TaskQueue } from "./queue";
import { RunTokens } from "./run-tokens";
import { OrgConfigService } from "./org-config";
import { startSchedules, startSystemJobs } from "./scheduler";
import { createTriager } from "./triage";
import { VoiceConversations } from "./voice/conversations";
import { VoiceFront } from "./voice/front";
import { LocalSpeech } from "@cc/voice/local";
import { voiceListenHandler } from "./http/voice-listen";
import { type VoiceCalendar, VoiceService } from "./voice/service";
import { type VideoMediaStore, VideoProductions, videoTtsFromConfig } from "./video";
import { createVideoMcpServer } from "./video-mcp";
import { tripChatLines, tripChatText } from "./trip-chat";
import { writePackingRule } from "./packing-rules-note";
import { writeReviewNote } from "./trip-review-note";
import { createDriveMcpServer } from "./drive-mcp";
import { cachedFiles, dropFileCache } from "./file-cache";
import { PgVideoProjectStore } from "./video-projects";
import { DavinciRenders } from "./davinci";
import { WorkerService } from "./workers";
import { type Group, IntegrationService, IntegrationStore, Live, SecretBox } from "./integrations";
import { ClaudeSetup } from "./integrations/claude-setup";
import { CodexSetup } from "./integrations/codex-setup";
import { AgentModelCatalog } from "./agent-models";
import { CodexHome } from "./codex-home";
import { integrationOAuth } from "./integrations/oauth"; // --- integrations oauth ---
import { refreshExpiringTokens } from "./integrations/refresh"; // --- integrations oauth ---
import { kindOfAccount, platformOfKind } from "./integrations/effective";
import { scheduleShouldFire, seedCompetitorRegistries } from "./competitors";
import { LessonProgress, ListeningPresence, refileRetiredThemes, seedLearning, writeActivityNote } from "./learning";
import { LessonRecorder, lessonsLeftUnrecorded, narratorOf, PronunciationList, setNarrator } from "./learning-audio";
import { imageKeeper, PrepStore, ReleaseDesk } from "./learning-release";
import { PgSnapshotStore } from "./research";
import { LinkPreviews } from "./link-preview";
import { credentialTests } from "./integrations/tests"; // --- integrations oauth ---
import { redditPcRead, WorkerBrowserJobs } from "./reddit-browser";

export interface Overrides {
  runner?: AgentRunner;
  /** Coding roles' GitHub access (tests point it at a local remote and a fake API). */
  code?: CodeOptions;
  queue?: TaskQueue;
  triager?: Triager;
  notifier?: Notifier;
  verticals?: VerticalRegistry;
  /** IMAP connector for email ingress and Sent copies (tests use a MemoryMailbox). */
  imap?: ImapConnector;
  /** Social platform adapters (tests use fakes). */
  socialAdapters?: AdapterMap;
  /** fetch the social adapters call their platforms with (tests use a fake platform). */
  socialFetch?: typeof fetch;
  /** How long a Reddit job may wait for the PC to take it before it counts as offline (default a minute). */
  redditBrowserPickupMs?: number;
  /** fetch for the reddit read tools (tests use a fake reddit.com). */
  redditFetch?: typeof fetch;
  /** Transport and DNS for the research tools' page fetches (tests use an in-memory web). */
  researchFetch?: SafeFetchOptions;
  /** Cheaper password hashing for tests. */
  scrypt?: ScryptParams;
  /** Server speech providers (tests use fakes); default from VOICE_* config. */
  voiceProviders?: { stt?: SpeechToText; tts?: TextToSpeech; elevenlabs?: TextToSpeech };
  /** Calendar for the spoken briefing (the personal-assistant calendar plugs in here). */
  voiceCalendar?: VoiceCalendar;
  /** Self-hosted speech; null turns it off (tests). */
  localSpeech?: LocalSpeech | null;
  /** Drive mode's voice front; null turns it off. */
  voiceFront?: VoiceFront | null;
  /** Web Push sender behind the notification service (tests use a fake). */
  pushTransport?: PushTransport;
  /** Clock for notification quiet hours and rate limits (tests). */
  notificationClock?: () => Date;
  /** Media store for video jobs' uploads (until the server's own media hosting is wired in). */
  videoMedia?: VideoMediaStore;
  /** fetch for Google Calendar and its token endpoint (tests use a fake). */
  calendarFetch?: typeof fetch;
  /** Sendcloud API stand-in (tests). */
  sendcloudFetch?: typeof fetch;
  sendcloudBaseUrl?: string;
  /** openGym API and exercise catalogue (tests). */
  openGymFetch?: typeof fetch;
  openGymCatalogueUrl?: string;
  /** SMTP login check behind the Accounts page's Test (tests use a fake). */
  smtpVerify?: (account: EmailAccount) => Promise<void>;
  /** The CLI "Connect Claude" runs `setup-token` with (tests use a fake). */
  claudeSetupBin?: string;
  /** The CLI "Connect ChatGPT" runs `login --device-auth` with (tests use a fake). */
  codexSetupBin?: string;
  /** fetch for Google APIs (tests use a fake Drive). */
  googleFetch?: typeof fetch;
  // --- integrations oauth ---
  /** fetch for Accounts-page sign-ins, connection tests and token renewal (tests use a fake provider). */
  integrationsFetch?: typeof fetch;
  // --- end integrations oauth ---
  /** Verifies the Desktop workflow's GitHub OIDC token (tests use a fake). */
  githubOidc?: GithubOidcVerifier;
  /** DMSid's token and key endpoints (tests use a fake provider). */
  dmsidFetch?: typeof fetch;
  /** Travel maps' place lookups (tests use a fake Nominatim, without the one-a-second pace). */
  geocoderFetch?: typeof fetch;
  geocoderIntervalMs?: number;
  /** Google's Geocoding API, for tests (its requests go through geocoderFetch). */
  googleGeocodeUrl?: string;
  /** Road and rail routing for travel maps (tests use fakes, without the pace). */
  routingFetch?: typeof fetch;
  routingIntervalMs?: number;
  /** How long trip folders wait after a change before syncing (tests: 0). */
  tripFolderDelayMs?: number;
}

/** What the claude child process may see of the server's environment: enough to run, reach the network and find its own settings. */
const AGENT_ENV = new Set([
  "PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TZ", "TMPDIR", "TERM", "SHELL",
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy",
  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE",
  // Claude Code's own switch for loading tool definitions on demand (docs/SETUP.md, "Faster answers").
  "ENABLE_TOOL_SEARCH",
]);
const SECRET_NAME = /TOKEN|KEY|SECRET|PASSWORD|CREDENTIAL/i;

/**
 * The environment for an agent run. Allowlisted, never the server's whole env: agents run
 * untrusted-input tasks and must not see ODOO_API_KEY, EMAIL_ACCOUNTS, DATABASE_URL, ADMIN_TOKEN...
 * Claude Code's own CLAUDE_* settings pass through (not tokens); the credential comes from
 * config: the subscription token for the subscription run, the API key for the fallback run.
 * Each gets only its own, or Claude Code would bill the key instead of the subscription.
 * Codex ("codex") gets neither: its ChatGPT sign-in is the auth.json in its CODEX_HOME.
 */
export function agentEnv(config: Config, kind: "subscription" | "api" | "codex", source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (AGENT_ENV.has(name) || (kind !== "codex" && name.startsWith("CLAUDE_") && !SECRET_NAME.test(name))) env[name] = value;
  }
  if (kind === "subscription" && config.agent.oauthToken) env.CLAUDE_CODE_OAUTH_TOKEN = config.agent.oauthToken;
  if (kind === "api" && config.agent.fallbackApiKey) env.ANTHROPIC_API_KEY = config.agent.fallbackApiKey;
  return env;
}

/**
 * A run's chosen provider (the chat's model picker or a specialist's setting) goes first, with its
 * model, and the route follows it; see RoutedRunner.
 *
 * The agents' runner for the chosen route (Accounts → Agent route, or AGENT_ROUTE): its agents in
 * order, each taking over from the one before when that one hits its usage limit, isn't connected
 * or can't do the task (Gemini has no shell), or fails before it has used any tool (so nothing it
 * started is done twice). For example:
 *
 * - "claude": the Claude subscription;
 * - "codex": the ChatGPT plan through Codex;
 * - "gemini": Gemini with a Google AI Studio key;
 * - "claude-then-gemini", "codex-then-claude-then-gemini", ...: one, then the next.
 *
 * The pay-as-you-go Anthropic key always comes last, and only at a limit or when nothing else could
 * run, so the subscriptions are used up before any credits.
 */
export function createRunner(config: Config, codexHome?: CodexHome): AgentRunner {
  if (config.agent.runner === "echo") return new ScriptedRunner("echo");
  const a = config.agent;

  const build: Record<AgentName, () => AgentRunner> = {
    claude: () => new ClaudeCodeRunner({ bin: a.claudeBin, env: agentEnv(config, "subscription"), timeoutMs: a.timeoutMs }),
    codex: () => {
      const home = codexHome ?? new CodexHome(a.codexHome);
      return new CodexRunner({
        name: "codex",
        bin: a.codexBin,
        env: agentEnv(config, "codex"),
        home: home.dir,
        model: a.codexModel,
        timeoutMs: a.timeoutMs,
        prepare: () => home.prepare(a.codexAuth),
        afterRun: () => home.afterRun(a.codexAuth),
      });
    },
    gemini: () => new GeminiRunner({ name: "gemini", apiKey: a.geminiApiKey, model: a.geminiModel, sessionsDir: a.geminiSessionsDir, timeoutMs: a.timeoutMs }),
  };
  const runners = Object.fromEntries(AGENT_NAMES.map((name) => [name, build[name]()]));
  const api = a.fallbackApiKey ? new ClaudeCodeRunner({ name: "claude-code-api", bin: a.claudeBin, env: agentEnv(config, "api"), timeoutMs: a.timeoutMs }) : undefined;
  return new RoutedRunner({
    runners,
    route: parseAgentRoute(a.route) ?? ["claude"],
    // The key costs money: only when every subscription is at its limit or none could run.
    ...(api ? { last: { runner: api, when: (r) => isUsageLimit(r) || isUnavailable(r) } } : {}),
  });
}

/** Wires every service together. `start()` migrates, boots the queue and schedules. */
export function createServer(config: Config, overrides: Overrides = {}) {
  const pool = createPool(config.databaseUrl);
  const store = new Store(pool);
  const hub = new Hub();
  const workers = new WorkerService(store, hub);
  // Reddit browser mode: posts go out from Chrome on Dave's PC, as desktop-worker jobs (./reddit-browser.ts).
  const redditBrowserJobs = new WorkerBrowserJobs(workers, store, { pickupMs: overrides.redditBrowserPickupMs });
  const verticals = overrides.verticals ?? new VerticalRegistry();
  // --- brain: notes live in Postgres ---
  const brain = new PgBrain(pool);
  /**
   * The central issue log (issues/, packages/brain/src/issues.ts): writes its README once, then moves
   * any issue note written elsewhere into it and journals what moved. At start-up and nightly.
   */
  const runIssuesAudit = async () => {
    if (!(await brain.read("issues/README.md"))) await brain.write("issues/README.md", { body: ISSUES_README }, { message: "issues: the central issue log", author: "system" });
    const { moved } = await auditIssues(brain, { verticals: verticals.all().map((v) => v.brainFolder) });
    if (moved.length) {
      console.log(`[issues] moved ${moved.length} issue note(s) into issues/: ${moved.map((m) => `${m.from} → ${m.to}`).join(", ")}`);
      await brain.appendJournal(`Issues audit moved ${moved.length} note(s) into issues/: ${moved.map((m) => `${m.from} → ${m.to}`).join("; ")}`, { vertical: "command-centre" });
    }
    return moved;
  };
  // --- end brain ---
  // --- Notifications: inbox, preferences, quiet hours, rate limits, devices (src/notifications) ---
  // learning: a lesson playing on one of Dave's devices keeps notifications quiet (./learning.ts).
  const clock = overrides.notificationClock;
  const listening = new ListeningPresence(clock ? () => clock().getTime() : undefined);
  const notifications = new NotificationService(new NotificationStore(pool), overrides.pushTransport ?? new WebPushTransport(config.vapid), {
    timezone: config.timezone,
    hushed: () => listening.active,
    now: overrides.notificationClock,
    onUnreadChange: (unread) => hub.broadcast({ type: "notifications.updated", unread }),
    spend: async (since) => ({ costUsd: await store.costSince(since), budgetUsd: config.agent.dailyBudgetUsd ?? null }),
  });
  // A test notifier sees every notify() call as made; the service still stores and routes it.
  const notifier: Notifier = overrides.notifier ? teeNotifier(notifications, overrides.notifier) : notifications;
  // --- end notifications ---

  // --- integrations: the Accounts page's credentials, applied over the env config in start() ---
  // Each integration below is built from `config` here, then rebuilt live (a Live holder) when the
  // Accounts page changes its group; consumers read the current one at call time. Reloader below.
  let secretBox: SecretBox | undefined;
  const integrationStore = new IntegrationStore(pool, () => {
    if (!secretBox) throw new Error("the credentials key isn't loaded yet");
    return secretBox;
  });
  const integrations = new IntegrationService(integrationStore, config, {
    verticals: () => verticals.all().map((v) => v.id),
    tests: credentialTests({ fetch: overrides.integrationsFetch, imap: overrides.imap, smtpVerify: overrides.smtpVerify, redditBrowser: redditBrowserJobs }), // --- integrations oauth ---
    // A social account the platform adapter would reject: refused on save, and left out (not the whole group) on reload.
    check: (c, e) => {
      const account = c.social.accounts.find((a) => a.id === e.id && a.platform === platformOfKind(e.kind));
      return account ? socialProblem(account) : undefined;
    },
  });
  // Codex's sign-in folder on the volume; tokens Codex refreshes are saved back to the Accounts entry.
  const codexHome = new CodexHome(config.agent.codexHome, (authJson) => integrations.rotateSecret("codex", "default", "authJson", authJson));
  // "Connect ChatGPT": `codex login --device-auth` in a throwaway CODEX_HOME, with a bare environment.
  const codexSetup = new CodexSetup({ bin: overrides.codexSetupBin ?? config.agent.codexBin, env: agentEnv(config, "codex") });
  // "Connect Claude": `claude setup-token` with a bare environment (no server secrets, no tokens).
  const claudeSetup = new ClaudeSetup({
    bin: overrides.claudeSetupBin ?? config.agent.claudeBin,
    env: agentEnv({ ...config, agent: { ...config.agent, oauthToken: undefined, fallbackApiKey: undefined } }, "subscription"),
  });
  // Microsoft renews a mailbox's refresh token on every use: keep the newest (integrations/service.ts).
  configureEmailOAuth({ onRotate: (id, token) => void integrations.rotateSecret("outlook", id, "refreshToken", token).catch((err) => console.error("[email] saving a renewed Microsoft sign-in failed", err)) });
  // --- end integrations ---

  // --- Email: executors for configured accounts; the poller starts in start() ---
  /** `strict` at boot (Railway's EMAIL_ACCOUNTS stops the server, as before); on reload a mailbox for a missing business is left out alone. */
  const buildEmail = (c: Config, strict = false) => {
    const accounts = strict ? c.email.accounts : c.email.accounts.filter((a) => {
      const known = verticals.all().some((v) => v.id === a.vertical);
      if (!known) console.warn(`[email] skipping ${a.id}: business "${a.vertical}" doesn't exist`);
      return known;
    });
    for (const a of accounts) verticals.require(a.vertical);
    return {
      accounts,
      executors: accounts.length ? createEmailExecutors(accounts, { connect: overrides.imap }) : {},
      poller: accounts.length
        ? new EmailPoller({ accounts, store, ingest: (e) => pipeline.ingest(e), pollIntervalMs: c.email.pollIntervalMs, connect: overrides.imap })
        : undefined,
    };
  };
  const email = new Live(buildEmail(config, true), { start: (v) => v.poller?.start(), stop: (v) => v.poller?.stop() });
  // --- end email ---

  // --- Social: accounts checked against the adapters, executors, media, scheduled posts; inbound starts in start() ---
  const socialAdapters = overrides.socialAdapters ?? { ...socialPlatformAdapters, reddit: createRedditAdapter({ browserJobs: redditBrowserJobs }) };
  function socialProblem(account: SocialAccount): string | undefined {
    try {
      validateSocialCredentials([account], socialAdapters);
      for (const v of accountVerticals(account)) verticals.require(v);
      return undefined;
    } catch (err) {
      return (err as Error).message.replace(/^SOCIAL_ACCOUNTS is invalid: /, "");
    }
  }
  /** `strict` (boot, Railway's SOCIAL_ACCOUNTS only): a bad account stops the server, as before. */
  /**
   * Work in progress (packages/storage): once a post goes out with a work's final file (a rendered
   * video), that work's intermediate files (captures, narration) are deleted. Runs after
   * social.post / social.campaign publish straight away, and after each scheduled post.
   */
  const releaseWork = async (published: unknown, vertical: string) => {
    const { deleted, freedBytes } = await storage.releaseWork(mediaIdsIn(published));
    if (deleted.length) console.log(`[storage] ${vertical}: deleted ${deleted.length} work-in-progress file(s) (${Math.round(freedBytes / 1024 / 1024)} MB) after publishing`);
  };
  const releasingWork = (executors: Record<string, ActionExecutor>): Record<string, ActionExecutor> =>
    Object.fromEntries(
      Object.entries(executors).map(([type, e]) => [
        type,
        type !== "social.post" && type !== "social.campaign"
          ? e
          : {
              ...e,
              execute: async (payload: Record<string, unknown>, ctx: Parameters<ActionExecutor["execute"]>[1]) => {
                const result = await e.execute(payload, ctx);
                // A scheduled post releases its work when it actually goes out (onPublished below).
                if ((result as { status?: string } | null)?.status !== "scheduled") await releaseWork(payload, ctx.vertical ?? "?").catch((err) => console.error("[storage] release work", err));
                return result;
              },
            },
      ]),
    );
  /**
   * A social sign-in the platform no longer accepts (a Reddit session cookie that expired): shown on
   * the account's card and pushed once a day, pointing at the Accounts page, like an expired Meta token.
   */
  const socialAuthAlerted = new Set<string>();
  const socialAuthAlert = async (account: SocialAccount, message: string): Promise<void> => {
    const key = `${account.id}:${new Date().toISOString().slice(0, 10)}`;
    if (socialAuthAlerted.has(key)) return;
    socialAuthAlerted.add(key);
    const kind = kindOfAccount(account);
    await integrations.patchMeta(kind, account.id, { lastTest: { at: new Date().toISOString(), ok: false, message: message.slice(0, 300) } }).catch(() => {});
    await notifier
      .notify({
        title: `${platformLabel(account.platform)} sign-in expired`,
        body: `${account.handle ?? account.id}: ${message.slice(0, 220)}`,
        url: "/accounts",
        category: "alert",
        tag: `integration-expiry-${kind}-${account.id}`,
        vertical: account.vertical,
      })
      .catch(() => {});
  };
  /**
   * Approved Reddit posts waiting for the PC that sends them (browser mode, PC off): one push per
   * account until one of them goes out, not one per reply.
   */
  const socialWaitingAlerted = new Set<string>();
  const socialWaitingAlert = async (accountId: string, message: string): Promise<void> => {
    if (socialWaitingAlerted.has(accountId)) return;
    socialWaitingAlerted.add(accountId);
    const account = social.current.accounts.find((a) => a.id === accountId);
    await notifier
      .notify({
        title: `${account ? platformLabel(account.platform) : "Social"} posts are waiting for your PC`,
        body: `${account?.handle ?? accountId}: approved posts, replies and messages wait in the outbox and go out by themselves once the PC is on with the desktop app open. ${message}`.slice(0, 400),
        url: "/social",
        category: "alert",
        tag: `social-waiting-${accountId}`,
        vertical: account?.vertical,
      })
      .catch(() => {});
  };
  const buildSocial = (c: Config, strict = false) => {
    // On reload, one unusable account (shown on the Accounts page) mustn't take the others down with it.
    const usable = strict ? c.social.accounts : c.social.accounts.filter((a) => {
      const problem = socialProblem(a);
      if (problem) console.warn(`[social] skipping ${a.id}: ${problem}`);
      return !problem;
    });
    const accounts = validateSocialCredentials(usable, socialAdapters);
    if (strict) for (const a of accounts) verticals.require(a.vertical);
    return {
      accounts,
      executors: accounts.length
        ? releasingWork(
            createSocialExecutors(accounts, {
              adapters: socialAdapters,
              scheduled: store,
              submissions: store,
              fetch: overrides.socialFetch,
              onAuthError: socialAuthAlert,
              onWaiting: (a, message) => socialWaitingAlert(a.id, message),
              timeZone: config.timezone,
            }),
          )
        : {},
      inbound: accounts.length
        ? new SocialInbound({
            accounts,
            adapters: socialAdapters,
            store,
            ingest: (e) => pipeline.ingest(e),
            defaultPollSeconds: c.social.defaultPollSeconds,
            fetch: overrides.socialFetch,
            onError: (account, err) => {
              if ((err as { reconnect?: unknown } | null)?.reconnect === true) void socialAuthAlert(account, (err as Error).message);
            },
          })
        : undefined,
    };
  };
  const social = new Live(buildSocial(config, true), { start: (v) => v.inbound?.start(), stop: (v) => v.inbound?.stop() });
  /** Publishes due scheduled posts; the every-minute system job calls this (a no-op with no accounts). */
  const publishScheduledPosts = async () => {
    const accounts = social.current.accounts;
    if (!accounts.length) return { published: 0, failed: 0 };
    // Paced accounts (Reddit session mode): approved replies, posts and DMs waiting for their slot.
    await sendDueSubmissions({
      store,
      accounts,
      adapters: socialAdapters,
      send: sendQueuedSubmission,
      fetch: overrides.socialFetch,
      // A queued post releases its work in progress when it actually goes out, like a scheduled one.
      onSent: async (entry) => {
        socialWaitingAlerted.delete(entry.accountId);
        if (entry.actionType === "social.post") await releaseWork(entry.payload, entry.vertical);
      },
      onWaiting: (entry, error) => socialWaitingAlert(entry.accountId, error),
      onFailure: async (entry, error) => {
        const account = accounts.find((a) => a.id === entry.accountId);
        if (account && /reconnect reddit|sign in to reddit/i.test(error)) await socialAuthAlert(account, error);
        await notifier.notify({
          title: "Queued social reply failed",
          body: `${entry.actionType} on ${entry.accountId}: ${error}`.slice(0, 400),
          url: "/social",
          category: "alert",
          priority: "high",
          vertical: entry.vertical,
        });
      },
    }).catch((err) => console.error("[social] sending queued submissions failed", err));
    return publishDueScheduledPosts({
      store,
      submissions: store,
      fetch: overrides.socialFetch,
      accounts,
      adapters: socialAdapters,
      onPublished: (post) => releaseWork(post.content, post.vertical),
      onFailure: (post, error) =>
        notifier.notify({
          title: "Scheduled post failed",
          body: `${post.title} on ${platformLabel(post.platform)} (${post.accountId}): ${error}`,
          url: "/social",
          category: "alert",
          priority: "high",
          vertical: post.vertical,
        }),
    });
  };
  // --- end social ---

  // --- storage: media and large files on the volume or Google Drive (packages/storage) ---
  // Live reload: every file's row records its backend, so reads never depend on the setting, but
  // a running backend has state (resumable Drive uploads, the disk cache) that a switch would cut
  // off. So before start() the saved setting replaces the backend outright; after that a new
  // Google refresh token applies at once (Drive asks this provider for every access token), and
  // a switch of backend, Drive folder or cache size reports that it waits for a restart.
  const googleTokens = (c: Config) => (c.storage.google ? createGoogleTokenProvider({ ...c.storage.google, fetch: overrides.googleFetch }) : undefined);
  let driveTokens = googleTokens(config);
  const liveDriveTokens: GoogleTokenProvider = {
    getAccessToken: async (o) => {
      if (!driveTokens) throw new Error("Google Drive isn't connected");
      return driveTokens.getAccessToken(o);
    },
  };
  let storageConfig = config.storage;
  let storageServing = false;
  const reloadStorage = (c: Config): string | undefined => {
    const prev = storageConfig;
    const sameBackend =
      prev.backend === c.storage.backend && !prev.google === !c.storage.google && prev.driveFolder === c.storage.driveFolder && prev.cacheBytes === c.storage.cacheBytes;
    if (storageServing && !sameBackend) return "Switching file storage takes effect after the next restart";
    if (!storageServing) storage.replaceBackends(createStorage(c, pool, { fetch: overrides.googleFetch, tokens: liveDriveTokens, verticalName }));
    driveTokens = googleTokens(c);
    storageConfig = c.storage;
    return undefined;
  };
  /** A vertical's Drive folder is named after it ("Command Centre/Desktop Machine Shop/renders"). */
  const verticalName = (id: string) => verticals.get(id)?.name ?? id;
  const storage = createStorage(config, pool, { fetch: overrides.googleFetch, tokens: liveDriveTokens, verticalName });
  // --- desktop: computers linked by signing in from the desktop app, each with its own worker token ---
  const desktop = new DesktopService(pool, { dataDir: config.dataDir });
  const workerAuth: WorkerAuth = async (token) => {
    if (tokenMatches(token, config.workerToken)) return { deviceId: null }; // a worker run by hand
    const device = await desktop.verify(token);
    return device ? { deviceId: device.id } : null;
  };
  const desktopDeps = {
    desktop,
    adminToken: config.adminToken,
    verifyOidc: overrides.githubOidc ?? createGithubOidcVerifier(),
    repository: config.desktopRepo,
    installerMaxBytes: 1024 * 1024 * 1024,
    trustedProxyHops: config.trustedProxyHops,
    publicBaseUrl: () => config.publicBaseUrl,
  };
  // --- end desktop ---
  // --- storage housekeeping: keep the volume from filling while files live on it (./storage-housekeeping.ts) ---
  const housekeeping = { dataDir: config.dataDir, minFreeBytes: config.storage.minFreeBytes, renderRetentionDays: config.storage.renderRetentionDays };
  const storageDeps = {
    storage,
    publicBaseUrl: config.publicBaseUrl,
    uploadMaxBytes: config.storage.uploadMaxBytes,
    workerAuth,
    refuseUpload: (bytes: number) => uploadRefusal(storage, housekeeping, bytes),
    verticals: () => verticals.all().map((v) => v.id),
    volume: async () => {
      const disk = await diskSpace(config.dataDir);
      return disk && { ...disk, minFreeBytes: housekeeping.minFreeBytes, renderRetentionDays: housekeeping.renderRetentionDays };
    },
  };
  /**
   * Once, after storage became per vertical: delete the work-in-progress files of work already
   * published, and move Drive files into their vertical folders. Remembered when it all worked.
   */
  const tidyStorageOnce = async () => {
    if ((await storage.index.getState("storage.layout")) === "by-vertical") return;
    const { rows } = await pool.query<{ content: unknown }>(
      `select payload as content from proposals where status = 'executed' and action_type in ('social.post', 'social.campaign')
       union all select content from scheduled_posts where status = 'published'`,
    );
    const released = await storage.releaseWork(mediaIdsIn(rows.map((r) => r.content)));
    if (released.deleted.length) console.log(`[storage] deleted ${released.deleted.length} work-in-progress file(s) of work already published`);
    const organised = await storage.organiseDrive();
    if (organised?.failed.length) throw new Error(`${organised.failed.length} Drive file(s) could not be moved, e.g. ${organised.failed[0]!.id}: ${organised.failed[0]!.error}`);
    await storage.index.setState("storage.layout", "by-vertical");
  };
  // Files pasted, dropped or attached in the chat box (./chat-files.ts).
  const chatFiles = new ChatFiles({ storage, dataDir: config.dataDir, uploadMaxBytes: config.storage.uploadMaxBytes, refuseUpload: storageDeps.refuseUpload });
  // --- end storage ---

  // Odoo, when configured: read tools at /mcp/odoo, writes only as (draft-policy) actions.
  // Its event poller (orders, messages, stock, deliveries, reviews) starts in start().
  const buildOdoo = (c: Config) => {
    if (!c.odoo) return { client: undefined, executors: {}, events: undefined, db: undefined, cards: {} as Record<string, CardProvider> };
    // Field lists are kept in Postgres between restarts (odoo_field_cache), so a deploy doesn't re-read them.
    const fieldCache = { get: (k: string) => store.getOdooFields(k), set: (k: string, v: unknown) => store.saveOdooFields(k, v), delete: (k: string) => store.deleteOdooFields(k) };
    const client = new OdooClient({ ...c.odoo, fieldCache, onMcpFallback: (model, reason) => console.warn(`odoo: ${model} is read over JSON-2, not MCP: ${reason}`) });
    const eventsConfig = c.odooEvents;
    if (eventsConfig) for (const v of [eventsConfig.defaultVertical, ...Object.values(eventsConfig.websites)]) verticals.require(v);
    // One pass a day, just before the daily digest (./odoo-schedule.ts), unless ODOO_EVENTS sets pollSeconds.
    const schedule = eventsConfig ? odooPassSchedule(c.digestCron, c.timezone, eventsConfig.minutesBeforeDigest) : undefined;
    const events = eventsConfig?.sources.length
      ? new OdooEventPoller({ client, store, config: eventsConfig, schedule, instance: c.odoo.db, baseUrl: c.odoo.url, ingest: (e) => pipeline.ingest(e) })
      : undefined;
    return { client, executors: createOdooExecutors(client), events, db: c.odoo.db, cards: odooCardProviders(client, c.odoo.url) };
  };
  const odoo = new Live(buildOdoo(config), { start: (v) => v.events?.start(), stop: (v) => v.events?.stop() });
  // Cards (./cards.ts, docs/CARDS.md): each connected integration's card kinds, resolved live for the app.
  const cards: CardService = new CardService((): Record<string, CardProvider> => ({ ...odoo.current.cards }));

  // Sendcloud, when an account is set: the digest's Shipping section and read tools at /mcp/sendcloud.
  const buildShipping = (c: Config) => {
    for (const a of c.shipping.accounts) verticals.require(a.vertical);
    return c.shipping.accounts.length ? new ShippingService(c.shipping.accounts, { fetch: overrides.sendcloudFetch, baseUrl: overrides.sendcloudBaseUrl }) : null;
  };
  const shipping = new Live(buildShipping(config));
  // openGym, when connected: Dave's workouts and weigh-ins as read tools at /mcp/opengym. A pairing
  // code is swapped for a token on first use, and the token (renewed by openGym) is saved back.
  const buildGym = (c: Config) => {
    const account = c.gym.accounts[0];
    if (!account) return null;
    verticals.require(account.vertical);
    const service = new GymService(account, {
      fetch: overrides.openGymFetch,
      catalogueUrl: overrides.openGymCatalogueUrl,
      onToken: (id, token) => integrations.rotateSecret("opengym", id, "token", token).catch((err) => console.error("[opengym] saving the openGym token failed", err)),
    });
    // A pairing code lasts 5 minutes and lives only in openGym's memory, so swap it for a token as
    // soon as it is saved rather than on the first question. The card shows how that went.
    if (isPairingCode(account.token)) {
      const report = (ok: boolean, message: string, name?: string) =>
        integrations
          .patchMeta("opengym", account.id, { lastTest: { at: new Date().toISOString(), ok, message }, ...(name ? { account: name } : {}) })
          .catch((err) => console.error("[opengym] recording the pairing result failed", err));
      service.paired = service
        .whoami()
        .then((name) => report(true, `Paired with openGym${name ? ` as ${name}` : ""}`, name ?? undefined))
        .catch((err) => {
          console.error(`[opengym] pairing failed: ${(err as Error).message}`);
          return report(false, (err as Error).message);
        });
    }
    return service;
  };
  const gym = new Live(buildGym(config));
  // Sendcloud tracking updates as internal notes on Odoo delivery orders, while both are connected.
  const shippingNotes = new ShippingNotes({
    shipping: () => shipping.current,
    odoo: () => odoo.current.client,
    store,
    timeZone: config.timezone,
  });

  // --- PA: reminders and lists (always), Google Calendar when CALENDAR_ACCOUNTS is set; /mcp/pa below ---
  const paStore = new PgPaStore(pool);
  const authAlerted = new Set<string>();
  const buildCalendar = (c: Config) => {
    for (const a of c.pa.calendarAccounts) verticals.require(a.vertical);
    const service = c.pa.calendarAccounts.length
      ? new CalendarService(c.pa.calendarAccounts, {
          timeZone: config.timezone,
          fetch: overrides.calendarFetch,
          // A revoked or expired refresh token: one push per account per server day, pointing at the Accounts page.
          onAuthError: (err) => {
            const key = `${err.accountId}:${new Date().toISOString().slice(0, 10)}`;
            if (authAlerted.has(key)) return;
            authAlerted.add(key);
            void notifier
              .notify({
                title: "Calendar disconnected",
                body: `${err.message.slice(0, 240)} Reconnect it on the Accounts page.`,
                url: "/accounts",
                category: "alert",
                vertical: "personal",
                tag: `calendar-auth-${err.accountId}`,
              })
              .catch(() => {});
          },
        })
      : null;
    // Contacts use the same Google sign-ins (People API); writes are direct for trusted tasks, contacts.* proposals otherwise.
    const contacts = c.pa.calendarAccounts.length ? new ContactsService(c.pa.calendarAccounts, { fetch: overrides.calendarFetch }) : null;
    return { service, contacts, executors: { ...(service ? createCalendarExecutors(service) : {}), ...(contacts ? createContactsExecutors(contacts) : {}) } };
  };
  const calendar = new Live(buildCalendar(config));
  const paSigningSecret = createHash("sha256").update(`pa-push:${config.adminToken}`).digest("hex");
  const deliverReminders = () =>
    deliverDueReminders(paStore, ({ reminder, dueAt, title, body }) =>
      notifier.notify({
        title,
        body,
        // With a number to call, tapping the notification opens the Call prompt on the Today page.
        url: reminder.phone ? `/today?call=${reminder.id}` : "/today",
        category: "reminder",
        priority: "high",
        vertical: reminder.vertical,
        tag: `reminder-${reminder.id}`,
        renotify: true,
        ...reminderPushActions(paSigningSecret, reminder.id, dueAt),
      }),
    );
  // --- end pa ---
  // travel: trips, itineraries, packing lists and templates; a trip's jobs are a section of the personal to-do list.
  const travelOps = new TravelOps(new PgTravelStore(pool, config.timezone), paStore, { timeZone: config.timezone });
  // A trip's review also goes in the brain. The review itself is already saved, so a failure here is only logged.
  travelOps.onReview = async (trip, review) => {
    await writeReviewNote(brain, travelOps.store, trip, review).catch((err) => console.warn(`travel: the review of ${trip.title} was not written to the brain: ${(err as Error).message}`));
  };
  // Why something was taken off a packing list goes in that person's packing rules. It's kept with the trip too, where the agent also reads it.
  travelOps.onPackingLesson = (trip, now, before) =>
    writePackingRule(brain, trip, now, before).catch((err) => {
      console.warn(`travel: the packing rules were not updated for ${trip.title}: ${(err as Error).message}`);
      return null;
    });
  // Maps: itinerary places are looked up in the background (Nominatim, paced and cached in Postgres).
  // With a Google Maps key (Accounts, Google OAuth client): Eircodes exactly, and what OpenStreetMap can't find.
  const geocoder = config.geocoderUrl
    ? new Geocoder(travelOps.store, {
        baseUrl: config.geocoderUrl,
        fetch: overrides.geocoderFetch,
        minIntervalMs: overrides.geocoderIntervalMs,
        googleKey: () => integrations.current().pa.googleMapsApiKey,
        googleUrl: overrides.googleGeocodeUrl,
      })
    : null;
  // Then car, bus and train journeys along real roads (OSRM) and rail lines (Transitous), paced and kept on the item.
  const routes =
    config.roadRoutingUrl || config.railRoutingUrl
      ? new RouteFinder({ roadUrl: config.roadRoutingUrl, railUrl: config.railRoutingUrl, fetch: overrides.routingFetch, minIntervalMs: overrides.routingIntervalMs })
      : null;
  if (geocoder || routes) travelOps.locator = new TravelLocator(travelOps.store, geocoder, { log: (line) => console.warn(line), routes });
  // Documents and trip files on Google Drive, in the account and folders Travel settings name. The
  // account is looked up when it's needed, so connecting or reconnecting one applies at once.
  const driveClients = new Map<string, { refreshToken: string; client: DriveClient }>();
  const travelDrive = (accountId: string): DriveClient | null => {
    const account = integrations.current().pa.googleAccounts.find((a) => a.id === accountId);
    const { clientId, clientSecret, refreshToken } = account?.credentials ?? {};
    if (!clientId || !clientSecret || !refreshToken) return null;
    const cached = driveClients.get(accountId);
    if (cached?.refreshToken === refreshToken) return cached.client;
    const client = new DriveClient({ clientId, clientSecret, refreshToken }, { fetch: overrides.googleFetch });
    driveClients.set(accountId, { refreshToken, client });
    return client;
  };
  const travelDocuments = new TravelDocuments({
    db: pool,
    pa: paStore,
    drive: travelDrive,
    accountIds: () => integrations.current().pa.googleAccounts.map((a) => a.id),
    accountLabel: (id) => integrations.current().pa.googleAccounts.find((a) => a.id === id)?.email ?? id,
    timeZone: config.timezone,
  });
  // Each trip's Drive folder: made with the trip, renamed with it, and its summary Doc rewritten
  // whenever the trip changes (a few seconds after; a sweep every 15 minutes catches to-dos ticked
  // on Today). Agents put copies of files and their notes there too.
  const tripFolders = new TripFolders({
    db: pool,
    ops: travelOps,
    documents: travelDocuments,
    drive: travelDrive,
    readers: () => integrations.current().pa.googleAccounts.flatMap((a) => travelDrive(a.id) ?? []),
    log: (line) => console.warn(line),
    delayMs: overrides.tripFolderDelayMs,
  });
  travelOps.onChange = () => {
    tripFolders.schedule();
    // The Travel page shows what changed (an agent in the trip's chat, or another device).
    hub.broadcast({ type: "travel.updated" });
  };

  // --- Voice keys: server speech providers (optional) and the video narration keys ---
  const buildVoice = (c: Config) => ({
    ...(overrides.voiceProviders ?? createVoiceProviders(c.voice.providers)),
    videoTts: videoTtsFromConfig(c.voice.providers),
    elevenlabsVoices: c.voice.providers.elevenlabsVoices ?? [],
  });
  const voice = new Live(buildVoice(config));
  // --- end voice keys ---

  // --- video (packages/video): video.produce → worker capture/render jobs → social.campaign draft ---
  const video: VideoProductions = new VideoProductions({
    submit: (job) => workers.submit(job),
    propose: (proposal, options) => actions.propose(proposal, options),
    notify: (n) => notifier.notify(n),
    hasAction: (type) => type in actions.executors,
    media: overrides.videoMedia ?? (config.publicBaseUrl ? videoMediaFromStorage(storage, config.publicBaseUrl) : undefined), // storage
    get tts() {
      return voice.current.videoTts; // read per job: VideoProductions keeps this object
    },
    get local() {
      return localSpeech; // the voices chat speaks with; created further down, read per job
    },
    projects: new PgVideoProjectStore(pool),
  });
  workers.onJobSettled((job) => video.onJobSettled(job));
  // --- end video ---

  // --- davinci: davinci.render (action or POST /api/davinci/render) → DaVinci Resolve on a PC → notification ---
  const davinci = new DavinciRenders({
    submit: (job) => workers.submit(job),
    notify: (n) => notifier.notify(n),
    head: (id) => storage.head(id),
    publicBaseUrl: config.publicBaseUrl,
  });
  workers.onJobSettled((job) => davinci.onJobSettled(job));
  // --- end davinci ---

  // Resolved when a proposal is made or approved, so one approved after a reload uses the new credentials.
  const paExecutors = createPaExecutors(paStore, { timeZone: config.timezone });
  const travelExecutors = createTravelExecutors(travelOps);
  const videoExecutors = video.executors();
  const davinciExecutors = davinci.executors();
  // Coding roles (a role with a repo, e.g. the Software Lead): their checkout and github.pr.create (./code.ts).
  const code: CodeOptions = overrides.code ?? { token: config.githubToken };
  const codeExecutors = createCodeExecutors({
    ...code,
    brain,
    // Kept off GitHub: every contact in Odoo (archived ones too), and everyone the brain has a note on.
    privateNames: privateNames([
      async () => {
        const client = odoo.current.client;
        if (!client) return [];
        const rows = await client.searchRead("res.partner", [["active", "in", [true, false]]], ["name"]);
        return rows.map((r) => r.name).filter((n): n is string => typeof n === "string");
      },
      async () => (await brain.summaries()).flatMap((n) => namesOfNote(n.path, n.title)),
    ]),
    locate: (vertical) => {
      const role = verticals.get(vertical) ? verticals.roles(vertical).find((r) => r.repo) : undefined;
      return role?.repo ? { roleDir: join(config.dataDir, "workspaces", vertical, role.id), repo: role.repo } : null;
    },
  });
  let executorCache: { from: unknown[]; executors: Record<string, ActionExecutor> } | undefined;
  const executors = () => {
    const from = [calendar.current, email.current, odoo.current, social.current];
    if (!executorCache || from.some((v, i) => v !== executorCache!.from[i])) {
      executorCache = {
        from,
        executors: {
          ...builtinExecutors,
          ...paExecutors,
          ...travelExecutors,
          ...calendar.current.executors,
          ...email.current.executors,
          ...odoo.current.executors,
          ...social.current.executors,
          ...videoExecutors,
          ...davinciExecutors,
          ...codeExecutors,
        },
      };
    }
    return executorCache.executors;
  };
  const actions: ActionService = new ActionService(store, hub, verticals, { brain, notifier, publicBaseUrl: config.publicBaseUrl }, executors);
  actions.onDecided = (p) => notifications.resolveProposal(p.id); // notifications: clear its approval request
  // email: a suggested reply is withdrawn once Dave has answered that email himself (./email-replies.ts).
  const answeredElsewhere = new AnsweredElsewhere({
    listPending: () => store.listProposals({ status: "pending", limit: 200 }),
    withdraw: (id, reason) => actions.withdraw(id, reason),
    accounts: () => email.current.accounts,
    connect: overrides.imap ?? imapflowConnector,
    log: (line) => console.log(line),
  });
  // org: role and policy changes from the Org page, over the code manifests; applied to `verticals` live
  const org = new OrgConfigService(pool, verticals, { skillsDir: config.skillsDir, actionTypes: () => Object.keys(actions.executors) });
  // pa: Dave writes directly; a run writes directly only if its task came from chat/cron/system, else it proposes.
  const paMcpServer = (caller: Caller) =>
    createPaMcpServer({
      store: paStore,
      calendar: calendar.current.service,
      contacts: calendar.current.contacts,
      timeZone: config.timezone,
      caller:
        caller.kind === "admin"
          ? { createdBy: "dave", untrustedSource: async () => null }
          : {
              vertical: caller.scope.vertical,
              taskId: caller.scope.taskId,
              createdBy: "agent",
              untrustedSource: () => actions.untrustedSource(caller.scope.taskId),
            },
      propose: (p) => actions.propose(p),
    });
  // mail: read-only search and attachments. A run reads its own business's mailboxes (the assistant,
  // on work Dave started, every one), and once it has read mail its proposals are drafts, as for an emailed task.
  const mailMcpServer = (caller: Caller) => {
    const all = email.current.accounts;
    const scope = caller.kind === "run" ? caller.scope : null;
    return createMailMcpServer({
      accounts: !scope || scope.anyVertical ? all : all.filter((a) => a.vertical === scope.vertical),
      connect: overrides.imap,
      onRead: scope ? () => actions.markReadMail(scope.taskId) : undefined,
    });
  };
  // help: the Command Centre's own docs (in-app help and setup notes), for every run. Read once.
  const helpDocs = HelpDocs.load(config.docsDir);
  if (!helpDocs.size) console.warn(`[help] no docs at ${config.docsDir}: agents can't look up how the app works (DOCS_DIR)`);
  // reddit: read-only Reddit (threads, rules, histories) from its public pages, with no Reddit app;
  // one reader for the whole server, so every run shares its cache and its pace. A connected Reddit
  // session account's cookie goes with the reads. research: safe page fetches, shop catalogues and
  // competitor snapshots. Both return outside content, so a run that reads through them has its
  // later proposals held for approval, as after reading mail; and a task that itself came from
  // outside input can't fetch pages at all (as with WebFetch), only read what is stored.
  const redditReader = new RedditReader({
    fetch: overrides.redditFetch,
    // A "Reddit (posts from my PC)" account: reads and searches go through that PC's signed-in
    // browser too, which Reddit answers where it refuses this server. With the PC off they fall
    // back to the ways below.
    browser: () => {
      const account = social.current.accounts.find((a) => a.platform === "reddit" && isRedditBrowserAccount(a));
      if (!account) return null;
      const node = account.credentials.browserNode;
      return redditPcRead(redditBrowserJobs, { node: node && node !== "any" ? node : undefined, username: account.handle?.replace(/^@/, "").replace(/^\/?u\//i, "") || undefined });
    },
    // An account connected through a Reddit app: its reads go to the Data API, which answers what the
    // public site refuses a server (subreddit rules).
    api: async () => {
      for (const account of social.current.accounts) {
        if (account.platform !== "reddit" || isRedditSessionAccount(account)) continue;
        const auth = await redditApiReadAuth(account, { fetch: overrides.socialFetch ?? fetch, log: console, now: () => new Date() }).catch(() => null);
        if (auth) return auth;
      }
      return null;
    },
    cookie: () => {
      const account = social.current.accounts.find(isRedditSessionAccount);
      if (!account) return undefined;
      try {
        return sessionCookieHeader(parseSessionCookie(account.credentials.sessionCookie!, account.credentials.tokenV2));
      } catch {
        return undefined;
      }
    },
  });
  const redditMcpServer = (caller: Caller) => {
    const scope = caller.kind === "run" ? caller.scope : null;
    return createRedditMcpServer({
      reader: redditReader,
      // The task's own business's account first; the assistant (on Dave's work) can fall back to any.
      ownUsernames: () =>
        social.current.accounts
          .filter((a) => a.platform === "reddit" && a.handle && (!scope || scope.anyVertical || accountSpeaksFor(a, scope.vertical)))
          .sort((a, b) => Number(b.vertical === scope?.vertical) - Number(a.vertical === scope?.vertical))
          .map((a) => a.handle!.replace(/^@/, "").replace(/^\/?u\//i, "")),
      onRead: scope ? () => actions.markOutsideInput(scope.taskId, "reddit") : undefined,
    });
  };
  const snapshots = new PgSnapshotStore(pool);
  const researchMcpServer = (caller: Caller) => {
    const scope = caller.kind === "run" ? caller.scope : null;
    return createResearchMcpServer({
      store: snapshots,
      vertical: scope && !scope.anyVertical ? scope.vertical : null,
      defaultVertical: scope?.vertical,
      fetch: overrides.researchFetch,
      onRead: scope ? () => actions.markOutsideInput(scope.taskId, "web") : undefined,
    });
  };
  /** The servers at /mcp/<name> besides brain and actions; odoo only while Odoo is configured, mail while a mailbox is. */
  const extraMcpServers = (): Record<string, (caller: Caller) => McpServer> => {
    const client = odoo.current.client;
    return {
      reddit: redditMcpServer,
      research: researchMcpServer,
      ...(client ? { odoo: () => createOdooMcpServer(client) } : {}),
      ...(email.current.accounts.length ? { mail: mailMcpServer } : {}),
      ...(shipping.current
        ? {
            // A run sees its own business's parcels (the assistant, on work Dave started, every one's).
            sendcloud: (caller: Caller) =>
              createSendcloudMcpServer(shipping.current!, caller.kind === "run" && !caller.scope.anyVertical ? caller.scope.vertical : null),
          }
        : {}),
      ...(gym.current ? { opengym: () => createOpenGymMcpServer(gym.current!, config.timezone) } : {}),
      pa: paMcpServer,
      // drive: read-only Google Drive for agents ("Shared with me" included), through whichever connected
      // Google account can see the file. What it returns is outside content, so later proposals wait for Dave.
      drive: (caller: Caller) => {
        const scope = caller.kind === "run" ? caller.scope : null;
        return createDriveMcpServer({
          accounts: () =>
            integrations
              .current()
              .pa.googleAccounts.map((a) => ({ id: a.id, email: a.email, readDrive: a.readDrive, client: travelDrive(a.id)! }))
              .filter((a) => a.client),
          onRead: scope ? () => actions.markOutsideInput(scope.taskId, "drive") : undefined,
        });
      },
      // travel: Dave's trips; writes are direct for Dave and trusted runs, travel.* proposals after outside input.
      travel: (caller: Caller) =>
        createTravelMcpServer({
          ops: travelOps,
          geocoder,
          documents: travelDocuments,
          folders: tripFolders,
          chatHistory: async (tripId, limit) => {
            const taskId = await travelOps.store.tripChat(tripId);
            return taskId ? tripChatText(await tripChatLines(pool, taskId, limit)) : null;
          },
          caller:
            caller.kind === "admin"
              ? { createdBy: "dave", untrustedSource: async () => null }
              : { taskId: caller.scope.taskId, createdBy: "agent", untrustedSource: () => actions.untrustedSource(caller.scope.taskId) },
          propose: (p) => actions.propose(p),
        }),
      // video: read-only view of the video projects (specs, stored assets, renders, history); a run sees its own business's.
      video: (caller: Caller) => createVideoMcpServer(video.projects, caller.kind === "run" && !caller.scope.anyVertical ? caller.scope.vertical : null),
      // How the agents and the server are doing (run stats, recorded warnings and errors), for the Software Lead.
      ops: () => createOpsMcpServer(pool),
      ...(helpDocs.size ? { help: () => createHelpMcpServer(helpDocs) } : {}),
      // Read-only GitHub for coding roles (pull requests, CI, issues), with the server's token.
      ...(code.token
        ? {
            github: (caller: Caller) => {
              // The assistant (and Dave) read the coding role's repository.
              const vertical = caller.kind === "run" && caller.scope.role !== ROOT_ROLE_ID ? caller.scope.vertical : verticals.all().find((v) => verticals.roles(v.id).some((r) => r.repo))?.id;
              const repo = vertical ? verticals.roles(vertical).find((r) => r.repo)?.repo : undefined;
              return createGithubMcpServer({ token: code.token!, repo: repo ?? "unknown/unknown", fetch: code.fetch });
            },
          }
        : {}),
    };
  };
  const serverLog = new ServerLog(pool);
  const runTokens = new RunTokens();
  // A "running" task whose run hasn't said it is alive for this long is a crashed run: it frees its
  // slot and is started again (Pipeline.recoverStale). Runs beat every minute.
  const staleRunSeconds = 180;
  // pg-boss redelivers a job only once a run has certainly ended: past the agent timeout.
  const queue = overrides.queue ?? new PgBossTaskQueue(config.databaseUrl, config.agent.concurrency, Math.ceil(config.agent.timeoutMs / 1000) + 600);
  const budget = new BudgetService(store, verticals, notifier, { dailyBudgetUsd: config.agent.dailyBudgetUsd, timezone: config.timezone });
  // The buying and late lists: what the Odoo stock and deliveries pollers last saw (their checkpoints).
  const odooSnapshot = async () => {
    const { db, events } = odoo.current;
    if (!db || !events) return null;
    const [stock, deliveries] = await Promise.all([store.getOdooCheckpoint(`${db}:stock`), store.getOdooCheckpoint(`${db}:deliveries`)]);
    const list = <T>(v: unknown) => (Array.isArray(v) ? (v as T[]) : []);
    return { lowStock: list<OdooStockNow>(stock?.state.current), lateDeliveries: list<OdooLateNow>(deliveries?.state.current) };
  };
  const shippingDigest = async (vertical: string, start: Date, end: Date, now: Date) => shipping.current?.digest(vertical, start, end, now) ?? null;
  const digests = new DigestService(store, brain, verticals, notifier, budget, config.timezone, odooSnapshot, shippingDigest);
  // --- Voice: server speech providers (optional), briefing, task conversations ---
  const voiceConversations = new VoiceConversations(store, hub, queue);
  // Self-hosted speech (open models on this server; no keys) and Drive mode's warm voice front.
  const localSpeech = overrides.localSpeech !== undefined ? overrides.localSpeech : config.voice.local ? new LocalSpeech(config.voice.local) : null;
  /** The agent settings now in force (env, then the Accounts page's Claude connection), for the voice front. */
  let agentConfig = config;
  const voiceFront =
    overrides.voiceFront !== undefined
      ? overrides.voiceFront
      : config.voice.front
        ? new VoiceFront({
            bin: config.agent.claudeBin,
            // The live agent settings: a Claude sign-in saved on the Accounts page applies here too.
            env: () => agentEnv(agentConfig, "subscription"),
            model: config.voice.front.model,
            cwd: join(config.dataDir, "voice-front"),
            timeZone: config.timezone,
          })
        : null;
  // learning: the pronunciation list (learning/pronunciation.md) for everything the server says aloud.
  const pronunciation = new PronunciationList(brain);
  // Getters: VoiceService reads these per request, so a reloaded key or calendar applies at once.
  const voiceService = new VoiceService(store, verticals, budget, {
    get stt() {
      return voice.current.stt;
    },
    get tts() {
      return voice.current.tts;
    },
    get elevenlabs() {
      return voice.current.elevenlabs;
    },
    get elevenlabsVoices() {
      return voice.current.elevenlabsVoices;
    },
    get calendar() {
      const service = calendar.current.service;
      return overrides.voiceCalendar ?? (service ? paVoiceCalendar(service) : undefined);
    },
    local: localSpeech,
    pronounce: (text) => pronunciation.pronounce(text),
    maxUploadBytes: config.voice.maxUploadBytes,
    maxSeconds: config.voice.maxSeconds,
    language: config.voice.language,
    timezone: config.timezone,
  });
  // --- end voice ---
  // Runner and triager: delegates to the current instance, so a new token or key applies to the next run.
  const runner = new Live<AgentRunner>(overrides.runner ?? createRunner(config, codexHome));
  const triager = new Live<Triager>(overrides.triager ?? createTriager(config));
  const pipeline = new Pipeline({
    store,
    hub,
    triager: {
      get name() {
        return triager.current.name;
      },
      triage: (event, context) => triager.current.triage(event, context),
    },
    verticals,
    runner: {
      get name() {
        return runner.current.name;
      },
      run: (request, onMessage) => runner.current.run(request, onMessage),
    },
    queue,
    brain,
    actions,
    runTokens,
    dataDir: config.dataDir,
    skillsDir: config.skillsDir,
    appGuide: helpDocs.pageGuide(),
    cardGuide: (servers: string[]): string => cardGuide(cards.kinds(servers)),
    socialGuide: (vertical: string, any: boolean): string => socialAccountsGuide(social.current.accounts, vertical, any),
    internalBaseUrl: config.internalBaseUrl,
    maxTurns: config.agent.maxTurns,
    notifier, // pushes for filed events that ask for one (incoming RFQs, supplier replies)
    code,
    budget,
    guards: {
      maxConcurrentPerVertical: config.agent.maxConcurrentPerVertical,
      busyRetrySeconds: config.agent.busyRetrySeconds,
      limitRetrySeconds: config.agent.limitRetrySeconds,
      staleRunSeconds,
      dedupeWindowMinutes: config.agent.dedupeWindowMinutes,
    },
    mcpServers: () => ["brain", ...Object.keys(extraMcpServers())],
    timezone: config.timezone,
    voice: voiceConversations,
    chatFilesReadRule: chatFiles.readRule(),
    chatFileImages: (files) => chatFiles.images(files),
    chatFileReadRules: (files) => chatFiles.fileReadRules(files),
  });

  const app = new Hono();
  const { injectWebSocket, upgradeWebSocket } = createNodeWebSocket({ app });

  app.get("/healthz", async (c) => {
    await pool.query("select 1");
    return c.json({ ok: true });
  });
  // --- auth: email + password sessions (src/accounts); the admin token keeps working alongside ---
  const auth = new AuthService(pool, { scrypt: overrides.scrypt });
  const dmsid = config.dmsid ? new DmsIdSignIn(config.dmsid, overrides.dmsidFetch ?? fetch) : null;
  const authHttp = { adminToken: config.adminToken, trustedProxyHops: config.trustedProxyHops, dmsid };
  const wsSessions = { fromUpgrade: (c: Context) => sessionFromUpgrade(c, auth, authHttp), onRevoke: auth.onRevoke.bind(auth) };
  // --- end auth ---

  // --- integrations oauth: "Connect" sign-ins (start + calendars under /api, provider callbacks at /oauth) ---
  const oauth = integrationOAuth({ service: integrations, store: integrationStore, auth, authHttp, publicBaseUrl: () => config.publicBaseUrl, verticals: () => verticals.all().map((v) => v.id), fetch: overrides.integrationsFetch });
  app.route("/api", oauth.api);
  app.route("/oauth", oauth.callbacks);
  // --- end integrations oauth ---

  app.get(
    "/ws/voice",
    voiceListenHandler(upgradeWebSocket, {
      adminToken: config.adminToken,
      sessions: wsSessions,
      openStream: (onText) => (localSpeech?.asrReady ? localSpeech.openStream(onText) : null),
    }),
  );
  app.get("/ws", wsHandler(upgradeWebSocket, { hub, workers, adminToken: config.adminToken, workerAuth, devices: desktop, sessions: wsSessions }));
  const socialDeps = {
    store,
    actions,
    get accounts() {
      return social.current.accounts;
    },
    adapters: socialAdapters,
    timeZone: config.timezone,
    media: { blobs: storage, maxBytes: config.media.maxBytes, publicBaseUrl: config.publicBaseUrl },
  };
  const pa = {
    store: paStore,
    get calendar() {
      return calendar.current.service;
    },
    get contacts() {
      return calendar.current.contacts;
    },
    timeZone: config.timezone,
    signingSecret: paSigningSecret,
  };
  // Worker uploads and local chunk uploads carry their own credentials, so they sit before /api's auth.
  app.route("/api", storagePublicRoutes(storageDeps)); // storage
  app.route("/api", desktopPublicRoutes(desktopDeps)); // desktop: link handshake and installer upload
  // --- learning: lessons recorded once, carefully, by the narrator (./learning-audio.ts) ---
  const lessonRecorder = new LessonRecorder({
    brain,
    storage,
    narrate: (text, voice, opts) => voiceService.narrate(text, voice, opts),
    // The server's own recogniser listens back to each sentence, once it is installed.
    transcribe: () =>
      localSpeech?.asrReady
        ? (samples) => {
            const stream = localSpeech.openStream(() => {});
            stream.accept(samples);
            return stream.finish();
          }
        : null,
    mediaUrl: (id) => `/media/${id}`,
    log: (line) => console.log(line),
  });
  // Drafts are checked and then released (./learning-release.ts). The server doesn't record them
  // as they are released: narration is the heaviest thing it did (a voice model, the recogniser and
  // ffmpeg for half an hour a day). The device that asked for a lesson records it; the server
  // records one when that device can't (POST /learning/record) or hasn't within two hours (below).
  const lessonPrep = new PrepStore(pool);
  const releaseDesk = new ReleaseDesk({
    brain,
    store: lessonPrep,
    pipeline,
    taskStatus: async (id) => (await store.getTask(id))?.status ?? null,
    recorder: null,
    keepImage: imageKeeper(storage, (id) => `/media/${id}`),
    log: (line) => console.log(line),
  });
  const learningNarration = {
    recorder: lessonRecorder,
    narrator: () => narratorOf(brain),
    setNarrator: (voice: string) => setNarrator(brain, voice),
    lexicon: () => pronunciation.lexicon(),
  };
  // --- end learning ---
  app.route("/api", apiRoutes({ store, pipeline, actions, workers, brain, verticals, notifier, budget, digests, adminToken: config.adminToken, webhookSecret: config.webhookSecret, social: socialDeps, storage: storageDeps, auth: { service: auth, options: authHttp }, voice: { service: voiceService, conversations: voiceConversations, front: () => (overrides.voiceFront !== undefined || agentConfig.agent.runner === "claude-code" ? voiceFront : null) }, notifications, pa, travel: {
      ops: travelOps,
      mapsOn: !!geocoder,
      documents: travelDocuments,
      folders: tripFolders,
      drive: travelDrive,
      // Settings: the connected Google accounts to choose from, and Google's folder picker when its key is set.
      google: () => {
        const c = integrations.current();
        const accounts = c.pa.googleAccounts.map((a) => ({ id: a.id, email: a.email }));
        const clientId = c.pa.googleAccounts[0]?.credentials.clientId;
        return { accounts, pickerApiKey: c.pa.googlePickerApiKey ?? null, appId: clientId ? (/^(\d+)-/.exec(clientId)?.[1] ?? null) : null };
      },
    }, integrations, claudeSetup, codexSetup, agentModels: new AgentModelCatalog(() => agentConfig, overrides.integrationsFetch), org, desktop: desktopDeps, chatFiles, linkPreviews: new LinkPreviews(overrides.researchFetch), davinci, cards, learning: { timeZone: config.timezone, noteActivity: () => writeActivityNote(brain, pool, new Date(), config.timezone), narration: learningNarration, progress: new LessonProgress(pool), listening, prep: lessonPrep } }));
  app.route(
    "/mcp",
    mcpRoutes({
      brain,
      actions,
      runTokens,
      verticals,
      adminToken: config.adminToken,
      servers: extraMcpServers,
      handoff: (taskId, target, note) => pipeline.handoff(taskId, target, note), // org roles
      searchTranscripts: (o) => store.searchRunMessages(o),
      setHandover: (taskId, text) => store.setHandover(taskId, text), // ./handover.ts
    }),
  );
  // The in-app help: docs/ packaged into static pages (scripts/help-site.sh), for signed-in users.
  app.route("/", helpSiteRoutes({ dir: config.helpSiteDir, signedIn: requirePageSession(auth, authHttp) }));
  // Uploaded media, public at unguessable URLs so Instagram and Threads can fetch it.
  // Streamed from the BlobStore (volume, cache or Drive); the URL scheme is unchanged.
  app.route("/media", mediaRoutes(storage));

  if (config.webDistDir) {
    const root = config.webDistDir;
    // The entry points must never be cached, or an installed app keeps running an old build. Built
    // files carry a hash of their contents in their names, so they can be kept for good.
    app.use("/*", async (c, next) => {
      await next();
      const p = c.req.path;
      if (p === "/sw.js" || p === "/version.json" || c.res.headers.get("content-type")?.startsWith("text/html")) {
        c.res.headers.set("cache-control", "no-store");
      } else if (p.startsWith("/assets/") && c.res.ok) {
        c.res.headers.set("cache-control", "public, max-age=31536000, immutable");
      }
    });
    // The app's code, compressed: about a third of the bytes over a phone's connection.
    app.use("/assets/*", compress());
    app.use("/sw.js", compress());
    app.use("/*", serveStatic({ root }));
    // Single-page app: unknown paths get index.html so client-side routes work on reload.
    app.get("*", async (c) => c.html(await readFile(join(root, "index.html"), "utf8"), 200, { "cache-control": "no-store" }));
  }

  // --- integrations: rebuild what a saved or removed account changed (see integrations/live.ts) ---
  const swaps: Record<Group, (c: Config) => Promise<string | undefined> | string | undefined> = {
    runner: (c) => {
      // The voice front signs in like the agents: a new sign-in restarts its warm session.
      agentConfig = c;
      voiceFront?.stop();
      return overrides.runner ? undefined : runner.swap(() => createRunner(c, codexHome));
    },
    triage: (c) => (overrides.triager ? undefined : triager.swap(() => createTriager(c))),
    voice: (c) => voice.swap(() => buildVoice(c)),
    odoo: (c) => odoo.swap(() => buildOdoo(c)),
    shipping: (c) => shipping.swap(() => buildShipping(c)),
    gym: (c) => gym.swap(() => buildGym(c)),
    email: (c) => email.swap(() => buildEmail(c)),
    social: (c) => social.swap(() => buildSocial(c)),
    calendar: (c) => calendar.swap(() => buildCalendar(c)),
    storage: (c) => reloadStorage(c),
  };
  integrations.setReloader(async (next, groups) => {
    const failed: Partial<Record<Group, string>> = {};
    for (const group of groups) {
      try {
        const error = await swaps[group](next);
        if (error) failed[group] = error;
      } catch (err) {
        failed[group] = err instanceof Error ? err.message : String(err);
      }
      if (failed[group]) console.warn(`[integrations] ${group} kept its previous setup: ${failed[group]}`);
    }
    return failed;
  });
  integrations.onChange(() => hub.broadcast({ type: "integrations.updated" }));
  // --- end integrations reload ---

  let crons: ReturnType<typeof startSchedules> = [];
  /** Vertical, role and Chief of Staff schedules: restarted whenever the org changes. */
  let scheduleCrons: ReturnType<typeof startSchedules> = [];
  let started = false;
  const restartSchedules = () => {
    for (const c of scheduleCrons) c.stop();
    scheduleCrons = [];
    if (!started || !config.schedulesEnabled) return;
    // Vertical and role schedules, plus the Chief of Staff's (the morning brief) in its home vertical.
    const root = { vertical: verticals.rootVertical, role: verticals.root.id, schedules: verticals.root.schedules };
    scheduleCrons = startSchedules(verticals.all(), (e) => pipeline.ingest(e), root, async (v, s) => {
      // learning: the daily lesson first notes what Dave dealt with yesterday, for "From your work" (./learning.ts).
      if (s.id === DAILY_LESSON_ID) await writeActivityNote(brain, pool, new Date(), config.timezone).catch((err) => console.error("[learning] activity note:", (err as Error).message));
      return scheduleShouldFire(brain, v, s.id, (id) => social.current.accounts.some((a) => a.platform === "reddit" && accountSpeaksFor(a, id)));
    });
  };
  org.onChange(() => {
    restartSchedules();
    hub.broadcast({ type: "org.updated" });
  });
  let notificationCrons: ReturnType<typeof startNotificationJobs> = [];
  let stopHeartbeat = () => {};

  /** Just after midnight: finish yesterday's digest notes (no push) and release deferred tasks. */
  const rollover = async () => {
    await digests.deliver(addDays(digests.today(), -1), { push: false });
    await pipeline.releaseDeferred();
  };

  return {
    app,
    injectWebSocket,
    store,
    hub,
    brain,
    pipeline,
    actions,
    workers,
    queue,
    budget,
    digests,
    notifications,
    listening,
    rollover,
    publishScheduledPosts,
    auth,
    /** Sendcloud tracking → internal notes on Odoo delivery orders. */
    shippingNotes,
    /** The current Odoo event poller (none unless Odoo and its events are set up). */
    get odooEvents() {
      return odoo.current.events;
    },
    paStore,
    /** The current Google Calendar service, or null. */
    get calendar() {
      return calendar.current.service;
    },
    /** Sends due reminders; the every-minute system job calls this. */
    deliverReminders,
    /** Withdraws suggested email replies Dave has already sent himself (./email-replies.ts). */
    answeredElsewhere,
    /** Moves issue notes written outside the brain's issues/ into it (start-up and nightly). */
    issuesAudit: runIssuesAudit,
    storage,
    /** Video productions and their projects (./video.ts). */
    video,
    integrations,
    org,
    async start() {
      await migrate(pool);
      // The server's warnings and errors, recorded for the ops tools (not in tests: they share one console).
      if (process.env.NODE_ENV !== "test") serverLog.install();
      // Self-hosted speech models download once in the background; until then voice uses browser speech.
      if (localSpeech && process.env.NODE_ENV !== "test") void localSpeech.install();
      secretBox = await SecretBox.load({ key: config.credentialsKey, keyFile: join(config.dataDir, "credentials.key") }); // integrations
      await integrations.load(); // integrations: saved accounts over the env config, before anything polls
      await auth.warm();
      await org.load(); // org: changes saved on the Org page, before any task runs
      await store.markAllNodesOffline();
      await brain.init(); // brain: seed the starter notes
      await seedHowWeWork(brain, pool, verticals); // each business's how-we-work note, from the old org chart (./how-we-work.ts)
      await seedCompetitorRegistries(brain, pool, verticals); // each business's empty competitor registry (./competitors.ts)
      await seedLearning(brain, pool); // learning: the README and starter topic map (./learning.ts)
      if (process.env.NODE_ENV !== "test") {
        releaseDesk.start(); // learning: takes drafts through the checks to release
      }
      if (process.env.NODE_ENV !== "test") answeredElsewhere.start(); // email: withdraw suggested replies Dave already sent himself
      await runIssuesAudit().catch((err) => console.error("[issues] audit failed:", err));
      await storage.init(); // storage: index media from before the index, load the cache
      void tidyStorageOnce().catch((err) => console.error("[storage] reorganising by vertical failed (retried at the next start):", err)); // storage: by vertical
      storageServing = true; // storage: from here a backend switch waits for a restart
      // travel: places added while lookups were off or failing, and Eircodes looked up before they were understood.
      void travelOps.store
        .relocateEircodes()
        .catch(() => 0)
        .then(() => travelOps.locator?.locate());
      if (process.env.NODE_ENV !== "test") {
        // travel: trip folders on Drive, now and every 15 minutes (changes made in the app sync within seconds).
        void tripFolders.sweep();
        setInterval(() => void tripFolders.sweep(), 15 * 60_000).unref();
        // learning: a lesson no device recorded within two hours is recorded here, once (each try is
        // per process: a failing one isn't retried every hour).
        const triedRecording = new Set<string>();
        setInterval(
          () =>
            void lessonsLeftUnrecorded(brain, new Date())
              .then((paths) => {
                for (const path of paths.filter((p) => !triedRecording.has(p))) {
                  triedRecording.add(path);
                  console.log(`[learning] ${path}: no device recorded it, recording it here`);
                  lessonRecorder.request(path);
                }
              })
              .catch((err) => console.error("[learning] looking for unrecorded lessons:", (err as Error).message)),
          30 * 60_000,
        ).unref();
      }
      if (queue instanceof PgBossTaskQueue) await queue.start();
      await queue.work((taskId) => pipeline.runTask(taskId));
      // Tasks committed just before a crash but never enqueued.
      await pipeline.enqueueQueued();
      await pipeline.recoverStale();
      // Deferred tasks from a day the server slept through; any still over budget re-defer.
      await pipeline.releaseDeferred();
      // learning: lessons, topics and skills filed under the retired "Your picks" theme go to the coach to re-file, once (./learning.ts)
      await refileRetiredThemes(brain, pipeline).catch((err) => console.error("[learning] re-filing Your picks failed:", (err as Error).message));
      // Rollover and digest run regardless of SCHEDULES_ENABLED, which only gates vertical schedules.
      crons = startSystemJobs({
        timezone: config.timezone,
        digestCron: config.digestCron,
        digest: () => digests.deliver(),
        lowStockCron: config.lowStockCron,
        lowStock: () => digests.deliverLowStock(),
        rollover,
        socialPublish: publishScheduledPosts, // a no-op until a social account is set up
        paReminders: deliverReminders,
        recoverStale: () => pipeline.recoverStale(),
        issuesAudit: runIssuesAudit,
        expireApprovals: async () => {
          const expired = await actions.expireStale();
          if (expired.length) console.log(`[approvals] withdrew ${expired.length} left waiting for over a week`);
        },
        // The agent CLIs and voice models stay in memory (and on the bill) after they exit, until told to go (./file-cache.ts).
        releaseFileCache: async () =>
          dropFileCache(await cachedFiles({ bins: [config.agent.claudeBin, config.agent.codexBin], dirs: config.voice.local ? [config.voice.local.root] : [] })),
        integrationsRefresh: () => refreshExpiringTokens({ service: integrations, notifier, fetch: overrides.integrationsFetch }), // --- integrations oauth ---
        storageHousekeeping: async () => {
          await storageHousekeeping({
            storage,
            options: housekeeping,
            // Kept however old: renders an approval still waits on, and everything an active video project is made of.
            pendingPayloads: async () => {
              await video.archiveStale(config.storage.videoProjectRetentionDays).catch((err) => console.error("[video] archiving old projects:", (err as Error).message));
              return [...(await store.listProposals({ status: "pending", limit: 1000 })).map((p) => p.payload), ...(await video.keptFiles())];
            },
            notify: (n) => notifier.notify({ ...n, category: "alert", tag: "storage-full" }),
          });
          // Coding roles' work in progress: task checkouts whose branch has been merged.
          for (const v of verticals.all()) {
            for (const role of verticals.roles(v.id).filter((r) => r.repo)) {
              const removed = await sweepMergedCheckouts(code, join(config.dataDir, "workspaces", v.id, role.id)).catch((err) => {
                console.error(`[code] sweeping ${v.id}/${role.id} checkouts:`, (err as Error).message);
                return [];
              });
              if (removed.length) console.log(`[code] removed ${removed.length} merged checkout(s) of ${role.id}: ${removed.join(", ")}`);
            }
          }
        },
      });
      notificationCrons = startNotificationJobs(notifications, config.timezone); // notifications: quiet-hours release, quick briefing
      stopHeartbeat = hub.startHeartbeat(); // keeps the app's live connection open through the proxy
      started = true;
      restartSchedules();
      // Pollers: whatever is current now (the env config with saved accounts applied); later reloads start their own.
      await email.start();
      await social.start();
      await odoo.start();
      shippingNotes.start();
    },
    async stop() {
      // First, while there is still time: runs in progress go back on the queue, to start again at the next boot.
      await pipeline.shutdown();
      await claudeSetup.cancel();
      await codexSetup.cancel();
      for (const c of crons) c.stop();
      for (const c of scheduleCrons) c.stop();
      for (const c of notificationCrons) c.stop();
      releaseDesk.stop();
      answeredElsewhere.stop();
      stopHeartbeat();
      await email.stop();
      voiceFront?.stop();
      await social.stop();
      await odoo.stop();
      await shippingNotes.stop();
      await queue.stop();
      await serverLog.uninstall();
      await pool.end();
    },
  };
}
