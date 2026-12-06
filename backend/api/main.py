import asyncio
import json
import math
import os
import threading
import time
from typing import Any, Optional, Union

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse

from api.schemas import (
    EEGBatchPayload,
    EEGIngestResponse,
    LegacyEEGSamplePayload,
)
from config import FS, SERIAL_PORT
from core.classroom_sim import SimulatedClassroomEngine
from core.multi_manager import MultiUserManager
from core.pipeline import FocusPipeline
from core.raw_recorder import default_recorder
from core.registry import default_registry
from core.research import (
    _safe_recording_path,
    analyze_recording,
    derive_synthetic_recording,
    generate_synthetic_eeg,
    list_recordings,
)
from core.source import CSVReplaySource, SerialSource

app = FastAPI()


def _sanitize_for_json(obj):
    if isinstance(obj, float) and not math.isfinite(obj):
        return str(obj)
    if isinstance(obj, BaseException):
        return str(obj)
    if isinstance(obj, dict):
        return {k: _sanitize_for_json(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [_sanitize_for_json(v) for v in obj]
    return obj


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    return JSONResponse(
        status_code=422,
        content={"detail": _sanitize_for_json(exc.errors())},
    )

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://127.0.0.1:3000"],
    allow_methods=["*"],
    allow_headers=["*"],
)

CSV_FILES = {
    "highfocus": "recorder/eeg_data_highfocus_beta.csv",
    "relaxed": "recorder/eeg_data_relaxed_lowfocus.csv",
}


def get_source(mode: str, file: str = "highfocus", recording: Optional[str] = None):
    if mode == "serial":
        return SerialSource(port=SERIAL_PORT)
    if recording:
        filepath = _safe_recording_path(recording)
        if not os.path.isfile(filepath):
            raise FileNotFoundError(recording)
        return CSVReplaySource(filepath=filepath, realtime=True)
    filepath = CSV_FILES.get(file, CSV_FILES["highfocus"])
    return CSVReplaySource(filepath=filepath, realtime=True)


@app.websocket("/ws/eeg")
async def eeg_stream(
    websocket: WebSocket,
    mode: str = "csv",
    file: str = "highfocus",
    device_id: str = "neuroband_01",
    recording: Optional[str] = None,
    speed: float = 1.0,
):
    await websocket.accept()
    loop = asyncio.get_running_loop()

    if mode == "esp32":
        sub_queue = manager.subscribe(device_id, loop)
        try:
            while True:
                try:
                    frame = await asyncio.wait_for(sub_queue.get(), timeout=0.5)
                except asyncio.TimeoutError:
                    # Keep checking connection state if no samples yet
                    if websocket.client_state.name != "CONNECTED":
                        break
                    continue
                await websocket.send_text(json.dumps(frame))
        except WebSocketDisconnect:
            print(f"[ws] Client disconnected [esp32:{device_id}]")
        except Exception as e:
            print(f"[ws] Unexpected error [esp32:{device_id}]: {e}")
        finally:
            manager.unsubscribe(device_id, sub_queue)
        return

    # Replay mode with interactive controls (pause, resume, restart, speed)
    if mode in {"csv", "replay"} and recording:
        await _handle_controllable_replay(websocket, recording, speed, loop)
        return

    source = get_source(mode, file)
    pipeline = FocusPipeline(source, ema_alpha=0.3)

    try:
        await loop.run_in_executor(
            None,
            lambda: _stream_sync(pipeline, websocket, loop),
        )
    except WebSocketDisconnect:
        print(f"[ws] Client disconnected [{mode}:{file}]")
    except Exception as e:
        print(f"[ws] Unexpected error [{mode}:{file}]: {e}")


async def _handle_controllable_replay(
    websocket: WebSocket,
    recording: str,
    initial_speed: float,
    loop: asyncio.AbstractEventLoop,
):
    """Stream a saved recording CSV with pause/resume/restart/speed controls."""
    try:
        filepath = _safe_recording_path(recording)
        if not os.path.isfile(filepath):
            await websocket.send_json({"type": "error", "detail": f"Recording not found: {recording}"})
            await websocket.close()
            return
    except ValueError as e:
        await websocket.send_json({"type": "error", "detail": str(e)})
        await websocket.close()
        return

    ctrl = {
        "paused": False,
        "restart": False,
        "stop": False,
        "speed": max(0.25, min(8.0, float(initial_speed))),
    }
    ctrl_lock = threading.Lock()
    frame_q: asyncio.Queue = asyncio.Queue(maxsize=100)

    def _enqueue(item: dict):
        if frame_q.full():
            try:
                frame_q.get_nowait()
            except asyncio.QueueEmpty:
                pass
        try:
            frame_q.put_nowait(item)
        except asyncio.QueueFull:
            pass

    def _replay_worker():
        while True:
            with ctrl_lock:
                if ctrl["stop"]:
                    return
                ctrl["restart"] = False

            source = CSVReplaySource(filepath=filepath, realtime=False)
            pipeline = FocusPipeline(
                source,
                ema_alpha=0.3,
                device_id=recording,
                source_type="replay",
                is_simulated=False,
                is_replay=True,
                enable_logging=False,
            )
            step_interval = (1.0 / FS) * 62  # ~0.248s per window at 1x
            for result in pipeline.run():
                while True:
                    with ctrl_lock:
                        if ctrl["stop"]:
                            return
                        if ctrl["restart"]:
                            break
                        paused = ctrl["paused"]
                        spd = ctrl["speed"]
                    if not paused:
                        break
                    time.sleep(0.05)

                with ctrl_lock:
                    if ctrl["restart"]:
                        break
                    spd = ctrl["speed"]

                result["playback_speed"] = spd
                result["recording"] = recording
                if not loop.is_closed():
                    try:
                        loop.call_soon_threadsafe(_enqueue, result)
                    except RuntimeError:
                        return
                time.sleep(max(0.02, step_interval / spd))

            with ctrl_lock:
                if ctrl["restart"]:
                    continue
                if not loop.is_closed():
                    try:
                        loop.call_soon_threadsafe(_enqueue, {"type": "playback_complete", "recording": recording})
                    except RuntimeError:
                        pass
                # Wait for restart or stop
                while not ctrl["stop"] and not ctrl["restart"]:
                    ctrl_lock.release()
                    time.sleep(0.05)
                    ctrl_lock.acquire()

    worker = threading.Thread(target=_replay_worker, daemon=True)
    worker.start()

    async def _recv_controls():
        try:
            while True:
                msg = await websocket.receive_json()
                action = msg.get("action")
                with ctrl_lock:
                    if action == "pause":
                        ctrl["paused"] = True
                    elif action == "resume":
                        ctrl["paused"] = False
                    elif action == "restart":
                        ctrl["restart"] = True
                        ctrl["paused"] = False
                    elif action == "speed" and "speed" in msg:
                        ctrl["speed"] = max(0.25, min(8.0, float(msg["speed"])))
        except Exception:
            with ctrl_lock:
                ctrl["stop"] = True

    recv_task = asyncio.create_task(_recv_controls())
    try:
        while True:
            with ctrl_lock:
                if ctrl["stop"]:
                    break
            try:
                item = await asyncio.wait_for(frame_q.get(), timeout=0.25)
            except asyncio.TimeoutError:
                continue
            await websocket.send_text(json.dumps(item))
    except WebSocketDisconnect:
        pass
    finally:
        with ctrl_lock:
            ctrl["stop"] = True
        recv_task.cancel()


@app.websocket("/ws/class")
async def class_stream(websocket: WebSocket):
    await websocket.accept()

    try:
        while True:
            results = manager.run_all()
            await websocket.send_json({
                "type": "class_update",
                "students": results,
                "insight": get_class_insights(results),
            })
            await asyncio.sleep(0.25)
    except WebSocketDisconnect:
        print("[ws] Class client disconnected")
    except Exception as e:
        print("WS CLASS ERROR:", e)
        try:
            await websocket.close()
        except Exception:
            pass


def get_class_insights(results):
    if not results:
        return "No active data"

    scores = [r["focus_score"] for r in results.values()]
    avg = sum(scores) / len(scores)

    if avg < 0.3:
        return "Class attention is low. Consider a break."
    elif avg > 0.6:
        return "Class is highly focused."
    else:
        return "Moderate engagement."


@app.post("/eeg", response_model=EEGIngestResponse)
async def receive_eeg(payload: Union[EEGBatchPayload, LegacyEEGSamplePayload]):
    if isinstance(payload, LegacyEEGSamplePayload):
        is_sim = payload.source_type == "synthetic"
        stats = default_registry.push_batch(
            device_id=payload.device_id,
            samples=[payload.value],
            sample_rate=FS,
            sequence=None,
            timestamp_ms=None,
            source_type=payload.source_type,
            is_simulated=is_sim,
        )
        default_recorder.record_batch(
            device_id=payload.device_id,
            samples=[payload.value],
            sample_rate=FS,
            timestamp_ms=None,
            is_simulated=stats["is_simulated"],
            is_replay=stats["is_replay"],
            session_reset=stats["session_reset"],
        )
        manager.ensure_esp32_worker(payload.device_id)
        return EEGIngestResponse(
            device_id=payload.device_id,
            accepted=stats["accepted"],
            dropped=stats["dropped"],
            total_dropped=stats["total_dropped"],
            sequence_gap=stats["sequence_gap"],
            queue_depth=stats["queue_depth"],
            is_simulated=is_sim,
        )

    is_sim = (
        payload.is_simulated
        if payload.is_simulated is not None
        else (payload.source_type == "synthetic")
    )
    stats = default_registry.push_batch(
        device_id=payload.device_id,
        samples=payload.samples,
        sample_rate=payload.sample_rate,
        sequence=payload.sequence,
        timestamp_ms=payload.timestamp_ms,
        source_type=payload.source_type,
        is_simulated=is_sim,
        discontinuity=payload.discontinuity,
    )
    default_recorder.record_batch(
        device_id=payload.device_id,
        samples=payload.samples,
        sample_rate=payload.sample_rate,
        timestamp_ms=payload.timestamp_ms,
        is_simulated=stats["is_simulated"],
        is_replay=stats["is_replay"],
        session_reset=stats["session_reset"],
    )
    manager.ensure_esp32_worker(payload.device_id)
    return EEGIngestResponse(
        device_id=payload.device_id,
        accepted=stats["accepted"],
        dropped=stats["dropped"],
        total_dropped=stats["total_dropped"],
        sequence_gap=stats["sequence_gap"],
        discontinuity=stats["discontinuity"],
        queue_depth=stats["queue_depth"],
        is_simulated=stats["is_simulated"],
        is_replay=stats["is_replay"],
    )


@app.get("/devices")
async def list_devices():
    return {"devices": default_registry.list_devices()}


@app.get("/recordings")
async def list_active_recordings():  # must not shadow core.research.list_recordings
    return {"recordings": default_recorder.status()}


@app.post("/recordings/{device_id}/stop")
async def stop_recording(device_id: str):
    closed = default_recorder.stop_device(device_id)
    if closed is None:
        return {"status": "not_recording", "device_id": device_id}
    return {"status": "stopped", **closed}


@app.get("/api/recordings")
async def api_list_recordings():
    return {"recordings": list_recordings()}


@app.get("/api/recordings/{filename}")
async def api_analyze_recording(filename: str):
    try:
        return analyze_recording(filename)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail=f"Recording '{filename}' not found")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.get("/api/recordings/{filename}/download")
