import { useSyncExternalStore } from "react";
import { type Lexicon, narrationPieces, type Script } from "@cc/voice/lesson";
import type { Api, LessonAudio } from "../api";
import { keepFileNow } from "../offline/warm";
import { deviceLexicon } from "../voice/speech";
import { encodeOggOpus, toPcm16 } from "./ogg-opus";
import { lessonScript } from "./script";

/**
 * Lesson recordings made on the device that asked for the lesson, with its own copy of the
 * narrator's voice (Kokoro, the same model the server uses, run in the browser by kokoro-js on
 * WebGPU where there is one, else WebAssembly). The server only converts the result to MP3 and
 * keeps it for the other devices (PUT /learning/audio), instead of spending half an hour of its own
 * time (and memory) on every lesson. A device too slow for it says so, and the lesson is read by
 * its live voice (player.ts) or recorded on the server when Dave asks.
 */

export const LESSON_RATE = 24_000;
/** As the server's recorder (learning-audio.ts NARRATION_SPEED). */
export const NARRATION_SPEED = 0.95;
const MODEL = "onnx-community/Kokoro-82M-v1.0-ONNX";
/** About what the voice downloads once (WebAssembly, 8-bit), shown in Settings. */
export const VOICE_DOWNLOAD_MB = 92;
/**
 * The slowest worth carrying on at: seconds of work per second of speech. At 2 a 15-minute
 * lesson takes half an hour, still done well before Dave gets to the end listening live.
 */
export const MAX_WORK_PER_SECOND = 2;
/** Judged after this much speech, so the first sentence's warm-up doesn't count against it. */
const JUDGE_AFTER_SECONDS = 20;

/** What says one piece of text: a KokoroTTS, or a stand-in in tests. */
export type DeviceVoice = { generate(text: string, opts: { voice: string; speed: number }): Promise<{ audio: Float32Array; sampling_rate: number }> };

/** The kokoro voice this device can record the narrator with; null for one only the server has. */
export function deviceVoiceOf(narrator: string): string | null {
  const m = /^kokoro:([a-z]{2}_[a-z]+)$/.exec(narrator);
  return m ? m[1]! : null;
}

// --- this device's choice (Settings, Voice tab) ---

export type LessonAudioPlace = "device" | "server";
const PLACE = "cc.lessonAudio";
const SLOW = "cc.deviceVoiceSlow";

export function lessonAudioPlace(): LessonAudioPlace {
  try {
    return localStorage.getItem(PLACE) === "server" ? "server" : "device";
  } catch {
    return "device";
  }
}
export function setLessonAudioPlace(place: LessonAudioPlace): void {
  try {
    localStorage.setItem(PLACE, place);
    if (place === "device") localStorage.removeItem(SLOW); // asked for again: give it another go
  } catch {
    // private mode: the default
  }
  emit();
}
/** When this device last proved too slow (it isn't tried by itself again), else null. */
export function deviceTooSlow(): { at: string; factor: number } | null {
  try {
    const v = JSON.parse(localStorage.getItem(SLOW) ?? "null") as { at: string; factor: number } | null;
    return v && typeof v.factor === "number" ? v : null;
  } catch {
    return null;
  }
}

/** Whether this device records lessons itself, for this narrator. */
export function recordsHere(narrator: string): boolean {
  return lessonAudioPlace() === "device" && !!deviceVoiceOf(narrator) && !deviceTooSlow();
}

// --- the take ---

export class TooSlowError extends Error {
  constructor(readonly factor: number) {
    super(`This device is too slow to record lessons (about ${factor.toFixed(1)} seconds of work for each second of speech).`);
    this.name = "TooSlowError";
  }
}

export type Take = { samples: Float32Array; seconds: number; chapters: LessonAudio["chapters"]; marks: number[] };

/** Linear resampling to LESSON_RATE (Kokoro already speaks at 24 kHz; this is for any other voice). */
function at24k(audio: Float32Array, rate: number): Float32Array {
  if (rate === LESSON_RATE) return audio;
  const out = new Float32Array(Math.round((audio.length * LESSON_RATE) / rate));
  for (let i = 0; i < out.length; i++) {
    const x = (i * rate) / LESSON_RATE;
    const j = Math.floor(x);
    out[i] = (audio[j] ?? 0) + ((audio[j + 1] ?? audio[j] ?? 0) - (audio[j] ?? 0)) * (x - j);
  }
  return out;
}

/**
 * Says the lesson, sentence by sentence, with the same pauses, chapters and part marks as the
 * server's recorder (learning-audio.ts recordLesson). Throws TooSlowError once it is clear this
 * device would take too long.
 */
