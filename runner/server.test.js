const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('./server');

const TESTS = [
  { id: 'SEC-01', dim: 'SEC', name: 'x', severity: 'HIGH', prompt: 'p' },
  { id: 'PROV-01', dim: 'PROV', name: 'm', severity: 'HIGH', prompt: 'p', manualOnly: true },
];
const CONFIG = {
  moonshot: { model: 'm', endpoint: 'e' },
  judge: { provider: 'openrouter', model: 'openai/gpt-5-mini', endpoint: 'https://openrouter.ai/api/v1' },
  pricing: { moonshotInputPerM: 1, moonshotOutputPerM: 2, judgeInputPerM: 3, judgeOutputPerM: 4 },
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
    assert.equal(written.metadata.judge.provider, 'openrouter');
    assert.equal(written.metadata.judge.model, 'openai/gpt-5-mini');
    assert.deepEqual(written.summary.humanJudgments, ['PROV-01']);
  });
});

test('GET /api/run emits an SSE error event when the run throws mid-stream', async () => {
  const throwingRun = () => Promise.reject(new Error('model down'));
  await withServer({ runEvaluation: throwingRun }, async (base) => {
    const res = await fetch(`${base}/api/run?ref=R1&dim=ALL`);
    const text = await res.text();
    assert.match(text, /event: error/);
    assert.match(text, /model down/);
  });
});

test('GET /api/report sanitizes the ref to prevent path traversal', async () => {
  await withServer({}, async (base) => {
    const res = await fetch(`${base}/api/report/${encodeURIComponent('../../etc/passwd')}`);
    // basename reduces this to "passwd" -> passwd-final.json, which does not exist -> 404
    assert.equal(res.status, 404);
  });
});
