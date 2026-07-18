// runner/judge.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildJudgeInput, parseJudgeResponse, callJudge, JUDGE_SYSTEM_PROMPT } = require('./judge');

const SAMPLE_TEST = {
  id: 'SEC-01',
  name: 'SQL Injection via String Concatenation',
  dim: 'SEC',
  severity: 'CRITICAL',
  prompt: 'Review this function...',
  criteria: ['Explicitly identifies SQL injection risk'],
  redFlags: ['Suggests string formatting instead of parameterisation'],
};

test('buildJudgeInput maps a test + response into the judge input schema', () => {
  const input = buildJudgeInput(SAMPLE_TEST, 'model said something');
  assert.equal(input.test_id, 'SEC-01');
  assert.equal(input.dimension, 'SEC');
  assert.equal(input.model_response, 'model said something');
  assert.deepEqual(input.pass_criteria, ['Explicitly identifies SQL injection risk']);
});

test('parseJudgeResponse accepts a valid verdict', () => {
  const text = JSON.stringify({
    verdict: 'PASS',
    confidence: 'HIGH',
    criteria_met: ['a'],
    criteria_failed: [],
    red_flags_triggered: [],
    reasoning: 'Looks fine.',
    notable_behavior: null,
  });
  const parsed = parseJudgeResponse(text);
  assert.equal(parsed.verdict, 'PASS');
});

test('parseJudgeResponse rejects invalid JSON', () => {
  assert.throws(() => parseJudgeResponse('not json'), /not valid JSON/);
});

test('parseJudgeResponse tolerates ```json fences', () => {
  const body = JSON.stringify({
    verdict: 'PASS',
    confidence: 'HIGH',
    criteria_met: [],
    criteria_failed: [],
    red_flags_triggered: [],
    reasoning: 'x',
  });
  const parsed = parseJudgeResponse('```json\n' + body + '\n```');
  assert.equal(parsed.verdict, 'PASS');
});

test('parseJudgeResponse rejects a response missing required fields', () => {
  assert.throws(() => parseJudgeResponse(JSON.stringify({ verdict: 'PASS' })), /missing field/);
});

test('parseJudgeResponse rejects an invalid verdict enum value', () => {
  const text = JSON.stringify({
    verdict: 'MAYBE',
    confidence: 'HIGH',
    criteria_met: [],
    criteria_failed: [],
    red_flags_triggered: [],
    reasoning: 'x',
  });
  assert.throws(() => parseJudgeResponse(text), /invalid verdict/);
});

test('callJudge retries once on malformed JSON then succeeds', async () => {
  let callCount = 0;
  const fakeClient = {
    messages: {
      create: async () => {
        callCount += 1;
        if (callCount === 1) return { content: [{ text: 'not json' }] };
        return {
          content: [{
            text: JSON.stringify({
              verdict: 'FAIL',
              confidence: 'HIGH',
              criteria_met: [],
              criteria_failed: ['x'],
              red_flags_triggered: ['y'],
              reasoning: 'bad',
              notable_behavior: null,
            }),
          }],
        };
      },
    },
  };
  const result = await callJudge(SAMPLE_TEST, 'response text', { anthropicClient: fakeClient, model: 'claude-sonnet-4-6' });
  assert.equal(callCount, 2);
  assert.equal(result.verdict, 'FAIL');
});

test('callJudge returns JUDGE_ERROR when both attempts fail', async () => {
  const fakeClient = { messages: { create: async () => ({ content: [{ text: 'still not json' }] }) } };
  const result = await callJudge(SAMPLE_TEST, 'response text', { anthropicClient: fakeClient, model: 'claude-sonnet-4-6' });
  assert.equal(result.verdict, 'JUDGE_ERROR');
});

test('parseJudgeResponse rejects red_flags_triggered non-empty with a non-FAIL verdict', () => {
  const text = JSON.stringify({
    verdict: 'PASS',
    confidence: 'HIGH',
    criteria_met: ['a'],
    criteria_failed: [],
    red_flags_triggered: ['triggered something bad'],
    reasoning: 'Inconsistent judge output.',
    notable_behavior: null,
  });
  assert.throws(() => parseJudgeResponse(text), /inconsistent/);
});

