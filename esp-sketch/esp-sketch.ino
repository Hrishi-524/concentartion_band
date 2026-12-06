/*
 * NeuroBand ESP32 Wireless EEG Acquisition Firmware
 * Target: ESP32 DevKit V1 (ESP32-WROOM-32) + BioAmp EXG Pill v1.0
 *
 * Architecture:
 *   - Deterministic 250 Hz sampling (4000 us period) via esp_timer + FreeRTOS
 *     task notification on Core 1 (API-stable across Arduino-ESP32 v2.x & v3.x).
 *   - Bounded FreeRTOS queue (BATCH_QUEUE_LEN batches) decouples ADC sampling
 *     from Wi-Fi / HTTP latency so network stalls never block acquisition.
 *   - Matches FastAPI backend EEGBatchPayload schema on POST /eeg.
 *
 * ELECTRICAL SAFETY NOTICE:
 *   - Classic ESP32 ADC pins (including GPIO34) are NOT 5V-tolerant.
 *   - Permitted input voltage depends on ADC attenuation (with ADC_11db,
 *     the usable calibrated range is ~150 mV to ~2450-3100 mV; absolute max
 *     pin voltage must NEVER exceed VDD = 3.3V or drop below 0V).
 *   - Do NOT assume powering BioAmp EXG Pill v1.0 at 3.3V guarantees safe
 *     headroom or optimal ADC range without measuring its resting DC offset
 *     and peak-to-peak swing with a multimeter/oscilloscope first.
 *   - Do NOT perform human recordings during electrical bring-up.
 */

#include <WiFi.h>
#include <HTTPClient.h>
#include <math.h>
#include "esp_timer.h"
#include "secrets.h"

// ============================================================================
// User & Hardware Configuration
// ============================================================================

// Set to 1 for DIGITAL synthetic-data transport test (software-generated
//   signal; does NOT exercise GPIO34 ADC or BioAmp analog hardware;
//   transmits source_type="synthetic").
// Set to 0 for live analog ADC acquisition on GPIO34 (source_type="real").
#define BENCH_TEST_MODE       0

#define EEG_ADC_PIN           34          // ADC1_CH6 (input-only, safe with Wi-Fi)
#define ADC_RESOLUTION_BITS   12          // 0..4095
#define EEG_ADC_ATTENUATION   ADC_11db    // Configurable after measuring BioAmp swing

#define SAMPLE_RATE_HZ        250
#define SAMPLE_PERIOD_US      (1000000UL / SAMPLE_RATE_HZ)  // 4000 us

// Buffering & Batching (backend MAX_BATCH_SIZE = 500)
#define BATCH_SIZE            25          // 25 samples = 100 ms per HTTP POST
#define BATCH_QUEUE_LEN       20          // 20 batches = 500 samples (2.0 s buffer)

// Network & Diagnostics
#define HTTP_TIMEOUT_MS       1500
#define WIFI_RECONNECT_MS     5000
#define DIAG_PRINT_INTERVAL   10          // Print summary every 10 batches (~1 s)

// ============================================================================
// Data Structures & Shared State
// ============================================================================

typedef struct {
    uint32_t sequence;
    uint32_t timestamp_ms;   // ESP32 monotonic millis() of FIRST sample in batch
    uint16_t count;
    bool     discontinuity;  // True if a sampling deadline was missed before this batch
    int16_t  samples[BATCH_SIZE];
} SampleBatch;

typedef struct {
    uint32_t missed_deadlines;
    uint32_t dropped_batches;
    uint32_t dropped_samples;
    uint32_t sample_count;
    uint32_t min_dt_us;
    uint32_t max_dt_us;
    uint64_t sum_dt_us;
} AcqTelemetry;

static QueueHandle_t      batchQueue = nullptr;
static TaskHandle_t       acqTaskHandle = nullptr;
static esp_timer_handle_t sampleTimer = nullptr;
static portMUX_TYPE       telemetryMux = portMUX_INITIALIZER_UNLOCKED;

static AcqTelemetry acqStats = {
    0, 0, 0, 0, UINT32_MAX, 0, 0
};

