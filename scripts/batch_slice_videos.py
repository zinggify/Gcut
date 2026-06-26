#!/usr/bin/env python3
import argparse
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path


VIDEO_EXTS = {".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi"}
DEFAULT_SCENE_THRESHOLD = "0.18"
MIN_GAP_BETWEEN_CUTS = 0.4
MIN_TAIL_FROM_END = 0.3
TAIL_PULLBACK = 0.05
MIN_SEG_DURATION = 0.3


def run_cmd(args, *, check=True):
    result = subprocess.run(args, text=True, capture_output=True)
    if check and result.returncode != 0:
        cmd = " ".join(str(a) for a in args)
        raise RuntimeError(f"{cmd}\n{result.stderr.strip()}")
    return result


def run_cmd_bytes(args, *, check=True):
    result = subprocess.run(args, capture_output=True)
    if check and result.returncode != 0:
        cmd = " ".join(str(a) for a in args)
        stderr = result.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"{cmd}\n{stderr}")
    return result


def probe_json(ffprobe, source):
    result = run_cmd(
        [
            ffprobe,
            "-v",
            "error",
            "-show_entries",
            "format=duration:stream=codec_type",
            "-of",
            "json",
            str(source),
        ]
    )
    return json.loads(result.stdout)


def duration_and_audio(ffprobe, source):
    data = probe_json(ffprobe, source)
    duration = float(data.get("format", {}).get("duration") or 0)
    has_audio = any(s.get("codec_type") == "audio" for s in data.get("streams", []))
    if not math.isfinite(duration) or duration <= 0:
        raise RuntimeError("时长解析失败")
    return duration, has_audio


def detect_raw_cuts(ffmpeg, source, threshold):
    result = run_cmd(
        [
            ffmpeg,
            "-hide_banner",
            "-nostats",
            "-i",
            str(source),
            "-vf",
            f"select='gt(scene,{threshold})',showinfo",
            "-f",
            "null",
            "-",
        ]
    )
    cuts = []
    for line in result.stderr.splitlines():
        idx = line.find("pts_time:")
        if idx < 0:
            continue
        rest = line[idx + len("pts_time:") :]
        token = []
        for ch in rest:
            if ch.isdigit() or ch in ".-":
                token.append(ch)
            else:
                break
        try:
            cuts.append(float("".join(token)))
        except ValueError:
            pass
    cuts.sort()
    return cuts


def detect_segments(ffmpeg, source, duration, threshold):
    raw_cuts = detect_raw_cuts(ffmpeg, source, threshold)
    cuts = [0.0]
    for cut in raw_cuts:
        if cut - cuts[-1] < MIN_GAP_BETWEEN_CUTS:
            continue
        if duration - cut < MIN_TAIL_FROM_END:
            continue
        cuts.append(cut)
    cuts.append(duration)

    segments = []
    for i in range(len(cuts) - 1):
        start = cuts[i]
        end = cuts[i + 1]
        is_last = i + 2 == len(cuts)
        if not is_last:
            end = max(end - TAIL_PULLBACK, start + MIN_SEG_DURATION)
        if end - start >= MIN_SEG_DURATION:
            segments.append((start, end))
    return segments


def merge_short_segments(segments, min_output_duration):
    if min_output_duration <= 0:
        return segments

    merged = []
    pending_start = None
    pending_end = None

    for start, end in segments:
        if pending_start is None:
            pending_start = start
        pending_end = end

        if pending_end - pending_start >= min_output_duration:
            merged.append((pending_start, pending_end))
            pending_start = None
            pending_end = None

    if pending_start is not None and pending_end is not None:
        if merged and pending_end - pending_start < min_output_duration:
            previous_start, _ = merged[-1]
            merged[-1] = (previous_start, pending_end)
        else:
            merged.append((pending_start, pending_end))

    return merged


def extract_rgb_frame(ffmpeg, source, timestamp, width=160, height=90):
    result = run_cmd_bytes(
        [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            format_time(timestamp),
            "-i",
            str(source),
            "-frames:v",
            "1",
            "-vf",
            f"scale={width}:{height}:flags=bilinear,format=rgb24",
            "-f",
            "rawvideo",
            "-",
        ]
    )
    expected = width * height * 3
    if len(result.stdout) < expected:
        raise RuntimeError("抽帧结果为空")
    return result.stdout[:expected], width, height


