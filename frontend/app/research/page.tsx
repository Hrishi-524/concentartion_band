"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ResponsiveContainer,
} from "recharts";
import { API_BASE, ENDPOINTS, getJSON, postJSON, wsUrl } from "@/lib/api";
import type {
  ClassroomSimStatus,
  EEGFrame,
  RecordingAnalysis,
  RecordingSummary,
} from "@/types/eeg";
import WaveformCanvas from "@/components/WaveformCanvas";
import FocusChart from "@/components/FocusChart";
import BandPowerChart from "@/components/BandPowerChart";
import DataOriginBadge from "@/components/DataOriginBadge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

type LabTab = "inspect" | "replay" | "derive" | "synthetic";

export default function ResearchPage() {
  const [recordings, setRecordings] = useState<RecordingSummary[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [compareFile, setCompareFile] = useState<string>("");
  const [analysis, setAnalysis] = useState<RecordingAnalysis | null>(null);
  const [compareAnalysis, setCompareAnalysis] =
    useState<RecordingAnalysis | null>(null);
  const [loadingAnalysis, setLoadingAnalysis] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<LabTab>("inspect");
  const [simStatus, setSimStatus] = useState<ClassroomSimStatus | null>(null);
  const [savingSim, setSavingSim] = useState(false);

  // Replay WebSocket state
  const replayWsRef = useRef<WebSocket | null>(null);
  const replayWaveRef = useRef<number[]>([]);
  const [replayStatus, setReplayStatus] = useState<
    "idle" | "playing" | "paused" | "completed"
  >("idle");
  const [replaySpeed, setReplaySpeed] = useState<number>(1.0);
  const [replayFrames, setReplayFrames] = useState<EEGFrame[]>([]);
  const [replayWave, setReplayWave] = useState<number[]>([]);

  // Derive Synthetic state
  const [deriveParams, setDeriveParams] = useState({
    amplitude_scale: 1.0,
    theta_scale: 1.0,
    alpha_scale: 1.0,
    beta_scale: 1.2,
    gaussian_noise_std: 4.0,
    baseline_drift_amp: 0.0,
    artifact_spikes: 0,
    start_sec: 0,
    duration_sec: 10,
  });
  const [deriveResult, setDeriveResult] = useState<{
    filename: string;
    provenance: Record<string, unknown>;
    preview: { t: number; v: number }[];
  } | null>(null);
  const [deriving, setDeriving] = useState(false);
  const [deriveError, setDeriveError] = useState<string | null>(null);

  // Software-generated Synthetic state
  const [synthParams, setSynthParams] = useState({
    duration_sec: 10,
    theta_amp: 10,
    alpha_amp: 15,
    beta_amp: 20,
    noise_std: 4,
    drift_amp: 0,
    save: true,
  });
  const [synthResult, setSynthResult] = useState<{
    filename: string | null;
    provenance: Record<string, unknown>;
    preview: { t: number; v: number }[];
  } | null>(null);
  const [generatingSynth, setGeneratingSynth] = useState(false);
  const [synthError, setSynthError] = useState<string | null>(null);

  const fetchRecordings = useCallback(async () => {
    setLoadingList(true);
    setListError(null);
    try {
      const [res, simRes] = await Promise.all([
        getJSON<{ recordings: RecordingSummary[] }>(ENDPOINTS.RECORDINGS),
        getJSON<ClassroomSimStatus>(ENDPOINTS.SIM_STATUS).catch(() => null),
      ]);
      setSimStatus(simRes);
      const list = res.recordings ?? [];
      setRecordings(list);
      // Deep link (?file=) from Live Monitoring / Classroom, else keep selection, else newest.
      const wanted = new URLSearchParams(window.location.search).get("file");
      setSelectedFile((prev) => {
        const names = new Set(list.map((r) => r.filename));
        if (prev && names.has(prev)) return prev;
        if (wanted && names.has(wanted)) return wanted;
        return list[0]?.filename ?? null;
      });
    } catch (err) {
      setListError(
        err instanceof Error ? err.message : "Failed to load recordings"
      );
    } finally {
      setLoadingList(false);
    }
  }, []);

  const handleSaveSimSnapshots = async (deviceId?: string) => {
    setSavingSim(true);
    try {
      await postJSON(ENDPOINTS.SIM_SAVE, deviceId ? { device_id: deviceId } : {});
      await fetchRecordings();
    } finally {
      setSavingSim(false);
    }
  };

  useEffect(() => {
    fetchRecordings();
  }, [fetchRecordings]);

  useEffect(() => {
    if (!selectedFile) {
      setAnalysis(null);
      return;
    }
    let cancelled = false;
    setLoadingAnalysis(true);
    setAnalysisError(null);
    getJSON<RecordingAnalysis>(
      `${ENDPOINTS.RECORDINGS}/${encodeURIComponent(selectedFile)}`
    )
      .then((res) => {
        if (!cancelled) setAnalysis(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setAnalysis(null);
          setAnalysisError(err instanceof Error ? err.message : "Analysis failed");
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingAnalysis(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedFile]);

  useEffect(() => {
    if (!compareFile) {
      setCompareAnalysis(null);
      return;
    }
    let cancelled = false;
    getJSON<RecordingAnalysis>(
      `${ENDPOINTS.RECORDINGS}/${encodeURIComponent(compareFile)}`
    )
      .then((res) => {
        if (!cancelled) setCompareAnalysis(res);
      })
      .catch(() => {
        if (!cancelled) setCompareAnalysis(null);
      });
    return () => {
      cancelled = true;
    };
  }, [compareFile]);

  const stopReplay = useCallback(() => {
    if (replayWsRef.current) {
      replayWsRef.current.close();
      replayWsRef.current = null;
    }
    setReplayStatus("idle");
  }, []);

  useEffect(() => {
    return () => {
      replayWsRef.current?.close();
    };
  }, []);

  const startReplay = () => {
    if (!selectedFile) return;
    stopReplay();
    replayWaveRef.current = [];
    setReplayFrames([]);
    setReplayWave([]);
    setReplayStatus("playing");

    const url = wsUrl(ENDPOINTS.WS_EEG, {
      mode: "replay",
      recording: selectedFile,
      speed: String(replaySpeed),
    });
    const ws = new WebSocket(url);
    replayWsRef.current = ws;

    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type === "playback_complete") {
        setReplayStatus("completed");
        return;
      }
      if (msg.type === "error") return;
      const frame = msg as EEGFrame;
      if (Array.isArray(frame.waveform)) {
        const merged = replayWaveRef.current
          .concat(frame.waveform)
          .slice(-750);
        replayWaveRef.current = merged;
        setReplayWave(merged);
      }
      setReplayFrames((prev) => [...prev, frame].slice(-120));
    };
    ws.onclose = () => {
      setReplayStatus((s) => (s === "completed" ? "completed" : "idle"));
    };
  };

  const sendReplayControl = (action: string, speed?: number) => {
    if (replayWsRef.current?.readyState === WebSocket.OPEN) {
      replayWsRef.current.send(
        JSON.stringify(speed !== undefined ? { action, speed } : { action })
      );
      if (action === "pause") setReplayStatus("paused");
      if (action === "resume" || action === "restart") {
        if (action === "restart") {
          replayWaveRef.current = [];
          setReplayFrames([]);
          setReplayWave([]);
        }
        setReplayStatus("playing");
      }
    }
  };

  const handleDerive = async () => {
    if (!selectedFile) return;
    setDeriving(true);
    setDeriveError(null);
    try {
      const res = await postJSON<{
        filename: string;
        provenance: Record<string, unknown>;
        preview: { t: number; v: number }[];
      }>(`${ENDPOINTS.RECORDINGS}/${encodeURIComponent(selectedFile)}/derive`, deriveParams);
      setDeriveResult(res);
      await fetchRecordings();
    } catch (err) {
      setDeriveError(err instanceof Error ? err.message : "Derivation failed");
    } finally {
      setDeriving(false);
    }
  };

  const handleGenerateSynth = async () => {
    setGeneratingSynth(true);
    setSynthError(null);
    try {
      const res = await postJSON<{
        filename: string | null;
        provenance: Record<string, unknown>;
        preview: { t: number; v: number }[];
      }>(ENDPOINTS.SYNTHETIC_GENERATE, synthParams);
      setSynthResult(res);
      await fetchRecordings();
    } catch (err) {
      setSynthError(err instanceof Error ? err.message : "Generation failed");
    } finally {
      setGeneratingSynth(false);
    }
  };

  const replayLatest = replayFrames.at(-1) ?? null;

  return (
    <main className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Research Lab</h1>
          <p className="text-xs text-muted-foreground">
            Inspect recorded EEG sessions, replay through the processing
            pipeline, or generate provenance-tracked synthetic datasets.
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={fetchRecordings} disabled={loadingList}>
          {loadingList ? "Refreshing…" : "Refresh Library"}
        </Button>
      </div>

      {simStatus && simStatus.participants.length > 0 && (
        <Card className="border-purple-500/30 bg-purple-500/5">
          <CardContent className="py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
              <DataOriginBadge kind="generated_synthetic" />
              <span>
                Classroom session {simStatus.state} ({simStatus.participants.length} students)
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={savingSim}
                onClick={() => handleSaveSimSnapshots()}
              >
                {savingSim ? "Saving..." : "Save all students to library"}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left: Recording Library */}
        <Card className="lg:col-span-4">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-medium">
              Recording &amp; Dataset Library ({recordings.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 max-h-[680px] overflow-y-auto">
            {loadingList && recordings.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                Loading recordings...
              </p>
            ) : listError ? (
              <div className="space-y-2 rounded-md border border-destructive/40 p-3 text-xs">
                <p className="text-destructive">{listError}</p>
                <Button size="sm" variant="outline" onClick={fetchRecordings}>
                  Try again
                </Button>
              </div>
            ) : recordings.length === 0 ? (
              <div className="rounded-md border border-dashed border-border p-4 text-xs text-muted-foreground">
                No recordings yet (<code>backend/recorder/</code> has no CSV files).
                Record with a NeuroBand device, save a classroom session, or
                generate one in the Practice Session tab.
              </div>
            ) : (
              recordings.map((rec) => {
                const active = rec.filename === selectedFile;
                return (
                  <button
                    key={rec.filename}
                    onClick={() => setSelectedFile(rec.filename)}
                    className={`w-full text-left rounded-lg border p-3 transition-colors ${
                      active
                        ? "border-primary bg-primary/10"
                        : "border-border/70 bg-card/50 hover:bg-muted/40"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-mono font-semibold">
                        {rec.filename}
                      </span>
                      <DataOriginBadge kind={rec.kind} />
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] font-mono text-muted-foreground">
                      <span>{rec.participant_id}</span>
                      <span>{rec.duration_sec}s</span>
                      <span>{rec.sample_count.toLocaleString()} smp</span>
                      <span>{rec.sample_rate} Hz</span>
                    </div>
                  </button>
                );
              })
            )}
          </CardContent>
        </Card>

        {/* Right: Workspace Tabs */}
        <div className="lg:col-span-8 space-y-4">
          <div className="flex flex-wrap gap-2 border-b border-border pb-2">
            {(
              [
                ["inspect", "Inspect & Compare"],
                ["replay", "Recording Replay"],
                ["derive", "Derived Synthetic"],
                ["synthetic", "Practice Session"],
              ] as [LabTab, string][]
            ).map(([tab, label]) => (
              <Button
                key={tab}
                size="sm"
                variant={activeTab === tab ? "default" : "outline"}
                onClick={() => setActiveTab(tab)}
              >
                {label}
              </Button>
            ))}
          </div>

          {/* TAB 1: INSPECT & COMPARE */}
          {activeTab === "inspect" && (
            <div className="space-y-4">
              {!selectedFile ? (
                <Card>
                  <CardContent className="py-8 text-center text-xs text-muted-foreground">
                    Select a recording from the library to inspect its waveform
                    and spectral features.
                  </CardContent>
                </Card>
              ) : loadingAnalysis ? (
                <Card>
                  <CardContent className="py-8 text-center text-xs text-muted-foreground">
                    Analyzing {selectedFile}...
                  </CardContent>
                </Card>
              ) : analysisError ? (
                <Card>
                  <CardContent className="py-8 text-center text-xs text-destructive">
                    {analysisError}
                  </CardContent>
                </Card>
              ) : analysis ? (
                <>
                  <Card>
                    <CardHeader className="pb-2 flex flex-row flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <CardTitle className="text-sm font-mono">
                          {analysis.filename}
                        </CardTitle>
                        <DataOriginBadge kind={analysis.kind} />
                      </div>
                      <a
                        href={`${API_BASE}${ENDPOINTS.RECORDINGS}/${encodeURIComponent(
                          analysis.filename
                        )}/download`}
                        className="text-xs font-mono text-primary hover:underline"
                      >
                        Download CSV
                      </a>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs font-mono">
                        <div>
                          <span className="text-muted-foreground">Duration: </span>
                          {analysis.duration_sec}s ({analysis.sample_rate} Hz)
                        </div>
                        <div>
                          <span className="text-muted-foreground">Mean Focus: </span>
                          {analysis.summary.mean_focus.toFixed(3)}
                        </div>
                        <div>
                          <span className="text-muted-foreground">Clean / Art: </span>
                          {analysis.summary.clean_windows} /{" "}
                          {analysis.summary.artifact_windows}
                        </div>
                        <div>
                          <span className="text-muted-foreground">Std / Mean: </span>
                          {analysis.summary.signal_std} /{" "}
                          {analysis.summary.signal_mean}
                        </div>
                      </div>

                      <WaveformCanvas
                        samples={analysis.waveform.map((p) => p.v)}
                        height={170}
                        label="Downsampled Recording Waveform"
                      />

                      {analysis.frames.length > 0 && (
                        <div className="h-[220px]">
                          <ResponsiveContainer width="100%" height="100%">
                            <LineChart data={analysis.frames}>
                              <CartesianGrid
                                strokeDasharray="3 3"
                                stroke="currentColor"
                                opacity={0.08}
                              />
                              <XAxis
                                dataKey="t"
                                tickFormatter={(v) => `${v}s`}
                                tick={{ fontSize: 11 }}
                              />
                              <YAxis domain={[0, 1]} tick={{ fontSize: 11 }} />
                              <Tooltip />
                              <Line
                                type="monotone"
                                dataKey="focus_score"
                                stroke="#818cf8"
                                dot={false}
                                strokeWidth={2}
                                name="Focus Index"
                              />
                              <Line
                                type="monotone"
                                dataKey="beta"
                                stroke="#22c55e"
                                dot={false}
                                strokeWidth={1.2}
                                name="Beta"
                              />
                              <Line
                                type="monotone"
                                dataKey="alpha"
                                stroke="#38bdf8"
                                dot={false}
                                strokeWidth={1.2}
                                name="Alpha"
                              />
                            </LineChart>
                          </ResponsiveContainer>
                        </div>
                      )}

                      {analysis.provenance && (
                        <div className="rounded-md border border-border bg-muted/30 p-3">
                          <div className="text-[11px] font-mono font-semibold text-muted-foreground mb-1">
                            Provenance Metadata
                          </div>
                          <pre className="text-[11px] font-mono overflow-x-auto">
                            {JSON.stringify(analysis.provenance, null, 2)}
                          </pre>
                        </div>
                      )}
                    </CardContent>
                  </Card>

                  {/* Session Comparison */}
                  <Card>
                    <CardHeader className="pb-2 flex flex-row items-center justify-between">
                      <CardTitle className="text-sm font-medium">
                        Session Comparison
                      </CardTitle>
                      <select
                        value={compareFile}
                        onChange={(e) => setCompareFile(e.target.value)}
                        className="rounded-md border border-border bg-background px-2 py-1 text-xs font-mono"
                      >
                        <option value="">Select second recording...</option>
                        {recordings
                          .filter((r) => r.filename !== selectedFile)
                          .map((r) => (
                            <option key={r.filename} value={r.filename}>
                              {r.filename}
                            </option>
                          ))}
                      </select>
                    </CardHeader>
                    {compareAnalysis && (
                      <CardContent>
                        <div className="grid grid-cols-3 gap-2 text-xs font-mono border-t border-border pt-3">
                          <div className="text-muted-foreground">Metric</div>
                          <div className="font-semibold truncate">
                            {analysis.filename}
                          </div>
                          <div className="font-semibold truncate">
                            {compareAnalysis.filename}
                          </div>
                          <div>Mean Focus</div>
                          <div>{analysis.summary.mean_focus.toFixed(3)}</div>
                          <div>
                            {compareAnalysis.summary.mean_focus.toFixed(3)}
                          </div>
                          <div>θ / α / β</div>
                          <div>
                            {analysis.summary.mean_theta.toFixed(2)} /{" "}
                            {analysis.summary.mean_alpha.toFixed(2)} /{" "}
                            {analysis.summary.mean_beta.toFixed(2)}
                          </div>
                          <div>
                            {compareAnalysis.summary.mean_theta.toFixed(2)} /{" "}
                            {compareAnalysis.summary.mean_alpha.toFixed(2)} /{" "}
                            {compareAnalysis.summary.mean_beta.toFixed(2)}
                          </div>
                          <div>Artifact Windows</div>
                          <div>{analysis.summary.artifact_windows}</div>
                          <div>{compareAnalysis.summary.artifact_windows}</div>
                        </div>
                      </CardContent>
                    )}
                  </Card>
                </>
              ) : null}
            </div>
          )}

          {/* TAB 2: RECORDING REPLAY */}
          {activeTab === "replay" && (
            <Card>
              <CardHeader className="pb-2 flex flex-row flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CardTitle className="text-sm font-medium">
                    Pipeline Recording Replay
                  </CardTitle>
                  <DataOriginBadge isReplay />
                  <Badge variant="outline" className="font-mono text-[11px]">
                    {replayStatus}
                  </Badge>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="sm"
                    onClick={startReplay}
                    disabled={!selectedFile}
                  >
                    {replayStatus === "idle" ? "Start Replay" : "Reload"}
                  </Button>
                  {replayStatus === "playing" && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => sendReplayControl("pause")}
                    >
                      Pause
                    </Button>
                  )}
                  {replayStatus === "paused" && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => sendReplayControl("resume")}
                    >
                      Resume
                    </Button>
                  )}
                  {(replayStatus === "playing" ||
                    replayStatus === "paused" ||
                    replayStatus === "completed") && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => sendReplayControl("restart")}
                    >
                      Restart
                    </Button>
                  )}
                  {[0.5, 1, 2, 4].map((spd) => (
                    <Button
                      key={spd}
                      size="sm"
                      variant={replaySpeed === spd ? "default" : "ghost"}
                      onClick={() => {
                        setReplaySpeed(spd);
                        sendReplayControl("speed", spd);
                      }}
                    >
                      {spd}x
                    </Button>
                  ))}
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <WaveformCanvas
                  samples={replayWave}
                  artifact={replayLatest?.artifact ?? false}
                  height={160}
                  label={`Replay: ${selectedFile ?? "none"}`}
                />
                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <FocusChart frames={replayFrames} />
                  <BandPowerChart latest={replayLatest} />
                </div>
              </CardContent>
            </Card>
          )}

          {/* TAB 3: RECORDING-DERIVED SYNTHETIC */}
          {activeTab === "derive" && (
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-sm font-medium">
                    Recording-Derived Synthetic Augmentation
                  </CardTitle>
                  <DataOriginBadge kind="derived_synthetic" />
                </div>
                <p className="text-xs text-muted-foreground">
                  Creates a new provenance-tagged synthetic dataset from{" "}
                  <code>{selectedFile ?? "none"}</code> without modifying the
                  original recording. Simple transformations do not reproduce
                  physiologically realistic EEG.
                </p>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 text-xs font-mono">
                  {(
                    [
                      ["amplitude_scale", "Amplitude Scale", 0.1],
                      ["theta_scale", "Theta Scale", 0.1],
                      ["alpha_scale", "Alpha Scale", 0.1],
                      ["beta_scale", "Beta Scale", 0.1],
                      ["gaussian_noise_std", "Gaussian Noise σ", 1],
                      ["baseline_drift_amp", "Baseline Drift", 5],
                      ["artifact_spikes", "Artifact Spikes", 1],
                      ["start_sec", "Start (sec)", 1],
                      ["duration_sec", "Duration (sec)", 1],
                    ] as const
                  ).map(([key, label, step]) => (
                    <label key={key} className="space-y-1">
                      <span className="text-muted-foreground">{label}</span>
                      <input
                        type="number"
                        step={step}
                        value={deriveParams[key]}
                        onChange={(e) =>
                          setDeriveParams((p) => ({
                            ...p,
                            [key]: Number(e.target.value),
                          }))
                        }
                        className="w-full rounded-md border border-border bg-background px-2 py-1"
                      />
                    </label>
                  ))}
                </div>

                <Button
                  size="sm"
                  onClick={handleDerive}
                  disabled={!selectedFile || deriving}
                >
                  {deriving ? "Generating..." : "Generate Derived Dataset"}
                </Button>

                {deriveError && (
                  <p className="text-xs text-destructive">{deriveError}</p>
                )}

                {deriveResult && (
                  <div className="space-y-3 border-t border-border pt-3">
                    <div className="flex items-center justify-between text-xs font-mono">
                      <span>Saved: {deriveResult.filename}</span>
                      <DataOriginBadge kind="derived_synthetic" />
                    </div>
                    <WaveformCanvas
                      samples={deriveResult.preview.map((p) => p.v)}
                      height={150}
                      label="Derived Synthetic Preview"
                    />
                    <pre className="rounded-md border border-border bg-muted/30 p-3 text-[11px] font-mono overflow-x-auto">
                      {JSON.stringify(deriveResult.provenance, null, 2)}
                    </pre>
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          {/* TAB 4: SOFTWARE-GENERATED SYNTHETIC */}
          {activeTab === "synthetic" && (
            <Card>
              <CardHeader className="pb-2">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-sm font-medium">
                    Practice Session Generator
                  </CardTitle>
                  <DataOriginBadge kind="generated_synthetic" />
                </div>
                <p className="text-xs text-muted-foreground">
                  Generates a software-synthesised multi-band waveform (θ 6 Hz, α 10 Hz,
                  β 20 Hz + noise) for demos and pipeline testing. Saved with
                  provenance metadata marking it as generated, not biological EEG.
                </p>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 text-xs font-mono">
                  {(
                    [
                      ["duration_sec", "Duration (sec)", 1],
                      ["theta_amp", "Theta (6 Hz) Amp", 1],
                      ["alpha_amp", "Alpha (10 Hz) Amp", 1],
                      ["beta_amp", "Beta (20 Hz) Amp", 1],
                      ["noise_std", "Noise σ", 0.5],
                      ["drift_amp", "Drift Amp", 1],
                    ] as const
                  ).map(([key, label, step]) => (
                    <label key={key} className="space-y-1">
                      <span className="text-muted-foreground">{label}</span>
                      <input
                        type="number"
                        step={step}
                        value={synthParams[key]}
                        onChange={(e) =>
                          setSynthParams((p) => ({
                            ...p,
                            [key]: Number(e.target.value),
                          }))
                        }
                        className="w-full rounded-md border border-border bg-background px-2 py-1"
                      />
                    </label>
                  ))}
                </div>

                <Button
                  size="sm"
                  onClick={handleGenerateSynth}
                  disabled={generatingSynth}
                >
                  {generatingSynth
                    ? "Generating..."
                    : "Generate & Save Synthetic Dataset"}
                </Button>

                {synthError && <p className="text-xs text-destructive">{synthError}</p>}

                {synthResult && (
                  <div className="space-y-3 border-t border-border pt-3">
                    <div className="flex items-center justify-between text-xs font-mono">
                      <span>Saved: {synthResult.filename}</span>
                      <DataOriginBadge kind="generated_synthetic" />
                    </div>
                    <WaveformCanvas
                      samples={synthResult.preview.map((p) => p.v)}
                      height={150}
                      label="Software-Generated Synthetic Preview"
                    />
                  </div>
                )}
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </main>
  );
}
