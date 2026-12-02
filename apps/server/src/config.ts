import { join, resolve } from "node:path";
import { isTimeZone } from "@cc/core";
import { type EmailAccount, parseEmailAccounts } from "@cc/email";
import { type OdooEventsConfig, parseOdooEventsConfig } from "@cc/odoo";
import { type OpenGymAccount, openGymAccountFromEnv } from "@cc/opengym";
import { type CalendarAccount, parseCalendarAccounts } from "@cc/pa";
import { type SendcloudAccount, sendcloudAccountFromEnv } from "@cc/sendcloud";
import { parseSocialAccounts, type SocialAccount } from "@cc/social";
import type { ElevenLabsVoiceChoice } from "@cc/voice";
import { Cron } from "croner";
import { z } from "zod";

/** The agents a route can use: the Claude subscription, the ChatGPT plan (Codex), Gemini (Google AI Studio). */
export const AGENT_NAMES = ["claude", "codex", "gemini"] as const;
export type AgentName = (typeof AGENT_NAMES)[number];
/**
 * Which agents run tasks, in order: "claude", or a chain such as "gemini-then-claude" or
 * "claude-then-codex-then-gemini". Each agent after the first takes over when the one before hits
 * its limit, isn't available, or fails before doing anything. Always normalised by parseAgentRoute.
 */
export type AgentRoute = string;

/** The agents of a route, in order; null when it names one that doesn't exist. Accepts "a-then-b" or "a,b". */
export function parseAgentRoute(route: string): AgentName[] | null {
  const names = route.trim().toLowerCase().split(/\s*(?:-then-|,|>)\s*/).filter(Boolean);
  if (!names.length || !names.every((n): n is AgentName => (AGENT_NAMES as readonly string[]).includes(n))) return null;
  return [...new Set(names)];
}

export function formatAgentRoute(names: readonly AgentName[]): AgentRoute {
  return names.join("-then-");
}


const bool = z
  .enum(["true", "false", "1", "0"])
  .transform((v) => v === "true" || v === "1");

/** Variables that must be set; every other blank one (e.g. `WORKER_TOKEN=` in .env.example) counts as unset. */
/** An empty variable (as copied from .env.example) counts as unset. */
const blank = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);

const REQUIRED = new Set(["DATABASE_URL", "ADMIN_TOKEN"]);

function withoutBlanks(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([k, v]) => REQUIRED.has(k) || v?.trim() !== ""));
}

