/**
 * Pre-flight inspection for video uploads — catch the container problems that
 * make a VOD pipeline fail *after* the bytes have already been transferred.
 *
 * Why this exists: uploads go browser → Livepeer (TUS), so the file never
 * touches our server. Any check that runs server-side runs on nothing. This
 * module reads only the file's box headers, in the browser, before an asset is
 * created — so a doomed upload is rejected in milliseconds instead of becoming a
 * failed artifact and a support ticket.
 *
 * It inspects ISO-BMFF (`ftyp`/`moov`) directly rather than shelling out to
 * ffprobe: no WASM, no worker, and it runs where the file already is.
 *
 * Two failure classes are blocked because both were observed in production:
 *   1. odd coded dimensions — H.264 4:2:0 rejects them (`width not divisible by 2`)
 *   2. no derivable span — fragmented MP4 with an empty `moov` (`mvhd` and every
 *      `mdhd` at duration 0) and no `mehd`/`sidx`, where a processor reading the
 *      `moov` cannot determine duration even though the file plays fine
 *
 * Not blocked, deliberately: portrait sources and non-MP4 containers. "Portrait"
 * is not a diagnosis (ladder behaviour depends on whether it keys on width or
 * long edge), and rejecting a container we cannot parse would block files the
 * vendor accepts happily.
 */

export type PreflightSeverity = "error" | "warning";

export interface PreflightIssue {
  code: string;
  severity: PreflightSeverity;
  /** Shown to the user as-is. */
  message: string;
  /** Copy-pasteable repair, when one exists. */
  fix?: string;
}

export interface PreflightMedia {
  container: "mp4" | "unknown";
  brand: string | null;
  fragmented: boolean;
  hasVideoTrack: boolean;
  /** Dimensions the encoder will actually see (from `stsd`). */
  codedWidth: number | null;
  codedHeight: number | null;
  /** Post-matrix presentation size (from `tkhd`). */
  presentationWidth: number | null;
  presentationHeight: number | null;
  /** 0 | 90 | 180 | 270, derived from the `tkhd` matrix. */
  rotation: 0 | 90 | 180 | 270;
  /** Duration declared by `mvhd`, or null when absent/zero. */
  movieDurationSeconds: number | null;
  trackDurationSeconds: number[];
  hasMehd: boolean;
  hasSidx: boolean;
}

export interface Mp4Preflight {
  /** True when nothing blocking was found. */
  ok: boolean;
  /** False when the file is not an MP4 we could read — never blocking. */
  inspected: boolean;
  issues: PreflightIssue[];
  media: PreflightMedia;
}

