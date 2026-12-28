#!/usr/bin/env python3
"""
matting_engine.py - Portrait alpha matte engine for omnimux-video.

Open-source model: MODNet (Xenova/modnet ONNX, Apache-2.0)
Source: https://huggingface.co/Xenova/modnet

Features:
  - ONNX Runtime with CoreML / CUDA / CPU provider selection
  - Lazy HTTPS-only model download into $DSH_HOME/models/matting (or ~/.dsh/models/matting)
  - Mandatory SHA-256 integrity verification and atomic PID-scoped .part install
  - Exact MODNet preprocessor convention (divisibility=32, mean/std=0.5)
  - Centroid-aligned temporal mask stabilization to suppress frame flicker
  - Outputs grayscale matte video (original pixel compositing and audio muxing happen in FFmpeg)
  - JSON progress / complete events on stdout
"""

from __future__ import annotations

import argparse
import hashlib
import ipaddress
import json
import math
import os
import sys
import time
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

import numpy as np

try:
    import cv2
except ImportError:
    print("[ERROR] OpenCV (cv2) is required. Install with `pip install opencv-python`.", file=sys.stderr)
    sys.exit(1)

try:
    import onnxruntime as ort
except ImportError:
    print("[ERROR] onnxruntime is required. Install with `pip install onnxruntime`.", file=sys.stderr)
    sys.exit(1)


MAX_MODEL_BYTES = 128 * 1024 * 1024
MAX_REDIRECT_HOPS = 5
DOWNLOAD_TIMEOUT_SECONDS = 60
FOREGROUND_FLOOR = 0.15
MAX_FRAME_TRANSLATION = 0.18

MODEL_PRESETS = {
    "fast": {
        "filename": "modnet_quantized.onnx",
        "sha256": "92e49898c3e05a6d7a944fc67a8cb87c4aad754ffb6ebd949528c7d1105fee3a",
        "urls": [
            "https://hf-mirror.com/Xenova/modnet/resolve/main/onnx/model_quantized.onnx",
            "https://huggingface.co/Xenova/modnet/resolve/main/onnx/model_quantized.onnx",
        ],
        "short_edge": 384,
        "max_edge": 512,
    },
    "quality": {
        "filename": "modnet.onnx",
        "sha256": "07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9",
        "urls": [
            "https://hf-mirror.com/Xenova/modnet/resolve/main/onnx/model.onnx",
            "https://huggingface.co/Xenova/modnet/resolve/main/onnx/model.onnx",
        ],
        "short_edge": 512,
        "max_edge": 768,
    },
}


def default_models_dir() -> Path:
    env_dir = os.environ.get("OMNIMUX_MATTING_MODELS_DIR") or os.environ.get("DSH_MATTING_MODELS_DIR")
    if isinstance(env_dir, str) and env_dir.strip():
        return Path(env_dir).expanduser()
    dsh_home = os.environ.get("DSH_HOME")
    if isinstance(dsh_home, str) and dsh_home.strip():
        return Path(dsh_home).expanduser() / "models" / "matting"
    return Path.home() / ".dsh" / "models" / "matting"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _validate_download_url(url: str) -> None:
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme != "https":
        raise ValueError(f"blocked model URL with unsupported scheme: {parsed.scheme!r}")
    if parsed.username or parsed.password:
        raise ValueError("blocked model URL with embedded credentials")
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host or host == "localhost" or host.endswith(".local"):
        raise ValueError(f"blocked model URL host: {host!r}")
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return
    if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast or ip.is_reserved or ip.is_unspecified:
        raise ValueError(f"blocked model redirect to non-public IP: {host!r}")


