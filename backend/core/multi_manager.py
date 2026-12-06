"""Per-device/per-student pipeline workers and non-blocking snapshot hub."""

import asyncio
import os
import threading
import time
from typing import Optional

from config import SUBSCRIBER_QUEUE_MAXSIZE
from core.pipeline import FocusPipeline
from core.registry import DeviceStreamRegistry, default_registry
from core.source import CSVReplaySource, ESP32Source


def _put_drop_oldest(q: asyncio.Queue, item: dict) -> None:
    """Enqueue an item onto a bounded asyncio.Queue, dropping oldest if full."""
    if q.full():
        try:
            q.get_nowait()
        except asyncio.QueueEmpty:
            pass
    try:
        q.put_nowait(item)
    except asyncio.QueueFull:
        pass


class _DeviceWorker:
    """Runs one independent FocusPipeline on a background thread and fans out frames."""

    def __init__(
        self,
        stream_id: str,
        pipeline: FocusPipeline,
        on_frame,
        loop_on_end: bool = False,
        stop_event: Optional[threading.Event] = None,
    ):
        self.stream_id = stream_id
        self.pipeline = pipeline
        self._on_frame = on_frame
        self._loop_on_end = loop_on_end
        self.stop_event = stop_event or threading.Event()
        self._sub_lock = threading.Lock()
        self._subscribers: list[tuple[asyncio.AbstractEventLoop, asyncio.Queue]] = []
        self._thread = threading.Thread(
            target=self._run, name=f"eeg-worker-{stream_id}", daemon=True
        )
        self._started = False

    def start(self) -> None:
        if not self._started:
            self._started = True
            self._thread.start()

    def stop(self) -> None:
        self.stop_event.set()
        if hasattr(self.pipeline.source, "stop"):
            self.pipeline.source.stop()

    def add_subscriber(
        self, loop: asyncio.AbstractEventLoop
    ) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=SUBSCRIBER_QUEUE_MAXSIZE)
        with self._sub_lock:
            self._subscribers.append((loop, q))
        return q

    def remove_subscriber(self, q: asyncio.Queue) -> None:
        with self._sub_lock:
            self._subscribers = [
                (lp, sub_q) for (lp, sub_q) in self._subscribers if sub_q is not q
            ]

    def _broadcast(self, frame: dict) -> None:
        self._on_frame(self.stream_id, dict(frame))
        with self._sub_lock:
            subs = list(self._subscribers)
        for loop, q in subs:
            if not loop.is_closed():
                try:
                    loop.call_soon_threadsafe(_put_drop_oldest, q, dict(frame))
                except RuntimeError:
                    # Event loop closed concurrently during shutdown
                    pass

    def _run(self) -> None:
        while not self.stop_event.is_set():
            try:
                for result in self.pipeline.run():
                    if self.stop_event.is_set():
                        break
                    self._broadcast(result)
            except Exception as e:
                print(f"[worker:{self.stream_id}] Error: {e}")

            if not self._loop_on_end:
                break
            time.sleep(0.05)


class MultiUserManager:
    """
    Manages independent per-student/per-device FocusPipeline workers.

    - Preserves CSV classroom replay (if CSV files exist on disk).
    - Dynamically manages live ESP32/synthetic device workers keyed by device_id.
    - Provides non-blocking snapshot reads for /ws/class and fan-out queues
      for multiple /ws/eeg subscribers without sharing mutable generators.
    """

    def __init__(
        self,
        files: Optional[list[str]] = None,
        registry: DeviceStreamRegistry = default_registry,
        start_csv_workers: bool = True,
    ):
        self._lock = threading.RLock()
        self._registry = registry
        self._workers: dict[str, _DeviceWorker] = {}
        self._snapshots: dict[str, dict] = {}

        if files:
            for i, filepath in enumerate(files):
                user_id = f"user_{i + 1}"
                if not os.path.isfile(filepath):
                    print(f"[multi_manager] CSV not found, skipping {user_id}: {filepath}")
                    continue
                source = CSVReplaySource(filepath=filepath, realtime=True)
                pipeline = FocusPipeline(
                    source,
                    device_id=user_id,
                    source_type="csv",
                    is_simulated=False,
                    is_replay=True,
                    enable_logging=False,
                )
                worker = _DeviceWorker(
                    stream_id=user_id,
                    pipeline=pipeline,
                    on_frame=self._update_snapshot,
                    loop_on_end=True,
                )
                self._workers[user_id] = worker
                if start_csv_workers:
                    worker.start()

    def _update_snapshot(self, stream_id: str, frame: dict) -> None:
        with self._lock:
            self._snapshots[stream_id] = frame

    def ensure_esp32_worker(self, device_id: str) -> _DeviceWorker:
        """Start (if not already running) an independent worker for device_id."""
        with self._lock:
            worker = self._workers.get(device_id)
            if worker is not None and not worker.stop_event.is_set():
                return worker

            stop_event = threading.Event()
            source = ESP32Source(
                device_id=device_id,
                registry=self._registry,
                stop_event=stop_event,
            )
            pipeline = FocusPipeline(
                source,
                ema_alpha=0.3,
                device_id=device_id,
            )
            worker = _DeviceWorker(
                stream_id=device_id,
                pipeline=pipeline,
                on_frame=self._update_snapshot,
                loop_on_end=False,
                stop_event=stop_event,
            )
            self._workers[device_id] = worker
            worker.start()
            return worker

    def subscribe(
        self, device_id: str, loop: asyncio.AbstractEventLoop
    ) -> asyncio.Queue:
        """Subscribe a WebSocket client to processed frames for device_id."""
        worker = self.ensure_esp32_worker(device_id)
        return worker.add_subscriber(loop)

    def unsubscribe(self, device_id: str, q: asyncio.Queue) -> None:
        """Remove a WebSocket subscriber queue."""
        with self._lock:
            worker = self._workers.get(device_id)
        if worker is not None:
            worker.remove_subscriber(q)

    def run_all(self) -> dict[str, dict]:
        """Return latest non-blocking snapshots for all active streams."""
        with self._lock:
            return {k: dict(v) for k, v in self._snapshots.items()}

    def stop_device(self, device_id: str) -> None:
        """Stop a device worker and clear its snapshot."""
        with self._lock:
            worker = self._workers.pop(device_id, None)
            self._snapshots.pop(device_id, None)
        if worker is not None:
            worker.stop()

    def stop_all(self) -> None:
        """Stop all workers and clear snapshots (useful for shutdown/tests)."""
        with self._lock:
            device_ids = list(self._workers.keys())
        for did in device_ids:
            self.stop_device(did)