const Env = z.object({
  PORT: z.coerce.number().int().default(8080),
  DATABASE_URL: z.string().min(1),
  /** Bearer token for automation, MCP and first-run setup; people sign in with email + password (src/accounts). */
  ADMIN_TOKEN: z.string().min(16, "ADMIN_TOKEN must be at least 16 characters"),
  /**
   * Optional shared token for workers run by hand (`cc-worker --token`); defaults to ADMIN_TOKEN.
   * The desktop app doesn't need it: it links by signing in and gets its own token (src/desktop.ts).
   */
  WORKER_TOKEN: z.string().min(16).optional(),
  /** `owner/repo` whose Desktop workflow may upload the desktop installer (GitHub OIDC, no secret). */
  DESKTOP_REPO: z.string().regex(/^[\w.-]+\/[\w.-]+$/).default("desktopmachineshop/command-centre-"),
  /** Shared secret for POST /api/ingress/webhook/:vertical (header x-cc-webhook-secret). */
  WEBHOOK_SECRET: z.string().min(16).optional(),
  /**
   * GitHub fine-grained token for coding roles (the Software Lead): Contents and Pull requests,
   * read and write, on their repository. Used by the server only; agents never see it.
   */
  GITHUB_TOKEN: z.string().optional(),
  /** Reverse proxies in front of the server (Railway: 1). Picks the client IP from X-Forwarded-For for sign-in rate limits; 0 ignores the header. */
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),

  DATA_DIR: z.string().default("./data"),
  SKILLS_DIR: z.string().optional(),
  /** The repo's docs folder (in-app help topics and setup notes), searchable by agents at /mcp/help. */
  DOCS_DIR: z.string().optional(),
  /** Built PWA to serve at /. */
  WEB_DIST_DIR: z.string().optional(),
  /** Base URL agents use to reach this server's MCP endpoints. */
  INTERNAL_BASE_URL: z.string().optional(),
  /** 64 hex chars encrypting Accounts-page secrets; unset = a key generated into DATA_DIR/credentials.key. */
  CREDENTIALS_KEY: z.string().regex(/^[0-9a-f]{64}$/i, "must be 64 hex characters").optional(),

  /** "claude-code" (default) or "echo" to run without any model. */
  AGENT_RUNNER: z.enum(["claude-code", "echo"]).default("claude-code"),
  CLAUDE_BIN: z.string().default("claude"),
  /** Claude subscription token (`claude setup-token`); the Accounts page can hold it instead. */
  CLAUDE_CODE_OAUTH_TOKEN: z.string().optional(),
  /** Optional API key used only when the subscription hits its usage limit. */
  ANTHROPIC_FALLBACK_API_KEY: z.string().optional(),
  /**
   * Which agents run tasks, in order: "claude", "codex" (ChatGPT plan), "gemini" (Google AI Studio),
   * or a chain such as "claude-then-gemini" (see parseAgentRoute). The Accounts page's "Agent route"
   * setting overrides it.
   */
  AGENT_ROUTE: z
    .string()
    .default("claude")
    .refine((v) => parseAgentRoute(v) !== null, "must be claude, codex or gemini, or a chain of them such as claude-then-gemini")
    .transform((v) => formatAgentRoute(parseAgentRoute(v)!)),
  CODEX_BIN: z.string().default("codex"),
  /** The ChatGPT sign-in for Codex: the contents of ~/.codex/auth.json after `codex login`. */
  CODEX_AUTH_JSON: z.string().optional(),
  /** Codex model; unset = Codex's default for the plan. */
  CODEX_MODEL: z.string().optional(),
  /** Google AI Studio API key, for the Gemini agent (aistudio.google.com/apikey). */
  GEMINI_API_KEY: z.string().optional(),
  /** Gemini model; unset = gemini-pro-latest. */
  GEMINI_MODEL: z.string().optional(),
  AGENT_MAX_TURNS: z.coerce.number().int().positive().default(30),
  AGENT_TIMEOUT_MS: z.coerce.number().int().positive().default(15 * 60_000),
  AGENT_CONCURRENCY: z.coerce.number().int().positive().default(2),
  /** Global cap on agent spend per day (see DAY_TIMEZONE); unset means no cap. */
  AGENT_DAILY_BUDGET_USD: z.coerce.number().positive().optional(),
  /** Runs per vertical at once, so one noisy vertical can't take every worker slot. */
  AGENT_MAX_CONCURRENT_PER_VERTICAL: z.coerce.number().int().positive().default(1),
  /** How long a task waits before trying again when its vertical is at its run limit. */
  AGENT_BUSY_RETRY_SECONDS: z.coerce.number().positive().default(20),
  /** How long a task waits before trying again after every account hit its usage limit. */
  AGENT_LIMIT_RETRY_SECONDS: z.coerce.number().positive().default(30 * 60),
  /** An identical prompt for the same vertical within this window is linked, not re-run. 0 turns it off. */
  AGENT_DEDUPE_WINDOW_MINUTES: z.coerce.number().min(0).default(10),

  SCHEDULES_ENABLED: bool.default(true),
  /** Timezone that defines "today" for budgets and digests. */
  DAY_TIMEZONE: z.string().refine(isTimeZone, "not a known IANA timezone").default("Europe/London"),
  /** When the daily digest is written, in DAY_TIMEZONE. "off" disables it. */
  DIGEST_CRON: z
    .string()
    .default("30 18 * * *")
    .refine((v) => v === "off" || isCron(v), "must be a 5-field cron expression or \"off\""),
  /** When the weekly low-stock summary is written and pushed, in DAY_TIMEZONE. Default Monday 08:00. "off" disables it. */
  LOW_STOCK_CRON: z
    .string()
    .default("0 8 * * 1")
    .refine((v) => v === "off" || isCron(v), "must be a 5-field cron expression or \"off\""),

  // --- Triage (model triagers are added to the chain only when their key is set) ---
  /** TypeSafe Jev API key. */
  JEV_API_KEY: z.string().optional(),
  /** Default https://api.typesafe.ai; or a LiteLLM proxy's /typesafe path. */
  JEV_BASE_URL: z.string().optional(),
  /** Default jev-latest. */
  JEV_MODEL: z.string().optional(),
  /** Anthropic API key for the Haiku fallback classifier (separate from the agent fallback key). */
  ANTHROPIC_TRIAGE_API_KEY: z.string().optional(),
  /** The chain takes the first triager at or above this confidence. */
  TRIAGE_MIN_CONFIDENCE: z.coerce.number().min(0).max(1).default(0.7),

  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().default("mailto:admin@example.com"),

  // --- Email (see docs/SETUP.md, "Email") ---
  /** JSON array of IMAP/SMTP accounts; see `EmailAccount` in @cc/email. */
  EMAIL_ACCOUNTS: z.string().optional(),
  /** How often to re-check each mailbox; IDLE usually delivers new mail sooner. */
  EMAIL_POLL_INTERVAL_SECONDS: z.coerce.number().int().positive().default(300),
  // --- Social (see docs/SETUP.md, "Social") ---
  /** JSON array of social accounts; see `SocialAccount` in @cc/social. */
  SOCIAL_ACCOUNTS: z.string().optional(),
  /** Poll interval for platforms whose adapter doesn't suggest one. */
  SOCIAL_POLL_DEFAULT_SECONDS: z.coerce.number().int().positive().default(300),
  /** Public origin of this server, for media URLs platforms fetch, e.g. https://command.desktopmachineshop.com */
  PUBLIC_BASE_URL: z.url({ protocol: /^https?$/ }).optional(),
  // --- DMSid sign-in (see docs/SETUP.md, "Sign in with DMSid") ---
  /** DMSid, the OpenID Connect provider for DMS products. */
  DMSID_ISSUER: z.preprocess(blank, z.url({ protocol: /^https?$/ }).default("https://id.desktopmachineshop.com")),
  /** This app's client id at DMSid. */
  DMSID_CLIENT_ID: z.preprocess(blank, z.string().min(1).default("command-centre")),
  /** The client secret DMSid showed when the app was registered. Sign-in with DMSid is offered only when set (and PUBLIC_BASE_URL is). */
  DMSID_CLIENT_SECRET: z.preprocess(blank, z.string().min(16).optional()),
  /** Largest upload POST /api/media accepts. */
  MEDIA_MAX_MB: z.coerce.number().positive().default(200),
  // --- storage (see docs/SETUP.md, "Storage (Google Drive)") ---
  /** Where large files go: "local" (the volume, default) or "gdrive" (needs the GOOGLE_* credentials). */
  STORAGE_BACKEND: z.enum(["local", "gdrive"]).default("local"),
  /** LRU cache of Drive files on the volume (DATA_DIR/cache), in MB. */
  STORAGE_CACHE_MB: z.coerce.number().min(0).default(2048),
  /** Top-level Drive folder. */
  STORAGE_DRIVE_FOLDER: z.string().min(1).default("Command Centre"),
  /** Largest direct upload (POST /api/storage/upload-session) accepted, in MB. */
  STORAGE_UPLOAD_MAX_MB: z.coerce.number().positive().default(20_480),
  /** Uploads to the server's own volume are refused when they'd leave less than this free (local backend). */
  STORAGE_MIN_FREE_MB: z.coerce.number().min(0).default(500),
  /** Rendered videos on the volume are deleted after this many days, unless an approval still waits on them. 0 keeps them. */
  STORAGE_RENDER_RETENTION_DAYS: z.coerce.number().int().min(0).default(30),
  /** A video project nobody has changed for this many days is archived (its recordings and narration deleted). 0 keeps projects until video.archive. */
  VIDEO_PROJECT_RETENTION_DAYS: z.coerce.number().int().min(0).default(90),
  /** Google OAuth client and refresh token (shared with Calendar; `google:auth` grants drive.file too). */
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GOOGLE_REFRESH_TOKEN: z.string().optional(),
  // --- end storage ---
  /** Odoo external API. Set all four to enable the odoo MCP server and Odoo actions. */
  ODOO_URL: z.string().optional(),
  ODOO_DB: z.string().optional(),
  ODOO_USERNAME: z.string().optional(),
  ODOO_API_KEY: z.string().optional(),
  /** "jsonrpc" (default, Odoo 14+) or "json2" (Odoo 19+). */
  ODOO_API: z.enum(["jsonrpc", "json2"]).default("jsonrpc"),
  /** Odoo inbound events (only with Odoo configured): unset/"on", "off", a source list, or JSON options. See @cc/odoo events.ts. */
  ODOO_EVENTS: z.string().optional(),
  /** Sendcloud API keys (panel → Settings → Integrations → Sendcloud API): parcel tracking in the daily digest and /mcp/sendcloud. */
  SENDCLOUD_PUBLIC_KEY: z.string().optional(),
  SENDCLOUD_SECRET_KEY: z.string().optional(),
  /** Which business the env Sendcloud account ships for. Default dms. */
  SENDCLOUD_VERTICAL: z.string().optional(),
  /** openGym (self-hosted gym tracker): its https address and a paired token or pairing code. Read tools at /mcp/opengym. */
  OPENGYM_URL: z.string().optional(),
  OPENGYM_TOKEN: z.string().optional(),
  /** Which business the gym data belongs to. Default personal. */
  OPENGYM_VERTICAL: z.string().optional(),

  // --- Voice (see docs/SETUP.md, "Voice and Drive mode"); all optional, the PWA falls back to browser speech ---
  /** Server speech-to-text: "auto" (first provider with a key), "openai", "elevenlabs" or "off". */
  VOICE_STT_PROVIDER: z.enum(["auto", "openai", "elevenlabs", "off"]).default("auto"),
  /** Server text-to-speech: "auto" (ElevenLabs, then OpenAI), "openai", "elevenlabs" or "off". */
  VOICE_TTS_PROVIDER: z.enum(["auto", "openai", "elevenlabs", "off"]).default("auto"),
  OPENAI_API_KEY: z.string().optional(),
  ELEVENLABS_API_KEY: z.string().optional(),
  /** Default gpt-4o-mini-transcribe. */
  VOICE_OPENAI_STT_MODEL: z.string().optional(),
  /** Default gpt-4o-mini-tts. */
  VOICE_OPENAI_TTS_MODEL: z.string().optional(),
  /** OpenAI voice name, default "fable". */
  VOICE_OPENAI_VOICE: z.string().optional(),
  /** Default scribe_v2. */
  VOICE_ELEVENLABS_STT_MODEL: z.string().optional(),
  /** Default eleven_flash_v2_5. */
  VOICE_ELEVENLABS_TTS_MODEL: z.string().optional(),
  /** ElevenLabs voice id, default "George" (British). */
  VOICE_ELEVENLABS_VOICE: z.string().optional(),
  /** Largest recording POST /api/voice/transcribe accepts. */
  VOICE_MAX_UPLOAD_KB: z.coerce.number().int().positive().default(2048),
  /** Longest recording (as the PWA declares it) POST /api/voice/transcribe accepts. */
  VOICE_MAX_SECONDS: z.coerce.number().positive().default(60),
  /** Language hint for transcription and the PWA's voices. */
  VOICE_LANGUAGE: z.string().default("en-GB"),
  /**
   * Self-hosted speech (open models, no keys): live transcription and the Kokoro voice. "auto"
   * downloads the models (about 380 MB) into DATA_DIR/models/voice on first start; "off" disables it.
   */
  VOICE_LOCAL: z.enum(["auto", "off"]).default("auto"),
  /**
   * Travel maps: where itinerary places are looked up (OpenStreetMap's Nominatim, one request a
   * second, each place cached). A self-hosted Nominatim's URL, or "off" to not look places up.
   */
  GEOCODER_URL: z.string().default("https://nominatim.openstreetmap.org"),
  /** Travel settings: an API key with the Google Picker API, to choose existing Drive folders (the Accounts page can set it too). */
  GOOGLE_PICKER_API_KEY: z.string().optional(),
  GOOGLE_MAPS_API_KEY: z.string().optional(),
  /** Travel maps: car and bus routes along roads (an OSRM server), or "off" for straight lines. */
  ROAD_ROUTING_URL: z.string().default("https://router.project-osrm.org"),
  /** Travel maps: train routes along rail lines (Transitous, or another MOTIS server), or "off". */
  RAIL_ROUTING_URL: z.string().default("https://api.transitous.org"),
  /**
   * The self-hosted voice engine: "piper" (default: fast British voices) or "kokoro" (more natural,
   * about five times slower on CPU).
   */
  VOICE_LOCAL_ENGINE: z.enum(["piper", "kokoro"]).default("piper"),
  /**
   * Piper: cori (default), jenny_dioco, alba, northern_english_male, alan, southern_english_female.
   * Kokoro: bf_emma (default), bf_isabella, bm_george, bm_lewis, or an American one (af_*, am_*).
   */
  VOICE_LOCAL_VOICE: z.string().optional(),
  /** Kokoro speaking speed, 0.7–1.3. */
  VOICE_LOCAL_SPEED: z.coerce.number().min(0.7).max(1.3).default(1.05),
  /**
   * Neural denoising (GTCRN) of the microphone before live transcription: "off" (default) or "on".
   * The voice detector, which keeps non-speech sounds from the recogniser, is always on.
   */
  VOICE_DENOISE: z.enum(["off", "on"]).default("off"),
  /**
   * Drive mode's fast voice front: a warm Claude Code session (same sign-in as the agents) that
   * answers in about a second and hands real work to the agents. "auto": on with the claude-code runner.
   */
  VOICE_FRONT: z.enum(["auto", "off"]).default("auto"),
  VOICE_FRONT_MODEL: z.string().default("haiku"),
  // --- end voice ---
  // --- Personal assistant (see docs/SETUP.md, "Personal assistant") ---
  /** JSON array of Google Calendar accounts; see `GoogleCalendarAccount` in @cc/pa. */
  CALENDAR_ACCOUNTS: z.string().optional(),
  // GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REFRESH_TOKEN are read by parseCalendarAccounts (shared with Drive).
  // --- end pa ---
  // --- help (see docs/SETUP.md, "In-app help") ---
  /** The OpenD docs site the help panel and "?" button open. */
  OPEND_DOCS_URL: z.url({ protocol: /^https?$/ }).default("https://command-centre.opend.app"),
  /** App name in the docs' help-contexts.yaml and resourceid appname. */
  OPEND_HELP_APP: z.string().regex(/^[\w-]+$/).default("command-centre"),
  /** OpenD embed secret (the docs site's OPEND_EMBED_SECRET). Unset = help opens the docs site in a new tab. */
  OPEND_EMBED_SECRET: z.string().min(32, "OPEND_EMBED_SECRET must be at least 32 characters").optional(),
  /** Slug of the OpenD organization the signed-in users are readers in, if any. */
  OPEND_ORG: z.string().optional(),
  // --- end help ---
});

