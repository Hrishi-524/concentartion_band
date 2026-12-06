"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  IconCheck,
  IconCompass,
  IconListCheck,
  IconRoute,
  IconUserCircle,
} from "@tabler/icons-react";
import {
  ASSESSMENT,
  ASSESSMENT_WEIGHT,
  CAREER_DOMAINS,
  EMPTY_STATE,
  LIKERT,
  PROFILE_FIELDS,
  type CareerState,
  loadCareerState,
  matchDomains,
  profileFilled,
  roadmapProgress,
  saveCareerState,
  scoreAssessment,
} from "@/lib/career";
import { cn } from "@/lib/utils";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";

type Step = "profile" | "assessment" | "explore" | "roadmap";

const STEPS: { id: Step; label: string; icon: typeof IconCompass }[] = [
  { id: "profile", label: "1 · My profile", icon: IconUserCircle },
  { id: "assessment", label: "2 · Skill self-assessment", icon: IconListCheck },
  { id: "explore", label: "3 · Explore careers", icon: IconCompass },
  { id: "roadmap", label: "4 · My roadmap", icon: IconRoute },
];

const KIND_STYLE: Record<string, string> = {
  skill: "border-sky-500/40 text-sky-400",
  course: "border-violet-500/40 text-violet-400",
  project: "border-emerald-500/40 text-emerald-400",
  activity: "border-amber-500/40 text-amber-400",
};

