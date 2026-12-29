# BlastoSpec enforcement

BlastoSpec files use the `.blastospec` extension by default. The checks also read older `.json` spec files.

`python3 scripts/blastospec_coverage.py` runs these checks:

1. `coverage_check`: scans API routes, CLI commands and screens in the code and reports any that the repo's BlastoSpec does not list. In `.blasto` files it ignores comments and `test(...)` assertions and reads the route tables, including paths built from a list of names.
2. `require_spec`: reports a repo with no BlastoSpec file, or a CLAUDE.md or AGENTS.md that does not point at it.
3. `cross_repo`: reports an endpoint this repo's BlastoSpec consumes when the service that serves it does not list that endpoint. It needs sibling checkouts: pass `--repos DIR` or set `BLASTOSPEC_REPOS_DIR`.
4. `scheduled_review`: the same drift scan, used by the daily Core spec review (`scripts/blastospec_review.py`). When it is not off and drift is found, the review opens a pull request with `docs/blastospec-drift.md`. It never merges.
5. `pr_reminder`: reports a missing pull request template, or one that does not ask whether the BlastoSpec was updated.

Each check is `off`, `warn` or `required`. A `warn` check prints its findings and passes. A `required` check fails when it finds a gap. A check missing from the settings file defaults to `warn`.

This repository requires `coverage_check` and `require_spec`, so a pull request that adds a route must also list it in `spec/service.blastospec`. The other checks are set to `warn`.

`spec/service.blastospec` is a version 5 service spec. The same workflow checks its shape with `node scripts/contracts.mjs check spec/service.blastospec`. That file is an unchanged copy of `spec/contracts.mjs` in blastoinc/blasto. Add 1 to `revision` whenever the spec changes. Write a rule as an entry in `invariants`, and list each route once under `provides`.

The scan does not see record actions that the code matches one path segment at a time, such as `/api/worksheets/:id/export` or `/api/trust/audit/:id/undo`. It also compares paths, not methods. Check both by hand when you change them.

`python3 scripts/test_blastospec_coverage.py` tests the scanner. The BlastoSpec coverage workflow runs it before the check.

## Settings

The repository setting is `blastospec.enforcement.json` in the repo root. It is committed, so it works the same on GitHub, Bitbucket and Origin.

```json
{
  "coverage_check": "required",
  "require_spec": "required",
  "cross_repo": "warn",
  "scheduled_review": "warn",
  "pr_reminder": "warn"
}
```

A repository variable with the same name in capitals overrides the file, so leave `BLASTOSPEC_COVERAGE_CHECK` and `BLASTOSPEC_REQUIRE_SPEC` unset or set to `required`:

- GitHub: Settings, Secrets and variables, Actions, Variables. The workflow passes each variable to the check.
- Bitbucket: Repository settings, Pipelines, Repository variables. Pipelines exposes them as environment variables.
- Origin: if the repository has no variables, change the committed file.

Variable names: `BLASTOSPEC_COVERAGE_CHECK`, `BLASTOSPEC_REQUIRE_SPEC`, `BLASTOSPEC_CROSS_REPO`, `BLASTOSPEC_SCHEDULED_REVIEW`, `BLASTOSPEC_PR_REMINDER`.