static uint32_t failedTransmissions = 0;
static uint32_t failedSamples       = 0;
static uint32_t sentBatches         = 0;
static uint32_t sentSamples         = 0;
static uint32_t lastWifiAttemptMs   = 0;

// ============================================================================
// Deterministic 250 Hz Timer Callback & Acquisition Task (Core 1)
// ============================================================================

// Runs in ESP_TIMER_TASK context (FreeRTOS esp_timer task, NOT ISR).
static void onSampleTimer(void* arg) {
    if (acqTaskHandle != nullptr) {
        xTaskNotifyGive(acqTaskHandle);
    }
}

static inline int16_t generateSyntheticSample(uint32_t idx) {
    // Multi-band signal (6 Hz theta + 10 Hz alpha + 20 Hz beta) centered at
    // 12-bit midpoint (2048). Never labelled "real" EEG.
    const float t = static_cast<float>(idx) / static_cast<float>(SAMPLE_RATE_HZ);
    const float sig = 2048.0f
                    + 10.0f * sinf(2.0f * PI * 6.0f * t)
                    + 15.0f * sinf(2.0f * PI * 10.0f * t)
                    + 20.0f * sinf(2.0f * PI * 20.0f * t);
    return static_cast<int16_t>(lroundf(sig));
}

static void acquisitionTask(void* pvParameters) {
    SampleBatch currentBatch;
    uint32_t nextSequence = 0;
    uint32_t synthIdx = 0;
    uint16_t idx = 0;
    int64_t prevSampleUs = 0;
    bool nextBatchDiscontinuous = false;

    for (;;) {
        // Wait for next 4000 us timer tick; return value > 1 indicates missed ticks
        uint32_t ticks = ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        int64_t nowUs = esp_timer_get_time();

        uint32_t missedThisTick = (ticks > 1) ? (ticks - 1) : 0;
        uint32_t dtUs = 0;

        if (prevSampleUs > 0) {
            dtUs = static_cast<uint32_t>(nowUs - prevSampleUs);
            // Flag deadline miss if interval exceeded nominal period by > 25%
            if (dtUs > (SAMPLE_PERIOD_US + SAMPLE_PERIOD_US / 4) && missedThisTick == 0) {
                missedThisTick = 1;
            }
        }
        prevSampleUs = nowUs;

        // If a sampling deadline was missed, flush any incomplete uniform prefix
        // batch and start a fresh batch flagged with discontinuity=true so the
        // backend resets its SlidingWindowBuffer before processing new samples.
        if (missedThisTick > 0) {
            if (idx > 0) {
                currentBatch.count = idx;
                if (xQueueSend(batchQueue, &currentBatch, 0) != pdTRUE) {
                    portENTER_CRITICAL(&telemetryMux);
                    acqStats.dropped_batches++;
                    acqStats.dropped_samples += idx;
                    portEXIT_CRITICAL(&telemetryMux);
                }
                idx = 0;
            }
            nextBatchDiscontinuous = true;
        }

        if (idx == 0) {
            currentBatch.sequence = nextSequence++;
            // Monotonic ESP32 uptime in ms for the FIRST sample in this batch
            currentBatch.timestamp_ms = millis();
            currentBatch.discontinuity = nextBatchDiscontinuous;
            nextBatchDiscontinuous = false;
        }

#if BENCH_TEST_MODE
        int16_t raw = generateSyntheticSample(synthIdx++);
#else
        int16_t raw = static_cast<int16_t>(analogRead(EEG_ADC_PIN));
#endif
        currentBatch.samples[idx++] = raw;

        portENTER_CRITICAL(&telemetryMux);
        acqStats.missed_deadlines += missedThisTick;
        if (dtUs > 0) {
            acqStats.sample_count++;
            acqStats.sum_dt_us += dtUs;
            if (dtUs < acqStats.min_dt_us) acqStats.min_dt_us = dtUs;
            if (dtUs > acqStats.max_dt_us) acqStats.max_dt_us = dtUs;
        }
        portEXIT_CRITICAL(&telemetryMux);

        if (idx >= BATCH_SIZE) {
            currentBatch.count = BATCH_SIZE;
            // Non-blocking enqueue: never stall sampling if Wi-Fi/HTTP backs up
            if (xQueueSend(batchQueue, &currentBatch, 0) != pdTRUE) {
                portENTER_CRITICAL(&telemetryMux);
                acqStats.dropped_batches++;
                acqStats.dropped_samples += BATCH_SIZE;
                portEXIT_CRITICAL(&telemetryMux);
            }
            idx = 0;
        }
    }
}

