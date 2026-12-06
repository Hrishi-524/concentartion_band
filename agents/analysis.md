Ran list repository files
Ran check hidden and config files
Analyzed requirements.txt:L1-23
Analyzed config.py:L1-16
Analyzed run.py:L1-4
Analyzed run_debug.py:L1-15
Analyzed main.py:L1-138
Analyzed schemas.py:L1-18
Analyzed source.py:L1-92
Analyzed buffer.py:L1-30
Analyzed pipeline.py:L1-55
Analyzed processor.py:L1-247
Analyzed scorer.py:L1-71
Analyzed logger.py:L1-60
Analyzed multi_manager.py:L1-32
Analyzed train_model.py:L1-67
Analyzed record_eeg.py:L1-37
Analyzed process_eeg.py:L1-85
Analyzed esp-sketch.ino:L1-41
Analyzed aurduino-sketch.ino:L1-11
Analyzed test_ws_page.html:L1-27
Analyzed useEEGStream.ts:L1-49
Analyzed useClassStream.ts:L1-85
Analyzed api.ts:L1-88
Analyzed eeg.ts:L1-27
Analyzed SourceControl.tsx:L1-43
Analyzed page.tsx:L1-100
Analyzed README.md:L1-166
Analyzed .gitignore:L1-13
Ran check recorder directory contents
Analyzed page.tsx:L1-60

# NeuroBand Backend Architecture & ESP32 Upgrade Inspection Report

---

## 1. Executive Summary

The NeuroBand backend is a FastAPI-based real-time EEG signal processing and streaming service located in `backend/`. It uses a synchronous generator-based pipeline (`StreamSource` → `SlidingWindowBuffer` → `process_window` → `compute_focus_score` → EMA smoothing) bridged to FastAPI WebSockets (`/ws/eeg` and `/ws/class`) via thread-pool execution (`loop.run_in_executor`) or direct synchronous calls.

