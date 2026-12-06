"""Thread-safe per-device bounded queue registry for live EEG ingestion."""

from collections import deque
from dataclasses import dataclass, field, replace
import threading
import time
from typing import Optional

from config import DEVICE_QUEUE_MAXSIZE, FS


SIMULATED_SOURCE_TYPES = {"synthetic"}
REPLAY_SOURCE_TYPES = {"csv", "replay"}


@dataclass(frozen=True)
class QueuedSample:
    """Single timestamped EEG sample queued for a device."""

    timestamp: float
    value: float
    sequence: Optional[int] = None
    discontinuity: bool = False
    session_reset: bool = False


@dataclass
class DeviceStreamState:
    """Per-device bounded input queue and ingestion telemetry."""

    device_id: str
    source_type: str = "real"
    is_simulated: bool = False
    is_replay: bool = False
    max_queue_size: int = DEVICE_QUEUE_MAXSIZE
    queue: deque = field(default_factory=deque)
    condition: threading.Condition = field(default_factory=threading.Condition)
    active: bool = True
    last_sequence: Optional[int] = None
    sequence_gaps: int = 0
    out_of_order_packets: int = 0
    session_resets: int = 0
    discontinuities_total: int = 0
    accepted_samples: int = 0
    dropped_samples: int = 0
    last_timestamp_ms: Optional[float] = None
    last_seen_at: float = field(default_factory=time.time)


