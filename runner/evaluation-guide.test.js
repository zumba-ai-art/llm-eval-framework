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
  assert.match(html, /JUDGE_ERROR[\s\S]*?unscored[\s\S]*?INCOMPLETE/i,
    'JUDGE_ERROR must be unscored and make the run INCOMPLETE');
  assert.match(html, /manual-override/);
  assert.match(html, /reports\//);
  assert.match(html, /selecting.*target.*clear/is);
  assert.match(html, /target.*judge.*independent/is);
});

test('operator guide accurately describes routing, automated errors, and rate limits', () => {
  const html = fs.readFileSync(guidePath, 'utf8');
  assert.match(html, /locks only.*model.*provider/is);
  assert.match(html, /registry.*setup guide/is);
  assert.doesNotMatch(html, /read its provider\/model and routing note/i);
  assert.match(html, /automated-evaluation error/i);
  assert.match(html, /target.*or.*judge.*failure/is);
  assert.doesNotMatch(html, /retry history|retry record/i);
  assert.match(html, /repeat-run evidence.*saved reasoning/is);
  assert.match(html, /reasoning.*identify.*failing service/is);
  assert.match(html, /target-side limits/is);
  assert.match(html, /judge config.*capacity/is);
  assert.match(html, /Platform Engineering.*trusted GitHub Actions AWS OIDC role/is);
  assert.match(html, /arn:aws:iam::ACCOUNT_ID:role\/llm-eval-github-actions/);
  assert.match(html, /switching targets cannot restore cleared evidence/is);
});

test('operator guide is standalone and printable', () => {
  const html = fs.readFileSync(guidePath, 'utf8');
  assert.doesNotMatch(html, /<(?:script|link|img)[^>]+(?:https?:|\/\/)/i);
  assert.doesNotMatch(html, /@import/i);
  assert.match(html, /@media\s+print/i);
  assert.match(html, /@page\s*\{\s*size:A4;\s*margin:14mm;/i);
  assert.match(html, /@media\s+print[\s\S]*?body\s*\{\s*background:#fff;\s*color:#000;/i);
  assert.match(html, /@media\s+print[\s\S]*?pre\s*\{\s*color:#000;\s*border:1px solid #000;/i);
  assert.doesNotMatch(html, /section\s*,\s*\.step\s*,\s*\.path-card\s*\{\s*break-inside:avoid/i,
    'full sections must be allowed to split in print output');
  assert.match(html, /<main\b/i);
  assert.match(html, /<nav\b/i);
  assert.match(html, /<table\b/i);
  const headingLevels = [...html.matchAll(/<h([1-6])\b/gi)].map((match) => Number(match[1]));
  assert.equal(headingLevels.filter((level) => level === 1).length, 1, 'guide must contain one h1');
  assert.ok(headingLevels.every((level, index) => index === 0 || level <= headingLevels[index - 1] + 1),
    'guide headings must not skip levels');
  assert.doesNotMatch(html, /<a\b[^>]*>\s*<\/a>/i, 'guide links need readable text');
});

test('README links to the HTML operator guide', () => {
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  assert.match(readme, /\[Evaluation operator guide\]\(docs\/evaluation-guide\.html\)/);
});