def median_channel(values):
    values.sort()
    return values[len(values) // 2]


def estimate_border_color(frame, width, height):
    border = 5
    rs = []
    gs = []
    bs = []
    for y in range(height):
        for x in range(width):
            if x >= border and x < width - border and y >= border and y < height - border:
                continue
            i = (y * width + x) * 3
            rs.append(frame[i])
            gs.append(frame[i + 1])
            bs.append(frame[i + 2])
    return median_channel(rs), median_channel(gs), median_channel(bs)


def logo_like_frame(args, frame, width, height):
    bg = estimate_border_color(frame, width, height)
    threshold_sq = args.logo_bg_threshold * args.logo_bg_threshold
    total = width * height
    content = 0
    min_x = width
    min_y = height
    max_x = -1
    max_y = -1

    for y in range(height):
        row = y * width * 3
        for x in range(width):
            i = row + x * 3
            dr = frame[i] - bg[0]
            dg = frame[i + 1] - bg[1]
            db = frame[i + 2] - bg[2]
            if dr * dr + dg * dg + db * db > threshold_sq:
                content += 1
                if x < min_x:
                    min_x = x
                if y < min_y:
                    min_y = y
                if x > max_x:
                    max_x = x
                if y > max_y:
                    max_y = y

    content_ratio = content / total
    bg_ratio = 1.0 - content_ratio
    if content == 0:
        return True, {"bgRatio": 1.0, "contentRatio": 0.0, "bboxRatio": 0.0}

    bbox_area = (max_x - min_x + 1) * (max_y - min_y + 1)
    bbox_ratio = bbox_area / total
    is_logo = (
        bg_ratio >= args.logo_bg_ratio
        and content_ratio <= args.logo_content_ratio
        and bbox_ratio <= args.logo_bbox_ratio
    )
    return is_logo, {
        "bgRatio": round(bg_ratio, 4),
        "contentRatio": round(content_ratio, 4),
        "bboxRatio": round(bbox_ratio, 4),
    }


def is_logo_segment(args, source, start, end):
    if not args.skip_logo:
        return False, None
    duration = end - start
    if duration > args.logo_max_duration:
        return False, None
    timestamp = start + duration * 0.5
    frame, width, height = extract_rgb_frame(args.ffmpeg, source, timestamp)
    is_logo, metrics = logo_like_frame(args, frame, width, height)
    return is_logo, metrics


def format_time(sec):
    return f"{sec:.3f}"


def secs_to_ms(sec):
    return int(max(0.0, sec) * 1000)


def unique_path(directory, stem, ext):
    candidate = directory / f"{stem}.{ext}"
    if not candidate.exists():
        return candidate
    i = 2
    while True:
        candidate = directory / f"{stem}-{i}.{ext}"
        if not candidate.exists():
            return candidate
        i += 1


def export_mp4(ffmpeg, source, start, end, width, crf, preset, include_audio, out_path):
    pre_roll = 5.0
    head = max(start - pre_roll, 0.0)
    trim_start = start - head
    trim_end = end - head

    if include_audio:
        filter_complex = (
            f"[0:v]trim={format_time(trim_start)}:{format_time(trim_end)},"
            f"setpts=PTS-STARTPTS,scale={width}:-2:flags=lanczos[v];"
            f"[0:a]atrim={format_time(trim_start)}:{format_time(trim_end)},"
            "asetpts=PTS-STARTPTS[a]"
        )
    else:
        filter_complex = (
            f"[0:v]trim={format_time(trim_start)}:{format_time(trim_end)},"
            f"setpts=PTS-STARTPTS,scale={width}:-2:flags=lanczos[v]"
        )

    args = [
        ffmpeg,
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-hwaccel",
        "none",
        "-fflags",
        "+genpts+discardcorrupt",
        "-ss",
        format_time(head),
        "-i",
        str(source),
        "-filter_complex",
        filter_complex,
        "-map",
        "[v]",
    ]
    if include_audio:
        args.extend(["-map", "[a]"])
    else:
        args.append("-an")
    args.extend(
        [
            "-c:v",
            "libx264",
            "-crf",
            str(crf),
            "-preset",
            preset,
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
        ]
    )
    if include_audio:
        args.extend(["-c:a", "aac", "-b:a", "192k"])
    args.append(str(out_path))

    result = run_cmd(args, check=False)
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip())


def discover_sources(input_dir, output_root):
    input_dir = input_dir.resolve()
    output_root = output_root.resolve()
    files = []
    for root, dirnames, filenames in os.walk(input_dir):
        root_path = Path(root)
        kept_dirs = []
        for dirname in dirnames:
            child = (root_path / dirname).resolve()
            if dirname.startswith("切片文件"):
                continue
            try:
                child.relative_to(output_root)
                continue
            except ValueError:
                pass
            kept_dirs.append(dirname)
        dirnames[:] = kept_dirs

        for filename in sorted(filenames):
            path = root_path / filename
            if path.suffix.lower() in VIDEO_EXTS:
                files.append(path)
    files.sort()
    return files


def safe_folder_name(name):
    return re.sub(r"[:/]+", "_", name).strip() or "video"