async def api_download_recording(filename: str):
    try:
        path = _safe_recording_path(filename)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not os.path.isfile(path):
        raise HTTPException(status_code=404, detail=f"Recording '{filename}' not found")
    return FileResponse(path, media_type="text/csv", filename=filename)


@app.post("/api/recordings/{filename}/derive")
async def api_derive_recording(filename: str, body: dict[str, Any]):
    try:
        return derive_synthetic_recording(filename, body)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail=f"Recording '{filename}' not found")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/synthetic/generate")
async def api_generate_synthetic(body: dict[str, Any]):
    try:
        return generate_synthetic_eeg(body)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


def _stream_sync(pipeline: FocusPipeline, websocket: WebSocket, loop):
    for result in pipeline.run():
        try:
            future = asyncio.run_coroutine_threadsafe(
                websocket.send_text(json.dumps(result)),
                loop,
            )
            future.result(timeout=5)
        except Exception:
            # Client disconnected or send failed — stop streaming
            break


FILES = [
    "recorder/eeg_data_highfocus_beta.csv",
    "recorder/eeg_data_relaxed_lowfocus.csv",
]

manager = MultiUserManager(FILES)
sim_engine = SimulatedClassroomEngine(registry=default_registry, manager=manager)


@app.get("/api/sim/classroom")
async def get_classroom_sim_status():
    return sim_engine.status()