class _SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    def __init__(self, max_hops: int = MAX_REDIRECT_HOPS):
        super().__init__()
        self._max_hops = max_hops
        self._hops = 0

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        self._hops += 1
        if self._hops > self._max_hops:
            raise ValueError(f"too many redirects (max {self._max_hops})")
        _validate_download_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def ensure_model(model_path: Path, urls: list[str], expected_sha256: str, force: bool = False) -> Path:
    if not force and model_path.is_file() and sha256_file(model_path) == expected_sha256:
        return model_path

    model_path.parent.mkdir(parents=True, exist_ok=True)
    last_err = None
    for url in urls:
        tmp_path = model_path.with_name(f"{model_path.name}.{os.getpid()}.{uuid.uuid4().hex[:8]}.part")
        try:
            _validate_download_url(url)
            print(f"[INFO] Downloading {model_path.name} from {url}", file=sys.stderr)
            opener = urllib.request.build_opener(_SafeRedirectHandler(MAX_REDIRECT_HOPS))
            deadline = time.monotonic() + DOWNLOAD_TIMEOUT_SECONDS
            with opener.open(url, timeout=DOWNLOAD_TIMEOUT_SECONDS) as resp:
                content_len = resp.headers.get("Content-Length") if hasattr(resp, "headers") else None
                if content_len:
                    try:
                        if int(content_len) > MAX_MODEL_BYTES:
                            raise RuntimeError(f"model Content-Length exceeded {MAX_MODEL_BYTES} byte limit")
                    except ValueError:
                        pass
                downloaded = 0
                with tmp_path.open("wb") as out_fh:
                    while True:
                        if time.monotonic() > deadline:
                            raise TimeoutError(f"model download exceeded {DOWNLOAD_TIMEOUT_SECONDS}s deadline")
                        chunk = resp.read(64 * 1024)
                        if not chunk:
                            break
                        downloaded += len(chunk)
                        if downloaded > MAX_MODEL_BYTES:
                            raise RuntimeError(f"model download exceeded {MAX_MODEL_BYTES} byte limit")
                        out_fh.write(chunk)
            digest = sha256_file(tmp_path)
            if digest != expected_sha256:
                raise RuntimeError(
                    f"SHA-256 mismatch for {model_path.name}: expected {expected_sha256}, got {digest}"
                )
            tmp_path.replace(model_path)
            print(f"[INFO] Model saved to {model_path} ({model_path.stat().st_size} bytes)", file=sys.stderr)
            return model_path
        except Exception as exc:
            last_err = exc
            print(f"[WARN] download failed: {type(exc).__name__}: {exc}", file=sys.stderr)
        finally:
            if tmp_path.exists():
                try:
                    tmp_path.unlink()
                except OSError:
                    pass
    raise RuntimeError(f"model download failed: {last_err}")


def pick_providers(prefer: str = "auto") -> list[str]:
    avail = ort.get_available_providers()
    order = {
        "auto": ["CUDAExecutionProvider", "CPUExecutionProvider", "CoreMLExecutionProvider"],
        "coreml": ["CoreMLExecutionProvider", "CPUExecutionProvider"],
        "cuda": ["CUDAExecutionProvider", "CPUExecutionProvider"],
        "cpu": ["CPUExecutionProvider"],
    }.get(prefer, ["CPUExecutionProvider"])
    return [p for p in order if p in avail] or ["CPUExecutionProvider"]


def round_to_multiple(x: int, m: int = 32) -> int:
    return max(m, int(round(x / m) * m))


def preprocess(bgr: np.ndarray, short_edge: int, max_edge: int) -> tuple[np.ndarray, tuple[int, int]]:
    h0, w0 = bgr.shape[:2]
    src_short = min(h0, w0)
    src_long = max(h0, w0)
    scale = float(short_edge) / float(max(src_short, 1)) if short_edge > 0 else 1.0
    if max_edge > 0 and src_long * scale > max_edge:
        scale = float(max_edge) / float(max(src_long, 1))
    nh = round_to_multiple(int(round(h0 * scale)), 32)
    nw = round_to_multiple(int(round(w0 * scale)), 32)
    rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    rgb = cv2.resize(rgb, (nw, nh), interpolation=cv2.INTER_AREA if scale < 1.0 else cv2.INTER_LINEAR)
    rgb = (rgb - 0.5) / 0.5
    chw = np.transpose(rgb, (2, 0, 1))[None, ...].astype(np.float32)
    return chw, (h0, w0)


def _measure_centroid(mask: np.ndarray) -> tuple[float, float] | None:
    h, w = mask.shape
    conf = np.maximum(0.0, np.nan_to_num(mask, nan=0.0, posinf=1.0, neginf=0.0) - FOREGROUND_FLOOR)
    total = float(np.sum(conf))
    if not math.isfinite(total) or total < float(h * w) * 0.001:
        return None
    ys = np.arange(h, dtype=np.float32)[:, None]
    xs = np.arange(w, dtype=np.float32)[None, :]
    cx = float(np.sum(xs * conf)) / total
    cy = float(np.sum(ys * conf)) / total
    if not (math.isfinite(cx) and math.isfinite(cy)):
        return None
    return cx, cy