def output_dir_for(args, source):
    rel_parent = source.parent.relative_to(args.input_dir)
    return args.output_root / rel_parent / safe_folder_name(source.stem)


def sha256_file(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def build_duplicate_map(sources, reference_sources=None):
    reference_sources = reference_sources or []
    by_size = {}
    for source in reference_sources:
        try:
            size = source.stat().st_size
        except OSError:
            continue
        by_size.setdefault(size, []).append((True, source))
    for source in sources:
        try:
            size = source.stat().st_size
        except OSError:
            continue
        by_size.setdefault(size, []).append((False, source))

    duplicate_of = {}
    for same_size_entries in by_size.values():
        same_size = sorted(same_size_entries, key=lambda item: (not item[0], str(item[1])))
        if len(same_size) < 2:
            continue
        by_hash = {}
        for is_reference, source in same_size:
            digest = sha256_file(source)
            if digest in by_hash:
                if not is_reference:
                    duplicate_of[source] = by_hash[digest]
            else:
                by_hash[digest] = source
    return duplicate_of


def write_manifest(path, entry):
    with path.open("a", encoding="utf-8") as f:
        f.write(json.dumps(entry, ensure_ascii=False) + "\n")


def clear_directory(path):
    if not path.exists():
        return
    for child in path.iterdir():
        if child.is_dir() and not child.is_symlink():
            shutil.rmtree(child)
        else:
            child.unlink()


def process_duplicate(args, source, duplicate_of, index, total):
    out_dir = output_dir_for(args, source)
    out_dir.mkdir(parents=True, exist_ok=True)
    if args.clear_duplicate_output:
        try:
            out_dir.resolve().relative_to(args.output_root.resolve())
        except ValueError:
            raise RuntimeError(f"拒绝清空非输出目录: {out_dir}")
        clear_directory(out_dir)
    write_manifest(
        args.output_root / "manifest.jsonl",
        {
            "source": str(source),
            "output_dir": str(out_dir),
            "duplicate": True,
            "duplicate_of": str(duplicate_of),
            "segments": 0,
            "exported": 0,
            "skipped": 1,
            "warnings": [],
            "errors": [],
        },
    )
    print(
        f"[{index}/{total}] 重复跳过: {source.name} -> {duplicate_of.name}",
        flush=True,
    )
    return 0, 1, 0


def process_source(args, source, index, total):
    out_dir = output_dir_for(args, source)
    out_dir.mkdir(parents=True, exist_ok=True)

    manifest = args.output_root / "manifest.jsonl"
    started = time.time()
    print(f"[{index}/{total}] 检测: {source.name}", flush=True)

    duration, has_audio = duration_and_audio(args.ffprobe, source)
    raw_segments = detect_segments(args.ffmpeg, source, duration, args.threshold)
    kept_segments = []
    logo_skipped = 0
    logo_checks_failed = []
    for seg_index, (start, end) in enumerate(raw_segments, start=1):
        try:
            logo_like, _metrics = is_logo_segment(args, source, start, end)
        except Exception as exc:
            logo_like = False
            logo_checks_failed.append(f"段 #{seg_index:02d}: {exc}")
        if logo_like:
            logo_skipped += 1
            continue
        kept_segments.append((start, end))

    segments = merge_short_segments(kept_segments, args.min_output_duration)
    print(
        f"[{index}/{total}] 导出: {source.name} -> 原始 {len(raw_segments)} 段"
        f" / 去logo {logo_skipped} 段 / 合并为 {len(segments)} 段"
        f" / {'带音频' if has_audio else '无音频'}",
        flush=True,
    )

    exported = 0
    skipped = 0
    errors = []
    for seg_index, (start, end) in enumerate(segments, start=1):
        stem = f"{source.stem}__t{secs_to_ms(start)}-{secs_to_ms(end)}"
        existing = list(out_dir.glob(f"{stem}*.mp4"))
        if args.resume and existing:
            skipped += 1
            continue

        out_path = unique_path(out_dir, stem, "mp4")
        try:
            export_mp4(
                args.ffmpeg,
                source,
                start,
                end,
                args.width,
                args.crf,
                args.preset,
                has_audio,
                out_path,
            )
            exported += 1
        except Exception as exc:
            errors.append(f"段 #{seg_index:02d} {start:.3f}-{end:.3f}: {exc}")

    write_manifest(
        manifest,
        {
            "source": str(source),
            "output_dir": str(out_dir),
            "duration": duration,
            "raw_segments": len(raw_segments),
            "logo_skipped": logo_skipped,
            "segments": len(segments),
            "exported": exported,
            "skipped": skipped,
            "warnings": logo_checks_failed,
            "errors": errors,
            "seconds": round(time.time() - started, 2),
        },
    )
    if errors:
        print(f"[{index}/{total}] 完成但有错误: {source.name} / {len(errors)} 个", flush=True)
    else:
        print(f"[{index}/{total}] 完成: {source.name} / 新导出 {exported} / 跳过 {skipped}", flush=True)
    return exported, skipped, len(errors)


def parse_args():
    parser = argparse.ArgumentParser(description="Batch scene-slice videos into 1280-wide mp4 files.")
    parser.add_argument("input_dir", type=Path)
    parser.add_argument("--output-root", type=Path)
    parser.add_argument("--width", type=int, default=1280)
    parser.add_argument("--threshold", default=os.environ.get("GIFCUT_SCENE_THRESHOLD", DEFAULT_SCENE_THRESHOLD))
    parser.add_argument("--quality", choices=["high", "standard", "small"], default="standard")
    parser.add_argument("--min-output-duration", type=float, default=0.0)
    parser.add_argument("--skip-logo", action=argparse.BooleanOptionalAction, default=False)
    parser.add_argument("--logo-max-duration", type=float, default=4.0)
    parser.add_argument("--logo-bg-ratio", type=float, default=0.82)
    parser.add_argument("--logo-content-ratio", type=float, default=0.16)
    parser.add_argument("--logo-bbox-ratio", type=float, default=0.55)
    parser.add_argument("--logo-bg-threshold", type=float, default=34.0)
    parser.add_argument("--skip-duplicates", action=argparse.BooleanOptionalAction, default=False)
    parser.add_argument("--duplicate-reference-dir", type=Path, action="append", default=[])
    parser.add_argument("--clear-duplicate-output", action=argparse.BooleanOptionalAction, default=False)
    parser.add_argument("--resume", action=argparse.BooleanOptionalAction, default=True)
    parser.add_argument("--ffmpeg", default="ffmpeg")
    parser.add_argument("--ffprobe", default="ffprobe")
    parser.add_argument("--limit", type=int, default=0)
    ns = parser.parse_args()
    ns.input_dir = ns.input_dir.resolve()
    ns.output_root = (ns.output_root or (ns.input_dir / "切片文件")).resolve()
    quality = {
        "high": (18, "slow"),
        "standard": (23, "medium"),
        "small": (28, "medium"),
    }[ns.quality]
    ns.crf, ns.preset = quality
    return ns


def main():
    args = parse_args()
    if not args.input_dir.is_dir():
        print(f"输入目录不存在: {args.input_dir}", file=sys.stderr)
        return 2
    args.output_root.mkdir(parents=True, exist_ok=True)
    sources = discover_sources(args.input_dir, args.output_root)
    if args.limit:
        sources = sources[: args.limit]
    print(f"输入目录: {args.input_dir}", flush=True)
    print(f"输出目录: {args.output_root}", flush=True)
    print(f"视频数量: {len(sources)}", flush=True)
    print(
        "参数: "
        f"width={args.width}, threshold={args.threshold}, quality={args.quality}, "
        f"min_output_duration={args.min_output_duration}, skip_logo={args.skip_logo}, "
        f"skip_duplicates={args.skip_duplicates}, resume={args.resume}",
        flush=True,
    )
    duplicate_of = {}
    if args.skip_duplicates:
        print("重复检测: 按文件大小分组后计算内容指纹", flush=True)
        reference_sources = []
        for ref_dir in args.duplicate_reference_dir:
            ref_dir = ref_dir.resolve()
            if not ref_dir.is_dir():
                print(f"重复引用目录不存在，跳过: {ref_dir}", flush=True)
                continue
            refs = discover_sources(ref_dir, args.output_root)
            reference_sources.extend(refs)
            print(f"重复引用目录: {ref_dir} / 视频 {len(refs)} 个", flush=True)
        duplicate_of = build_duplicate_map(sources, reference_sources)
        print(f"重复视频: {len(duplicate_of)} 个将建空文件夹并跳过", flush=True)

    total_exported = 0
    total_skipped = 0
    total_errors = 0
    for i, source in enumerate(sources, start=1):
        try:
            if source in duplicate_of:
                exported, skipped, errors = process_duplicate(
                    args, source, duplicate_of[source], i, len(sources)
                )
            else:
                exported, skipped, errors = process_source(args, source, i, len(sources))
            total_exported += exported
            total_skipped += skipped
            total_errors += errors
        except Exception as exc:
            total_errors += 1
            write_manifest(
                args.output_root / "manifest.jsonl",
                {
                    "source": str(source),
                    "output_dir": None,
                    "segments": 0,
                    "exported": 0,
                    "skipped": 0,
                    "errors": [str(exc)],
                },
            )
            print(f"[{i}/{len(sources)}] 失败: {source.name}: {exc}", flush=True)

    print(
        f"全部完成: 新导出 {total_exported} / 跳过 {total_skipped} / 错误 {total_errors}",
        flush=True,
    )
    return 1 if total_errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