function odooConfig(e: z.infer<typeof Env>) {
  const values = { url: e.ODOO_URL, db: e.ODOO_DB, username: e.ODOO_USERNAME, apiKey: e.ODOO_API_KEY };
  const set = Object.values(values).filter(Boolean).length;
  if (set === 0) return undefined;
  if (set < 4) throw new Error("Invalid configuration:\n  ODOO_URL, ODOO_DB, ODOO_USERNAME and ODOO_API_KEY must all be set to enable Odoo");
  return { ...(values as Record<keyof typeof values, string>), api: e.ODOO_API };
}

export type Config = ReturnType<typeof loadConfig>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = Env.safeParse(withoutBlanks(env));
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid configuration:\n${issues}`);
  }
  const e = parsed.data;
  let emailAccounts: EmailAccount[];
  try {
    emailAccounts = parseEmailAccounts(e.EMAIL_ACCOUNTS);
  } catch (err) {
    throw new Error(`Invalid configuration:\n  ${(err as Error).message}`);
  }
  let socialAccounts: SocialAccount[];
  try {
    // Shape and unique ids only: credentials are checked against the adapters the server runs (app.ts).
    socialAccounts = parseSocialAccounts(e.SOCIAL_ACCOUNTS, { checkCredentials: false });
  } catch (err) {
    throw new Error(`Invalid configuration:\n  ${(err as Error).message}`);
  }
  // --- Odoo events: off without Odoo ---
  const odoo = odooConfig(e);
  let odooEvents: OdooEventsConfig | undefined;
  try {
    odooEvents = odoo ? (parseOdooEventsConfig(e.ODOO_EVENTS) ?? undefined) : undefined;
  } catch (err) {
    throw new Error(`Invalid configuration:\n  ${(err as Error).message}`);
  }
  // --- end odoo events ---
  let calendarAccounts: CalendarAccount[];
  try {
    calendarAccounts = parseCalendarAccounts(e.CALENDAR_ACCOUNTS, env);
  } catch (err) {
    throw new Error(`Invalid configuration:\n  ${(err as Error).message}`);
  }
  let sendcloudAccounts: SendcloudAccount[];
  try {
    sendcloudAccounts = sendcloudAccountFromEnv({ SENDCLOUD_PUBLIC_KEY: e.SENDCLOUD_PUBLIC_KEY, SENDCLOUD_SECRET_KEY: e.SENDCLOUD_SECRET_KEY, SENDCLOUD_VERTICAL: e.SENDCLOUD_VERTICAL });
  } catch (err) {
    throw new Error(`Invalid configuration:\n  ${(err as Error).message}`);
  }
  let gymAccounts: OpenGymAccount[];
  try {
    gymAccounts = openGymAccountFromEnv({ OPENGYM_URL: e.OPENGYM_URL, OPENGYM_TOKEN: e.OPENGYM_TOKEN, OPENGYM_VERTICAL: e.OPENGYM_VERTICAL });
  } catch (err) {
    throw new Error(`Invalid configuration:\n  ${(err as Error).message}`);
  }
  const dataDir = resolve(e.DATA_DIR);
  return {
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    adminToken: e.ADMIN_TOKEN,
    workerToken: e.WORKER_TOKEN ?? e.ADMIN_TOKEN,
    desktopRepo: e.DESKTOP_REPO,
    webhookSecret: e.WEBHOOK_SECRET,
    githubToken: e.GITHUB_TOKEN || undefined,
    trustedProxyHops: e.TRUSTED_PROXY_HOPS,
    dataDir,
    skillsDir: resolve(e.SKILLS_DIR ?? "../../skills"),
    docsDir: resolve(e.DOCS_DIR ?? "../../docs"),
    webDistDir: e.WEB_DIST_DIR ? resolve(e.WEB_DIST_DIR) : undefined,
    internalBaseUrl: e.INTERNAL_BASE_URL ?? `http://127.0.0.1:${e.PORT}`,
    credentialsKey: e.CREDENTIALS_KEY,
    /** ODOO_EVENTS as given, for when Odoo is first set up on the Accounts page. */
    odooEventsRaw: e.ODOO_EVENTS,
    agent: {
      runner: e.AGENT_RUNNER,
      claudeBin: e.CLAUDE_BIN,
      oauthToken: e.CLAUDE_CODE_OAUTH_TOKEN || undefined,
      fallbackApiKey: e.ANTHROPIC_FALLBACK_API_KEY || undefined,
      route: e.AGENT_ROUTE,
      codexBin: e.CODEX_BIN,
      codexAuth: e.CODEX_AUTH_JSON || undefined,
      codexModel: e.CODEX_MODEL || undefined,
      /** Codex's own folder (sign-in and sessions), on the volume so refreshed tokens survive restarts. */
      codexHome: join(dataDir, "codex"),
      geminiApiKey: e.GEMINI_API_KEY || undefined,
      geminiModel: e.GEMINI_MODEL || undefined,
      /** Gemini conversations, kept so a reply can resume one. */
      geminiSessionsDir: join(dataDir, "gemini", "sessions"),
      maxTurns: e.AGENT_MAX_TURNS,
      timeoutMs: e.AGENT_TIMEOUT_MS,
      concurrency: e.AGENT_CONCURRENCY,
      dailyBudgetUsd: e.AGENT_DAILY_BUDGET_USD,
      maxConcurrentPerVertical: e.AGENT_MAX_CONCURRENT_PER_VERTICAL,
      busyRetrySeconds: e.AGENT_BUSY_RETRY_SECONDS,
      limitRetrySeconds: e.AGENT_LIMIT_RETRY_SECONDS,
      dedupeWindowMinutes: e.AGENT_DEDUPE_WINDOW_MINUTES,
    },
    schedulesEnabled: e.SCHEDULES_ENABLED,
    triage: {
      jevApiKey: e.JEV_API_KEY || undefined,
      jevBaseUrl: e.JEV_BASE_URL || undefined,
      jevModel: e.JEV_MODEL || undefined,
      anthropicApiKey: e.ANTHROPIC_TRIAGE_API_KEY || undefined,
      minConfidence: e.TRIAGE_MIN_CONFIDENCE,
    },
    timezone: e.DAY_TIMEZONE,
    /** Travel maps' place lookups; null when off. */
    geocoderUrl: e.GEOCODER_URL === "off" || !e.GEOCODER_URL ? null : e.GEOCODER_URL,
    /** Travel maps' road and rail routes; null when off. */
    roadRoutingUrl: e.ROAD_ROUTING_URL === "off" || !e.ROAD_ROUTING_URL ? null : e.ROAD_ROUTING_URL,
    railRoutingUrl: e.RAIL_ROUTING_URL === "off" || !e.RAIL_ROUTING_URL ? null : e.RAIL_ROUTING_URL,
    digestCron: e.DIGEST_CRON === "off" || !e.DIGEST_CRON ? undefined : e.DIGEST_CRON,
    lowStockCron: e.LOW_STOCK_CRON === "off" || !e.LOW_STOCK_CRON ? undefined : e.LOW_STOCK_CRON,
    vapid:
      e.VAPID_PUBLIC_KEY && e.VAPID_PRIVATE_KEY
        ? { publicKey: e.VAPID_PUBLIC_KEY, privateKey: e.VAPID_PRIVATE_KEY, subject: e.VAPID_SUBJECT }
        : undefined,
    email: { accounts: emailAccounts, pollIntervalMs: e.EMAIL_POLL_INTERVAL_SECONDS * 1000 },
    odoo,
    odooEvents,
    shipping: { accounts: sendcloudAccounts },
    gym: { accounts: gymAccounts },
    publicBaseUrl: e.PUBLIC_BASE_URL?.replace(/\/+$/, ""),
    // --- DMSid sign-in: needs the secret and a public address to come back to ---
    dmsid:
      e.DMSID_CLIENT_SECRET && e.PUBLIC_BASE_URL
        ? {
            issuer: e.DMSID_ISSUER.replace(/\/+$/, ""),
            clientId: e.DMSID_CLIENT_ID,
            clientSecret: e.DMSID_CLIENT_SECRET,
            redirectUri: `${e.PUBLIC_BASE_URL.replace(/\/+$/, "")}/api/auth/dmsid/callback`,
          }
        : undefined,
    social: { accounts: socialAccounts, defaultPollSeconds: e.SOCIAL_POLL_DEFAULT_SECONDS },
    media: { maxBytes: Math.round(e.MEDIA_MAX_MB * 1024 * 1024) },
    // --- voice ---
    voice: {
      providers: {
        stt: e.VOICE_STT_PROVIDER,
        tts: e.VOICE_TTS_PROVIDER,
        openaiApiKey: e.OPENAI_API_KEY,
        elevenlabsApiKey: e.ELEVENLABS_API_KEY,
        openaiSttModel: e.VOICE_OPENAI_STT_MODEL,
        openaiTtsModel: e.VOICE_OPENAI_TTS_MODEL,
        openaiVoice: e.VOICE_OPENAI_VOICE,
        elevenlabsSttModel: e.VOICE_ELEVENLABS_STT_MODEL,
        elevenlabsTtsModel: e.VOICE_ELEVENLABS_TTS_MODEL,
        elevenlabsVoice: e.VOICE_ELEVENLABS_VOICE,
        /** Set on the Accounts page (Voice settings → ElevenLabs voices). */
        elevenlabsVoices: undefined as ElevenLabsVoiceChoice[] | undefined,
      },
      maxUploadBytes: e.VOICE_MAX_UPLOAD_KB * 1024,
      maxSeconds: e.VOICE_MAX_SECONDS,
      language: e.VOICE_LANGUAGE,
      local: e.VOICE_LOCAL === "off" ? null : { engine: e.VOICE_LOCAL_ENGINE, voice: e.VOICE_LOCAL_VOICE, speed: e.VOICE_LOCAL_SPEED, denoise: e.VOICE_DENOISE === "on", root: join(dataDir, "models", "voice") },
      // On whenever the agents run on Claude Code (env or the Accounts page; checked per turn in app.ts).
      front: e.VOICE_FRONT === "off" ? null : { model: e.VOICE_FRONT_MODEL },
    },
    // --- end voice ---
    // googleAccounts: every connected Google sign-in (the Accounts page adds its own), for Travel's Drive folders.
    pa: {
      calendarAccounts,
      // readDrive: whether the sign-in can read Drive (drive.readonly); null when not known (Railway's accounts).
      googleAccounts: calendarAccounts.map((a) => ({ id: a.id, email: null as string | null, readDrive: null as boolean | null, writeDrive: null as boolean | null, credentials: a.credentials })),
      googlePickerApiKey: e.GOOGLE_PICKER_API_KEY || (undefined as string | undefined),
      /** Google Maps Platform key with the Geocoding API: Travel looks up Eircodes, and what OpenStreetMap can't find, there. */
      googleMapsApiKey: e.GOOGLE_MAPS_API_KEY || (undefined as string | undefined),
    },
    help: {
      docsUrl: e.OPEND_DOCS_URL.replace(/\/+$/, ""),
      app: e.OPEND_HELP_APP,
      embedSecret: e.OPEND_EMBED_SECRET,
      org: e.OPEND_ORG || undefined,
    },
    storage: storageConfig(e), // storage
  };
}