export default function CareerGuidancePage() {
  const [state, setState] = useState<CareerState>(EMPTY_STATE);
  const [loaded, setLoaded] = useState(false);
  const [step, setStep] = useState<Step>("profile");
  const [openDomain, setOpenDomain] = useState<string | null>(null);

  // Load after mount: localStorage is browser-only.
  useEffect(() => {
    const s = loadCareerState();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage is only readable after hydration
    setState(s);
    if (profileFilled(s.profile)) setStep("explore");
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (loaded) saveCareerState(state);
  }, [state, loaded]);

  const dims = useMemo(() => scoreAssessment(state.answers), [state.answers]);
  const matches = useMemo(() => matchDomains(state.profile, dims), [state.profile, dims]);
  const answeredCount = Object.keys(state.answers).length;
  const totalQuestions = ASSESSMENT.reduce((n, d) => n + d.questions.length, 0);

  const toggle = (field: (typeof PROFILE_FIELDS)[number]["field"], id: string) =>
    setState((s) => {
      const cur = s.profile[field];
      return {
        ...s,
        profile: {
          ...s.profile,
          [field]: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id],
        },
      };
    });

  const selectDomain = (id: string) => {
    setState((s) => ({ ...s, selectedDomain: id }));
    setStep("roadmap");
  };

  const toggleItem = (domainId: string, itemId: string) =>
    setState((s) => {
      const done = s.progress[domainId] ?? [];
      return {
        ...s,
        progress: {
          ...s.progress,
          [domainId]: done.includes(itemId)
            ? done.filter((x) => x !== itemId)
            : [...done, itemId],
        },
      };
    });

  const clearAll = () => {
    if (window.confirm("Clear your career profile, answers and roadmap progress from this browser?")) {
      setState(EMPTY_STATE);
      setStep("profile");
    }
  };

  const roadmapDomain = CAREER_DOMAINS.find((d) => d.id === state.selectedDomain) ?? null;

  return (
    <main className="mx-auto max-w-7xl space-y-6 p-4 sm:p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="max-w-2xl">
          <h1 className="text-2xl font-bold tracking-tight">Career Guidance</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Tell us what you enjoy and how you see your own skills. We&apos;ll suggest career
            areas to explore, explain exactly why, and turn your choice into a step-by-step plan.
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={clearAll} disabled={!loaded}>
          Clear my data
        </Button>
      </header>

      {/* Step navigation */}
      <nav className="grid grid-cols-2 gap-2 md:grid-cols-4" aria-label="Career guidance steps">
        {STEPS.map(({ id, label, icon: Icon }) => {
          const done =
            (id === "profile" && profileFilled(state.profile)) ||
            (id === "assessment" && answeredCount === totalQuestions) ||
            (id === "roadmap" && !!roadmapDomain);
          return (
            <button
              key={id}
              onClick={() => setStep(id)}
              aria-current={step === id ? "step" : undefined}
              className={cn(
                "flex items-center gap-2 rounded-lg border px-3 py-2.5 text-left text-sm transition-colors",
                step === id
                  ? "border-primary bg-primary/10 text-foreground"
                  : "border-border/70 text-muted-foreground hover:bg-muted/40"
              )}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span className="flex-1">{label}</span>
              {done && <IconCheck className="h-4 w-4 text-emerald-400" aria-label="done" />}
            </button>
          );
        })}
      </nav>

      {step === "profile" && (
        <section className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {PROFILE_FIELDS.map(({ field, title, hint }) => (
              <Card key={field}>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">{title}</CardTitle>
                  <CardDescription className="text-xs">{hint}</CardDescription>
                </CardHeader>
                <CardContent className="flex flex-wrap gap-2">
                  {PROFILE_FIELDS.find((f) => f.field === field)!.options.map((o) => {
                    const on = state.profile[field].includes(o.id);
                    return (
                      <button
                        key={o.id}
                        onClick={() => toggle(field, o.id)}
                        aria-pressed={on}
                        className={cn(
                          "rounded-full border px-3 py-1 text-xs transition-colors",
                          on
                            ? "border-primary bg-primary/15 text-primary"
                            : "border-border text-muted-foreground hover:text-foreground"
                        )}
                      >
                        {o.label}
                      </button>
                    );
                  })}
                </CardContent>
              </Card>
            ))}
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Career aspirations</CardTitle>
                <CardDescription className="text-xs">
                  In your own words: what would you like to do or achieve? (Not used for scoring.)
                </CardDescription>
              </CardHeader>
              <CardContent>
                <textarea
                  value={state.profile.aspirations}
                  onChange={(e) =>
                    setState((s) => ({ ...s, profile: { ...s.profile, aspirations: e.target.value } }))
                  }
                  rows={4}
                  maxLength={1000}
                  placeholder="e.g. I want to build devices that help people with health problems."
                  className="w-full rounded-md border border-border bg-background p-2 text-sm"
                />
              </CardContent>
            </Card>
          </div>
          <div className="flex justify-end">
            <Button onClick={() => setStep("assessment")}>Next: skill self-assessment →</Button>
          </div>
        </section>
      )}

      {step === "assessment" && (
        <section className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-8">
            <p className="text-sm text-muted-foreground">
              Rate how much each statement sounds like you. There are no right answers; skip any you
              are unsure about. Each skill score is the average of your answers, scaled to 0–100.
            </p>
            {ASSESSMENT.map(({ dimension, title, questions }) => (
              <Card key={dimension}>
                <CardHeader className="pb-1">
                  <CardTitle className="text-sm">{title}</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  {questions.map((q) => (
                    <fieldset key={q.id} className="space-y-2">
                      <legend className="text-sm">{q.text}</legend>
                      <div className="flex flex-wrap gap-1.5">
                        {LIKERT.map((lbl, i) => {
                          const v = i + 1;
                          const on = state.answers[q.id] === v;
                          return (
                            <button
                              key={v}
                              onClick={() =>
                                setState((s) => {
                                  const answers = { ...s.answers };
                                  if (on) delete answers[q.id];
                                  else answers[q.id] = v;
                                  return { ...s, answers };
                                })
                              }
                              aria-pressed={on}
                              className={cn(
                                "rounded-md border px-2.5 py-1 text-xs transition-colors",
                                on
                                  ? "border-primary bg-primary/15 text-primary"
                                  : "border-border text-muted-foreground hover:text-foreground"
                              )}
                            >
                              {lbl}
                            </button>
                          );
                        })}
                      </div>
                    </fieldset>
                  ))}
                </CardContent>
              </Card>
            ))}
          </div>

          <aside className="lg:col-span-4">
            <Card className="lg:sticky lg:top-20">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Your skill profile</CardTitle>
                <CardDescription className="text-xs">
                  {answeredCount} of {totalQuestions} answered
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {dims.map((d) => (
                  <div key={d.dimension} className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span>{d.title}</span>
                      <span className="tabular-nums text-muted-foreground">
                        {d.score === null ? "not answered" : `${d.score}/100`}
                        {d.score !== null && d.answered < d.total && ` (${d.answered}/${d.total})`}
                      </span>
                    </div>
                    <Progress value={d.score ?? 0} />
                  </div>
                ))}
                <Button className="w-full" onClick={() => setStep("explore")}>
                  See matching careers →
                </Button>
              </CardContent>
            </Card>
          </aside>
        </section>
      )}

      {step === "explore" && (
        <section className="space-y-4">
          {matches.length === 0 ? (
            <Card>
              <CardContent className="space-y-3 py-10 text-center">
                <p className="text-sm text-muted-foreground">
                  Add a few interests or answer the self-assessment and your matches will appear
                  here. You can still browse every career area below.
                </p>
                <Button size="sm" onClick={() => setStep("profile")}>
                  Build my profile
                </Button>
              </CardContent>
            </Card>
          ) : (
            <p className="text-sm text-muted-foreground">
              Ranked by how many of <em>your own</em> choices match each area. Open a card to see
              the exact reasons. This is a starting point for exploring, not a verdict.
            </p>
          )}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {[
              ...matches,
              ...CAREER_DOMAINS.filter((d) => !matches.some((m) => m.domain.id === d.id)).map(
                (domain) => ({ domain, points: 0, reasons: [] })
              ),
            ].map(({ domain, points, reasons }, idx) => {
              const best = matches[0]?.points || 1;
              const open = openDomain === domain.id;
              const prog = roadmapProgress(domain, state.progress[domain.id]);
              return (
                <Card
                  key={domain.id}
                  className={cn(state.selectedDomain === domain.id && "border-primary/60")}
                >
                  <CardHeader className="pb-2">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <CardTitle className="text-base">{domain.name}</CardTitle>
                        <CardDescription className="mt-1 text-xs">{domain.summary}</CardDescription>
                      </div>
                      {points > 0 && idx < 3 && (
                        <Badge variant="outline" className="shrink-0 border-primary/40 text-primary">
                          Top match
                        </Badge>
                      )}
                    </div>
                    {points > 0 && (
                      <div className="mt-2 space-y-1">
                        <div className="flex justify-between text-xs text-muted-foreground">
                          <span>Alignment with your inputs</span>
                          <span className="tabular-nums">{points} pts</span>
                        </div>
                        <Progress value={(points / best) * 100} />
                      </div>
                    )}
                  </CardHeader>
                  <CardContent className="space-y-3">
                    {open && (
                      <div className="space-y-4 text-sm">
                        <div>
                          <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                            Why it may suit you
                          </h3>
                          {reasons.length === 0 ? (
                            <p className="text-xs text-muted-foreground">
                              None of your current choices match this area yet.
                            </p>
                          ) : (
                            <ul className="space-y-0.5 text-xs">
                              {reasons.map((r) => (
                                <li key={r.source + r.label} className="flex justify-between gap-2">
                                  <span>
                                    <span className="text-muted-foreground">{r.source}:</span> {r.label}
                                  </span>
                                  <span className="tabular-nums text-muted-foreground">+{r.points}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                        <DetailList title="Relevant skills" items={domain.skills} />
                        <DetailList title="Typical qualifications" items={domain.qualifications} />
                        <DetailList title="Learning resources" items={domain.resources} />
                        <DetailList title="Project ideas" items={domain.projects} />
                        <DetailList title="Possible career pathways" items={domain.pathways} />
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setOpenDomain(open ? null : domain.id)}
                        aria-expanded={open}
                      >
                        {open ? "Hide details" : "Details & reasons"}
                      </Button>
                      <Button size="sm" onClick={() => selectDomain(domain.id)}>
                        {state.selectedDomain === domain.id ? "Open my roadmap" : "Make this my roadmap"}
                      </Button>
                      {prog.completed > 0 && (
                        <span className="text-xs text-muted-foreground">
                          {prog.completed}/{prog.total} steps done
                        </span>
                      )}
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>

          <HowItWorks />
        </section>
      )}

      {step === "roadmap" && (
        <section className="space-y-4">
          {!roadmapDomain ? (
            <Card>
              <CardContent className="space-y-3 py-10 text-center">
                <p className="text-sm text-muted-foreground">
                  Pick a career area to get a step-by-step development roadmap.
                </p>
                <Button size="sm" onClick={() => setStep("explore")}>
                  Explore careers
                </Button>
              </CardContent>
            </Card>
          ) : (
            <Roadmap
              domainId={roadmapDomain.id}
              done={state.progress[roadmapDomain.id] ?? []}
              onToggle={(itemId) => toggleItem(roadmapDomain.id, itemId)}
              onChange={() => setStep("explore")}
            />
          )}
        </section>
      )}
    </main>
  );
}

function DetailList({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        {title}
      </h3>
      <ul className="list-disc space-y-0.5 pl-4 text-xs">
        {items.map((i) => (
          <li key={i}>{i}</li>
        ))}
      </ul>
    </div>
  );
}

function Roadmap({
  domainId,
  done,
  onToggle,
  onChange,
}: {
  domainId: string;
  done: string[];
  onToggle: (itemId: string) => void;
  onChange: () => void;
}) {
  const domain = CAREER_DOMAINS.find((d) => d.id === domainId)!;
  const prog = roadmapProgress(domain, done);
  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <CardDescription className="text-xs uppercase tracking-wide">My roadmap</CardDescription>
              <CardTitle className="text-xl">{domain.name}</CardTitle>
            </div>
            <Button size="sm" variant="outline" onClick={onChange}>
              Change career area
            </Button>
          </div>
          <div className="mt-3 space-y-1">
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>Progress</span>
              <span className="tabular-nums">
                {prog.completed}/{prog.total} steps · {prog.pct}%
              </span>
            </div>
            <Progress value={prog.pct} />
          </div>
        </CardHeader>
      </Card>

      <ol className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        {domain.roadmap.map((stage, i) => {
          const stageDone = stage.items.every((it) => done.includes(it.id));
          return (
            <li key={stage.title}>
              <Card className={cn("h-full", stageDone && "border-emerald-500/40")}>
                <CardHeader className="pb-2">
                  <CardDescription className="text-xs">Milestone {i + 1}</CardDescription>
                  <CardTitle className="flex items-center gap-2 text-sm">
                    {stage.title}
                    {stageDone && <IconCheck className="h-4 w-4 text-emerald-400" aria-label="complete" />}
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  {stage.items.map((it) => {
                    const checked = done.includes(it.id);
                    return (
                      <label
                        key={it.id}
                        className="flex cursor-pointer items-start gap-2 rounded-md p-1.5 text-sm hover:bg-muted/40"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => onToggle(it.id)}
                          className="mt-1 accent-[var(--color-primary)]"
                        />
                        <span className={cn("flex-1", checked && "text-muted-foreground line-through")}>
                          {it.text}
                          <Badge variant="outline" className={cn("ml-1.5 text-[10px] capitalize", KIND_STYLE[it.kind])}>
                            {it.kind}
                          </Badge>
                        </span>
                      </label>
                    );
                  })}
                </CardContent>
              </Card>
            </li>
          );
        })}
      </ol>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Card>
          <CardContent className="space-y-3 pt-6">
            <DetailList title="Learning resources" items={domain.resources} />
            <p className="text-xs text-muted-foreground">
              Course names and availability change; check the provider&apos;s website.
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <DetailList title="Typical qualifications" items={domain.qualifications} />
          </CardContent>
        </Card>
      </div>
    </>
  );
}

function HowItWorks() {
  return (
    <Card className="bg-muted/20">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">How matches are calculated</CardTitle>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-4 text-xs text-muted-foreground md:grid-cols-2">
        <ul className="list-disc space-y-1 pl-4">
          <li>Each choice that matches a career area adds points: interest +3, subject +2, activity +2, strength / skill / academic preference +1.</li>
          <li>Each related self-assessment skill adds up to +{ASSESSMENT_WEIGHT} (your score ÷ 100 × {ASSESSMENT_WEIGHT}).</li>
          <li>Your written aspirations are shown back to you but never scored.</li>
        </ul>
        <div className="space-y-2">
          <p>
            <strong className="text-foreground">EEG data is not used.</strong> Focus trends and
            brainwave activity from NeuroBand sessions describe a moment in time and cannot measure
            intelligence, personality or career aptitude, so they play no part in these suggestions.
            You can view your sessions separately in{" "}
            <Link href="/student" className="text-primary hover:underline">
              Student Insights
            </Link>
            .
          </p>
          <p>
            <strong className="text-foreground">Privacy:</strong> your profile, answers and progress
            are stored only in this browser and are never sent to the NeuroBand server.
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
