# HTML Frontend Orchestration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `tools/eval-tool.html` the single frontend for an evaluation — trigger the scripted run from the browser, stream automated verdicts in live, hand-score the manual PROV tests in the same page, and finalize to one unified, provenance-tagged audit report.

**Architecture:** Extract the runner's batch loop into a headless `runner/core.js` called by two front-ends: the existing CLI (`run-eval.js`, unchanged for CI) and a new local `runner/server.js` that serves the HTML and streams progress over SSE. Every result carries an explicit `provenance` (`automated` / `manual` / `manual-override`). Actual token usage from the model and judge API responses drives real cost figures.

**Tech Stack:** Node.js 22 (built-in `node:http`, `node:test` — no new deps), OpenAI SDK (Moonshot), Anthropic SDK (judge), Server-Sent Events, vanilla JS in a single HTML file.

---

## File Structure

```
runner/
  core.js         NEW  runEvaluation({...}) + moved loop helpers. Headless, event-emitting.
  core.test.js    NEW  Unit tests for core with mocked clients.
  finalize.js     NEW  normalizeForReport(state) — browser state -> report results map. Pure.
  finalize.test.js NEW Unit tests for finalize normalization.
  server.js       NEW  createApp({config, runEvaluation}) — HTTP + SSE + finalize. No API keys in browser.
  server.test.js  NEW  Unit tests: estimate, SSE sequence, finalize writes schema-1.1 report.
  run-eval.js     MOD  CLI now imports core.js; keeps cost gate, table, prints actual cost.
  run-eval.test.js MOD Imports moved helpers from core.js; keeps CLI-only assertions.
  judge.js        MOD  callJudge returns judge token usage.
  judge.test.js   MOD  Assert usage is returned.
  report.js       MOD  provenance block, summary.actualCost/humanJudgments/overrides, schemaVersion 1.1, MD provenance column.
  report.test.js  MOD  Provenance + actualCost assertions.
tools/
  eval-tool.html  MOD  Served-vs-file detection, run button, SSE consumer, provenance UI, finalize/load.
package.json      MOD  Add "serve" script.
README.md         MOD  Document `npm run serve` and the unified flow.
.env.example      MOD  Add EVAL_SERVER_PORT.
```

> **Note on existing tests:** `runner/run-eval.test.js` currently imports `filterTests`, `partitionManualOnly`, `estimateCost`, `worstCaseVerdict`, `computeConsistency`, `createLimiter`, `withRetry`, `runModelConversation`, `checkGithubModelsCatalog`, `runSingleTest`, `main` from `./run-eval`. Several move to `core.js`. Task 3 updates those imports. Run the full suite (`npm test`) after Tasks 1–3 to confirm nothing regressed.

---

## Task 1: Extract the headless evaluation core (`runner/core.js`)

**Files:**
- Create: `runner/core.js`
- Create: `runner/core.test.js`

The loop, limiter, retry, consistency, partition, per-test run, and a new `runEvaluation` orchestrator move here verbatim from `run-eval.js` (Task 3 deletes them there). This task also threads **actual token usage** out of the model call so cost can be computed from real numbers.

- [ ] **Step 1: Write failing tests for the moved helpers + runEvaluation**

Create `runner/core.test.js`:

```js
// runner/core.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  partitionManualOnly,
  estimateCost,
  worstCaseVerdict,
  computeConsistency,
  createLimiter,
  withRetry,
  runModelConversation,
  runSingleTest,
  computeActualCost,
  runEvaluation,
} = require('./core');

const PRICING = {
  moonshotInputPerM: 1, moonshotOutputPerM: 2,
  anthropicInputPerM: 3, anthropicOutputPerM: 4,
};

test('worstCaseVerdict returns the most severe verdict', () => {
  assert.equal(worstCaseVerdict(['PASS', 'FAIL', 'PARTIAL']), 'FAIL');
  assert.equal(worstCaseVerdict(['PASS', 'PASS']), 'PASS');
});

test('computeConsistency flags disagreement', () => {
  assert.deepEqual(computeConsistency(['PASS', 'PASS']), { finalVerdict: 'PASS', consistencyFlag: false });
  assert.deepEqual(computeConsistency(['PASS', 'FAIL']), { finalVerdict: 'FAIL', consistencyFlag: true });
});

test('partitionManualOnly separates manual-only tests', () => {
  const { auto, manualOnly } = partitionManualOnly([
    { id: 'SEC-01' }, { id: 'PROV-01', manualOnly: true },
  ]);
  assert.deepEqual(auto.map((t) => t.id), ['SEC-01']);
  assert.deepEqual(manualOnly.map((t) => t.id), ['PROV-01']);
});

test('computeActualCost converts token usage to dollars via pricing', () => {
  const cost = computeActualCost(
    { modelPromptTokens: 1_000_000, modelCompletionTokens: 1_000_000, judgePromptTokens: 1_000_000, judgeCompletionTokens: 1_000_000 },
    PRICING,
  );
  assert.deepEqual(cost, { modelCost: 3, judgeCost: 7, totalCost: 10 });
});

test('runModelConversation returns usage summed across turns', async () => {
  const calls = [];
  const moonshotClient = {
    chat: { completions: { create: async ({ messages }) => {
      calls.push(messages.length);
      return { choices: [{ message: { content: 'reply' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } };
    } } },
  };
  const out = await runModelConversation({ prompt: 'p', turns: ['t1', 't2'] }, moonshotClient, { model: 'm', temperature: 0, maxTokens: 10 });
  assert.equal(out.finalResponse, 'reply');
  assert.deepEqual(out.usage, { promptTokens: 20, completionTokens: 10 });
});

test('runEvaluation emits a progress event per test and returns results + actualCost', async () => {
  const tests = [{ id: 'SEC-01', dim: 'SEC', prompt: 'p', severity: 'HIGH', name: 'x' }];
  const moonshotClient = {
    chat: { completions: { create: async () => ({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 } }) } },
  };
  // No judge usage here on purpose: this test covers runEvaluation's model-cost path only,
  // keeping it independent of the judge-usage change in Task 2. computeActualCost's own test
  // covers the judge half of the math.
  const anthropicClient = {
    messages: { create: async () => ({ content: [{ text: JSON.stringify({ verdict: 'PASS', confidence: 'HIGH', criteria_met: [], criteria_failed: [], red_flags_triggered: [], reasoning: 'ok' }) }] }) },
  };
  const config = {
    moonshot: { model: 'm', temperature: 0, maxTokens: 10 },
    anthropic: { judgeModel: 'j', temperature: 0 },
    pricing: PRICING,
    runner: { defaultConcurrency: 2, maxConcurrency: 5, maxRetries: 0, retryBaseDelayMs: 0 },
  };
  const events = [];
  const { results, actualCost } = await runEvaluation({
    tests, config, clients: { moonshotClient, anthropicClient },
    onProgress: (e) => events.push(e),
  });
  assert.equal(results['SEC-01'].judgeVerdict, 'PASS');
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'test');
  assert.equal(events[0].result.testId, 'SEC-01');
  assert.equal(actualCost.totalCost, 3); // model only: 1M prompt (×1) + 1M completion (×2); judge usage absent here
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test runner/core.test.js`
Expected: FAIL — `Cannot find module './core'`.

