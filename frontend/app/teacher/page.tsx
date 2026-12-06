"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ResponsiveContainer,
} from "recharts";
import { useClassStream } from "@/hooks/useClassStream";
import { ENDPOINTS, getJSON } from "@/lib/api";
import type { ClassroomSimStatus, RecordingSummary } from "@/types/eeg";
import ClassroomSimPanel from "@/components/ClassroomSimPanel";
import DataOriginBadge from "@/components/DataOriginBadge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";

function scoreTier(score: number) {
  if (score >= 0.6) return { label: "High", color: "#22c55e" };
  if (score >= 0.3) return { label: "Moderate", color: "#f59e0b" };
  return { label: "Low", color: "#ef4444" };
}

export default function TeacherDashboard() {
  const { students, studentHistory, classHistory, insight, status } =
    useClassStream();
  const [recordings, setRecordings] = useState<RecordingSummary[]>([]);
  const [simStatus, setSimStatus] = useState<ClassroomSimStatus | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    getJSON<{ recordings: RecordingSummary[] }>(ENDPOINTS.RECORDINGS)
      .then((res) => setRecordings(res.recordings ?? []))
      .catch(() => setRecordings([]));
  }, []);

  const entries = useMemo(() => Object.entries(students), [students]);

  const classAvg = useMemo(() => {
    if (entries.length === 0) return 0;
    return (
      entries.reduce((acc, [, s]) => acc + s.focus_score, 0) / entries.length
    );
  }, [entries]);

  const selectedData = selectedId ? students[selectedId] ?? null : null;
  const selectedSimMeta = simStatus?.participants.find(
    (p) => p.device_id === selectedId
  );

  return (
    <main className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight">
              Teacher Classroom Overview
            </h1>
            <Badge variant="outline" className="font-mono text-[11px]">
              WS: {status}
            </Badge>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Experimental EEG-derived engagement indicators across active
            devices. These values are exploratory signal metrics, not measures
            of intelligence, learning ability, or psychological state.
          </p>
        </div>

        <Link
          href="/research"
          className="text-xs font-mono text-primary hover:underline"
        >
          Open Recording Library →
        </Link>
      </div>

      {/* Classroom Simulator Controls */}
      <ClassroomSimPanel onStatusChange={setSimStatus} />

      {/* Classroom Summary Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-lg border border-border/70 bg-card/60 px-3 py-2.5">
          <div className="text-[11px] font-mono text-muted-foreground">
            Active Streams
          </div>
          <div className="text-xl font-bold font-mono tabular-nums">
            {entries.length}
          </div>
        </div>
        <div className="rounded-lg border border-border/70 bg-card/60 px-3 py-2.5">
          <div className="text-[11px] font-mono text-muted-foreground">
            Mean Experimental Index
          </div>
          <div className="text-xl font-bold font-mono tabular-nums">
            {entries.length > 0 ? classAvg.toFixed(3) : "—"}
          </div>
        </div>
        <div className="rounded-lg border border-border/70 bg-card/60 px-3 py-2.5">
          <div className="text-[11px] font-mono text-muted-foreground">
            Sim Elapsed / Samples
          </div>
          <div className="text-sm font-bold font-mono tabular-nums mt-1">
            {simStatus
              ? `${simStatus.elapsed_sec}s · ${simStatus.total_samples_generated.toLocaleString()}`
              : "0s · 0"}
          </div>
        </div>
        <div className="rounded-lg border border-border/70 bg-card/60 px-3 py-2.5">
          <div className="text-[11px] font-mono text-muted-foreground">
            Classroom Signal Note
          </div>
          <div className="truncate text-xs font-medium mt-1">
            {insight || "Waiting for stream data"}
          </div>
        </div>
      </div>

      {/* Active Student / Device Sessions */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-medium">
            Active Participants ({entries.length})
          </CardTitle>
        </CardHeader>
        <CardContent>
          {entries.length === 0 ? (
            <div className="rounded-md border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
              No active participant streams. Click{" "}
              <strong>Start Simulation</strong> above to launch a 5–30 student
              simulated classroom, or connect a physical ESP32 device.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              {entries.map(([id, data]) => {
                const tier = scoreTier(data.focus_score);
                const hist = studentHistory[id] ?? [];
                const simMeta = simStatus?.participants.find(
                  (p) => p.device_id === id
                );
                const isSelected = selectedId === id;
                return (
                  <button
                    key={id}
                    onClick={() => setSelectedId(id)}
                    className={`text-left rounded-lg border p-3.5 space-y-2.5 transition-colors ${
                      isSelected
                        ? "border-primary bg-primary/10"
                        : "border-border/80 bg-card/50 hover:bg-muted/40"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="font-mono text-xs font-semibold">
                          {simMeta ? simMeta.participant_id : id}
                        </div>
                        <div className="font-mono text-[10px] text-muted-foreground">
                          {id}
                        </div>
                      </div>
                      <DataOriginBadge
                        sourceType={data.source_type}
                        isSimulated={data.is_simulated}
                        isReplay={data.is_replay}
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-xs font-mono">
                        <span className="text-muted-foreground">Index</span>
                        <span style={{ color: tier.color }}>
                          {data.focus_score.toFixed(3)} ({tier.label})
                        </span>
                      </div>
                      <Progress
                        value={Math.min(100, data.focus_score * 100)}
                      />
                    </div>

                    <div className="grid grid-cols-3 gap-2 text-[11px] font-mono text-muted-foreground">
                      <div>θ {(data.theta * 100).toFixed(0)}%</div>
                      <div>α {(data.alpha * 100).toFixed(0)}%</div>
                      <div>β {(data.beta * 100).toFixed(0)}%</div>
                    </div>

                    <div className="flex items-center justify-between text-[11px] font-mono text-muted-foreground">
                      <span>
                        {simMeta
                          ? `${simMeta.samples_generated.toLocaleString()} smp`
                          : `${hist.length} updates`}
                      </span>
                      {data.artifact ? (
                        <span className="text-destructive">Artifact</span>
                      ) : (
                        <span className="text-emerald-400">Clean</span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Selected Participant Detail */}
      {selectedId && selectedData && (
        <Card className="border-primary/40">
          <CardHeader className="pb-2 flex flex-row flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CardTitle className="text-sm font-mono">
                Participant Detail: {selectedSimMeta?.participant_id ?? selectedId}
              </CardTitle>
              <DataOriginBadge
                sourceType={selectedData.source_type}
                isSimulated={selectedData.is_simulated}
                isReplay={selectedData.is_replay}
              />
            </div>
            <Link
              href={`/?source=${
                selectedData.is_simulated ? "simulated" : "esp32"
              }&device_id=${encodeURIComponent(selectedId)}`}
              className="text-xs font-mono text-primary hover:underline"
            >
              Inspect Live Waveform →
            </Link>
          </CardHeader>
          <CardContent className="grid grid-cols-2 gap-3 sm:grid-cols-5 text-xs font-mono">
            <div>
              <span className="text-muted-foreground">Device: </span>
              {selectedId}
            </div>
            <div>
              <span className="text-muted-foreground">Focus Index: </span>
              {selectedData.focus_score.toFixed(3)}
            </div>
            <div>
              <span className="text-muted-foreground">Engage α/θ: </span>
              {selectedData.ratio_engage.toFixed(3)}
            </div>
            <div>
              <span className="text-muted-foreground">Samples: </span>
              {selectedSimMeta
                ? selectedSimMeta.samples_generated.toLocaleString()
                : "live"}
            </div>
            <div>
              <span className="text-muted-foreground">Signal Std: </span>
              {selectedData.signal_std.toFixed(2)}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Class Engagement-Related Trend */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-medium">
            Aggregate Experimental Trend (Recent ~30 s)
          </CardTitle>
        </CardHeader>
        <CardContent className="h-[240px]">
          {classHistory.length === 0 ? (
            <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
              Waiting for classroom snapshots...
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={classHistory}>
                <CartesianGrid
                  strokeDasharray="3 3"
                  stroke="currentColor"
                  opacity={0.08}
                />
                <XAxis dataKey="ts" tick={{ fontSize: 11 }} />
                <YAxis domain={[0, 1]} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Line
                  type="monotone"
                  dataKey="avgFocus"
                  stroke="#818cf8"
                  strokeWidth={2}
                  dot={false}
                  isAnimationActive={false}
                  name="Mean Focus Index"
                />
                <Line
                  type="monotone"
                  dataKey="avgBeta"
                  stroke="#22c55e"
                  strokeWidth={1.2}
                  dot={false}
                  isAnimationActive={false}
                  name="Mean Beta"
                />
                <Line
                  type="monotone"
                  dataKey="avgAlpha"
                  stroke="#38bdf8"
                  strokeWidth={1.2}
                  dot={false}
                  isAnimationActive={false}
                  name="Mean Alpha"
                />
              </LineChart>
            </ResponsiveContainer>
          )}
        </CardContent>
      </Card>

      {/* Historical Session Archive */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-medium">
            Saved Session Archive ({recordings.length})
          </CardTitle>
        </CardHeader>
        <CardContent>
          {recordings.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              No saved recordings available in the archive.
            </p>
          ) : (
            <div className="divide-y divide-border/70 text-xs font-mono">
              {recordings.slice(0, 8).map((rec) => (
                <div
                  key={rec.filename}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                >
                  <div className="flex items-center gap-2">
                    <span>{rec.filename}</span>
                    <DataOriginBadge kind={rec.kind} />
                  </div>
                  <div className="flex items-center gap-4 text-muted-foreground">
                    <span>{rec.participant_id}</span>
                    <span>{rec.duration_sec}s</span>
                    <Link
                      href="/research"
                      className="text-primary hover:underline"
                    >
                      Inspect
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
