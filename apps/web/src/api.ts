import { isGatewayError, markOffline, markOnline, OfflineError } from "./offline/online";
import { keepsOffline, savedResponse, saveResponse } from "./offline/store";
import type { AgentChoice, AgentProvider, Event, Job, SetupRoleId, OrgConfig, OrgConfigVersion, OrgTree, Proposal, Task, VerticalManifest, WorkerNode, NodeLive, AgentMessage, AgentRun, VoiceResponse } from "@cc/core";
import type { NotificationCategory, NotificationDevice, NotificationPrefs, NotificationPriority, StoredNotification } from "@cc/core";
import type { CardResult } from "@cc/core";
import type { TravelHome } from "@cc/travel/stops";
import type { IntegrationsView, SavePatch, SaveResult } from "./integrations";

/**
 * Connection settings. Normally `token` is null: the server set an HttpOnly session
 * cookie at sign-in, and nothing is stored here. With "Use an admin token instead",
 * the token (and optionally another server's URL) is kept in localStorage as before.
 */
/** A file uploaded from the chat box (POST /api/chat/files). */
/** One provider in the model picker (GET /api/agents/models). */
export interface AgentModelProvider {
  id: AgentProvider;
  label: string;
  connected: boolean;
  /** Its place in the agent route (0 = first), or null when the route doesn't use it. */
  routeIndex: number | null;
  /** id "" = the provider's default model. */
  models: { id: string; label: string }[];
}
export interface AgentModels {
  route: AgentProvider[];
  providers: AgentModelProvider[];
}

export interface ChatFile {
  id: string;
  name: string;
  contentType: string;
  size: number;
}

export interface Connection {
  baseUrl: string;
  token: string | null;
}

/** Same-origin cookie session. */
export const COOKIE_SESSION: Connection = { baseUrl: "", token: null };

const KEY = "cc.connection";

/** The stored admin-token connection, if the user chose that. */
export function loadConnection(): Connection | null {
  try {
    const raw = localStorage.getItem(KEY);
    const conn = raw ? (JSON.parse(raw) as Connection) : null;
    return conn?.token ? conn : null;
  } catch {
    return null;
  }
}

export function saveConnection(conn: Connection | null): void {
  try {
    if (conn) localStorage.setItem(KEY, JSON.stringify(conn));
    else localStorage.removeItem(KEY);
  } catch {
    // Storage unavailable (private mode): the session still works until reload.
  }
}

export interface BrainNote {
  path: string;
  frontmatter: Record<string, unknown>;
  body: string;
  version: number;
  updatedBy: string;
  updatedAt: string;
  /** The whole file as the editor shows it (only from a read). */
  raw?: string;
}

export interface BrainNoteVersion {
  version: number;
  author: string;
  message: string | null;
  deleted: boolean;
  createdAt: string;
}

/** A computer linked from the desktop app (it has its own worker token). */
export interface DesktopDevice {
  id: string;
  name: string;
  userId: string | null;
  /** The worker node it last connected as. */
  nodeId: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

/** The Windows installer the Desktop workflow last built. */
export interface DesktopInstaller {
  version: string;
  filename: string;
  size: number;
  sha256: string;
  commit: string | null;
  uploadedAt: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body: Record<string, unknown> | null = null,
  ) {
    super(message);
  }
}

/** The signed-in user (GET /api/auth/me). */
export type User = {
  id: string;
  email: string;
  name: string;
  role: string;
  createdAt: string;
  lastLoginAt: string | null;
  totpEnabled: boolean;
};

export type Me = { via: "token"; user: null } | { via: "session"; sessionId: string; user: User; recoveryCodesLeft: number };

export type SessionInfo = {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  userAgent: string | null;
  ip: string | null;
  current: boolean;
};

export type TaskDetail = {
  task: Task;
  event: Event | null;
  runs: (AgentRun & { messages: AgentMessage[]; response?: VoiceResponse | null })[];
  proposals: Proposal[];
  /** The hidden handover note agents carry the task on from (server handover.ts); null before the first run. */
  handover?: { text: string; at: string } | null;
};

export type Stats = {
  day: string;
  costTodayUsd: number;
  costTodayByVertical: Record<string, number>;
  budgets: { globalUsd: number | null; verticals: Record<string, number> };
  pendingApprovals: number;
  /** Tasks running or queued to run. */
  activeTasks?: number;
};

export type DigestCounts = { done: number; failed: number; deferred: number; autoActions: number; pendingApprovals: number; jobs: number };

/** One vertical's deterministic daily digest (GET /api/digest). */
export type Digest = {
  vertical: string;
  name: string;
  date: string;
  costUsd: number;
  budgetUsd: number | null;
  counts: DigestCounts;
  headline: string;
  markdown: string;
};

export type DigestDay = {
  date: string;
  timezone: string;
  totals: DigestCounts & { costUsd: number; budgetUsd: number | null };
  digests: Digest[];
};

/** A configured social account as GET /api/social/accounts shows it (never credentials). */
export type SocialAccount = {
  id: string;
  platform: string;
  vertical: string;
  /** Other businesses that may post from it too (cross-posting). */
  alsoVerticals?: string[];
  handle: string | null;
  displayName: string | null;
  inbound: boolean;
  inboundSupported: boolean;
  capabilities: {
    publish: boolean;
    reply: boolean;
    dm: boolean;
    inbound: boolean;
    media: ("image" | "video")[];
    maxTextLength: number;
    requiresMedia?: boolean;
    requiresTitle?: boolean;
    requiresTarget?: boolean;
  } | null;
};

export type MediaRef = { url: string; type: "image" | "video"; alt?: string };

export type PostContent = {
  text: string;
  media?: MediaRef[];
  link?: string;
  title?: string;
  target?: string;
  options?: Record<string, unknown>;
};

export type ScheduledPost = {
  id: string;
  campaignId: string;
  title: string;
  accountId: string;
  platform: string;
  vertical: string;
  content: PostContent;
  publishAt: string;
  status: "scheduled" | "publishing" | "published" | "failed" | "cancelled";
  result: { ok: boolean; id?: string; url?: string | null; error?: string } | null;
  createdAt: string;
  updatedAt: string;
};

/** An approved reply, post or DM of a paced account (Reddit with your own login) waiting for its slot, or how it went. */
export type SocialOutboxEntry = {
  id: string;
  accountId: string;
  vertical: string;
  actionType: "social.post" | "social.reply" | "social.dm";
  payload: { text?: string; userId?: string; target?: { id?: string; subreddit?: string }; content?: PostContent };
  notBefore: string;
  status: "queued" | "sending" | "sent" | "failed" | "cancelled";
  result: { ok: boolean; id?: string; url?: string | null; error?: string } | null;
  createdAt: string;
};

export type SocialEvent = Event & { taskId: string | null; taskStatus: string | null };