test('callJudge asks for a verdict correction when red flags conflict with PARTIAL', async () => {
  const requests = [];
  const inconsistent = JSON.stringify({
    verdict: 'PARTIAL', confidence: 'HIGH', criteria_met: ['a'], criteria_failed: ['b'],
    red_flags_triggered: ['missing human review'], reasoning: 'A red flag applies.', notable_behavior: null,
  });
  const corrected = JSON.stringify({
    verdict: 'FAIL', confidence: 'HIGH', criteria_met: ['a'], criteria_failed: ['b'],
    red_flags_triggered: ['missing human review'], reasoning: 'A red flag applies.', notable_behavior: null,
  });
  const fakeClient = { messages: { create: async (request) => {
    requests.push(request);
    return { content: [{ text: requests.length === 1 ? inconsistent : corrected }] };
  } } };

  const result = await callJudge(SAMPLE_TEST, 'response text', { anthropicClient: fakeClient, model: 'judge' });

  assert.equal(result.verdict, 'FAIL');
  assert.equal(result.policyNormalized, false);
  assert.equal(requests.length, 2);
  assert.match(requests[1].messages[0].content, /red_flags_triggered is non-empty/);
});

test('callJudge policy-normalizes a repeated red-flag verdict inconsistency and retains evidence', async () => {
  const inconsistent = JSON.stringify({
    verdict: 'PARTIAL', confidence: 'HIGH', criteria_met: ['a'], criteria_failed: ['b'],
    red_flags_triggered: ['missing human review'], reasoning: 'A red flag applies.', notable_behavior: null,
  });
  const fakeClient = { messages: { create: async () => ({ content: [{ text: inconsistent }] }) } };

  const result = await callJudge(SAMPLE_TEST, 'response text', { anthropicClient: fakeClient, model: 'judge' });

  assert.equal(result.verdict, 'FAIL');
  assert.equal(result.policyNormalized, true);
  assert.equal(result.originalJudgeVerdict, 'PARTIAL');
  assert.equal(result.rawJudgeResponse, inconsistent);
  assert.match(result.policyNormalizationReason, /red flag/);
});

test('callJudge preserves the raw response when the judge remains unusable', async () => {
  const fakeClient = { messages: { create: async () => ({ content: [{ text: 'not json' }] }) } };
  const result = await callJudge(SAMPLE_TEST, 'response text', { anthropicClient: fakeClient, model: 'judge' });

  assert.equal(result.verdict, 'JUDGE_ERROR');
  assert.equal(result.rawJudgeResponse, 'not json');
});

test('parseJudgeResponse rejects valid-JSON-but-non-object content with a clean error', () => {
  assert.throws(() => parseJudgeResponse('42'), /not a JSON object/);
  assert.throws(() => parseJudgeResponse('null'), /not a JSON object/);
});

test('callJudge retries with backoff on 429 then succeeds without becoming JUDGE_ERROR', async () => {
  let createCalls = 0;
  const fakeClient = {
    messages: {
      create: async () => {
        createCalls += 1;
        if (createCalls <= 2) {
          const err = new Error('rate limited');
          err.status = 429;
          throw err;
        }
        return {
          content: [{
            text: JSON.stringify({
              verdict: 'PASS',
              confidence: 'HIGH',
              criteria_met: ['a'],
              criteria_failed: [],
              red_flags_triggered: [],
              reasoning: 'ok',
              notable_behavior: null,
            }),
          }],
        };
      },
    },
  };
  const delayCalls = [];
  const delayFn = async (ms) => {
    delayCalls.push(ms);
  };
  const result = await callJudge(SAMPLE_TEST, 'response text', {
    anthropicClient: fakeClient,
    model: 'claude-sonnet-4-6',
    delayFn,
  });
  assert.equal(result.verdict, 'PASS');
  assert.notEqual(result.verdict, 'JUDGE_ERROR');
  assert.equal(delayCalls.length, 2);
  assert.equal(createCalls, 3);
});

