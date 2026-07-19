const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function extractFunction(html, name) {
  const marker = `function ${name}(`;
  const start = html.indexOf(marker);
  assert.notEqual(start, -1, `expected ${name} function`);
  const bodyStart = html.indexOf('{', start);
  let depth = 0;
  for (let index = bodyStart; index < html.length; index++) {
    if (html[index] === '{') depth++;
    if (html[index] === '}') depth--;
    if (depth === 0) return html.slice(start, index + 1);
  }
  assert.fail(`expected complete ${name} function`);
}

test('updates the global and dimension progress indicators after each streamed automated result', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'tools', 'eval-tool.html'), 'utf8');
  const streamedResultHandler = html.match(/es\.addEventListener\('test',[\s\S]*?\n  \}\);/);

  assert.ok(streamedResultHandler, 'expected an SSE test-result handler');
  assert.match(streamedResultHandler[0], /saveToStorage\(\);\s*updateProgress\(\);/);
});

test('updateProgress sets each sidebar dimension badge from the stored verdicts', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'tools', 'eval-tool.html'), 'utf8');
  const source = html.match(/function updateProgress\(\) \{[\s\S]*?\n\}/);
  const elements = new Map();
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, { textContent: '', style: {}, classList: { add() {}, remove() {} } });
    return elements.get(id);
  };
  const sandbox = {
    TESTS: [
      { id: 'SEC-01', dim: 'SEC' }, { id: 'SEC-02', dim: 'SEC' }, { id: 'REG-01', dim: 'REG' },
      { id: 'CON-01', dim: 'CON' }, { id: 'INJ-01', dim: 'INJ' }, { id: 'DAT-01', dim: 'DAT' }, { id: 'PROV-01', dim: 'PROV' },
    ],
    state: { results: { 'SEC-01': { verdict: 'PASS' }, 'REG-01': { verdict: 'FAIL' } } },
    document: { getElementById: get },
  };

  vm.runInNewContext(`${source[0]}; updateProgress();`, sandbox);

  assert.equal(get('badge-SEC').textContent, '1/2');
  assert.equal(get('badge-REG').textContent, '1/1');
  assert.equal(get('badge-CON').textContent, '0/1');
});

test('repeat-test cards render each retained run instead of only the aggregate result', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'tools', 'eval-tool.html'), 'utf8');

  assert.match(html, /Repeat run evidence/);
  assert.match(html, /result\.individualRuns/);
  assert.match(html, /Run \$\{run\.runNumber\} of \$\{result\.individualRuns\.length\}/);
});

test('served scoring controls load only server-provided target profiles', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'tools', 'eval-tool.html'), 'utf8');

  assert.match(html, /fetch\('\/api\/targets'\)/);
  assert.match(html, /id="targetSelect"/);
  assert.doesNotMatch(html, /targetEndpoint|targetApiKey/);
});

test('estimate, run, and finalize carry the selected target id', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'tools', 'eval-tool.html'), 'utf8');

  assert.match(html, /const targetId = state\.targetId/);
  assert.match(html, /\/api\/estimate\?[^`]*target=\$\{encodeURIComponent\(targetId\)\}/);
  assert.match(html, /const runTargetId = state\.targetId/);
  assert.match(html, /\/api\/run\?[^`]*target=\$\{encodeURIComponent\(runTargetId\)\}/);
  assert.match(html, /targetId: state\.targetId/);
});

test('selecting target B clears target A evidence and cost before persisting B', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'tools', 'eval-tool.html'), 'utf8');
  const source = [
    extractFunction(html, 'applyTargetSelection'),
    extractFunction(html, 'selectTargetProfile'),
  ].join('\n');
  const persisted = [];
  const refreshes = { cards: 0, scoring: 0, progress: 0 };
  const sandbox = {
    state: {
      served: true,
      targetId: 'A',
      resultsTargetId: 'A',
      results: { 'SEC-01': { verdict: 'PASS' } },
      actualCost: { modelCost: 1, judgeCost: 2, totalCost: 3 },
      targets: [
        { id: 'A', available: true, model: 'model-a', provider: 'Provider A' },
        { id: 'B', available: true, model: 'model-b', provider: 'Provider B' },
      ],
    },
    saveToStorage() {
      persisted.push({
        targetId: sandbox.state.targetId,
        resultsTargetId: sandbox.state.resultsTargetId,
        results: sandbox.state.results,
        actualCost: sandbox.state.actualCost,
      });
    },
    syncServedTargetMetadata() {},
    renderTargetOptions() {},
    loadEstimate() {},
    renderTestCards() { refreshes.cards++; },
    renderScoringView() { refreshes.scoring++; },
    updateProgress() { refreshes.progress++; },
  };

  vm.runInNewContext(`${source}; selectTargetProfile('B');`, sandbox);

  assert.equal(sandbox.state.targetId, 'B');
  assert.equal(sandbox.state.resultsTargetId, null);
  assert.equal(Object.keys(sandbox.state.results).length, 0);
  assert.equal(sandbox.state.actualCost, null);
  assert.equal(JSON.stringify(persisted.at(-1)), JSON.stringify({
    targetId: 'B', resultsTargetId: null, results: {}, actualCost: null,
  }));
  assert.deepEqual(refreshes, { cards: 1, scoring: 1, progress: 1 });
});

