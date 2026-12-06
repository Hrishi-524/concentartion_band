import csv
import threading
import time
import serial
from abc import ABC, abstractmethod
from typing import Generator, Optional
from config import FS, SERIAL_PORT, BAUD_RATE
from core.registry import DeviceStreamRegistry, default_registry


class StreamSource(ABC):
    """
    Every source must yield (timestamp, raw_value) tuples continuously.
    The pipeline doesn't care what's underneath.
    """

    source_type: str = "unknown"
    is_simulated: bool = False
    is_replay: bool = False

    @abstractmethod
    def stream(self) -> Generator[tuple[float, float], None, None]:
        ...


class CSVReplaySource(StreamSource):
    """
    Replays a recorded CSV at real-time speed (or faster for testing).
    Set realtime=False to replay as fast as possible (useful for backtesting).
    """

    source_type: str = "csv"
    is_simulated: bool = False
    is_replay: bool = True

    def __init__(self, filepath: str, realtime: bool = True):
        self.filepath = filepath
        self.realtime = realtime

    def stream(self):
        with open(self.filepath, "r") as f:
            reader = csv.DictReader(f)
            rows = list(reader)

        for i, row in enumerate(rows):
            ts = float(row["timestamp"])
            val = float(row["value"])

            if self.realtime and i > 0:
                prev_ts = float(rows[i - 1]["timestamp"])
                delay = ts - prev_ts
                time.sleep(max(delay, 0))

            yield ts, val


class SerialSource(StreamSource):
    """
    Reads live data from Arduino over serial.
    Arduino should print one integer per line.
    Handles disconnects gracefully — logs error and stops.
    """

    source_type: str = "serial"
    is_simulated: bool = False

    def __init__(self, port: str = SERIAL_PORT, baud: int = BAUD_RATE):
        self.port = port
        self.baud = baud

    def stream(self):
        try:
            ser = serial.Serial(self.port, self.baud, timeout=2)
        except serial.SerialException as e:
            print(f"[serial] Cannot open {self.port}: {e}")
            return

        try:
            ser.readline()  # flush first incomplete line
            while True:
                try:
                    line = ser.readline().decode("utf-8", errors="ignore").strip()
                    if line.isdigit():
                        yield time.time(), float(line)
                except serial.SerialException as e:
                    print(f"[serial] Disconnected: {e}")
                    break
                except OSError as e:
                    print(f"[serial] OS error: {e}")
                    break
        finally:
            try:
                ser.close()
            except Exception:
                pass

class ESP32Source(StreamSource):
    """
    Consumes ordered, timestamped EEG samples for a specific device_id
    from DeviceStreamRegistry without polling or stale-sample duplication.
    """

    def __init__(
        self,
        device_id: str,
        registry: DeviceStreamRegistry = default_registry,
        poll_timeout: float = 0.5,
        stop_event: Optional[threading.Event] = None,
    ):
        self.device_id = device_id
        self.registry = registry
        self.poll_timeout = poll_timeout
        self.stop_event = stop_event or threading.Event()
        self.last_sequence: Optional[int] = None
        self.last_discontinuity: bool = False
        self.last_session_reset: bool = False
        # Ensure the device queue exists even before the first POST /eeg arrives
        self.registry.register_device(device_id)

    @property
    def source_type(self) -> str:
        state = self.registry.get_device(self.device_id)
        return state.source_type if state is not None else "real"

    @property
    def is_simulated(self) -> bool:
        state = self.registry.get_device(self.device_id)
        return state.is_simulated if state is not None else False

    @property
    def is_replay(self) -> bool:
        state = self.registry.get_device(self.device_id)
        return state.is_replay if state is not None else False

    def stop(self) -> None:
        self.stop_event.set()

    def stream(self) -> Generator[tuple[float, float], None, None]:
        while not self.stop_event.is_set():
            sample = self.registry.pop_sample(
                self.device_id, timeout=self.poll_timeout
            )
            if sample is None:
                state = self.registry.get_device(self.device_id)
                if state is None or not state.active:
                    break
                continue

            self.last_sequence = sample.sequence
            self.last_discontinuity = sample.discontinuity
            self.last_session_reset = sample.session_reset
            yield sample.timestamp, sample.value