While the core signal-processing pipeline (`backend/core/processor.py`, `backend/core/buffer.py`, `backend/core/pipeline.py`) is functional for single-stream CSV replay and Arduino serial input, **the current ESP32 HTTP ingestion path (`POST /eeg` + `ESP32Source`) is an incomplete prototype with critical runtime defects**:
1. **Broken state sharing (`NameError`)**: `POST /eeg` in [main.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/api/main.py#L114-L119) writes to `api.main.latest_value`, whereas [ESP32Source.stream](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/source.py#L84-L92) declares `global latest_value` inside `core.source`, where `latest_value` is undefined.
2. **Sample duplication/loss**: `ESP32Source` polls a single scalar value every `1/250` s instead of consuming a sample queue/ring buffer, which will drop samples on jitter or duplicate stale samples.
3. **No device/stream routing or batching**: `POST /eeg` accepts only `{"value": <number>}` with no `device_id`, `sequence`, `sample_rate`, `timestamp`, or `samples[]` array.
4. **Multi-user support is hardcoded to local CSVs**: `MultiUserManager` in [multi_manager.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/multi_manager.py#L4-L32) only wraps static `CSVReplaySource` instances (`user_1`, `user_2`) and cannot accept live HTTP/ESP32 streams.

---

## 2. Existing Backend Architecture

### Directory & Module Breakdown
- **Main Application Entry Point**:
  - [run.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/run.py#L1-L4): Launches `uvicorn.run("api.main:app", reload=True, host="0.0.0.0", port=8000)`.
  - [run_debug.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/run_debug.py#L1-L15): Standalone CLI debug script running `FocusPipeline` on a CSV file without FastAPI.
  - [config.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/config.py#L1-L16): Central constants (`FS = 250`, `WINDOW_SIZE = 500`, `STEP_SIZE = 62`, `SERIAL_PORT = "COM6"`, `BAUD_RATE = 115200`, `BANDS`, and artifact thresholds).
- **API Routes & WebSocket Endpoints** ([main.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/api/main.py)):
  - `POST /eeg` (`receive_eeg`): Receives a single JSON sample `{"value": ...}` and stores it in a module-level global `latest_value`.
  - `WS /ws/eeg` (`eeg_stream`): Accepts query params `mode` (`"csv"`, `"serial"`, `"esp32"`) and `file` (`"highfocus"`, `"relaxed"`), instantiates a `FocusPipeline`, and streams processed windows to the connected client.
  - `WS /ws/class` (`class_stream`): Streams classroom snapshots every `0.25` s from a global `MultiUserManager` instance (`manager`).
  - [schemas.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/api/schemas.py#L4-L18): Defines `EEGFrame(BaseModel)` (currently unused by `api/main.py`, and omits `ml_state` and `ml_confidence`).
- **EEG Data Ingestion** ([source.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/source.py)):
  - `StreamSource` (ABC) with implementations `CSVReplaySource`, `SerialSource`, and `ESP32Source`.
- **Buffering & Stream Management**:
  - [buffer.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/buffer.py#L6-L30): `SlidingWindowBuffer` accumulates samples into a `collections.deque(maxlen=500)` and emits a `numpy.ndarray` every `62` samples.
  - [pipeline.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/pipeline.py#L9-L55): `FocusPipeline` orchestrates source → buffer → processor → scorer → EMA → logger.
  - [multi_manager.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/multi_manager.py#L4-L32): `MultiUserManager` manages multiple `CSVReplaySource` + `FocusPipeline` generators (`user_1`, `user_2`).
- **Signal Processing & ML Inference**:
  - [processor.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/processor.py#L105-L247): DC removal, 1–40 Hz Butterworth bandpass filter, artifact checks, Hanning-windowed FFT band power extraction, and `RandomForestClassifier` inference (`ml/model.pkl`).
  - [scorer.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/scorer.py#L42-L71): `compute_focus_score` computes a normalized heuristic focus score (or loads `backend/models/focus_model.pkl` if present; that file does not exist).
  - [train_model.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/ml/train_model.py#L1-L67): Offline script that trains `RandomForestClassifier(n_estimators=50)` and saves `ml/model.pkl`.
- **Storage & Logging**:
  - No database models or ORM are present.
  - [logger.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/logger.py#L23-L60): `FeatureLogger` appends clean (non-artifact) feature rows to `backend/logs/features.csv`.
  - [record_eeg.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/recorder/record_eeg.py#L1-L37) & [process_eeg.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/recorder/process_eeg.py#L1-L85): Offline serial recording and matplotlib analysis scripts.

---

## 3. Current EEG API Contract

### `POST /eeg` Implementation
- **File & Function**: `receive_eeg` in [main.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/api/main.py#L114-L119)
- **HTTP Method & Path**: `POST /eeg`
- **Source Code**:
```python
latest_value = None
...
@app.post("/eeg")
async def receive_eeg(req: Request):
    global latest_value
    data = await req.json()
    latest_value = data["value"]
    return {"status": "ok"}
```
- **Expected Request Payload & Schema**: Unvalidated raw JSON object containing a `"value"` key (e.g., `{"value": 2048}`). No Pydantic model is used.
- **Single Sample vs. Batch**: Accepts only a single scalar sample per HTTP request.
- **Validation**: None. Missing `"value"` raises `KeyError` (HTTP 500); malformed JSON raises `json.JSONDecodeError` (HTTP 500); non-numeric `"value"` is accepted at `POST /eeg` and would later fail on `float(latest_value)` inside `ESP32Source`.
- **Post-Receipt Behavior**: Overwrites `api.main.latest_value` in memory and immediately returns `{"status": "ok"}`. It does **not** push to a queue, buffer, or `FocusPipeline`.
- **Timestamps & Device IDs**: Not supported. `ESP32Source` synthesizes `time.time()` on read, not at acquisition time.
- **Error Handling**: None implemented on `POST /eeg`.

---

## 4. Complete EEG Processing Pipeline

```
Data Source (StreamSource.stream())
  │ yields (ts: float, value: float)
  ▼
SlidingWindowBuffer.push(value)        [backend/core/buffer.py]
  │ deque(maxlen=500); every 62 samples returns np.ndarray(500,)
  ▼
process_window(window)                 [backend/core/processor.py]
  ├─ remove_dc(window)                 → signal - np.mean(signal)
  ├─ bandpass_filter(signal, 250, 1, 40, order=4)  → scipy butter + filtfilt
  ├─ check_artifact(signal)            → amp > 200 | std > 80 | std < 0.5
  ├─ extract_features(signal)          → Hanning + rfft + band powers + spectral artifact checks
  └─ model.predict / predict_proba     → ml/model.pkl (RandomForestClassifier)
  ▼
FocusPipeline.run()                    [backend/core/pipeline.py]
  ├─ If artifact: yields {**self._last, "artifact": True, "timestamp": ts} (if _last exists)
  ├─ compute_focus_score(result)       [backend/core/scorer.py]
  ├─ EMA smoothing (alpha = 0.3)
  ├─ FeatureLogger.log(result)         → backend/logs/features.csv
  ▼
WebSocket (/ws/eeg or /ws/class) → Next.js Dashboard
```

### Detailed Parameters & Behavior
- **Sampling-Rate Assumptions**: Hardcoded `FS = 250` Hz in [config.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/config.py#L1). `bandpass_filter` and `np.fft.rfftfreq(len(windowed), 1 / FS)` assume uniform 250 Hz spacing.
- **Window Size & Overlap**: `WINDOW_SIZE = 500` samples (2.0 s at 250 Hz), `STEP_SIZE = 62` samples (`FS // 4`, ~0.248 s, ~87.6% overlap). Processing operates on **complete 500-sample windows**, not individual samples.
- **Filters & Frequency Bands**:
  - 4th-order Butterworth bandpass filter (`1`–`40` Hz) via `scipy.signal.butter` and zero-phase `filtfilt` ([processor.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/processor.py#L122-L125)).
  - Bands ([config.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/config.py#L7-L11)): `theta` (4–8 Hz), `alpha` (8–13 Hz), `beta` (13–30 Hz).
- **Artifact Handling**:
  - Time-domain ([check_artifact](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/processor.py#L139-L152)): `amp > 200` (`"amplitude_spike"`), `std > 80` (`"high_noise"`), `std < 0.5` (`"flat_signal"`).
  - Spectral ([extract_features](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/processor.py#L171-L177)): `total < 1e-3` (`"low_power_signal"`), `raw_powers["beta"] > 0.9 * total` (`"beta_dominance_noise"`).
  - On artifact, `FocusPipeline.run()` emits the previous clean result with `"artifact": True` and the current `timestamp` (or skips if no clean window has been seen yet).
- **Feature Extraction**:
  - Applies `np.hanning(len(clean_signal))`, computes `rfft`, sums squared magnitudes per band (`theta_raw`, `alpha_raw`, `beta_raw`), normalizes by `total + 1e-6` (`theta`, `alpha`, `beta`), and computes clipped ratios `ratio_focus = clip(beta / (alpha + theta + EPS), 0, 5)` and `ratio_engage = clip(alpha / (theta + EPS), 0, 5)`, plus `variance` and `signal_std`.
- **ML Inference vs. Focus-Score Calculation**:
  - `process_window` runs `ml/model.pkl` on `[theta, alpha, beta, ratio_focus, ratio_engage, variance]` to produce `ml_state` (`"focused"` / `"distracted"`) and `ml_confidence`.
  - `compute_focus_score` in [scorer.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/scorer.py#L42-L71) checks for `backend/models/focus_model.pkl` (which does not exist), so it always uses the heuristic: `min(max(beta / (alpha + theta + 1e-6), 0.0), 3.0) / 3.0`.
- **EMA Smoothing**: Implemented in [FocusPipeline.run](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/pipeline.py#L37-L42) with `ema_alpha = 0.3`: `self._ema = 0.3 * raw_score + 0.7 * self._ema`.
- **Unused / Experimental Code**:
  - Lines 1–103 of [processor.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/processor.py#L1-L103): Commented-out v1 processor without bandpass filtering.
  - `generate_ai_insight(results)` in [main.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/api/main.py#L94-L112): Uncalled function referencing an undefined `call_llm(prompt)`.
  - `EEGFrame` in [schemas.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/api/schemas.py#L4-L18): Unreferenced Pydantic model.
  - `backend/models/focus_model.pkl` loader in [scorer.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/scorer.py#L19-L54): Dead branch unless a model is placed at that path.

---

## 5. Existing Data Sources

All data sources inherit from `StreamSource` in [source.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/source.py#L9-L17), which defines `stream() -> Generator[tuple[float, float], None, None]` yielding `(timestamp, raw_value)`:

| Source | Class & Location | Implementation |
|---|---|---|
| **CSV Replay** | `CSVReplaySource` ([source.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/source.py#L20-L44)) | Reads `timestamp` and `value` columns via `csv.DictReader`; sleeps `ts - prev_ts` when `realtime=True`. *(Note: `.csv` files are gitignored and not present in the repo.)* |
| **Arduino Serial** | `SerialSource` ([source.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/source.py#L47-L82)) | Opens `COM6` at `115200` baud via `pyserial`, reads one integer per line (`line.isdigit()`), and yields `(time.time(), float(line))`. Matches [aurduino-sketch.ino](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/aurduino-sketch/aurduino-sketch.ino#L1-L11) (`analogRead(A0)` + `delay(4)`). |
| **ESP32 / HTTP** | `ESP32Source` ([source.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/source.py#L84-L92)) | Intended to read `latest_value` every `1/250` s and yield `(time.time(), float(latest_value))`, paired with `POST /eeg` and [esp-sketch.ino](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/esp-sketch/esp-sketch.ino#L1-L41). Currently broken due to module-scope mismatch (`NameError` on `latest_value`). |

---

## 6. Frontend Communication Contract

### WebSocket Endpoints
1. **`WS /ws/eeg?mode=<csv|serial|esp32>&file=<highfocus|relaxed>`**
   - Consumed by [useEEGStream.ts](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/frontend/hooks/useEEGStream.ts#L22-L49) and [page.tsx](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/frontend/app/page.tsx#L14-L19).
   - Note: [SourceControl.tsx](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/frontend/components/SourceControl.tsx#L6-L19) currently only exposes `csv` (`highfocus`, `relaxed`) and `serial` in the UI; `esp32` is not wired into the frontend UI yet.
   - **Message format**: Raw JSON dict from `FocusPipeline.run()` containing `timestamp`, `theta`, `alpha`, `beta`, `theta_raw`, `alpha_raw`, `beta_raw`, `ratio_focus`, `ratio_engage`, `variance`, `signal_std`, `focus_score`, `focus_score_raw`, `artifact`, `ml_state`, `ml_confidence`.
2. **`WS /ws/class`**
   - Consumed by [useClassStream.ts](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/frontend/hooks/useClassStream.ts#L17-L85) on `/teacher`.
   - **Message format**:
     ```json
     {
       "type": "class_update",
       "students": { "user_1": { ...EEGFrame + ml_state + ml_confidence... }, "user_2": { ... } },
       "insight": "Class is highly focused."
     }
     ```

### HTTP Endpoints Used by Frontend
- None currently. [api.ts](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/frontend/lib/api.ts#L81-L88) defines `POST_EEG: "/eeg"`, `WS_EEG: "/ws/eeg"`, and `WS_CLASS: "/ws/class"`, using `NEXT_PUBLIC_BACKEND_URL` (default `http://localhost:8000`).

### Concurrency & Multi-Client Behavior
- `/ws/eeg`: Each WebSocket connection instantiates its own `get_source(mode, file)` and `FocusPipeline` in a thread-pool worker. Multiple clients can connect for `csv` mode, but **`serial` mode will fail for a second client** (exclusive OS COM port lock) and **`esp32` mode has no per-client/per-device isolation**.
- `/ws/class`: All connected `/ws/class` clients share a single global `manager = MultiUserManager(FILES)` in [main.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/api/main.py#L138), so two open teacher tabs will race on `next(obj["generator"])` and each receive every other update. Furthermore, `manager.run_all()` calls `CSVReplaySource` (which uses `time.sleep()`) directly inside the `async def class_stream` coroutine, blocking the FastAPI event loop.

---

## 7. ESP32 Integration Gap Analysis

Comparing the current prototype (`{"value": 2048}`) and the proposed future payload:
```json
{
  "device_id": "neuroband_01",
  "sequence": 1024,
  "sample_rate": 250,
  "samples": [2048, 2051, 2045, 2058]
}
```

| Requirement | Current State | Gap / Recommendation |
|---|---|---|
| **Batched transmission (`samples`)** | `POST /eeg` reads `data["value"]` (scalar). | Accept `samples: list[float \| int]` (non-empty, bounded length e.g. `1..500`). |
| **Device identification (`device_id`)** | None; single global `latest_value`. | Require `device_id: str` (e.g., `"neuroband_01"`) to route samples to a per-device queue/pipeline. |
| **Sequence numbers (`sequence`)** | None. | Accept `sequence: int` (`>= 0`) per batch to detect dropped or out-of-order HTTP packets and log gaps. |
| **Sample rate (`sample_rate`)** | Hardcoded `FS = 250` in `config.py`. | Accept optional `sample_rate: int` (default `250`). Validate against `FS` (or reject/warn if mismatched) since `SlidingWindowBuffer` and `bandpass_filter` assume `250` Hz. |
| **Timestamps** | Synthesized as `time.time()` in `ESP32Source`. | Support optional `timestamp_ms: int \| None` (device epoch/millis) or `timestamp: float \| None` for the batch start, and synthesize per-sample timestamps as `base_ts + i / sample_rate` when ingesting a batch. |
| **Non-blocking ingestion** | `ESP32Source` polls a single scalar at 250 Hz (and crashes with `NameError`). | Replace `latest_value` with a thread-safe per-device `collections.deque` or `queue.Queue` (bounded, e.g. `maxlen=2500` = 10s). `POST /eeg` enqueues all samples in the batch and returns `200 OK` immediately. |
| **ADC range / validation** | None. | Validate via Pydantic: `samples` values finite numbers (ESP32 12-bit ADC is `0..4095`, though allow `float` for flexibility/simulation). |

**Recommended Contract for `POST /eeg`** (backward-compatible option if needed, or clean v2):
- Require `device_id` (str), `sequence` (int >= 0), `samples` (list of numbers, `min_length=1`), optional `sample_rate` (int = 250), optional `timestamp` (float). Return `{"status": "ok", "device_id": ..., "accepted": len(samples)}`.

---

## 8. Multi-Student Support Assessment

- **Current Capability**: Only `MultiUserManager` ([multi_manager.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/multi_manager.py#L4-L32)) supports multiple streams, and it is **hardcoded** to `FILES = ["recorder/eeg_data_highfocus_beta.csv", "recorder/eeg_data_relaxed_lowfocus.csv"]` (`user_1`, `user_2`). It cannot dynamically register ESP32 devices or synthetic streams.
- **Necessary Changes for Device/Student/Session Identification**:
  1. Introduce a central **Stream Registry** (e.g., `StreamRegistry` / refactored `MultiUserManager`) keyed by `device_id` (and optionally mapped to `student_id` / `session_id` and `source_type`: `"esp32" | "csv" | "synthetic"`).
  2. Maintain an independent `(Queue/Buffer, FocusPipeline)` per `device_id` so each student's `SlidingWindowBuffer`, EMA state (`_ema`), and `_last` artifact fallback are isolated.
  3. Run each live stream's processing in its own background worker or on-batch-push, storing the latest processed `EEGFrame` per `device_id`, so `/ws/class` simply broadcasts the latest snapshots without calling blocking `next(generator)` calls on the event loop.
- **Isolating Synthetic vs. Real EEG Data**:
  - Tag every stream/frame with `source_type` (`"real"` vs. `"simulated"` / `"csv"` / `"synthetic"`) or `is_simulated: bool`.
  - Pass `enable_logging=False` to `FocusPipeline` (or write to a separate `logs/features_simulated.csv` / include `device_id` & `is_simulated` columns in `FeatureLogger`) so synthetic/replayed data never contaminates `backend/logs/features.csv` used for ML training.

---

## 9. Recommended Minimal Changes

1. **Fix & Upgrade `POST /eeg` with Pydantic Validation**: Define an `EEGBatchPayload` schema in `backend/api/schemas.py` (`device_id`, `sequence`, `sample_rate`, `samples`, optional `timestamp`) and validate incoming requests in `backend/api/main.py`.
2. **Replace `latest_value` with Per-Device Thread-Safe Queues**: Create a `DeviceStreamRegistry` (or extend `ESP32Source` in `backend/core/source.py`) holding a bounded `queue.Queue` / `deque` + `threading.Condition` per `device_id`. `POST /eeg` pushes `(ts_i, sample_i)` into the device's queue; `ESP32Source(device_id)` blocks on the queue and yields samples in order without polling or duplication.
3. **Add `device_id` Routing to `/ws/eeg`**: Allow `WS /ws/eeg?mode=esp32&device_id=neuroband_01` to attach to the corresponding device stream.
4. **Decouple `/ws/class` from Blocking `next()`**: Have `MultiUserManager` / `StreamRegistry` maintain background threads (or non-blocking state) for active devices/simulators and let `/ws/class` read the latest per-student `dict` snapshot every 250 ms without blocking the asyncio loop or mutating shared generators across multiple `/ws/class` clients.
5. **Isolate Logging for Simulated Streams**: Pass `enable_logging=False` (or separate log file) for simulated/CSV streams in `FocusPipeline`.

---

## 10. Files That Would Need Modification

- [backend/api/schemas.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/api/schemas.py): Add `EEGBatchPayload` (and optionally `device_id` / `is_simulated` / `ml_state` / `ml_confidence` to `EEGFrame`).
- [backend/api/main.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/api/main.py): Remove `latest_value`, update `POST /eeg`, update `get_source` / `/ws/eeg` for `device_id`, and fix `/ws/class` to read non-blocking snapshots.
- [backend/core/source.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/source.py): Fix `ESP32Source` to read from a thread-safe per-device queue instead of `global latest_value`, and optionally add a `SyntheticSource` for multi-student simulation.
- [backend/core/multi_manager.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/multi_manager.py): Support dynamic registration of `esp32`, `csv`, and `synthetic` streams with non-blocking snapshot retrieval.
- [backend/core/logger.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/logger.py) *(optional)*: Add `device_id` / `source_type` or separate log paths so real and simulated data stay segregated.
- [esp-sketch/esp-sketch.ino](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/esp-sketch/esp-sketch.ino) *(firmware side)*: Update from single-sample `delay(4)` HTTP POSTs to timer-driven buffering + batched JSON POSTs.

---

## 11. Risks and Technical Limitations

1. **Dependencies & Execution Environment**:
   - **Python Version**: Not pinned in `backend/`; [README.md](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/README.md#L101) specifies `Python 3.8 or above`.
   - **Dependencies** ([requirements.txt](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/requirements.txt#L1-L23)): Unpinned versions (`numpy`, `scipy`, `matplotlib`, `seaborn`, `pyserial`, `fastapi`, `uvicorn[standard]`, `websockets`, `pandas`, `scikit-learn`, `joblib`, `python-dotenv`). Note that `scikit-learn` / `joblib` unpickling of `ml/model.pkl` can break across major `scikit-learn` version mismatches.
   - **Environment Variables**: None are used in `backend/` (`python-dotenv` is installed but unused). Frontend uses `NEXT_PUBLIC_BACKEND_URL`.
   - **Start Command**: Must be run from `backend/` (because `processor.py` loads `"ml/model.pkl"` and `main.py` references `"recorder/..."` via relative paths): `python run.py` or `uvicorn api.main:app --reload --host 0.0.0.0 --port 8000`.
   - **Tests**: Zero automated tests exist. Only a manual HTML WebSocket viewer exists at [test_ws_page.html](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/test/test_ws_page.html).
2. **ML Training/Inference Skew**: [train_model.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/ml/train_model.py#L23-L52) does **not** apply `bandpass_filter` and computes `variance` *after* Hanning windowing, whereas [processor.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/core/processor.py#L206-L218) applies `bandpass_filter` and computes `variance` *before* Hanning windowing.
3. **ADC Scale Sensitivity**: `ARTIFACT_AMP_THRESHOLD = 200` and `ARTIFACT_STD_MAX = 80` in [config.py](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/backend/config.py#L14-L16) were tuned for Arduino's 10-bit ADC (`0–1023`), whereas ESP32's ADC is 12-bit (`0–4095`, 4× scale). Without scaling or threshold adjustment, valid ESP32 signals may be rejected as artifacts.
4. **Hardcoded Credentials in Firmware**: [esp-sketch.ino](file:///Users/hrishisunilpatil/work/Projects/concentartion_band/esp-sketch/esp-sketch.ino#L4-L8) contains hardcoded Wi-Fi credentials (`ssid`, `password`) and a private server IP (`<REDACTED>`).
5. **Missing CSV Data**: `recorder/eeg_data_highfocus_beta.csv` and `recorder/eeg_data_relaxed_lowfocus.csv` are gitignored and absent from the workspace, so `/ws/eeg?mode=csv` and `/ws/class` will fail with `FileNotFoundError` unless CSVs are supplied.

---

## 12. Questions That Require Hardware Verification

1. **ESP32 ADC Bit-Width & Voltage Reference**: Is `analogRead(34)` using the default 12-bit resolution (`0–4095`) and `11 dB` attenuation (`~0–3.3 V`), and what is the resting DC offset and peak-to-peak amplitude of the analog front-end (e.g., AD8232 / BioAmp)? This determines whether `ARTIFACT_AMP_THRESHOLD` / `ARTIFACT_STD_MAX` must be scaled by 4× or normalized.
2. **Exact Sampling Stability**: Can the ESP32 sustain a jitter-free 250 Hz timer interrupt (`esp_timer` / `hw_timer_t`) while Wi-Fi + `HTTPClient` runs on the other FreeRTOS core, and what batch size (e.g., 25 samples = 100 ms, or 62 samples = ~250 ms) avoids Wi-Fi/TCP latency spikes?
3. **50/60 Hz Mains Hum**: Does the ESP32 + analog front-end introduce strong 50 Hz or 60 Hz interference that requires a notch filter in `processor.py` (currently only a 1–40 Hz bandpass is applied)?
4. **Clock / Timestamp Availability**: Will the ESP32 sync via NTP for epoch timestamps, or only send monotonic `millis()` / `micros()` relative timestamps?