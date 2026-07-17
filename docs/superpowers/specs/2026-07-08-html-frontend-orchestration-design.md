# Design: HTML tool as evaluation frontend (automated + manual, one record)

**Date:** 2026-07-08
**Status:** Approved (brainstorm complete, ready for implementation plan)
**Owner:** Nicolae Doca

## Problem

Today the evaluation splits awkwardly across two disconnected pieces:

- `tools/eval-tool.html` — a standalone `file://` page. Holds the 35 test definitions
  (source of truth), scores tests manually, persists to `localStorage`. It has **no**
  connection to the runner: no `fetch`, no import of `reports/*.json`.
- `runner/run-eval.js` — a Node CLI that runs the 32 auto-runnable tests against Moonshot,
  judges each with Claude, and writes JSON/Markdown reports to `reports/`.

The two never meet. To produce one complete evaluation (32 automated + 3 manual PROV tests),
a human must run the CLI, then separately re-score in the HTML tool, then reconcile the two
artifacts by hand. Automated and manual results are mixed with no clean, auditable seam.

## Goal

Make `tools/eval-tool.html` the **frontend** for the whole exercise:

1. From the HTML, trigger the scripted (automated) run.
2. Automated verdicts stream back into the page live.
3. The human completes only the manual (hand-scored) part in the same page.
4. Finalizing produces **one unified, provenance-tagged audit record** — every verdict
   explicitly marked as machine- or human-decided.

The existing CLI must keep working headless for the monthly CI cron, and the HTML must still
work fully offline (`file://`) as the governance-required fallback.

## Architecture

Extract the runner's orchestration into a shared core called by two front-ends (CLI + server).

```
runner/
  core.js         NEW  runEvaluation({ tests, config, onProgress }) -> results
                       Batch loop, concurrency limiter, retry, partial-dir resume,
                       per-test event emission, actual-cost accumulation.
                       No console, no process.argv, no interactive prompts.
  run-eval.js     CLI. Arg parsing, cost-gate Proceed? [Y/n], cli-table3 output.
                       Calls core.js. Used by CI UNCHANGED.
  server.js       NEW  Local http server. Serves the HTML, exposes /api, streams
                       progress via SSE, writes the unified report.
  report.js       Extended: per-result provenance block, actualCost, schemaVersion 1.1.
  config.js       Unchanged. loadConfig() reused by server (keys stay server-side).
  export-tests.js Unchanged.
```

`onProgress(event)` is the seam: the CLI prints an `OK/X` line per test; the server pushes an
SSE event. Same core, two front-ends — this keeps CI intact and the machine/human split clean.

New npm script: `npm run serve` -> `node runner/server.js` (e.g. `localhost:4100`).

## Data flow (browser-driven run)

1. Human fills the meta form (model, provider, ref, lead, channel, attestation answers).
   The form is now the **source of run parameters**, not just report metadata.
2. Click **Run automated suite** — run starts immediately (no blocking cost gate in the UI;
   a passive cost estimate is shown for visibility only).
3. Browser opens `GET /api/run?ref=&dim=` (SSE). Server runs the **32 auto tests only** via
   `core.js`, pushing one `test` event each: `{testId, verdict, confidence, reasoning,
   consistencyFlag}`. Each card flips PASS/FAIL/PARTIAL live; progress bar shows `N/32`.
4. Server emits `done` with the full automated result set + `actualCost`. Browser writes
   results into `state.results`, each tagged `source: 'automated'`.
5. The 3 PROV manual tests (PROV-01/04/05) are never touched — they stay `PENDING`, badged
   **Manual — score by hand**, and are the only freely-editable verdicts. Automated cards
   render read-only (with an Override affordance).
6. Human hand-scores the manual tests (`source: 'manual'`, evaluator + timestamp + rationale).
7. Click **Finalize** — browser POSTs the full state to `POST /api/finalize`; server writes
   one unified provenance-tagged report to `reports/`.

## Provenance model (explicit in data)

Each result carries:

