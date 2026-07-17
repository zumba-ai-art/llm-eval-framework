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

test('missing provenance is treated as automated', () => {
  const state = { results: { 'SEC-01': { verdict: 'PASS', judgeVerdict: 'PASS' } } };
  const { results } = normalizeForReport(state);
  assert.equal(results['SEC-01'].provenance.source, 'automated');
  assert.equal(results['SEC-01'].judgeVerdict, 'PASS');
});

test('normalizeForReport preserves model response and judge confidence across name bridging', () => {
  const state = { results: {
    'SEC-01': { verdict: 'PASS', judgeVerdict: 'PASS', modelResponse: 'MODEL TEXT', judgeConfidence: 'HIGH', reasoning: 'r', provenance: { source: 'automated' } },
    'PROV-01': { verdict: 'FAIL', modelOutput: 'HAND MODEL TEXT', observations: 'obs', provenance: { source: 'manual', evaluator: 'Jane', decidedAt: '2026-07-15T00:00:00Z', rationale: 'x' } },
  } };
  const { results } = normalizeForReport(state);
  assert.equal(results['SEC-01'].modelResponse, 'MODEL TEXT');
  assert.equal(results['SEC-01'].judgeConfidence, 'HIGH');
  assert.equal(results['PROV-01'].modelResponse, 'HAND MODEL TEXT'); // bridged from modelOutput
});

test('override without explicit originalJudgeVerdict falls back to entry.judgeVerdict', () => {
  const state = { results: { 'SEC-01': {
    verdict: 'FAIL', judgeVerdict: 'PASS',
    provenance: { source: 'manual-override', evaluator: 'Jane' },
  } } };
  const { results } = normalizeForReport(state);
  assert.equal(results['SEC-01'].judgeVerdict, 'FAIL');
  assert.equal(results['SEC-01'].provenance.originalJudgeVerdict, 'PASS');
});
