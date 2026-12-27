import {
  ask, constant, copy, list, mapOf, maybe, nullable, num, object, oneOf, pack, str,
} from "./blasto-runtime.ts";
import { feedSource } from "./feeds.ts";
import { render } from "./i18n/catalog.ts";
import type { Language } from "./i18n/languages.ts";
import {
  id,
  type Body,
  type Opportunity,
  type ScoreBreakdown,
  type ResearchInput,
  type ResearchRun,
  type StressTest,
  type PlanningWorksheet,
  type PublicCitation,
  type FeedNote,
  type VibeHandoffBundle,
} from "./types.ts";

export const section = object({
  id: str, label: str, type: oneOf("dropdown", "checkboxes"), options: list(str), defaults: list(str), custom_notes: str,
});
const decisions = { selections: mapOf(list(str)), notes: mapOf(str) };
export const researchFields = { industry: str, persona: str, workflow: str, lenses: list(str), model: str, ...decisions };
const points = object({
  pain_severity: num, frequency: num, willingness_to_pay: num, market_gap: num, build_feasibility: num, pulse_score: num,
});
export const citation = object({
  source: feedSource,
  title: str, snippet: str, author: str, timestamp: str, url: str, score: nullable(num),
});
const project = object({
  id: str, workspace_id: str, run_id: maybe(str), title: str,
  kind: maybe(oneOf("feature", "system")), solution: maybe(str), problem: str, target_customer: str, tags: list(str),
  evidence: list(str), mvp_scope: list(str), architecture: str, score: points, citations: maybe(list(citation)),
});
const vars = mapOf(copy);

const researchShape = object(researchFields);
export function input(b: Body): ResearchInput {
  return ask("research.input", b, researchShape);
}
export function recorded(b: Body): ResearchInput {
  return ask("research.recorded", b, researchShape);
}
export function score(b: Body): ScoreBreakdown {
  return ask("research.score", { score: b }, points);
}
export function opportunity(
  b: Body,
  workspace_id: string,
  old?: Opportunity,
  lang: Language = "en",
): Opportunity {
  const { target_customer, architecture, evidence, mvp_scope } = constant("research.defaults", object({
    target_customer: copy, architecture: copy, evidence: list(copy), mvp_scope: list(copy),
  }));
  const defaults = {
    target_customer: render(lang, target_customer), architecture: render(lang, architecture),
    evidence: evidence.map(item => render(lang, item)), mvp_scope: mvp_scope.map(item => render(lang, item)),
  };
  return ask("research.project", {
    b: pack(b), old: pack(old), defaults: pack(defaults), id: id(), workspace_id,
  }, project);
}
export function generate(
  r: ResearchInput,
  workspace: string,
  lang: Language = "en",
  citations: PublicCitation[] = [],
) {
  const ideas = ask("research.drafts", {
    r: pack(r), domain: (r.industry + " " + r.workflow).toLowerCase(), citations,
  }, list(object({
    vars,
    body: object({
      title: copy, kind: oneOf("feature", "system"), solution: copy, problem: copy, target_customer: str, tags: list(str), evidence: list(copy), mvp_scope: list(copy),
      score: mapOf(num), citations: list(citation),
    }),
  })));
  return ideas.map(({ vars, body }) => {
    const labels = Object.entries(vars).map(([name, item]) => [name, render(lang, item)]);
    const all = Object.fromEntries(labels);
    return opportunity({
      ...body, title: render(lang, body.title), solution: render(lang, body.solution), problem: render(lang, body.problem),
      evidence: body.evidence.map(item => render(lang, item, all)),
      mvp_scope: body.mvp_scope.map(item => render(lang, item)),
      citations: body.citations,
    }, workspace, undefined, lang);
  });
}
export function stress(o: Opportunity, lang: Language = "en"): StressTest {
  const found = ask("research.stress", o, object({
    vars,
    body: object({
      failure_modes: list(copy), distribution_hurdles: list(copy), why_unsolved: copy, validation_experiments: list(copy),
      verdict: copy, citations: list(citation),
    }),
  }));
  const all = found.vars as Record<string, string>;
  const t = (item: Parameters<typeof render>[1]) => render(lang, item, all);
  const { failure_modes, distribution_hurdles, why_unsolved, validation_experiments, verdict } = found.body;
  return {
    failure_modes: failure_modes.map(t),
    distribution_hurdles: distribution_hurdles.map(t),
    why_unsolved: t(why_unsolved),
    validation_experiments: validation_experiments.map(t),
    verdict: t(verdict),
    citations: found.body.citations,
  };
}
export function worksheet(
  o: Opportunity,
  b: Body,
  old?: PlanningWorksheet,
): PlanningWorksheet {
  const { id: key, workspace_id, mvp_scope } = o;
  return ask("research.worksheet", {
    o: pack({ id: key, workspace_id, mvp_scope }), b: pack(b), old: pack(old), id: id(),
  }, object({
    id: str, workspace_id: str, opportunity_id: str, sections: list(section), completion_pct: num, ...decisions,
  }));
}
export function markdown(w: PlanningWorksheet, lang: Language = "en") {
  return render(lang, ask("research.markdown", w, copy));
}
export function bundle(
  o: Opportunity,
  worksheets: PlanningWorksheet[],
  research?: ResearchInput,
  lang: Language = "en",
  context = "",
): VibeHandoffBundle {
  return {
    api_version: "1",
    project: { ...o, worksheets, research },
    markdown: [
      render(lang, ask("research.brief", o, copy)),
      ...worksheets.map((w) => markdown(w, lang)),
      ...(context ? [context] : []),
    ].join("\n\n"),
  };
}
export function researchRun(
  data: ResearchInput, workspace_id: string, source: "offline" | "core", opportunity_ids: string[],
  citations: PublicCitation[] = [], feed_notes: FeedNote[] = [],
): ResearchRun {
  return ask("research.run", {
    data: pack(data), id: id(), workspace_id, source, opportunity_ids, created_at: Date.now(),
    citations, feed_notes,
  }, object({
    id: str, workspace_id: str, created_at: num, source: oneOf("offline", "core"), opportunity_ids: list(str),
    prompts: list(section), ...researchFields,
    citations: maybe(list(citation)), feed_notes: maybe(list(object({
      source: feedSource,
      kind: oneOf("timeout", "limited", "tooLarge", "failed", "empty"), text: str,
    }))),
  }));
}