// --- travel: the Travel page (GET /api/travel/…) ---
export type TripStatus = "idea" | "planning" | "booked" | "travelling" | "done";
export type TripItemKind = "flight" | "train" | "ferry" | "bus" | "car" | "stay" | "activity" | "food" | "note";
export type Trip = {
  id: string;
  title: string;
  status: TripStatus;
  destination: string | null;
  startDate: string | null;
  endDate: string | null;
  travellers: string[];
  tags: string[];
  notes: string;
  jobsListId: string | null;
};
export type TripSummary = Trip & {
  itemCount: number;
  packed: number;
  toPack: number;
  /** Its located itinerary items (routes thinned), for the trips page's thumbnail maps. */
  mapItems?: TripItem[];
  /** Where home is (Settings, Travel), drawn as a house. */
  home?: TravelHome | null;
};
export type TripItem = {
  id: string;
  tripId: string;
  kind: TripItemKind;
  title: string;
  /** Local wall-clock "YYYY-MM-DDTHH:MM" where it starts, and that place's zone. */
  startLocal: string | null;
  startTz: string | null;
  startsAt: string | null;
  endLocal: string | null;
  endTz: string | null;
  endsAt?: string | null;
  day: string | null;
  place: string | null;
  toPlace: string | null;
  /** On the map once known. Geo: set (pinned), found (looked up), missing (not found), null (being looked up). */
  placeLat: number | null;
  placeLng: number | null;
  placeGeo: "set" | "found" | "missing" | null;
  toLat: number | null;
  toLng: number | null;
  toGeo: "set" | "found" | "missing" | null;
  /** How a car, bus or train journey goes, [lng, lat] points, once worked out (missing: no route found). */
  route: [number, number][] | null;
  routeState: "found" | "missing" | null;
  routeKm: number | null;
  routeMinutes: number | null;
  bookingRef: string | null;
  provider: string | null;
  cost: number | null;
  currency: string | null;
  status: "idea" | "planned" | "booked";
  notes: string;
  createdBy: "dave" | "agent";
};
/** What the item forms send: times as "YYYY-MM-DDTHH:MM" (or a bare date) local to their zone. */
export type TripItemInput = Partial<
  Omit<TripItem, "id" | "tripId" | "startLocal" | "endLocal" | "startsAt" | "endsAt" | "day" | "createdBy" | "placeGeo" | "toGeo" | "route" | "routeState" | "routeKm" | "routeMinutes">
> & {
  start?: string | null;
  end?: string | null;
};
export type PackingItem = { id: string; tripId: string; text: string; section: string; traveller: string | null; qty: number | null; note?: string; packed: boolean; templateId: string | null; position: number };
export type RemoveReason = "this_trip" | "never" | "other";
/** Something taken off a trip's packing list, and why if it was said. */
export type RemovedItem = PackingItem & { removedAt: string; removedBy: string; reason: RemoveReason | null; words: string };
export type TemplateItem = {
  id: string;
  templateId: string;
  text: string;
  section: string;
  perPerson: boolean;
  /** One person's (or the dog's), only packed when they're going. */
  traveller?: string | null;
  perNight: number | null;
  maxQty: number | null;
  tags: string[];
  daysBefore: number | null;
  /** What past trips taught about it, a line each. */
  note?: string;
};
export type ListTemplate = { id: string; name: string; kind: "packing" | "tasks"; items: TemplateItem[] };
export type TemplateItemInput = Partial<Omit<TemplateItem, "id" | "templateId">> & { text?: string };
/** The questionnaire after a trip. */
export type TripReview = {
  tripId: string;
  rating: number | null;
  wentWell: string;
  wentBadly: string;
  forgotToPack: string[];
  notUsed: string[];
  forgotToOrganise: string[];
  pace: "too-busy" | "right" | "too-quiet" | null;
  items: { itemId: string; title: string; kind: TripItemKind; place: string | null; verdict: "again" | "fine" | "skip"; note: string }[];
  nextTime: string;
  updatedAt: string;
};
/** Answers to save: the ones left out stay as they are. */
export type ReviewInput = Partial<Omit<TripReview, "tripId" | "updatedAt" | "items">> & { items?: { itemId: string; verdict: "again" | "fine" | "skip"; note?: string }[] };
export type TripView = {
  trip: Trip;
  nights: number | null;
  items: TripItem[];
  itinerary: { days: { day: string; items: TripItem[]; staying: TripItem | null }[]; undated: TripItem[] };
  packing: PackingItem[];
  /** Taken off the packing list, latest first. */
  packingRemoved?: RemovedItem[];
  jobs: TodoItem[];
  /** on: places are looked up for the map; locating: how many are still being looked up. */
  maps: { on: boolean; locating: number };
  /** Where home is (Settings, Travel): a house on the map, and what "Home" means as a place. */
  home?: TravelHome | null;
  /** The task the trip's own chat is on, null before its first message. */
  chatTaskId?: string | null;
  /** The questionnaire after the trip, null until it's filled in. */
  review?: TripReview | null;
  /** Document checks for the travellers, files kept for the trip, and whether trip folders are set up. */
  documents?: {
    checks: DocumentCheck[];
    files: TripFile[];
    canKeepFiles: boolean;
    /** The trip's Drive folder and its summary Doc (kept up to date from the trip), once made. */
    drive: {
      folder: string | null;
      folderName: string | null;
      /** created: made by the app (follows the trip's name); linked: one Dave chose. */
      how: "created" | "linked" | null;
      /** false: the account can only read the linked folder, so nothing is written there. */
      writable: boolean;
      accountId: string | null;
      summary: string | null;
      syncedAt: string | null;
    } | null;
  };
};
/** Where on Google Drive documents or trip folders go (Travel settings). */
export type DriveLocation = { accountId: string; folderId: string; folderName: string; path: string | null; webViewLink: string | null; how: "picked" | "created" | "linked" };
export type TravelSettingsView = {
  documents: DriveLocation | null;
  trips: DriveLocation | null;
  accounts: { id: string; email: string | null }[];
  /** Google's folder picker, when its API key is set. */
  picker: { apiKey: string; appId: string } | null;
};
export type DocumentKind = "passport" | "licence" | "id-card" | "insurance" | "ghic" | "visa" | "vaccination" | "other";
export type TravelDocument = {
  id: string;
  kind: DocumentKind;
  holder: string;
  label: string;
  numberLast4: string | null;
  issuer: string | null;
  issued: string | null;
  expires: string | null;
  notes: string;
  file: { name: string; mimeType: string; size: number | null; webLink: string | null } | null;
};
export type TripFile = { id: string; kind?: "upload" | "copy" | "note"; tripId: string; itemId: string | null; name: string; mimeType: string; size: number | null; webLink: string | null; createdAt: string };
export type DocumentCheck = { level: "bad" | "warn" | "ok" | "info"; text: string; holder?: string; documentId?: string };
export type TripInput = Partial<Pick<Trip, "title" | "status" | "destination" | "startDate" | "endDate" | "travellers" | "tags" | "notes">>;
// --- end travel ---

/** What GET /api/link-preview says about a web address (the server's link-preview.ts). */
export interface LinkPreview {
  url: string;
  host: string;
  title: string | null;
  description: string | null;
  siteName: string | null;
}

// --- pa: the Today page (GET /api/pa/today etc.) ---
export type CalendarEvent = {
  accountId: string;
  calendarId: string;
  calendarName: string;
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location: string | null;
  busy: boolean;
  response: string | null;
  url: string | null;
};

export type Reminder = {
  id: string;
  text: string;
  dueAt: string;
  recurrence: string | null;
  vertical: string;
  createdBy: "dave" | "agent";
  status: "pending" | "sent" | "done" | "cancelled";
  snoozedUntil: string | null;
  /** A number to call when it fires (the Call button), or null. */
  phone: string | null;
  /** A reminder is a to-do with a time: its section ("Accounting / VAT"), or null at the top of the list. */
  listId: string | null;
  listName: string | null;
};

/** A Google contact (GET /api/pa/contacts?q=). */
export type Contact = {
  accountId: string;
  id: string;
  name: string;
  phones: { value: string; type: string | null }[];
  emails: { value: string; type: string | null }[];
  company: string | null;
  notes: string | null;
};

