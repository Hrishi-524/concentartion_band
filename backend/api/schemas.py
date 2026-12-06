"""Pydantic request/response and WebSocket frame schemas for NeuroBand."""

import math
from typing import Literal, Optional, Union

from pydantic import BaseModel, Field, field_validator

from config import FS, MAX_BATCH_SIZE

SourceType = Literal["real", "synthetic", "csv", "replay", "serial"]


def _ensure_finite_number(val: Union[int, float], field_name: str) -> float:
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        raise ValueError(f"{field_name} must be a numeric value, not bool")
    if not math.isfinite(val):
        raise ValueError(f"{field_name} must be finite (no NaN or Inf)")
    return float(val)


class EEGBatchPayload(BaseModel):
    """
    Batched EEG ingestion payload for ESP32 and simulated streams.

    timestamp_ms represents the timestamp of the FIRST sample in the batch,
    using either device monotonic time (e.g. ESP32 millis()) or synchronized
    epoch time in milliseconds; it is NOT treated as UTC wall-clock time
    unless externally synchronized.
    """

    device_id: str = Field(..., min_length=1, max_length=64)
    sequence: int = Field(..., ge=0)
    sample_rate: int = Field(default=FS)
    timestamp_ms: Optional[Union[int, float]] = Field(default=None, ge=0)
    samples: list[Union[int, float]] = Field(
        ..., min_length=1, max_length=MAX_BATCH_SIZE
    )
    source_type: SourceType = "real"
    is_simulated: Optional[bool] = None
    discontinuity: bool = False

    @field_validator("device_id")
    @classmethod
    def validate_device_id(cls, v: str) -> str:
        stripped = v.strip()
        if not stripped:
            raise ValueError("device_id must not be blank")
        return stripped

    @field_validator("sequence", mode="before")
    @classmethod
    def validate_sequence_not_bool(cls, v):
        if isinstance(v, bool):
            raise ValueError("sequence must be an integer, not bool")
        return v

    @field_validator("sample_rate", mode="before")
    @classmethod
    def validate_sample_rate(cls, v):
        if isinstance(v, bool) or not isinstance(v, int):
            raise ValueError("sample_rate must be an integer")
        if v != FS:
            raise ValueError(
                f"Unsupported sample_rate={v} Hz; processing pipeline requires {FS} Hz"
            )
        return v

    @field_validator("timestamp_ms", mode="before")
    @classmethod
    def validate_timestamp_ms(cls, v):
        if v is None:
            return None
        return _ensure_finite_number(v, "timestamp_ms")

    @field_validator("samples", mode="before")
    @classmethod
    def validate_samples(cls, v):
        if not isinstance(v, list):
            raise ValueError("samples must be a list of numbers")
        return [_ensure_finite_number(item, "samples[]") for item in v]


class LegacyEEGSamplePayload(BaseModel):
    """Backward-compatible single-sample payload for legacy ESP32 prototype."""

    value: Union[int, float]
    device_id: str = "esp32_legacy"
    source_type: Literal["real", "synthetic"] = "real"

    @field_validator("value", mode="before")
    @classmethod
    def validate_value(cls, v):
        return _ensure_finite_number(v, "value")


class EEGIngestResponse(BaseModel):
    """Response returned by POST /eeg."""

    status: str = "ok"
    device_id: str
    accepted: int
    dropped: int = 0
    total_dropped: int = 0
    sequence_gap: int = 0
    discontinuity: bool = False
    queue_depth: int = 0
    is_simulated: bool = False
    is_replay: bool = False


class EEGFrame(BaseModel):
    """Processed EEG window frame emitted over WebSocket."""

    timestamp: float
    theta: float
    alpha: float
    beta: float
    theta_raw: float = 0.0
    alpha_raw: float = 0.0
    beta_raw: float = 0.0
    ratio_focus: float = 0.0
    ratio_engage: float = 0.0
    variance: float = 0.0
    signal_std: float = 0.0
    focus_score: float
    focus_score_raw: float = 0.0
    artifact: bool = False
    ml_state: Optional[str] = None
    ml_confidence: Optional[float] = None
    device_id: Optional[str] = None
    source_type: Optional[str] = None
    sequence: Optional[int] = None
    is_simulated: bool = False
    is_replay: bool = False