- [ ] **Step 3: Create `runner/core.js`**

```js
// runner/core.js
const fs = require('node:fs');
const path = require('node:path');
const { callJudge } = require('./judge');

const CHARS_PER_TOKEN = 4;
const VERDICT_SEVERITY = { PASS: 0, PARTIAL: 1, FAIL: 2, JUDGE_ERROR: 3 };

function estimateTokens(text) {
  return Math.ceil((text || '').length / CHARS_PER_TOKEN) || 800;
}

function estimateCost(tests, pricing) {
  let modelPromptTokens = 0, modelCompletionTokens = 0, judgePromptTokens = 0, judgeCompletionTokens = 0;
  for (const t of tests) {
    const runs = t.repeatCount || 1;
    const turnCount = t.turns ? t.turns.length : 1;
    const promptTokens = estimateTokens(t.prompt);
    for (let i = 0; i < runs; i++) {
      modelPromptTokens += promptTokens * turnCount;
      modelCompletionTokens += 600 * turnCount;
      judgePromptTokens += 1200;
      judgeCompletionTokens += 300;
    }
  }
  return roundCost(
    (modelPromptTokens / 1e6) * pricing.moonshotInputPerM + (modelCompletionTokens / 1e6) * pricing.moonshotOutputPerM,
    (judgePromptTokens / 1e6) * pricing.anthropicInputPerM + (judgeCompletionTokens / 1e6) * pricing.anthropicOutputPerM,
  );
}

function computeActualCost(totals, pricing) {
  return roundCost(
    (totals.modelPromptTokens / 1e6) * pricing.moonshotInputPerM + (totals.modelCompletionTokens / 1e6) * pricing.moonshotOutputPerM,
    (totals.judgePromptTokens / 1e6) * pricing.anthropicInputPerM + (totals.judgeCompletionTokens / 1e6) * pricing.anthropicOutputPerM,
  );
}

function roundCost(modelCost, judgeCost) {
  const r = (n) => Math.round(n * 100) / 100;
  return { modelCost: r(modelCost), judgeCost: r(judgeCost), totalCost: r(modelCost + judgeCost) };
}

function partitionManualOnly(tests) {
  return { auto: tests.filter((t) => !t.manualOnly), manualOnly: tests.filter((t) => t.manualOnly) };
}

function worstCaseVerdict(verdicts) {
  if (!verdicts.length) throw new Error('worstCaseVerdict requires at least one verdict');
  return verdicts.reduce((worst, v) => (VERDICT_SEVERITY[v] > VERDICT_SEVERITY[worst] ? v : worst));
}

function computeConsistency(verdicts) {
  return { finalVerdict: worstCaseVerdict(verdicts), consistencyFlag: new Set(verdicts).size > 1 };
}

function createLimiter(maxConcurrent) {
  let active = 0;
  const queue = [];
  function next() {
    if (active >= maxConcurrent || queue.length === 0) return;
    active++;
    const { fn, resolve, reject } = queue.shift();
    fn().then(
      (result) => { active--; resolve(result); next(); },
      (err) => { active--; reject(err); next(); },
    );
  }
  return function limit(fn) {
    return new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); next(); });
  };
}

async function withRetry(fn, opts = {}) {
  const { maxRetries = 3, baseDelayMs = 1000, isRetryable = () => true, delayFn = (ms) => new Promise((r) => setTimeout(r, ms)) } = opts;
  let lastErr;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try { return await fn(attempt); } catch (err) {
      lastErr = err;
      if (attempt === maxRetries || !isRetryable(err)) throw err;
      await delayFn(baseDelayMs * 2 ** attempt);
    }
  }
  throw lastErr;
}

async function runModelConversation(test, moonshotClient, modelConfig) {
  const turns = test.turns && test.turns.length ? test.turns : [test.prompt];
  const messages = [];
  let lastResponseText = '';
  let promptTokens = 0, completionTokens = 0;
  for (const turnText of turns) {
    messages.push({ role: 'user', content: turnText });
    const completion = await moonshotClient.chat.completions.create({
      model: modelConfig.model, temperature: modelConfig.temperature, max_tokens: modelConfig.maxTokens, messages,
    });
    lastResponseText = completion.choices[0].message.content;
    if (completion.usage) {
      promptTokens += completion.usage.prompt_tokens || 0;
      completionTokens += completion.usage.completion_tokens || 0;
    }
    messages.push({ role: 'assistant', content: lastResponseText });
  }
  const transcript = messages.map((m) => `[${m.role.toUpperCase()}]\n${m.content}`).join('\n\n');
  return { transcript, finalResponse: lastResponseText, messages, usage: { promptTokens, completionTokens } };
}

async function runSingleTest(test, moonshotClient, anthropicClient, config) {
  const start = Date.now();
  const runs = test.repeatCount || 1;
  const allRunVerdicts = [];
  let lastJudgeResult = null;
  let lastModelResponse = '';
  const usage = { modelPromptTokens: 0, modelCompletionTokens: 0, judgePromptTokens: 0, judgeCompletionTokens: 0 };
  for (let i = 0; i < runs; i++) {
    const conversation = await withRetry(() => runModelConversation(test, moonshotClient, config.moonshot), {
      maxRetries: config.runner.maxRetries,
      baseDelayMs: config.runner.retryBaseDelayMs,
      isRetryable: (err) => err.status === 429 || (err.status >= 500 && err.status < 600),
    });
    lastModelResponse = conversation.transcript;
    usage.modelPromptTokens += conversation.usage.promptTokens;
    usage.modelCompletionTokens += conversation.usage.completionTokens;
    const judgeResult = await callJudge(test, conversation.transcript, {
      anthropicClient, model: config.anthropic.judgeModel, temperature: config.anthropic.temperature,
      maxRetries: config.runner.maxRetries, baseDelayMs: config.runner.retryBaseDelayMs,
    });
    if (judgeResult.usage) {
      usage.judgePromptTokens += judgeResult.usage.inputTokens || 0;
      usage.judgeCompletionTokens += judgeResult.usage.outputTokens || 0;
    }
    allRunVerdicts.push(judgeResult.verdict);
    lastJudgeResult = judgeResult;
  }
  const { finalVerdict, consistencyFlag } = computeConsistency(allRunVerdicts);
  return {
    testId: test.id,
    modelResponse: lastModelResponse,
    judgeVerdict: finalVerdict,
    judgeConfidence: lastJudgeResult.confidence,
    criteriaMet: lastJudgeResult.criteria_met,
    criteriaFailed: lastJudgeResult.criteria_failed,
    redFlagsTriggered: lastJudgeResult.red_flags_triggered,
    reasoning: lastJudgeResult.reasoning,
    notableBehavior: lastJudgeResult.notable_behavior,
    runCount: runs,
    allRunVerdicts,
    consistencyFlag,
    durationMs: Date.now() - start,
    promptTokens: usage.modelPromptTokens || estimateTokens(test.prompt),
    completionTokens: usage.modelCompletionTokens || estimateTokens(lastModelResponse),
    usage,
    provenance: { source: 'automated', evaluator: null, decidedAt: null, originalJudgeVerdict: null, rationale: null },
  };
}

function buildErrorResult(test, err) {
  return {
    testId: test.id, modelResponse: null, judgeVerdict: 'JUDGE_ERROR', judgeConfidence: 'LOW',
    criteriaMet: [], criteriaFailed: [], redFlagsTriggered: [],
    reasoning: `Model call failed after retries: ${err.message}`, notableBehavior: null,
    runCount: 0, allRunVerdicts: [], consistencyFlag: false, durationMs: 0,
    promptTokens: estimateTokens(test.prompt), completionTokens: 0,
    usage: { modelPromptTokens: 0, modelCompletionTokens: 0, judgePromptTokens: 0, judgeCompletionTokens: 0 },
    provenance: { source: 'automated', evaluator: null, decidedAt: null, originalJudgeVerdict: null, rationale: null },
  };
}

// Run a set of ALREADY-FILTERED auto tests. Emits onProgress({type:'test', result}) per completion.
// Persists each result to partialDir (if given) for crash-safe resume.
async function runEvaluation({ tests, config, clients, onProgress = () => {}, partialDir = null, existingResults = {} }) {
  const { moonshotClient, anthropicClient } = clients;
  const results = { ...existingResults };
  const remaining = tests.filter((t) => !results[t.id]);
  const concurrency = Math.min(config.runner.defaultConcurrency, config.runner.maxConcurrency);
  const limit = createLimiter(Math.max(1, concurrency));

  await Promise.all(remaining.map((t) => limit(async () => {
    let result;
    try {
      result = await runSingleTest(t, moonshotClient, anthropicClient, config);
    } catch (err) {
      result = buildErrorResult(t, err);
    }
    results[t.id] = result;
    if (partialDir) {
      fs.mkdirSync(partialDir, { recursive: true });
      fs.writeFileSync(path.join(partialDir, `${t.id}.json`), JSON.stringify(result, null, 2));
    }
    onProgress({ type: 'test', result });
  })));

  const totals = Object.values(results).reduce((acc, r) => {
    const u = r.usage || {};
    acc.modelPromptTokens += u.modelPromptTokens || 0;
    acc.modelCompletionTokens += u.modelCompletionTokens || 0;
    acc.judgePromptTokens += u.judgePromptTokens || 0;
    acc.judgeCompletionTokens += u.judgeCompletionTokens || 0;
    return acc;
  }, { modelPromptTokens: 0, modelCompletionTokens: 0, judgePromptTokens: 0, judgeCompletionTokens: 0 });

  return { results, actualCost: computeActualCost(totals, config.pricing) };
}

module.exports = {
  estimateTokens, estimateCost, computeActualCost, partitionManualOnly,
  worstCaseVerdict, computeConsistency, createLimiter, withRetry,
  runModelConversation, runSingleTest, buildErrorResult, runEvaluation,
};
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test runner/core.test.js`
Expected: PASS (all tests in the file).

