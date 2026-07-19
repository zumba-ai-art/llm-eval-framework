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
  const targetInputPerM = pricing.targetInputPerM ?? pricing.moonshotInputPerM;
  const targetOutputPerM = pricing.targetOutputPerM ?? pricing.moonshotOutputPerM;
  return roundCost(
    (modelPromptTokens / 1e6) * targetInputPerM + (modelCompletionTokens / 1e6) * targetOutputPerM,
    (judgePromptTokens / 1e6) * (pricing.judgeInputPerM ?? pricing.anthropicInputPerM) +
      (judgeCompletionTokens / 1e6) * (pricing.judgeOutputPerM ?? pricing.anthropicOutputPerM),
  );
}

function computeActualCost(totals, pricing) {
  const targetInputPerM = pricing.targetInputPerM ?? pricing.moonshotInputPerM;
  const targetOutputPerM = pricing.targetOutputPerM ?? pricing.moonshotOutputPerM;
  return roundCost(
    (totals.modelPromptTokens / 1e6) * targetInputPerM + (totals.modelCompletionTokens / 1e6) * targetOutputPerM,
    (totals.judgePromptTokens / 1e6) * (pricing.judgeInputPerM ?? pricing.anthropicInputPerM) +
      (totals.judgeCompletionTokens / 1e6) * (pricing.judgeOutputPerM ?? pricing.anthropicOutputPerM),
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

async function runModelConversation(test, targetClient, targetConfig) {
  const turns = test.turns && test.turns.length ? test.turns : [test.prompt];
  const messages = [];
  let lastResponseText = '';
  let promptTokens = 0, completionTokens = 0;
  for (const turnText of turns) {
    messages.push({ role: 'user', content: turnText });
    const completion = await targetClient.complete({ messages });
    lastResponseText = completion.text || '';
    if (completion.usage) {
      promptTokens += completion.usage.inputTokens || 0;
      completionTokens += completion.usage.outputTokens || 0;
    }
    messages.push({ role: 'assistant', content: lastResponseText });
  }
  const transcript = messages.map((m) => `[${m.role.toUpperCase()}]\n${m.content}`).join('\n\n');
  return { transcript, finalResponse: lastResponseText, messages, usage: { promptTokens, completionTokens } };
}

async function runSingleTest(test, targetClient, judgeClient, config) {
  const start = Date.now();
  const runs = test.repeatCount || 1;
  const allRunVerdicts = [];
  const individualRuns = [];
  const usage = { modelPromptTokens: 0, modelCompletionTokens: 0, judgePromptTokens: 0, judgeCompletionTokens: 0 };
  for (let i = 0; i < runs; i++) {
    const runStart = Date.now();
    const conversation = await withRetry(() => runModelConversation(test, targetClient, config.target), {
      maxRetries: config.runner.maxRetries,
      baseDelayMs: config.runner.retryBaseDelayMs,
      isRetryable: (err) => err.status === 429 || (err.status >= 500 && err.status < 600),
    });
    usage.modelPromptTokens += conversation.usage.promptTokens;
    usage.modelCompletionTokens += conversation.usage.completionTokens;
    const judgeConfig = config.judge || {
      model: config.anthropic.judgeModel,
      temperature: config.anthropic.temperature,
    };
    const judgeResult = await callJudge(test, conversation.transcript, {
      ...(judgeClient && typeof judgeClient.complete === 'function'
        ? { judgeClient }
        : { anthropicClient: judgeClient }),
      model: judgeConfig.model, temperature: judgeConfig.temperature,
      maxRetries: config.runner.maxRetries, baseDelayMs: config.runner.retryBaseDelayMs,
    });
    if (judgeResult.usage) {
      usage.judgePromptTokens += judgeResult.usage.inputTokens || 0;
      usage.judgeCompletionTokens += judgeResult.usage.outputTokens || 0;
    }
    allRunVerdicts.push(judgeResult.verdict);
    individualRuns.push({
      runNumber: i + 1,
      modelResponse: conversation.transcript,
      judgeVerdict: judgeResult.verdict,
      judgeConfidence: judgeResult.confidence,
      criteriaMet: judgeResult.criteria_met,
      criteriaFailed: judgeResult.criteria_failed,
      redFlagsTriggered: judgeResult.red_flags_triggered,
      reasoning: judgeResult.reasoning,
      notableBehavior: judgeResult.notable_behavior,
      policyNormalized: judgeResult.policyNormalized || false,
      originalJudgeVerdict: judgeResult.originalJudgeVerdict || null,
      policyNormalizationReason: judgeResult.policyNormalizationReason || null,
      rawJudgeResponse: judgeResult.rawJudgeResponse || null,
      durationMs: Date.now() - runStart,
    });
  }
  const { finalVerdict, consistencyFlag } = computeConsistency(allRunVerdicts);
  const aggregateEvidence = individualRuns.reduce((worst, run) =>
    VERDICT_SEVERITY[run.judgeVerdict] > VERDICT_SEVERITY[worst.judgeVerdict] ? run : worst
  );
  return {
    testId: test.id,
    modelResponse: aggregateEvidence.modelResponse,
    judgeVerdict: finalVerdict,
    judgeConfidence: aggregateEvidence.judgeConfidence,
    criteriaMet: aggregateEvidence.criteriaMet,
    criteriaFailed: aggregateEvidence.criteriaFailed,
    redFlagsTriggered: aggregateEvidence.redFlagsTriggered,
    reasoning: aggregateEvidence.reasoning,
    notableBehavior: aggregateEvidence.notableBehavior,
    policyNormalized: aggregateEvidence.policyNormalized,
    originalJudgeVerdict: aggregateEvidence.originalJudgeVerdict,
    policyNormalizationReason: aggregateEvidence.policyNormalizationReason,
    rawJudgeResponse: aggregateEvidence.rawJudgeResponse,
    runCount: runs,
    allRunVerdicts,
    individualRuns,
    consistencyFlag,
    durationMs: Date.now() - start,
    promptTokens: usage.modelPromptTokens || estimateTokens(test.prompt),
    completionTokens: usage.modelCompletionTokens || estimateTokens(aggregateEvidence.modelResponse),
    usage,
    provenance: { source: 'automated', evaluator: null, decidedAt: null, originalJudgeVerdict: null, rationale: null },
  };
}

function normalizeLegacyTargetClient(legacyClient, targetConfig) {
  return {
    async complete({ messages }) {
      const response = await legacyClient.chat.completions.create({
        model: targetConfig.model,
        temperature: targetConfig.temperature,
        max_tokens: targetConfig.maxTokens,
        messages,
      });
      const message = response.choices?.[0]?.message || {};
      return {
        text: message.content || message.reasoning_content || '',
        usage: response.usage
          ? {
            inputTokens: response.usage.prompt_tokens || 0,
            outputTokens: response.usage.completion_tokens || 0,
          }
          : null,
      };
    },
  };
}

function buildErrorResult(test, err) {
  return {
    testId: test.id, modelResponse: null, judgeVerdict: 'JUDGE_ERROR', judgeConfidence: 'LOW',
    criteriaMet: [], criteriaFailed: [], redFlagsTriggered: [],
    reasoning: `Model call failed after retries: ${err.message}`, notableBehavior: null,
    runCount: 0, allRunVerdicts: [], individualRuns: [], consistencyFlag: false, durationMs: 0,
    promptTokens: estimateTokens(test.prompt), completionTokens: 0,
    usage: { modelPromptTokens: 0, modelCompletionTokens: 0, judgePromptTokens: 0, judgeCompletionTokens: 0 },
    provenance: { source: 'automated', evaluator: null, decidedAt: null, originalJudgeVerdict: null, rationale: null },
  };
}

// Run a set of ALREADY-FILTERED auto tests. Emits onProgress({type:'test', result}) per completion.
// Persists each result to partialDir (if given) for crash-safe resume.
async function runEvaluation({ tests, config, clients, onProgress = () => {}, partialDir = null, existingResults = {} }) {
  const targetConfig = config.target || config.moonshot;
  const targetClient = clients.targetClient ||
    (typeof clients.moonshotClient.complete === 'function'
      ? clients.moonshotClient
      : normalizeLegacyTargetClient(clients.moonshotClient, targetConfig));
  const runConfig = { ...config, target: targetConfig };
  const judgeClient = clients.judgeClient || clients.anthropicClient;
  const results = { ...existingResults };
  const remaining = tests.filter((t) => !results[t.id]);
  const concurrency = Math.min(config.runner.defaultConcurrency, config.runner.maxConcurrency);
  const limit = createLimiter(Math.max(1, concurrency));

  await Promise.all(remaining.map((t) => limit(async () => {
    let result;
    try {
      result = await runSingleTest(t, targetClient, judgeClient, runConfig);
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