def stabilize_mask(
    current: np.ndarray,
    prev_mask: np.ndarray | None,
    prev_centroid: tuple[float, float] | None,
) -> tuple[np.ndarray, tuple[float, float] | None]:
    cur = np.clip(np.nan_to_num(current.astype(np.float32), nan=0.0, posinf=1.0, neginf=0.0), 0.0, 1.0)
    centroid = _measure_centroid(cur)
    if prev_mask is None or prev_mask.shape != cur.shape:
        return cur, centroid
    # Reset temporal history across empty <-> populated subject transitions.
    if (centroid is None) != (prev_centroid is None):
        return cur, centroid

    h, w = cur.shape
    ox = 0
    oy = 0
    if centroid is not None and prev_centroid is not None:
        raw_ox = int(round(centroid[0] - prev_centroid[0]))
        raw_oy = int(round(centroid[1] - prev_centroid[1]))
        max_ox = max(2, int(round(w * MAX_FRAME_TRANSLATION)))
        max_oy = max(2, int(round(h * MAX_FRAME_TRANSLATION)))
        if abs(raw_ox) > max_ox or abs(raw_oy) > max_oy:
            return cur, centroid
        ox = raw_ox
        oy = raw_oy

    prior = np.zeros_like(cur)
    src_y0 = max(0, -oy)
    src_y1 = min(h, h - oy)
    src_x0 = max(0, -ox)
    src_x1 = min(w, w - ox)
    dst_y0 = max(0, oy)
    dst_y1 = dst_y0 + (src_y1 - src_y0)
    dst_x0 = max(0, ox)
    dst_x1 = dst_x0 + (src_x1 - src_x0)
    if src_y1 > src_y0 and src_x1 > src_x0:
        prior[dst_y0:dst_y1, dst_x0:dst_x1] = prev_mask[src_y0:src_y1, src_x0:src_x1]

    diff = cur - prior
    small = np.abs(diff) <= 0.04
    immediate = (diff > 0.0) | (cur <= 0.2)
    stabilized = np.where(
        small,
        prior + diff * 0.55,
        np.where(immediate, cur, prior + diff * 0.85),
    ).astype(np.float32)
    return np.clip(stabilized, 0.0, 1.0), _measure_centroid(stabilized)


def matte_to_gray(matte: np.ndarray, out_hw: tuple[int, int]) -> np.ndarray:
    h0, w0 = out_hw
    gray = (np.clip(matte, 0.0, 1.0) * 255.0).astype(np.uint8)
    if gray.shape[:2] != (h0, w0):
        gray = cv2.resize(gray, (w0, h0), interpolation=cv2.INTER_LINEAR)
    return gray