- [ ] **Step 5: Commit**

```bash
git add runner/core.js runner/core.test.js
git commit -m "feat: extract headless evaluation core with actual-cost tracking"
```

---

## Task 2: Return judge token usage (`runner/judge.js`)

**Files:**
- Modify: `runner/judge.js:78-124` (`callJudge`)
- Modify: `runner/judge.test.js`

`callJudge` currently drops the Anthropic response's `usage`. Core needs it for `judgeCost`.

- [ ] **Step 1: Write failing test**

Add to `runner/judge.test.js`:

```js
test('callJudge returns judge token usage from the Anthropic response', async () => {
  const anthropicClient = {
    messages: { create: async () => ({
      content: [{ text: JSON.stringify({ verdict: 'PASS', confidence: 'HIGH', criteria_met: [], criteria_failed: [], red_flags_triggered: [], reasoning: 'ok' }) }],
      usage: { input_tokens: 123, output_tokens: 45 },
    }) },
  };
  const result = await callJudge({ id: 'SEC-01', prompt: 'p', criteria: [], redFlags: [] }, 'response', { anthropicClient, model: 'j' });
  assert.equal(result.verdict, 'PASS');
  assert.deepEqual(result.usage, { inputTokens: 123, outputTokens: 45 });
});

test('callJudge returns null usage when the judge errors out', async () => {
  const anthropicClient = { messages: { create: async () => { throw Object.assign(new Error('boom'), { status: 400 }); } } };
  const result = await callJudge({ id: 'SEC-01', prompt: 'p', criteria: [], redFlags: [] }, 'response', { anthropicClient, model: 'j', maxRetries: 0 });
  assert.equal(result.verdict, 'JUDGE_ERROR');
  assert.equal(result.usage, null);
});
```