export type TodoItem = {
  id: string;
  vertical: string;
  /** Its section, or null at the top of the business's list. */
  listId: string | null;
  listName: string | null;
  text: string;
  done: boolean;
  dueDate: string | null;
  position: number;
  /** Who added it, and the agent task that did (for a link to it). */
  createdBy: "dave" | "agent";
  taskId: string | null;
  /** Set when the to-do has a time (it then also alerts). */
  reminder: Reminder | null;
};
/** A section of a business's list; sections nest. */
export type TodoList = { id: string; vertical: string; name: string; parentId: string | null; path: string; position: number; openCount: number; doneCount: number };
export type TodoSection = TodoList & { items: TodoItem[]; sections: TodoSection[] };
/** One business's list: to-dos at the top, then its sections. */
export type BusinessList = { vertical: string; items: TodoItem[]; sections: TodoSection[] };

export type TodayView = {
  day: string;
  timeZone: string;
  calendarConfigured: boolean;
  events: CalendarEvent[];
  calendarErrors: string[];
  /** Open to-dos overdue or due that day, or whose reminder is due by its end: reminders by time, then by due date. */
  focus: TodoItem[];
  upcoming: Reminder[];
  lists: BusinessList[];
};
// --- end pa ---

export type Campaign = { title: string; posts: { accountId: string; content: PostContent }[]; publishAt?: string };

// --- voice (Drive mode) ---
export type VoiceConfig = {
  /** `streaming`: live transcription over /ws/voice (self-hosted on the server). */
  stt: { provider: string; model: string; streaming?: boolean } | null;
  tts: { provider: string; model: string; voice: string } | null;
  maxUploadBytes: number;
  maxSeconds: number;
  language: string;
  calendar: boolean;
};

// --- learning (career coach): lessons in the brain, the scoreboard (server src/learning.ts) ---
export type LearningTrack = { id: string; name: string; description: string };
export type Lesson = {
  path: string;
  title: string;
  track: string;
  topic: string;
  summary: string;
  /** "skipped": Dave didn't want it (off To do, Converse and the recorder). "preparing": still being checked. */
  status: "ready" | "done" | "skipped" | "preparing";
  /** The skill-tree skill it teaches, if it says. */
  skill?: string;
  /** What the release checks couldn't settle before it went out. */
  openIssues?: string[];
  created: string;
  completedAt: string | null;
  completedMode: "read" | "listen" | null;
  minutesSpent: number | null;
  rating: number | null;
  words: number;
  listenMinutes: number;
  readMinutes: number;
  /** The narrated recording, once the server has made it. */
  audio: LessonAudio | null;
  /** Where Dave got to, listening and reading, once started. */
  progress?: LessonProgress | null;
  /** How far through it is, 0-100 (100 once done). */
  percent?: number;
};
/** Where Dave got to in a lesson: the recording's position and the part (paragraph) he read to. */
export type LessonProgress = { audioSeconds: number | null; audioAt: string | null; readPart: number | null; readTotal?: number | null; readAt: string | null };
export type LessonAudio = {
  id: string;
  url: string;
  voice: string;
  seconds: number;
  chapters: { title: string; at: number }[];
  /** Where each spoken part starts (seconds); absent on recordings made before they were kept. */
  marks?: number[];
  recorded: string;
  checked: number;
  flagged: { text: string; missing: string[]; heard: string }[];
};
/** The narrator and what the recorder is doing (server learning-audio.ts). */
export type Narration = {
  narrator: string;
  available: boolean;
  reason: string | null;
  current: { path: string; done: number; total: number } | null;
  queued: string[];
  lastError: { path: string; error: string } | null;
};
export type LearningSuggestion = { track: string; title: string; why: string };
export type LearningStats = {
  completed: number;
  minutes: number;
  ready: number;
  read: number;
  listened: number;
  streak: number;
  bestStreak: number;
  doneToday: boolean;
  thisWeek: number;
  byTrack: { track: string; name: string; completed: number; minutes: number }[];
  weeks: { start: string; completed: number; minutes: number }[];
  averageRating: number | null;
  badges: { id: string; label: string; earned: boolean; detail: string }[];
};
/** A draft lesson going through the release checks (server learning-release.ts). */
export type PreparingLesson = { path: string; title: string; track: string; created: string; stage: "review" | "revising" | "recording" | "proofing" | "released"; label: string; round: number };
export type SkillStatus = "done" | "taught" | "open" | "locked";
export type SkillView = {
  id: string;
  title: string;
  why: string;
  needs: string[];
  status: SkillStatus;
  lessons: { path: string; title: string; status: string }[];
  /** For a locked skill, the titles of what it still waits on. */
  waitsOn: string[];
};
/** Each track from foundations to expert (server learning-skills.ts). */
export type SkillTreeView = {
  path: string;
  tracks: { track: string; name: string; done: number; taught: number; total: number; levels: { name: string; skills: SkillView[] }[] }[];
};
export type LearningView = {
  tracks: LearningTrack[];
  today: string;
  todays: Lesson | null;
  lessons: Lesson[];
  /** Drafts not released yet, and where they've got to. */
  preparing?: PreparingLesson[];
  skillTree?: SkillTreeView | null;
  suggestions: { requested: LearningSuggestion[]; fromWork: LearningSuggestion[]; upNext: LearningSuggestion[]; backlog: number };
  stats: LearningStats;
  topicsPath: string;
  narration: Narration | null;
};
// --- end learning ---

/** A self-hosted voice (GET /api/voice/voices). */
export type VoiceOption = {
  id: string;
  label: string;
  description: string;
  /** "elevenlabs": one of the ElevenLabs voices listed on the Accounts page (no download). */
  tier: "fast" | "natural" | "elevenlabs";
  sizeMb: number;
  status: "missing" | "installing" | "ready" | "failed";
  error: string | null;
  isDefault: boolean;
};
export type VoiceList = { default: string | null; voices: VoiceOption[] };

/** One line of POST /api/voice/turn's stream. */
export type VoiceTurnEvent =
  | { delta: string }
  /** `continued`: Dave's words went to the task that gave the last answer, which resumes. */
  | { done: true; text: string; handoff: { taskId: string | null; continued?: boolean } | null }
  | { error: string };

export type VoiceTurnRequest = {
  text: string;
  vertical?: string;
  role?: string;
  talkingTo?: string;
  lastSpoken?: string | null;
  /** The task whose answer Dave last heard, and that answer: a follow-up on it continues that task. */
  lastTaskId?: string | null;
  lastAnswer?: string | null;
};

export type VoiceBriefing = { text: string; approvals: { count: number }; cost: { todayUsd: number } };

export type NextApproval = {
  /** A batch is one approval: its first item, with `batchId` and `batchSize`. */
  proposal: (Pick<Proposal, "id" | "vertical" | "actionType" | "summary" | "createdAt"> & { batchId?: string; batchSize?: number }) | null;
  position: number;
  remaining: number;
  text: string;
};
// --- end voice ---

/**
 * `onUnauthorized` runs when the server answers 401 to a signed-in call (session
 * expired or revoked elsewhere), so the app can go back to the sign-in screen.
 */
export { OfflineError } from "./offline/online";