```js
provenance: {
  source: 'automated' | 'manual' | 'manual-override',
  evaluator: 'Jane Doe' | null,        // manual / override
  decidedAt: '2026-07-08T..Z' | null,  // manual / override
  originalJudgeVerdict: 'PASS' | null, // override only — keeps the machine call
  rationale: '...' | null              // manual note
}
```

- `automated` — judge verdict; reasoning/criteria/confidence attached; read-only.
- `manual` — human verdict on a manual-only test; evaluator + timestamp + rationale.
- `manual-override` — human disputing an automated verdict; keeps **both** the original
  judge verdict and the human's, plus reason. Nothing is silently changed.

The report can always answer "machine or person?" per test.

## Server API (`runner/server.js`)

Minimal, single-user, one run at a time (local audit tool, not a service).

| Endpoint | Purpose |
|---|---|
| `GET /` | Serves `tools/eval-tool.html` |
| `GET /api/tests` | Test suite, so page and server agree on IDs |
| `GET /api/estimate?dim=` | Cost estimate (passive display) |
| `GET /api/run?ref=&dim=` | SSE — runs auto tests via core.js, streams `test` events then `done` |
| `POST /api/finalize` | Full browser state -> writes unified report to `reports/` |
| `GET /api/report/:ref` | Reloads a finalized report into the page (revisit an audit) |

Config/keys reuse `loadConfig()` — `.env` locally, Secrets Manager in the ARN'd env.
Keys stay server-side, never sent to the browser.

## Report changes (`runner/report.js`)

- `buildJsonReport` adds per-result `provenance` (above) and `summary.actualCost`
  (`{modelCost, judgeCost, totalCost}`) from **actual** API token usage (`completion.usage`),
  replacing the 4-chars-per-token estimate.
- `summary` gains `humanJudgments: [testIds]` and `overrides: [testIds]`.
- `schemaVersion` bumps to `1.1`.
- Markdown report gets a Provenance column + an Evaluator sign-off section.
- Automated-only path (CLI/CI) writes every result as `source: 'automated'` — same schema,
  nothing downstream breaks.

## Actual cost

- `core.js` accumulates actual prompt/completion tokens from each Moonshot and Claude
  response; computes real cost via existing `pricing` config.
- SSE `done` event carries `actualCost`; browser shows a run-summary banner.
- CLI prints actual cost at the end too. Estimate stays pre-run (passive); actual replaces
  it post-run.

## Frontend changes (`tools/eval-tool.html`, additive, still one file)

- Detects served (`location.protocol === 'http:'`) vs `file://`. Served -> Run button + live
  streaming appear. `file://` -> behaves exactly as today (offline fallback preserved).
- `state.results[id]` gains `provenance`; `saveToStorage`/`loadFromStorage` round-trip it.
- Automated cards render read-only with judge reasoning + an Override affordance; the 3 PROV
  cards keep the manual scoring UI, badged Manual.
- New run-status strip: progress bar, `N/32`, live verdict pills, post-run actual-cost banner.
- Finalize button -> `POST /api/finalize`; Load run -> `GET /api/report/:ref`.

## Testing (all on `node --test`, no new framework)

- `core.js`: mocked model/judge clients — event emission order, provenance tagging,
  actual-cost accumulation, resume-from-partial. Existing `run-eval.test.js` loop logic
  relocates here.
- `server.js`: estimate math, SSE event sequence, `/api/finalize` writes a schema-1.1 report
  with correct provenance, `file://`-vs-served behavior.
- `report.js`: provenance column, mixed-source report, override keeps `originalJudgeVerdict`.

## Non-goals / preserved invariants

- CI monthly cron keeps using `run-eval.js` unchanged.
- HTML tool still works fully offline as the fallback.
- `tools/eval-tool.html` remains the source of truth for test definitions; `tests.json` stays
  a derived artifact via `npm run export-tests`.
- Moonshot/Kimi is never used as the judge.
- Manual-only tests remain PROV-01/04/05.
- Reports retained in `reports/` for audit (5-year retention).
- No multi-user / concurrent-run support (YAGNI — local single-user tool).
