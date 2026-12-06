"use client";

import { useState, useMemo, useEffect, useCallback, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { useEEGStream } from "@/hooks/useEEGStream";
import FocusChart from "@/components/FocusChart";
import BandPowerChart from "@/components/BandPowerChart";
import WaveformCanvas from "@/components/WaveformCanvas";
import DataOriginBadge from "@/components/DataOriginBadge";
import SourceControl, { SourceMode } from "@/components/SourceControl";
import ClassroomSimPanel from "@/components/ClassroomSimPanel";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { wsUrl, getJSON, postJSON, ENDPOINTS } from "@/lib/api";
import type {
  ActiveRecording,
  ClassroomSimStatus,
  DeviceStats,
  RecordingSummary,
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
  const [history, setHistory] = useState<RecordingSummary[]>([]);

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
    getJSON<{ recordings: RecordingSummary[] }>(ENDPOINTS.RECORDINGS)
      .then((res) => setHistory(res.recordings ?? []))
      .catch(() => setHistory([]));
  }, [activeDeviceId, recActionMsg]);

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
  const participantName =
    simStatus?.participants.find((p) => p.device_id === activeDeviceId)?.participant_id ??
    activeDeviceId;
  const deviceHistory = history.filter(
    (r) =>
      r.provenance?.device_id === activeDeviceId ||
      r.filename.includes(`_${activeDeviceId}_`)
  );

  const mins = String(Math.floor(elapsedSec / 60)).padStart(2, "0");
  const secs = String(elapsedSec % 60).padStart(2, "0");

  return (
    <main className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight">Live Monitoring</h1>
            <DataOriginBadge
              sourceType={isSimulatedMode ? "synthetic" : "real"}
              isSimulated={isSimulatedMode}
            />
            <StatusBadge status={status} />
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            Follow one student&apos;s brainwave activity in real time.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <SourceControl current={source} onChange={onSourceChange} />
          {isSimulatedMode && simStatus && simStatus.participants.length > 0 && (
            <select
              aria-label="Select student"
              value={source.deviceId}
              onChange={(e) =>
                onSourceChange({ mode: "simulated", deviceId: e.target.value })
              }
              className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs"
            >
              {simStatus.participants.map((p) => (
                <option key={p.device_id} value={p.device_id}>
                  {p.participant_id}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {isSimulatedMode && (
        <ClassroomSimPanel onStatusChange={handleSimStatusChange} />
      )}

      {!isSimulatedMode && !deviceInfo && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-300">
          Waiting for NeuroBand device <code>{activeDeviceId}</code> to connect. Switch it on
          and check it is on the same network as this computer.
        </div>
      )}

      {/* At-a-glance indicators */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Indicator label="Session time" value={`${mins}:${secs}`} />
        <Indicator
          label="Focus trend"
          value={latest ? `${tier?.label} · ${Math.round(latest.focus_score * 100)}%` : "—"}
          color={tier?.color}
        />
        <Indicator
          label="Signal stability"
          value={
            !latest
              ? "—"
              : latest.artifact
              ? `Unstable (${(latest.artifact_reason ?? "noise").replace(/_/g, " ")})`
              : "Stable"
          }
          color={latest ? (latest.artifact ? "#ef4444" : "#22c55e") : undefined}
        />
        <div className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-card/60 px-3 py-2.5">
          <div className="min-w-0">
            <div className="text-xs text-muted-foreground">Recording</div>
            <div className="truncate text-base font-semibold">
              {isSimulatedMode
                ? "Not recorded"
                : activeRec
                ? "Recording…"
                : "Starts automatically"}
            </div>
          </div>
          {!isSimulatedMode && activeRec && (
            <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={handleFinalizeRecording}>
              Finish & save
            </Button>
          )}
        </div>
      </div>

      {recActionMsg && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          {recActionMsg}
        </div>
      )}

      <Card>
        <CardContent className="pt-4">
          <WaveformCanvas
            samples={waveform}
            artifact={latest?.artifact ?? false}
            height={190}
            label={`Brainwaves · ${participantName}`}
          />
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Focus Trend</CardTitle>
          </CardHeader>
          <CardContent>
            <FocusChart frames={frames} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">Brainwave Activity</CardTitle>
          </CardHeader>
          <CardContent>
            <BandPowerChart latest={latest} />
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <CardTitle className="text-sm font-medium">Session history</CardTitle>
            <Link href="/research" className="text-xs text-primary hover:underline">
              All sessions →
            </Link>
          </CardHeader>
          <CardContent>
            {deviceHistory.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No saved sessions for {participantName} yet.
                {isSimulatedMode
                  ? " Use “Save to library” in the classroom panel to keep one."
                  : " Recordings appear here after you finish & save."}
              </p>
            ) : (
              <ul className="divide-y divide-border/70 text-xs">
                {deviceHistory.slice(0, 5).map((r) => (
                  <li key={r.filename} className="flex items-center justify-between gap-2 py-2">
                    <span>{new Date(r.created_at).toLocaleString()}</span>
                    <span className="flex items-center gap-3 text-muted-foreground">
                      {r.duration_sec}s
                      <Link
                        href={`/research?file=${encodeURIComponent(r.filename)}`}
                        className="text-primary hover:underline"
                      >
                        Review
                      </Link>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <details>
            <summary className="cursor-pointer select-none px-6 py-1 text-sm font-medium">
              Technical details
            </summary>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 px-6 pt-3 text-xs font-mono">
              <dt className="text-muted-foreground">Device</dt>
              <dd>{activeDeviceId}</dd>
              <dt className="text-muted-foreground">Samples received</dt>
              <dd>{(deviceInfo?.accepted_samples ?? sampleCount).toLocaleString()} @ 250 Hz</dd>
              <dt className="text-muted-foreground">Dropped / sequence gaps</dt>
              <dd>{deviceInfo ? `${deviceInfo.dropped_samples} / ${deviceInfo.sequence_gaps}` : "0 / 0"}</dd>
              <dt className="text-muted-foreground">Last sequence #</dt>
              <dd>{latest?.sequence ?? "—"}</dd>
              <dt className="text-muted-foreground">Focus index (EMA / raw)</dt>
              <dd>{latest ? `${latest.focus_score.toFixed(3)} / ${latest.focus_score_raw.toFixed(3)}` : "—"}</dd>
              <dt className="text-muted-foreground">Signal std / variance</dt>
              <dd>{latest ? `${latest.signal_std.toFixed(1)} / ${latest.variance.toFixed(1)}` : "—"}</dd>
              <dt className="text-muted-foreground">β/(α+θ) · α/θ</dt>
              <dd>{latest ? `${latest.ratio_focus.toFixed(2)} · ${latest.ratio_engage.toFixed(2)}` : "—"}</dd>
              <dt className="text-muted-foreground">Active recording</dt>
              <dd>{activeRec ? `${activeRec.filename} (${activeRec.samples_written} samples)` : "none"}</dd>
            </dl>
          </details>
        </Card>
      </div>
    </main>
  );
}

function Indicator({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <div className="rounded-lg border border-border/70 bg-card/60 px-3 py-2.5">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="truncate text-base font-semibold tabular-nums" style={color ? { color } : undefined}>
        {value}
      </div>
    </div>
  );
}
