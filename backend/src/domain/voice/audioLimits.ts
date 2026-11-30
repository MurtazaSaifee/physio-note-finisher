/**
 * Checks a recording before it is sent for (paid) speech-to-text.
 *
 * The phone states a recording's length (5-300 s) and the upload link locks
 * its size, but neither proves how long the audio really is: a 25 MB file
 * at a low bitrate holds well over an hour. So the worker reads the real
 * length from the file itself:
 *
 *   MP4 / M4A (what the app records): the "mvhd" box holds duration and
 *   timescale, so seconds = duration / timescale.
 *   WAV: seconds = data size / bytes per second, from the RIFF header.
 *
 * Anything else falls back to a size cap.
 */

export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
export const MAX_AUDIO_SECONDS = 300;
/** Recorder rounding and the app's own timer can differ by a few seconds. */
const DURATION_SLACK_SECONDS = 30;
/** For formats we cannot measure: 300 s at 320 kbit/s is 12 MB. */
const MAX_UNMEASURED_BYTES = 12 * 1024 * 1024;

type Box = { type: string; start: number; end: number; headerSize: number };

function readBox(buffer: Buffer, offset: number, limit: number): Box | null {
  if (offset + 8 > limit) {
    return null;
  }
  let size = buffer.readUInt32BE(offset);
  const type = buffer.toString("latin1", offset + 4, offset + 8);
  let headerSize = 8;
  if (size === 1) {
    if (offset + 16 > limit) {
      return null;
    }
    const large = buffer.readBigUInt64BE(offset + 8);
    if (large > BigInt(Number.MAX_SAFE_INTEGER)) {
      return null;
    }
    size = Number(large);
    headerSize = 16;
  } else if (size === 0) {
    size = limit - offset;
  }
  if (size < headerSize || offset + size > limit) {
    return null;
  }
  return { type, start: offset, end: offset + size, headerSize };
}

function findChild(buffer: Buffer, start: number, end: number, type: string): Box | null {
  let offset = start;
  // A real file has a handful of top-level boxes; the cap stops a crafted
  // file of millions of tiny boxes from keeping the worker busy.
  for (let index = 0; index < 10_000; index += 1) {
    const box = readBox(buffer, offset, end);
    if (!box) {
      return null;
    }
    if (box.type === type) {
      return box;
    }
    offset = box.end;
  }
  return null;
}

function mp4DurationSeconds(buffer: Buffer): number | null {
  if (buffer.length < 12 || buffer.toString("latin1", 4, 8) !== "ftyp") {
    return null;
  }
  const moov = findChild(buffer, 0, buffer.length, "moov");
  if (!moov) {
    return null;
  }
  const mvhd = findChild(buffer, moov.start + moov.headerSize, moov.end, "mvhd");
  if (!mvhd) {
    return null;
  }
  const body = mvhd.start + mvhd.headerSize;
  const version = buffer.readUInt8(body);
  // version 0: 4-byte times; version 1: 8-byte times. Then timescale, duration.
  const timescaleOffset = body + 4 + (version === 1 ? 16 : 8);
  const durationOffset = timescaleOffset + 4;
  const durationBytes = version === 1 ? 8 : 4;
  if (durationOffset + durationBytes > mvhd.end) {
    return null;
  }
  const timescale = buffer.readUInt32BE(timescaleOffset);
  const duration =
    version === 1
      ? Number(buffer.readBigUInt64BE(durationOffset))
      : buffer.readUInt32BE(durationOffset);
  if (timescale === 0) {
    return null;
  }
  return duration / timescale;
}

function wavDurationSeconds(buffer: Buffer): number | null {
  if (
    buffer.length < 12 ||
    buffer.toString("latin1", 0, 4) !== "RIFF" ||
    buffer.toString("latin1", 8, 12) !== "WAVE"
  ) {
    return null;
  }
  let byteRate = 0;
  let offset = 12;
  for (let index = 0; index < 1_000 && offset + 8 <= buffer.length; index += 1) {
    const id = buffer.toString("latin1", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === "fmt " && offset + 16 <= buffer.length) {
      byteRate = buffer.readUInt32LE(offset + 16);
    }
    if (id === "data") {
      // Some recorders write 0 or 0xFFFFFFFF while streaming; use what is there.
      const available = buffer.length - (offset + 8);
      const dataBytes = size === 0 || size > available ? available : size;
      return byteRate > 0 ? dataBytes / byteRate : null;
    }
    offset += 8 + size + (size % 2);
  }
  return null;
}

/** The recording's real length in seconds, or null if the format is not one we can read. */
export function measureAudioSeconds(buffer: Buffer): number | null {
  return mp4DurationSeconds(buffer) ?? wavDurationSeconds(buffer);
}

export type AudioCheck =
  | { ok: true; measuredSeconds: number | null }
  | { ok: false; reason: string };

export function checkAudioLimits(buffer: Buffer, declaredSeconds?: number | null): AudioCheck {
  if (buffer.length > MAX_AUDIO_BYTES) {
    return { ok: false, reason: "Recording is larger than 25 MB" };
  }
  const measured = measureAudioSeconds(buffer);
  if (measured === null) {
    return buffer.length > MAX_UNMEASURED_BYTES
      ? { ok: false, reason: "Recording is too large for its format" }
      : { ok: true, measuredSeconds: null };
  }
  if (measured > MAX_AUDIO_SECONDS + DURATION_SLACK_SECONDS) {
    return { ok: false, reason: "Recording is longer than 5 minutes" };
  }
  if (typeof declaredSeconds === "number" && measured > declaredSeconds + DURATION_SLACK_SECONDS) {
    return { ok: false, reason: "Recording is longer than the app reported" };
  }
  return { ok: true, measuredSeconds: measured };
}
