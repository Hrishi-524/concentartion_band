"""Raw EEG sample recorder for CSVReplaySource-compatible simulation files."""

import csv
import os
import threading
import time
from typing import Optional

from config import FS


class RawSampleRecorder:
    """
    Records raw (timestamp, value) samples for live real devices into
    CSVReplaySource-compatible CSV files under backend/recorder/.

    Simulated and replay streams are never recorded.
    """

    def __init__(self, output_dir: Optional[str] = None):
        if output_dir is None:
            output_dir = os.path.join(os.path.dirname(__file__), "..", "recorder")
        self.output_dir = os.path.abspath(output_dir)
        self._lock = threading.Lock()
        self._sessions: dict[str, dict] = {}

    def _open_new_session(self, device_id: str) -> dict:
        os.makedirs(self.output_dir, exist_ok=True)
        safe_id = "".join(c if c.isalnum() or c in "-_" else "_" for c in device_id)
        ts_label = int(time.time())
        filename = f"eeg_data_{safe_id}_{ts_label}.csv"
        filepath = os.path.join(self.output_dir, filename)
        # Avoid filename collision if reopened within the same second
        suffix = 1
        while os.path.exists(filepath):
            filename = f"eeg_data_{safe_id}_{ts_label}_{suffix}.csv"
            filepath = os.path.join(self.output_dir, filename)
            suffix += 1

        f = open(filepath, "w", newline="")
        writer = csv.writer(f)
        writer.writerow(["timestamp", "value"])
        f.flush()

        session = {
            "device_id": device_id,
            "filepath": filepath,
            "filename": filename,
            "file": f,
            "writer": writer,
            "samples_written": 0,
            "started_at": time.time(),
        }
        self._sessions[device_id] = session
        return session

    def record_batch(
        self,
        device_id: str,
        samples: list[float],
        sample_rate: int = FS,
        timestamp_ms: Optional[float] = None,
        is_simulated: bool = False,
        is_replay: bool = False,
        session_reset: bool = False,
    ) -> Optional[str]:
        """
        Append a batch of raw (timestamp, value) samples for a real device.
        Returns the active recording filepath, or None if skipped.
        """
        if is_simulated or is_replay or not samples:
            return None

        base_ts = (timestamp_ms / 1000.0) if timestamp_ms is not None else time.time()
        dt = 1.0 / sample_rate

        with self._lock:
            if session_reset and device_id in self._sessions:
                self._close_locked(device_id)

            session = self._sessions.get(device_id)
            if session is None:
                session = self._open_new_session(device_id)

            writer = session["writer"]
            for i, val in enumerate(samples):
                writer.writerow([round(base_ts + i * dt, 6), val])
            session["samples_written"] += len(samples)
            session["file"].flush()
            return session["filepath"]

    def _close_locked(self, device_id: str) -> Optional[dict]:
        session = self._sessions.pop(device_id, None)
        if session is None:
            return None
        try:
            session["file"].close()
        except Exception:
            pass
        return {
            "device_id": device_id,
            "filepath": session["filepath"],
            "filename": session["filename"],
            "samples_written": session["samples_written"],
        }

    def stop_device(self, device_id: str) -> Optional[dict]:
        """Close the active recording file for device_id."""
        with self._lock:
            return self._close_locked(device_id)

    def stop_all(self) -> None:
        """Close all open recording files."""
        with self._lock:
            for did in list(self._sessions.keys()):
                self._close_locked(did)

    def status(self) -> list[dict]:
        """Return active recording metadata without file handles."""
        with self._lock:
            return [
                {
                    "device_id": s["device_id"],
                    "filepath": s["filepath"],
                    "filename": s["filename"],
                    "samples_written": s["samples_written"],
                    "started_at": s["started_at"],
                }
                for s in self._sessions.values()
            ]


default_recorder = RawSampleRecorder()
