import { describe, it, expect } from "vitest";
import {
  blobSource,
  bytesSource,
  inspectVideoBytes,
  inspectVideoFile,
  summarizePreflight,
  type Mp4Preflight,
} from "./mp4-preflight";

// --- synthetic ISO-BMFF builders ------------------------------------------
// Real encoder output is not needed: these tests are about the guards, and hand
// built boxes make each failure mode exact and readable.

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.byteLength, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
}

function box(type: string, ...children: Uint8Array[]): Uint8Array {
  const payload = concat(...children);
  const out = new Uint8Array(8 + payload.byteLength);
  new DataView(out.buffer).setUint32(0, out.byteLength, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(payload, 8);
  return out;
}

function u32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, false);
  return out;
}

function mvhd(timescale: number, duration: number): Uint8Array {
  const payload = new Uint8Array(20); // v0: version+flags, created, modified, timescale, duration
  const view = new DataView(payload.buffer);
  view.setUint32(12, timescale, false);
  view.setUint32(16, duration, false);
  return box("mvhd", payload);
}

function mdhd(timescale: number, duration: number): Uint8Array {
  const payload = new Uint8Array(20);
  const view = new DataView(payload.buffer);
  view.setUint32(12, timescale, false);
  view.setUint32(16, duration, false);
  return box("mdhd", payload);
}

function hdlr(type: "vide" | "soun"): Uint8Array {
  const payload = new Uint8Array(24);
  for (let i = 0; i < 4; i++) payload[8 + i] = type.charCodeAt(i);
  return box("hdlr", payload);
}

function stsd(width: number, height: number): Uint8Array {
  const entry = new Uint8Array(40); // 8 header + 24 filler + width/height at +32/+34
  new DataView(entry.buffer).setUint32(0, entry.byteLength, false);
  for (let i = 0; i < 4; i++) entry[4 + i] = "avc1".charCodeAt(i);
  new DataView(entry.buffer).setUint16(32, width, false);
  new DataView(entry.buffer).setUint16(34, height, false);
  const payload = concat(u32(0), u32(1), entry); // version/flags, entry_count, entries
  return box("stsd", payload);
}

/** tkhd with a rotation matrix; dimensions are 16.16 at the tail. */
function tkhd(width: number, height: number, rotation: 0 | 90 | 180 = 0): Uint8Array {
  const payload = new Uint8Array(84);
  const view = new DataView(payload.buffer);
  const matrixAt = payload.byteLength - 8 - 36;
  const one = 0x00010000;
  const negOne = -65536;
  const entries =
    rotation === 90
      ? [0, one, 0, negOne, 0, 0, 0, 0, 0x40000000]
      : rotation === 180
        ? [negOne, 0, 0, 0, negOne, 0, 0, 0, 0x40000000]
        : [one, 0, 0, 0, one, 0, 0, 0, 0x40000000];
  entries.forEach((value, i) => view.setInt32(matrixAt + i * 4, value, false));
  view.setUint32(payload.byteLength - 8, width * 65536, false);
  view.setUint32(payload.byteLength - 4, height * 65536, false);
  return box("tkhd", payload);
}

function videoTrak(width: number, height: number, duration: number, rotation: 0 | 90 | 180 = 0): Uint8Array {
  return box(
    "trak",
    tkhd(width, height, rotation),
    box("mdia", mdhd(1000, duration), hdlr("vide"), box("minf", box("stbl", stsd(width, height)))),
  );
}

function ftyp(brand = "isom"): Uint8Array {
  const payload = new Uint8Array(8);
  for (let i = 0; i < 4; i++) {
    payload[i] = brand.charCodeAt(i);
    payload[4 + i] = brand.charCodeAt(i);
  }
  return box("ftyp", payload);
}

function mp4(...parts: Uint8Array[]): Uint8Array {
  return concat(...parts);
}

const errors = (r: Mp4Preflight) => r.issues.filter((i) => i.severity === "error").map((i) => i.code);
const warnings = (r: Mp4Preflight) => r.issues.filter((i) => i.severity === "warning").map((i) => i.code);

// --- tests ----------------------------------------------------------------

