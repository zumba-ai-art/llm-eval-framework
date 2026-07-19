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
  targets: {
    defaultTarget: 'remote-a',
    targets: [
      {
        id: 'remote-a', label: 'Remote A', provider: 'openai-compatible', endpoint: 'https://a.example/v1',
        model: 'model-a', apiKeyEnv: 'REMOTE_A_API_KEY', apiKey: 'sk-secret-a', available: true,
        temperature: 0, maxTokens: 1000, inputPricePerM: 1, outputPricePerM: 2,
      },
      {
        id: 'remote-b', label: 'Remote B', provider: 'Provider B', endpoint: 'https://b.example/v1',
        model: 'model-b', apiKeyEnv: 'REMOTE_B_API_KEY', apiKey: 'sk-secret-b', available: true,
        temperature: 0, maxTokens: 1000, inputPricePerM: 3, outputPricePerM: 4,
      },
      {
        id: 'same-model', label: 'Same Model', provider: 'openai-compatible', endpoint: 'https://same.example/v1',
        model: 'OPENAI/GPT-5-MINI', apiKeyEnv: 'SAME_MODEL_API_KEY', apiKey: 'sk-secret-same', available: true,
        temperature: 0, maxTokens: 1000, inputPricePerM: 3, outputPricePerM: 4,
      },
      {
        id: 'same-model-spaced', label: 'Same Model Spaced', provider: 'openai-compatible', endpoint: 'https://same-spaced.example/v1',
        model: '  OpenAI/GPT-5-Mini  ', apiKeyEnv: 'SAME_MODEL_SPACED_API_KEY', apiKey: 'sk-secret-same-spaced', available: true,
        temperature: 0, maxTokens: 1000, inputPricePerM: 3, outputPricePerM: 4,
      },
      {
        id: 'disabled', label: 'Disabled', provider: 'openai-compatible', endpoint: 'https://disabled.example/v1',
        model: 'model-disabled', apiKeyEnv: 'DISABLED_API_KEY', apiKey: null, available: false,
        temperature: 0, maxTokens: 1000, inputPricePerM: 5, outputPricePerM: 6,
      },
    ],
  },
};

const fakeRunCalls = [];

function fakeRunEvaluation({ tests, onProgress, partialDir }) {
  fakeRunCalls.push({ partialDir });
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

test('GET /api/targets returns only sanitized selection data', async () => {
  await withServer({}, async (base) => {
    const body = await (await fetch(`${base}/api/targets`)).json();
    assert.equal(body.defaultTarget, 'remote-a');
    assert.deepEqual(Object.keys(body.targets[0]).sort(), ['available', 'id', 'label', 'model', 'provider']);
    assert.equal(JSON.stringify(body).includes('sk-secret'), false);
    assert.equal(JSON.stringify(body).includes('apiKeyEnv'), false);
    assert.equal(JSON.stringify(body).includes('endpoint'), false);
  });
});

test('GET /api/estimate returns a cost estimate for auto tests only', async () => {
  await withServer({}, async (base) => {
    const res = await fetch(`${base}/api/estimate?dim=ALL`);
    const body = await res.json();
    assert.equal(typeof body.totalCost, 'number');
  });
});

test('estimate and run use the selected target profile', async () => {
  const factoryCalls = [];
  fakeRunCalls.length = 0;
  await withServer({ targetClientFactory: (target) => { factoryCalls.push(target.id); return {}; } }, async (base) => {
    const estimate = await (await fetch(`${base}/api/estimate?dim=ALL&target=remote-b`)).json();
    assert.equal(estimate.targetId, 'remote-b');
    await (await fetch(`${base}/api/run?ref=R1&dim=ALL&target=remote-b`)).text();
    assert.deepEqual(factoryCalls, ['remote-b']);
    assert.match(fakeRunCalls[0].partialDir.replace(/\\/g, '/'), /\/R1-remote-b-partial$/);
  });
});

test('unknown and unavailable target IDs fail before streaming starts', async () => {
  await withServer({}, async (base) => {
    const unknown = await fetch(`${base}/api/estimate?target=unknown`);
    assert.equal(unknown.status, 400);
    const unavailable = await fetch(`${base}/api/run?target=disabled`);
    assert.equal(unavailable.status, 400);
    assert.match(unavailable.headers.get('content-type'), /application\/json/);
  });
});

test('same-model target is rejected before SSE, client creation, or evaluation', async () => {
  let factoryCalls = 0;
  let evaluationCalls = 0;
  await withServer({
    targetClientFactory: () => { factoryCalls++; return {}; },
    runEvaluation: () => { evaluationCalls++; return Promise.resolve({ actualCost: {} }); },
  }, async (base) => {
    for (const target of ['same-model', 'same-model-spaced']) {
      const res = await fetch(`${base}/api/run?target=${target}`);
      assert.equal(res.status, 400);
      assert.match(res.headers.get('content-type'), /application\/json/);
    }
    assert.equal(factoryCalls, 0);
    assert.equal(evaluationCalls, 0);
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
    assert.match(text, /"targetId":"remote-a"/);
  });
});

test('POST /api/finalize writes a schema-1.1 report and returns its path', async () => {
  await withServer({}, async (base, outDir) => {
    const state = { targetId: 'remote-b', resultsTargetId: 'remote-b', meta: { ref: 'R1', lead: 'Jane' }, results: {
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
    assert.equal(written.metadata.model.modelId, 'model-b');
    assert.equal(written.metadata.model.provider, 'Provider B');
    assert.equal(written.metadata.model.mode, 'openai-compatible');
    assert.deepEqual(written.summary.humanJudgments, ['PROV-01']);
  });
});

test('POST /api/finalize rejects non-empty results whose target binding is missing or mismatched', async () => {
  await withServer({}, async (base) => {
    const results = {
      'SEC-01': { verdict: 'PASS', judgeVerdict: 'PASS', provenance: { source: 'automated' } },
    };
    for (const state of [
      { targetId: 'remote-b', meta: { ref: 'R-missing' }, results },
      { targetId: 'remote-b', resultsTargetId: 'remote-a', meta: { ref: 'R-mismatch' }, results },
    ]) {
      const res = await fetch(`${base}/api/finalize`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(state) });
      const body = await res.json();
      assert.equal(res.status, 400);
      assert.match(body.error, /results target.*selected target/i);
    }
  });
});

test('POST /api/finalize uses the default target for backward-safe empty results', async () => {
  await withServer({}, async (base) => {
    const state = { meta: { ref: 'R-default' }, results: {} };
    const res = await fetch(`${base}/api/finalize`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(state) });
    const body = await res.json();
    const written = JSON.parse(require('node:fs').readFileSync(body.jsonPath, 'utf8'));
    assert.equal(written.metadata.model.modelId, 'model-a');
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