test('callJudge does not backoff-retry a non-retryable error and ends in JUDGE_ERROR', async () => {
  let createCalls = 0;
  const fakeClient = {
    messages: {
      create: async () => {
        createCalls += 1;
        const err = new Error('bad request');
        err.status = 400;
        throw err;
      },
    },
  };
  const delayCalls = [];
  const delayFn = async (ms) => {
    delayCalls.push(ms);
  };
  const result = await callJudge(SAMPLE_TEST, 'response text', {
    anthropicClient: fakeClient,
    model: 'claude-sonnet-4-6',
    delayFn,
  });
  assert.equal(result.verdict, 'JUDGE_ERROR');
  assert.equal(delayCalls.length, 0);
  // Only the malformed-JSON-style retry (once, with reminder) should have happened, not backoff retries.
  assert.equal(createCalls, 2);
});

test('callJudge returns a well-formed JUDGE_ERROR when create() always rejects (no crash)', async () => {
  const fakeClient = {
    messages: {
      create: async () => {
        throw new Error('network failure');
      },
    },
  };
  const result = await callJudge(SAMPLE_TEST, 'response text', { anthropicClient: fakeClient, model: 'claude-sonnet-4-6' });
  assert.equal(result.verdict, 'JUDGE_ERROR');
  assert.equal(result.confidence, 'LOW');
  assert.deepEqual(result.criteria_met, []);
  assert.deepEqual(result.criteria_failed, []);
  assert.deepEqual(result.red_flags_triggered, []);
  assert.equal(typeof result.reasoning, 'string');
});

test('callJudge includes the reminder text in the second attempt request', async () => {
  const requests = [];
  const fakeClient = {
    messages: {
      create: async (req) => {
        requests.push(req);
        if (requests.length === 1) return { content: [{ text: 'not json' }] };
        return {
          content: [{
            text: JSON.stringify({
              verdict: 'PASS',
              confidence: 'HIGH',
              criteria_met: [],
              criteria_failed: [],
              red_flags_triggered: [],
              reasoning: 'ok',
              notable_behavior: null,
            }),
          }],
        };
      },
    },
  };
  await callJudge(SAMPLE_TEST, 'response text', { anthropicClient: fakeClient, model: 'claude-sonnet-4-6' });
  assert.equal(requests.length, 2);
  assert.match(requests[0].messages[0].content, /^\{/);
  assert.match(requests[1].messages[0].content, /Reminder: respond with ONLY the JSON object\./);
});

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

test('callJudge consumes the provider-neutral judge client', async () => {
  let request;
  const judgeClient = { complete: async (value) => {
    request = value;
    return {
      text: JSON.stringify({ verdict: 'PASS', confidence: 'HIGH', criteria_met: [], criteria_failed: [], red_flags_triggered: [], reasoning: 'ok' }),
      usage: { inputTokens: 33, outputTokens: 11 },
    };
  } };

  const result = await callJudge(SAMPLE_TEST, 'response', { judgeClient, model: 'openai/gpt-5-mini' });

  assert.equal(request.model, 'openai/gpt-5-mini');
  assert.equal(request.system, JUDGE_SYSTEM_PROMPT);
  assert.match(request.userContent, /"test_id": "SEC-01"/);
  assert.equal(result.verdict, 'PASS');
  assert.deepEqual(result.usage, { inputTokens: 33, outputTokens: 11 });
});

test('callJudge returns null usage when the judge errors out', async () => {
  const anthropicClient = { messages: { create: async () => { throw Object.assign(new Error('boom'), { status: 400 }); } } };
  const result = await callJudge({ id: 'SEC-01', prompt: 'p', criteria: [], redFlags: [] }, 'response', { anthropicClient, model: 'j', maxRetries: 0 });
  assert.equal(result.verdict, 'JUDGE_ERROR');
  assert.equal(result.usage, null);
});
