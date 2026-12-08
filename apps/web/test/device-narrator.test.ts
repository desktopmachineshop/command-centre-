import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { askedLessonsArrived, lessonAskedHandled, type DeviceVoice, deviceVoiceOf, LESSON_RATE, narrate, noteLessonAsked, recordsHere, setLessonAudioPlace, TooSlowError } from "../src/learning/device-narrator";
import { oggOpus, oggPage, toPcm16 } from "../src/learning/ogg-opus";
import { lessonScript } from "../src/learning/script";

/** localStorage for node. */
function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), clear: () => m.clear() };
}

beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));
afterEach(() => vi.unstubAllGlobals());

/** A stand-in voice: a tenth of a second per word, at Kokoro's 24 kHz. */
const words = (text: string) => text.split(/\s+/).filter(Boolean).length;
const voice = (log: string[] = []): DeviceVoice => ({
  generate: async (text) => {
    log.push(text);
    return { audio: new Float32Array(Math.round(words(text) * 0.1 * LESSON_RATE)).fill(0.5), sampling_rate: LESSON_RATE };
  },
});

const LESSON = "# Spindles\n\n## Why it matters\nA spindle turns the tool. It must run true.\n\nRunout ruins the finish.\n\n## Quiz\n1. What turns the tool?\n   **Answer:** The spindle.\n";

describe("recording a lesson on this device", () => {
  it("says each sentence with the server recorder's pauses, chapters and part marks", async () => {
    const said: string[] = [];
    const script = lessonScript(LESSON, "Spindles");
    const progress: number[] = [];
    const take = await narrate(voice(said), script, "Spindles", "bf_emma", { onProgress: (d) => progress.push(d) });
    expect(said).toContain("A spindle turns the tool.");
    expect(said).toContain("It must run true.");
    expect(take.chapters.map((c) => c.title)).toEqual(["Spindles", "Why it matters", "Quiz"]);
    expect(take.chapters[0]!.at).toBe(0);
    expect(take.marks).toHaveLength(script.parts.length);
    expect(take.marks[0]).toBe(0);
    expect(take.marks).toEqual([...take.marks].sort((a, b) => a - b));
    for (const c of take.chapters) expect(take.marks).toContain(c.at);
    expect(take.seconds).toBe(Math.round(take.samples.length / LESSON_RATE));
    expect(progress.at(-1)).toBe(progress.length);
  });

  it("gives up, saying how slow, once this device clearly can't keep up", async () => {
    const long = `# Long\n\n${Array.from({ length: 40 }, (_, i) => `Sentence number ${i} has quite a few words in it to say.`).join(" ")}\n`;
    let t = 0;
    // Three seconds of work for each second of speech.
    const slow: DeviceVoice = {
      generate: async (text) => {
        t += words(text) * 0.1 * 3000;
        return { audio: new Float32Array(Math.round(words(text) * 0.1 * LESSON_RATE)), sampling_rate: LESSON_RATE };
      },
    };
    const err = await narrate(slow, lessonScript(long, "Long"), "Long", "bf_emma", { clock: () => t }).catch((e) => e);
    expect(err).toBeInstanceOf(TooSlowError);
    // The pauses between sentences cost nothing, so a little under 3 overall.
    expect((err as TooSlowError).factor).toBeGreaterThan(2);
    expect((err as TooSlowError).factor).toBeLessThan(3);
  });

  it("records with a Kokoro narrator only, and only where this device is set to", () => {
    expect(deviceVoiceOf("kokoro:bf_emma")).toBe("bf_emma");
    expect(deviceVoiceOf("piper:en_GB-alba-medium")).toBeNull();
    expect(deviceVoiceOf("elevenlabs:abc")).toBeNull();
    expect(recordsHere("kokoro:bf_emma")).toBe(true);
    setLessonAudioPlace("server");
    expect(recordsHere("kokoro:bf_emma")).toBe(false);
    setLessonAudioPlace("device");
    expect(recordsHere("piper:en_GB-alba-medium")).toBe(false);
  });

  it("records the lesson it asked for when it arrives, not one that was already there", () => {
    const now = Date.now();
    expect(askedLessonsArrived([{ path: "a" }], now)).toEqual([]); // never asked
    noteLessonAsked(now);
    expect(askedLessonsArrived([{ path: "old" }], now)).toEqual([]); // just asked: these were there already
    expect(askedLessonsArrived([{ path: "old" }], now + 60_000)).toEqual([]);
    // Asked again before it arrived: what was there before still counts as old.
    noteLessonAsked(now + 90_000);
    expect(askedLessonsArrived([{ path: "new" }, { path: "new2" }, { path: "old" }], now + 120_000)).toEqual([{ path: "new" }, { path: "new2" }]);
    // Each is seen to in turn; the other still waits.
    lessonAskedHandled("new");
    expect(askedLessonsArrived([{ path: "new" }, { path: "new2" }, { path: "old" }], now + 130_000)).toEqual([{ path: "new2" }]);
    expect(askedLessonsArrived([{ path: "new2" }], now + 25 * 3600_000)).toEqual([]); // a day on, it's dropped
  });
});