describe("inspectVideoBytes", () => {
  it("accepts a well-formed 768x1152 portrait MP4", async () => {
    const file = mp4(ftyp(), box("moov", mvhd(1000, 30000), videoTrak(768, 1152, 30000)));
    const result = await inspectVideoBytes(bytesSource(file));

    expect(result.ok).toBe(true);
    expect(result.inspected).toBe(true);
    expect(result.media.codedWidth).toBe(768);
    expect(result.media.codedHeight).toBe(1152);
    expect(result.media.movieDurationSeconds).toBe(30);
    expect(errors(result)).toEqual([]);
    // Portrait is a warning, never a block.
    expect(warnings(result)).toContain("portrait_source");
  });

  it("rejects odd coded dimensions with a repair command", async () => {
    const file = mp4(ftyp(), box("moov", mvhd(1000, 2000), videoTrak(769, 1153, 2000)));
    const result = await inspectVideoBytes(bytesSource(file));

    expect(result.ok).toBe(false);
    expect(errors(result)).toEqual(["odd_dimensions"]);
    const issue = result.issues.find((i) => i.code === "odd_dimensions");
    expect(issue?.message).toContain("769x1153");
    expect(issue?.fix).toContain("trunc(iw/2)*2");
    expect(summarizePreflight(result)).toContain("Fix:");
  });

  it("rejects a fragmented MP4 whose moov declares no duration", async () => {
    const file = mp4(
      ftyp(),
      box("moov", mvhd(1000, 0), videoTrak(768, 1152, 0)),
      box("moof"),
      box("mdat"),
    );
    const result = await inspectVideoBytes(bytesSource(file));

    expect(result.ok).toBe(false);
    expect(result.media.fragmented).toBe(true);
    expect(errors(result)).toEqual(["span_underivable"]);
    expect(result.issues.find((i) => i.code === "span_underivable")?.message).toContain(
      "could not determine source span",
    );
  });

  it("accepts a fragmented MP4 that carries a mehd duration", async () => {
    const file = mp4(
      ftyp(),
      box("moov", mvhd(1000, 0), box("mvex", box("mehd", u32(2000))), videoTrak(768, 1152, 0)),
      box("moof"),
      box("mdat"),
    );
    const result = await inspectVideoBytes(bytesSource(file));

    expect(result.ok).toBe(true);
    expect(result.media.hasMehd).toBe(true);
    expect(errors(result)).toEqual([]);
  });

  it("rejects a non-fragmented MP4 with a zero duration", async () => {
    const file = mp4(ftyp(), box("moov", mvhd(1000, 0), videoTrak(768, 1152, 0)));
    const result = await inspectVideoBytes(bytesSource(file));

    expect(result.ok).toBe(false);
    expect(errors(result)).toEqual(["no_duration"]);
  });

  it("rejects an MP4 with no moov box", async () => {
    const file = mp4(ftyp(), box("mdat", new Uint8Array(64)));
    const result = await inspectVideoBytes(bytesSource(file));

    expect(result.ok).toBe(false);
    expect(errors(result)).toEqual(["no_moov"]);
  });

  it("never blocks a container it cannot parse", async () => {
    const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const result = await inspectVideoBytes(bytesSource(webm));

    expect(result.ok).toBe(true);
    expect(result.inspected).toBe(false);
    expect(warnings(result)).toEqual(["unsupported_container"]);
  });

  it("reads rotation from the tkhd matrix without changing coded dimensions", async () => {
    const file = mp4(ftyp(), box("moov", mvhd(1000, 2000), videoTrak(1920, 1080, 2000, 90)));
    const result = await inspectVideoBytes(bytesSource(file));

    expect(result.media.codedWidth).toBe(1920);
    expect(result.media.codedHeight).toBe(1080);
    expect(result.media.rotation).toBe(90);
    // Encoded is landscape, so the portrait warning must not fire.
    expect(warnings(result)).not.toContain("portrait_source");
  });

  it("warns (does not block) on an audio-only MP4", async () => {
    const audioTrak = box(
      "trak",
      tkhd(0, 0),
      box("mdia", mdhd(44100, 88200), hdlr("soun"), box("minf", box("stbl"))),
    );
    const file = mp4(ftyp(), box("moov", mvhd(1000, 2000), audioTrak));
    const result = await inspectVideoBytes(bytesSource(file));

    expect(result.ok).toBe(true);
    expect(result.media.hasVideoTrack).toBe(false);
    expect(warnings(result)).toContain("no_video_track");
  });

  it("reports an empty file as an error", async () => {
    const result = await inspectVideoBytes(bytesSource(new Uint8Array(4)));
    expect(result.ok).toBe(false);
    expect(errors(result)).toEqual(["empty_file"]);
  });

  it("finds a moov that sits after the media data (not faststart)", async () => {
    const file = mp4(
      ftyp(),
      box("mdat", new Uint8Array(2048)),
      box("moov", mvhd(1000, 15000), videoTrak(1080, 1920, 15000)),
    );
    const result = await inspectVideoBytes(bytesSource(file));

    expect(result.ok).toBe(true);
    expect(result.media.movieDurationSeconds).toBe(15);
    expect(result.media.codedWidth).toBe(1080);
  });
});

describe("Blob path (what the upload UI actually uses)", () => {
  it("reads through blob.slice the same way it reads memory", async () => {
    const file = mp4(ftyp(), box("moov", mvhd(1000, 30000), videoTrak(768, 1152, 30000)));

    const viaBytes = await inspectVideoBytes(bytesSource(file));
    // Node's Blob implements slice().arrayBuffer(), same as a browser File.
    const viaBlob = await inspectVideoFile(new Blob([file]));

    expect(viaBlob.ok).toBe(true);
    expect(viaBlob.media.codedWidth).toBe(viaBytes.media.codedWidth);
    expect(viaBlob.media.movieDurationSeconds).toBe(viaBytes.media.movieDurationSeconds);
  });

  it("still finds a moov at the tail through a Blob", async () => {
    const file = mp4(
      ftyp(),
      box("mdat", new Uint8Array(4096)),
      box("moov", mvhd(1000, 12000), videoTrak(1080, 1920, 12000)),
    );
    const result = await inspectVideoFile(new Blob([file]));

    expect(result.ok).toBe(true);
    expect(result.media.movieDurationSeconds).toBe(12);
    expect(result.media.codedHeight).toBe(1920);
  });

  it("blobSource returns short reads at the boundary instead of throwing", async () => {
    const source = blobSource(new Blob([new Uint8Array(10)]));
    expect((await source.read(0, 4)).byteLength).toBe(4);
    expect((await source.read(8, 100)).byteLength).toBe(2);
    expect((await source.read(50, 4)).byteLength).toBe(0);
  });
});