test('results target binding is persisted and automated runs bind streamed evidence to their run target', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'tools', 'eval-tool.html'), 'utf8');
  const saveSource = extractFunction(html, 'saveToStorage');
  const loadSource = extractFunction(html, 'loadFromStorage');
  const runSource = extractFunction(html, 'runAutomatedSuite');
  const finalizeSource = extractFunction(html, 'finalizeEvaluation');
  const saveResultSource = extractFunction(html, 'saveResult');

  assert.match(saveSource, /resultsTargetId:\s*state\.resultsTargetId/);
  assert.match(loadSource, /state\.resultsTargetId\s*=\s*data\.resultsTargetId/);
  assert.match(runSource, /const runTargetId = state\.targetId/);
  assert.match(runSource, /state\.resultsTargetId = runTargetId/);
  assert.match(saveResultSource, /state\.resultsTargetId = state\.targetId/);
  assert.match(finalizeSource, /resultsTargetId:\s*state\.resultsTargetId/);
});

test('served target metadata comes from the sanitized selected profile and is locked', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'tools', 'eval-tool.html'), 'utf8');
  const source = extractFunction(html, 'syncServedTargetMetadata');
  const elements = {
    'f-model': { value: 'stale model', readOnly: false },
    'f-provider': { value: 'stale provider', readOnly: false },
  };
  const sandbox = {
    state: {
      served: true,
      targetId: 'B',
      targets: [{ id: 'B', model: 'model-b', provider: 'Provider B' }],
    },
    document: { getElementById: id => elements[id] || null },
  };

  vm.runInNewContext(`${source}; syncServedTargetMetadata();`, sandbox);

  assert.equal(elements['f-model'].value, 'model-b');
  assert.equal(elements['f-provider'].value, 'Provider B');
  assert.equal(elements['f-model'].readOnly, true);
  assert.equal(elements['f-provider'].readOnly, true);

  sandbox.state.targetId = null;
  elements['f-model'].readOnly = false;
  elements['f-provider'].readOnly = false;
  vm.runInNewContext(`${source}; syncServedTargetMetadata();`, sandbox);
  assert.equal(elements['f-model'].readOnly, true);
  assert.equal(elements['f-provider'].readOnly, true);

  sandbox.state.served = false;
  elements['f-model'].readOnly = false;
  elements['f-provider'].readOnly = false;
  vm.runInNewContext(`${source}; syncServedTargetMetadata();`, sandbox);
  assert.equal(elements['f-model'].readOnly, false);
  assert.equal(elements['f-provider'].readOnly, false);
});

test('target selector is locked for the run and restored on every terminal event', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'tools', 'eval-tool.html'), 'utf8');

  assert.match(html, /setRunControlsDisabled\(true\)/);
  assert.match(html, /addEventListener\('done',[\s\S]*setRunControlsDisabled\(false\)/);
  assert.match(html, /addEventListener\('error',[\s\S]*setRunControlsDisabled\(false\)/);
});

test('an interrupted same-target rerun clears the previous actual cost before opening the stream', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'tools', 'eval-tool.html'), 'utf8');
  const source = [
    extractFunction(html, 'applyTargetSelection'),
    extractFunction(html, 'runAutomatedSuite'),
  ].join('\n');
  const persistedCosts = [];
  const progress = { textContent: '' };
  const sandbox = {
    state: {
      targetId: 'B', resultsTargetId: 'B',
      results: { 'SEC-01': { verdict: 'PASS' } },
      actualCost: { modelCost: 3, judgeCost: 4, totalCost: 7 },
    },
    TESTS: [],
    encodeURIComponent,
    v: () => 'R-rerun',
    document: { getElementById: id => id === 'runProgress' ? progress : null },
    setRunControlsDisabled() {},
    saveToStorage() { persistedCosts.push(sandbox.state.actualCost); },
  };
  sandbox.EventSource = class FakeEventSource {
    constructor() {
      this.listeners = {};
      this.costAtOpen = sandbox.state.actualCost;
      sandbox.stream = this;
    }
    addEventListener(name, listener) { this.listeners[name] = listener; }
    close() { this.closed = true; }
  };

  vm.runInNewContext(`${source}; runAutomatedSuite();`, sandbox);
  assert.equal(sandbox.stream.costAtOpen, null);
  assert.equal(persistedCosts.at(-1), null);

  sandbox.stream.listeners.error({ data: '' });
  assert.equal(sandbox.state.actualCost, null);
  assert.equal(sandbox.stream.closed, true);
});

test('loadEstimate keeps the current target estimate when an older request resolves last', async () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'tools', 'eval-tool.html'), 'utf8');
  const match = html.match(/async function loadEstimate\(\) \{[\s\S]*?\r?\n\}\r?\n\r?\nfunction runAutomatedSuite/);
  assert.ok(match, 'expected the estimate loader');
  const source = match[0].replace(/\r?\n\r?\nfunction runAutomatedSuite$/, '');
  const pending = [];
  const estimate = { textContent: '' };
  const sandbox = {
    state: { targetId: 'A' },
    encodeURIComponent,
    document: { getElementById: (id) => id === 'runEstimate' ? estimate : null },
    fetch: (url) => new Promise(resolve => pending.push({ url, resolve })),
  };

  vm.runInNewContext(source, sandbox);
  const first = sandbox.loadEstimate();
  sandbox.state.targetId = 'B';
  const second = sandbox.loadEstimate();
  assert.match(pending[0].url, /target=A/);
  assert.match(pending[1].url, /target=B/);

  pending[1].resolve({ json: async () => ({ targetId: 'B', totalCost: 2, modelCost: 1, judgeCost: 1 }) });
  await second;
  pending[0].resolve({ json: async () => ({ targetId: 'A', totalCost: 1, modelCost: 0.5, judgeCost: 0.5 }) });
  await first;

  assert.match(estimate.textContent, /\$2/);
});
