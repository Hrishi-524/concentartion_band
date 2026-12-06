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
import { Progress } from "@/components/ui/progress";

function scoreTier(score: number) {
  if (score >= 0.6) return { label: "High", color: "#22c55e" };
  if (score >= 0.3) return { label: "Moderate", color: "#f59e0b" };
  return { label: "Low", color: "#ef4444" };
}

export default function TeacherDashboard() {
  const { students, classHistory, insight, status } =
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
  const nameOf = (id: string) =>
    simStatus?.participants.find((p) => p.device_id === id)?.participant_id ?? id;
  // One source indicator per kind present, instead of a badge on every card.
  const sources = [
    ...new Map(
      entries.map(([, d]) => [
        d.is_simulated ? "sim" : d.is_replay ? "replay" : "real",
        d,
      ])
    ).values(),
  ];
  const trend = classHistory.map((c) => ({ ...c, focusPct: Math.round(c.avgFocus * 100) }));

  return (
    <main className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight">Classroom</h1>
            {sources.map((d) => (
              <DataOriginBadge
                key={String(d.is_simulated) + String(d.is_replay)}
                sourceType={d.source_type}
                isSimulated={d.is_simulated}
                isReplay={d.is_replay}
              />
            ))}
            <span
              className={`h-2 w-2 rounded-full ${status === "connected" ? "bg-emerald-500" : "bg-red-500"}`}
              title={`Live updates: ${status}`}
              aria-label={`Live updates: ${status}`}
            />
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            See how the whole class is doing at a glance, then open any student for details.
          </p>
        </div>
        <Link href="/research" className="text-sm text-primary hover:underline">
          Session library →
        </Link>
      </div>

      <ClassroomSimPanel onStatusChange={setSimStatus} />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Students active" value={String(entries.length)} />
        <Stat
          label="Class focus"
          value={entries.length > 0 ? `${scoreTier(classAvg).label} · ${Math.round(classAvg * 100)}%` : "—"}
          color={entries.length > 0 ? scoreTier(classAvg).color : undefined}
        />
        <Stat label="Session time" value={simStatus && simStatus.state !== "idle" ? `${simStatus.elapsed_sec}s` : "—"} />
        <Stat label="Classroom note" value={insight || "Waiting for data"} small />
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-medium">Students ({entries.length})</CardTitle>
        </CardHeader>
        <CardContent>
          {entries.length === 0 ? (
            <div className="rounded-md border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
              No students connected yet. Press <strong>Start session</strong> above to run a
              practice classroom, or switch on NeuroBand headbands.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {entries.map(([id, data]) => {
                const tier = scoreTier(data.focus_score);
                const isSelected = selectedId === id;
                return (
                  <button
                    key={id}
                    onClick={() => setSelectedId(isSelected ? null : id)}
                    aria-pressed={isSelected}
                    className={`text-left rounded-lg border p-3 space-y-2 transition-colors ${
                      isSelected
                        ? "border-primary bg-primary/10"
                        : "border-border/80 bg-card/50 hover:bg-muted/40"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium">{nameOf(id)}</span>
                      {data.artifact && (
                        <span className="text-[11px] text-amber-400" title="Noisy signal, e.g. movement">
                          Noisy signal
                        </span>
                      )}
                    </div>
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-muted-foreground">Focus</span>
                        <span style={{ color: tier.color }}>{tier.label}</span>
                      </div>
                      <Progress value={Math.min(100, data.focus_score * 100)} />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {selectedId && selectedData && (
        <Card className="border-primary/40">
          <CardHeader className="pb-2 flex flex-row flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CardTitle className="text-sm">{nameOf(selectedId)}</CardTitle>
              <DataOriginBadge
                sourceType={selectedData.source_type}
                isSimulated={selectedData.is_simulated}
                isReplay={selectedData.is_replay}
              />
            </div>
            <Link
              href={`/?source=${selectedData.is_simulated ? "simulated" : "esp32"}&device_id=${encodeURIComponent(selectedId)}`}
              className="text-xs text-primary hover:underline"
            >
              Watch live →
            </Link>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div>
                <div className="text-xs text-muted-foreground">Focus trend</div>
                {scoreTier(selectedData.focus_score).label} · {Math.round(selectedData.focus_score * 100)}%
              </div>
              <div>
                <div className="text-xs text-muted-foreground">Signal</div>
                {selectedData.artifact ? "Noisy" : "Stable"}
              </div>
              <div>
                <div className="text-xs text-muted-foreground">Brainwave mix (θ / α / β)</div>
                {Math.round(selectedData.theta * 100)}% / {Math.round(selectedData.alpha * 100)}% /{" "}
                {Math.round(selectedData.beta * 100)}%
              </div>
            </div>
            <details className="text-xs">
              <summary className="cursor-pointer select-none text-muted-foreground">Technical details</summary>
              <div className="mt-2 grid grid-cols-2 gap-2 font-mono sm:grid-cols-4">
                <div><span className="text-muted-foreground">Device: </span>{selectedId}</div>
                <div><span className="text-muted-foreground">Focus index: </span>{selectedData.focus_score.toFixed(3)}</div>
                <div><span className="text-muted-foreground">α/θ: </span>{selectedData.ratio_engage.toFixed(3)}</div>
                <div><span className="text-muted-foreground">Signal std: </span>{selectedData.signal_std.toFixed(2)}</div>
                {selectedSimMeta && (
                  <div><span className="text-muted-foreground">Samples: </span>{selectedSimMeta.samples_generated.toLocaleString()}</div>
                )}
              </div>
            </details>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-medium">Classroom Trends</CardTitle>
        </CardHeader>
        <CardContent className="h-[240px]">
          {trend.length === 0 ? (
            <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
              The class focus trend appears here once a session is running.
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={trend}>
                <CartesianGrid strokeDasharray="3 3" stroke="currentColor" opacity={0.08} />
                <XAxis dataKey="ts" tick={{ fontSize: 11 }} />
                <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} unit="%" />
                <Tooltip />
                <Line
                  type="monotone"
                  dataKey="focusPct"
                  stroke="#818cf8"
                  strokeWidth={2}
                  dot={false}
                  isAnimationActive={false}
                  name="Class focus"
                  unit="%"
                />
              </LineChart>
            </ResponsiveContainer>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-medium">Saved sessions ({recordings.length})</CardTitle>
        </CardHeader>
        <CardContent>
          {recordings.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No saved sessions yet. Use <strong>Save to library</strong> during a session.
            </p>
          ) : (
            <ul className="divide-y divide-border/70 text-sm">
              {recordings.slice(0, 8).map((rec) => (
                <li key={rec.filename} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="flex items-center gap-2">
                    {rec.participant_id}
                    <DataOriginBadge kind={rec.kind} />
                  </span>
                  <span className="flex items-center gap-4 text-xs text-muted-foreground">
                    <span>{new Date(rec.created_at).toLocaleString()}</span>
                    <span>{rec.duration_sec}s</span>
                    <Link href={`/research?file=${encodeURIComponent(rec.filename)}`} className="text-primary hover:underline">
                      Review
                    </Link>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </main>
  );
}

function Stat({ label, value, color, small }: { label: string; value: string; color?: string; small?: boolean }) {
  return (
    <div className="rounded-lg border border-border/70 bg-card/60 px-3 py-2.5">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div
        className={small ? "mt-1 truncate text-sm font-medium" : "text-xl font-semibold tabular-nums"}
        style={color ? { color } : undefined}
        title={small ? value : undefined}
      >
        {value}
      </div>
    </div>
  );
}
