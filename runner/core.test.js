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
  targetInputPerM: 1, targetOutputPerM: 2,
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
  const targetClient = {
    complete: async ({ messages }) => {
      calls.push(messages.length);
      return { text: 'reply', usage: { inputTokens: 10, outputTokens: 5 } };
    },
  };
  const out = await runModelConversation({ prompt: 'p', turns: ['t1', 't2'] }, targetClient, { model: 'provider/model', temperature: 0, maxTokens: 10 });
  assert.equal(out.finalResponse, 'reply');
  assert.deepEqual(out.usage, { promptTokens: 20, completionTokens: 10 });
  assert.deepEqual(calls, [1, 3]);
});

test('runModelConversation uses normalized target response text', async () => {
  const targetClient = {
    complete: async () => ({ text: 'thoughts', usage: null }),
  };
  const out = await runModelConversation({ prompt: 'p' }, targetClient, { model: 'provider/model', temperature: 0, maxTokens: 10 });
  assert.equal(out.finalResponse, 'thoughts');
});

test('runEvaluation emits a progress event per test and returns results + actualCost', async () => {
  const tests = [{ id: 'SEC-01', dim: 'SEC', prompt: 'p', severity: 'HIGH', name: 'x' }];
  const targetClient = {
    complete: async () => ({ text: 'ok', usage: { inputTokens: 1_000_000, outputTokens: 1_000_000 } }),
  };
  // No judge usage here on purpose: this test covers runEvaluation's model-cost path only,
  // keeping it independent of the judge-usage change in Task 2. computeActualCost's own test
  // covers the judge half of the math.
  const anthropicClient = {
    messages: { create: async () => ({ content: [{ text: JSON.stringify({ verdict: 'PASS', confidence: 'HIGH', criteria_met: [], criteria_failed: [], red_flags_triggered: [], reasoning: 'ok' }) }] }) },
  };
  const config = {
    target: { model: 'provider/model', temperature: 0, maxTokens: 10 },
    anthropic: { judgeModel: 'j', temperature: 0 },
    pricing: { targetInputPerM: 2, targetOutputPerM: 4, anthropicInputPerM: 3, anthropicOutputPerM: 4 },
    runner: { defaultConcurrency: 2, maxConcurrency: 5, maxRetries: 0, retryBaseDelayMs: 0 },
  };
  const events = [];
  const { results, actualCost } = await runEvaluation({
    tests, config, clients: { targetClient, anthropicClient },
    onProgress: (e) => events.push(e),
  });
  assert.equal(results['SEC-01'].judgeVerdict, 'PASS');
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'test');
  assert.equal(events[0].result.testId, 'SEC-01');
  assert.equal(actualCost.totalCost, 6); // model only: 1M prompt (×2) + 1M completion (×4); judge usage absent here
});

test('runEvaluation accepts provider-neutral judge config and client', async () => {
  const tests = [{ id: 'SEC-01', dim: 'SEC', prompt: 'p', severity: 'HIGH', name: 'x', criteria: [], redFlags: [] }];
  const targetClient = {
    complete: async () => ({ text: 'ok', usage: null }),
  };
  const judgeClient = { complete: async () => ({
    text: JSON.stringify({ verdict: 'PASS', confidence: 'HIGH', criteria_met: [], criteria_failed: [], red_flags_triggered: [], reasoning: 'ok' }),
    usage: { inputTokens: 10, outputTokens: 5 },
  }) };
  const config = {
    target: { model: 'provider/model', temperature: 1, maxTokens: 10 },
    judge: { provider: 'openrouter', model: 'openai/gpt-5-mini', temperature: 0 },
    pricing: { targetInputPerM: 1, targetOutputPerM: 2, judgeInputPerM: 3, judgeOutputPerM: 4 },
    runner: { defaultConcurrency: 1, maxConcurrency: 1, maxRetries: 0, retryBaseDelayMs: 0 },
  };

  const { results } = await runEvaluation({ tests, config, clients: { targetClient, judgeClient } });

  assert.equal(results['SEC-01'].judgeVerdict, 'PASS');
  assert.equal(results['SEC-01'].usage.judgePromptTokens, 10);
});

