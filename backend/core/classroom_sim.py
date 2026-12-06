"""Backend-managed multi-student Simulated Classroom EEG Engine."""

from collections import deque
import csv
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import os
import threading
import time
from typing import Any, Optional

import numpy as np

from config import FS
from core.multi_manager import MultiUserManager
from core.registry import DeviceStreamRegistry
from core.research import RECORDER_DIR, _meta_path_for


BATCH_SAMPLES = 25          # 25 samples @ 250 Hz = 100 ms per batch
BATCH_INTERVAL_S = BATCH_SAMPLES / FS
MAX_SAVED_RING_SAMPLES = FS * 120  # Keep up to 120s per virtual student for snapshot saving


@dataclass
class ParticipantProfile:
    """Distinct, reproducible synthetic EEG-like parameters for one virtual student."""

    device_id: str
    participant_id: str
    seed: int
    dc_offset: float
    delta_amp: float
    theta_amp: float
    alpha_amp: float
    beta_amp: float
    gamma_amp: float
    noise_std: float
    drift_amp: float
    drift_freq: float
    mod_freq: float
    mod_phase: float
    artifact_prob: float


class _VirtualStudentGenerator:
    """Stateful, time-varying synthetic EEG-like signal generator for one device."""

    def __init__(self, profile: ParticipantProfile, sample_rate: int = FS):
        self.profile = profile
        self.sample_rate = sample_rate
        self.rng = np.random.default_rng(profile.seed)
        self.sample_idx = 0
        self.sequence = 0
        self.samples_generated = 0
        self.ring: deque[tuple[float, float]] = deque(maxlen=MAX_SAVED_RING_SAMPLES)

    def next_batch(self, base_timestamp_ms: float) -> list[float]:
        p = self.profile
        n = BATCH_SAMPLES
        idx = np.arange(self.sample_idx, self.sample_idx + n, dtype=float)
        t = idx / float(self.sample_rate)

        # Controlled slow time-varying modulation so spectral ratios evolve over time
        env_beta = 1.0 + 0.45 * np.sin(2.0 * np.pi * p.mod_freq * t + p.mod_phase)
        env_alpha = 1.0 + 0.35 * np.cos(2.0 * np.pi * (p.mod_freq * 0.7) * t + p.mod_phase)

        sig = (
            p.dc_offset
            + p.delta_amp * np.sin(2.0 * np.pi * 2.0 * t)
            + p.theta_amp * np.sin(2.0 * np.pi * 6.0 * t)
            + (p.alpha_amp * env_alpha) * np.sin(2.0 * np.pi * 10.0 * t)
            + (p.beta_amp * env_beta) * np.sin(2.0 * np.pi * 20.0 * t)
            + p.gamma_amp * np.sin(2.0 * np.pi * 35.0 * t)
            + p.drift_amp * np.sin(2.0 * np.pi * p.drift_freq * t)
        )

        if p.noise_std > 0:
            sig = sig + self.rng.normal(0.0, p.noise_std, size=n)

        # Intermittent synthetic artifact spike (e.g., simulated blink/motion)
        if p.artifact_prob > 0 and self.rng.random() < p.artifact_prob:
            spike_pos = int(self.rng.integers(0, n))
            sig[spike_pos] += self.rng.choice([-1.0, 1.0]) * 240.0

        sig = np.clip(sig, 0.0, 4095.0)
        values = [round(float(v), 2) for v in sig]

        base_sec = base_timestamp_ms / 1000.0
        dt = 1.0 / float(self.sample_rate)
        for i, v in enumerate(values):
            self.ring.append((round(base_sec + i * dt, 6), v))

        self.sample_idx += n
        self.samples_generated += n
        return values


def _build_profile(index: int, base_seed: int) -> ParticipantProfile:
    """Create distinct per-student parameters deterministically from base_seed."""
    rng = np.random.default_rng(base_seed + index * 97)
    num = f"{index + 1:02d}"
    return ParticipantProfile(
        device_id=f"neuroband_sim_{num}",
        participant_id=f"sim_participant_{num}",
        seed=base_seed + index,
        dc_offset=2048.0,
        delta_amp=float(rng.uniform(4.0, 10.0)),
        theta_amp=float(rng.uniform(8.0, 20.0)),
        alpha_amp=float(rng.uniform(10.0, 22.0)),
        beta_amp=float(rng.uniform(10.0, 26.0)),
        gamma_amp=float(rng.uniform(2.0, 6.0)),
        noise_std=float(rng.uniform(2.5, 6.5)),
        drift_amp=float(rng.uniform(3.0, 12.0)),
        drift_freq=float(rng.uniform(0.08, 0.22)),
        mod_freq=float(rng.uniform(0.03, 0.12)),
        mod_phase=float(rng.uniform(0.0, 2.0 * np.pi)),
        artifact_prob=float(rng.uniform(0.0, 0.03)),
    )


