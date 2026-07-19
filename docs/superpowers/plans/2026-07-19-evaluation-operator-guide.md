# Evaluation Operator Guide Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Create a self-contained graphical HTML guide that lets a new evaluator configure, run, score, finalize, troubleshoot, and retain an evaluation through every supported operator path.

**Architecture:** `docs/evaluation-guide.html` is a standalone semantic HTML document with embedded responsive and print CSS. A focused Node test protects required sections, commands, safety statements, local-only assets, and README discoverability. Browser inspection verifies desktop, narrow-screen, and print readability.

**Tech Stack:** HTML5, embedded CSS, Node.js 22 `node:test`, existing repository browser tooling.

## Global Constraints

- The guide is for evaluators/operators, not runner maintainers.
- The document must open directly from disk and require no build, CDN, external image, web font, framework, or network request.
- Visuals must remain understandable without color and when printed.
- Browser users select only server-defined target profiles; they never enter target endpoints or credentials.
- Changing browser targets clears retained results and cost.
- Target and judge models must be independent.
- `JUDGE_ERROR` is unscored and leaves the evaluation incomplete until resolved or handled by an authorized documented human decision.
- PROV-01, PROV-04, and PROV-05 remain mandatory manual-only tests for a complete browser evaluation.
- Overrides retain original verdict, evaluator identity, timestamp, and rationale.
- Never include credentials, secret values, or assumed provider prices.

---

### Task 1: Operator Guide Contract Test

**Files:**
- Create: `runner/evaluation-guide.test.js`

**Interfaces:**
- Consumes: `docs/evaluation-guide.html` and `README.md` as UTF-8 text.
- Produces: a regression contract for document structure, supported commands, safety statements, offline assets, and README linking.

- [ ] **Step 1: Write the failing guide contract test**

Create `runner/evaluation-guide.test.js`:

```js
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
```

- [ ] **Step 2: Run the focused test and confirm RED**

Run: `node --test runner/evaluation-guide.test.js`

Expected: FAIL because `docs/evaluation-guide.html` does not exist and README has no guide link.

- [ ] **Step 3: Commit the failing contract test**

```bash
git add runner/evaluation-guide.test.js
git commit -m "test: define evaluation operator guide contract"
```

---

### Task 2: Graphical Standalone HTML Guide

**Files:**
- Create: `docs/evaluation-guide.html`
- Modify: `README.md`

**Interfaces:**
- Consumes: the operator behavior documented in `README.md`, `docs/SETUP.md`, `config/targets.json`, `.env.example`, `runner/run-eval.js`, `runner/server.js`, and `.github/workflows/scheduled-eval.yml`.
- Produces: one browser-openable operating guide and one prominent README entry link.

- [ ] **Step 1: Create the semantic HTML shell and embedded visual system**

