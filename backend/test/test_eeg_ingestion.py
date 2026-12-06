"""Automated tests for batched ESP32 EEG ingestion, isolation, and WebSockets."""

import csv
import math
from pathlib import Path
import time
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient
import numpy as np
import pytest

from api.main import app, manager, sim_engine
from config import FS, MAX_BATCH_SIZE
from core.logger import FeatureLogger
from core.pipeline import FocusPipeline
from core.raw_recorder import RawSampleRecorder, default_recorder
from core.registry import DeviceStreamRegistry, default_registry
from core.source import CSVReplaySource, ESP32Source, SerialSource


def _make_eeg_wave(
    n_samples: int,
    beta_amp: float = 20.0,
    alpha_amp: float = 15.0,
    theta_amp: float = 10.0,
    offset: float = 2048.0,
) -> list[float]:
    """Generate clean multi-band synthetic EEG signal within artifact thresholds."""
    t = np.arange(n_samples) / FS
    sig = (
        offset
        + theta_amp * np.sin(2 * np.pi * 6.0 * t)
        + alpha_amp * np.sin(2 * np.pi * 10.0 * t)
        + beta_amp * np.sin(2 * np.pi * 20.0 * t)
    )
    return [round(float(x), 2) for x in sig]


@pytest.fixture(autouse=True)
def reset_state(tmp_path: Path):
    """Ensure clean registry, recorder, sim_engine, and worker state around every test."""
    sim_engine.stop()
    manager.stop_all()
    default_registry.clear()
    default_recorder.stop_all()
    orig_dir = default_recorder.output_dir
    orig_sim_dir = sim_engine._recorder_dir
    default_recorder.output_dir = str(tmp_path / "recorder")
    sim_engine._recorder_dir = str(tmp_path / "recorder_sim")
    yield
    sim_engine.stop()
    default_recorder.stop_all()
    default_recorder.output_dir = orig_dir
    sim_engine._recorder_dir = orig_sim_dir
    manager.stop_all()
    default_registry.clear()


@pytest.fixture
def client():
    return TestClient(app)


# ---------------------------------------------------------------------------
# 1. Valid batch ingestion & timestamp reconstruction
# ---------------------------------------------------------------------------


def test_valid_batch_ingestion_and_timestamps(client):
    reg = DeviceStreamRegistry()
    samples = [2048, 2051, 2045, 2058]
    stats = reg.push_batch(
        device_id="neuroband_01",
        samples=samples,
        sample_rate=250,
        sequence=1024,
        timestamp_ms=10_000,
        source_type="real",
    )
    assert stats["accepted"] == 4
    assert stats["dropped"] == 0
    assert stats["sequence_gap"] == 0

    popped = [reg.pop_sample("neuroband_01", timeout=0.1) for _ in range(4)]
    assert [s.value for s in popped] == [2048.0, 2051.0, 2045.0, 2058.0]
    assert [s.sequence for s in popped] == [1024, 1024, 1024, 1024]
    expected_ts = [10.0 + i / 250.0 for i in range(4)]
    for s, exp in zip(popped, expected_ts):
        assert math.isclose(s.timestamp, exp, rel_tol=0, abs_tol=1e-9)