class SimulatedClassroomEngine:
    """
    Manages a multi-student simulated classroom streaming into DeviceStreamRegistry
    and MultiUserManager without any physical hardware.
    """

    def __init__(
        self,
        registry: DeviceStreamRegistry,
        manager: MultiUserManager,
        recorder_dir: str = RECORDER_DIR,
    ):
        self._registry = registry
        self._manager = manager
        self._recorder_dir = recorder_dir
        self._lock = threading.RLock()
        self._stop_event = threading.Event()
        self._pause_event = threading.Event()
        self._thread: Optional[threading.Thread] = None

        self._state: str = "idle"  # "idle" | "running" | "paused" | "completed"
        self._student_count: int = 5
        self._sample_rate: int = FS
        self._duration_sec: Optional[float] = None
        self._seed: int = 42
        self._started_at: Optional[float] = None
        self._active_elapsed_s: float = 0.0
        self._last_tick_at: Optional[float] = None
        self._students: dict[str, _VirtualStudentGenerator] = {}

    def start(
        self,
        student_count: int = 5,
        sample_rate: int = FS,
        duration_sec: Optional[float] = None,
        seed: int = 42,
    ) -> dict[str, Any]:
        if sample_rate != FS:
            raise ValueError(f"Unsupported sample_rate={sample_rate}; must be {FS} Hz")
        if student_count < 1 or student_count > 30:
            raise ValueError("student_count must be between 1 and 30")
        if duration_sec is not None and duration_sec <= 0:
            raise ValueError("duration_sec must be positive")

        self.stop()

        with self._lock:
            self._student_count = student_count
            self._sample_rate = sample_rate
            self._duration_sec = duration_sec
            self._seed = seed
            self._active_elapsed_s = 0.0
            self._started_at = time.time()
            self._last_tick_at = time.monotonic()
            self._stop_event.clear()
            self._pause_event.clear()
            self._students = {}

            for i in range(student_count):
                profile = _build_profile(i, seed)
                gen = _VirtualStudentGenerator(profile, sample_rate=sample_rate)
                self._students[profile.device_id] = gen
                self._registry.register_device(
                    profile.device_id,
                    source_type="synthetic",
                    is_simulated=True,
                )
                self._manager.ensure_esp32_worker(profile.device_id)

            self._state = "running"
            self._thread = threading.Thread(
                target=self._run_loop, name="classroom-sim", daemon=True
            )
            self._thread.start()
            return self.status()

    def pause(self) -> dict[str, Any]:
        with self._lock:
            if self._state == "running":
                self._pause_event.set()
                self._state = "paused"
            return self.status()

    def resume(self) -> dict[str, Any]:
        with self._lock:
            if self._state == "paused":
                self._last_tick_at = time.monotonic()
                self._pause_event.clear()
                self._state = "running"
            return self.status()

    def stop(self) -> dict[str, Any]:
        thread_to_join: Optional[threading.Thread] = None
        device_ids: list[str] = []

        with self._lock:
            self._stop_event.set()
            self._pause_event.clear()
            thread_to_join = self._thread
            self._thread = None
            device_ids = list(self._students.keys())

        if thread_to_join is not None and thread_to_join.is_alive():
            thread_to_join.join(timeout=1.5)

        for did in device_ids:
            self._manager.stop_device(did)
            self._registry.unregister_device(did)

        with self._lock:
            self._students = {}
            self._state = "idle"
            return self.status()

    def restart(
        self,
        student_count: Optional[int] = None,
        duration_sec: Optional[float] = None,
        seed: Optional[int] = None,
    ) -> dict[str, Any]:
        with self._lock:
            cnt = student_count if student_count is not None else self._student_count
            dur = duration_sec if duration_sec is not None else self._duration_sec
            sd = seed if seed is not None else self._seed
            sr = self._sample_rate
        return self.start(student_count=cnt, sample_rate=sr, duration_sec=dur, seed=sd)

    def _run_loop(self) -> None:
        next_wake = time.monotonic()
        sim_clock_ms = 0.0

        while not self._stop_event.is_set():
            if self._pause_event.is_set():
                time.sleep(0.05)
                next_wake = time.monotonic()
                continue

            now_mono = time.monotonic()
            with self._lock:
                if self._last_tick_at is not None:
                    self._active_elapsed_s += max(0.0, now_mono - self._last_tick_at)
                self._last_tick_at = now_mono

                if (
                    self._duration_sec is not None
                    and self._active_elapsed_s >= self._duration_sec
                ):
                    self._state = "completed"
                    self._stop_event.set()
                    break

                gens = list(self._students.values())

            for gen in gens:
                if self._stop_event.is_set():
                    break
                samples = gen.next_batch(sim_clock_ms)
                seq = gen.sequence
                gen.sequence += 1
                try:
                    self._registry.push_batch(
                        device_id=gen.profile.device_id,
                        samples=samples,
                        sample_rate=self._sample_rate,
                        sequence=seq,
                        timestamp_ms=sim_clock_ms,
                        source_type="synthetic",
                        is_simulated=True,
                    )
                except RuntimeError:
                    pass

            sim_clock_ms += BATCH_INTERVAL_S * 1000.0
            next_wake += BATCH_INTERVAL_S
            sleep_s = next_wake - time.monotonic()
            if sleep_s > 0:
                self._stop_event.wait(timeout=sleep_s)
            else:
                next_wake = time.monotonic()

    def save_session(self, device_id: Optional[str] = None) -> list[dict[str, Any]]:
        """Save buffered synthetic samples for one or all virtual students to recorder/."""
        os.makedirs(self._recorder_dir, exist_ok=True)
        with self._lock:
            targets = (
                [self._students[device_id]]
                if device_id and device_id in self._students
                else list(self._students.values())
            )
            if device_id and device_id not in self._students:
                raise KeyError(f"Simulated device '{device_id}' not active")
            snapshots = [
                (gen.profile, list(gen.ring))
                for gen in targets
                if len(gen.ring) > 0
            ]

        saved: list[dict[str, Any]] = []
        ts_label = int(time.time())
        for profile, rows in snapshots:
            fname = f"eeg_sim_{profile.device_id}_{ts_label}.csv"
            fpath = os.path.join(self._recorder_dir, fname)
            suffix = 1
            while os.path.exists(fpath):
                fname = f"eeg_sim_{profile.device_id}_{ts_label}_{suffix}.csv"
                fpath = os.path.join(self._recorder_dir, fname)
                suffix += 1

            t0 = rows[0][0]
            with open(fpath, "w", newline="") as f:
                writer = csv.writer(f)
                writer.writerow(["timestamp", "value"])
                for ts, val in rows:
                    writer.writerow([round(ts - t0, 6), val])

            provenance = {
                "generated_id": f"sim_{profile.device_id}_{ts_label}",
                "kind": "generated_synthetic",
                "classification": "software_generated_synthetic",
                "device_id": profile.device_id,
                "participant_id": profile.participant_id,
                "seed": profile.seed,
                "created_at": datetime.now(tz=timezone.utc).isoformat(),
                "sample_rate": self._sample_rate,
                "sample_count": len(rows),
                "parameters": {
                    "delta_amp": round(profile.delta_amp, 2),
                    "theta_amp": round(profile.theta_amp, 2),
                    "alpha_amp": round(profile.alpha_amp, 2),
                    "beta_amp": round(profile.beta_amp, 2),
                    "gamma_amp": round(profile.gamma_amp, 2),
                    "noise_std": round(profile.noise_std, 2),
                    "drift_amp": round(profile.drift_amp, 2),
                },
                "disclaimer": "Simulated classroom synthetic waveform; not biological EEG.",
            }
            with open(_meta_path_for(fpath), "w") as mf:
                json.dump(provenance, mf, indent=2)

            saved.append({
                "filename": fname,
                "device_id": profile.device_id,
                "participant_id": profile.participant_id,
                "sample_count": len(rows),
            })
        return saved

    def status(self) -> dict[str, Any]:
        snapshots = self._manager.run_all()
        with self._lock:
            total_samples = sum(g.samples_generated for g in self._students.values())
            participants = []
            for did, gen in self._students.items():
                snap = snapshots.get(did)
                participants.append({
                    "device_id": did,
                    "participant_id": gen.profile.participant_id,
                    "seed": gen.profile.seed,
                    "source_type": "synthetic",
                    "is_simulated": True,
                    "samples_generated": gen.samples_generated,
                    "sequence": gen.sequence,
                    "focus_score": snap.get("focus_score") if snap else None,
                    "artifact": snap.get("artifact") if snap else False,
                })
            return {
                "state": self._state,
                "student_count": len(self._students) if self._students else self._student_count,
                "configured_student_count": self._student_count,
                "sample_rate": self._sample_rate,
                "duration_sec": self._duration_sec,
                "elapsed_sec": round(self._active_elapsed_s, 1),
                "seed": self._seed,
                "total_samples_generated": total_samples,
                "participants": participants,
            }
