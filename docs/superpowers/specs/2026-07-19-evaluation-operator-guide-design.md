# Evaluation Operator Guide Design

## Purpose

Create one practical guide for evaluators who need to run, score, finalize, and retain an LLM evaluation without reading implementation plans or source code.

The guide complements rather than replaces `README.md` and `docs/SETUP.md`:

- `README.md` remains the short project entry point.
- `docs/SETUP.md` remains the configuration reference.
- `docs/evaluation-guide.html` becomes the step-by-step operating procedure.

## Audience and Scope

The guide is for evaluation operators, compliance reviewers, and release owners. It does not explain how to modify the suite, runner internals, or application code.

It is a standalone HTML document that opens directly in a browser and is also linkable from the repository. Styling and visual elements are self-contained: no CDN, build step, JavaScript framework, external images, or network access is required.

## Visual Design

Use visual aids only where they reduce procedural ambiguity:

- A four-stage flow diagram: prepare, run, score, retain.
- Browser, CLI, scheduled, and offline/manual path cards.
- A verdict/provenance reference table with status chips.
- A post-run audit checklist styled as a printable checklist.
- Warning and troubleshooting callouts for data routing, target/judge independence, and incomplete results.

The document must remain readable when printed or viewed without color. It uses semantic headings, regular HTML tables/lists, sufficient contrast, and text labels alongside any color-based status indicator.

It covers four supported operating paths:

1. Browser-assisted evaluation through the local server and scoring matrix.
2. CLI evaluation for a selected target profile.
3. Scheduled evaluation through the GitHub Actions workflow.
4. Offline/manual scoring through the HTML tool when automation is unavailable.

## Document Structure

1. **Before you begin** — operator responsibilities, target/judge independence, required access, and the data-routing warning.
2. **One-time preparation** — configure a target profile in `config/targets.json`, provide its server-side key, configure the judge, and verify the available profiles.
3. **Recommended browser workflow** — start the server, select an available target, run automated tests, review live results, score the manual-only PROV tests, finalize, and locate reports.
4. **CLI workflow** — select target/dimension/test, use the dry-run mode, understand resume behavior, and locate reports.
5. **Scheduled workflow** — workflow dispatch/schedule behavior, repository secrets and variables, fixed target selection, and report commit location.
6. **Interpret results** — verdict meanings, repeat-run evidence, judge errors, provenance, overrides, costs, and the overall report decision.
7. **Troubleshooting** — unavailable profiles, missing credentials, judge failures, API/rate-limit interruptions, result reset behavior, and report finalization validation.
8. **Post-run audit checklist** — required report artifacts and sign-off evidence.

## Required Accuracy Rules

- Describe only supported user-facing behavior implemented in the repository.
- State that target profiles are server-defined and browser users cannot enter endpoints or credentials.
- State that selecting another target clears retained browser evidence and cost so results cannot cross targets.
- State that `JUDGE_ERROR` is not a scored verdict and makes an evaluation incomplete until resolved or handled through the documented human process.
- State that the manual-only PROV tests remain required for a complete browser evaluation.
- Explain that automated results may be manually overridden only with retained provenance/rationale.
- Never include real credentials, secret values, or provider pricing that is not configured locally.
- Link to `README.md` for quick start and `docs/SETUP.md` for the full configuration schema.

## Success Criteria

A new evaluator can clone the repository, open the HTML guide, follow it to configure an authorized target and independent judge, complete a browser or CLI evaluation, score required manual tests, generate a provenance-tagged report, and understand how to preserve it as audit evidence.
