/**
 * Mono speech → an Ogg Opus file, with the browser's own encoder (WebCodecs AudioEncoder): about
 * a quarter of a megabyte a minute, against nearly three as 16-bit PCM. Used to send a lesson
 * recorded on this device to the server (device-narrator.ts), which converts it to MP3 with ffmpeg.
 * Where the browser can't encode Opus, `encodeOggOpus` returns null and the caller sends PCM.
 */

const OPUS_RATE = 48_000; // Ogg Opus counts granule positions at 48 kHz, whatever the input rate
const PRE_SKIP = 312; // the encoder's look-ahead at 48 kHz (libopus), dropped by players
const BITRATE = 32_000;

// --- Ogg pages (RFC 3533) ---

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0;
  for (const b of bytes) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ b) & 0xff]!) >>> 0;
  return crc >>> 0;
}

/** One page holding whole packets; `granule` is the position after its last packet. */
export function oggPage(packets: Uint8Array[], granule: bigint, serial: number, sequence: number, flags: number): Uint8Array {
  const lacing: number[] = [];
  for (const p of packets) {
    let n = p.length;
    while (n >= 255) {
      lacing.push(255);
      n -= 255;
    }
    lacing.push(n); // a packet whose length is a multiple of 255 ends with a 0
  }
  if (lacing.length > 255) throw new Error("too many packets for one Ogg page");
  const body = packets.reduce((n, p) => n + p.length, 0);
  const page = new Uint8Array(27 + lacing.length + body);
  const view = new DataView(page.buffer);
  page.set([0x4f, 0x67, 0x67, 0x53]); // "OggS"
  page[4] = 0; // version
  page[5] = flags; // 0x02 first page, 0x04 last page
  view.setBigInt64(6, granule, true);
  view.setUint32(14, serial, true);
  view.setUint32(18, sequence, true);
  // 22..25: checksum, filled in below
  page[26] = lacing.length;
  page.set(lacing, 27);
  let at = 27 + lacing.length;
  for (const p of packets) {
    page.set(p, at);
    at += p.length;
  }
  view.setUint32(22, crc32(page), true);
  return page;
}

const ascii = (s: string) => new TextEncoder().encode(s);

function opusHead(inputRate: number): Uint8Array {
  const head = new Uint8Array(19);
  const view = new DataView(head.buffer);
  head.set(ascii("OpusHead"));
  head[8] = 1; // version
  head[9] = 1; // channels: mono
  view.setUint16(10, PRE_SKIP, true);
  view.setUint32(12, inputRate, true);
  view.setInt16(16, 0, true); // output gain
  head[18] = 0; // channel mapping family: mono/stereo
  return head;
}

function opusTags(): Uint8Array {
  const vendor = ascii("Command Centre");
  const tags = new Uint8Array(8 + 4 + vendor.length + 4);
  const view = new DataView(tags.buffer);
  tags.set(ascii("OpusTags"));
  view.setUint32(8, vendor.length, true);
  tags.set(vendor, 12);
  view.setUint32(12 + vendor.length, 0, true); // no comments
  return tags;
}

/** Opus packets (each with its length in 48 kHz samples) → an Ogg Opus file. Pure. */
export function oggOpus(packets: { data: Uint8Array; samples48k: number }[], inputRate: number, serial = 0x43430001): Uint8Array {
  const pages: Uint8Array[] = [oggPage([opusHead(inputRate)], 0n, serial, 0, 0x02), oggPage([opusTags()], 0n, serial, 1, 0)];
  let granule = BigInt(PRE_SKIP);
  let sequence = 2;
  // About a second of audio a page (50 packets of 20 ms), well under the 255 lacing values.
  for (let i = 0; i < packets.length; i += 50) {
    const group = packets.slice(i, i + 50);
    for (const p of group) granule += BigInt(p.samples48k);
    const last = i + 50 >= packets.length;
    pages.push(oggPage(group.map((p) => p.data), granule, serial, sequence++, last ? 0x04 : 0));
  }
  const out = new Uint8Array(pages.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of pages) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Mono float samples → Ogg Opus with WebCodecs; null where the browser can't encode Opus. */
export async function encodeOggOpus(samples: Float32Array, rate: number): Promise<Uint8Array | null> {
  if (typeof AudioEncoder === "undefined" || typeof AudioData === "undefined") return null;
  const config: AudioEncoderConfig = { codec: "opus", sampleRate: rate, numberOfChannels: 1, bitrate: BITRATE };
  try {
    if (!(await AudioEncoder.isConfigSupported(config)).supported) return null;
  } catch {
    return null;
  }
  const packets: { data: Uint8Array; samples48k: number }[] = [];
  let failed: Error | null = null;
  const encoder = new AudioEncoder({
    output: (chunk) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      packets.push({ data, samples48k: Math.round(((chunk.duration ?? 20_000) * OPUS_RATE) / 1_000_000) });
    },
    error: (e) => (failed = e instanceof Error ? e : new Error(String(e))),
  });
  try {
    encoder.configure(config);
    const step = rate; // a second at a time
    for (let at = 0; at < samples.length; at += step) {
      const part = samples.subarray(at, Math.min(samples.length, at + step));
      const data = new AudioData({ format: "f32", sampleRate: rate, numberOfFrames: part.length, numberOfChannels: 1, timestamp: Math.round((at / rate) * 1_000_000), data: part.slice() });
      encoder.encode(data);
      data.close();
      // Don't let the queue grow without bound on a long lesson.
      if (encoder.encodeQueueSize > 20) await new Promise((r) => setTimeout(r, 0));
    }
    await encoder.flush();
  } catch {
    return null;
  } finally {
    if (encoder.state !== "closed") encoder.close();
  }
  if (failed || !packets.length) return null;
  return oggOpus(packets, rate);
}

/** Mono float samples → 16-bit little-endian PCM (what the server takes when Opus isn't available). */
export function toPcm16(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return out;
}
