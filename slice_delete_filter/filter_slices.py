#!/usr/bin/env python3
"""Copy suspected low-value slice clips into a review folder.

This implements the rules summarized in:
  /Users/zyy/Downloads/切片/5星/_分析/删除标准.md

The script is intentionally conservative about the filesystem:
it never deletes source clips. It copies candidates into an output folder and
writes enough provenance for a human review round.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import re
import shutil
import subprocess
import time
from collections import Counter
from io import BytesIO
from pathlib import Path
from typing import Any

import numpy as np
import open_clip
import torch
from PIL import Image, ImageStat
from sklearn.cluster import KMeans


DEFAULT_INPUT_ROOT = Path(
    "/Users/zyy/Downloads/切片/work/切片文件_合并短片_去Logo_去重"
)
DEFAULT_OUTPUT_NAME = "0000待删除_按标准复制"
DEFAULT_STANDARD_MD = Path("/Users/zyy/Downloads/切片/5星/_分析/删除标准.md")
DEFAULT_REFERENCE_NPZ = Path(
    "/Users/zyy/context-infra/adhoc_jobs/slice_filter_phase1/data/embeddings_full.npz"
)
DEFAULT_CLUSTER_JSON = Path(
    "/Users/zyy/context-infra/adhoc_jobs/slice_filter_phase1/data/cluster_grids/full_clusters.json"
)

MODEL_NAME = "ViT-L-14"
PRETRAINED = "laion2b_s32b_b82k"

SEGMENT_RE = re.compile(r"__t(?P<start>\d+)-(?P<end>\d+)(?:-\d+)?\.mp4$")


RANK_LABELS = {
    1: "汽车产品手册式 hero / 外观镜头",
    2: "3D 卡通 / 中国 IP / 游戏感角色",
    3: "蓝绿色珠宝 + 晚礼服纯实拍",
    4: "CG 小动物 / 卡通角色",
    5: "汽车内饰 / 概念车局部展示",
    6: "GMC 式越野 / 俯瞰产品展示",
    7: "黑场 / 片头片尾字幕 / 技术性废帧",
    8: "日系动漫线稿 / 动画 MV",
    9: "LV 白桦林秀场同质化环境镜头",
    10: "LV 灰地孤独走人同质化远景",
    11: "写实人物剧情段但表现不足",
    12: "抽象艺术过场 / 动画过场",
    13: "Google I/O 式 3D 卡通方块",
    14: "旅行逆光人物剪影 / 通用美图",
    15: "汽车 UI / 驾驶舱局部",
    16: "模糊低光人物 / 记录式运动",
    17: "苹果发布会风产品 hero shot / 已重复",
    18: "暖色调室内人物剧情",
    19: "梦境 / 紫色奇幻 / IP 动画场景",
    20: "黑底反射 + 模糊运动",
}

OVERALL_REJECT_RANKS = {1, 2, 4, 5, 6, 7, 8, 12, 13, 15, 17, 19}
SUBJECTIVE_RANKS = {3, 9, 10, 11, 14, 16, 18, 20}

ANIMATION_KEYWORDS = [
    "anime",
    "animation",
    "cartoon",
    "game",
    "genshin",
    "disney",
    "pokemon",
    "pokémon",
    "pop mart",
    "popmart",
    "明日方舟",
    "暖暖",
    "泡泡玛特",
    "宝可梦",
    "动画",
    "动漫",
    "手游",
]

TECHNICAL_KEYWORDS = [
    "credit",
    "credits",
    "directed by",
    "production notes",
    "cast",
    "字幕",
    "片尾",
    "片头",
]


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Copy slice clips that match the learned delete standard."
    )
    parser.add_argument("--input-root", type=Path, default=DEFAULT_INPUT_ROOT)
    parser.add_argument("--output-root", type=Path)
    parser.add_argument("--standard-md", type=Path, default=DEFAULT_STANDARD_MD)
    parser.add_argument("--reference-npz", type=Path, default=DEFAULT_REFERENCE_NPZ)
    parser.add_argument("--cluster-json", type=Path, default=DEFAULT_CLUSTER_JSON)
    parser.add_argument("--manifest", type=Path)
    parser.add_argument("--ffmpeg", default="/opt/homebrew/bin/ffmpeg")
    parser.add_argument("--ffprobe", default="/opt/homebrew/bin/ffprobe")
    parser.add_argument("--batch", type=int, default=24)
    parser.add_argument("--checkpoint-every", type=int, default=100)
    parser.add_argument("--frame-timeout", type=float, default=20.0)
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--rebuild-cache", action="store_true")
    parser.add_argument(
        "--copy-review-band",
        action=argparse.BooleanOptionalAction,
        default=False,
        help="Also copy weaker 0.20-0.35 distance review-band matches.",
    )
    return parser.parse_args()


def log(message: str) -> None:
    print(message, flush=True)


def is_relative_to(path: Path, parent: Path) -> bool:
    try:
        path.resolve().relative_to(parent.resolve())
        return True
    except ValueError:
        return False


def discover_clips(input_root: Path, output_root: Path, limit: int = 0) -> list[Path]:
    clips: list[Path] = []
    for path in sorted(input_root.rglob("*.mp4")):
        if not path.is_file():
            continue
        if is_relative_to(path, output_root):
            continue
        if any(part.startswith("0000待删除") for part in path.parts):
            continue
        clips.append(path)
        if limit and len(clips) >= limit:
            break
    return clips


def run_subprocess(args: list[str], timeout: float) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(args, capture_output=True, timeout=timeout)


def probe_duration(ffprobe: str, path: Path, timeout: float = 10.0) -> float:
    try:
        result = run_subprocess(
            [
                ffprobe,
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(path),
            ],
            timeout=timeout,
        )
        if result.returncode == 0:
            text = result.stdout.decode("utf-8", errors="replace").strip()
            value = float(text)
            if np.isfinite(value) and value > 0:
                return value
    except Exception:
        return 0.0
    return 0.0


def extract_frame_with_ffmpeg(
    ffmpeg: str,
    ffprobe: str,
    path: Path,
    timeout: float,
) -> tuple[Image.Image, float]:
    duration = probe_duration(ffprobe, path)
    target = max(duration * 0.5, 0.0)
    attempts = [target]
    if target > 1.0:
        attempts.append(0.5)
    else:
        attempts.append(0.0)

    last_error = ""
    for ts in attempts:
        args = [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            f"{ts:.3f}",
            "-i",
            str(path),
            "-frames:v",
            "1",
            "-vf",
            "scale=320:-2:flags=bilinear",
            "-f",
            "image2pipe",
            "-vcodec",
            "png",
            "-",
        ]
        try:
            result = run_subprocess(args, timeout=timeout)
        except subprocess.TimeoutExpired:
            last_error = f"ffmpeg timeout at {ts:.3f}s"
            continue
        if result.returncode != 0:
            last_error = result.stderr.decode("utf-8", errors="replace").strip()
            continue
        try:
            return Image.open(BytesIO(result.stdout)).convert("RGB"), duration
        except Exception as exc:
            last_error = str(exc)
    raise RuntimeError(f"无法抽帧: {last_error}")


def frame_metrics(image: Image.Image) -> dict[str, float]:
    small = image.resize((96, 54), Image.Resampling.BILINEAR).convert("RGB")
    arr = np.asarray(small).astype(np.float32) / 255.0
    gray = arr.mean(axis=2)
    stat = ImageStat.Stat(small)
    channel_std = float(np.mean(stat.stddev) / 255.0)
    brightness = float(gray.mean())
    contrast = float(gray.std())

    # Fraction of pixels that differ from the border-estimated background.
    border = np.concatenate(
        [arr[0, :, :], arr[-1, :, :], arr[:, 0, :], arr[:, -1, :]], axis=0
    )
    bg = np.median(border, axis=0)
    diff = np.linalg.norm(arr - bg, axis=2)
    content_ratio = float((diff > 0.16).mean())
    return {
        "brightness": round(brightness, 4),
        "contrast": round(contrast, 4),
        "channel_std": round(channel_std, 4),
        "content_ratio": round(content_ratio, 4),
    }


def load_clip_model():
    device = "mps" if torch.backends.mps.is_available() else "cpu"
    log(f"[model] loading {MODEL_NAME}/{PRETRAINED} on {device}")
    model, _, preprocess = open_clip.create_model_and_transforms(
        MODEL_NAME, pretrained=PRETRAINED
    )
    model.eval().to(device)
    return model, preprocess, device


def embed_clips(
    clips: list[Path],
    cache_path: Path,
    batch_size: int,
    rebuild_cache: bool,
    ffmpeg: str,
    ffprobe: str,
    frame_timeout: float,
    checkpoint_every: int,
) -> dict[str, Any]:
    expected_paths = [str(p) for p in clips]
    embeddings = np.zeros((len(clips), 768), dtype=np.float32)
    durations = np.zeros(len(clips), dtype=np.float32)
    brightness = np.zeros(len(clips), dtype=np.float32)
    contrast = np.zeros(len(clips), dtype=np.float32)
    content_ratio = np.zeros(len(clips), dtype=np.float32)
    completed = np.zeros(len(clips), dtype=bool)
    failures: list[dict[str, str]] = []

    if cache_path.exists() and not rebuild_cache:
        data = np.load(cache_path, allow_pickle=True)
        cached_paths = [str(x) for x in data["paths"]]
        if cached_paths == expected_paths:
            embeddings = data["embeddings"].astype(np.float32)
            durations = data["duration_s"].astype(np.float32)
            brightness = data["brightness"].astype(np.float32)
            contrast = data["contrast"].astype(np.float32)
            content_ratio = data["content_ratio"].astype(np.float32)
            if "completed" in data.files:
                completed = data["completed"].astype(bool)
            else:
                completed = np.linalg.norm(embeddings, axis=1) > 0
            if "failures" in data.files:
                failures = [
                    json.loads(str(x))
                    for x in data["failures"]
                    if str(x).strip()
                ]
            if completed.all():
                log(f"[cache] reuse {cache_path}")
                return {
                    "embeddings": embeddings,
                    "paths": cached_paths,
                    "duration_s": durations,
                    "brightness": brightness,
                    "contrast": contrast,
                    "content_ratio": content_ratio,
                }
            log(f"[cache] resume {int(completed.sum())}/{len(clips)} from {cache_path}")
        else:
            log("[cache] input list changed; rebuilding target embeddings")

    model, preprocess, device = load_clip_model()
    batch_tensors: list[torch.Tensor] = []
    batch_indices: list[int] = []
    started = time.time()

    def save_checkpoint() -> None:
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        np.savez(
            cache_path,
            embeddings=embeddings,
            paths=np.array(expected_paths),
            duration_s=durations,
            brightness=brightness,
            contrast=contrast,
            content_ratio=content_ratio,
            completed=completed,
            failures=np.array([json.dumps(f, ensure_ascii=False) for f in failures]),
        )

    def flush() -> None:
        if not batch_tensors:
            return
        with torch.no_grad():
            x = torch.stack(batch_tensors).to(device)
            feats = model.encode_image(x)
            feats = feats / feats.norm(dim=-1, keepdim=True)
            out = feats.cpu().float().numpy()
        for row, idx in enumerate(batch_indices):
            embeddings[idx] = out[row]
            completed[idx] = True
        batch_tensors.clear()
        batch_indices.clear()

    for i, clip in enumerate(clips):
        if completed[i]:
            continue
        try:
            image, duration = extract_frame_with_ffmpeg(
                ffmpeg, ffprobe, clip, frame_timeout
            )
            metrics = frame_metrics(image)
            durations[i] = duration
            brightness[i] = metrics["brightness"]
            contrast[i] = metrics["contrast"]
            content_ratio[i] = metrics["content_ratio"]
            batch_tensors.append(preprocess(image))
            batch_indices.append(i)
        except Exception as exc:
            failures.append({"path": str(clip), "error": str(exc)})
            durations[i] = probe_duration(ffprobe, clip)
            batch_tensors.append(torch.zeros(3, 224, 224))
            batch_indices.append(i)

        if len(batch_tensors) >= batch_size:
            flush()
        if (i + 1) % checkpoint_every == 0:
            flush()
            save_checkpoint()

        done = i + 1
        if done % 200 == 0 or done == len(clips):
            elapsed = time.time() - started
            remaining = int((~completed).sum())
            processed_now = max(1, done - int(completed[:done].sum() == 0))
            rate = max(0.001, int(completed.sum()) / elapsed) if elapsed else 0.001
            eta = remaining / rate if rate else 0.0
            log(
                f"[embed] {int(completed.sum())}/{len(clips)} "
                f"({rate:.1f}/s, ETA {eta/60:.1f}m)"
            )

    flush()
    save_checkpoint()
    if failures:
        (cache_path.parent / "embedding_failures.jsonl").write_text(
            "\n".join(json.dumps(f, ensure_ascii=False) for f in failures) + "\n",
            encoding="utf-8",
        )
    log(f"[cache] wrote {cache_path}")
    return {
        "embeddings": embeddings,
        "paths": [str(p) for p in clips],
        "duration_s": durations,
        "brightness": brightness,
        "contrast": contrast,
        "content_ratio": content_ratio,
    }


def normalize_rows(array: np.ndarray) -> np.ndarray:
    return array / (np.linalg.norm(array, axis=1, keepdims=True) + 1e-9)


def load_reference(reference_npz: Path, cluster_json: Path) -> dict[str, Any]:
    ref = np.load(reference_npz, allow_pickle=True)
    emb = normalize_rows(ref["embeddings"].astype(np.float32))
    is_deleted = ref["is_deleted"].astype(bool)
    paths = np.array([str(x) for x in ref["paths"]])
    duration = ref["duration_s"].astype(np.float32)

    deleted_emb = emb[is_deleted]
    log(f"[ref] embeddings={emb.shape}, deleted={len(deleted_emb)}, keep={int((~is_deleted).sum())}")

    os.environ.setdefault("LOKY_MAX_CPU_COUNT", str(os.cpu_count() or 4))
    km = KMeans(n_clusters=20, random_state=42, n_init=10)
    labels = km.fit_predict(deleted_emb)
    centers = normalize_rows(km.cluster_centers_.astype(np.float32))

    clusters = json.loads(cluster_json.read_text(encoding="utf-8"))
    rank_by_cid: dict[int, int] = {}
    info_by_cid: dict[int, dict[str, Any]] = {}
    for rank, item in enumerate(clusters, start=1):
        cid = int(item["cluster_id"])
        rank_by_cid[cid] = rank
        item = dict(item)
        item["rank"] = rank
        item["label"] = RANK_LABELS.get(rank, f"删除簇 rank {rank:02d}")
        info_by_cid[cid] = item

    return {
        "embeddings": emb,
        "deleted_embeddings": deleted_emb,
        "keep_embeddings": emb[~is_deleted],
        "paths": paths,
        "deleted_paths": paths[is_deleted],
        "keep_paths": paths[~is_deleted],
        "duration_s": duration,
        "centers": centers,
        "labels": labels,
        "rank_by_cid": rank_by_cid,
        "info_by_cid": info_by_cid,
    }


def cluster_threshold(rank: int, d_keep: float) -> float:
    if rank in OVERALL_REJECT_RANKS and d_keep >= 0.15:
        return 0.20
    if rank in OVERALL_REJECT_RANKS:
        return 0.18
    if d_keep >= 0.15:
        return 0.18
    if d_keep >= 0.08:
        return 0.165
    return 0.145


def review_threshold(rank: int) -> float:
    return 0.35 if rank in OVERALL_REJECT_RANKS else 0.25


def parse_segment_from_name(path: Path) -> tuple[float | None, float | None]:
    match = SEGMENT_RE.search(path.name)
    if not match:
        return None, None
    return int(match.group("start")) / 1000.0, int(match.group("end")) / 1000.0


def latest_manifest_entries(manifest_path: Path | None) -> dict[Path, dict[str, Any]]:
    if not manifest_path or not manifest_path.exists():
        return {}
    latest: dict[str, dict[str, Any]] = {}
    for line in manifest_path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        try:
            entry = json.loads(line)
        except json.JSONDecodeError:
            continue
        source = entry.get("source")
        if source:
            latest[source] = entry

    by_output_dir: dict[Path, dict[str, Any]] = {}
    for entry in latest.values():
        out = entry.get("output_dir")
        if out:
            by_output_dir[Path(out).resolve()] = entry
    return by_output_dir


def hard_rule_reasons(path: Path, duration: float, metrics: dict[str, float]) -> list[str]:
    text = str(path).lower()
    reasons = []
    if any(k.lower() in text for k in ANIMATION_KEYWORDS):
        reasons.append("硬规则: 动漫/卡通/IP/手游关键词")
    if any(k.lower() in text for k in TECHNICAL_KEYWORDS):
        reasons.append("硬规则: 片头片尾/字幕/制作信息关键词")
    if duration >= 30 and metrics["brightness"] < 0.08 and metrics["contrast"] < 0.08:
        reasons.append("硬规则: 长时长暗场/低信息技术段")
    if metrics["brightness"] < 0.025 and metrics["contrast"] < 0.025:
        reasons.append("硬规则: 近似黑场")
    if metrics["content_ratio"] < 0.025 and metrics["contrast"] < 0.035:
        reasons.append("硬规则: 近似纯色/低内容帧")
    return reasons


def classify_targets(
    clips: list[Path],
    target: dict[str, Any],
    reference: dict[str, Any],
    copy_review_band: bool,
) -> list[dict[str, Any]]:
    emb = normalize_rows(target["embeddings"].astype(np.float32))
    centers = reference["centers"]
    center_sims = emb @ centers.T
    top_cids = center_sims.argmax(axis=1)
    top_sims = center_sims[np.arange(len(emb)), top_cids]

    del_sims = emb @ reference["deleted_embeddings"].T
    keep_sims = emb @ reference["keep_embeddings"].T
    nearest_del_idx = del_sims.argmax(axis=1)
    nearest_keep_idx = keep_sims.argmax(axis=1)

    rows: list[dict[str, Any]] = []
    for i, path in enumerate(clips):
        cid = int(top_cids[i])
        info = reference["info_by_cid"].get(cid, {})
        rank = int(info.get("rank", 0))
        label = info.get("label", f"删除簇 cid={cid}")
        d_keep = float(info.get("d_keep", 0.0))
        sim = float(top_sims[i])
        dist = float(1.0 - sim)
        duration = float(target["duration_s"][i])
        metrics = {
            "brightness": float(target["brightness"][i]),
            "contrast": float(target["contrast"][i]),
            "content_ratio": float(target["content_ratio"][i]),
        }
        hard = hard_rule_reasons(path, duration, metrics)

        threshold = cluster_threshold(rank, d_keep)
        in_delete_band = dist <= threshold
        in_review_band = threshold < dist <= review_threshold(rank)
        decision = ""
        if hard:
            decision = "delete_candidate"
        elif in_delete_band:
            decision = "delete_candidate"
        elif copy_review_band and in_review_band:
            decision = "review_band"

        if not decision:
            continue

        start_s, end_s = parse_segment_from_name(path)
        rows.append(
            {
                "decision": decision,
                "clip_path": str(path),
                "duration_s": round(duration, 3),
                "start_s": start_s,
                "end_s": end_s,
                "cluster_id": cid,
                "cluster_rank": rank,
                "cluster_label": label,
                "cluster_similarity": round(sim, 4),
                "cluster_distance": round(dist, 4),
                "cluster_threshold": round(threshold, 4),
                "cluster_d_keep": round(d_keep, 4),
                "nearest_deleted_similarity": round(float(del_sims[i, nearest_del_idx[i]]), 4),
                "nearest_deleted_path": str(reference["deleted_paths"][nearest_del_idx[i]]),
                "nearest_keep_similarity": round(float(keep_sims[i, nearest_keep_idx[i]]), 4),
                "nearest_keep_path": str(reference["keep_paths"][nearest_keep_idx[i]]),
                "brightness": round(metrics["brightness"], 4),
                "contrast": round(metrics["contrast"], 4),
                "content_ratio": round(metrics["content_ratio"], 4),
                "hard_rules": "；".join(hard),
            }
        )
    return rows


def enrich_with_manifest(rows: list[dict[str, Any]], manifest_map: dict[Path, dict[str, Any]]) -> None:
    for row in rows:
        clip = Path(row["clip_path"])
        entry = manifest_map.get(clip.parent.resolve())
        if entry:
            row["source_video"] = entry.get("source", "")
            row["source_output_dir"] = entry.get("output_dir", "")
            row["source_segments_total"] = entry.get("segments", "")
        else:
            row["source_video"] = ""
            row["source_output_dir"] = ""
            row["source_segments_total"] = ""


def clean_output_root(output_root: Path) -> None:
    if not output_root.exists():
        return
    for child in output_root.iterdir():
        if child.name == "_cache":
            continue
        if child.is_dir() and not child.is_symlink():
            shutil.rmtree(child)
        else:
            child.unlink()


def copy_candidates(rows: list[dict[str, Any]], input_root: Path, output_root: Path) -> None:
    for row in rows:
        src = Path(row["clip_path"])
        rel = src.relative_to(input_root)
        if row["decision"] == "review_band":
            dst = output_root / "000复查弱匹配" / rel
        else:
            dst = output_root / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)
        row["copied_path"] = str(dst)
        row["relative_path"] = str(rel)


def write_csv(rows: list[dict[str, Any]], path: Path) -> None:
    if not rows:
        path.write_text("", encoding="utf-8-sig")
        return
    fieldnames = [
        "decision",
        "relative_path",
        "clip_path",
        "copied_path",
        "source_video",
        "start_s",
        "end_s",
        "duration_s",
        "cluster_rank",
        "cluster_label",
        "cluster_distance",
        "cluster_threshold",
        "cluster_similarity",
        "cluster_d_keep",
        "nearest_deleted_similarity",
        "nearest_deleted_path",
        "nearest_keep_similarity",
        "nearest_keep_path",
        "brightness",
        "contrast",
        "content_ratio",
        "hard_rules",
        "cluster_id",
        "source_output_dir",
        "source_segments_total",
    ]
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)


def write_jsonl(rows: list[dict[str, Any]], path: Path) -> None:
    with path.open("w", encoding="utf-8") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")


def write_report(
    rows: list[dict[str, Any]],
    input_root: Path,
    output_root: Path,
    standard_md: Path,
    total_clips: int,
) -> None:
    by_rank = Counter((r.get("cluster_rank"), r.get("cluster_label")) for r in rows)
    by_project = Counter(Path(r["relative_path"]).parts[0] for r in rows if r.get("relative_path"))
    hard_count = sum(1 for r in rows if r.get("hard_rules"))
    review_count = sum(1 for r in rows if r.get("decision") == "review_band")

    lines = [
        "# 待删除复制筛选报告",
        "",
        f"- 输入目录：`{input_root}`",
        f"- 输出目录：`{output_root}`",
        f"- 删除标准：`{standard_md}`",
        f"- 扫描切片：{total_clips}",
        f"- 复制候选：{len(rows)}",
        f"- 其中硬规则命中：{hard_count}",
        f"- 其中弱匹配复查：{review_count}",
        "",
        "## 按删除标准类型统计",
        "",
    ]
    for (rank, label), count in by_rank.most_common():
        lines.append(f"- rank{int(rank):02d} {label}: {count}")
    lines.extend(["", "## 按项目文件夹统计", ""])
    for project, count in by_project.most_common(40):
        lines.append(f"- {project}: {count}")
    lines.extend(
        [
            "",
            "## 复查说明",
            "",
            "- 原切片没有删除；这里只是复制了一份候选。",
            "- `_审核表.csv` 里有每条候选对应的原片路径和起止时间。",
            "- 如果发现误删，把候选文件名或 CSV 行指出来，可以继续反向修正规则。",
            "",
        ]
    )
    (output_root / "_报告.md").write_text("\n".join(lines), encoding="utf-8")


def write_run_config(args: argparse.Namespace, output_root: Path) -> None:
    config = {
        "input_root": str(args.input_root),
        "output_root": str(output_root),
        "standard_md": str(args.standard_md),
        "reference_npz": str(args.reference_npz),
        "cluster_json": str(args.cluster_json),
        "manifest": str(args.manifest) if args.manifest else "",
        "model": f"{MODEL_NAME}/{PRETRAINED}",
        "copy_review_band": args.copy_review_band,
        "batch": args.batch,
    }
    (output_root / "_运行配置.json").write_text(
        json.dumps(config, ensure_ascii=False, indent=2), encoding="utf-8"
    )


def main() -> int:
    args = parse_args()
    input_root = args.input_root.resolve()
    output_root = (args.output_root or input_root / DEFAULT_OUTPUT_NAME).resolve()
    manifest = (args.manifest or input_root / "manifest.jsonl").resolve()
    args.manifest = manifest

    if not input_root.is_dir():
        raise SystemExit(f"输入目录不存在: {input_root}")
    if not args.standard_md.exists():
        raise SystemExit(f"删除标准不存在: {args.standard_md}")
    if not args.reference_npz.exists():
        raise SystemExit(f"参考 embedding 不存在: {args.reference_npz}")

    output_root.mkdir(parents=True, exist_ok=True)
    cache_path = output_root / "_cache" / "target_embeddings.npz"

    clips = discover_clips(input_root, output_root, args.limit)
    log(f"[scan] clips={len(clips)}")
    if not clips:
        return 0

    target = embed_clips(
        clips,
        cache_path,
        args.batch,
        args.rebuild_cache,
        args.ffmpeg,
        args.ffprobe,
        args.frame_timeout,
        args.checkpoint_every,
    )
    reference = load_reference(args.reference_npz, args.cluster_json)
    rows = classify_targets(clips, target, reference, args.copy_review_band)
    rows.sort(
        key=lambda r: (
            0 if r["decision"] == "delete_candidate" else 1,
            float(r["cluster_distance"]),
            str(r["clip_path"]),
        )
    )

    manifest_map = latest_manifest_entries(manifest)
    enrich_with_manifest(rows, manifest_map)

    log(f"[copy] candidates={len(rows)} -> {output_root}")
    clean_output_root(output_root)
    output_root.mkdir(parents=True, exist_ok=True)
    copy_candidates(rows, input_root, output_root)
    write_csv(rows, output_root / "_审核表.csv")
    write_jsonl(rows, output_root / "_候选明细.jsonl")
    write_report(rows, input_root, output_root, args.standard_md, len(clips))
    write_run_config(args, output_root)

    digest = hashlib.sha1("\n".join(str(p) for p in clips).encode("utf-8")).hexdigest()
    (output_root / "_输入文件列表.sha1").write_text(digest + "\n", encoding="utf-8")

    log("[done]")
    log(f"  copied: {len(rows)}")
    log(f"  csv: {output_root / '_审核表.csv'}")
    log(f"  report: {output_root / '_报告.md'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
