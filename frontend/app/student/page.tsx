"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ResponsiveContainer,
} from "recharts";
import { ENDPOINTS, getJSON, postJSON } from "@/lib/api";
import type {
  ClassroomSimStatus,
  RecordingAnalysis,
  RecordingSummary,
} from "@/types/eeg";
import DataOriginBadge from "@/components/DataOriginBadge";
import WaveformCanvas from "@/components/WaveformCanvas";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

export default function StudentInsightsPage() {
  const [recordings, setRecordings] = useState<RecordingSummary[]>([]);
  const [analyses, setAnalyses] = useState<RecordingAnalysis[]>([]);
  const [selected, setSelected] = useState<RecordingAnalysis | null>(null);
  const [simStatus, setSimStatus] = useState<ClassroomSimStatus | null>(null);
  const [savingSimId, setSavingSimId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [recRes, simRes] = await Promise.all([
        getJSON<{ recordings: RecordingSummary[] }>(ENDPOINTS.RECORDINGS),
        getJSON<ClassroomSimStatus>(ENDPOINTS.SIM_STATUS).catch(() => null),
      ]);
      setSimStatus(simRes);

      const allRecs = (recRes.recordings ?? []).filter(
        (r) => r.kind === "recorded" || r.kind === "generated_synthetic"
      );
      setRecordings(allRecs);

      const loaded: RecordingAnalysis[] = [];
      for (const rec of allRecs.slice(0, 8)) {
        try {
          const a = await getJSON<RecordingAnalysis>(
            `${ENDPOINTS.RECORDINGS}/${encodeURIComponent(rec.filename)}`
          );
          loaded.push(a);
        } catch {
          // Skip unreadable recording
        }
      }
      setAnalyses(loaded);
      setSelected((prev) =>
        prev ? loaded.find((a) => a.filename === prev.filename) ?? loaded[0] ?? null : loaded[0] ?? null
      );
    } catch {
      setRecordings([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleSaveVirtualParticipant = async (deviceId: string) => {
    setSavingSimId(deviceId);
    try {
      await postJSON(ENDPOINTS.SIM_SAVE, { device_id: deviceId });
      await loadData();
    } finally {
      setSavingSimId(null);
    }
  };

  const trendData = analyses.map((a, idx) => ({
    session: `S${idx + 1}`,
    filename: a.filename,
    focus: a.summary.mean_focus,
    betaPct: +(a.summary.mean_beta * 100).toFixed(1),
    alphaPct: +(a.summary.mean_alpha * 100).toFixed(1),
    thetaPct: +(a.summary.mean_theta * 100).toFixed(1),
  }));

  return (
    <main className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">
            Student Session Insights
          </h1>
          <p className="mt-1 text-xs text-muted-foreground">
            Session history and longitudinal band-power trends. Indicators are
            experimental observations—not medical or diagnostic assessments.
            Simulated participants are synthetic test streams, not real people.
          </p>
        </div>
        <Link href="/">
          <Button size="sm" variant="outline">
            Open Live Monitoring
          </Button>
        </Link>
      </div>

      {/* Active Virtual Participants (when Simulated Classroom is running) */}
      {simStatus && simStatus.participants.length > 0 && (
        <Card className="border-purple-500/30 bg-purple-500/5">
          <CardHeader className="pb-2 flex flex-row flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CardTitle className="text-sm font-medium">
                Active Virtual Participants (Simulated Demo)
              </CardTitle>
              <Badge
                variant="outline"
                className="border-purple-500/40 bg-purple-500/10 text-purple-400 font-mono text-[11px]"
              >
                SIMULATED · SYNTHETIC
              </Badge>
            </div>
            <span className="text-[11px] font-mono text-muted-foreground">
              Save a virtual participant&apos;s buffer to inspect its session summary below
            </span>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {simStatus.participants.map((p) => (
              <Button
                key={p.device_id}
                size="sm"
                variant="outline"
                disabled={savingSimId === p.device_id}
                onClick={() => handleSaveVirtualParticipant(p.device_id)}
                className="font-mono text-xs"
              >
                {savingSimId === p.device_id
                  ? `Saving ${p.participant_id}...`
                  : `Snapshot ${p.participant_id} (${
                      p.focus_score !== null ? p.focus_score.toFixed(2) : "—"
                    })`}
              </Button>
            ))}
          </CardContent>
        </Card>
      )}

      {loading ? (
        <Card>
          <CardContent className="py-10 text-center text-xs text-muted-foreground">
            Loading session history...
          </CardContent>
        </Card>
      ) : recordings.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center space-y-3">
            <p className="text-xs text-muted-foreground">
              No saved sessions found yet. Start the Simulated Classroom in Live
              Monitoring or Teacher View and save a snapshot, or record a live
              ESP32 session.
            </p>
            <Link href="/">
              <Button size="sm">Go to Live Monitoring</Button>
            </Link>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Longitudinal Trend Across Sessions */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-medium">
                Longitudinal Experimental Focus Index Across Sessions
              </CardTitle>
            </CardHeader>
            <CardContent className="h-[230px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={trendData}>
                  <CartesianGrid
                    strokeDasharray="3 3"
                    stroke="currentColor"
                    opacity={0.08}
                  />
                  <XAxis dataKey="session" tick={{ fontSize: 11 }} />
                  <YAxis domain={[0, 1]} tick={{ fontSize: 11 }} />
                  <Tooltip />
                  <Bar
                    dataKey="focus"
                    fill="#818cf8"
                    radius={[6, 6, 0, 0]}
                    name="Mean Focus Index"
                  />
                </BarChart>
              </ResponsiveContainer>
            </CardContent>
          </Card>

          {/* Session List & Detail */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <Card className="lg:col-span-4">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium">
                  Session History ({analyses.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 max-h-[420px] overflow-y-auto">
                {analyses.map((a) => (
                  <button
                    key={a.filename}
                    onClick={() => setSelected(a)}
                    className={`w-full text-left rounded-lg border p-3 transition-colors ${
                      selected?.filename === a.filename
                        ? "border-primary bg-primary/10"
                        : "border-border/70 bg-card/50 hover:bg-muted/40"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs font-mono font-semibold">
                        {a.filename}
                      </span>
                      <DataOriginBadge kind={a.kind} />
                    </div>
                    <div className="mt-1 flex gap-3 text-[11px] font-mono text-muted-foreground">
                      <span>{a.duration_sec}s</span>
                      <span>Focus {a.summary.mean_focus.toFixed(2)}</span>
                      <span>Clean {a.summary.clean_windows}w</span>
                    </div>
                  </button>
                ))}
              </CardContent>
            </Card>

            <Card className="lg:col-span-8">
              <CardHeader className="pb-2 flex flex-row flex-wrap items-center justify-between gap-2">
                <CardTitle className="text-sm font-medium">
                  {selected
                    ? `Session Summary: ${selected.filename}`
                    : "Select a session"}
                </CardTitle>
                {selected && <DataOriginBadge kind={selected.kind} />}
              </CardHeader>
              {selected && (
                <CardContent className="space-y-4">
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs font-mono">
                    <div>
                      <span className="text-muted-foreground">Duration: </span>
                      {selected.duration_sec}s
                    </div>
                    <div>
                      <span className="text-muted-foreground">Mean Focus: </span>
                      {selected.summary.mean_focus.toFixed(3)}
                    </div>
                    <div>
                      <span className="text-muted-foreground">Alpha / Beta: </span>
                      {(selected.summary.mean_alpha * 100).toFixed(1)}% /{" "}
                      {(selected.summary.mean_beta * 100).toFixed(1)}%
                    </div>
                    <div>
                      <span className="text-muted-foreground">Artifact Rate: </span>
                      {selected.summary.total_windows > 0
                        ? `${(
                            (selected.summary.artifact_windows /
                              selected.summary.total_windows) *
                            100
                          ).toFixed(0)}%`
                        : "0%"}
                    </div>
                  </div>

                  <WaveformCanvas
                    samples={selected.waveform.map((p) => p.v)}
                    height={160}
                    label={
                      selected.is_simulated
                        ? "Simulated Session Waveform (Synthetic)"
                        : "Recorded Session Waveform"
                    }
                  />

                  <div className="rounded-md border border-border bg-muted/30 p-3 text-xs text-muted-foreground space-y-1">
                    <div className="font-semibold text-foreground">
                      Research Observations{" "}
                      {selected.is_simulated ? "(Simulated Dataset)" : ""}
                    </div>
                    <p>
                      Relative beta power averaged{" "}
                      {(selected.summary.mean_beta * 100).toFixed(1)}% and
                      alpha power averaged{" "}
                      {(selected.summary.mean_alpha * 100).toFixed(1)}% across{" "}
                      {selected.summary.clean_windows} clean 2-second windows.{" "}
                      {selected.is_simulated
                        ? "This dataset was generated synthetically for demonstration/testing and does not represent a human participant."
                        : `Artifact-flagged windows (${selected.summary.artifact_windows}) typically reflect movement, blinks, or electrode contact changes.`}
                    </p>
                  </div>
                </CardContent>
              )}
            </Card>
          </div>
        </>
      )}
    </main>
  );
}
