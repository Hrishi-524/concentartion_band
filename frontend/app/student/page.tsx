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
import { Progress } from "@/components/ui/progress";
import {
  CAREER_DOMAINS,
  type CareerState,
  loadCareerState,
  profileFilled,
  roadmapProgress,
} from "@/lib/career";

export default function StudentInsightsPage() {
  const [recordings, setRecordings] = useState<RecordingSummary[]>([]);
  const [analyses, setAnalyses] = useState<RecordingAnalysis[]>([]);
  const [selected, setSelected] = useState<RecordingAnalysis | null>(null);
  const [simStatus, setSimStatus] = useState<ClassroomSimStatus | null>(null);
  const [savingSimId, setSavingSimId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [career, setCareer] = useState<CareerState | null>(null);

  useEffect(() => setCareer(loadCareerState()), []);

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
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
    } catch (err) {
      setRecordings([]);
      setLoadError(err instanceof Error ? err.message : "Could not load sessions");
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
    focus: Math.round(a.summary.mean_focus * 100),
    betaPct: +(a.summary.mean_beta * 100).toFixed(1),
    alphaPct: +(a.summary.mean_alpha * 100).toFixed(1),
    thetaPct: +(a.summary.mean_theta * 100).toFixed(1),
  }));

  return (
    <main className="mx-auto max-w-7xl space-y-5 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Student Insights</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Look back over past sessions and keep track of your personal development.
          </p>
        </div>
        <Link href="/">
          <Button size="sm" variant="outline">
            Open Live Monitoring
          </Button>
        </Link>
      </div>

      <CareerCard career={career} />

      {simStatus && simStatus.participants.length > 0 && (
        <Card>
          <CardHeader className="pb-2 flex flex-row flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CardTitle className="text-sm font-medium">Students in the current session</CardTitle>
              <DataOriginBadge isSimulated />
            </div>
            <span className="text-xs text-muted-foreground">
              Save a student&apos;s session to review it below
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
                className="text-xs"
              >
                {savingSimId === p.device_id
                  ? `Saving ${p.participant_id}...`
                  : `Save ${p.participant_id}`}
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
      ) : loadError ? (
        <Card>
          <CardContent className="py-10 text-center space-y-3">
            <p className="text-sm text-destructive">{loadError}</p>
            <Button size="sm" variant="outline" onClick={loadData}>Try again</Button>
          </CardContent>
        </Card>
      ) : recordings.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center space-y-3">
            <p className="text-sm text-muted-foreground">
              No saved sessions yet. Run a classroom session and press “Save to
              library”, or record with a NeuroBand headband.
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
                Focus Trend across sessions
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
                  <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} unit="%" />
                  <Tooltip />
                  <Bar
                    dataKey="focus"
                    fill="#818cf8"
                    radius={[6, 6, 0, 0]}
                    name="Average focus"
                    unit="%"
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
                  Session history ({analyses.length})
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
                      <span className="truncate text-sm font-medium">
                        {(a.provenance?.participant_id as string | undefined) ??
                          (a.provenance?.created_at
                            ? new Date(a.provenance.created_at as string).toLocaleString()
                            : a.filename)}
                      </span>
                      <DataOriginBadge kind={a.kind} />
                    </div>
                    <div className="mt-1 flex gap-3 text-xs text-muted-foreground">
                      <span>{a.duration_sec}s</span>
                      <span>Avg focus {Math.round(a.summary.mean_focus * 100)}%</span>
                    </div>
                  </button>
                ))}
              </CardContent>
            </Card>

            <Card className="lg:col-span-8">
              <CardHeader className="pb-2 flex flex-row flex-wrap items-center justify-between gap-2">
                <CardTitle className="text-sm font-medium">
                  {selected
                    ? "Session summary"
                    : "Select a session"}
                </CardTitle>
                {selected && <DataOriginBadge kind={selected.kind} />}
              </CardHeader>
              {selected && (
                <CardContent className="space-y-4">
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-sm">
                    <div>
                      <div className="text-xs text-muted-foreground">Duration</div>
                      {selected.duration_sec}s
                    </div>
                    <div>
                      <div className="text-xs text-muted-foreground">Average focus</div>
                      {Math.round(selected.summary.mean_focus * 100)}%
                    </div>
                    <div>
                      <div className="text-xs text-muted-foreground">Alpha / Beta share</div>
                      {(selected.summary.mean_alpha * 100).toFixed(0)}% /{" "}
                      {(selected.summary.mean_beta * 100).toFixed(0)}%
                    </div>
                    <div>
                      <div className="text-xs text-muted-foreground">Noisy moments</div>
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
                    label="Session brainwaves"
                  />

                  <div className="rounded-md border border-border bg-muted/30 p-3 text-sm text-muted-foreground space-y-1">
                    <div className="font-medium text-foreground">Observations</div>
                    <p>
                      Beta activity (often linked with active thinking) made up{" "}
                      {(selected.summary.mean_beta * 100).toFixed(0)}% of brainwave
                      activity, and alpha (often linked with calm rest){" "}
                      {(selected.summary.mean_alpha * 100).toFixed(0)}%, across{" "}
                      {selected.summary.clean_windows} clean 2-second windows.
                      {selected.summary.artifact_windows > 0 &&
                        ` ${selected.summary.artifact_windows} noisy windows were skipped; these usually come from movement, blinking or a loose headband.`}
                    </p>
                    <p className="text-xs">
                      These are observations about one session, not a measure of ability.{" "}
                      <Link href="/research" className="text-primary hover:underline">
                        Full analysis in Research Lab →
                      </Link>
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

function CareerCard({ career }: { career: CareerState | null }) {
  const domain = CAREER_DOMAINS.find((d) => d.id === career?.selectedDomain);
  const prog = domain ? roadmapProgress(domain, career?.progress[domain.id]) : null;
  return (
    <Card>
      <CardHeader className="pb-2 flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle className="text-sm font-medium">My development</CardTitle>
        <Link href="/career-guidance" className="text-xs text-primary hover:underline">
          Career Guidance →
        </Link>
      </CardHeader>
      <CardContent className="text-sm">
        {domain && prog ? (
          <div className="space-y-1.5">
            <div className="flex justify-between">
              <span>Roadmap: {domain.name}</span>
              <span className="tabular-nums text-muted-foreground">
                {prog.completed}/{prog.total} steps · {prog.pct}%
              </span>
            </div>
            <Progress value={prog.pct} />
          </div>
        ) : (
          <p className="text-muted-foreground">
            {career && profileFilled(career.profile)
              ? "You have a career profile. Pick a career area to start a roadmap."
              : "Explore careers that match your interests and skills, then track your progress here."}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