class DeviceStreamRegistry:
    """Manages bounded per-device sample queues and lifecycle metadata."""

    def __init__(self, default_max_queue_size: int = DEVICE_QUEUE_MAXSIZE):
        self._lock = threading.RLock()
        self._devices: dict[str, DeviceStreamState] = {}
        self._default_max_queue_size = default_max_queue_size

    def register_device(
        self,
        device_id: str,
        source_type: Optional[str] = None,
        is_simulated: Optional[bool] = None,
        max_queue_size: Optional[int] = None,
    ) -> DeviceStreamState:
        """Register a device idempotently or return its active stream state."""
        qsize = max_queue_size or self._default_max_queue_size

        with self._lock:
            state = self._devices.get(device_id)
            if state is not None and state.active:
                if source_type is not None:
                    state.source_type = source_type
                    state.is_replay = source_type in REPLAY_SOURCE_TYPES
                    state.is_simulated = (
                        is_simulated
                        if is_simulated is not None
                        else (source_type in SIMULATED_SOURCE_TYPES)
                    )
                elif is_simulated is not None:
                    state.is_simulated = is_simulated
                return state

            resolved_type = source_type or "real"
            resolved_replay = resolved_type in REPLAY_SOURCE_TYPES
            resolved_simulated = (
                is_simulated
                if is_simulated is not None
                else (resolved_type in SIMULATED_SOURCE_TYPES)
            )
            state = DeviceStreamState(
                device_id=device_id,
                source_type=resolved_type,
                is_simulated=resolved_simulated,
                is_replay=resolved_replay,
                max_queue_size=qsize,
            )
            self._devices[device_id] = state
            return state

    def unregister_device(self, device_id: str) -> bool:
        """Mark a device inactive, wake any blocked consumers, and remove it."""
        with self._lock:
            state = self._devices.pop(device_id, None)
        if state is None:
            return False

        with state.condition:
            state.active = False
            state.queue.clear()
            state.condition.notify_all()
        return True

    def get_device(self, device_id: str) -> Optional[DeviceStreamState]:
        """Return the active DeviceStreamState for device_id, if registered."""
        with self._lock:
            return self._devices.get(device_id)

    def push_batch(
        self,
        device_id: str,
        samples: list[float],
        sample_rate: int = FS,
        sequence: Optional[int] = None,
        timestamp_ms: Optional[float] = None,
        source_type: str = "real",
        is_simulated: Optional[bool] = None,
        discontinuity: bool = False,
    ) -> dict:
        """
        Track sequence continuity/reboots, reconstruct per-sample timestamps
        from the first-sample timestamp_ms and sample_rate, and enqueue samples
        in order into the device's bounded queue.
        """
        state = self.register_device(
            device_id=device_id,
            source_type=source_type,
            is_simulated=is_simulated,
        )

        # timestamp_ms represents the timestamp of the FIRST sample in the batch
        # (either device monotonic millis() or synchronized epoch time in ms).
        # Monotonic timestamps are never coerced into UTC wall-clock time.
        base_ts = (timestamp_ms / 1000.0) if timestamp_ms is not None else time.time()
        dt = 1.0 / sample_rate

        batch_dropped = 0
        seq_gap = 0
        first_discontinuity = bool(discontinuity)
        first_session_reset = False

        with state.condition:
            if not state.active:
                raise RuntimeError(f"Device '{device_id}' is inactive")

            # Detect device reboot / new recording session
            reboot_by_seq = (
                sequence is not None
                and state.last_sequence is not None
                and sequence <= 1
                and state.last_sequence > 1
            )
            reboot_by_ts = (
                timestamp_ms is not None
                and state.last_timestamp_ms is not None
                and timestamp_ms < state.last_timestamp_ms
            )

            if reboot_by_seq or reboot_by_ts:
                state.queue.clear()
                state.last_sequence = sequence
                state.session_resets += 1
                first_session_reset = True
                first_discontinuity = True
            elif sequence is not None:
                if state.last_sequence is not None:
                    expected = state.last_sequence + 1
                    if sequence > expected:
                        seq_gap = sequence - expected
                        state.sequence_gaps += seq_gap
                        first_discontinuity = True
                    elif sequence < expected:
                        state.out_of_order_packets += 1
                    state.last_sequence = max(state.last_sequence, sequence)
                else:
                    state.last_sequence = sequence

            if timestamp_ms is not None:
                state.last_timestamp_ms = float(timestamp_ms)

            for i, val in enumerate(samples):
                if len(state.queue) >= state.max_queue_size:
                    state.queue.popleft()
                    state.dropped_samples += 1
                    batch_dropped += 1
                state.queue.append(
                    QueuedSample(
                        timestamp=base_ts + i * dt,
                        value=float(val),
                        sequence=sequence,
                        discontinuity=(i == 0 and first_discontinuity),
                        session_reset=(i == 0 and first_session_reset),
                    )
                )
                state.accepted_samples += 1

            # If overflow dropped older unread samples from the front, mark the
            # new head of the queue as discontinuous with previously popped data.
            if batch_dropped > 0 and state.queue:
                head = state.queue[0]
                if not head.discontinuity:
                    state.queue[0] = replace(head, discontinuity=True)

            if first_discontinuity:
                state.discontinuities_total += 1

            state.last_seen_at = time.time()
            state.condition.notify_all()

            return {
                "device_id": device_id,
                "accepted": len(samples),
                "dropped": batch_dropped,
                "total_dropped": state.dropped_samples,
                "sequence_gap": seq_gap,
                "sequence_gaps_total": state.sequence_gaps,
                "discontinuity": first_discontinuity,
                "discontinuities_total": state.discontinuities_total,
                "session_reset": first_session_reset,
                "session_resets_total": state.session_resets,
                "queue_depth": len(state.queue),
                "is_simulated": state.is_simulated,
                "is_replay": state.is_replay,
            }

    def pop_sample(
        self, device_id: str, timeout: float = 0.5
    ) -> Optional[QueuedSample]:
        """
        Block until a sample is available for device_id, the device is
        unregistered, or timeout expires. Returns None on timeout/inactive.
        """
        state = self.get_device(device_id)
        if state is None:
            return None

        deadline = time.monotonic() + timeout
        with state.condition:
            while not state.queue and state.active:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return None
                state.condition.wait(timeout=remaining)

            if not state.active and not state.queue:
                return None
            if state.queue:
                return state.queue.popleft()
            return None

    def get_stats(self, device_id: str) -> Optional[dict]:
        """Return telemetry counters for a single device."""
        state = self.get_device(device_id)
        if state is None:
            return None
        with state.condition:
            return {
                "device_id": state.device_id,
                "source_type": state.source_type,
                "is_simulated": state.is_simulated,
                "is_replay": state.is_replay,
                "active": state.active,
                "queue_depth": len(state.queue),
                "max_queue_size": state.max_queue_size,
                "accepted_samples": state.accepted_samples,
                "dropped_samples": state.dropped_samples,
                "last_sequence": state.last_sequence,
                "sequence_gaps": state.sequence_gaps,
                "out_of_order_packets": state.out_of_order_packets,
                "session_resets": state.session_resets,
                "discontinuities_total": state.discontinuities_total,
                "last_timestamp_ms": state.last_timestamp_ms,
                "last_seen_at": state.last_seen_at,
            }

    def list_devices(self) -> list[dict]:
        """Return telemetry snapshots for all registered devices."""
        with self._lock:
            device_ids = list(self._devices.keys())
        stats = []
        for did in device_ids:
            s = self.get_stats(did)
            if s is not None:
                stats.append(s)
        return stats

    def clear(self) -> None:
        """Unregister all devices (primarily for test isolation)."""
        with self._lock:
            device_ids = list(self._devices.keys())
        for did in device_ids:
            self.unregister_device(did)


# Process-wide default registry used by FastAPI and ESP32Source
default_registry = DeviceStreamRegistry()
