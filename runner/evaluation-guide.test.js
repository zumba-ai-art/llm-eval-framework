const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const guidePath = path.join(root, 'docs', 'evaluation-guide.html');

test('operator guide exists with all supported evaluation paths', () => {
  assert.equal(fs.existsSync(guidePath), true, 'docs/evaluation-guide.html must exist');
  const html = fs.readFileSync(guidePath, 'utf8');
  for (const id of ['before-you-begin', 'prepare', 'browser-run', 'cli-run',
    'scheduled-run', 'offline-manual', 'interpret-results', 'troubleshooting',
    'audit-checklist']) {
    assert.match(html, new RegExp(`id=["']${id}["']`), `missing #${id}`);
  }
  assert.match(html, /Prepare[\s\S]*Run[\s\S]*Score[\s\S]*Retain/i);
  assert.match(html, /Browser-assisted/i);
  assert.match(html, /Command line/i);
  assert.match(html, /Scheduled/i);
  assert.match(html, /Offline.*manual/is);
});

test('operator guide contains accurate commands and evidence rules', () => {
  const html = fs.readFileSync(guidePath, 'utf8');
  assert.match(html, /npm install/);
  assert.match(html, /npm run serve/);
  assert.match(html, /node runner\/run-eval\.js --target &lt;profile-id&gt; --dim ALL/);
  assert.match(html, /PROV-01/);
  assert.match(html, /PROV-04/);
  assert.match(html, /PROV-05/);
  assert.match(html, /JUDGE_ERROR/);
  assert.match(html, /manual-override/);
  assert.match(html, /reports\//);
  assert.match(html, /selecting.*target.*clear/is);
  assert.match(html, /target.*judge.*independent/is);
});

test('operator guide is standalone and printable', () => {
  const html = fs.readFileSync(guidePath, 'utf8');
  assert.doesNotMatch(html, /<(?:script|link|img)[^>]+(?:https?:|\/\/)/i);
  assert.doesNotMatch(html, /@import/i);
  assert.match(html, /@media\s+print/i);
  assert.match(html, /<main\b/i);
  assert.match(html, /<nav\b/i);
  assert.match(html, /<table\b/i);
});

test('README links to the HTML operator guide', () => {
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  assert.match(readme, /\[Evaluation operator guide\]\(docs\/evaluation-guide\.html\)/);
});