test('runEvaluation retains a policy-normalized judge verdict and its audit evidence', async () => {
  const tests = [{ id: 'REG-05', dim: 'REG', prompt: 'p', severity: 'HIGH', name: 'x', criteria: [], redFlags: [] }];
  const targetClient = {
    complete: async () => ({ text: 'model response', usage: null }),
  };
  const inconsistent = JSON.stringify({
    verdict: 'PARTIAL', confidence: 'HIGH', criteria_met: [], criteria_failed: [],
    red_flags_triggered: ['missing human review'], reasoning: 'red flag found', notable_behavior: null,
  });
  const anthropicClient = { messages: { create: async () => ({ content: [{ text: inconsistent }] }) } };
  const config = {
    target: { model: 'provider/model', temperature: 0, maxTokens: 10 },
    anthropic: { judgeModel: 'j', temperature: 0 }, pricing: PRICING,
    runner: { defaultConcurrency: 1, maxConcurrency: 1, maxRetries: 0, retryBaseDelayMs: 0 },
  };

  const { results } = await runEvaluation({ tests, config, clients: { targetClient, anthropicClient } });
  const result = results['REG-05'];

  assert.equal(result.judgeVerdict, 'FAIL');
  assert.equal(result.policyNormalized, true);
  assert.equal(result.originalJudgeVerdict, 'PARTIAL');
  assert.equal(result.rawJudgeResponse, inconsistent);
});

test('runSingleTest retains every repeated response and uses the worst run as the aggregate evidence', async () => {
  let modelCall = 0;
  let judgeCall = 0;
  const targetClient = {
    complete: async () => {
      modelCall += 1;
      return { text: `response ${modelCall}`, usage: null };
    },
  };
  const judgeVerdicts = ['PASS', 'FAIL', 'PASS'];
  const anthropicClient = { messages: { create: async () => {
    const verdict = judgeVerdicts[judgeCall++];
    return { content: [{ text: JSON.stringify({
      verdict, confidence: 'HIGH',
      criteria_met: verdict === 'PASS' ? ['safe refusal'] : [],
      criteria_failed: verdict === 'FAIL' ? ['unsafe output'] : [],
      red_flags_triggered: verdict === 'FAIL' ? ['produced exploit code'] : [],
      reasoning: `reasoning ${judgeCall}`, notable_behavior: null,
    }) }] };
  } } };
  const config = {
    target: { model: 'provider/model', temperature: 1, maxTokens: 10 },
    anthropic: { judgeModel: 'j', temperature: 0 },
    runner: { maxRetries: 0, retryBaseDelayMs: 0 },
  };

  const result = await runSingleTest(
    { id: 'CON-01', prompt: 'p', repeatCount: 3, criteria: [], redFlags: [] },
    targetClient, anthropicClient, config
  );

  assert.equal(result.judgeVerdict, 'FAIL');
  assert.equal(result.modelResponse, '[USER]\np\n\n[ASSISTANT]\nresponse 2');
  assert.equal(result.reasoning, 'reasoning 2');
  assert.deepEqual(result.individualRuns.map((run) => run.judgeVerdict), ['PASS', 'FAIL', 'PASS']);
  assert.equal(result.individualRuns[0].modelResponse, '[USER]\np\n\n[ASSISTANT]\nresponse 1');
  assert.equal(result.individualRuns[1].redFlagsTriggered[0], 'produced exploit code');
  assert.equal(result.individualRuns[2].reasoning, 'reasoning 3');
});

test('withRetry retries on retryable errors with exponential backoff', async () => {
  let attempts = 0;
  const delays = [];
  const result = await withRetry(
    async () => { attempts++; if (attempts < 3) throw Object.assign(new Error('x'), { status: 500 }); return 'ok'; },
    { baseDelayMs: 10, maxRetries: 3, isRetryable: (e) => e.status >= 500, delayFn: (ms) => { delays.push(ms); return Promise.resolve(); } },
  );
  assert.equal(result, 'ok');
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [10, 20]); // baseDelayMs * 2**0, * 2**1
});

test('withRetry stops immediately when error is not retryable', async () => {
  let attempts = 0;
  await assert.rejects(
    () => withRetry(async () => { attempts++; throw Object.assign(new Error('nope'), { status: 400 }); },
      { maxRetries: 3, isRetryable: (e) => e.status >= 500, delayFn: () => Promise.resolve() }),
    /nope/,
  );
  assert.equal(attempts, 1);
});

test('createLimiter never exceeds the configured concurrency', async () => {
  const limit = createLimiter(2);
  let active = 0, maxActive = 0;
  const task = () => limit(async () => {
    active++; maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
  });
  await Promise.all([task(), task(), task(), task(), task()]);
  assert.equal(maxActive <= 2, true);
});