def run(args: argparse.Namespace) -> dict:
    models_dir = Path(args.models_dir).expanduser() if args.models_dir else default_models_dir()
    preset = MODEL_PRESETS[args.preset]
    if args.model:
        model_path = Path(args.model).expanduser()
        if not model_path.is_file():
            raise FileNotFoundError(f"explicit model file not found: {model_path}")
    else:
        model_path = models_dir / preset["filename"]
        model_path = ensure_model(model_path, preset["urls"], preset["sha256"])

    short_edge = preset["short_edge"]
    max_edge = args.max_edge if args.max_edge >= 0 else preset["max_edge"]

    providers = pick_providers(args.provider)
    try:
        sess = ort.InferenceSession(str(model_path), providers=providers)
    except Exception as exc:
        if args.model or ("protobuf" not in str(exc).lower() and "load model" not in str(exc).lower()):
            raise
        model_path = ensure_model(model_path, preset["urls"], preset["sha256"], force=True)
        sess = ort.InferenceSession(str(model_path), providers=providers)

    input_name = sess.get_inputs()[0].name
    output_name = sess.get_outputs()[0].name
    used_providers = sess.get_providers()

    cap = cv2.VideoCapture(args.input)
    if not cap.isOpened():
        raise RuntimeError(f"cannot open video: {args.input}")

    raw_fps_src = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
    fps_src = raw_fps_src if math.isfinite(raw_fps_src) and raw_fps_src > 0 else 30.0
    fps = float(args.fps) if args.fps and math.isfinite(args.fps) and args.fps > 0 else fps_src
    total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    width = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
    height = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    if width <= 0 or height <= 0:
        cap.release()
        raise RuntimeError(f"invalid video dimensions: {width}x{height}")

    start_frame = int(max(0.0, args.start) * fps_src)
    if args.duration > 0:
        max_frames = int(args.duration * fps_src)
    else:
        max_frames = max(0, total - start_frame)
    if args.max_frames > 0:
        max_frames = min(max_frames, args.max_frames)

    if start_frame > 0:
        cap.set(cv2.CAP_PROP_POS_FRAMES, start_frame)

    Path(args.output).parent.mkdir(parents=True, exist_ok=True)
    writer = cv2.VideoWriter(
        args.output,
        cv2.VideoWriter_fourcc(*"mp4v"),
        fps,
        (width, height),
        True,
    )
    if not writer.isOpened():
        raise RuntimeError("failed to open VideoWriter")

    t0 = time.time()
    processed = 0
    prev_mask: np.ndarray | None = None
    prev_centroid: tuple[float, float] | None = None
    use_temporal = not bool(args.no_temporal)

    src_index = -1
    next_emit_time = 0.0
    emit_step = 1.0 / fps if fps > 0 else 1.0 / fps_src

    try:
        while max_frames == 0 or processed < max_frames:
            ok, frame = cap.read()
            if not ok:
                break
            src_index += 1
            if args.fps and args.fps > 0 and args.fps < fps_src:
                src_time = src_index / fps_src
                if src_time + 1e-6 < next_emit_time:
                    continue
                next_emit_time += emit_step
            tensor, hw = preprocess(frame, short_edge, max_edge)
            pred = sess.run([output_name], {input_name: tensor})[0]
            matte = np.squeeze(pred)
            while matte.ndim > 2:
                matte = matte[0]
            if matte.ndim != 2:
                raise ValueError(f"unexpected MODNet matte shape: {pred.shape}")
            if use_temporal:
                matte, prev_centroid = stabilize_mask(matte, prev_mask, prev_centroid)
                prev_mask = matte
            gray = matte_to_gray(matte, hw)
            writer.write(cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR))
            processed += 1
            if processed == 1 or processed % 10 == 0 or (max_frames > 0 and processed == max_frames):
                elapsed = max(time.time() - t0, 1e-6)
                speed = processed / elapsed
                eta = (max_frames - processed) / speed if max_frames > 0 and speed > 0 else 0
                print(json.dumps({
                    "type": "progress",
                    "frame": processed,
                    "totalFrames": max_frames,
                    "fps": round(speed, 2),
                    "etaSeconds": round(eta, 1),
                    "providers": used_providers,
                }), flush=True)
    finally:
        writer.release()
        cap.release()

    elapsed = time.time() - t0
    meta = {
        "type": "complete",
        "model": "MODNet-ONNX",
        "license": "Apache-2.0",
        "source": "https://huggingface.co/Xenova/modnet",
        "input": args.input,
        "output": args.output,
        "modelPath": str(model_path),
        "providers": used_providers,
        "processedFrames": processed,
        "fps": fps,
        "width": width,
        "height": height,
        "durationSeconds": processed / fps if fps else 0,
        "elapsedSeconds": round(elapsed, 2),
        "speedFps": round(processed / max(elapsed, 1e-6), 2),
        "preset": args.preset,
        "maxEdge": max_edge,
        "temporal": use_temporal,
        "modelFile": model_path.name,
    }
    print(json.dumps(meta, ensure_ascii=False), flush=True)
    return meta


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="omnimux-video MODNet portrait alpha matte engine")
    p.add_argument("--input", "-i", required=True, help="Input video path")
    p.add_argument("--output", "-o", required=True, help="Output mp4 matte path (grayscale; composited by host FFmpeg)")
    p.add_argument("--model", default="", help="Explicit ONNX model path")
    p.add_argument("--preset", default="fast", choices=["fast", "quality"],
                   help="fast=quantized int8 (default); quality=fp32")
    p.add_argument("--models-dir", default="", help="Model cache directory")
    p.add_argument("--provider", default="auto", choices=["auto", "coreml", "cuda", "cpu"])
    p.add_argument("--max-edge", type=int, default=-1,
                   help="Long-edge resize cap before inference (-1=preset default, 0=uncapped)")
    p.add_argument("--start", type=float, default=0.0, help="Start seconds")
    p.add_argument("--duration", type=float, default=0.0, help="Duration seconds (0=all)")
    p.add_argument("--max-frames", type=int, default=0, help="Hard frame cap (0=unlimited)")
    p.add_argument("--fps", type=float, default=0.0, help="Output FPS override (0=source)")
    p.add_argument("--no-temporal", action="store_true", help="Disable temporal mask stabilization")
    return p


if __name__ == "__main__":
    ns = build_parser().parse_args()
    try:
        run(ns)
    except Exception as exc:
        print(json.dumps({"type": "error", "error": str(exc)}), file=sys.stderr)
        raise