Build `docs/evaluation-guide.html` with:

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>LLM Evaluation Operator Guide</title>
  <style>
    :root { color-scheme: light; --ink:#10243e; --muted:#53657a; --navy:#102f56;
      --blue:#2166a5; --gold:#b78617; --paper:#f6f8fb; --line:#cfd8e3;
      --ok:#17633a; --warn:#8a5a00; --bad:#8b1a1a; }
    * { box-sizing:border-box; }
    body { margin:0; color:var(--ink); background:var(--paper); font:16px/1.55 system-ui,sans-serif; }
    header, main, footer { width:min(1120px, calc(100% - 32px)); margin-inline:auto; }
    .process, .path-grid { display:grid; grid-template-columns:repeat(4,1fr); gap:12px; }
    .step, .path-card, section { background:#fff; border:1px solid var(--line); border-radius:14px; }
    .step, .path-card { padding:18px; }
    section { padding:clamp(20px,4vw,38px); margin:20px 0; }
    code, pre { font-family:ui-monospace,SFMono-Regular,Consolas,monospace; }
    pre { overflow:auto; padding:16px; background:#0e2239; color:#f7fbff; border-radius:10px; }
    .callout { border-left:5px solid var(--gold); padding:14px 18px; background:#fff9e8; }
    .chip { display:inline-block; border:1px solid currentColor; border-radius:999px; padding:2px 9px; font-weight:700; }
    table { width:100%; border-collapse:collapse; }
    th, td { padding:10px; border:1px solid var(--line); text-align:left; vertical-align:top; }
    @media (max-width:800px) { .process, .path-grid { grid-template-columns:1fr 1fr; } }
    @media (max-width:520px) { .process, .path-grid { grid-template-columns:1fr; } }
    @media print { nav, .screen-only { display:none; } body { background:#fff; font-size:11pt; }
      section, .step, .path-card { break-inside:avoid; box-shadow:none; } a { color:inherit; } }
  </style>
</head>
<body>
  <header>...</header>
  <nav aria-label="Guide sections">...</nav>
  <main>...</main>
  <footer>...</footer>
</body>
</html>
```

Use numbered stage markers and arrows rendered through CSS/text, never image-only meaning. Include a “Print this checklist” affordance using the browser's native print action only if JavaScript is used; otherwise tell the operator to use Ctrl/Cmd+P.

- [ ] **Step 2: Write operator content in procedural order**

Populate these exact section IDs and responsibilities:

- `before-you-begin`: role, authorization, Node 22+, target/judge independence, and routing review.
- `prepare`: clone/install, copy `.env.example`, registry/key/judge setup, `npm run export-tests`, `npm test`, and profile availability.
- `browser-run`: `npm run serve`, open `http://localhost:4100`, complete metadata, select target, run suite, inspect 32 automated results, score PROV-01/04/05, finalize, retain JSON/Markdown.
- `cli-run`: full command, target/dimension/test/ref/lead/dry-run/no-interactive options, partial directory naming, resume behavior, and manual-test limitation.
- `scheduled-run`: monthly/dispatch workflow, pinned `moonshot-kimi`, required AWS/OpenRouter settings, committed report and 365-day artifact.
- `offline-manual`: open `tools/eval-tool.html`, copy each prompt to the authorized model, paste response and evaluator observations, score every test, export JSON; explain that there is no automated run/finalization server in this path.
- `interpret-results`: PASS/PARTIAL/FAIL/JUDGE_ERROR, repeat-run worst-case aggregation, provenance categories, manual overrides, overall decision, costs.
- `troubleshooting`: unavailable target, missing key, judge error, 429/usage limit, interrupted partial run, target change/reset, target-binding finalization error, and broken npm wrapper fallback to direct Node command.
- `audit-checklist`: target/judge identity, routing note, reference/lead/date, 32 automated plus 3 manual tests, judge errors resolved, overrides justified, both report files retained, approval/sign-off recorded.

Use relative links to `../README.md`, `SETUP.md`, `../config/targets.json`, and `../tools/eval-tool.html`.

- [ ] **Step 3: Add the README entry point**

Immediately after the README introduction, add:

```markdown
## Operator guide

For the complete manual, browser-assisted, CLI, and scheduled evaluation procedure, open the [Evaluation operator guide](docs/evaluation-guide.html).
```

- [ ] **Step 4: Run the focused guide contract test and confirm GREEN**

Run: `node --test runner/evaluation-guide.test.js`

Expected: all guide contract tests PASS.

- [ ] **Step 5: Run the full repository test suite**

Run: `node --test "runner/**/*.test.js"`

Expected: all tests PASS with no live external API calls.

- [ ] **Step 6: Commit the guide**

```bash
git add docs/evaluation-guide.html README.md
git commit -m "docs: add graphical evaluation operator guide"
```

---

### Task 3: Browser, Responsive, Print, and Content Verification

**Files:**
- Modify if findings require correction: `docs/evaluation-guide.html`
- Modify if findings require correction: `runner/evaluation-guide.test.js`

**Interfaces:**
- Consumes: the completed standalone guide.
- Produces: verified desktop, mobile, print, accessibility, link, and operator-content behavior.

- [ ] **Step 1: Inspect the guide in a real browser at desktop width**

Open the local `docs/evaluation-guide.html` at approximately 1440×900. Verify the four-stage process is legible, all four path cards align, navigation anchors reach their sections, code blocks scroll rather than overflow, status chips include text, and no external network resources are requested.

- [ ] **Step 2: Inspect narrow-screen layout**

Set the viewport near 390×844. Verify all content remains readable without horizontal page scrolling, process/path cards collapse to one column, tables can be read or horizontally scrolled inside their container, and command examples remain selectable.

- [ ] **Step 3: Inspect print rendering**

Use browser print preview or print-media emulation. Verify navigation is hidden, text is black-on-white, checklist items and callouts are not clipped, cards avoid awkward page breaks where possible, and links remain readable as text.

- [ ] **Step 4: Validate internal links and semantic structure**

Run a local HTML/link inspection that asserts every `href="#..."` has a matching ID and every relative file link resolves. Confirm one `<h1>`, ordered heading levels, a `<main>` landmark, a labeled `<nav>`, table headers, and no empty link text.

- [ ] **Step 5: Correct findings and rerun verification**

Use `apply_patch` for corrections. Rerun:

```powershell
node --test runner/evaluation-guide.test.js
node --test "runner/**/*.test.js"
git diff --check
```

Expected: guide tests and full suite PASS; no whitespace errors.

- [ ] **Step 6: Commit any verification fixes**

If verification changed files:

```bash
git add docs/evaluation-guide.html runner/evaluation-guide.test.js README.md
git commit -m "docs: polish operator guide rendering"
```

If no files changed, record the browser/print verification results without creating an empty commit.

---

## Completion Checklist

- [ ] The guide opens from disk without external resources.
- [ ] Manual, browser-assisted, CLI, and scheduled paths are complete and distinct.
- [ ] The four-stage visual flow and path cards improve procedural navigation.
- [ ] Safety, target binding, judge independence, judge errors, and provenance rules are explicit.
- [ ] Desktop, narrow-screen, and print layouts are readable.
- [ ] README links prominently to the guide.
- [ ] Focused and full tests pass without live API calls.