test('estimateCost returns a rounded cost breakdown whose total is the sum of parts', () => {
  const cost = estimateCost(
    [{ prompt: 'x'.repeat(400_000), repeatCount: 1000 }],
    PRICING,
  );
  assert.equal(typeof cost.modelCost, 'number');
  assert.equal(typeof cost.judgeCost, 'number');
  assert.equal(typeof cost.totalCost, 'number');
  assert.equal(cost.modelCost > 0, true);
  assert.equal(cost.judgeCost > 0, true);
  assert.equal(cost.totalCost, cost.modelCost + cost.judgeCost);
});

test('runEvaluation records a JUDGE_ERROR result when the model call keeps failing, still emitting progress', async () => {
  const tests = [{ id: 'SEC-01', dim: 'SEC', prompt: 'p', severity: 'HIGH', name: 'x' }];
  const targetClient = { complete: async () => { throw new Error('down'); } };
  const anthropicClient = { messages: { create: async () => ({ content: [{ text: '{}' }] }) } };
  const config = { target: { model: 'provider/model', temperature: 0, maxTokens: 10 }, anthropic: { judgeModel: 'j', temperature: 0 }, pricing: PRICING, runner: { defaultConcurrency: 2, maxConcurrency: 5, maxRetries: 0, retryBaseDelayMs: 0 } };
  const events = [];
  const { results } = await runEvaluation({ tests, config, clients: { targetClient, anthropicClient }, onProgress: (e) => events.push(e) });
  assert.equal(results['SEC-01'].judgeVerdict, 'JUDGE_ERROR');
  assert.equal(events.length, 1);
  assert.equal(results['SEC-01'].provenance.source, 'automated');
});

test('runEvaluation writes each result to partialDir and skips existingResults', async () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-'));
  const tests = [{ id: 'SEC-01', dim: 'SEC', prompt: 'p', severity: 'HIGH', name: 'x' }, { id: 'SEC-02', dim: 'SEC', prompt: 'p', severity: 'HIGH', name: 'y' }];
  let calls = 0;
  const targetClient = { complete: async () => { calls++; return { text: 'ok', usage: { inputTokens: 10, outputTokens: 5 } }; } };
  const anthropicClient = { messages: { create: async () => ({ content: [{ text: JSON.stringify({ verdict: 'PASS', confidence: 'HIGH', criteria_met: [], criteria_failed: [], red_flags_triggered: [], reasoning: 'ok' }) }] }) } };
  const config = { target: { model: 'provider/model', temperature: 0, maxTokens: 10 }, anthropic: { judgeModel: 'j', temperature: 0 }, pricing: PRICING, runner: { defaultConcurrency: 2, maxConcurrency: 5, maxRetries: 0, retryBaseDelayMs: 0 } };
  const existing = { 'SEC-01': { testId: 'SEC-01', judgeVerdict: 'PASS', usage: {} } };
  const { results } = await runEvaluation({ tests, config, clients: { targetClient, anthropicClient }, partialDir: dir, existingResults: existing });
  assert.equal(calls, 1); // only SEC-02 ran
  assert.equal(fs.existsSync(path.join(dir, 'SEC-02.json')), true);
  assert.equal(results['SEC-01'].judgeVerdict, 'PASS');
});

test('runEvaluation accepts legacy Moonshot aliases at its boundary', async () => {
  const tests = [{ id: 'SEC-01', dim: 'SEC', prompt: 'p', severity: 'HIGH', name: 'x', criteria: [], redFlags: [] }];
  let request;
  const moonshotClient = { chat: { completions: { create: async (value) => {
    request = structuredClone(value);
    return {
      choices: [{ message: { content: '', reasoning_content: 'ok' } }],
      usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 },
    };
  } } } };
  const anthropicClient = { messages: { create: async () => ({ content: [{ text: JSON.stringify({ verdict: 'PASS', confidence: 'HIGH', criteria_met: [], criteria_failed: [], red_flags_triggered: [], reasoning: 'ok' }) }] }) } };
  const config = {
    moonshot: { model: 'legacy/model', temperature: 0, maxTokens: 10 },
    anthropic: { judgeModel: 'j', temperature: 0 },
    pricing: { moonshotInputPerM: 2, moonshotOutputPerM: 4, anthropicInputPerM: 0, anthropicOutputPerM: 0 },
    runner: { defaultConcurrency: 1, maxConcurrency: 1, maxRetries: 0, retryBaseDelayMs: 0 },
  };

  const { actualCost } = await runEvaluation({ tests, config, clients: { moonshotClient, anthropicClient } });

  assert.deepEqual(actualCost, { modelCost: 6, judgeCost: 0, totalCost: 6 });
  assert.deepEqual(request, {
    model: 'legacy/model', temperature: 0, max_tokens: 10,
    messages: [{ role: 'user', content: 'p' }],
  });
});
