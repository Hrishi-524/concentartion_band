from typing import Generator, Optional
from config import STEP_SIZE
from core.source import StreamSource
from core.buffer import SlidingWindowBuffer
from core.processor import process_window
from core.scorer import compute_focus_score
from core.logger import FeatureLogger


class FocusPipeline:
    def __init__(
        self,
        source: StreamSource,
        ema_alpha: float = 0.3,
        enable_logging: Optional[bool] = None,
        device_id: Optional[str] = None,
        source_type: Optional[str] = None,
        is_simulated: Optional[bool] = None,
        is_replay: Optional[bool] = None,
    ):
        self.source = source
        self.buffer = SlidingWindowBuffer()
        self.ema_alpha = ema_alpha
        self._ema = None
        self._last = None
        self.device_id = device_id or getattr(source, "device_id", None)
        self._default_source_type = source_type or getattr(source, "source_type", "real")
        self._default_is_simulated = (
            is_simulated
            if is_simulated is not None
            else getattr(source, "is_simulated", self._default_source_type == "synthetic")
        )
        self._default_is_replay = (
            is_replay
            if is_replay is not None
            else getattr(source, "is_replay", self._default_source_type in {"csv", "replay"})
        )

        # Synthetic data NEVER enters real experimental logs.
        # Replay data defaults to not logging unless explicitly enabled.
        if self._default_is_simulated:
            should_log = False
        elif enable_logging is not None:
            should_log = enable_logging
        else:
            should_log = not self._default_is_replay

        self._logger = FeatureLogger() if should_log else None

    def _attach_metadata(self, payload: dict, ts: float) -> dict:
        src_type = getattr(self.source, "source_type", self._default_source_type)
        simulated = getattr(self.source, "is_simulated", self._default_is_simulated)
        replay = getattr(self.source, "is_replay", self._default_is_replay)
        payload["timestamp"] = ts
        payload["source_type"] = src_type
        payload["is_simulated"] = simulated
        payload["is_replay"] = replay
        if self.device_id is not None:
            payload["device_id"] = self.device_id
        seq = getattr(self.source, "last_sequence", None)
        if seq is not None:
            payload["sequence"] = seq
        return payload

    def run(self) -> Generator[dict, None, None]:
        try:
            for ts, value in self.source.stream():
                if getattr(self.source, "last_session_reset", False):
                    self.buffer.reset()
                    self._ema = None
                    self._last = None
                elif getattr(self.source, "last_discontinuity", False):
                    self.buffer.reset()

                window = self.buffer.push(value)
                if window is None:
                    continue

                result = process_window(window)
                waveform_slice = [round(float(x), 2) for x in window[-STEP_SIZE:]]

                # Artifact detected — yield last good result with artifact flag
                if result.get("artifact"):
                    if self._last is not None:
                        artifact_frame = {
                            **self._last,
                            "artifact": True,
                            "artifact_reason": result.get("artifact_reason"),
                            "waveform": waveform_slice,
                        }
                        yield self._attach_metadata(artifact_frame, ts)
                    continue

                # Score using scorer (heuristic or ML)
                raw_score = compute_focus_score(result)

                # EMA smoothing
                if self._ema is None:
                    self._ema = raw_score
                self._ema = self.ema_alpha * raw_score + (1 - self.ema_alpha) * self._ema

                result["focus_score_raw"] = round(raw_score, 4)
                result["focus_score"] = round(self._ema, 4)
                result["waveform"] = waveform_slice
                self._attach_metadata(result, ts)

                # Log only clean, non-simulated windows
                if self._logger and not result["is_simulated"]:
                    self._logger.log(result)

                self._last = dict(result)
                yield result
        except Exception as e:
            print(f"[pipeline] Error: {e}")
        finally:
            if self._logger:
                self._logger.close()