// --- storage ---
function storageConfig(e: z.infer<typeof Env>) {
  const google =
    e.GOOGLE_CLIENT_ID && e.GOOGLE_CLIENT_SECRET && e.GOOGLE_REFRESH_TOKEN
      ? { clientId: e.GOOGLE_CLIENT_ID, clientSecret: e.GOOGLE_CLIENT_SECRET, refreshToken: e.GOOGLE_REFRESH_TOKEN }
      : undefined;
  if (e.STORAGE_BACKEND === "gdrive" && !google) {
    throw new Error("Invalid configuration:\n  STORAGE_BACKEND=gdrive needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REFRESH_TOKEN");
  }
  return {
    backend: e.STORAGE_BACKEND,
    google: e.STORAGE_BACKEND === "gdrive" ? google : undefined,
    cacheBytes: Math.round(e.STORAGE_CACHE_MB * 1024 * 1024),
    driveFolder: e.STORAGE_DRIVE_FOLDER,
    uploadMaxBytes: Math.round(e.STORAGE_UPLOAD_MAX_MB * 1024 * 1024),
    minFreeBytes: Math.round(e.STORAGE_MIN_FREE_MB * 1024 * 1024),
    renderRetentionDays: e.STORAGE_RENDER_RETENTION_DAYS,
    videoProjectRetentionDays: e.VIDEO_PROJECT_RETENTION_DAYS,
  };
}
// --- end storage ---

/** True when croner accepts the pattern (catches e.g. quotes left in from an env file). */
function isCron(pattern: string): boolean {
  try {
    new Cron(pattern, { paused: true }).stop();
    return true;
  } catch {
    return false;
  }
}