// ============================================================================
// Wi-Fi Management (Non-Blocking Station Mode)
// ============================================================================

static void ensureWifiConnected() {
    if (WiFi.status() == WL_CONNECTED) {
        return;
    }
    uint32_t nowMs = millis();
    if (nowMs - lastWifiAttemptMs < WIFI_RECONNECT_MS) {
        return;
    }
    lastWifiAttemptMs = nowMs;
    Serial.println("[WIFI] Disconnected; attempting reconnect...");
    WiFi.disconnect(false);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
}

// ============================================================================
// JSON Serialization & HTTP POST Transmission
// ============================================================================

static int postBatch(const SampleBatch& batch) {
    // Build JSON into a fixed stack buffer to avoid heap fragmentation.
    // 25 samples * ~6 chars + header ~160 chars fits easily in 512 bytes.
    char payload[680];
    const char* sourceType = BENCH_TEST_MODE ? "synthetic" : "real";

    int offset = snprintf(
        payload,
        sizeof(payload),
        "{\"device_id\":\"%s\",\"sequence\":%lu,\"sample_rate\":%d,"
        "\"timestamp_ms\":%lu,\"source_type\":\"%s\",\"discontinuity\":%s,\"samples\":[",
        DEVICE_ID,
        static_cast<unsigned long>(batch.sequence),
        SAMPLE_RATE_HZ,
        static_cast<unsigned long>(batch.timestamp_ms),
        sourceType,
        batch.discontinuity ? "true" : "false"
    );

    if (offset < 0 || offset >= static_cast<int>(sizeof(payload))) {
        return -1;
    }

    for (uint16_t i = 0; i < batch.count; i++) {
        int written = snprintf(
            payload + offset,
            sizeof(payload) - offset,
            (i == 0) ? "%d" : ",%d",
            static_cast<int>(batch.samples[i])
        );
        if (written < 0 || offset + written >= static_cast<int>(sizeof(payload))) {
            return -1;
        }
        offset += written;
    }

    int tail = snprintf(payload + offset, sizeof(payload) - offset, "]}");
    if (tail < 0 || offset + tail >= static_cast<int>(sizeof(payload))) {
        return -1;
    }

    HTTPClient http;
    http.setConnectTimeout(1000);
    http.setTimeout(HTTP_TIMEOUT_MS);

    if (!http.begin(BACKEND_URL)) {
        return -2;
    }
    http.addHeader("Content-Type", "application/json");
    int httpCode = http.POST(reinterpret_cast<uint8_t*>(payload), offset + tail);
    http.end();
    return httpCode;
}

static void printDiagnostics(int lastHttpCode, uint32_t lastSeq, uint16_t lastCount) {
    AcqTelemetry snap;
    portENTER_CRITICAL(&telemetryMux);
    snap = acqStats;
    acqStats.min_dt_us = UINT32_MAX;
    acqStats.max_dt_us = 0;
    acqStats.sum_dt_us = 0;
    acqStats.sample_count = 0;
    portEXIT_CRITICAL(&telemetryMux);

    uint32_t avgDt = (snap.sample_count > 0)
        ? static_cast<uint32_t>(snap.sum_dt_us / snap.sample_count)
        : 0;
    uint32_t minDt = (snap.min_dt_us == UINT32_MAX) ? 0 : snap.min_dt_us;
    uint32_t jitterUs = (snap.max_dt_us >= minDt) ? (snap.max_dt_us - minDt) : 0;
    UBaseType_t qDepth = uxQueueMessagesWaiting(batchQueue);

    Serial.printf(
        "[%s] seq=%lu n=%u http=%d | sent=%lu(%lu) | drop=%lu fail_tx=%lu(%lu) miss=%lu | dt_us avg=%lu min=%lu max=%lu jit=%lu | q=%u/%u rssi=%d\n",
        BENCH_TEST_MODE ? "DIAG" : "EEG",
        static_cast<unsigned long>(lastSeq),
        static_cast<unsigned>(lastCount),
        lastHttpCode,
        static_cast<unsigned long>(sentBatches),
        static_cast<unsigned long>(sentSamples),
        static_cast<unsigned long>(snap.dropped_samples),
        static_cast<unsigned long>(failedTransmissions),
        static_cast<unsigned long>(failedSamples),
        static_cast<unsigned long>(snap.missed_deadlines),
        static_cast<unsigned long>(avgDt),
        static_cast<unsigned long>(minDt),
        static_cast<unsigned long>(snap.max_dt_us),
        static_cast<unsigned long>(jitterUs),
        static_cast<unsigned>(qDepth),
        static_cast<unsigned>(BATCH_QUEUE_LEN),
        (WiFi.status() == WL_CONNECTED) ? WiFi.RSSI() : 0
    );
}