describe("Ogg Opus", () => {
  /** The pages of an Ogg file, each checked against its CRC. */
  function pages(bytes: Uint8Array) {
    const out: { flags: number; granule: bigint; seq: number; packets: Uint8Array[] }[] = [];
    let at = 0;
    while (at < bytes.length) {
      expect(String.fromCharCode(...bytes.subarray(at, at + 4))).toBe("OggS");
      const view = new DataView(bytes.buffer, bytes.byteOffset + at);
      const n = bytes[at + 26]!;
      const lacing = [...bytes.subarray(at + 27, at + 27 + n)];
      const size = lacing.reduce((a, b) => a + b, 0);
      const page = bytes.slice(at, at + 27 + n + size);
      const crc = new DataView(page.buffer).getUint32(22, true);
      new DataView(page.buffer).setUint32(22, 0, true);
      // Recompute through oggPage's own maths: one page with the same packets must match.
      const packets: Uint8Array[] = [];
      let p = at + 27 + n;
      let cur = 0;
      for (const l of lacing) {
        cur += l;
        if (l < 255) {
          packets.push(bytes.slice(p, p + cur));
          p += cur;
          cur = 0;
        }
      }
      const again = oggPage(packets, view.getBigInt64(6, true), view.getUint32(14, true), view.getUint32(18, true), bytes[at + 5]!);
      expect(new DataView(again.buffer).getUint32(22, true)).toBe(crc);
      out.push({ flags: bytes[at + 5]!, granule: view.getBigInt64(6, true), seq: view.getUint32(18, true), packets });
      at += 27 + n + size;
    }
    return out;
  }

  it("packs Opus packets into checksummed pages, with the head, tags and 48 kHz positions", () => {
    // 120 packets of 20 ms (960 samples at 48 kHz), one of 300 bytes to need two lacing values.
    const packets = Array.from({ length: 120 }, (_, i) => ({ data: new Uint8Array(i === 7 ? 300 : 80).fill(i), samples48k: 960 }));
    const file = oggOpus(packets, LESSON_RATE);
    const ps = pages(file);
    expect(ps[0]!.flags).toBe(0x02);
    expect(String.fromCharCode(...ps[0]!.packets[0]!.subarray(0, 8))).toBe("OpusHead");
    expect(new DataView(ps[0]!.packets[0]!.buffer).getUint32(12, true)).toBe(LESSON_RATE);
    expect(String.fromCharCode(...ps[1]!.packets[0]!.subarray(0, 8))).toBe("OpusTags");
    const audio = ps.slice(2);
    expect(audio.map((p) => p.packets.length)).toEqual([50, 50, 20]);
    expect(audio[0]!.packets[7]!.length).toBe(300);
    expect(audio.at(-1)!.flags).toBe(0x04);
    expect(audio.at(-1)!.granule).toBe(312n + 120n * 960n);
    expect(ps.map((p) => p.seq)).toEqual([0, 1, 2, 3, 4]);
  });

  it("writes 16-bit PCM when there is no Opus encoder", () => {
    const pcm = toPcm16(new Float32Array([0, 1, -1, 2]));
    expect([...new Int16Array(pcm.buffer)]).toEqual([0, 32767, -32768, 32767]);
  });
});
