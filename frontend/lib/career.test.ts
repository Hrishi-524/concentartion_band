// Run: node --test lib/career.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ASSESSMENT, CAREER_DOMAINS, EMPTY_PROFILE, PROFILE_FIELDS,
  matchDomains, roadmapProgress, scoreAssessment,
} from "./career.ts";

test("no input -> no recommendations, no scores", () => {
  assert.deepEqual(matchDomains(EMPTY_PROFILE, scoreAssessment({})), []);
  assert.ok(scoreAssessment({}).every((d) => d.score === null));
});

test("assessment score is (mean-1)/4*100 over answered questions", () => {
  const s = scoreAssessment({ an1: 5, an2: 3, cr1: 1 });
  assert.equal(s.find((d) => d.dimension === "analytical")!.score, 75);
  assert.equal(s.find((d) => d.dimension === "analytical")!.answered, 2);
  assert.equal(s.find((d) => d.dimension === "creativity")!.score, 0);
});

test("every point is explained and ranking follows stated choices", () => {
  const profile = { ...EMPTY_PROFILE, interests: ["electronics"], activities: ["tinkering"] };
  const [top] = matchDomains(profile, scoreAssessment({}));
  assert.equal(top.domain.id, "embedded");
  assert.equal(top.points, 5); // interest 3 + activity 2
  assert.equal(top.reasons.reduce((a, r) => a + r.points, 0), top.points);
});

test("data integrity: tags/option ids exist, roadmap ids unique", () => {
  const opts = new Set(PROFILE_FIELDS.flatMap((f) => f.options.map((o) => o.id)));
  const qids = ASSESSMENT.flatMap((d) => d.questions.map((q) => q.id));
  assert.equal(new Set(qids).size, qids.length);
  const rids: string[] = [];
  for (const d of CAREER_DOMAINS) {
    for (const ids of Object.values(d.tags)) for (const id of ids!) assert.ok(opts.has(id), `${d.id}: ${id}`);
    d.roadmap.forEach((s) => s.items.forEach((i) => rids.push(i.id)));
    assert.equal(roadmapProgress(d, [d.roadmap[0].items[0].id]).completed, 1);
  }
  assert.equal(new Set(rids).size, rids.length);
});
