#!/usr/bin/env python3
"""
Explain why a VOD processor "could not determine source span".

Reads the ISO-BMFF (MP4) box structure directly — no ffmpeg needed — and reports
where a duration can legitimately be derived from, in order of what processors
actually read:

  mvhd  (movie header)        → overall movie timescale + duration
  mdhd  (per-track media)     → track timescale + duration
  mehd  (movie extends)       → total duration of a fragmented movie
  sidx  (segment index)       → fragmented total, if present
  elst  (edit list)           → presentation offset; an empty or negative
                                media_time can make the derived span <= 0

A "could not determine source span" error is almost always one of:
  - mvhd.duration == 0 and nothing else carries the length (fragmented MP4
    written with empty_moov, or a truncated moov)
  - mdhd.duration == 0 with samples whose real length only exists in fragments
  - an elst whose first entry is an empty edit (media_time == -1) or whose
    timings push the visible start before 0

Usage:
  python3 probe-mp4-span.py FILE [FILE ...]
"""

from __future__ import annotations

import json
import struct
import sys
from pathlib import Path

CONTAINERS = {
    b"moov",
    b"trak",
    b"mdia",
    b"minf",
    b"stbl",
    b"edts",
    b"mvex",
    b"moof",
    b"traf",
    b"dinf",
}


def read_boxes(f, start: int, end: int):
    f.seek(start)
    while f.tell() + 8 <= end:
        pos = f.tell()
        size, typ = struct.unpack(">I4s", f.read(8))
        header = 8
        if size == 1:
            size = struct.unpack(">Q", f.read(8))[0]
            header = 16
        elif size == 0:
            size = end - pos
        if size < header:
            break
        yield typ, pos, pos + size, header
        f.seek(pos + size)


def full_box_times(f, pos: int, end: int, header: int):
    """timescale/duration from mvhd|mdhd."""
    f.seek(pos + header)
    version = f.read(1)[0]
    f.read(3)  # flags
    if version == 1:
        f.read(16)  # creation, modification (8+8)
        timescale = struct.unpack(">I", f.read(4))[0]
        duration = struct.unpack(">Q", f.read(8))[0]
    else:
        f.read(8)  # creation, modification (4+4)
        timescale = struct.unpack(">I", f.read(4))[0]
        duration = struct.unpack(">I", f.read(4))[0]
    return timescale, duration


def elst_entries(f, pos: int, end: int, header: int):
    f.seek(pos + header)
    version = f.read(1)[0]
    f.read(3)
    count = struct.unpack(">I", f.read(4))[0]
    entries = []
    for _ in range(min(count, 16)):
        if version == 1:
            seg_dur = struct.unpack(">Q", f.read(8))[0]
            media_time = struct.unpack(">q", f.read(8))[0]
        else:
            seg_dur = struct.unpack(">I", f.read(4))[0]
            media_time = struct.unpack(">i", f.read(4))[0]
        media_rate = struct.unpack(">i", f.read(4))[0] / 65536
        entries.append(
            {"segment_duration": seg_dur, "media_time": media_time, "media_rate": media_rate}
        )
    return count, entries


def walk(f, start: int, end: int, depth: int, out: dict, current: dict):
    """Depth-first box walk. `current` is the enclosing trak's record (or {})."""
    for typ, pos, box_end, header in read_boxes(f, start, end):
        if typ == b"trak":
            # A new track owns everything inside it, including its edts/elst —
            # which appears *before* mdia, so track state cannot be inferred from
            # whatever was parsed last.
            track = {"track": len(out["tracks"]) + 1}
            out["tracks"].append(track)
            walk(f, pos + header, box_end, depth + 1, out, track)

        elif typ == b"mvhd":
            ts, dur = full_box_times(f, pos, box_end, header)
            out["mvhd"] = {"timescale": ts, "duration": dur, "seconds": dur / ts if ts else None}

        elif typ == b"mdhd":
            ts, dur = full_box_times(f, pos, box_end, header)
            current["timescale"] = ts
            current["duration"] = dur
            current["seconds"] = dur / ts if ts else None

        elif typ == b"elst":
            count, entries = elst_entries(f, pos, box_end, header)
            entry = {"entry_count": count, "entries": entries}
            if current:
                current["elst"] = entry
            else:
                out["elst_outside_trak"] = entry

        elif typ == b"mehd":
            f.seek(pos + header)
            version = f.read(1)[0]
            f.read(3)
            dur = struct.unpack(">Q" if version == 1 else ">I", f.read(8 if version == 1 else 4))[0]
            out["mehd_duration"] = dur

        elif typ == b"sidx":
            f.seek(pos + header)
            version = f.read(1)[0]
            f.read(3)
            f.read(8)  # reference_ID, timescale
            out["sidx_timescale"] = struct.unpack(">I", f.read(4))[0]
            if version == 0:
                f.read(4)
                out["sidx_earliest_presentation_time"] = struct.unpack(">I", f.read(4))[0]
            else:
                f.read(8)
                out["sidx_earliest_presentation_time"] = struct.unpack(">Q", f.read(8))[0]

        elif typ in CONTAINERS:
            walk(f, pos + header, box_end, depth + 1, out, current)


def analyze(path: Path) -> dict:
    size = path.stat().st_size
    out: dict = {
        "file": str(path),
        "size_bytes": size,
        "boxes": [],
        "tracks": [],
        "mvhd": None,
    }
    with path.open("rb") as f:
        top = list(read_boxes(f, 0, size))
        out["top_level"] = [typ.decode("latin-1", "replace") for typ, *_ in top]

        # ftyp major brand
        for typ, pos, box_end, header in top:
            if typ == b"ftyp":
                f.seek(pos + header)
                out["major_brand"] = f.read(4).decode("latin-1", "replace").strip()

        walk(f, 0, size, 0, out, {})

    fragmented = "moof" in out["top_level"]
    movie_seconds = (out.get("mvhd") or {}).get("seconds")
    elst_issues = []
    for track in out["tracks"]:
        elst = track.get("elst")
        if not elst:
            continue
        for entry in elst["entries"]:
            if entry["media_time"] == -1:
                elst_issues.append(f"track {track['track']}: empty edit (media_time=-1)")
            elif entry["media_time"] < 0:
                elst_issues.append(f"track {track['track']}: negative media_time {entry['media_time']}")

    if movie_seconds and movie_seconds > 0:
        verdict = "ok"
        detail = f"mvhd declares {movie_seconds:.3f}s"
    elif fragmented and out.get("mehd_duration"):
        verdict = "fragmented_mehd_only"
        detail = "empty mvhd.duration; true length only in mvex/mehd"
    elif fragmented:
        verdict = "no_span"
        detail = "fragmented with empty mvhd and no mehd — span NOT derivable from the moov"
    else:
        verdict = "no_span"
        detail = "mvhd.duration is 0/absent and the file is not fragmented"

    out["verdict"] = verdict
    out["verdict_detail"] = detail
    out["fragmented"] = fragmented
    out["elst_issues"] = elst_issues
    out.pop("boxes", None)  # noisy; top_level + tracks tell the story
    return out


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print(__doc__)
        return 2
    for arg in argv[1:]:
        path = Path(arg)
        if not path.exists():
            print(json.dumps({"file": arg, "error": "not found"}))
            continue
        try:
            print(json.dumps(analyze(path), indent=2))
        except Exception as exc:  # malformed box tree is itself the finding
            print(json.dumps({"file": arg, "error": f"{type(exc).__name__}: {exc}"}, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