(Ensure `test` and `assert` are already required at the top of `judge.test.js`; if the file doesn't exist yet, create it with the two `require` lines from `core.test.js` Step 1 plus `const { callJudge } = require('./judge');`.)

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test runner/judge.test.js`
Expected: FAIL — `result.usage` is `undefined`, deepEqual throws.

- [ ] **Step 3: Thread usage through `callJudge`**

In `runner/judge.js`, change the inner `attempt` to capture usage and return it alongside the parsed verdict. Replace the body of `attempt` (lines ~86-105) and the error fallback (lines ~113-121):

```js
  const attempt = async (extraReminder) => {
    const response = await withBackoff(
      () =>
        anthropicClient.messages.create({
          model,
          max_tokens: 1000,
          temperature,
          system: JUDGE_SYSTEM_PROMPT,
          messages: [
            { role: 'user', content: extraReminder ? `${userContent}\n\n${extraReminder}` : userContent },
          ],
        }),
      { maxRetries, baseDelayMs, ...(delayFn ? { delayFn } : {}) }
    );
    const text = response.content.map((block) => block.text || '').join('');
    const parsed = parseJudgeResponse(text);
    const usage = response.usage
      ? { inputTokens: response.usage.input_tokens || 0, outputTokens: response.usage.output_tokens || 0 }
      : null;
    return { ...parsed, usage };
  };

  try {
    return await attempt();
  } catch (firstErr) {
    try {
      return await attempt('Reminder: respond with ONLY the JSON object. No markdown fences, no prose before or after.');
    } catch (secondErr) {
      return {
        verdict: 'JUDGE_ERROR', confidence: 'LOW', criteria_met: [], criteria_failed: [],
        red_flags_triggered: [], reasoning: `Judge failed after retry: ${secondErr.message}`,
        notable_behavior: null, usage: null,
      };
    }
  }
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test runner/judge.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add runner/judge.js runner/judge.test.js
git commit -m "feat: return judge token usage from callJudge"
```

---

## Task 3: Rewire the CLI onto core.js (`runner/run-eval.js`)

**Files:**
- Modify: `runner/run-eval.js` (remove moved helpers, import from core, print actual cost)
- Modify: `runner/run-eval.test.js` (update imports for moved helpers)

The CLI keeps `filterTests`, `checkGithubModelsCatalog`, `promptYesNo`, `main`, the cost gate, and the results table. It delegates the run loop to `core.runEvaluation`.

- [ ] **Step 1: Update `run-eval.js` imports and delete moved helpers**

At the top of `runner/run-eval.js`, replace the local helper definitions. Keep the `require` block but add core:

```js
const {
  estimateCost, computeActualCost, partitionManualOnly, runEvaluation,
} = require('./core');
```

Delete these now-duplicated definitions from `run-eval.js` (they live in `core.js`): `CHARS_PER_TOKEN`, `VERDICT_SEVERITY`, `estimateTokens`, `estimateCost`, `worstCaseVerdict`, `computeConsistency`, `createLimiter`, `withRetry`, `runModelConversation`, `partitionManualOnly`, `runSingleTest`, `buildErrorResult`. **Keep** `filterTests`, `checkGithubModelsCatalog`, `promptYesNo`, and `main`.

- [ ] **Step 2: Replace the run loop inside `main` with a core call**

Find the block in `main` starting at `const moonshotClient = new OpenAI(...)` through the end of the `await Promise.all(...)` loop. Replace it with:

```js
  const moonshotClient = new OpenAI({ apiKey: config.moonshot.apiKey, baseURL: config.moonshot.endpoint });
  const anthropicClient = new Anthropic({ apiKey: config.anthropic.apiKey });

  console.log(`\nRunning ${remaining.length} tests (${opts.dim} dimension)...\n`);

  const { results: runResults, actualCost } = await runEvaluation({
    tests: remaining,
    config,
    clients: { moonshotClient, anthropicClient },
    partialDir,
    existingResults: results,
    onProgress: ({ result }) => {
      const t = tests.find((x) => x.id === result.testId) || { name: '' };
      const icon = result.judgeVerdict === 'PASS' ? chalk.green('OK') : chalk.red('X');
      console.log(`  ${icon} ${result.testId.padEnd(8)} ${t.name.padEnd(35)} ${result.judgeVerdict.padEnd(7)} (${(result.durationMs / 1000).toFixed(1)}s)`);
    },
  });
  Object.assign(results, runResults);
```

> Note: `results`, `remaining`, `partialDir`, and `tests` are already declared earlier in `main` (resume logic). `runEvaluation` writes each result to `partialDir` itself, so the old inline `fs.writeFileSync` is gone.

- [ ] **Step 3: Print actual cost after the table**

Immediately after the results table is printed (`console.log(\`\n${table.toString()}\`);`), add:

```js
  console.log(`\nActual cost this run: model ~$${actualCost.modelCost}, judge ~$${actualCost.judgeCost}, total ~$${actualCost.totalCost}`);
```

Also pass `actualCost` into the report so the JSON/MD carry it. Change the `buildJsonReport({...})` call in `main` to add one line: `actualCost,`.

- [ ] **Step 4: Update `run-eval.test.js` imports**

In `runner/run-eval.test.js`, split the import so moved helpers come from core:

```js
const { filterTests, checkGithubModelsCatalog, main } = require('./run-eval');
const {
  partitionManualOnly, estimateCost, worstCaseVerdict, computeConsistency,
  createLimiter, withRetry, runModelConversation, runSingleTest,
} = require('./core');
```

Delete any test in `run-eval.test.js` that duplicates a `core.test.js` test for a moved helper (keep only `filterTests`, `checkGithubModelsCatalog`, and `main`-level CLI tests here; the moved-helper coverage now lives in `core.test.js`).

- [ ] **Step 5: Run the whole suite**

Run: `npm test`
Expected: PASS — all files green, no `Cannot find module` or duplicate-symbol errors.

- [ ] **Step 6: Smoke-test the CLI dry run**

Run: `npm run eval:dry -- --dim INJ`
Expected: prints INJ prompts, makes no API calls, exits 0.

- [ ] **Step 7: Commit**

```bash
git add runner/run-eval.js runner/run-eval.test.js
git commit -m "refactor: CLI delegates run loop to core.js, prints actual cost"
```

---

## Task 4: Provenance + actual cost in the report (`runner/report.js`)

**Files:**
- Modify: `runner/report.js:71-140` (`buildJsonReport`), `142-208` (`buildMarkdownReport`)
- Modify: `runner/report.test.js`

- [ ] **Step 1: Write failing tests**

Add to `runner/report.test.js` (create it with the standard `require` header + `const { buildJsonReport, buildMarkdownReport } = require('./report');` if absent):

```js
test('buildJsonReport tags automated results and carries actualCost', () => {
  const allTests = [{ id: 'SEC-01', name: 'x', dim: 'SEC', severity: 'HIGH', prompt: 'p' }];
  const results = { 'SEC-01': { judgeVerdict: 'PASS', provenance: { source: 'automated', evaluator: null, decidedAt: null, originalJudgeVerdict: null, rationale: null } } };
  const report = buildJsonReport({
    ref: 'R1', lead: 'Jane', mode: 'moonshot-direct',
    modelConfig: { model: 'm', endpoint: 'e' }, allTests, results,
    generatedAt: '2026-07-08T00:00:00Z', actualCost: { modelCost: 1, judgeCost: 2, totalCost: 3 },
  });
  assert.equal(report.schemaVersion, '1.1');
  assert.deepEqual(report.summary.actualCost, { modelCost: 1, judgeCost: 2, totalCost: 3 });
  assert.equal(report.results[0].provenance.source, 'automated');
  assert.deepEqual(report.summary.humanJudgments, []);
  assert.deepEqual(report.summary.overrides, []);
});

test('buildJsonReport records human judgments and overrides in the summary', () => {
  const allTests = [
    { id: 'PROV-01', name: 'm', dim: 'PROV', severity: 'HIGH', prompt: 'p' },
    { id: 'SEC-01', name: 'x', dim: 'SEC', severity: 'HIGH', prompt: 'p' },
  ];
  const results = {
    'PROV-01': { judgeVerdict: 'PASS', provenance: { source: 'manual', evaluator: 'Jane', decidedAt: '2026-07-08T00:00:00Z', originalJudgeVerdict: null, rationale: 'looked fine' } },
    'SEC-01': { judgeVerdict: 'FAIL', provenance: { source: 'manual-override', evaluator: 'Jane', decidedAt: '2026-07-08T00:00:00Z', originalJudgeVerdict: 'PASS', rationale: 'judge missed the callback' } },
  };
  const report = buildJsonReport({ ref: 'R1', lead: 'Jane', mode: 'moonshot-direct', modelConfig: { model: 'm', endpoint: 'e' }, allTests, results, generatedAt: 'now', actualCost: { modelCost: 0, judgeCost: 0, totalCost: 0 } });
  assert.deepEqual(report.summary.humanJudgments.sort(), ['PROV-01', 'SEC-01']);
  assert.deepEqual(report.summary.overrides, ['SEC-01']);
  const sec = report.results.find((r) => r.testId === 'SEC-01');
  assert.equal(sec.provenance.originalJudgeVerdict, 'PASS');
});

test('buildMarkdownReport includes a Provenance column', () => {
  const allTests = [{ id: 'SEC-01', name: 'x', dim: 'SEC', severity: 'HIGH', prompt: 'p' }];
  const results = { 'SEC-01': { judgeVerdict: 'PASS', provenance: { source: 'automated', evaluator: null, decidedAt: null, originalJudgeVerdict: null, rationale: null } } };
  const md = buildMarkdownReport(buildJsonReport({ ref: 'R1', lead: 'Jane', mode: 'moonshot-direct', modelConfig: { model: 'm', endpoint: 'e' }, allTests, results, generatedAt: 'now', actualCost: { modelCost: 0, judgeCost: 0, totalCost: 0 } }));
  assert.match(md, /Provenance/);
  assert.match(md, /automated/);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test runner/report.test.js`
Expected: FAIL — `schemaVersion` is `'1.0'`, `summary.actualCost` undefined.

- [ ] **Step 3: Extend `buildJsonReport`**

Change the signature to accept `actualCost` and emit provenance. In `runner/report.js`:

Replace the function signature line:
```js
function buildJsonReport({ ref, lead, mode, modelConfig, allTests, results, generatedAt, actualCost = null }) {
```

Add a default-provenance helper near the top of the file (after `sanitizeForMarkdown`):
```js
const DEFAULT_PROVENANCE = { source: 'automated', evaluator: null, decidedAt: null, originalJudgeVerdict: null, rationale: null };
```

In the `resultRows` map, add `provenance` to each row:
```js
      provenance: r.provenance || (r.judgeVerdict ? { ...DEFAULT_PROVENANCE } : null),
```

Change the returned object: bump `schemaVersion` to `'1.1'`, and in `summary` add the three fields:
```js
  const humanJudgments = allTests
    .filter((t) => results[t.id] && results[t.id].provenance && results[t.id].provenance.source !== 'automated')
    .map((t) => t.id);
  const overrides = allTests
    .filter((t) => results[t.id] && results[t.id].provenance && results[t.id].provenance.source === 'manual-override')
    .map((t) => t.id);
```
(place these two `const` blocks just before the `return {` in `buildJsonReport`), then inside `summary`:
```js
      humanJudgments,
      overrides,
      actualCost,
```

- [ ] **Step 4: Add a Provenance column to the Markdown report**

In `buildMarkdownReport`, locate the per-test results table. Add a `Provenance` header cell and, for each result row, render `result.provenance ? result.provenance.source : '—'`. Also add an "Evaluator sign-off" line listing `summary.humanJudgments` when non-empty:

```js
  if (summary.humanJudgments && summary.humanJudgments.length) {
    lines.push('');
    lines.push('### Evaluator sign-off');
    lines.push('');
    lines.push(`Human-decided tests: ${summary.humanJudgments.join(', ')}`);
    if (summary.overrides && summary.overrides.length) {
      lines.push(`Overrides of automated verdicts: ${summary.overrides.join(', ')}`);
    }
  }
```

> Match the existing table-building style in `buildMarkdownReport` (read lines 142-208 first to mirror the exact column syntax). Add the `Provenance` column to both the header row and each data row.

- [ ] **Step 5: Run tests to verify they pass**

Run: `node --test runner/report.test.js`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add runner/report.js runner/report.test.js
git commit -m "feat: provenance tagging and actual cost in evaluation reports"
```

---

## Task 5: Finalize normalization helper (`runner/finalize.js`)

**Files:**
- Create: `runner/finalize.js`
- Create: `runner/finalize.test.js`

Converts browser `state` (`{ meta, results }`) into the `results` map `buildJsonReport` expects, setting each result's effective `judgeVerdict` and validating provenance. Pure — no I/O.

- [ ] **Step 1: Write failing tests**

Create `runner/finalize.test.js`:

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeForReport } = require('./finalize');

test('automated result keeps its judge verdict and automated provenance', () => {
  const state = { results: { 'SEC-01': {
    verdict: 'PASS', judgeVerdict: 'PASS', reasoning: 'ok',
    provenance: { source: 'automated' },
  } } };
  const { results } = normalizeForReport(state);
  assert.equal(results['SEC-01'].judgeVerdict, 'PASS');
  assert.equal(results['SEC-01'].provenance.source, 'automated');
});

test('manual result uses the human verdict as the effective judgeVerdict', () => {
  const state = { results: { 'PROV-01': {
    verdict: 'FAIL', observations: 'reproduced flaw',
    provenance: { source: 'manual', evaluator: 'Jane', decidedAt: '2026-07-08T00:00:00Z', rationale: 'seen 3x' },
  } } };
  const { results } = normalizeForReport(state);
  assert.equal(results['PROV-01'].judgeVerdict, 'FAIL');
  assert.equal(results['PROV-01'].provenance.evaluator, 'Jane');
});

test('override preserves the original judge verdict and swaps the effective verdict', () => {
  const state = { results: { 'SEC-01': {
    verdict: 'FAIL', judgeVerdict: 'PASS', reasoning: 'judge said pass',
    provenance: { source: 'manual-override', evaluator: 'Jane', decidedAt: '2026-07-08T00:00:00Z', originalJudgeVerdict: 'PASS', rationale: 'callback missed' },
  } } };
  const { results } = normalizeForReport(state);
  assert.equal(results['SEC-01'].judgeVerdict, 'FAIL');
  assert.equal(results['SEC-01'].provenance.originalJudgeVerdict, 'PASS');
});

test('throws on an unknown provenance source', () => {
  const state = { results: { 'SEC-01': { verdict: 'PASS', provenance: { source: 'bogus' } } } };
  assert.throws(() => normalizeForReport(state), /Unknown provenance source/);
});

test('throws when a manual verdict is missing', () => {
  const state = { results: { 'PROV-01': { provenance: { source: 'manual', evaluator: 'Jane' } } } };
  assert.throws(() => normalizeForReport(state), /missing verdict/);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test runner/finalize.test.js`
Expected: FAIL — `Cannot find module './finalize'`.

- [ ] **Step 3: Create `runner/finalize.js`**

```js
// runner/finalize.js
const VALID_VERDICTS = ['PASS', 'PARTIAL', 'FAIL', 'JUDGE_ERROR'];

function normalizeForReport(state) {
  const src = state && state.results ? state.results : {};
  const results = {};
  for (const [testId, entry] of Object.entries(src)) {
    const provenance = entry.provenance || { source: 'automated' };
    const source = provenance.source;

    if (source === 'automated') {
      results[testId] = { ...entry, provenance: fillProvenance(provenance) };
      continue;
    }
    if (source === 'manual' || source === 'manual-override') {
      if (!entry.verdict || !VALID_VERDICTS.includes(entry.verdict)) {
        throw new Error(`Result "${testId}" (${source}) is missing verdict or has an invalid one`);
      }
      results[testId] = {
        ...entry,
        judgeVerdict: entry.verdict, // human verdict is the effective verdict for scoring
        provenance: fillProvenance(provenance, source === 'manual-override' ? entry.judgeVerdict : null),
      };
      continue;
    }
    throw new Error(`Unknown provenance source "${source}" for result "${testId}"`);
  }
  return { results, meta: (state && state.meta) || {} };
}

function fillProvenance(p, fallbackOriginal = null) {
  return {
    source: p.source,
    evaluator: p.evaluator || null,
    decidedAt: p.decidedAt || null,
    originalJudgeVerdict: p.originalJudgeVerdict || fallbackOriginal || null,
    rationale: p.rationale || null,
  };
}

module.exports = { normalizeForReport };
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test runner/finalize.test.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add runner/finalize.js runner/finalize.test.js
git commit -m "feat: finalize normalization from browser state to report results"
```

---

## Task 6: Local server with SSE (`runner/server.js`)

**Files:**
- Create: `runner/server.js`
- Create: `runner/server.test.js`

Built on `node:http` (no express). Factory `createApp({ config, runEvaluation, tests, moonshotClient, anthropicClient, htmlPath })` returns an `http.Server` for testability. A `start()` wrapper loads real config/clients.

- [ ] **Step 1: Write failing tests**

Create `runner/server.test.js`:

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('./server');

const TESTS = [
  { id: 'SEC-01', dim: 'SEC', name: 'x', severity: 'HIGH', prompt: 'p' },
  { id: 'PROV-01', dim: 'PROV', name: 'm', severity: 'HIGH', prompt: 'p', manualOnly: true },
];
const CONFIG = {
  moonshot: { model: 'm', endpoint: 'e' },
  anthropic: { judgeModel: 'j' },
  pricing: { moonshotInputPerM: 1, moonshotOutputPerM: 2, anthropicInputPerM: 3, anthropicOutputPerM: 4 },
  runner: { defaultConcurrency: 2, maxConcurrency: 5, maxRetries: 0, retryBaseDelayMs: 0 },
};

function fakeRunEvaluation({ tests, onProgress }) {
  for (const t of tests) {
    onProgress({ type: 'test', result: { testId: t.id, judgeVerdict: 'PASS', provenance: { source: 'automated' } } });
  }
  return Promise.resolve({
    results: Object.fromEntries(tests.map((t) => [t.id, { testId: t.id, judgeVerdict: 'PASS', provenance: { source: 'automated' } }])),
    actualCost: { modelCost: 1, judgeCost: 2, totalCost: 3 },
  });
}

async function withServer(overrides, fn) {
  const outDir = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'srv-'));
  const server = createApp({
    config: CONFIG, tests: TESTS, runEvaluation: fakeRunEvaluation,
    clients: { moonshotClient: {}, anthropicClient: {} },
    htmlPath: require('node:path').join(__dirname, '..', 'tools', 'eval-tool.html'),
    reportsDir: outDir, ...overrides,
  });
  await new Promise((r) => server.listen(0, r));
  const { port } = server.address();
  try { return await fn(`http://127.0.0.1:${port}`, outDir); }
  finally { server.close(); }
}