/** Random-access byte source; works for `File`/`Blob` and in-memory arrays. */
export interface ByteSource {
  size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export function blobSource(blob: Blob): ByteSource {
  return {
    size: blob.size,
    async read(offset, length) {
      const end = Math.min(offset + length, blob.size);
      if (offset >= end) return new Uint8Array(0);
      const sliced = blob.slice(offset, end);
      return new Uint8Array(await sliced.arrayBuffer());
    },
  };
}

export function bytesSource(bytes: Uint8Array): ByteSource {
  return {
    size: bytes.byteLength,
    async read(offset, length) {
      const end = Math.min(offset + length, bytes.byteLength);
      if (offset >= end) return new Uint8Array(0);
      return bytes.subarray(offset, end);
    },
  };
}

/** Hard ceiling on how much of a `moov` we will buffer (a huge moov is fine, we skip). */
const MAX_MOOV_BYTES = 32 * 1024 * 1024;

/**
 * Fresh default media per call. A shared constant would leak `trackDurationSeconds`
 * between inspections — spreading an object copies the array reference, so every
 * file after the first would inherit the previous file's durations.
 */
function emptyMedia(): PreflightMedia {
  return {
    container: "unknown",
    brand: null,
    fragmented: false,
    hasVideoTrack: false,
    codedWidth: null,
    codedHeight: null,
    presentationWidth: null,
    presentationHeight: null,
    rotation: 0,
    movieDurationSeconds: null,
    trackDurationSeconds: [],
    hasMehd: false,
    hasSidx: false,
  };
}

// --- box walking -----------------------------------------------------------

interface BoxRef {
  type: string;
  /** Offset of the box header, relative to the buffer passed in. */
  start: number;
  /** First byte of the payload. */
  payload: number;
  /** One past the last byte of the box. */
  end: number;
}

function readU32(view: DataView, at: number): number {
  return view.getUint32(at, false);
}

function boxType(view: DataView, at: number): string {
  return String.fromCharCode(
    view.getUint8(at + 4),
    view.getUint8(at + 5),
    view.getUint8(at + 6),
    view.getUint8(at + 7),
  );
}

/** Iterate boxes in [start, end) of an in-memory buffer. */
function* iterateBoxes(view: DataView, start: number, end: number): Generator<BoxRef> {
  let at = start;
  while (at + 8 <= end) {
    let size = readU32(view, at);
    const type = boxType(view, at);
    let header = 8;
    if (size === 1) {
      if (at + 16 > end) return;
      // 64-bit size lives in the 8 bytes after the type.
      const hi = readU32(view, at + 8);
      const lo = readU32(view, at + 12);
      size = hi * 0x100000000 + lo;
      header = 16;
    } else if (size === 0) {
      size = end - at;
    }
    if (size < header || at + size > end) return;
    yield { type, start: at, payload: at + header, end: at + size };
    at += size;
  }
}

function findBox(view: DataView, from: number, end: number, type: string): BoxRef | null {
  for (const box of iterateBoxes(view, from, end)) {
    if (box.type === type) return box;
  }
  return null;
}

const CONTAINER_BOXES = new Set(["moov", "trak", "mdia", "minf", "stbl", "edts", "mvex"]);

function walk(view: DataView, from: number, end: number, visit: (box: BoxRef) => void): void {
  for (const box of iterateBoxes(view, from, end)) {
    visit(box);
    if (CONTAINER_BOXES.has(box.type)) walk(view, box.payload, box.end, visit);
  }
}

// --- field readers ---------------------------------------------------------

function fullBoxTimes(view: DataView, box: BoxRef): { timescale: number; duration: number } {
  const version = view.getUint8(box.payload);
  if (version === 1) {
    const timescale = readU32(view, box.payload + 20);
    const hi = readU32(view, box.payload + 24);
    const lo = readU32(view, box.payload + 28);
    return { timescale, duration: hi * 0x100000000 + lo };
  }
  return {
    timescale: readU32(view, box.payload + 12),
    duration: readU32(view, box.payload + 16),
  };
}

/**
 * `tkhd` ends with width/height as 16.16 fixed point, regardless of version —
 * read from the tail so version differences cannot shift the offsets.
 */
function trackDimensions(view: DataView, box: BoxRef): { width: number; height: number; rotation: 0 | 90 | 180 | 270 } | null {
  if (box.end - box.payload < 8 + 36) return null;
  const width = readU32(view, box.end - 8) / 65536;
  const height = readU32(view, box.end - 4) / 65536;

  // Matrix (9 x 16.16, last row 2.30) sits immediately before width/height.
  const matrixAt = box.end - 8 - 36;
  const a = view.getInt32(matrixAt, false) / 65536;
  const b = view.getInt32(matrixAt + 4, false) / 65536;
  const c = view.getInt32(matrixAt + 12, false) / 65536;
  const d = view.getInt32(matrixAt + 16, false) / 65536;

  let rotation: 0 | 90 | 180 | 270 = 0;
  const near = (v: number, t: number) => Math.abs(v - t) < 0.01;
  if (near(a, 0) && near(d, 0) && near(Math.abs(b), 1) && near(Math.abs(c), 1)) {
    rotation = b > 0 ? 90 : 270;
  } else if (near(a, -1) && near(d, -1)) {
    rotation = 180;
  }
  return { width, height, rotation };
}

/** Coded dimensions from the first visual sample entry (`avc1`, `hvc1`, …). */
function sampleEntryDimensions(view: DataView, stsd: BoxRef): { width: number; height: number } | null {
  for (const entry of iterateBoxes(view, stsd.payload + 8, stsd.end)) {
    // VisualSampleEntry: 8 header + 6 reserved + 2 dref + 16 pre_defined = width at +32.
    if (entry.start + 36 <= entry.end) {
      return {
        width: view.getUint16(entry.start + 32, false),
        height: view.getUint16(entry.start + 34, false),
      };
    }
  }
  return null;
}

function handlerType(view: DataView, hdlr: BoxRef): string | null {
  if (hdlr.payload + 12 > hdlr.end) return null;
  return String.fromCharCode(
    view.getUint8(hdlr.payload + 8),
    view.getUint8(hdlr.payload + 9),
    view.getUint8(hdlr.payload + 10),
    view.getUint8(hdlr.payload + 11),
  );
}

// --- public entry points ---------------------------------------------------

export async function inspectVideoBytes(source: ByteSource): Promise<Mp4Preflight> {
  const issues: PreflightIssue[] = [];
  const media: PreflightMedia = emptyMedia();
  const empty = (): Mp4Preflight => ({ ok: true, inspected: false, issues, media });

  if (source.size < 16) {
    issues.push({
      code: "empty_file",
      severity: "error",
      message: "That file is empty or truncated.",
    });
    return { ok: false, inspected: false, issues, media };
  }

  // --- top-level scan: ftyp / moov / moof / sidx, by header only ---
  let offset = 0;
  let moovStart = -1;
  let moovSize = 0;
  let sawFtyp = false;

  while (offset + 16 <= source.size) {
    const header = await source.read(offset, 16);
    if (header.byteLength < 8) break;
    const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
    let size = readU32(view, 0);
    const type = boxType(view, 0);
    let headerSize = 8;
    if (size === 1) {
      if (header.byteLength < 16) break;
      size = readU32(view, 8) * 0x100000000 + readU32(view, 12);
      headerSize = 16;
    } else if (size === 0) {
      size = source.size - offset;
    }
    if (size < headerSize) break;

    if (type === "ftyp") {
      sawFtyp = true;
      const brand = await source.read(offset + headerSize, 8);
      if (brand.byteLength >= 4) {
        media.brand = String.fromCharCode(brand[0], brand[1], brand[2], brand[3]).trim();
      }
    } else if (type === "moov") {
      moovStart = offset;
      moovSize = size;
    } else if (type === "moof") {
      media.fragmented = true;
    } else if (type === "sidx") {
      media.hasSidx = true;
    }

    offset += size;
    if (offset >= source.size) break;
  }

  if (!sawFtyp) {
    // Not an MP4 we understand (WebM, transport stream…). Say so, but never
    // block: the vendor may accept it and a wrong guess costs a valid upload.
    issues.push({
      code: "unsupported_container",
      severity: "warning",
      message: `Could not read this as an MP4 container${media.brand ? ` (brand ${media.brand})` : ""}. Uploading as-is.`,
    });
    return empty();
  }

  media.container = "mp4";

  if (moovStart === -1) {
    issues.push({
      code: "no_moov",
      severity: "error",
      message:
        "This MP4 has no `moov` box, so it carries no track or duration metadata. Processing cannot start.",
      fix: "ffmpeg -i in.mp4 -c copy -movflags +faststart fixed.mp4",
    });
    return { ok: false, inspected: true, issues, media };
  }

  if (moovSize > MAX_MOOV_BYTES) {
    issues.push({
      code: "moov_too_large",
      severity: "warning",
      message: "This file's `moov` box is too large to inspect in the browser. Uploading as-is.",
    });
    return empty();
  }

  const moovRaw = await source.read(moovStart, moovSize);
  const moovView = new DataView(moovRaw.buffer, moovRaw.byteOffset, moovRaw.byteLength);

  // Skip the moov's own header — child boxes start after it. Starting at 0 would
  // find only `moov` itself and report every file as having no tracks.
  const moovChildren = readU32(moovView, 0) === 1 ? 16 : 8;

  // --- moov internals ---
  const mvhd = findBox(moovView, moovChildren, moovRaw.byteLength, "mvhd");
  if (mvhd) {
    const { timescale, duration } = fullBoxTimes(moovView, mvhd);
    if (timescale > 0 && duration > 0) {
      media.movieDurationSeconds = duration / timescale;
    }
  }

  for (const box of iterateBoxes(moovView, moovChildren, moovRaw.byteLength)) {
    if (box.type === "mvex") {
      const mehd = findBox(moovView, box.payload, box.end, "mehd");
      if (mehd) media.hasMehd = true;
    }
    if (box.type !== "trak") continue;

    // Collected via a mutable record: a `let` assigned inside the callback is
    // narrowed to `never` by control-flow analysis, since the compiler cannot
    // see that the callback ran.
    const found: {
      isVideo: boolean;
      tkhd: { width: number; height: number; rotation: 0 | 90 | 180 | 270 } | null;
      coded: { width: number; height: number } | null;
    } = { isVideo: false, tkhd: null, coded: null };

    walk(moovView, box.payload, box.end, (inner) => {
      if (inner.type === "tkhd") found.tkhd = trackDimensions(moovView, inner);
      if (inner.type === "mdhd") {
        const { timescale, duration } = fullBoxTimes(moovView, inner);
        if (timescale > 0) media.trackDurationSeconds.push(duration / timescale);
      }
      if (inner.type === "hdlr" && handlerType(moovView, inner) === "vide") found.isVideo = true;
      if (inner.type === "stsd" && !found.coded) {
        found.coded = sampleEntryDimensions(moovView, inner);
      }
    });

    if (!found.isVideo) continue;
    media.hasVideoTrack = true;

    // Coded size is what the encoder sees; tkhd is the presentation size and is
    // the only place the rotation matrix lives. Prefer coded when both exist.
    const dims = found.coded ?? found.tkhd;
    if (dims) {
      media.codedWidth = dims.width;
      media.codedHeight = dims.height;
    }
    if (found.tkhd) {
      media.presentationWidth = found.tkhd.width;
      media.presentationHeight = found.tkhd.height;
      media.rotation = found.tkhd.rotation;
    }
  }

  // --- the two blocking rules ---

  // 1. No derivable span. A fragmented MP4 with an empty moov is playable but
  //    gives a moov-reading processor nothing to measure.
  if (media.movieDurationSeconds === null) {
    const trackSpan = Math.max(0, ...media.trackDurationSeconds);
    if (media.fragmented && !media.hasMehd && trackSpan === 0) {
      issues.push({
        code: "span_underivable",
        severity: "error",
        message:
          "This file is a fragmented MP4 with an empty `moov`: the movie and every track declare 0 duration, " +
          "and there is no `mehd` to fall back on. It plays fine, but a processor that derives duration from " +
          "the `moov` cannot measure it — which is what 'could not determine source span' means.",
        fix: "ffmpeg -i in.mp4 -c copy -movflags +faststart fixed.mp4",
      });
    } else if (!media.fragmented) {
      issues.push({
        code: "no_duration",
        severity: "error",
        message:
          "The `moov` declares a zero duration and the file is not fragmented, so the duration is missing or truncated.",
        fix: "ffmpeg -i in.mp4 -c copy -movflags +faststart fixed.mp4",
      });
    }
  }

  // 2. Odd coded dimensions. H.264 4:2:0 cannot encode them.
  const { codedWidth: w, codedHeight: h } = media;
  if (w && h && (w % 2 !== 0 || h % 2 !== 0)) {
    issues.push({
      code: "odd_dimensions",
      severity: "error",
      message: `Video is ${w}x${h}. Both dimensions must be even for H.264 4:2:0 — an odd side fails with "width/height not divisible by 2".`,
      fix: `ffmpeg -i in.mp4 -vf "scale='trunc(iw/2)*2':'trunc(ih/2)*2'" -c:a copy fixed.mp4`,
    });
  }

  // --- non-blocking observations ---
  if (!media.hasVideoTrack) {
    issues.push({
      code: "no_video_track",
      severity: "warning",
      message: "No video track found in this MP4 (audio-only?). Uploading as-is.",
    });
  }

  const portraitCoded = Boolean(w && h && h > w);
  const portraitPresentation = Boolean(
    media.presentationWidth && media.presentationHeight && media.presentationHeight > media.presentationWidth,
  );
  if (portraitCoded || portraitPresentation) {
    issues.push({
      code: "portrait_source",
      severity: "warning",
      message:
        "Portrait source. Rendition ladders often key on width rather than long edge, which changes which bands " +
        "this lands in — worth watching if it fails downstream.",
    });
  }

  return {
    ok: !issues.some((issue) => issue.severity === "error"),
    inspected: true,
    issues,
    media,
  };
}

export async function inspectVideoFile(file: Blob): Promise<Mp4Preflight> {
  return inspectVideoBytes(blobSource(file));
}

/** One-line message for a UI error surface. */
export function summarizePreflight(result: Mp4Preflight): string {
  const errors = result.issues.filter((issue) => issue.severity === "error");
  const first = errors[0];
  if (!first) return "File passed pre-flight checks.";
  const fix = first.fix ? `\n\nFix:\n${first.fix}` : "";
  return `${first.message}${fix}`;
}
