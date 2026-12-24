#!/usr/bin/env python3
"""
stems_engine.py - Vocal/instrumental stem separation engine for omnimux-video.

Model: UVR MDX-Net "Inst HQ 3" (ONNX, ~67 MB, CPU via onnxruntime).
Weights are NOT bundled with this repository; they are downloaded lazily on
first use into $DSH_HOME/models/stems (or ~/.dsh/models/stems / --models-dir),
verified against the pinned SHA-256 digest, and installed atomically via a
PID-scoped .part file.

Outputs (44.1 kHz stereo pcm_s16le):
  - original.wav
  - vocals.wav
  - music.wav
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import subprocess
import sys
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

SR = 44100
MODEL_NAME = "UVR-MDX-NET-Inst_HQ_3.onnx"
DEFAULT_MODEL_URL = (
    f"https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/{MODEL_NAME}"
)
MODEL_SHA256 = "317554b07fe1ea5279a77f2b1520a41ea4b93432560c4ffd08792c30fddf9adc"

N_FFT = 6144
HOP = 1024
DIM_F = 3072
DIM_T = 256
COMPENSATE = 1.022
CHUNK = HOP * (DIM_T - 1)
TRIM = N_FFT // 2
GEN = CHUNK - 2 * TRIM


def _hann_window(np_mod):
    return (0.5 - 0.5 * np_mod.cos(2.0 * np_mod.pi * np_mod.arange(N_FFT) / N_FFT)).astype(np_mod.float32)


def default_models_dir() -> Path:
    env_dir = os.environ.get("OMNIMUX_STEMS_MODELS_DIR") or os.environ.get("DSH_STEMS_MODELS_DIR")
    if isinstance(env_dir, str) and env_dir.strip():
        return Path(env_dir).expanduser()
    dsh_home = os.environ.get("DSH_HOME")
    if isinstance(dsh_home, str) and dsh_home.strip():
        return Path(dsh_home).expanduser() / "models" / "stems"
    return Path.home() / ".dsh" / "models" / "stems"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            chunk = fh.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


MAX_MODEL_BYTES = 256 * 1024 * 1024
DOWNLOAD_TIMEOUT_SECONDS = 60


class _SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        parsed = urllib.parse.urlparse(newurl)
        allow_http = os.environ.get("OMNIMUX_STEMS_ALLOW_HTTP") == "1"
        if parsed.scheme != "https" and not (allow_http and parsed.scheme == "http"):
            raise ValueError(f"blocked model redirect to unsupported scheme: {parsed.scheme!r}")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def ensure_model(model_path: Path, model_url: str, expected_sha256: str = MODEL_SHA256, force: bool = False) -> Path:
    if not force and model_path.is_file() and sha256_file(model_path) == expected_sha256:
        return model_path

    parsed = urllib.parse.urlparse(model_url)
    allow_http = os.environ.get("OMNIMUX_STEMS_ALLOW_HTTP") == "1"
    if parsed.scheme != "https" and not (allow_http and parsed.scheme == "http"):
        raise ValueError(f"unsupported model URL scheme (https required): {parsed.scheme!r}")

    model_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = model_path.with_name(f"{model_path.name}.{os.getpid()}.{uuid.uuid4().hex[:8]}.part")
    try:
        print(f"[INFO] Downloading {model_path.name} from {model_url}", file=sys.stderr)
        opener = urllib.request.build_opener(_SafeRedirectHandler())
        with opener.open(model_url, timeout=DOWNLOAD_TIMEOUT_SECONDS) as resp:
            downloaded = 0
            with tmp_path.open("wb") as out_fh:
                while True:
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
        return model_path
    finally:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass


def load_stereo(ffmpeg_bin: str, input_path: str, np_mod):
    res = subprocess.run(
        [
            ffmpeg_bin,
            "-v", "error",
            "-protocol_whitelist", "file,pipe",
            "-i", input_path,
            "-vn", "-ac", "2", "-ar", str(SR),
            "-f", "f32le", "pipe:1",
        ],
        capture_output=True,
    )
    if res.returncode != 0 or not res.stdout:
        err = res.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"failed to decode audio stream: {err or 'empty output'}")
    samples = np_mod.frombuffer(res.stdout, dtype=np_mod.float32)
    even_len = (samples.size // 2) * 2
    if even_len == 0:
        raise RuntimeError("decoded audio stream is empty")
    return samples[:even_len].reshape(-1, 2).T.copy()


def save_wav(ffmpeg_bin: str, audio, out_path: Path, np_mod) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    pcm = np_mod.clip(audio, -1.0, 1.0).T.astype(np_mod.float32).tobytes()
    subprocess.run(
        [
            ffmpeg_bin,
            "-v", "error", "-y",
            "-f", "f32le", "-ar", str(SR), "-ac", "2",
            "-i", "pipe:0",
            "-c:a", "pcm_s16le",
            str(out_path),
        ],
        input=pcm,
        check=True,
    )


def stft_chunk(chunk, window, np_mod):
    padded = np_mod.pad(chunk, ((0, 0), (TRIM, TRIM)), mode="reflect")
    idx = np_mod.arange(DIM_T)[:, None] * HOP + np_mod.arange(N_FFT)[None, :]
    spec = np_mod.fft.rfft(padded[:, idx] * window, axis=-1)
    spec = spec.transpose(0, 2, 1)[:, :DIM_F]
    return np_mod.stack([spec.real, spec.imag], axis=1).reshape(4, DIM_F, DIM_T).astype(np_mod.float32)


def istft_chunk(spec_out, window, np_mod):
    reshaped = spec_out.reshape(2, 2, DIM_F, DIM_T)
    complex_spec = reshaped[:, 0] + 1j * reshaped[:, 1]
    pad_f = (N_FFT // 2 + 1) - DIM_F
    complex_spec = np_mod.concatenate(
        [complex_spec, np_mod.zeros((2, pad_f, DIM_T), dtype=complex_spec.dtype)],
        axis=1,
    )
    frames = np_mod.fft.irfft(complex_spec.transpose(0, 2, 1), n=N_FFT, axis=-1) * window
    out_len = N_FFT + HOP * (DIM_T - 1)
    out = np_mod.zeros((2, out_len), dtype=np_mod.float32)
    norm = np_mod.zeros(out_len, dtype=np_mod.float32)
    for t in range(DIM_T):
        start = t * HOP
        out[:, start:start + N_FFT] += frames[:, t]
        norm[start:start + N_FFT] += window ** 2
    out /= np_mod.maximum(norm, 1e-8)
    return out[:, TRIM:TRIM + CHUNK]


def rms_db(audio, np_mod) -> float:
    return round(float(20.0 * np_mod.log10(np_mod.sqrt(np_mod.mean(audio ** 2)) + 1e-9)), 2)


def run(args: argparse.Namespace) -> dict:
    import numpy as np
    import onnxruntime as ort

    window = _hann_window(np)
    models_dir = Path(args.models_dir).expanduser() if args.models_dir else default_models_dir()
    if args.model:
        model_path = Path(args.model).expanduser()
        if not model_path.is_file():
            raise FileNotFoundError(f"explicit model file not found: {model_path}")
    else:
        model_path = models_dir / MODEL_NAME
        model_url = args.model_url or os.environ.get("OMNIMUX_STEMS_MODEL_URL") or DEFAULT_MODEL_URL
        ensure_model(model_path, model_url, MODEL_SHA256)

    threads = max(1, int(args.threads)) if args.threads > 0 else max(1, min(4, os.cpu_count() or 2))
    so = ort.SessionOptions()
    so.intra_op_num_threads = threads
    so.inter_op_num_threads = 1
    try:
        sess = ort.InferenceSession(str(model_path), sess_options=so, providers=["CPUExecutionProvider"])
    except Exception as exc:
        if args.model or ("protobuf" not in str(exc).lower() and "load model" not in str(exc).lower()):
            raise
        model_url = args.model_url or os.environ.get("OMNIMUX_STEMS_MODEL_URL") or DEFAULT_MODEL_URL
        ensure_model(model_path, model_url, MODEL_SHA256, force=True)
        sess = ort.InferenceSession(str(model_path), sess_options=so, providers=["CPUExecutionProvider"])

    input_name = sess.get_inputs()[0].name
    output_name = sess.get_outputs()[0].name

    mix = load_stereo(args.ffmpeg, args.input, np)
    total_samples = mix.shape[1]
    pad = GEN - (total_samples % GEN)
    padded_mix = np.concatenate(
        [np.zeros((2, TRIM), dtype=np.float32), mix, np.zeros((2, pad + TRIM), dtype=np.float32)],
        axis=1,
    )

    pieces = []
    for start in range(0, total_samples + pad, GEN):
        spec = stft_chunk(padded_mix[:, start:start + CHUNK], window, np)[None, ...]
        out = sess.run([output_name], {input_name: spec})[0][0]
        pieces.append(istft_chunk(out, window, np)[:, TRIM:-TRIM])

    instrumental = np.concatenate(pieces, axis=1)[:, :total_samples] * COMPENSATE
    vocals = mix - instrumental

    out_dir = Path(args.output_dir).expanduser()
    out_dir.mkdir(parents=True, exist_ok=True)
    orig_path = out_dir / "original.wav"
    vocals_path = out_dir / "vocals.wav"
    music_path = out_dir / "music.wav"
    save_wav(args.ffmpeg, mix, orig_path, np)
    save_wav(args.ffmpeg, vocals, vocals_path, np)
    save_wav(args.ffmpeg, instrumental, music_path, np)

    summary = {
        "type": "complete",
        "model": MODEL_NAME,
        "modelPath": str(model_path),
        "sampleRate": SR,
        "durationSeconds": round(float(total_samples / SR), 3),
        "originalPath": str(orig_path),
        "vocalsPath": str(vocals_path),
        "musicPath": str(music_path),
        "originalDb": rms_db(mix, np),
        "vocalsDb": rms_db(vocals, np),
        "musicDb": rms_db(instrumental, np),
        "threads": threads,
    }
    print(json.dumps(summary, ensure_ascii=False), flush=True)
    return summary


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="omnimux-video UVR-MDX-NET audio stem separation engine")
    p.add_argument("--input", "-i", required=True, help="Input audio or video file path")
    p.add_argument("--output-dir", "-o", required=True, help="Output directory for original/vocals/music WAVs")
    p.add_argument("--ffmpeg", default="ffmpeg", help="FFmpeg binary path")
    p.add_argument("--model", default="", help="Explicit local ONNX model path (skips download)")
    p.add_argument("--model-url", default="", help="Override ONNX model download URL")
    p.add_argument("--models-dir", default="", help="Cache directory for downloaded ONNX weights")
    p.add_argument("--threads", type=int, default=0, help="ONNX CPU intra-op threads (0=auto)")
    return p


if __name__ == "__main__":
    parsed_args = build_parser().parse_args()
    try:
        run(parsed_args)
    except Exception as exc:
        print(json.dumps({"type": "error", "error": str(exc)}), file=sys.stderr)
        sys.exit(1)
