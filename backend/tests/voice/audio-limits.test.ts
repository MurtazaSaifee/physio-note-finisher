import { describe, expect, it } from "vitest";

import {
  checkAudioLimits,
  MAX_AUDIO_BYTES,
  measureAudioSeconds,
} from "../../src/domain/voice/audioLimits.js";

function box(type: string, body: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + body.length, 0);
  header.write(type, 4, "latin1");
  return Buffer.concat([header, body]);
}

/** A minimal MP4: ftyp, some audio data, then moov/mvhd (as Android writes it, moov last). */
function mp4(seconds: number, { version = 0, audioBytes = 1000 } = {}): Buffer {
  const timescale = 44_100;
  const duration = Math.round(seconds * timescale);
  const mvhd =
    version === 1
      ? Buffer.alloc(4 + 16 + 4 + 8 + 80)
      : Buffer.alloc(4 + 8 + 4 + 4 + 80);
  mvhd.writeUInt8(version, 0);
  if (version === 1) {
    mvhd.writeUInt32BE(timescale, 20);
    mvhd.writeBigUInt64BE(BigInt(duration), 24);
  } else {
    mvhd.writeUInt32BE(timescale, 12);
    mvhd.writeUInt32BE(duration, 16);
  }
  return Buffer.concat([
    box("ftyp", Buffer.from("M4A \0\0\0\0isomM4A ", "latin1")),
    box("mdat", Buffer.alloc(audioBytes)),
    box("moov", box("mvhd", mvhd)),
  ]);
}

function wav(seconds: number): Buffer {
  const byteRate = 16_000 * 2;
  const dataBytes = Math.round(seconds * byteRate);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write("WAVE", 8, "latin1");
  header.write("fmt ", 12, "latin1");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16_000, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "latin1");
  header.writeUInt32LE(dataBytes, 40);
  return Buffer.concat([header, Buffer.alloc(dataBytes)]);
}

describe("measuring a recording's real length", () => {
  it("reads MP4/M4A length from the mvhd box, version 0 and 1", () => {
    expect(measureAudioSeconds(mp4(75))).toBeCloseTo(75, 1);
    expect(measureAudioSeconds(mp4(3600, { version: 1 }))).toBeCloseTo(3600, 1);
  });

  it("reads WAV length from the header", () => {
    expect(measureAudioSeconds(wav(12))).toBeCloseTo(12, 1);
  });

  it("returns null for formats it cannot read, and for truncated files", () => {
    expect(measureAudioSeconds(Buffer.from("ID3 not really an mp3"))).toBeNull();
    expect(measureAudioSeconds(mp4(60).subarray(0, 30))).toBeNull();
  });
});

describe("checking a recording before speech-to-text", () => {
  it("accepts a recording that matches what the app reported", () => {
    expect(checkAudioLimits(mp4(75), 75)).toEqual({ ok: true, measuredSeconds: expect.closeTo(75, 1) });
  });

  it("refuses an hour-long file the app called 60 seconds", () => {
    expect(checkAudioLimits(mp4(3600), 60)).toMatchObject({ ok: false });
  });

  it("refuses a file longer than the app reported by more than 30 seconds", () => {
    expect(checkAudioLimits(mp4(200), 60)).toMatchObject({
      ok: false,
      reason: "Recording is longer than the app reported",
    });
  });

  it("refuses anything over 25 MB", () => {
    expect(checkAudioLimits(Buffer.alloc(MAX_AUDIO_BYTES + 1), 60)).toMatchObject({ ok: false });
  });

  it("caps formats it cannot measure at 12 MB", () => {
    expect(checkAudioLimits(Buffer.alloc(1_000_000), 60)).toEqual({ ok: true, measuredSeconds: null });
    expect(checkAudioLimits(Buffer.alloc(13 * 1024 * 1024), 60)).toMatchObject({ ok: false });
  });
});