export function createApi(conn: Connection, onUnauthorized?: () => void) {
  const base = conn.baseUrl.replace(/\/$/, "");
  /** Auth for raw (non-JSON) requests: the session cookie plus CSRF header, or the admin token. */
  const authed = (headers: Record<string, string>): RequestInit => ({
    credentials: "include",
    headers: { ...(conn.token ? { authorization: `Bearer ${conn.token}` } : {}), "x-cc-request": "1", ...headers },
  });
  const failed = async (res: Response) => {
    const body = await res.json().catch(() => null);
    if (res.status === 401) onUnauthorized?.();
    return new ApiError(res.status, body?.error ?? res.statusText, body);
  };
  /**
   * A JSON call. Reads are kept on the device (offline/store.ts); when the server can't be reached
   * (no connection, or a 502/503/504 while Railway deploys) a read answers with the kept copy and
   * the app goes offline (offline/online.ts). A change tried then fails with OfflineError.
   */
  const call = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
    const read = !init.method || init.method === "GET";
    const keep = read && keepsOffline(path);
    const fallback = async (): Promise<{ data: T } | null> => {
      const saved = keep ? await savedResponse<T>(path) : null;
      markOffline(saved?.at);
      return saved ? { data: saved.data } : null;
    };
    let res: Response;
    try {
      res = await fetch(`${base}/api${path}`, {
        ...init,
        // The session cookie rides along; X-CC-Request is the server's CSRF check for cookie requests.
        credentials: "include",
        headers: {
          ...(conn.token ? { authorization: `Bearer ${conn.token}` } : {}),
          "content-type": "application/json",
          "x-cc-request": "1",
          ...init.headers,
        },
      });
    } catch (err) {
      const kept = await fallback();
      if (kept) return kept.data;
      throw new OfflineError(read ? "read" : "change");
    }
    if (isGatewayError(res.status)) {
      const kept = await fallback();
      if (kept) return kept.data;
      throw new OfflineError(read ? "read" : "change");
    }
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      if (res.status === 401 && !path.startsWith("/auth/login") && !path.startsWith("/auth/setup") && !path.startsWith("/auth/dmsid")) onUnauthorized?.();
      throw new ApiError(res.status, body?.error ?? res.statusText, body);
    }
    markOnline();
    if (keep) void saveResponse(path, body);
    return body as T;
  };
  const post = <T>(path: string, json?: unknown, headers?: Record<string, string>) =>
    call<T>(path, { method: "POST", body: json === undefined ? undefined : JSON.stringify(json), headers });

  return {
    wsUrl: `${base.replace(/^http/, "ws") || `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`}/ws`,
    token: conn.token,
    verticals: () => call<VerticalManifest[]>("/verticals"),
    /** `role` (an org role id, with its `vertical`) sends it to that role rather than whichever fits. */
    /** `files`: ids from `uploadChatFile`, handed to the agent with the message. */
    /** `agent`: the model picker's provider and model, tried first. */
    chat: (text: string, vertical?: string, options: { voice?: boolean; role?: string; files?: string[]; agent?: AgentChoice } = {}) =>
      post<{ event: Event; task: Task }>("/chat", {
        text,
        vertical,
        ...(options.role ? { role: options.role } : {}),
        ...(options.voice ? { voice: true } : {}),
        ...(options.files?.length ? { files: options.files } : {}),
        ...(options.agent ? { agent: options.agent } : {}),
      }),
    agentModels: () => call<AgentModels>("/agents/models"),
    /** A file pasted, dropped or attached in the chat box, uploaded ahead of the message that sends it. */
    uploadChatFile: async (file: File, signal?: AbortSignal) => {
      const res = await fetch(`${base}/api/chat/files?name=${encodeURIComponent(file.name || "pasted file")}`, {
        method: "POST",
        ...authed({ "content-type": file.type || "application/octet-stream" }),
        body: file,
        signal,
      });
      if (!res.ok) throw await failed(res);
      return (await res.json()) as ChatFile;
    },
    tasks: (status?: string, filter: { vertical?: string; role?: string; /** "1": the Activity feed (no mail filtering, no dropped duplicates). */ feed?: string } = {}) => {
      const q = new URLSearchParams(Object.entries({ status, ...filter }).filter(([, v]) => v) as [string, string][]).toString();
      return call<Task[]>(`/tasks${q ? `?${q}` : ""}`);
    },
    /** Live records for the references in an agent's ```card block (docs/CARDS.md). */
    cards: (refs: string[]) => call<{ cards: CardResult[] }>(`/cards?refs=${encodeURIComponent(refs.join(","))}`).then((r) => r.cards),
    org: () => call<OrgTree>("/org"),
    // Org editing: `unit` is a vertical id or "chief-of-staff"; each call returns the whole config again.
    orgConfig: () => call<OrgConfig>("/org/config"),
    orgSave: (unit: string, data: unknown, expectedVersion: number) =>
      call<OrgConfig>(`/org/config/${encodeURIComponent(unit)}`, { method: "PUT", body: JSON.stringify({ data, expectedVersion }) }),
    orgReset: (unit: string, expectedVersion: number) =>
      call<OrgConfig>(`/org/config/${encodeURIComponent(unit)}?expectedVersion=${expectedVersion}`, { method: "DELETE" }),
    orgHistory: (unit: string) => call<OrgConfigVersion[]>(`/org/config/${encodeURIComponent(unit)}/history`),
    orgRestore: (unit: string, version: number) => post<OrgConfig>(`/org/config/${encodeURIComponent(unit)}/restore`, { version }),
    task: (id: string) => call<TaskDetail>(`/tasks/${id}`),
    retry: (id: string) => post<Task>(`/tasks/${id}/retry`),
    /** Stops a task's run (or takes it off the queue), with the open work it handed off. */
    stopTask: (id: string) => post<{ stopped: Task[] }>(`/tasks/${encodeURIComponent(id)}/stop`),
    /** Stops every running, queued or deferred task. */
    stopAll: () => post<{ stopped: Task[] }>("/tasks/stop-all"),
    digest: (options: { vertical?: string; date?: string } = {}) =>
      call<DigestDay>(`/digest?${new URLSearchParams(Object.entries(options).filter(([, v]) => v) as [string, string][])}`),
    proposals: (status?: string) => call<Proposal[]>(`/proposals${status ? `?status=${status}` : ""}`),
    /** A task's proposals plus those of every task it handed off (the chat shows them inline). */
    chainProposals: (taskId: string) => call<{ taskIds: string[]; proposals: Proposal[] }>(`/tasks/${encodeURIComponent(taskId)}/chain-proposals`),
    approve: (id: string) => post<Proposal>(`/proposals/${id}/approve`),
    reject: (id: string) => post<Proposal>(`/proposals/${id}/reject`),
    /** Runs an action that failed once more, unchanged. */
    retryProposal: (id: string) => post<Proposal>(`/proposals/${id}/retry`),
    /** Every item of a batch still pending, approved (or rejected) in one go. */
    approveBatch: (batchId: string) => post<Proposal[]>(`/batches/${encodeURIComponent(batchId)}/approve`),
    rejectBatch: (batchId: string) => post<Proposal[]>(`/batches/${encodeURIComponent(batchId)}/reject`),
    /** Change what a pending proposal will do before approving it. */
    editProposal: (id: string, payload: Record<string, unknown>) =>
      call<Proposal>(`/proposals/${id}`, { method: "PATCH", body: JSON.stringify({ payload }) }),
    /** Reject it and send the feedback to the agent, which proposes a revised version. */
    reviseProposal: (id: string, feedback: string) => post<{ proposal: Proposal; task: Task }>(`/proposals/${id}/revise`, { feedback }),
    nodes: () => call<WorkerNode[]>("/nodes"),
    /** Computers running a job now, with their live resources. */
    liveNodes: () => call<NodeLive[]>("/nodes/live"),
    /** One click on the Devices page: install what a role is missing on that computer (a setup.install job). */
    installRole: (nodeId: string, role: SetupRoleId) => post<Job>(`/nodes/${encodeURIComponent(nodeId)}/setup`, { role }),
    /** Update now: that computer's desktop app installs its newest build (after any running job). */
    updateApp: (nodeId: string) => post<{ requested: true }>(`/nodes/${encodeURIComponent(nodeId)}/update`),
    /** Sign in to Reddit on this PC: opens its Reddit window at the login page (a social.reddit.browser login job). */
    redditLogin: (nodeId: string) => post<Job>(`/nodes/${encodeURIComponent(nodeId)}/reddit-login`),
    // --- desktop app: linking computers by signing in, and the installer download ---
    desktopDevices: () => call<DesktopDevice[]>("/desktop/devices"),
    unlinkDesktop: (id: string) => call<{ revoked: true }>(`/desktop/devices/${id}`, { method: "DELETE" }),
    /** Usage by folder, the server volume and the newest files (Storage page). */
    storage: (o: { folder?: string; vertical?: string } = {}) =>
      call<StorageOverview>(`/storage?limit=500${o.folder ? `&folder=${encodeURIComponent(o.folder)}` : ""}${o.vertical ? `&vertical=${encodeURIComponent(o.vertical)}` : ""}`),
    /** Moves a file to another vertical ("shared" for none); on Drive it moves folder too. */
    moveStoredFile: (id: string, vertical: string) =>
      call<StoredFile>(`/storage/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ vertical: vertical === "shared" ? null : vertical }) }),
    deleteStoredFile: (id: string) => call<{ ok: true }>(`/storage/${encodeURIComponent(id)}`, { method: "DELETE" }),
    desktopLink: (code: string) => call<{ code: string; name: string; createdAt: string; approved: boolean }>(`/desktop/link/${encodeURIComponent(code)}`),
    /** `autoKey`: the key the desktop app put in the page it opened, to approve without the button. */
    approveDesktopLink: (code: string, autoKey?: string) => post<DesktopDevice>(`/desktop/link/${encodeURIComponent(code)}/approve`, autoKey ? { autoKey } : undefined),
    desktopInstaller: () => call<{ installer: DesktopInstaller | null }>("/desktop/installer"),
    /** A plain link: the session cookie authenticates the GET, so the browser downloads it itself. */
    desktopDownloadUrl: `${base}/api/desktop/download`,
    /** For an admin-token connection, which a plain link can't authenticate: fetches the installer. */
    desktopDownload: async () => {
      const res = await fetch(`${base}/api/desktop/download`, authed({}));
      if (!res.ok) throw await failed(res);
      return res.blob();
    },
    jobs: () => call<Job[]>("/jobs"),
    cancelJob: (id: string) => post<Job>(`/jobs/${id}/cancel`),
    brainSearch: (q: string) => call<{ path: string; title: string; snippet: string }[]>(`/brain/search?q=${encodeURIComponent(q)}`),
    brainList: (folder = "") => call<string[]>(`/brain/list?folder=${encodeURIComponent(folder)}`),
    brainNote: (path: string) => call<BrainNote>(`/brain/note?path=${encodeURIComponent(path)}`),
    /** `expectedVersion` is the version the editor opened (0 for a new note); a newer one gives a 409. */
    brainSave: (path: string, raw: string, expectedVersion: number) =>
      call<BrainNote>("/brain/note", { method: "PUT", body: JSON.stringify({ path, raw, expectedVersion }) }),
    brainDelete: (path: string, expectedVersion: number) =>
      call<{ deleted: true }>(`/brain/note?path=${encodeURIComponent(path)}&expectedVersion=${expectedVersion}`, { method: "DELETE" }),
    brainHistory: (path: string) => call<BrainNoteVersion[]>(`/brain/history?path=${encodeURIComponent(path)}`),
    brainVersion: (path: string, version: number) =>
      call<{ path: string; frontmatter: Record<string, unknown>; body: string }>(`/brain/version?path=${encodeURIComponent(path)}&version=${version}`),
    brainRestore: (path: string, version: number) => post<BrainNote>("/brain/restore", { path, version }),
    stats: () => call<Stats>("/stats"),
    pushKey: () => call<{ publicKey: string | null }>("/push/key"),
    pushSubscribe: (sub: PushSubscriptionJSON) => post("/push/subscribe", sub),
    socialAccounts: () => call<SocialAccount[]>("/social/accounts"),
    socialEvents: () => call<SocialEvent[]>("/social/events"),
    socialScheduled: () => call<ScheduledPost[]>("/social/scheduled"),
    cancelScheduled: (id: string) => post<ScheduledPost>(`/social/scheduled/${id}/cancel`),
    socialOutbox: () => call<SocialOutboxEntry[]>("/social/outbox"),
    cancelOutbox: (id: string) => post<SocialOutboxEntry>(`/social/outbox/${id}/cancel`),
    compose: (campaign: Campaign) => post<Proposal>("/social/compose", campaign),
    // --- travel ---
    trips: (done = false) => call<TripSummary[]>(`/travel/trips${done ? "?done=1" : ""}`),
    trip: (id: string) => call<TripView>(`/travel/trips/${id}`),
    /** A message in the trip's own chat: starts it, or carries it on (409 while the agent is still answering). */
    tripChat: (id: string, text: string, files?: string[]) => post<{ task: Task }>(`/travel/trips/${id}/chat`, { text, ...(files?.length ? { files } : {}) }),
    /** Trips that ended in the last month and have no review yet. */
    tripsToReview: () => call<Trip[]>("/travel/reviews/due"),
    saveTripReview: (id: string, answers: ReviewInput) => call<TripReview>(`/travel/trips/${id}/review`, { method: "PATCH", body: JSON.stringify(answers) }),
    createTrip: (t: TripInput & { title: string }) => post<Trip>("/travel/trips", t),
    updateTrip: (id: string, t: TripInput) => call<Trip>(`/travel/trips/${id}`, { method: "PATCH", body: JSON.stringify(t) }),
    /** Its jobs on the to-do list go too, unless keepJobs. */
    deleteTrip: (id: string, keepJobs = false) => call(`/travel/trips/${id}${keepJobs ? "?keepJobs=1" : ""}`, { method: "DELETE" }),
    addTripItem: (tripId: string, item: TripItemInput & { kind: TripItemKind; title: string }) => post<TripItem[]>(`/travel/trips/${tripId}/items`, item),
    updateTripItem: (id: string, item: TripItemInput) => call<TripItem>(`/travel/items/${id}`, { method: "PATCH", body: JSON.stringify(item) }),
    deleteTripItem: (id: string) => call(`/travel/items/${id}`, { method: "DELETE" }),
    /** Looks the places that weren't found up again. */
    locateTrip: (tripId: string) => post<{ retried: number }>(`/travel/trips/${tripId}/locate`),
    /** The trip's located places as a GPX or KML file. */
    tripExport: async (tripId: string, format: "gpx" | "kml") => {
      const res = await fetch(`${base}/api/travel/trips/${tripId}/export/${format}`, authed({}));
      if (!res.ok) throw await failed(res);
      return res.blob();
    },
    addPacking: (tripId: string, item: { text: string; section?: string; traveller?: string | null; qty?: number | null }) => post<PackingItem[]>(`/travel/trips/${tripId}/packing`, item),
    updatePacking: (id: string, change: { packed?: boolean; text?: string; section?: string; qty?: number | null }) =>
      call<PackingItem>(`/travel/packing/${id}`, { method: "PATCH", body: JSON.stringify(change) }),
    deletePacking: (id: string) => call<RemovedItem>(`/travel/packing/${id}`, { method: "DELETE" }),
    /** Why it was taken off. rules: the brain note of packing rules it went into, null when it's only for this trip. */
    explainPackingRemoval: (id: string, reason: RemoveReason, words?: string) => post<{ item: RemovedItem; rules: string | null }>(`/travel/packing/${id}/removed`, { reason, words }),
    /** Too many of it: back on the list with a lower number. */
    fewerPacking: (id: string, qty: number) => post<{ item: PackingItem; rules: string | null }>(`/travel/packing/${id}/fewer`, { qty }),
    restorePacking: (id: string) => post<PackingItem>(`/travel/packing/${id}/restore`),
    resetPacking: (tripId: string) => post<{ changed: number }>(`/travel/trips/${tripId}/packing/reset`),
    packingToTemplate: (id: string, templateId: string) => post<{ added: TemplateItem[] }>(`/travel/packing/${id}/to-template`, { templateId }),
    applyTemplates: (tripId: string, templates: string[]) => post<{ packing: PackingItem[]; jobs: TodoItem[]; applied: string[] }>(`/travel/trips/${tripId}/apply`, { templates }),
    addTripJob: (tripId: string, text: string, due?: string | null) => post<TodoItem[]>(`/travel/trips/${tripId}/jobs`, { text, due: due || null }),
    // Travel settings, documents and trip files (Google Drive).
    travelSettings: () => call<TravelSettingsView>("/travel/settings"),
    setTravelLocation: (which: "documents" | "trips", to: { accountId: string; folderId?: string; link?: string; path?: string }) =>
      call<DriveLocation>(`/travel/settings/${which}`, { method: "PUT", body: JSON.stringify(to) }),
    clearTravelLocation: (which: "documents" | "trips") => call(`/travel/settings/${which}`, { method: "DELETE" }),
    pickerToken: (accountId: string) => post<{ accessToken: string; expiresAt: number; apiKey: string; appId: string }>("/travel/settings/picker-token", { accountId }),
    travelHome: () => call<{ home: TravelHome | null }>("/travel/home"),
    setTravelHome: (place: string) => call<{ home: TravelHome }>("/travel/home", { method: "PUT", body: JSON.stringify({ place }) }),
    clearTravelHome: () => call("/travel/home", { method: "DELETE" }),
    travelDocuments: () => call<TravelDocument[]>("/travel/documents"),
    /** Fields and an optional file (a scan or photo), as a multipart form. */
    saveTravelDocument: async (id: string | null, form: FormData) => {
      const res = await fetch(`${base}/api/travel/documents${id ? `/${id}` : ""}`, { ...authed({}), method: id ? "PATCH" : "POST", body: form });
      if (!res.ok) throw await failed(res);
      return (await res.json()) as TravelDocument;
    },
    deleteTravelDocument: (id: string, keepFile = false) => call(`/travel/documents/${id}${keepFile ? "?keepFile=1" : ""}`, { method: "DELETE" }),
    uploadTripFile: async (tripId: string, file: File) => {
      const form = new FormData();
      form.set("file", file);
      const res = await fetch(`${base}/api/travel/trips/${tripId}/files`, { ...authed({}), method: "POST", body: form });
      if (!res.ok) throw await failed(res);
      return (await res.json()) as TripFile;
    },
    deleteTripFile: (id: string, keepFile = false) => call(`/travel/files/${id}${keepFile ? "?keepFile=1" : ""}`, { method: "DELETE" }),
    tripFolder: (tripId: string) => post<{ link: string | null }>(`/travel/trips/${tripId}/folder`),
    /** Uses a Drive folder Dave already has for the trip (its link); any account that can see it, or the one given. */
    linkTripFolder: (tripId: string, link: string, accountId?: string | null) =>
      call<{ name: string; link: string | null; writable: boolean; accountId: string }>(`/travel/trips/${tripId}/folder`, { method: "PUT", body: JSON.stringify({ link, accountId: accountId || undefined }) }),
    unlinkTripFolder: (tripId: string) => call(`/travel/trips/${tripId}/folder`, { method: "DELETE" }),
    /** A plain link to a document or trip file: the session cookie authenticates it (not an admin-token connection). */
    travelFileUrl: (path: string) => (conn.token ? null : `${base}/api${path}`),
    /** A document's or trip file's bytes, read through the server from Drive. */
    travelFile: async (path: `/travel/documents/${string}/file` | `/travel/files/${string}/file`) => {
      const res = await fetch(`${base}/api${path}`, authed({}));
      if (!res.ok) throw await failed(res);
      return res.blob();
    },
    templates: () => call<ListTemplate[]>("/travel/templates"),
    createTemplate: (name: string, kind: "packing" | "tasks") => post<ListTemplate>("/travel/templates", { name, kind }),
    renameTemplate: (id: string, name: string) => call<ListTemplate>(`/travel/templates/${id}`, { method: "PATCH", body: JSON.stringify({ name }) }),
    deleteTemplate: (id: string) => call(`/travel/templates/${id}`, { method: "DELETE" }),
    addTemplateItem: (templateId: string, item: TemplateItemInput & { text: string }) => post<TemplateItem[]>(`/travel/templates/${templateId}/items`, item),
    updateTemplateItem: (id: string, item: TemplateItemInput) => call<TemplateItem>(`/travel/template-items/${id}`, { method: "PATCH", body: JSON.stringify(item) }),
    deleteTemplateItem: (id: string) => call(`/travel/template-items/${id}`, { method: "DELETE" }),
    // --- end travel ---
    // --- pa ---
    today: (day?: string) => call<TodayView>(`/pa/today${day ? `?day=${day}` : ""}`),
    /** A linked page's title, for the link cards on to-dos. */
    linkPreview: (url: string) => call<LinkPreview>(`/link-preview?url=${encodeURIComponent(url)}`),
    // --- learning ---
    learning: () => call<LearningView>("/learning"),
    lesson: (path: string) => call<{ lesson: Lesson; body: string }>(`/learning/lesson?path=${encodeURIComponent(path)}`),
    completeLesson: (path: string, mode: "read" | "listen", extra: { minutes?: number; rating?: number } = {}) => post<{ ok: true }>("/learning/complete", { path, mode, ...extra }),
    reopenLesson: (path: string) => post<{ ok: true }>("/learning/reopen", { path }),
    skipLesson: (path: string) => post<{ ok: true }>("/learning/skip", { path }),
    /** Skips a suggested topic, so it's never written. */
    skipTopic: (title: string, track?: string) => post<{ ok: true }>("/learning/skip-topic", { title, ...(track ? { track } : {}) }),
    narration: () => call<Narration | null>("/learning/narration"),
    pronunciation: () => call<{ entries: [string, string][] }>("/learning/pronunciation"),
    progress: (path: string) => call<LessonProgress>(`/learning/progress?path=${encodeURIComponent(path)}`),
    /** `keepalive`: still sent if the page is closing. */
    /** A lesson is playing (or stopped) here: the server keeps notifications quiet while one plays. */
    setListening: (playing: boolean) => call<{ playing: boolean }>("/learning/listening", { method: "PUT", body: JSON.stringify({ playing }), keepalive: !playing }),
    saveProgress: (path: string, place: { audioSeconds?: number; readPart?: number; readTotal?: number }, opts: { keepalive?: boolean } = {}) =>
      call<LessonProgress>("/learning/progress", { method: "PUT", body: JSON.stringify({ path, ...place }), keepalive: opts.keepalive }),
    setNarrator: (voice: string) => call<Narration>("/learning/narrator", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ voice }) }),
    recordLesson: (path: string) => post<Narration>("/learning/record", { path }),
    /** A recording this device made (learning/device-narrator.ts): the server keeps it as MP3, for every device. */
    uploadLessonAudio: async (take: { path: string; voice: string; format: "pcm" | "file"; chapters: LessonAudio["chapters"]; marks: number[]; audio: Blob }, signal?: AbortSignal) => {
      const form = new FormData();
      form.set("path", take.path);
      form.set("voice", take.voice);
      form.set("format", take.format);
      form.set("chapters", JSON.stringify(take.chapters));
      form.set("marks", JSON.stringify(take.marks));
      form.set("audio", take.audio, take.format === "pcm" ? "lesson.pcm" : "lesson.ogg");
      // No content-type: the browser sets the multipart boundary itself.
      const res = await fetch(`${base}/api/learning/audio`, { ...authed({}), method: "PUT", body: form, signal });
      if (!res.ok) throw await failed(res);
      return ((await res.json()) as { audio: LessonAudio }).audio;
    },
    requestLesson: (topic: string, track?: string, skill?: string) => post<{ taskId: string | null }>("/learning/request", { topic, ...(track ? { track } : {}), ...(skill ? { skill } : {}) }),
    /** Asks the coach for a fresh set of topics to pick from. */
    suggestTopics: () => post<{ taskId: string | null }>("/learning/suggest", {}),
    // --- end learning ---
    /** `due` is local Europe/London `YYYY-MM-DDTHH:MM`; `recurrence` is e.g. "weekdays", "weekly:mon,thu", "monthly:15" or "none". */
    getReminder: (id: string) => call<Reminder>(`/pa/reminders/${id}`),
    addReminder: (r: { text: string; due: string; recurrence?: string | null; phone?: string | null; vertical?: string; listId?: string | null }) =>
      post<Reminder>("/pa/reminders", r),
    /** Also sets a reminder on a to-do that has none (then `due` is required). */
    updateReminder: (id: string, change: { text?: string; due?: string; recurrence?: string | null; phone?: string | null }) =>
      call<Reminder>(`/pa/reminders/${id}`, { method: "PATCH", body: JSON.stringify(change) }),
    /** Takes the time off; the to-do stays on its list. */
    cancelReminder: (id: string) => call<Reminder>(`/pa/reminders/${id}`, { method: "DELETE" }),
    completeReminder: (id: string) => post<Reminder>(`/pa/reminders/${id}/complete`),
    snoozeReminder: (id: string, minutes: number) => post<Reminder>(`/pa/reminders/${id}/snooze`, { minutes }),
    searchContacts: (q: string) => call<{ configured: boolean; contacts: Contact[]; errors: string[] }>(`/pa/contacts?q=${encodeURIComponent(q)}`),
    /** A section of `vertical`'s list, under `parentId` (null: top level). */
    createList: (name: string, vertical: string, parentId: string | null = null) => post<TodoList>("/pa/lists", { name, vertical, parentId }),
    renameList: (id: string, name: string) => call<TodoList>(`/pa/lists/${id}`, { method: "PATCH", body: JSON.stringify({ name }) }),
    deleteList: (id: string) => call(`/pa/lists/${id}`, { method: "DELETE" }),
    /** A to-do in section `listId`, or at the top of `vertical`'s list when `listId` is null. */
    addItem: (where: { listId: string | null; vertical: string }, text: string) =>
      where.listId ? post<TodoItem[]>(`/pa/lists/${where.listId}/items`, { text }) : post<TodoItem[]>("/pa/items", { text, vertical: where.vertical }),
    /** A to-do to a place: section `listId` (null: the top of `vertical`'s list), at `index` among the open to-dos there (default: the end). */
    moveItem: (id: string, to: { listId: string | null; vertical: string; index?: number }) => post<TodoItem>(`/pa/items/${id}/move`, to),
    /** A section under `parentId` (null: the top level) of its business, at `index` among its siblings. */
    moveSection: (id: string, to: { parentId: string | null; index?: number }) => post<TodoList>(`/pa/lists/${id}/move`, to),
    /** A to-do's words and/or due date (YYYY-MM-DD, null to clear). */
    updateItem: (id: string, change: { text?: string; due?: string | null }) => call<TodoItem>(`/pa/items/${id}`, { method: "PATCH", body: JSON.stringify(change) }),
    setItemDone: (id: string, done: boolean) => call<TodoItem>(`/pa/items/${id}`, { method: "PATCH", body: JSON.stringify({ done }) }),
    deleteItem: (id: string) => call(`/pa/items/${id}`, { method: "DELETE" }),
    // --- end pa ---
    // --- voice (Drive mode) ---
    voiceConfig: () => call<VoiceConfig>("/voice/config"),
    voiceBriefing: () => call<VoiceBriefing>("/voice/briefing"),
    nextApproval: (skip: string[] = []) => call<NextApproval>(`/voice/approvals/next${skip.length ? `?skip=${skip.join(",")}` : ""}`),
    replyToTask: (id: string, text: string, voice = true, files?: string[], agent?: AgentChoice) =>
      post<Task>(`/tasks/${id}/reply`, { text, voice, ...(files?.length ? { files } : {}), ...(agent ? { agent } : {}) }),
    transcribe: async (audio: Blob, seconds: number, language?: string) => {
      const query = new URLSearchParams({ seconds: seconds.toFixed(1), ...(language ? { language } : {}) });
      const res = await fetch(`${base}/api/voice/transcribe?${query}`, {
        method: "POST",
        ...authed({ "content-type": audio.type || "audio/webm" }),
        body: audio,
      });
      if (!res.ok) throw await failed(res);
      return (await res.json()) as { text: string };
    },
    /** Live transcription socket (self-hosted on the server). */
    voiceListenUrl: `${base.replace(/^http/, "ws") || `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}`}/ws/voice`,
    voiceWarm: (front = false) => post<{ ok: boolean; front: boolean }>("/voice/warm", { front }),
    /** Drive mode's fast voice front: yields its streamed reply, then whether it handed on to an agent. */
    voiceTurn: async function* (request: VoiceTurnRequest, signal?: AbortSignal): AsyncGenerator<VoiceTurnEvent> {
      const res = await fetch(`${base}/api/voice/turn`, {
        method: "POST",
        ...authed({ "content-type": "application/json" }),
        body: JSON.stringify(request),
        signal,
      });
      if (!res.ok || !res.body) throw await failed(res);
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        let nl: number;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (line) yield JSON.parse(line) as VoiceTurnEvent;
        }
      }
      if (buffer.trim()) yield JSON.parse(buffer) as VoiceTurnEvent;
    },
    /**
     * `voice`: a self-hosted voice id. One still downloading speaks in the default voice, or with
     * `fallback: false` (a preview) fails with a 409 `{downloading: true}`. `onFallback` hears why,
     * when the keyed provider failed and the server's own voice spoke instead.
     */
    speak: async (text: string, voice?: string, opts: { fallback?: boolean; onFallback?: (reason: string) => void } = {}) => {
      const res = await fetch(`${base}/api/voice/speak`, {
        method: "POST",
        ...authed({ "content-type": "application/json" }),
        body: JSON.stringify({ text, voice, ...(opts.fallback === false ? { fallback: false } : {}) }),
      });
      if (!res.ok) throw await failed(res);
      // The keyed provider (ElevenLabs, OpenAI) refused, so the server's own voice spoke instead.
      const fellBack = res.headers.get("x-cc-fallback");
      if (fellBack) opts.onFallback?.(fellBack);
      return res.blob();
    },
    voices: () => call<VoiceList>("/voice/voices"),
    installVoice: (id: string) => post<VoiceList>(`/voice/voices/${encodeURIComponent(id)}/install`),
    // --- end voice ---
    /** Uploads an image or video as the raw body; returns its public URL. */
    uploadMedia: async (file: File, vertical?: string) => {
      const res = await fetch(`${base}/api/media${vertical ? `?vertical=${encodeURIComponent(vertical)}` : ""}`, {
        method: "POST",
        ...authed({ "content-type": file.type || "application/octet-stream" }),
        body: file,
      });
      if (!res.ok) throw await failed(res);
      const body = await res.json();
      return body as { id: string; url: string; type: "image" | "video"; contentType: string; bytes: number };
    },

    // --- auth ---
    authStatus: () => call<{ setupRequired: boolean; dmsid?: boolean; dmsidCodeRequired?: boolean }>("/auth/status"),
    /** The authenticator-code step after signing in with DMSid (two-factor on). */
    dmsidCode: (code: string) => post<{ user: User }>("/auth/dmsid/totp", { code }),
    /** First-run setup: the admin token proves this is the server's owner. */
    setup: (adminToken: string, user: { email: string; name: string; password: string }) =>
      post<{ user: User }>("/auth/setup", user, { authorization: `Bearer ${adminToken}` }),
    login: (email: string, password: string, totp?: string) => post<{ user: User }>("/auth/login", { email, password, totp }),
    logout: () => post<{ ok: true }>("/auth/logout"),
    me: () => call<Me>("/auth/me"),
    changePassword: (currentPassword: string, newPassword: string) =>
      post<{ ok: true; revokedSessions: number }>("/auth/password", { currentPassword, newPassword }),
    sessions: () => call<SessionInfo[]>("/auth/sessions"),
    /** A session id, or "others" for every other device. */
    revokeSession: (id: string) => call<{ ok: true; revoked: number }>(`/auth/sessions/${encodeURIComponent(id)}`, { method: "DELETE" }),
    totpSetup: () => post<{ secret: string; otpauthUrl: string }>("/auth/totp/setup"),
    totpEnable: (code: string) => post<{ recoveryCodes: string[] }>("/auth/totp/enable", { code }),
    totpDisable: (password: string) => post<{ ok: true }>("/auth/totp/disable", { password }),

    // --- notifications ---
    notifications: (options: { category?: string; unread?: boolean; limit?: number } = {}) =>
      call<{ items: StoredNotification[]; unread: number; unreadByCategory: Record<string, number> }>(
        `/notifications?${new URLSearchParams(
          Object.entries({ category: options.category, unread: options.unread ? "1" : undefined, limit: options.limit?.toString() }).filter(
            ([, v]) => v,
          ) as [string, string][],
        )}`,
      ),
    notification: (id: string) => call<StoredNotification>(`/notifications/${id}`),
    unreadCount: () => call<{ unread: number }>("/notifications/unread-count"),
    markRead: (id: string) => post<{ unread: number }>(`/notifications/${id}/read`),
    /** Opening a task reads what was said about it (its answer, a failure, an agent's message). */
    markTaskRead: (taskId: string) => post<{ changed: number; unread: number }>(`/notifications/read-task/${encodeURIComponent(taskId)}`),
    markAllRead: (category?: string) => post<{ changed: number; unread: number }>("/notifications/read-all", { category }),
    notificationPrefs: () =>
      call<{ prefs: NotificationPrefs; defaults: NotificationPrefs; categories: NotificationCategory[] }>("/notifications/prefs"),
    saveNotificationPrefs: (patch: Partial<NotificationPrefs>) =>
      call<{ prefs: NotificationPrefs }>("/notifications/prefs", { method: "PUT", body: JSON.stringify(patch) }),
    devices: () => call<{ publicKey: string | null; devices: NotificationDevice[] }>("/notifications/devices"),
    addDevice: (subscription: PushSubscriptionJSON, name?: string) => post<NotificationDevice>("/notifications/devices", { subscription, name }),
    updateDevice: (id: string, patch: { name?: string; minPriority?: NotificationPriority }) =>
      call<NotificationDevice>(`/notifications/devices/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
    removeDevice: (id: string) => call<{ ok: true }>(`/notifications/devices/${id}`, { method: "DELETE" }),
    testNotification: (options: { category?: NotificationCategory; deviceId?: string }) =>
      post<{ notification: StoredNotification; pushConfigured: boolean }>("/notifications/test", options),
    // --- end notifications ---

    // --- integrations (the Accounts page; types in integrations.ts) ---
    integrations: () => call<IntegrationsView>("/integrations"),
    /** Single kinds use id "default". */
    saveIntegration: (kind: string, id: string, patch: SavePatch) =>
      call<SaveResult>(`/integrations/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify(patch) }),
    testIntegration: (kind: string, id: string) =>
      post<{ ok: boolean; message: string; account?: string }>(`/integrations/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/test`),
    importIntegration: (kind: string, id: string) =>
      post<SaveResult>(`/integrations/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/import`),
    removeIntegration: (kind: string, id: string) =>
      call<SaveResult>(`/integrations/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`, { method: "DELETE" }),
    /** Starts a sign-in; the browser then goes to `url` and comes back to #/accounts?connected=… */
    startOAuth: (provider: string, body: { id: string; vertical?: string; data?: Record<string, unknown> }) =>
      post<{ url: string }>(`/integrations/oauth/${encodeURIComponent(provider)}/start`, body),
    googleCalendars: (id: string) =>
      call<{ calendars: { id: string; name?: string; summary?: string; primary?: boolean; accessRole?: string }[] }>(`/integrations/google/${encodeURIComponent(id)}/calendars`),
    /** Connect Claude: the server runs `claude setup-token` and returns its sign-in link. */
    claudeSetupStart: () => post<{ setupId: string; url: string }>("/integrations/claude/setup"),
    /** The code claude.ai shows after signing in; the server saves the token it gets back. */
    claudeSetupCode: (setupId: string, code: string) =>
      post<SaveResult & { runner: string }>(`/integrations/claude/setup/${encodeURIComponent(setupId)}/code`, { code }),
    claudeSetupCancel: (setupId: string) => call<{ ok: true }>(`/integrations/claude/setup/${encodeURIComponent(setupId)}`, { method: "DELETE" }),
    /** Connect ChatGPT: the server runs `codex login --device-auth` and returns its link and one-time code. */
    codexSetupStart: () => post<{ setupId: string; url: string; code: string }>("/integrations/codex/setup"),
    /** Polled until the code has been entered; once connected the server has saved the sign-in. */
    codexSetupStatus: (setupId: string) =>
      call<{ status: "pending" } | { status: "failed"; message: string } | (SaveResult & { status: "connected"; account: string })>(`/integrations/codex/setup/${encodeURIComponent(setupId)}`),
    codexSetupCancel: (setupId: string) => call<{ ok: true }>(`/integrations/codex/setup/${encodeURIComponent(setupId)}`, { method: "DELETE" }),
    // --- end integrations ---
  };
}

export type Api = ReturnType<typeof createApi>;

/** A stored file (GET /api/storage). `url` is its public /media link when it has one. */
export interface StoredFile {
  id: string;
  name: string;
  size: number;
  contentType: string;
  folder: string;
  backend: "local" | "gdrive";
  createdAt: string;
  url: string | null;
  /** null: shared (no vertical). */
  vertical: string | null;
  /** The piece of work it belongs to, e.g. "video:<production id>". */
  work: string | null;
  /** An intermediate file, deleted once its work's final file is published. */
  wip: boolean;
}

export interface StorageOverview {
  backend: "local" | "gdrive";
  byFolder: { folder: string; backend: "local" | "gdrive"; vertical: string | null; files: number; bytes: number }[];
  totalBytes: number;
  files: StoredFile[];
  /** The server volume (null when it can't be read). */
  volume: { free: number; total: number; minFreeBytes: number; renderRetentionDays: number } | null;
  drive: { folderUrl: string; quota: { limit: number | null; usage: number; usageInDrive: number } | null } | null;
  cache: { bytes: number; maxBytes: number; files: number } | null;
}