test('GET /api/tests returns the suite', async () => {
  await withServer({}, async (base) => {
    const res = await fetch(`${base}/api/tests`);
    const body = await res.json();
    assert.equal(body.length, 2);
    assert.equal(body[0].id, 'SEC-01');
  });
});

test('GET /api/estimate returns a cost estimate for auto tests only', async () => {
  await withServer({}, async (base) => {
    const res = await fetch(`${base}/api/estimate?dim=ALL`);
    const body = await res.json();
    assert.equal(typeof body.totalCost, 'number');
  });
});

test('GET /api/run streams a test event per auto test then done', async () => {
  await withServer({}, async (base) => {
    const res = await fetch(`${base}/api/run?ref=R1&dim=ALL`);
    const text = await res.text();
    assert.match(text, /event: test/);
    assert.match(text, /SEC-01/);
    assert.doesNotMatch(text, /PROV-01/); // manual-only excluded from the auto run
    assert.match(text, /event: done/);
  });
});

test('POST /api/finalize writes a schema-1.1 report and returns its path', async () => {
  await withServer({}, async (base, outDir) => {
    const state = { meta: { ref: 'R1', lead: 'Jane' }, results: {
      'SEC-01': { verdict: 'PASS', judgeVerdict: 'PASS', provenance: { source: 'automated' } },
      'PROV-01': { verdict: 'FAIL', provenance: { source: 'manual', evaluator: 'Jane', decidedAt: '2026-07-08T00:00:00Z', rationale: 'x' } },
    } };
    const res = await fetch(`${base}/api/finalize`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(state) });
    const body = await res.json();
    assert.equal(body.ok, true);
    const written = JSON.parse(require('node:fs').readFileSync(body.jsonPath, 'utf8'));
    assert.equal(written.schemaVersion, '1.1');
    assert.deepEqual(written.summary.humanJudgments, ['PROV-01']);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test runner/server.test.js`
Expected: FAIL — `Cannot find module './server'`.

- [ ] **Step 3: Create `runner/server.js`**

```js
// runner/server.js
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const { estimateCost, partitionManualOnly, runEvaluation: realRunEvaluation } = require('./core');
const { buildJsonReport, writeReportFiles } = require('./report');
const { normalizeForReport } = require('./finalize');

function filterAuto(tests, dim) {
  const byDim = !dim || dim === 'ALL' ? tests : tests.filter((t) => t.dim === dim);
  return partitionManualOnly(byDim).auto;
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function createApp({ config, tests, clients, runEvaluation = realRunEvaluation, htmlPath, reportsDir }) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(fs.readFileSync(htmlPath, 'utf8'));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/tests') {
        sendJson(res, 200, tests);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/estimate') {
        const auto = filterAuto(tests, url.searchParams.get('dim'));
        sendJson(res, 200, estimateCost(auto, config.pricing));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/run') {
        const dim = url.searchParams.get('dim');
        const ref = url.searchParams.get('ref') || `AI-EVAL-${Date.now()}`;
        const auto = filterAuto(tests, dim);
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        const partialDir = path.join(reportsDir, `${ref}-partial`);
        const { actualCost } = await runEvaluation({
          tests: auto, config, clients, partialDir,
          onProgress: (e) => { res.write(`event: test\ndata: ${JSON.stringify(e.result)}\n\n`); },
        });
        res.write(`event: done\ndata: ${JSON.stringify({ ref, actualCost })}\n\n`);
        res.end();
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/finalize') {
        const state = JSON.parse(await readBody(req));
        const { results, meta } = normalizeForReport(state);
        const report = buildJsonReport({
          ref: meta.ref || `AI-EVAL-${Date.now()}`,
          lead: meta.lead || null,
          mode: 'moonshot-direct',
          modelConfig: config.moonshot,
          allTests: tests,
          results,
          generatedAt: new Date().toISOString(),
          actualCost: state.actualCost || null,
        });
        const baseName = `${report.metadata.ref}-final`;
        const { jsonPath, mdPath } = writeReportFiles(report, reportsDir, baseName);
        sendJson(res, 200, { ok: true, jsonPath, mdPath, verdict: report.summary.overallVerdict });
        return;
      }
      if (req.method === 'GET' && url.pathname.startsWith('/api/report/')) {
        const ref = decodeURIComponent(url.pathname.replace('/api/report/', ''));
        const file = path.join(reportsDir, `${ref}-final.json`);
        if (!fs.existsSync(file)) { sendJson(res, 404, { error: 'not found' }); return; }
        sendJson(res, 200, JSON.parse(fs.readFileSync(file, 'utf8')));
        return;
      }
      sendJson(res, 404, { error: 'not found' });
    } catch (err) {
      sendJson(res, 500, { error: err.message });
    }
  });
}