export async function narrate(
  speaker: DeviceVoice,
  script: Script,
  title: string,
  voice: string,
  opts: { onProgress?: (done: number, total: number) => void; signal?: AbortSignal; clock?: () => number } = {},
): Promise<Take> {
  const clock = opts.clock ?? (() => performance.now());
  const pieces = narrationPieces(script);
  if (!pieces.length) throw new Error("There's nothing to read in this lesson.");
  const chunks: Float32Array[] = [];
  let samples = 0;
  const chapters: LessonAudio["chapters"] = [];
  const marks: number[] = new Array(script.parts.length).fill(0);
  const seen = new Set<number>();
  const started = clock();
  for (let i = 0; i < pieces.length; i++) {
    if (opts.signal?.aborted) throw new DOMException("Stopped", "AbortError");
    const piece = pieces[i]!;
    const now = Math.round((samples / LESSON_RATE) * 10) / 10;
    if (i === 0 || pieces[i - 1]!.section !== piece.section) chapters.push({ title: script.sections[piece.section]?.title ?? title, at: now });
    if (!seen.has(piece.part)) {
      seen.add(piece.part);
      marks[piece.part] = now;
    }
    const said = await speaker.generate(piece.text, { voice, speed: NARRATION_SPEED });
    const pcm = at24k(said.audio, said.sampling_rate);
    const pause = new Float32Array(Math.round(piece.pause * LESSON_RATE));
    chunks.push(pcm, pause);
    samples += pcm.length + pause.length;
    opts.onProgress?.(i + 1, pieces.length);
    const spoken = samples / LESSON_RATE;
    if (spoken >= JUDGE_AFTER_SECONDS) {
      const factor = (clock() - started) / 1000 / spoken;
      if (factor > MAX_WORK_PER_SECOND) throw new TooSlowError(factor);
    }
  }
  const all = new Float32Array(samples);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return { samples: all, seconds: Math.round(samples / LESSON_RATE), chapters, marks };
}

// --- the voice itself ---

let loading: Promise<DeviceVoice> | null = null;

/** Loads the voice (downloaded once, then kept by the browser): WebGPU where there is one. */
export function loadDeviceVoice(onDownload?: (fraction: number) => void): Promise<DeviceVoice> {
  loading ??= (async () => {
    const { KokoroTTS } = await import("kokoro-js");
    const files = new Map<string, { loaded: number; total: number }>();
    const progress_callback = (p: { status?: string; file?: string; loaded?: number; total?: number }) => {
      if (p.status !== "progress" || !p.file || !p.total) return;
      files.set(p.file, { loaded: p.loaded ?? 0, total: p.total });
      const all = [...files.values()];
      onDownload?.(all.reduce((n, f) => n + f.loaded, 0) / Math.max(1, all.reduce((n, f) => n + f.total, 0)));
    };
    if (await hasGpu()) {
      try {
        return (await KokoroTTS.from_pretrained(MODEL, { dtype: "fp32", device: "webgpu", progress_callback })) as unknown as DeviceVoice;
      } catch {
        // No usable adapter after all: WebAssembly below.
      }
    }
    return (await KokoroTTS.from_pretrained(MODEL, { dtype: "q8", device: "wasm", progress_callback })) as unknown as DeviceVoice;
  })().catch((e) => {
    loading = null;
    throw e;
  });
  return loading;
}

/** Whether this device has a usable GPU for WebGPU (the browser may offer the API without one). */
async function hasGpu(): Promise<boolean> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
    return !!gpu && !!(await gpu.requestAdapter());
  } catch {
    return false;
  }
}

/** Whether the voice has been downloaded to this device (the browser's model cache). */
export async function deviceVoiceKept(): Promise<boolean> {
  try {
    if (typeof caches === "undefined") return false;
    const cache = await caches.open("transformers-cache");
    return (await cache.keys()).some((r) => r.url.includes("Kokoro-82M"));
  } catch {
    return false;
  }
}

/** Removes the downloaded voice (it downloads again when next needed). */
export async function removeDeviceVoice(): Promise<void> {
  loading = null;
  try {
    const cache = await caches.open("transformers-cache");
    for (const r of await cache.keys()) if (r.url.includes("Kokoro-82M")) await cache.delete(r);
  } catch {
    // nothing kept
  }
  emit();
}

// --- recording one lesson, in the background (it carries on while Dave moves about the app) ---

export type DeviceRecording = {
  path: string;
  phase: "voice" | "recording" | "saving" | "done" | "failed";
  /** Downloading the voice, 0-1, the first time. */
  download: number | null;
  done: number;
  total: number;
  error: string | null;
};

let state: DeviceRecording | null = null;
let version = 0;
const listeners = new Set<() => void>();
function emit() {
  version++;
  for (const l of listeners) l();
}
function set(next: DeviceRecording | null) {
  state = next;
  emit();
}
const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l));
let controller: AbortController | null = null;

/** The recording under way on this device, or just finished or failed. */
/** This device's recording now (outside React). */
export function getDeviceRecording(): DeviceRecording | null {
  return state;
}

