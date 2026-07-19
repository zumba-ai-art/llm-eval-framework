const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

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
  assert.match(html, /\/api\/run\?[^`]*target=\$\{encodeURIComponent\(state\.targetId\)\}/);
  assert.match(html, /targetId: state\.targetId/);
});

test('target selector is locked for the run and restored on every terminal event', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'tools', 'eval-tool.html'), 'utf8');

  assert.match(html, /setRunControlsDisabled\(true\)/);
  assert.match(html, /addEventListener\('done',[\s\S]*setRunControlsDisabled\(false\)/);
  assert.match(html, /addEventListener\('error',[\s\S]*setRunControlsDisabled\(false\)/);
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
