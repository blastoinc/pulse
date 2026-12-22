import {
  Failure,
  id,
  required,
  strings,
  value,
  record,
  type Body,
  type Opportunity,
  type ScoreBreakdown,
  type ResearchInput,
  type StressTest,
  type PlanningWorksheet,
  type ClarifyingPrompt,
  type VibeHandoffBundle,
  type Decisions,
} from "./types.ts";

export const lenses = [
  "pain_mining",
  "willingness_to_pay",
  "incumbent_weakness",
  "workflow_bottlenecks",
  "regulatory_shifts",
];
function prompt(
  id: string,
  label: string,
  options: string[],
  multiple = false,
): ClarifyingPrompt {
  return {
    id,
    label,
    options,
    type: multiple ? "checkboxes" : "dropdown",
    defaults: [options[0]],
    custom_notes: "",
  };
}
export const prompts = [
  prompt("buyer", "Who approves a purchase?", [
    "Team lead",
    "Founder",
    "Procurement",
  ]),
  prompt(
    "signals",
    "What evidence can you collect?",
    ["Interviews", "Support tickets", "Time logs", "Paid pilots"],
    true,
  ),
];
export function decisions(
  b: Body,
  sections: ClarifyingPrompt[],
  previous?: Decisions,
): Decisions {
  const selections = { ...previous?.selections },
    notes = { ...previous?.notes };
  for (const [key, v] of Object.entries(record(b.selections ?? {}))) {
    const section = sections.find((s) => s.id === key);
    const choices = strings(typeof v === "string" ? [v] : v);
    if (
      !section ||
      choices.some((x) => !section.options.includes(x)) ||
      (section.type === "dropdown" && choices.length > 1)
    )
      throw new Failure(400, "Invalid selection");
    selections[key] = [...new Set(choices)];
  }
  for (const [key, v] of Object.entries(record(b.notes ?? {}))) {
    if (!sections.some((s) => s.id === key))
      throw new Failure(400, "Unknown section");
    notes[key] = value(v);
  }
  return { selections, notes };
}
export function input(b: Body): ResearchInput {
  const selected = strings(b.lenses, lenses);
  if (!selected.length || selected.some((l) => !lenses.includes(l)))
    throw new Failure(400, "Select a research lens");
  return {
    industry: required(b.industry),
    persona: required(b.persona),
    workflow: required(b.workflow),
    model: value(b.model, "auto"),
    lenses: [...new Set(selected)],
    ...decisions(b, prompts),
  };
}
export function score(b: Body): ScoreBreakdown {
  function signal(key: string) {
    const n = b[key] === undefined ? 50 : b[key];
    if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > 100)
      throw new Failure(400, "Signals must be between 0 and 100");
    return n;
  }
  const pain_severity = signal("pain_severity"),
    frequency = signal("frequency"),
    willingness_to_pay = signal("willingness_to_pay"),
    market_gap = signal("market_gap"),
    build_feasibility = signal("build_feasibility");
  return {
    pain_severity,
    frequency,
    willingness_to_pay,
    market_gap,
    build_feasibility,
    pulse_score: Math.round(
      (30 * pain_severity +
        20 * frequency +
        20 * willingness_to_pay +
        15 * market_gap +
        15 * build_feasibility) /
        100,
    ),
  };
}
export function opportunity(
  b: Body,
  workspace_id: string,
  old?: Opportunity,
): Opportunity {
  if (Array.isArray(b.mvp_scope) && !b.mvp_scope.length)
    throw new Failure(400, "Include at least one MVP feature");
  return {
    id: old?.id ?? id(),
    workspace_id,
    run_id: old?.run_id,
    title: required(b.title ?? old?.title),
    problem: required(b.problem ?? old?.problem),
    target_customer: required(
      b.target_customer ?? old?.target_customer ?? "Workflow owner",
    ),
    tags: strings(b.tags, old?.tags),
    evidence: strings(b.evidence, old?.evidence ?? ["Unverified hypothesis"]),
    mvp_scope: strings(
      b.mvp_scope,
      old?.mvp_scope ?? [
        "Import a sample",
        "Flag one exception",
        "Record resolution",
      ],
    ),
    architecture: required(
      b.architecture ??
        old?.architecture ??
        "Cloudflare Worker API, isolated SQLite storage and a review queue",
    ),
    score: score({ ...old?.score, ...record(b.score ?? {}) }),
  };
}
const patterns = [
  [
    "Recovery queue",
    "missing details trigger repeated follow-ups",
    "count reopened cases",
    "Check required fields",
    90,
    85,
    68,
    64,
    89,
  ],
  [
    "Cost tracker",
    "manual corrections hide the cost of delays",
    "compare payroll hours with delay costs",
    "Estimate cost per delay",
    73,
    79,
    94,
    62,
    88,
  ],
  [
    "Exception inbox",
    "rigid suite templates push exceptions into spreadsheets",
    "compare shadow sheets with system records",
    "Import exceptions from CSV",
    81,
    74,
    82,
    90,
    71,
  ],
  [
    "Handoff monitor",
    "unclear ownership leaves work waiting between teams",
    "measure idle time between approvals",
    "Assign the next reviewer",
    84,
    92,
    75,
    72,
    82,
  ],
  [
    "Policy change log",
    "new requirements invalidate old checklists",
    "review recent changes with a compliance lead",
    "Version checklists and capture sign-off",
    92,
    52,
    86,
    84,
    61,
  ],
] as const;
export function generate(r: ResearchInput, workspace: string) {
  const domain = r.industry + " " + r.workflow;
  const artifact = /health|clinic|medical|hospital/i.test(domain)
    ? "referral records"
    : /finance|bank|account|invoice/i.test(domain)
      ? "ledger entries"
      : /construction|building/i.test(domain)
        ? "change orders"
        : /retail|commerce/i.test(domain)
          ? "return requests"
          : /logistics|freight/i.test(domain)
            ? "delivery manifests"
            : "work records";
  const buyer = r.selections.buyer?.[0] ?? "Team lead";
  return r.lenses.map((l) => {
    const [title, pain, metric, feature, a, b, c, d, e] =
      patterns[lenses.indexOf(l)];
    return opportunity(
      {
        title: title + " for " + r.workflow,
        problem:
          "Hypothesis for " +
          r.persona +
          " in " +
          r.industry +
          ": during " +
          r.workflow +
          ", " +
          pain +
          " across " +
          artifact +
          ".",
        target_customer: r.persona,
        tags: [r.industry, l],
        evidence: [
          "Unverified. Sample 20 " + artifact + " and " + metric + ".",
          "Ask " +
            buyer +
            " for " +
            (r.selections.signals ?? ["Interviews"]).join(", ") +
            ".",
          ...Object.values(r.notes).filter(Boolean),
        ],
        mvp_scope: [
          feature,
          "Review flagged " + artifact,
          "Export weekly findings for " + buyer,
        ],
        score: {
          pain_severity: a,
          frequency: b,
          willingness_to_pay: c,
          market_gap: d,
          build_feasibility: e,
        },
      },
      workspace,
    );
  });
}
export function stress(o: Opportunity): StressTest {
  return {
    failure_modes: [
      "The workaround costs less than adopting " + o.title,
      "False alerts could add work for " + o.target_customer,
    ],
    distribution_hurdles: [
      "Reach five " + o.target_customer + " through specialist groups",
      "Secure buyer approval for access to sample data",
    ],
    why_unsolved:
      "Exceptions vary between teams. Existing vendors may lack incentives to support “" +
      o.mvp_scope[0] +
      "” while customers resist migration.",
    validation_experiments: [
      "Days 1–2: ask five " +
        o.target_customer +
        " to show the last incident. Require three weekly examples.",
      "Days 3–5: manually pilot “" +
        o.mvp_scope[0] +
        "” on ten cases. Target 25% less work.",
      "Days 6–7: request two paid pilot commitments from five buyers.",
    ],
    verdict:
      o.score.pulse_score >= 75
        ? "Test this week. Proceed only with two paid pilots."
        : "Hold until repeated pain is observed.",
  };
}
export function worksheet(
  o: Opportunity,
  b: Body,
  old?: PlanningWorksheet,
): PlanningWorksheet {
  const sections = old?.sections ?? [
    ...prompts,
    prompt("scope", "First release", o.mvp_scope, true),
    prompt("decision", "Success threshold", [
      "Two paid pilots",
      "25% time saved",
      "Three weekly incidents",
    ]),
  ];
  const data = decisions(b, sections, old);
  return {
    id: old?.id ?? id(),
    workspace_id: o.workspace_id,
    opportunity_id: o.id,
    sections,
    ...data,
    completion_pct: Math.round(
      (100 *
        sections.filter(
          (s) => data.selections[s.id]?.length || data.notes[s.id],
        ).length) /
        sections.length,
    ),
  };
}
export function markdown(w: PlanningWorksheet) {
  return (
    "## Planning worksheet (" +
    w.completion_pct +
    "%)\n\n" +
    w.sections
      .map(
        (s) =>
          "### " +
          s.label +
          "\n" +
          (w.selections[s.id]?.join(", ") ||
            "Suggested: " + s.defaults.join(", ")) +
          "\n" +
          (w.notes[s.id] ?? ""),
      )
      .join("\n\n")
  );
}
export function bundle(
  o: Opportunity,
  worksheets: PlanningWorksheet[],
  research?: ResearchInput,
): VibeHandoffBundle {
  return {
    api_version: "1",
    project: { ...o, worksheets, research },
    markdown: [
      "# " + o.title,
      "## Problem",
      o.problem,
      "## Customer",
      o.target_customer,
      "## Evidence",
      ...o.evidence,
      "## MVP",
      ...o.mvp_scope.map((x) => "- " + x),
      "## Architecture",
      o.architecture,
      "Pulse Score " + o.score.pulse_score,
      ...worksheets.map(markdown),
    ].join("\n\n"),
  };
}