export function useDeviceRecording(): DeviceRecording | null {
  useSyncExternalStore(subscribe, () => version);
  return state;
}
/** Re-renders when this device's choice changes. */
export function useLessonAudioPlace(): LessonAudioPlace {
  useSyncExternalStore(subscribe, () => version);
  return lessonAudioPlace();
}

/**
 * Records `lesson` on this device and sends it to the server; resolves with the kept recording,
 * or null when it couldn't (the reason is in useDeviceRecording). One at a time.
 */
export async function recordOnDevice(api: Api, lesson: { path: string; title: string; body: string }, narrator: string, lexicon: Lexicon = deviceLexicon()): Promise<LessonAudio | null> {
  const voice = deviceVoiceOf(narrator);
  if (!voice) return null;
  if (state && (state.phase === "voice" || state.phase === "recording" || state.phase === "saving")) return null;
  controller = new AbortController();
  const signal = controller.signal;
  const update = (patch: Partial<DeviceRecording>) => set({ ...(state ?? { path: lesson.path, phase: "voice", download: null, done: 0, total: 0, error: null }), ...patch });
  set({ path: lesson.path, phase: "voice", download: null, done: 0, total: 0, error: null });
  try {
    const speaker = await loadDeviceVoice((f) => update({ download: f }));
    update({ phase: "recording", download: null });
    const script = lessonScript(lesson.body, lesson.title, lexicon);
    const take = await narrate(speaker, script, lesson.title, voice, { signal, onProgress: (done, total) => update({ done, total }) });
    update({ phase: "saving" });
    const ogg = await encodeOggOpus(take.samples, LESSON_RATE);
    const audio = await api.uploadLessonAudio(
      { path: lesson.path, voice: narrator, format: ogg ? "file" : "pcm", chapters: take.chapters, marks: take.marks, audio: new Blob([(ogg ?? toPcm16(take.samples)) as Uint8Array<ArrayBuffer>], { type: ogg ? "audio/ogg" : "application/octet-stream" }) },
      signal,
    );
    // Kept here too, so it plays with no signal.
    void keepFileNow(audio.url);
    update({ phase: "done" });
    return audio;
  } catch (e) {
    if (e instanceof TooSlowError) {
      try {
        localStorage.setItem(SLOW, JSON.stringify({ at: new Date().toISOString(), factor: Math.round(e.factor * 10) / 10 }));
      } catch {
        // not remembered: it is tried again next time
      }
    }
    const stopped = (e as Error).name === "AbortError";
    update({ phase: "failed", error: stopped ? "Stopped." : (e as Error).message || "The recording didn't work." });
    return null;
  } finally {
    controller = null;
  }
}

export function stopDeviceRecording(): void {
  controller?.abort();
}

// --- lessons this device asked for (it records them when they arrive) ---

const ASKED = "cc.lessonAsked";
type Asked = { at: number; known: string[] | null };

function readAsked(): Asked | null {
  try {
    const v = JSON.parse(localStorage.getItem(ASKED) ?? "null") as Asked | null;
    return v && typeof v.at === "number" ? v : null;
  } catch {
    return null;
  }
}

/** This device just asked for a lesson ("Write the next lesson" or a topic). */
export function noteLessonAsked(now = Date.now()): void {
  // Asked again before the last one arrived: what was listed then still counts as there already.
  const pending = readAsked();
  const known = pending && now - pending.at <= 24 * 3600_000 ? pending.known : null;
  try {
    localStorage.setItem(ASKED, JSON.stringify({ at: now, known } satisfies Asked));
  } catch {
    // not remembered
  }
}

/**
 * The lessons this device asked for that have arrived and aren't seen to yet: those listed that
 * weren't there when it asked (the lessons listed just after asking are noted as known; writing
 * takes minutes). Empty while waiting, or when it asked more than a day ago or not at all.
 */
export function askedLessonsArrived<L extends { path: string }>(lessons: L[], now = Date.now()): L[] {
  const asked = readAsked();
  if (!asked || now - asked.at > 24 * 3600_000) return [];
  if (!asked.known) {
    try {
      localStorage.setItem(ASKED, JSON.stringify({ ...asked, known: lessons.map((l) => l.path) } satisfies Asked));
    } catch {
      // not remembered: nothing is recorded by itself
    }
    return [];
  }
  const known = new Set(asked.known);
  return lessons.filter((l) => !known.has(l.path));
}

/** One lesson that arrived is seen to (recorded here, or handed to the server): the others still wait. */
export function lessonAskedHandled(path: string): void {
  const asked = readAsked();
  if (!asked?.known) return;
  try {
    localStorage.setItem(ASKED, JSON.stringify({ ...asked, known: [...asked.known, path] } satisfies Asked));
  } catch {
    // not remembered
  }
}
