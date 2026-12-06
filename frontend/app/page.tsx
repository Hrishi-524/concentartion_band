"use client";

import { useState, useMemo, useEffect, useCallback, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { useEEGStream } from "@/hooks/useEEGStream";
import FocusChart from "@/components/FocusChart";
import BandPowerChart from "@/components/BandPowerChart";
import WaveformCanvas from "@/components/WaveformCanvas";
import DataOriginBadge from "@/components/DataOriginBadge";
import SourceControl, { SourceMode } from "@/components/SourceControl";
import ClassroomSimPanel from "@/components/ClassroomSimPanel";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { wsUrl, getJSON, postJSON, ENDPOINTS } from "@/lib/api";
import type {
  ActiveRecording,
  ClassroomSimStatus,
  DeviceStats,
} from "@/types/eeg";

function buildWsUrl(source: SourceMode): string {
  return wsUrl(ENDPOINTS.WS_EEG, {
    mode: "esp32",
    device_id: source.deviceId,
  });
}

function focusTier(score: number) {
  if (score >= 0.6)
    return { label: "High", color: "#22c55e" };
  if (score >= 0.3)
    return { label: "Moderate", color: "#f59e0b" };
  return { label: "Low", color: "#ef4444" };
}

function StatusBadge({
  status,
}: {
  status: "connecting" | "connected" | "disconnected";
}) {
  const map = {
    connecting: { dot: "#f59e0b", text: "Connecting", pulse: true },
    connected: { dot: "#22c55e", text: "Connected", pulse: true },
    disconnected: { dot: "#ef4444", text: "Disconnected", pulse: false },
  } as const;
  const s = map[status];
  return (
    <div
      className="flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium"
      style={{ borderColor: s.dot + "40" }}
    >
      <span className="relative flex h-2 w-2">
        {s.pulse && (
          <span
            className="absolute inline-flex h-full w-full animate-ping rounded-full opacity-50"
            style={{ backgroundColor: s.dot }}
          />
        )}
        <span
          className="relative inline-flex h-2 w-2 rounded-full"
          style={{ backgroundColor: s.dot }}
        />
      </span>
      {s.text}
    </div>
  );
}

function sourceFromParam(
  param: string | null,
  deviceId: string | null
): SourceMode {
  if (param === "esp32") {
    return { mode: "esp32", deviceId: deviceId || "neuroband_01" };
  }
  return {
    mode: "simulated",
    deviceId: deviceId || "neuroband_sim_01",
  };
}

export default function Dashboard() {
  return (
    <Suspense>
      <DashboardWithParams />
    </Suspense>
  );
}

function DashboardWithParams() {
  const searchParams = useSearchParams();
  const initialSource = useMemo(
    () =>
      sourceFromParam(
        searchParams.get("source"),
        searchParams.get("device_id")
      ),
    [searchParams]
  );

  const [source, setSource] = useState<SourceMode>(initialSource);
  const wsUrlValue = useMemo(() => buildWsUrl(source), [source]);

  return (
    <DashboardInner
      wsUrl={wsUrlValue}
      source={source}
      onSourceChange={setSource}
    />
  );
}

function DashboardInner({
  wsUrl: wsEndpoint,
  source,
  onSourceChange,
}: {
  wsUrl: string;
  source: SourceMode;
  onSourceChange: (s: SourceMode) => void;
}) {
  const { frames, latest, waveform, sampleCount, sessionStartMs, status } =
    useEEGStream(wsEndpoint);

  const [devices, setDevices] = useState<DeviceStats[]>([]);
  const [recordings, setRecordings] = useState<ActiveRecording[]>([]);
  const [simStatus, setSimStatus] = useState<ClassroomSimStatus | null>(null);
  const [recActionMsg, setRecActionMsg] = useState<string | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);

  const activeDeviceId = source.deviceId;

  const refreshTelemetry = useCallback(async () => {
    try {
      const [devRes, recRes] = await Promise.all([
        getJSON<{ devices: DeviceStats[] }>(ENDPOINTS.DEVICES),
        getJSON<{ recordings: ActiveRecording[] }>(ENDPOINTS.ACTIVE_RECORDINGS),
      ]);
      setDevices(devRes.devices ?? []);
      setRecordings(recRes.recordings ?? []);
    } catch {
      // Backend offline; WebSocket badge reflects connection state
    }
  }, []);

  useEffect(() => {
    refreshTelemetry();
    const id = setInterval(refreshTelemetry, 2000);
    return () => clearInterval(id);
  }, [refreshTelemetry]);

  useEffect(() => {
    if (!sessionStartMs || status !== "connected") {
      setElapsedSec(0);
      return;
    }
    const id = setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - sessionStartMs) / 1000));
    }, 1000);
    return () => clearInterval(id);
  }, [sessionStartMs, status]);

  const handleSimStatusChange = useCallback(
    (st: ClassroomSimStatus) => {
      setSimStatus(st);
      if (
        source.mode === "simulated" &&
        st.participants.length > 0 &&
        !st.participants.some((p) => p.device_id === source.deviceId)
      ) {
        onSourceChange({
          mode: "simulated",
          deviceId: st.participants[0].device_id,
        });
      }
    },
    [source, onSourceChange]
  );

  const handleFinalizeRecording = async () => {
    try {
      const res = await postJSON<{
        status: string;
        filename?: string;
        samples_written?: number;
      }>(`/recordings/${encodeURIComponent(activeDeviceId)}/stop`, {});
      if (res.status === "stopped") {
        setRecActionMsg(
          `Saved ${res.filename} (${res.samples_written ?? 0} samples)`
        );
      } else {
        setRecActionMsg("No active live recording for this device.");
      }
      refreshTelemetry();
    } catch (err) {
      setRecActionMsg(
        err instanceof Error ? err.message : "Failed to stop recording"
      );
    }
  };

  const deviceInfo = devices.find((d) => d.device_id === activeDeviceId);
  const activeRec = recordings.find((r) => r.device_id === activeDeviceId);
  const tier = latest ? focusTier(latest.focus_score) : null;
  const isSimulatedMode = source.mode === "simulated";

  const mins = String(Math.floor(elapsedSec / 60)).padStart(2, "0");
  const secs = String(elapsedSec % 60).padStart(2, "0");

  return (
    <main className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
      {/* Top Status & Control Strip */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight">
              Live EEG Monitoring
            </h1>
            <DataOriginBadge
              sourceType={isSimulatedMode ? "synthetic" : "real"}
              isSimulated={isSimulatedMode}
            />
            <StatusBadge status={status} />
            {latest?.artifact ? (
              <Badge variant="destructive" className="font-mono text-[11px]">
                Artifact: {latest.artifact_reason ?? "signal_rejected"}
              </Badge>
            ) : latest ? (
              <Badge
                variant="outline"
                className="border-emerald-500/40 text-emerald-400 font-mono text-[11px]"
              >
                Signal Clean
              </Badge>
            ) : null}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {isSimulatedMode
              ? "Viewing synthetic EEG-like signal from Simulated Classroom Engine (for software testing and demonstration)."
              : "Listening strictly for physical ESP32 hardware on POST /eeg. Synthetic data is never substituted if disconnected."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <SourceControl current={source} onChange={onSourceChange} />
          {isSimulatedMode && simStatus && simStatus.participants.length > 0 && (
            <select
              aria-label="Select virtual student"
              value={source.deviceId}
              onChange={(e) =>
                onSourceChange({ mode: "simulated", deviceId: e.target.value })
              }
              className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-mono"
            >
              {simStatus.participants.map((p) => (
                <option key={p.device_id} value={p.device_id}>
                  {p.participant_id} ({p.device_id})
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Classroom Simulation Controls when in Simulated Mode */}
      {isSimulatedMode && (
        <ClassroomSimPanel onStatusChange={handleSimStatusChange} />
      )}

      {/* Hardware Disconnected Notice when in Live ESP32 Mode */}
      {!isSimulatedMode && !deviceInfo && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-300">
          Waiting for physical ESP32 device <code>{activeDeviceId}</code> to
          transmit batches to <code>POST /eeg</code>. No synthetic fallback is
          active in Live ESP32 mode.
        </div>
      )}

      {/* Session & Recording Telemetry Bar */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
        <div className="rounded-lg border border-border/70 bg-card/60 px-3 py-2">
          <div className="text-[11px] font-mono text-muted-foreground">
            Stream Uptime
          </div>
          <div className="text-base font-semibold font-mono tabular-nums">
            {mins}:{secs}
          </div>
        </div>
        <div className="rounded-lg border border-border/70 bg-card/60 px-3 py-2">
          <div className="text-[11px] font-mono text-muted-foreground">
            Samples Ingested
          </div>
          <div className="text-base font-semibold font-mono tabular-nums">
            {(deviceInfo?.accepted_samples ?? sampleCount).toLocaleString()}
          </div>
        </div>
        <div className="rounded-lg border border-border/70 bg-card/60 px-3 py-2">
          <div className="text-[11px] font-mono text-muted-foreground">
            Dropped / Gaps
          </div>
          <div className="text-base font-semibold font-mono tabular-nums">
            {deviceInfo
              ? `${deviceInfo.dropped_samples} / ${deviceInfo.sequence_gaps}`
              : "0 / 0"}
          </div>
        </div>
        <div className="rounded-lg border border-border/70 bg-card/60 px-3 py-2">
          <div className="text-[11px] font-mono text-muted-foreground">
            Focus Index (EMA)
          </div>
          <div
            className="text-base font-semibold font-mono tabular-nums"
            style={tier ? { color: tier.color } : undefined}
          >
            {latest ? `${latest.focus_score.toFixed(3)} (${tier?.label})` : "—"}
          </div>
        </div>
        <div className="rounded-lg border border-border/70 bg-card/60 px-3 py-2">
          <div className="text-[11px] font-mono text-muted-foreground">
            Signal Std / Var
          </div>
          <div className="text-base font-semibold font-mono tabular-nums">
            {latest
              ? `${latest.signal_std.toFixed(1)} / ${latest.variance.toFixed(1)}`
              : "—"}
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-card/60 px-3 py-2">
          <div className="min-w-0">
            <div className="text-[11px] font-mono text-muted-foreground">
              {isSimulatedMode ? "Recording Policy" : "Auto-Recording"}
            </div>
            <div className="truncate text-xs font-mono">
              {isSimulatedMode
                ? "Isolated (Sim)"
                : activeRec
                ? `${activeRec.samples_written} smp`
                : "Armed (real)"}
            </div>
          </div>
          {!isSimulatedMode && activeRec && (
            <Button
              size="sm"
              variant="outline"
              className="h-7 px-2 text-[11px]"
              onClick={handleFinalizeRecording}
            >
              Finalize
            </Button>
          )}
        </div>
      </div>

      {recActionMsg && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs font-mono text-muted-foreground">
          {recActionMsg}
        </div>
      )}

      {/* Live EEG Waveform */}
      <Card>
        <CardContent className="pt-4">
          <WaveformCanvas
            samples={waveform}
            artifact={latest?.artifact ?? false}
            height={190}
            label={`EEG Waveform · ${activeDeviceId}${
              latest?.sequence !== undefined ? ` · seq #${latest.sequence}` : ""
            }`}
          />
        </CardContent>
      </Card>

      {/* Spectral & Focus Visualizations */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">
              Experimental Focus Index Over Time
            </CardTitle>
          </CardHeader>
          <CardContent>
            <FocusChart frames={frames} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <CardTitle className="text-sm font-medium">
              Frequency Band Distribution
            </CardTitle>
            {latest && (
              <span className="text-[11px] font-mono text-muted-foreground">
                β/(α+θ)={latest.ratio_focus.toFixed(2)} · α/θ=
                {latest.ratio_engage.toFixed(2)}
              </span>
            )}
          </CardHeader>
          <CardContent>
            <BandPowerChart latest={latest} />
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
