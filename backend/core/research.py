"""Research library, recording analysis, and synthetic EEG generation utilities."""

import csv
from datetime import datetime, timezone
import json
import os
import time
from typing import Any, Optional

import numpy as np
from scipy.signal import butter, filtfilt

from config import FS, STEP_SIZE, WINDOW_SIZE
from core.processor import process_window
from core.scorer import compute_focus_score


RECORDER_DIR = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "..", "recorder")
)


def _safe_recording_path(filename: str, base_dir: str = RECORDER_DIR) -> str:
    """Resolve filename safely inside base_dir, preventing path traversal."""
    clean_name = os.path.basename(filename)
    if not clean_name or clean_name != filename or not clean_name.endswith(".csv"):
        raise ValueError("Invalid recording filename")
    path = os.path.abspath(os.path.join(base_dir, clean_name))
    if not path.startswith(os.path.abspath(base_dir) + os.sep):
        raise ValueError("Invalid recording path")
    return path


def _meta_path_for(csv_path: str) -> str:
    return csv_path[:-4] + ".meta.json"


def load_recording_csv(csv_path: str) -> tuple[np.ndarray, np.ndarray]:
    """Load (timestamps, values) arrays from a recorder CSV."""
    timestamps: list[float] = []
    values: list[float] = []
    with open(csv_path, "r", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            timestamps.append(float(row["timestamp"]))
            values.append(float(row["value"]))
    return np.array(timestamps, dtype=float), np.array(values, dtype=float)


def _read_metadata(csv_path: str) -> dict[str, Any]:
    meta_path = _meta_path_for(csv_path)
    if os.path.isfile(meta_path):
        try:
            with open(meta_path, "r") as f:
                return json.load(f)
        except Exception:
            pass
    return {}


def list_recordings(base_dir: str = RECORDER_DIR) -> list[dict[str, Any]]:
    """List all CSV recordings and their metadata/provenance in recorder/."""
    if not os.path.isdir(base_dir):
        return []

    items: list[dict[str, Any]] = []
    for fname in sorted(os.listdir(base_dir), reverse=True):
        if not fname.endswith(".csv"):
            continue
        csv_path = os.path.join(base_dir, fname)
        if not os.path.isfile(csv_path):
            continue

        meta = _read_metadata(csv_path)
        try:
            ts, vals = load_recording_csv(csv_path)
            sample_count = int(len(vals))
            if sample_count >= 2:
                span = float(ts[-1] - ts[0])
                duration_sec = round(span if span > 0 else sample_count / FS, 2)
            else:
                duration_sec = round(sample_count / FS, 2)
        except Exception:
            sample_count = 0
            duration_sec = 0.0

        stat = os.stat(csv_path)
        kind = meta.get("kind", "recorded")
        items.append({
            "filename": fname,
            "participant_id": meta.get("participant_id", "anon_subject"),
            "kind": kind,  # "recorded" | "derived_synthetic" | "generated_synthetic"
            "is_simulated": kind != "recorded",
            "sample_count": sample_count,
            "sample_rate": meta.get("sample_rate", FS),
            "duration_sec": duration_sec,
            "created_at": meta.get(
                "created_at",
                datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat(),
            ),
            "provenance": meta if meta else None,
        })
    return items


def analyze_recording(
    filename: str,
    base_dir: str = RECORDER_DIR,
    max_waveform_points: int = 1000,
) -> dict[str, Any]:
    """Analyze a recording CSV: return metadata, downsampled waveform, and window features."""
    csv_path = _safe_recording_path(filename, base_dir)
    if not os.path.isfile(csv_path):
        raise FileNotFoundError(filename)

    ts, vals = load_recording_csv(csv_path)
    meta = _read_metadata(csv_path)
    n = len(vals)
    if n == 0:
        raise ValueError("Recording contains no samples")

    t_rel = ts - ts[0] if n > 0 else ts
    duration_sec = float(t_rel[-1]) if n > 1 and t_rel[-1] > 0 else float(n / FS)

    # Downsample waveform for inspection while preserving min/max envelope
    step = max(1, n // max_waveform_points)
    waveform = [
        {"t": round(float(t_rel[i]), 4), "v": round(float(vals[i]), 2)}
        for i in range(0, n, step)
    ]

    # Run existing FocusPipeline windowing/processing logic
    frames: list[dict[str, Any]] = []
    ema: Optional[float] = None
    alpha = 0.3
    for start in range(0, max(0, n - WINDOW_SIZE + 1), STEP_SIZE):
        window = vals[start : start + WINDOW_SIZE]
        res = process_window(window)
        if res.get("artifact"):
            frames.append({
                "t": round(float(t_rel[start + WINDOW_SIZE - 1]), 3),
                "artifact": True,
                "artifact_reason": res.get("artifact_reason"),
                "focus_score": round(ema, 4) if ema is not None else 0.0,
                "focus_score_raw": 0.0,
                "theta": 0.0,
                "alpha": 0.0,
                "beta": 0.0,
            })
            continue
        raw_score = compute_focus_score(res)
        ema = raw_score if ema is None else (alpha * raw_score + (1 - alpha) * ema)
        frames.append({
            "t": round(float(t_rel[start + WINDOW_SIZE - 1]), 3),
            "artifact": False,
            "focus_score": round(ema, 4),
            "focus_score_raw": round(raw_score, 4),
            "theta": res["theta"],
            "alpha": res["alpha"],
            "beta": res["beta"],
            "ratio_focus": res["ratio_focus"],
            "ratio_engage": res["ratio_engage"],
            "variance": res["variance"],
            "ml_state": res.get("ml_state"),
            "ml_confidence": res.get("ml_confidence"),
        })

    clean_frames = [f for f in frames if not f["artifact"]]
    summary = {
        "total_windows": len(frames),
        "clean_windows": len(clean_frames),
        "artifact_windows": len(frames) - len(clean_frames),
        "mean_focus": round(
            float(np.mean([f["focus_score"] for f in clean_frames])), 4
        ) if clean_frames else 0.0,
        "mean_theta": round(
            float(np.mean([f["theta"] for f in clean_frames])), 4
        ) if clean_frames else 0.0,
        "mean_alpha": round(
            float(np.mean([f["alpha"] for f in clean_frames])), 4
        ) if clean_frames else 0.0,
        "mean_beta": round(
            float(np.mean([f["beta"] for f in clean_frames])), 4
        ) if clean_frames else 0.0,
        "signal_mean": round(float(np.mean(vals)), 2),
        "signal_std": round(float(np.std(vals)), 2),
        "signal_min": round(float(np.min(vals)), 2),
        "signal_max": round(float(np.max(vals)), 2),
    }

    kind = meta.get("kind", "recorded")
    return {
        "filename": filename,
        "kind": kind,
        "is_simulated": kind != "recorded",
        "sample_count": n,
        "sample_rate": meta.get("sample_rate", FS),
        "duration_sec": round(duration_sec, 2),
        "provenance": meta if meta else None,
        "summary": summary,
        "waveform": waveform,
        "frames": frames,
    }


def _bandpass(sig: np.ndarray, low: float, high: float, fs: int = FS) -> np.ndarray:
    nyq = 0.5 * fs
    b, a = butter(3, [low / nyq, high / nyq], btype="band")
    return filtfilt(b, a, sig)


def derive_synthetic_recording(
    source_filename: str,
    params: dict[str, Any],
    base_dir: str = RECORDER_DIR,
) -> dict[str, Any]:
    """
    Create a new derived synthetic CSV + provenance metadata from an existing
    recording without modifying the original file.
    """
    src_path = _safe_recording_path(source_filename, base_dir)
    if not os.path.isfile(src_path):
        raise FileNotFoundError(source_filename)

    ts, vals = load_recording_csv(src_path)
    n_total = len(vals)
    if n_total < 10:
        raise ValueError("Source recording is too short")

    start_sec = max(0.0, float(params.get("start_sec", 0.0)))
    duration_sec = params.get("duration_sec")
    start_idx = min(n_total - 1, int(start_sec * FS))
    if duration_sec is not None and float(duration_sec) > 0:
        end_idx = min(n_total, start_idx + int(float(duration_sec) * FS))
    else:
        end_idx = n_total

    seg = vals[start_idx:end_idx].copy()
    if len(seg) < 16:
        raise ValueError("Selected segment is too short")

    dc_offset = float(np.mean(seg))
    ac = seg - dc_offset

    # Optional frequency-band composition adjustment
    theta_scale = float(params.get("theta_scale", 1.0))
    alpha_scale = float(params.get("alpha_scale", 1.0))
    beta_scale = float(params.get("beta_scale", 1.0))
    if theta_scale != 1.0 or alpha_scale != 1.0 or beta_scale != 1.0:
        theta_c = _bandpass(ac, 4.0, 8.0)
        alpha_c = _bandpass(ac, 8.0, 13.0)
        beta_c = _bandpass(ac, 13.0, 30.0)
        ac = (
            ac
            + (theta_scale - 1.0) * theta_c
            + (alpha_scale - 1.0) * alpha_c
            + (beta_scale - 1.0) * beta_c
        )

    # Amplitude scaling
    amp_scale = float(params.get("amplitude_scale", 1.0))
    ac = ac * amp_scale

    # Controlled Gaussian noise
    noise_std = float(params.get("gaussian_noise_std", 0.0))
    rng = np.random.default_rng(params.get("seed"))
    if noise_std > 0:
        ac = ac + rng.normal(0.0, noise_std, size=len(ac))

    # Baseline drift (slow 0.15 Hz wander)
    drift_amp = float(params.get("baseline_drift_amp", 0.0))
    t_arr = np.arange(len(ac)) / FS
    if drift_amp > 0:
        ac = ac + drift_amp * np.sin(2 * np.pi * 0.15 * t_arr)

    # Motion/artifact spike simulation
    artifact_spikes = int(params.get("artifact_spikes", 0))
    if artifact_spikes > 0:
        spike_indices = rng.choice(
            len(ac), size=min(artifact_spikes, len(ac)), replace=False
        )
        for idx in spike_indices:
            ac[idx] += rng.choice([-1.0, 1.0]) * float(params.get("artifact_amp", 280.0))

    derived = np.clip(dc_offset + ac, 0.0, 4095.0)
    out_ts = np.arange(len(derived)) / FS

    gen_id = f"derived_{int(time.time())}"
    out_filename = f"eeg_synth_{gen_id}.csv"
    out_path = os.path.join(base_dir, out_filename)
    suffix = 1
    while os.path.exists(out_path):
        out_filename = f"eeg_synth_{gen_id}_{suffix}.csv"
        out_path = os.path.join(base_dir, out_filename)
        suffix += 1

    os.makedirs(base_dir, exist_ok=True)
    with open(out_path, "w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["timestamp", "value"])
        for ti, vi in zip(out_ts, derived):
            writer.writerow([round(float(ti), 6), round(float(vi), 2)])

    provenance = {
        "generated_id": gen_id,
        "kind": "derived_synthetic",
        "classification": "synthetic/derived",
        "original_recording": source_filename,
        "created_at": datetime.now(tz=timezone.utc).isoformat(),
        "sample_rate": FS,
        "sample_count": int(len(derived)),
        "applied_transformations": [
            k
            for k, active in [
                ("amplitude_scale", amp_scale != 1.0),
                ("band_composition", theta_scale != 1.0 or alpha_scale != 1.0 or beta_scale != 1.0),
                ("gaussian_noise", noise_std > 0),
                ("baseline_drift", drift_amp > 0),
                ("artifact_simulation", artifact_spikes > 0),
                ("segment_selection", start_sec > 0 or duration_sec is not None),
            ]
            if active
        ],
        "parameters": {
            "amplitude_scale": amp_scale,
            "theta_scale": theta_scale,
            "alpha_scale": alpha_scale,
            "beta_scale": beta_scale,
            "gaussian_noise_std": noise_std,
            "baseline_drift_amp": drift_amp,
            "artifact_spikes": artifact_spikes,
            "start_sec": start_sec,
            "duration_sec": duration_sec,
        },
        "disclaimer": "Synthetic derived signal for research/testing only; not a genuine participant EEG recording.",
    }

    with open(_meta_path_for(out_path), "w") as mf:
        json.dump(provenance, mf, indent=2)

    step = max(1, len(derived) // 600)
    preview = [
        {"t": round(float(out_ts[i]), 4), "v": round(float(derived[i]), 2)}
        for i in range(0, len(derived), step)
    ]

    return {
        "filename": out_filename,
        "provenance": provenance,
        "preview": preview,
    }


def generate_synthetic_eeg(
    params: dict[str, Any],
    base_dir: str = RECORDER_DIR,
) -> dict[str, Any]:
    """
    Generate software-synthesized EEG-like waveform on the backend.
    Distinct from recording-derived augmentation.
    """
    duration_sec = min(120.0, max(2.0, float(params.get("duration_sec", 10.0))))
    theta_amp = float(params.get("theta_amp", 10.0))
    alpha_amp = float(params.get("alpha_amp", 15.0))
    beta_amp = float(params.get("beta_amp", 20.0))
    noise_std = float(params.get("noise_std", 4.0))
    drift_amp = float(params.get("drift_amp", 0.0))
    dc_offset = float(params.get("dc_offset", 2048.0))
    save_file = bool(params.get("save", True))

    n = int(duration_sec * FS)
    t = np.arange(n) / FS
    rng = np.random.default_rng(params.get("seed"))

    sig = (
        dc_offset
        + theta_amp * np.sin(2 * np.pi * 6.0 * t)
        + alpha_amp * np.sin(2 * np.pi * 10.0 * t)
        + beta_amp * np.sin(2 * np.pi * 20.0 * t)
    )
    if drift_amp > 0:
        sig = sig + drift_amp * np.sin(2 * np.pi * 0.15 * t)
    if noise_std > 0:
        sig = sig + rng.normal(0.0, noise_std, size=n)

    sig = np.clip(sig, 0.0, 4095.0)
    gen_id = f"synth_{int(time.time())}"
    out_filename = None

    provenance = {
        "generated_id": gen_id,
        "kind": "generated_synthetic",
        "classification": "software_generated_synthetic",
        "original_recording": None,
        "created_at": datetime.now(tz=timezone.utc).isoformat(),
        "sample_rate": FS,
        "sample_count": n,
        "parameters": {
            "duration_sec": duration_sec,
            "theta_amp": theta_amp,
            "alpha_amp": alpha_amp,
            "beta_amp": beta_amp,
            "noise_std": noise_std,
            "drift_amp": drift_amp,
            "dc_offset": dc_offset,
        },
        "disclaimer": "Software-generated synthetic waveform; not biological EEG.",
    }

    if save_file:
        os.makedirs(base_dir, exist_ok=True)
        out_filename = f"eeg_generated_{gen_id}.csv"
        out_path = os.path.join(base_dir, out_filename)
        suffix = 1
        while os.path.exists(out_path):
            out_filename = f"eeg_generated_{gen_id}_{suffix}.csv"
            out_path = os.path.join(base_dir, out_filename)
            suffix += 1
        with open(out_path, "w", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(["timestamp", "value"])
            for ti, vi in zip(t, sig):
                writer.writerow([round(float(ti), 6), round(float(vi), 2)])
        with open(_meta_path_for(out_path), "w") as mf:
            json.dump(provenance, mf, indent=2)

    step = max(1, n // 600)
    preview = [
        {"t": round(float(t[i]), 4), "v": round(float(sig[i]), 2)}
        for i in range(0, n, step)
    ]

    return {
        "filename": out_filename,
        "samples": [round(float(v), 2) for v in sig],
        "provenance": provenance,
        "preview": preview,
    }