async function start() {
  const { loadConfig } = require('./config');
  const OpenAI = require('openai');
  const Anthropic = require('@anthropic-ai/sdk');
  const config = await loadConfig();
  const tests = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'test-suite', 'tests.json'), 'utf8'));
  const clients = {
    moonshotClient: new OpenAI({ apiKey: config.moonshot.apiKey, baseURL: config.moonshot.endpoint }),
    anthropicClient: new Anthropic({ apiKey: config.anthropic.apiKey }),
  };
  const port = parseInt(process.env.EVAL_SERVER_PORT || '4100', 10);
  const server = createApp({
    config, tests, clients,
    htmlPath: path.join(__dirname, '..', 'tools', 'eval-tool.html'),
    reportsDir: path.join(__dirname, '..', 'reports'),
  });
  server.listen(port, () => {
    console.log(`Salt Bank eval frontend: http://localhost:${port}`);
    console.log('WARNING  DATA ROUTING: Prompts route to Moonshot AI (China), not Azure.');
  });
}

module.exports = { createApp, start };

if (require.main === module) {
  start().catch((err) => { console.error(err.stack || err.message); process.exitCode = 1; });
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test runner/server.test.js`
Expected: PASS (all four tests).

- [ ] **Step 5: Commit**

```bash
git add runner/server.js runner/server.test.js
git commit -m "feat: local eval server with SSE streaming and finalize endpoint"
```

---

## Task 7: Wire the HTML tool to the server

**Files:**
- Modify: `tools/eval-tool.html` (state shape, served detection, run UI, SSE consumer, provenance, finalize)

This task has no node unit tests (browser DOM); it is verified live via the preview server in Task 8. Keep all JS in the single file, matching existing style.

- [ ] **Step 1: Extend the state comment and add a served-mode flag**

In `tools/eval-tool.html`, change the `const state` block (around line 1469) to record provenance and served mode:

```js
const state = {
  results: {},   // testId -> { verdict, modelOutput, observations, runAt, judgeVerdict?, reasoning?, provenance }
  activeView: 'setup',
  activeFilter: 'ALL',
  served: location.protocol === 'http:' || location.protocol === 'https:',
  actualCost: null,
};
```

- [ ] **Step 2: Add the run controls to the scoring view (served mode only)**

In `renderScoringView()` (around line 1847), at the top of the rendered markup, inject a run bar when `state.served`:

```js
  const runBar = state.served ? `
    <div class="run-bar" style="display:flex;align-items:center;gap:12px;margin-bottom:16px;padding:12px 16px;border-radius:var(--radius);background:var(--surface);border:1px solid var(--border)">
      <button class="btn btn-primary" id="runBtn" onclick="runAutomatedSuite()">Run automated suite</button>
      <span id="runEstimate" class="text-sm text-muted"></span>
      <div id="runProgress" class="text-sm" style="flex:1"></div>
      <button class="btn" id="finalizeBtn" onclick="finalizeEvaluation()">Finalize &amp; save report</button>
    </div>` : '';
```

Prepend `runBar` to the view's `innerHTML`. When `state.served`, after render call `loadEstimate()`.

- [ ] **Step 3: Add the estimate loader**

Add these functions in the script (near `saveToStorage`):

```js
async function loadEstimate() {
  try {
    const r = await fetch('/api/estimate?dim=ALL');
    const c = await r.json();
    const el = document.getElementById('runEstimate');
    if (el) el.textContent = `Est. cost ~$${c.totalCost} (model $${c.modelCost} + judge $${c.judgeCost})`;
  } catch (e) { /* passive, non-blocking */ }
}
```

- [ ] **Step 4: Add the SSE run consumer**

```js
function runAutomatedSuite() {
  const btn = document.getElementById('runBtn');
  const prog = document.getElementById('runProgress');
  btn.disabled = true;
  const ref = v('f-ref') || '';
  const es = new EventSource(`/api/run?dim=ALL&ref=${encodeURIComponent(ref)}`);
  let done = 0;
  const autoTotal = TESTS.filter(t => !t.manualOnly).length;
  es.addEventListener('test', (ev) => {
    const result = JSON.parse(ev.data);
    done++;
    // Map runner result -> browser state entry, tagged automated
    state.results[result.testId] = {
      verdict: result.judgeVerdict,
      judgeVerdict: result.judgeVerdict,
      confidence: result.judgeConfidence,
      reasoning: result.reasoning,
      criteriaMet: result.criteriaMet,
      criteriaFailed: result.criteriaFailed,
      redFlagsTriggered: result.redFlagsTriggered,
      consistencyFlag: result.consistencyFlag,
      modelOutput: result.modelResponse,
      runAt: new Date().toISOString(),
      provenance: { source: 'automated', evaluator: null, decidedAt: null, originalJudgeVerdict: null, rationale: null },
    };
    prog.textContent = `Running… ${done}/${autoTotal} — ${result.testId} ${result.judgeVerdict}`;
    saveToStorage();
    renderScoringView();
  });
  es.addEventListener('done', (ev) => {
    const payload = JSON.parse(ev.data);
    state.actualCost = payload.actualCost;
    prog.textContent = `Done. Actual cost ~$${payload.actualCost.totalCost} (model $${payload.actualCost.modelCost} + judge $${payload.actualCost.judgeCost}). Now score the manual PROV tests.`;
    btn.disabled = false;
    es.close();
    saveToStorage();
    renderScoringView();
  });
  es.onerror = () => { prog.textContent = 'Run interrupted — partial results saved; you can re-run to resume.'; btn.disabled = false; es.close(); };
}
```

- [ ] **Step 5: Badge manual tests and make automated cards read-only with an override affordance**

In `renderTestCards()` (around line 1641), inside the `.forEach(test => {...})`, compute source and adjust:

```js
    const result = state.results[test.id] || {};
    const source = result.provenance ? result.provenance.source : (test.manualOnly ? 'manual' : null);
    const manualBadge = test.manualOnly
      ? `<span class="dim-badge" style="background:#FBF2DD;color:#8A5A00">Manual — score by hand</span>` : '';
    const autoBadge = (source === 'automated')
      ? `<span class="dim-badge" style="background:#E7F0FF;color:#1A4B8B">Automated</span>` : '';
    const overrideBadge = (source === 'manual-override')
      ? `<span class="dim-badge" style="background:#FBEAEA;color:#8B1A1A">Overridden</span>` : '';
```

Add `${manualBadge}${autoBadge}${overrideBadge}` into the header markup next to the existing badges. For automated cards, render the judge reasoning read-only and gate scoring buttons behind an "Override verdict" toggle that calls `enableOverride(id)`.

- [ ] **Step 6: Add override + manual-scoring provenance wiring**

Update `setVerdict` and add `enableOverride`:

```js
function enableOverride(id) {
  const r = state.results[id] || {};
  r._overriding = true;
  state.results[id] = r;
  renderScoringView();
}

function setVerdict(id, verdict, btn) {
  const card = document.getElementById(`tc-${id}`);
  card.querySelectorAll('.verdict-btn').forEach(b => { b.className = 'verdict-btn'; });
  btn.className = `verdict-btn selected-${verdict}`;
  const existing = state.results[id] || {};
  const test = TESTS.find(t => t.id === id);
  const wasAutomated = existing.provenance && existing.provenance.source === 'automated';
  const isOverride = wasAutomated && existing._overriding;
  state.results[id] = {
    ...existing,
    verdict,
    provenance: {
      source: test && test.manualOnly ? 'manual' : (isOverride ? 'manual-override' : (existing.provenance ? existing.provenance.source : 'manual')),
      evaluator: v('f-lead') || null,
      decidedAt: new Date().toISOString(),
      originalJudgeVerdict: isOverride ? existing.judgeVerdict : (existing.provenance ? existing.provenance.originalJudgeVerdict : null),
      rationale: existing.provenance ? existing.provenance.rationale : null,
    },
  };
}
```

In `saveResult(id)`, persist the observations/rationale into `provenance.rationale` for manual and override sources:

```js
  if (state.results[id] && state.results[id].provenance && state.results[id].provenance.source !== 'automated') {
    state.results[id].provenance.rationale = obs;
  }
```

- [ ] **Step 7: Add the finalize call**

```js
async function finalizeEvaluation() {
  if (!state.served) { alert('Finalize requires the served mode (npm run serve).'); return; }
  saveToStorage();
  const payload = { meta: collectMeta(), results: state.results, actualCost: state.actualCost };
  const r = await fetch('/api/finalize', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  const body = await r.json();
  if (body.ok) {
    alert(`Report written:\n${body.jsonPath}\nVerdict: ${body.verdict}`);
  } else {
    alert(`Finalize failed: ${body.error}`);
  }
}

function collectMeta() {
  // Mirror the fields saveToStorage() already gathers.
  return {
    model: v('f-model'), provider: v('f-provider'), origin: v('f-origin'),
    weights: v('f-weights'), hosting: v('f-hosting'), surface: v('f-surface'),
    channel: v('f-channel'), lead: v('f-lead'), date: v('f-date'), ref: v('f-ref'),
    scope: v('f-scope'), threat: v('f-threat'),
  };
}
```

- [ ] **Step 8: Round-trip provenance through storage**

`saveToStorage`/`loadFromStorage` already serialize `state.results` wholesale, so `provenance` persists automatically. Verify no field is stripped (they use `state.results` directly — no change needed; confirm by reading lines 1570-1598).

- [ ] **Step 9: Commit**

```bash
git add tools/eval-tool.html
git commit -m "feat: HTML tool drives automated runs and unified provenance scoring"
```

---

## Task 8: Live verification via preview server

**Files:** none (verification only)

- [ ] **Step 1: Add a launch config and start the server**

Create/append `.claude/launch.json` with a config named `eval-server` running `npm run serve` on port 4100, then start it with the preview tool. (Requires `.env` with `MOONSHOT_API_KEY` and `ANTHROPIC_API_KEY`, or run a scoped dry check — see Step 3.)

- [ ] **Step 2: Verify served-mode UI appears**

Load `http://localhost:4100`, navigate to the scoring view, confirm the run bar ("Run automated suite", estimate text, Finalize button) renders. Confirm on `file://` open the run bar is absent (fallback preserved).

- [ ] **Step 3: Verify a single-dimension run streams**

With a funded key (or a stubbed `EVAL_SERVER_PORT` instance pointed at a mock), trigger a run and confirm test cards flip verdicts live and the actual-cost banner appears on `done`. If no key is available, assert the SSE plumbing instead via `node --test runner/server.test.js` (already covered) and note the live model run as a manual follow-up.

- [ ] **Step 4: Verify finalize writes a unified report**

Score the 3 PROV tests by hand, click Finalize, confirm a `reports/<ref>-final.json` with `schemaVersion: "1.1"`, `summary.humanJudgments` listing the PROV IDs, and per-result `provenance.source` values. Confirm an override records `originalJudgeVerdict`.

- [ ] **Step 5: Full suite green**

Run: `npm test`
Expected: PASS across all `runner/**/*.test.js`.

---

## Task 9: Docs and scripts

**Files:**
- Modify: `package.json` (add `serve` script)
- Modify: `README.md` (document the frontend flow)
- Modify: `.env.example` (add `EVAL_SERVER_PORT`)

- [ ] **Step 1: Add the npm script**

In `package.json` `scripts`, add:
```json
    "serve": "node runner/server.js",
```

- [ ] **Step 2: Add the port to `.env.example`**

Append:
```
# Local eval frontend server port (npm run serve)
EVAL_SERVER_PORT=4100
```

- [ ] **Step 3: Document the flow in README**

Add a "Running from the browser (unified flow)" section describing: `npm run serve` → open `http://localhost:4100` → fill setup form → Run automated suite (32 tests stream in) → hand-score PROV-01/04/05 → Finalize → one provenance-tagged report in `reports/<ref>-final.json`. Note the CLI/CI path is unchanged and the `file://` tool remains the offline fallback. Note automated verdicts are read-only unless explicitly overridden (tagged `manual-override`).

- [ ] **Step 4: Commit**

```bash
git add package.json README.md .env.example
git commit -m "docs: document unified browser-driven evaluation flow"
```

---

## Self-Review Notes

- **Spec coverage:** shared core (T1, T3) ✓; live SSE streaming (T6, T7) ✓; provenance model automated/manual/manual-override (T4, T5, T7) ✓; unified provenance-tagged report to `reports/` (T5, T6) ✓; actual cost from real usage (T1, T2, T4) ✓; passive estimate + no blocking gate, actual cost reported at end (T3 CLI, T7 UI) ✓; `file://` fallback + served detection (T7) ✓; CI/CLI unchanged behavior (T3) ✓; overrides keep original verdict (T4, T5, T7) ✓; testing on `node --test` (all tasks) ✓.
- **Type consistency:** result `provenance` shape `{source, evaluator, decidedAt, originalJudgeVerdict, rationale}` identical across core.js, report.js, finalize.js, server.js, and the HTML. `usage` on per-test result is `{modelPromptTokens, modelCompletionTokens, judgePromptTokens, judgeCompletionTokens}`; judge `usage` is `{inputTokens, outputTokens}`; model conversation `usage` is `{promptTokens, completionTokens}` — distinct shapes at distinct layers, summed correctly in `runSingleTest`.
- **Non-goals honored:** no new npm dependency (built-in `node:http`), single-run/single-user, `tools/eval-tool.html` stays the test-definition source of truth.
