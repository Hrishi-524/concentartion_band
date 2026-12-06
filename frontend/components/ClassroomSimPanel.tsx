"use client";

import { useCallback, useEffect, useState } from "react";
import { ENDPOINTS, getJSON, postJSON } from "@/lib/api";
import type { ClassroomSimStatus } from "@/types/eeg";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import DataOriginBadge from "@/components/DataOriginBadge";

const STATE_LABEL: Record<string, string> = {
  idle: "Not started",
  running: "Running",
  paused: "Paused",
  completed: "Finished",
};

interface Props {
  onStatusChange?: (status: ClassroomSimStatus) => void;
  compact?: boolean;
}

export default function ClassroomSimPanel({ onStatusChange, compact = false }: Props) {
  const [simStatus, setSimStatus] = useState<ClassroomSimStatus | null>(null);
  const [studentCount, setStudentCount] = useState<number>(5);
  const [durationSec, setDurationSec] = useState<string>("continuous");
  const [seed, setSeed] = useState<number>(42);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await getJSON<ClassroomSimStatus>(ENDPOINTS.SIM_STATUS);
      setSimStatus(res);
      onStatusChange?.(res);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Backend unavailable");
    }
  }, [onStatusChange]);

  useEffect(() => {
    fetchStatus();
    const id = setInterval(fetchStatus, 1500);
    return () => clearInterval(id);
  }, [fetchStatus]);

  // Keep the selector in step with the server: a sim started elsewhere (or
  // before a reload) must not show "5 students" while 20 are streaming.
  const serverCount =
    simStatus && simStatus.state !== "idle" ? simStatus.configured_student_count : null;
  useEffect(() => {
    if (serverCount != null) setStudentCount(serverCount);
  }, [serverCount]);

  const runAction = async (path: string, body?: unknown) => {
    setBusy(true);
    setError(null);
    setSaveMsg(null);
    try {
      const res = await postJSON<ClassroomSimStatus>(path, body ?? {});
      setSimStatus(res);
      onStatusChange?.(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Simulation action failed");
    } finally {
      setBusy(false);
    }
  };

  const handleStart = () =>
    runAction(ENDPOINTS.SIM_START, {
      student_count: studentCount,
      sample_rate: 250,
      duration_sec: durationSec === "continuous" ? null : Number(durationSec),
      seed,
    });

  const handleRestart = () =>
    runAction(ENDPOINTS.SIM_RESTART, {
      student_count: studentCount,
      duration_sec: durationSec === "continuous" ? null : Number(durationSec),
      seed,
    });

  const handleSaveAll = async () => {
    setBusy(true);
    setSaveMsg(null);
    try {
      const res = await postJSON<{ status: string; files: { filename: string }[] }>(
        ENDPOINTS.SIM_SAVE,
        {}
      );
      setSaveMsg(`Saved ${res.files.length} student session(s) to the Research Lab library.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  };

  const state = simStatus?.state ?? "idle";
  const stateColor =
    state === "running"
      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
      : state === "paused"
      ? "border-amber-500/40 bg-amber-500/10 text-amber-400"
      : "border-border text-muted-foreground";
  const activeCount = state === "idle" ? 0 : simStatus?.participants.length ?? 0;

  return (
    <Card className="border-border/80 bg-card/60">
      <CardHeader className="pb-2 flex flex-row flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CardTitle className="text-sm font-medium">Classroom Session</CardTitle>
          <Badge variant="outline" className={`text-[11px] ${stateColor}`}>
            {STATE_LABEL[state] ?? state}
          </Badge>
          <DataOriginBadge isSimulated />
        </div>
        <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
          <span>
            Students active: <strong className="text-foreground tabular-nums">{activeCount}</strong>
          </span>
          <span>
            Session time:{" "}
            <strong className="text-foreground tabular-nums">{simStatus?.elapsed_sec ?? 0}s</strong>
          </span>
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-end gap-3 text-xs">
          <label className="space-y-1">
            <span className="block text-[11px] text-muted-foreground">
              Students
            </span>
            <select
              value={studentCount}
              onChange={(e) => setStudentCount(Number(e.target.value))}
              className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs"
            >
              {[...new Set([5, 10, 20, 30, studentCount])].sort((a, b) => a - b).map((n) => (
                <option key={n} value={n}>
                  {n} students
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="block text-[11px] text-muted-foreground">
              Duration
            </span>
            <select
              value={durationSec}
              onChange={(e) => setDurationSec(e.target.value)}
              className="rounded-md border border-border bg-background px-2.5 py-1.5 text-xs"
            >
              <option value="continuous">Continuous</option>
              <option value="30">30 seconds</option>
              <option value="60">60 seconds</option>
              <option value="120">120 seconds</option>
            </select>
          </label>

          {!compact && (
            <details className="text-[11px] text-muted-foreground">
              <summary className="cursor-pointer select-none py-1.5">Advanced</summary>
              <label className="flex items-center gap-2 pt-1">
                Random seed
                <input
                  type="number"
                  value={seed}
                  onChange={(e) => setSeed(Number(e.target.value))}
                  className="w-20 rounded-md border border-border bg-background px-2 py-1 font-mono text-xs"
                />
              </label>
            </details>
          )}

          <div className="flex flex-wrap items-center gap-1.5">
            {state === "idle" || state === "completed" ? (
              <Button size="sm" onClick={handleStart} disabled={busy}>
                Start session
              </Button>
            ) : (
              <>
                {state === "running" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => runAction(ENDPOINTS.SIM_PAUSE)}
                    disabled={busy}
                  >
                    Pause
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    onClick={() => runAction(ENDPOINTS.SIM_RESUME)}
                    disabled={busy}
                  >
                    Resume
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={handleRestart}
                  disabled={busy}
                >
                  {studentCount === activeCount ? "Restart" : `Restart with ${studentCount}`}
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => runAction(ENDPOINTS.SIM_STOP)}
                  disabled={busy}
                >
                  Stop
                </Button>
                {!compact && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleSaveAll}
                    disabled={busy}
                  >
                    Save to library
                  </Button>
                )}
              </>
            )}
          </div>
        </div>

        {error && <p className="text-xs text-destructive">{error}</p>}
        {saveMsg && <p className="text-xs text-emerald-400">{saveMsg}</p>}
      </CardContent>
    </Card>
  );
}