def test_post_eeg_batch_endpoint_valid(client):
    resp = client.post(
        "/eeg",
        json={
            "device_id": "neuroband_01",
            "sequence": 1,
            "sample_rate": 250,
            "timestamp_ms": 12345678,
            "samples": [2048, 2051, 2045, 2058],
            "source_type": "real",
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["device_id"] == "neuroband_01"
    assert body["accepted"] == 4
    assert body["dropped"] == 0
    assert body["is_simulated"] is False


def test_post_eeg_legacy_payload_compat(client):
    resp = client.post("/eeg", json={"value": 2048})
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert body["device_id"] == "esp32_legacy"
    assert body["accepted"] == 1


# ---------------------------------------------------------------------------
# 2. Invalid payload rejection
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "payload",
    [
        # Empty samples
        {"device_id": "neuroband_01", "sequence": 1, "sample_rate": 250, "samples": []},
        # Oversized batch
        {
            "device_id": "neuroband_01",
            "sequence": 1,
            "sample_rate": 250,
            "samples": [2048] * (MAX_BATCH_SIZE + 1),
        },
        # Unsupported sample rate
        {"device_id": "neuroband_01", "sequence": 1, "sample_rate": 500, "samples": [2048]},
        # Negative sequence
        {"device_id": "neuroband_01", "sequence": -1, "sample_rate": 250, "samples": [2048]},
        # Blank device_id
        {"device_id": "   ", "sequence": 1, "sample_rate": 250, "samples": [2048]},
        # Boolean in samples
        {"device_id": "neuroband_01", "sequence": 1, "sample_rate": 250, "samples": [True]},
        # Boolean sequence
        {"device_id": "neuroband_01", "sequence": True, "sample_rate": 250, "samples": [2048]},
    ],
)
def test_invalid_payload_rejected(client, payload):
    resp = client.post("/eeg", json=payload)
    assert resp.status_code == 422


def test_nan_inf_rejected(client):
    for raw in ['{"device_id":"d1","sequence":1,"sample_rate":250,"samples":[NaN]}',
                '{"device_id":"d1","sequence":1,"sample_rate":250,"samples":[Infinity]}']:
        resp = client.post("/eeg", content=raw, headers={"Content-Type": "application/json"})
        assert resp.status_code == 422


# ---------------------------------------------------------------------------
# 3. Multiple device queues & 4. Sequence gaps & 5. Queue overflow
# ---------------------------------------------------------------------------


def test_multiple_device_queues_isolated():
    reg = DeviceStreamRegistry()
    reg.push_batch("dev_a", [100, 101], sequence=0)
    reg.push_batch("dev_b", [200, 201], sequence=0)

    assert reg.pop_sample("dev_a", timeout=0.1).value == 100.0
    assert reg.pop_sample("dev_b", timeout=0.1).value == 200.0
    assert reg.pop_sample("dev_a", timeout=0.1).value == 101.0
    assert reg.pop_sample("dev_b", timeout=0.1).value == 201.0
    assert reg.pop_sample("dev_a", timeout=0.05) is None


def test_sequence_gap_detection():
    reg = DeviceStreamRegistry()
    s1 = reg.push_batch("dev_seq", [1, 2], sequence=10)
    assert s1["sequence_gap"] == 0

    s2 = reg.push_batch("dev_seq", [3, 4], sequence=13)
    assert s2["sequence_gap"] == 2
    assert s2["sequence_gaps_total"] == 2

    stats = reg.get_stats("dev_seq")
    assert stats["sequence_gaps"] == 2
    assert stats["last_sequence"] == 13


def test_queue_overflow_drops_oldest_and_counts():
    reg = DeviceStreamRegistry(default_max_queue_size=5)
    res = reg.push_batch("dev_full", list(range(8)), sequence=1)
    assert res["accepted"] == 8
    assert res["dropped"] == 3
    assert res["total_dropped"] == 3
    assert res["queue_depth"] == 5

    remaining = [reg.pop_sample("dev_full", timeout=0.05).value for _ in range(5)]
    assert remaining == [3.0, 4.0, 5.0, 6.0, 7.0]


# ---------------------------------------------------------------------------
# 6. Device-specific pipeline/buffer/EMA isolation
# ---------------------------------------------------------------------------


def test_device_specific_pipeline_isolation():
    reg = DeviceStreamRegistry()
    # High-beta wave (focused) for dev_1, high-theta/alpha wave for dev_2
    wave_1 = _make_eeg_wave(570, beta_amp=25.0, alpha_amp=10.0, theta_amp=8.0)
    wave_2 = _make_eeg_wave(570, beta_amp=5.0, alpha_amp=15.0, theta_amp=22.0)

    reg.push_batch("dev_1", wave_1[:250], sequence=0, source_type="synthetic")
    reg.push_batch("dev_1", wave_1[250:], sequence=1, source_type="synthetic")
    reg.push_batch("dev_2", wave_2[:250], sequence=0, source_type="synthetic")
    reg.push_batch("dev_2", wave_2[250:], sequence=1, source_type="synthetic")

    src_1 = ESP32Source("dev_1", registry=reg, poll_timeout=0.05)
    src_2 = ESP32Source("dev_2", registry=reg, poll_timeout=0.05)

    pipe_1 = FocusPipeline(src_1, ema_alpha=0.3, enable_logging=False)
    pipe_2 = FocusPipeline(src_2, ema_alpha=0.3, enable_logging=False)

    try:
        res_1 = next(pipe_1.run())
        res_2 = next(pipe_2.run())
    finally:
        src_1.stop()
        src_2.stop()

    assert res_1["device_id"] == "dev_1"
    assert res_2["device_id"] == "dev_2"
    assert res_1["beta"] > res_2["beta"]
    assert res_1["focus_score"] > res_2["focus_score"]


# ---------------------------------------------------------------------------
# 7. Existing CSV & Serial compatibility
# ---------------------------------------------------------------------------


def test_csv_replay_source_compatibility(tmp_path: Path):
    csv_path = tmp_path / "sample_eeg.csv"
    samples = _make_eeg_wave(520)
    with open(csv_path, "w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["timestamp", "value"])
        for i, val in enumerate(samples):
            writer.writerow([i / FS, val])

    source = CSVReplaySource(str(csv_path), realtime=False)
    pipeline = FocusPipeline(source, ema_alpha=0.3)
    results = list(pipeline.run())

    assert len(results) >= 1
    assert results[0]["source_type"] == "csv"
    assert results[0]["is_simulated"] is False
    assert results[0]["is_replay"] is True
    assert "focus_score" in results[0]


def test_serial_source_compatibility():
    samples = _make_eeg_wave(520)
    lines = [b"incomplete\n"] + [f"{int(round(v))}\n".encode() for v in samples]

    mock_ser = MagicMock()
    mock_ser.readline.side_effect = lines + [OSError("disconnected")]

    with patch("core.source.serial.Serial", return_value=mock_ser):
        source = SerialSource(port="COM6", baud=115200)
        pipeline = FocusPipeline(source, ema_alpha=0.3, enable_logging=False)
        results = list(pipeline.run())

    assert len(results) >= 1
    assert results[0]["source_type"] == "serial"
    assert results[0]["is_simulated"] is False


# ---------------------------------------------------------------------------
# 8. Multiple WebSocket subscribers (/ws/eeg and /ws/class)
# ---------------------------------------------------------------------------


def test_multiple_websocket_subscribers_esp32(client):
    wave = _make_eeg_wave(560)

    with client.websocket_connect("/ws/eeg?mode=esp32&device_id=nb_multi") as ws1, \
         client.websocket_connect("/ws/eeg?mode=esp32&device_id=nb_multi") as ws2:
        # Push 560 samples in 2 batches -> triggers at least 1 window (500 samples)
        r1 = client.post(
            "/eeg",
            json={
                "device_id": "nb_multi",
                "sequence": 0,
                "sample_rate": 250,
                "timestamp_ms": 1000,
                "samples": wave[:280],
                "source_type": "synthetic",
            },
        )
        r2 = client.post(
            "/eeg",
            json={
                "device_id": "nb_multi",
                "sequence": 1,
                "sample_rate": 250,
                "timestamp_ms": 2120,
                "samples": wave[280:],
                "source_type": "synthetic",
            },
        )
        assert r1.status_code == 200 and r2.status_code == 200

        msg1 = ws1.receive_json()
        msg2 = ws2.receive_json()

        assert msg1["device_id"] == "nb_multi"
        assert msg2["device_id"] == "nb_multi"
        assert msg1["focus_score"] == msg2["focus_score"]
        assert msg1["is_simulated"] is True


def test_multiple_class_websocket_subscribers(client):
    wave = _make_eeg_wave(520)
    client.post(
        "/eeg",
        json={
            "device_id": "student_01",
            "sequence": 0,
            "sample_rate": 250,
            "samples": wave[:260],
            "source_type": "synthetic",
        },
    )
    client.post(
        "/eeg",
        json={
            "device_id": "student_01",
            "sequence": 1,
            "sample_rate": 250,
            "samples": wave[260:],
            "source_type": "synthetic",
        },
    )

    # Give background worker a brief moment to process the 520-sample window
    deadline = time.time() + 2.0
    while "student_01" not in manager.run_all() and time.time() < deadline:
        time.sleep(0.05)

    with client.websocket_connect("/ws/class") as c1, \
         client.websocket_connect("/ws/class") as c2:
        snap1 = c1.receive_json()
        snap2 = c2.receive_json()

        assert snap1["type"] == "class_update"
        assert snap2["type"] == "class_update"
        assert "student_01" in snap1["students"]
        assert "student_01" in snap2["students"]


# ---------------------------------------------------------------------------
# 9. Synthetic vs real data separation (no log contamination)
# ---------------------------------------------------------------------------


def test_synthetic_data_never_logs_to_real_feature_log(tmp_path: Path):
    reg = DeviceStreamRegistry()
    wave = _make_eeg_wave(520)
    reg.push_batch("sim_01", wave[:260], sequence=0, source_type="synthetic")
    reg.push_batch("sim_01", wave[260:], sequence=1, source_type="synthetic")

    src_sim = ESP32Source("sim_01", registry=reg, poll_timeout=0.05)
    # Even if enable_logging=True is passed, synthetic streams must not log
    pipe_sim = FocusPipeline(src_sim, enable_logging=True)
    assert pipe_sim._logger is None
    try:
        frame = next(pipe_sim.run())
    finally:
        src_sim.stop()
    assert frame["is_simulated"] is True
    assert frame["source_type"] == "synthetic"


def test_real_data_logs_with_metadata(tmp_path: Path):
    log_file = tmp_path / "features_real.csv"
    reg = DeviceStreamRegistry()
    wave = _make_eeg_wave(520)
    reg.push_batch("real_01", wave[:260], sequence=5, source_type="real")
    reg.push_batch("real_01", wave[260:], sequence=6, source_type="real")

    src_real = ESP32Source("real_01", registry=reg, poll_timeout=0.05)
    pipe_real = FocusPipeline(src_real, enable_logging=False)
    pipe_real._logger = FeatureLogger(filepath=str(log_file))

    try:
        frame = next(pipe_real.run())
    finally:
        src_real.stop()
        pipe_real._logger.close()

    assert frame["is_simulated"] is False
    assert frame["source_type"] == "real"
    assert log_file.exists()

    with open(log_file, "r") as f:
        rows = list(csv.DictReader(f))
    assert len(rows) == 1
    assert rows[0]["device_id"] == "real_01"
    assert rows[0]["source_type"] == "real"


# ---------------------------------------------------------------------------
# 10. Sample continuity, overflow discontinuity & device reboot handling
# ---------------------------------------------------------------------------


def test_sequence_gap_resets_sliding_window_buffer():
    """A sequence gap must discard the partial window rather than spanning a gap."""
    reg = DeviceStreamRegistry()
    # Push 300 samples (< 500 window), then jump sequence 0 -> 2 with 300 samples.
    # Total pushed = 600, which would emit a window if buffer were NOT reset.
    wave = _make_eeg_wave(300)
    reg.push_batch("dev_gap", wave, sequence=0, timestamp_ms=1000, source_type="real")
    reg.push_batch("dev_gap", wave, sequence=2, timestamp_ms=3000, source_type="real")

    src = ESP32Source("dev_gap", registry=reg, poll_timeout=0.05)
    pipe = FocusPipeline(src, enable_logging=False)
    gen = pipe.run()

    # Stop source after queue drains by pushing a background stop or unregistering
    import threading
    threading.Timer(0.15, src.stop).start()
    results = list(gen)
    # Neither half had 500 contiguous samples, so 0 windows should be emitted
    assert results == []


def test_device_reboot_resets_session_and_buffer():
    """Sequence/timestamp reset on reboot must clear old session state."""
    reg = DeviceStreamRegistry()
    wave_old = _make_eeg_wave(300)
    wave_new = _make_eeg_wave(520)

    # Old session at sequence=50, timestamp_ms=50_000
    reg.push_batch("dev_reboot", wave_old, sequence=50, timestamp_ms=50_000, source_type="real")
    # Device reboots: sequence=0, timestamp_ms=100
    stats = reg.push_batch("dev_reboot", wave_new[:260], sequence=0, timestamp_ms=100, source_type="real")
    assert stats["session_reset"] is True
    assert stats["session_resets_total"] == 1
    reg.push_batch("dev_reboot", wave_new[260:], sequence=1, timestamp_ms=1140, source_type="real")

    src = ESP32Source("dev_reboot", registry=reg, poll_timeout=0.05)
    pipe = FocusPipeline(src, enable_logging=False)
    try:
        frame = next(pipe.run())
    finally:
        src.stop()

    assert frame["device_id"] == "dev_reboot"
    assert frame["sequence"] == 1
    # Timestamp should come from the new session (1.14s + offset), not 50s
    assert frame["timestamp"] < 10.0


def test_replay_vs_synthetic_distinction(client):
    resp_replay = client.post(
        "/eeg",
        json={
            "device_id": "replay_01",
            "sequence": 0,
            "sample_rate": 250,
            "samples": [2048, 2050],
            "source_type": "csv",
        },
    )
    assert resp_replay.status_code == 200
    body = resp_replay.json()
    assert body["is_replay"] is True
    assert body["is_simulated"] is False

    resp_sim = client.post(
        "/eeg",
        json={
            "device_id": "sim_02",
            "sequence": 0,
            "sample_rate": 250,
            "samples": [2048, 2050],
            "source_type": "synthetic",
        },
    )
    assert resp_sim.status_code == 200
    body_sim = resp_sim.json()
    assert body_sim["is_replay"] is False
    assert body_sim["is_simulated"] is True


def test_explicit_discontinuity_resets_buffer_with_contiguous_sequence(client):
    """
    Simulate ESP32 flushing a partial 12-sample batch before a missed deadline,
    then starting a fresh batch with discontinuity=True and contiguous sequence.
    """
    wave_prefix = _make_eeg_wave(300)
    wave_partial = _make_eeg_wave(12)
    wave_post = _make_eeg_wave(300)

    # 312 samples (< 500 window) before discontinuity
    r0 = client.post(
        "/eeg",
        json={
            "device_id": "esp_disc",
            "sequence": 0,
            "sample_rate": 250,
            "timestamp_ms": 1000,
            "samples": wave_prefix,
            "source_type": "real",
            "discontinuity": False,
        },
    )
    r1 = client.post(
        "/eeg",
        json={
            "device_id": "esp_disc",
            "sequence": 1,
            "sample_rate": 250,
            "timestamp_ms": 2200,
            "samples": wave_partial,
            "source_type": "real",
            "discontinuity": False,
        },
    )
    # Missed deadline occurred -> fresh batch with contiguous sequence=2 and discontinuity=True
    r2 = client.post(
        "/eeg",
        json={
            "device_id": "esp_disc",
            "sequence": 2,
            "sample_rate": 250,
            "timestamp_ms": 2260,
            "samples": wave_post,
            "source_type": "real",
            "discontinuity": True,
        },
    )
    assert r0.status_code == 200 and r1.status_code == 200 and r2.status_code == 200
    assert r2.json()["discontinuity"] is True
    assert r2.json()["sequence_gap"] == 0

    stats = default_registry.get_stats("esp_disc")
    assert stats["sequence_gaps"] == 0
    assert stats["discontinuities_total"] == 1
    assert stats["dropped_samples"] == 0

    # Drain via worker: 312 + 300 = 612 total samples, but buffer was reset at sample 313,
    # so NO window should have been emitted yet!
    time.sleep(0.15)
    assert "esp_disc" not in manager.run_all()

    # Now push 220 more contiguous samples (300 + 220 = 520 >= 500) -> emits a window
    r3 = client.post(
        "/eeg",
        json={
            "device_id": "esp_disc",
            "sequence": 3,
            "sample_rate": 250,
            "timestamp_ms": 3460,
            "samples": _make_eeg_wave(220),
            "source_type": "real",
            "discontinuity": False,
        },
    )
    assert r3.status_code == 200
    deadline = time.time() + 2.0
    while "esp_disc" not in manager.run_all() and time.time() < deadline:
        time.sleep(0.05)
    assert "esp_disc" in manager.run_all()


# ---------------------------------------------------------------------------
# 11. Raw ESP32 recording for CSVReplaySource simulation
# ---------------------------------------------------------------------------


def test_raw_recorder_records_real_only_and_is_replayable(tmp_path: Path):
    rec = RawSampleRecorder(output_dir=str(tmp_path))
    wave = _make_eeg_wave(520)

    # Synthetic and replay batches must NOT be recorded
    assert rec.record_batch("sim_dev", wave[:25], is_simulated=True) is None
    assert rec.record_batch("rep_dev", wave[:25], is_replay=True) is None
    assert rec.status() == []

    # Real batch IS recorded and can be replayed by CSVReplaySource
    path1 = rec.record_batch("real_dev", wave[:260], sample_rate=250, timestamp_ms=1000)
    path2 = rec.record_batch("real_dev", wave[260:], sample_rate=250, timestamp_ms=2040)
    assert path1 is not None and path1 == path2
    closed = rec.stop_device("real_dev")
    assert closed["samples_written"] == 520

    replay = CSVReplaySource(path1, realtime=False)
    pipe = FocusPipeline(replay, enable_logging=False)
    frames = list(pipe.run())
    assert len(frames) >= 1
    assert frames[0]["source_type"] == "csv"
    assert frames[0]["is_replay"] is True


def test_post_eeg_real_creates_recording_endpoint(client):
    resp = client.post(
        "/eeg",
        json={
            "device_id": "neuroband_live",
            "sequence": 0,
            "sample_rate": 250,
            "timestamp_ms": 5000,
            "samples": [2048, 2050, 2052],
            "source_type": "real",
        },
    )
    assert resp.status_code == 200

    recs = client.get("/recordings").json()["recordings"]
    assert len(recs) == 1
    assert recs[0]["device_id"] == "neuroband_live"
    assert recs[0]["samples_written"] == 3

    stop_resp = client.post("/recordings/neuroband_live/stop").json()
    assert stop_resp["status"] == "stopped"
    assert stop_resp["samples_written"] == 3


# ---------------------------------------------------------------------------
# 12. Research library, derived synthetic & software-generated EEG
# ---------------------------------------------------------------------------


def test_research_endpoints_analyze_derive_and_generate(client, tmp_path: Path, monkeypatch):
    import core.research as research_mod
    import api.main as main_mod

    rec_dir = tmp_path / "rec_lib"
    rec_dir.mkdir()
    monkeypatch.setattr(research_mod, "RECORDER_DIR", str(rec_dir))
    monkeypatch.setattr(main_mod, "_safe_recording_path", lambda fn: research_mod._safe_recording_path(fn, str(rec_dir)))
    monkeypatch.setattr(main_mod, "list_recordings", lambda: research_mod.list_recordings(str(rec_dir)))
    monkeypatch.setattr(main_mod, "analyze_recording", lambda fn: research_mod.analyze_recording(fn, str(rec_dir)))
    monkeypatch.setattr(main_mod, "derive_synthetic_recording", lambda fn, b: research_mod.derive_synthetic_recording(fn, b, str(rec_dir)))
    monkeypatch.setattr(main_mod, "generate_synthetic_eeg", lambda b: research_mod.generate_synthetic_eeg(b, str(rec_dir)))

    # 1. Generate software synthetic EEG
    gen_resp = client.post(
        "/api/synthetic/generate",
        json={"duration_sec": 3.0, "theta_amp": 10, "alpha_amp": 15, "beta_amp": 20, "noise_std": 2.0, "save": True},
    )
    assert gen_resp.status_code == 200
    gen_body = gen_resp.json()
    assert gen_body["provenance"]["kind"] == "generated_synthetic"
    fname = gen_body["filename"]
    assert fname is not None

    # 2. List recordings
    list_resp = client.get("/api/recordings").json()
    assert len(list_resp["recordings"]) == 1
    assert list_resp["recordings"][0]["filename"] == fname
    assert list_resp["recordings"][0]["is_simulated"] is True

    # 3. Analyze recording
    ana_resp = client.get(f"/api/recordings/{fname}")
    assert ana_resp.status_code == 200
    ana = ana_resp.json()
    assert ana["sample_count"] == 750
    assert ana["summary"]["total_windows"] >= 1
    assert len(ana["waveform"]) > 0

    # 4. Derive synthetic dataset with provenance (original untouched)
    drv_resp = client.post(
        f"/api/recordings/{fname}/derive",
        json={"amplitude_scale": 1.2, "gaussian_noise_std": 3.0, "beta_scale": 1.3},
    )
    assert drv_resp.status_code == 200
    drv = drv_resp.json()
    assert drv["filename"] != fname
    assert drv["provenance"]["original_recording"] == fname
    assert drv["provenance"]["kind"] == "derived_synthetic"
    assert "amplitude_scale" in drv["provenance"]["applied_transformations"]

    # 5. Controllable replay over WebSocket
    with client.websocket_connect(f"/ws/eeg?mode=replay&recording={fname}&speed=4.0") as ws:
        frame = ws.receive_json()
        assert frame["is_replay"] is True
        assert frame["source_type"] == "csv"
        assert "waveform" in frame and len(frame["waveform"]) == 62
        ws.send_json({"action": "pause"})
        ws.send_json({"action": "resume"})


# ---------------------------------------------------------------------------
# 13. Simulated Classroom Engine (multi-student independent streams)
# ---------------------------------------------------------------------------


def test_simulated_classroom_lifecycle_and_cleanup(client):
    # Starts idle by default
    init_status = client.get("/api/sim/classroom").json()
    assert init_status["state"] == "idle"

    # Start 5 virtual students
    start_resp = client.post(
        "/api/sim/classroom/start",
        json={"student_count": 5, "sample_rate": 250, "seed": 123},
    )
    assert start_resp.status_code == 200
    st = start_resp.json()
    assert st["state"] == "running"
    assert st["student_count"] == 5

    # Let it generate a few batches
    time.sleep(0.35)
    devices = client.get("/devices").json()["devices"]
    sim_ids = sorted(d["device_id"] for d in devices if d["device_id"].startswith("neuroband_sim_"))
    assert sim_ids == [
        "neuroband_sim_01",
        "neuroband_sim_02",
        "neuroband_sim_03",
        "neuroband_sim_04",
        "neuroband_sim_05",
    ]
    assert all(d["is_simulated"] is True and d["source_type"] == "synthetic" for d in devices)

    # Pause & Resume
    assert client.post("/api/sim/classroom/pause").json()["state"] == "paused"
    assert client.post("/api/sim/classroom/resume").json()["state"] == "running"

    # Save snapshot for neuroband_sim_01
    save_resp = client.post("/api/sim/classroom/save", json={"device_id": "neuroband_sim_01"})
    assert save_resp.status_code == 200
    assert len(save_resp.json()["files"]) == 1
    assert save_resp.json()["files"][0]["device_id"] == "neuroband_sim_01"

    # Resize down to 2 students -> no orphaned neuroband_sim_03..05
    res_resp = client.post("/api/sim/classroom/restart", json={"student_count": 2})
    assert res_resp.status_code == 200
    devices_after = client.get("/devices").json()["devices"]
    sim_ids_after = sorted(d["device_id"] for d in devices_after if d["device_id"].startswith("neuroband_sim_"))
    assert sim_ids_after == ["neuroband_sim_01", "neuroband_sim_02"]

    # Stop cleans up all virtual devices
    stop_resp = client.post("/api/sim/classroom/stop").json()
    assert stop_resp["state"] == "idle"
    assert client.get("/devices").json()["devices"] == []


# ---------------------------------------------------------------------------
# 14. Recording library endpoint (regression: "Failed to fetch")
# ---------------------------------------------------------------------------


def test_api_recordings_endpoint_unpatched_returns_list(client):
    """The /recordings route handler once shadowed core.research.list_recordings,
    so /api/recordings returned a coroutine -> HTTP 500 without CORS headers."""
    import core.research as research_mod
    import api.main as main_mod

    assert main_mod.list_recordings is research_mod.list_recordings
    resp = client.get("/api/recordings", headers={"Origin": "http://localhost:3000"})
    assert resp.status_code == 200
    assert resp.headers["access-control-allow-origin"] == "http://localhost:3000"
    assert isinstance(resp.json()["recordings"], list)


def test_library_lists_generated_sim_and_real_with_provenance(client, tmp_path: Path, monkeypatch):
    import core.research as research_mod
    import api.main as main_mod

    rec_dir = tmp_path / "lib"
    rec_dir.mkdir()
    monkeypatch.setattr(main_mod, "list_recordings", lambda: research_mod.list_recordings(str(rec_dir)))
    monkeypatch.setattr(main_mod, "generate_synthetic_eeg", lambda b: research_mod.generate_synthetic_eeg(b, str(rec_dir)))
    default_recorder.output_dir = str(rec_dir)
    sim_engine._recorder_dir = str(rec_dir)

    gen = client.post("/api/synthetic/generate", json={"duration_sec": 2.0}).json()["filename"]

    client.post("/api/sim/classroom/start", json={"student_count": 2, "seed": 1})
    time.sleep(0.3)
    sim_files = [f["filename"] for f in client.post("/api/sim/classroom/save", json={}).json()["files"]]
    client.post("/api/sim/classroom/stop")

    client.post("/eeg", json={"device_id": "neuroband_live", "sequence": 0, "sample_rate": 250,
                              "samples": [2048, 2050, 2052], "source_type": "real"})
    real = client.post("/recordings/neuroband_live/stop").json()["filename"]

    recs = {r["filename"]: r for r in client.get("/api/recordings").json()["recordings"]}
    assert set(recs) == {gen, real, *sim_files}
    assert recs[gen]["kind"] == "generated_synthetic" and recs[gen]["is_simulated"] is True
    assert all(recs[f]["kind"] == "generated_synthetic" for f in sim_files)
    assert recs[real]["kind"] == "recorded" and recs[real]["is_simulated"] is False