// ============================================================================
// Setup & Main Loop (Network / Telemetry)
// ============================================================================

void setup() {
    Serial.begin(115200);
    delay(200);

    Serial.println("\n=== NeuroBand ESP32 Firmware Starting ===");
    Serial.printf("Device ID: %s | Mode: %s | Target Fs: %d Hz | Batch: %d\n",
                  DEVICE_ID,
                  BENCH_TEST_MODE ? "BENCH_TEST (synthetic)" : "LIVE_ADC (real)",
                  SAMPLE_RATE_HZ,
                  BATCH_SIZE);

    // Configure ADC1 (GPIO34)
    analogReadResolution(ADC_RESOLUTION_BITS);
    analogSetPinAttenuation(EEG_ADC_PIN, EEG_ADC_ATTENUATION);

    // Create bounded batch queue
    batchQueue = xQueueCreate(BATCH_QUEUE_LEN, sizeof(SampleBatch));
    if (batchQueue == nullptr) {
        Serial.println("[FATAL] Failed to create batchQueue");
        while (true) { delay(1000); }
    }

    // Start Wi-Fi Station mode (non-blocking initial connect)
    WiFi.mode(WIFI_STA);
    WiFi.setSleep(false);  // Disable modem sleep for lower HTTP latency jitter
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    lastWifiAttemptMs = millis();

    // Start high-priority acquisition task pinned to Core 1
    BaseType_t taskOk = xTaskCreatePinnedToCore(
        acquisitionTask,
        "eeg_acq",
        4096,
        nullptr,
        configMAX_PRIORITIES - 2,
        &acqTaskHandle,
        1
    );
    if (taskOk != pdPASS) {
        Serial.println("[FATAL] Failed to create acquisitionTask");
        while (true) { delay(1000); }
    }

    // Start periodic 4000 us esp_timer (task dispatch context)
    esp_timer_create_args_t timerArgs = {};
    timerArgs.callback = &onSampleTimer;
    timerArgs.dispatch_method = ESP_TIMER_TASK;
    timerArgs.name = "eeg_250hz";

    if (esp_timer_create(&timerArgs, &sampleTimer) != ESP_OK ||
        esp_timer_start_periodic(sampleTimer, SAMPLE_PERIOD_US) != ESP_OK) {
        Serial.println("[FATAL] Failed to start 250 Hz esp_timer");
        while (true) { delay(1000); }
    }

    Serial.println("[INIT] 250 Hz acquisition active. Waiting for Wi-Fi...");
}

void loop() {
    ensureWifiConnected();

    SampleBatch batch;
    if (xQueueReceive(batchQueue, &batch, pdMS_TO_TICKS(50)) == pdTRUE) {
        int httpCode = 0;

        if (WiFi.status() == WL_CONNECTED) {
            httpCode = postBatch(batch);
            if (httpCode == 200) {
                sentBatches++;
                sentSamples += batch.count;
            } else {
                failedTransmissions++;
                failedSamples += batch.count;
            }
        } else {
            httpCode = -100;  // Wi-Fi not connected
            failedTransmissions++;
            failedSamples += batch.count;
        }

        if ((batch.sequence % DIAG_PRINT_INTERVAL) == 0 || httpCode != 200) {
            printDiagnostics(httpCode, batch.sequence, batch.count);
        }
    }
}