@app.post("/api/sim/classroom/start")
async def start_classroom_sim(body: Optional[dict[str, Any]] = None):
    cfg = body or {}
    try:
        return sim_engine.start(
            student_count=int(cfg.get("student_count", 5)),
            sample_rate=int(cfg.get("sample_rate", FS)),
            duration_sec=float(cfg["duration_sec"]) if cfg.get("duration_sec") is not None else None,
            seed=int(cfg.get("seed", 42)),
        )
    except (ValueError, TypeError) as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/sim/classroom/pause")
async def pause_classroom_sim():
    return sim_engine.pause()


@app.post("/api/sim/classroom/resume")
async def resume_classroom_sim():
    return sim_engine.resume()


@app.post("/api/sim/classroom/stop")
async def stop_classroom_sim():
    return sim_engine.stop()


@app.post("/api/sim/classroom/restart")
async def restart_classroom_sim(body: Optional[dict[str, Any]] = None):
    cfg = body or {}
    try:
        return sim_engine.restart(
            student_count=int(cfg["student_count"]) if cfg.get("student_count") is not None else None,
            duration_sec=float(cfg["duration_sec"]) if cfg.get("duration_sec") is not None else None,
            seed=int(cfg["seed"]) if cfg.get("seed") is not None else None,
        )
    except (ValueError, TypeError) as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/sim/classroom/save")
async def save_classroom_sim(body: Optional[dict[str, Any]] = None):
    cfg = body or {}
    try:
        saved = sim_engine.save_session(device_id=cfg.get("device_id"))
        return {"status": "saved", "files": saved}
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))
