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

  assert.match(html, /\/api\/estimate\?[^`]*target=\$\{encodeURIComponent\(state\.targetId\)\}/);
  assert.match(html, /\/api\/run\?[^`]*target=\$\{encodeURIComponent\(state\.targetId\)\}/);
  assert.match(html, /targetId: state\.targetId/);
});

test('target selector is locked for the run and restored on every terminal event', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'tools', 'eval-tool.html'), 'utf8');

  assert.match(html, /setRunControlsDisabled\(true\)/);
  assert.match(html, /addEventListener\('done',[\s\S]*setRunControlsDisabled\(false\)/);
  assert.match(html, /addEventListener\('error',[\s\S]*setRunControlsDisabled\(false\)/);
});
