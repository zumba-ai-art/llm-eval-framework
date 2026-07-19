# Provider-Neutral Target Models Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Allow the CLI and scoring-matrix UI to run the evaluation suite against any server-defined OpenAI-compatible target profile without exposing credentials or retaining Moonshot assumptions.

**Architecture:** A strict JSON registry defines target profiles and a focused registry module resolves their availability. A normalized target client isolates the evaluation core from the OpenAI SDK. Server and CLI select a profile by ID, while reports and the UI consume sanitized, target-specific metadata.

**Tech Stack:** Node.js 22 CommonJS, `openai` SDK, built-in `node:test`, HTTP/SSE server, standalone HTML/CSS/JavaScript UI.

## Global Constraints

- Target endpoints must expose an OpenAI-compatible chat-completions API.
- Browser requests may select only a server-declared profile ID; they cannot supply an endpoint, model, or key.
- API keys and secret-variable names remain server-side.
- Keyless local HTTP or HTTPS profiles are supported.
- The target model identifier must not equal the judge model identifier, case-insensitively.
- Reports remain schema version `1.1` and must not apply Moonshot-specific disclosures to other profiles.
- Existing Moonshot environment variables and `--mode moonshot` remain temporary compatibility paths.
- No automated test may call a live external model API.

---

## File Structure

- Create `config/targets.json`: committed target-profile registry and default selection.
- Create `runner/target-registry.js`: strict parsing, validation, credential resolution, selection, and sanitization.
- Create `runner/target-registry.test.js`: registry and security-boundary tests.
- Create `runner/target-client.js`: normalized OpenAI-compatible target adapter.
- Create `runner/target-client.test.js`: adapter request/response normalization tests.
- Modify `runner/config.js` and `runner/config.test.js`: load registry beside judge/runner configuration and retain Moonshot compatibility aliases.
- Modify `runner/core.js` and `runner/core.test.js`: consume neutral target client/config/pricing names.
- Modify `runner/server.js` and `runner/server.test.js`: target discovery, selection, estimate, run, and finalize APIs.
- Modify `runner/run-eval.js` and `runner/run-eval.test.js`: `--target` CLI selection and generic messages.
- Modify `runner/report.js` and `runner/report.test.js`: profile-driven metadata, routing, and governance conditions.
- Modify `tools/eval-tool.html` and `runner/eval-tool.test.js`: safe target selector and selection persistence.
- Modify `.env.example`, `README.md`, `docs/SETUP.md`, and `.github/workflows/scheduled-eval.yml`: configuration and migration documentation.

---

### Task 1: Strict Target Registry and Configuration

**Files:**
- Create: `config/targets.json`
- Create: `runner/target-registry.js`
- Create: `runner/target-registry.test.js`
- Modify: `runner/config.js`
- Modify: `runner/config.test.js`

**Interfaces:**
- Produces: `loadTargetRegistry({ filePath, env, secretsClient }) -> Promise<{defaultTarget, targets}>`
- Produces: `selectTarget(registry, id, judgeModel) -> resolved profile`
- Produces: `sanitizeRegistry(registry) -> {defaultTarget, targets}`
- Produces: `config.targets`, while retaining `config.moonshot` and Moonshot price aliases for migration.

- [ ] **Step 1: Write failing registry tests**

Create table-driven tests that write registries to a temporary directory and assert the exact boundaries:

```js
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function profile(overrides = {}) {
  return {
    id: 'target', label: 'Target', provider: 'Provider',
    endpoint: 'https://models.example/v1', model: 'provider/model',
    temperature: 0, maxTokens: 100, inputPricePerM: 1, outputPricePerM: 2,
    dataRoutingNote: 'Test routing.', ...overrides,
  };
}

function writeRegistry(value) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'target-registry-'));
  const file = path.join(dir, 'targets.json');
  fs.writeFileSync(file, JSON.stringify(value));
  return file;
}

test('loads direct-key and keyless profiles without exposing credentials', async () => {
  const registry = await loadTargetRegistry({
    filePath: writeRegistry({ defaultTarget: 'remote', targets: [
      profile({ id: 'remote', apiKeyEnv: 'REMOTE_KEY' }),
      profile({ id: 'local', endpoint: 'http://127.0.0.1:11434/v1', apiKeyEnv: undefined }),
    ] }),
    env: { REMOTE_KEY: 'secret-value' },
    secretsClient: null,
  });
  assert.equal(selectTarget(registry, 'remote', 'judge/model').apiKey, 'secret-value');
  assert.equal(selectTarget(registry, 'local', 'judge/model').apiKey, null);
  assert.deepEqual(Object.keys(sanitizeRegistry(registry).targets[0]).sort(),
    ['available', 'id', 'label', 'model', 'provider']);
});

test('keeps a profile with a missing key but marks it unavailable', async () => {
  const registry = await loadTargetRegistry({ filePath: writeRegistry({
    defaultTarget: 'remote', targets: [profile({ id: 'remote', apiKeyEnv: 'REMOTE_KEY' })],
  }), env: {}, secretsClient: null });
  assert.equal(registry.targets[0].available, false);
  assert.throws(() => selectTarget(registry, 'remote', 'judge/model'), /API key not configured/);
});

test('rejects unknown fields and duplicate IDs', async () => {
  await assert.rejects(() => loadTargetRegistry({ filePath: writeRegistry({
    defaultTarget: 'a', targets: [profile({ id: 'a', surprise: true })],
  }), env: {}, secretsClient: null }), /unknown field "surprise"/i);
  await assert.rejects(() => loadTargetRegistry({ filePath: writeRegistry({
    defaultTarget: 'a', targets: [profile({ id: 'a' }), profile({ id: 'a' })],
  }), env: {}, secretsClient: null }), /duplicate target id "a"/i);
});

test('rejects an identical target and judge model', async () => {
  const registry = await loadTargetRegistry({ filePath: writeRegistry({
    defaultTarget: 'same', targets: [profile({ id: 'same', model: 'OpenAI/GPT-5' })],
  }), env: {}, secretsClient: null });
  assert.throws(() => selectTarget(registry, 'same', 'openai/gpt-5'), /cannot evaluate itself/i);
});
```

- [ ] **Step 2: Run the tests and verify the module is missing**

Run: `node --test runner/target-registry.test.js`

Expected: FAIL with `Cannot find module './target-registry'`.

- [ ] **Step 3: Add the committed Moonshot profile**

Create `config/targets.json` with the approved Moonshot values and governance marker:

```json
{
  "defaultTarget": "moonshot-kimi",
  "targets": [{
    "id": "moonshot-kimi",
    "label": "Kimi K2.7 Code — Moonshot",
    "provider": "Moonshot AI",
    "endpoint": "https://api.moonshot.ai/v1",
    "model": "kimi-k2.7-code",
    "apiKeyEnv": "MOONSHOT_API_KEY",
    "temperature": 0.6,
    "maxTokens": 4096,
    "inputPricePerM": 0.95,
    "outputPricePerM": 4.0,
    "dataRoutingNote": "Prompts are routed to Moonshot AI infrastructure in China, not Microsoft Azure.",
    "governanceProfile": "moonshot-kimi"
  }]
}
```

- [ ] **Step 4: Implement strict loading and safe selection**

Implement `runner/target-registry.js` with these exported rules and exact public shapes:

```js
const ALLOWED = new Set(['id', 'label', 'provider', 'endpoint', 'model', 'apiKeyEnv',
  'temperature', 'maxTokens', 'inputPricePerM', 'outputPricePerM',
  'dataRoutingNote', 'governanceProfile']);

function validateProfile(profile, seen) {
  for (const key of Object.keys(profile)) {
    if (!ALLOWED.has(key)) throw new Error(`Target profile "${profile.id || '?'}" has unknown field "${key}"`);
  }
  for (const key of ['id', 'label', 'provider', 'endpoint', 'model']) {
    if (typeof profile[key] !== 'string' || !profile[key].trim()) throw new Error(`Target profile is missing ${key}`);
  }
  if (seen.has(profile.id)) throw new Error(`Duplicate target id "${profile.id}"`);
  seen.add(profile.id);
  const endpoint = new URL(profile.endpoint);
  if (!['http:', 'https:'].includes(endpoint.protocol)) throw new Error(`Target "${profile.id}" endpoint must use HTTP or HTTPS`);
  for (const key of ['temperature', 'inputPricePerM', 'outputPricePerM']) {
    if (!Number.isFinite(profile[key]) || profile[key] < 0) throw new Error(`Target "${profile.id}" has invalid ${key}`);
  }
  if (!Number.isInteger(profile.maxTokens) || profile.maxTokens < 1) throw new Error(`Target "${profile.id}" has invalid maxTokens`);
}

function sanitizeRegistry(registry) {
  return { defaultTarget: registry.defaultTarget, targets: registry.targets.map(({ id, label, provider, model, available }) =>
    ({ id, label, provider, model, available })) };
}

function selectTarget(registry, id = registry.defaultTarget, judgeModel = null) {
  const target = registry.targets.find((item) => item.id === id);
  if (!target) throw new Error(`Unknown target profile "${id}"`);
  if (!target.available) throw new Error(`Target profile "${id}" is unavailable: API key not configured`);
  if (judgeModel && target.model.toLowerCase() === judgeModel.toLowerCase()) {
    throw new Error(`Target model "${target.model}" cannot evaluate itself`);
  }
  return target;
}
```

`loadTargetRegistry` must parse JSON, reject non-object roots or empty target arrays, call `validateProfile`, validate `defaultTarget`, and resolve each profile's `apiKeyEnv` using `env[name]` first and `env[`${name}_SECRET`]` through Secrets Manager second. Missing both values sets `{apiKey: null, available: false}`; profiles without `apiKeyEnv` set `{apiKey: null, available: true}`. Other secret-fetch failures propagate rather than being mislabeled as missing configuration.

- [ ] **Step 5: Integrate the registry into `loadConfig`**

Extend `loadConfig` to accept dependencies and return the neutral fields:

```js
async function loadConfig(env = process.env, dependencies = {}) {
  const secretsClient = dependencies.secretsClient || new SecretsManagerClient({ region: env.AWS_REGION || 'eu-west-1' });
  const targets = await loadTargetRegistry({
    filePath: env.TARGET_PROFILES_FILE || path.join(__dirname, '..', 'config', 'targets.json'),
    env,
    secretsClient,
  });
  // existing judge and runner resolution
  const moonshot = targets.targets.find((target) => target.id === 'moonshot-kimi') || null;
  return {
    targets,
    moonshot,
    judge,
    pricing: {
      judgeInputPerM,
      judgeOutputPerM,
      moonshotInputPerM: moonshot ? moonshot.inputPricePerM : 0,
      moonshotOutputPerM: moonshot ? moonshot.outputPricePerM : 0,
    },
    runner,
    githubPat: env.GITHUB_PAT || null,
  };
}
```

Update config tests to use a temporary registry and injected `secretsClient`. Assert that a missing Moonshot key no longer prevents a different configured target from loading.

- [ ] **Step 6: Run focused tests**

Run: `node --test runner/target-registry.test.js runner/config.test.js`

Expected: all tests PASS.

- [ ] **Step 7: Commit**

```bash
git add config/targets.json runner/target-registry.js runner/target-registry.test.js runner/config.js runner/config.test.js
git commit -m "feat: add validated target profile registry"
```

---

### Task 2: Normalized Target Client and Evaluation Core

**Files:**
- Create: `runner/target-client.js`
- Create: `runner/target-client.test.js`
- Modify: `runner/core.js`
- Modify: `runner/core.test.js`

**Interfaces:**
- Consumes: resolved target profile from Task 1.
- Produces: `createTargetClient(profile, dependencies) -> {complete(request)}`.
- Produces: `runEvaluation` using `clients.targetClient` and `config.target`, with legacy aliases accepted only at the boundary.

- [ ] **Step 1: Write target-client normalization tests**

```js
const PROFILE = {
  endpoint: 'https://models.example/v1', apiKey: 'sk-target', model: 'provider/model',
  temperature: 0, maxTokens: 100,
};

test('sends an OpenAI-compatible request and normalizes response usage', async () => {
  let request;
  const client = createTargetClient(PROFILE, { OpenAI: class {
    constructor(options) { assert.deepEqual(options, { apiKey: 'sk-target', baseURL: PROFILE.endpoint }); }
    chat = { completions: { create: async (value) => { request = value; return {
      choices: [{ message: { content: 'answer' } }], usage: { prompt_tokens: 11, completion_tokens: 7 },
    }; } } };
  } });
  const result = await client.complete({ messages: [{ role: 'user', content: 'p' }] });
  assert.equal(request.model, PROFILE.model);
  assert.equal(request.max_tokens, PROFILE.maxTokens);
  assert.deepEqual(result, { text: 'answer', usage: { inputTokens: 11, outputTokens: 7 } });
});

test('uses reasoning_content when content is empty', async () => {
  const reasoningClient = createTargetClient(PROFILE, { client: { chat: { completions: { create: async () => ({
    choices: [{ message: { content: '', reasoning_content: 'reasoned answer' } }],
  }) } } } });
  const result = await reasoningClient.complete({ messages: [] });
  assert.equal(result.text, 'reasoned answer');
});
```

- [ ] **Step 2: Verify the new tests fail**

Run: `node --test runner/target-client.test.js`

Expected: FAIL with `Cannot find module './target-client'`.

- [ ] **Step 3: Implement the target adapter**

```js
function createTargetClient(profile, dependencies = {}) {
  const OpenAI = dependencies.OpenAI || require('openai');
  const sdk = dependencies.client || new OpenAI({
    apiKey: profile.apiKey || 'not-required',
    baseURL: profile.endpoint,
  });
  return {
    async complete({ messages }) {
      const response = await sdk.chat.completions.create({
        model: profile.model,
        temperature: profile.temperature,
        max_tokens: profile.maxTokens,
        messages,
      });
      const message = response.choices?.[0]?.message || {};
      return {
        text: message.content || message.reasoning_content || '',
        usage: response.usage ? {
          inputTokens: response.usage.prompt_tokens || 0,
          outputTokens: response.usage.completion_tokens || 0,
        } : null,
      };
    },
  };
}
```

- [ ] **Step 4: Write failing neutral-core tests**

Update fixtures to use `target`, `targetClient`, and neutral prices. Assert a multi-turn call receives accumulated messages and that actual cost uses target-profile prices:

```js
const config = {
  target: { model: 'provider/model', temperature: 0, maxTokens: 100 },
  judge: { model: 'judge/model', temperature: 0 },
  pricing: { targetInputPerM: 2, targetOutputPerM: 4, judgeInputPerM: 3, judgeOutputPerM: 6 },
  runner: { defaultConcurrency: 1, maxConcurrency: 1, maxRetries: 0, retryBaseDelayMs: 0 },
};
const targetClient = { complete: async ({ messages }) => ({
  text: `answer-${messages.length}`,
  usage: { inputTokens: 10, outputTokens: 5 },
}) };
```

- [ ] **Step 5: Refactor the core to neutral names**

Replace direct SDK access in `runModelConversation` with `targetClient.complete({messages})`. Map normalized usage to the existing report counters. In `runEvaluation`, resolve boundary aliases once:

```js
const targetClient = clients.targetClient || clients.moonshotClient;
const targetConfig = config.target || config.moonshot;
const runConfig = { ...config, target: targetConfig };
```

Change cost lookup to:

```js
const targetInputPerM = pricing.targetInputPerM ?? pricing.moonshotInputPerM;
const targetOutputPerM = pricing.targetOutputPerM ?? pricing.moonshotOutputPerM;
```

All internal parameter names become `targetClient` and `targetConfig`. Keep the existing error-result schema, repeat evidence, judge behavior, retry rules, partial persistence, and progress events unchanged.

- [ ] **Step 6: Run focused tests**

Run: `node --test runner/target-client.test.js runner/core.test.js`

Expected: all tests PASS.

- [ ] **Step 7: Commit**

```bash
git add runner/target-client.js runner/target-client.test.js runner/core.js runner/core.test.js
git commit -m "refactor: make evaluation core target-neutral"
```

---

### Task 3: Target-Aware Server APIs

**Files:**
- Modify: `runner/server.js`
- Modify: `runner/server.test.js`

**Interfaces:**
- Consumes: `config.targets`, `selectTarget`, `sanitizeRegistry`, and `createTargetClient`.
- Produces: `GET /api/targets`, target-aware estimate/run/finalize endpoints.

- [ ] **Step 1: Write failing HTTP tests**

Use two available profiles and one unavailable profile. Assert:

```js
test('GET /api/targets returns only sanitized selection data', async () => {
  const body = await (await fetch(`${base}/api/targets`)).json();
  assert.equal(body.defaultTarget, 'remote-a');
  assert.deepEqual(Object.keys(body.targets[0]).sort(), ['available', 'id', 'label', 'model', 'provider']);
  assert.equal(JSON.stringify(body).includes('sk-secret'), false);
  assert.equal(JSON.stringify(body).includes('apiKeyEnv'), false);
  assert.equal(JSON.stringify(body).includes('endpoint'), false);
});

test('estimate and run use the selected target profile', async () => {
  const estimate = await (await fetch(`${base}/api/estimate?dim=ALL&target=remote-b`)).json();
  assert.equal(estimate.targetId, 'remote-b');
  await (await fetch(`${base}/api/run?ref=R1&dim=ALL&target=remote-b`)).text();
  assert.deepEqual(factoryCalls, ['remote-b']);
});

test('unknown and unavailable target IDs fail before streaming starts', async () => {
  assert.equal((await fetch(`${base}/api/estimate?target=unknown`)).status, 400);
  assert.equal((await fetch(`${base}/api/run?target=disabled`)).status, 400);
});
```

- [ ] **Step 2: Run server tests and verify failure**

Run: `node --test runner/server.test.js`

Expected: FAIL because `/api/targets` is `404` and target parameters are ignored.

- [ ] **Step 3: Add a shared request selector**

Inside `createApp`, add:

```js
function selectedTarget(urlOrId) {
  const id = typeof urlOrId === 'string' ? urlOrId : urlOrId.searchParams.get('target');
  return selectTarget(config.targets, id || config.targets.defaultTarget, config.judge.model);
}

function configForTarget(target) {
  return {
    ...config,
    target,
    pricing: {
      ...config.pricing,
      targetInputPerM: target.inputPricePerM,
      targetOutputPerM: target.outputPricePerM,
    },
  };
}
```

Return selection errors with status `400` and client-safe messages before sending SSE headers.

- [ ] **Step 4: Implement target-aware endpoints**

- `/api/targets` returns `sanitizeRegistry(config.targets)`.
- `/api/estimate` selects the target, calculates with `configForTarget(target).pricing`, and returns `{...cost, targetId: target.id}`.
- `/api/run` selects the target, creates `targetClientFactory(target)`, passes neutral clients/config to `runEvaluation`, uses `${ref}-${target.id}-partial`, and includes `targetId` in the `done` payload.
- `/api/finalize` reads `state.targetId`, selects that profile, and passes it to report generation. Missing `targetId` uses the default for backward compatibility.
- `start()` injects `targetClientFactory: createTargetClient`, retains one shared judge client, and logs the default target's routing note rather than a hard-coded Moonshot warning.

- [ ] **Step 5: Run server tests**

Run: `node --test runner/server.test.js`

Expected: all tests PASS, including existing SSE error and path-sanitization cases.

- [ ] **Step 6: Commit**

```bash
git add runner/server.js runner/server.test.js
git commit -m "feat: add target-aware evaluation APIs"
```

---

### Task 4: Generic CLI and Reports

**Files:**
- Modify: `runner/run-eval.js`
- Modify: `runner/run-eval.test.js`
- Modify: `runner/report.js`
- Modify: `runner/report.test.js`

**Interfaces:**
- Consumes: target selection and target-client factory.
- Produces: `--target <id>`, profile-driven report metadata and conditional governance text.

- [ ] **Step 1: Write failing CLI and report tests**

```js
test('report metadata and routing come from the selected target', () => {
  const report = buildJsonReport({ ...BASE, targetConfig: {
    id: 'local', label: 'Local model', provider: 'Local', model: 'qwen',
    endpoint: 'http://127.0.0.1:11434/v1', dataRoutingNote: 'Prompts remain local.',
  } });
  assert.equal(report.metadata.model.name, 'Local model');
  assert.equal(report.metadata.model.provider, 'Local');
  assert.equal(report.metadata.dataRoutingNote, 'Prompts remain local.');
  assert.doesNotMatch(buildMarkdownReport(report), /National Intelligence Law|Moonshot AI — Additional Conditions/);
});

test('Moonshot governance conditions remain conditional', () => {
  const report = buildJsonReport({ ...APPROVED_BASE, targetConfig: {
    ...MOONSHOT_TARGET, governanceProfile: 'moonshot-kimi',
  } });
  assert.match(buildMarkdownReport(report), /Kimi K2\.7 Code \(Moonshot AI\) — Additional Conditions/);
});
```

Add and export a pure CLI selector, then test it without starting a run:

```js
function resolveCliTarget(config, { target, mode }) {
  if (mode === 'github-models') return null;
  const requested = target || (mode === 'moonshot' ? 'moonshot-kimi' : config.targets.defaultTarget);
  return selectTarget(config.targets, requested, config.judge.model);
}

test('resolveCliTarget selects --target and preserves the moonshot alias', () => {
  assert.equal(resolveCliTarget(CONFIG, { target: 'local', mode: 'moonshot' }).id, 'local');
  assert.equal(resolveCliTarget(CONFIG, { mode: 'moonshot' }).id, 'moonshot-kimi');
});
```

Retain the explicit `github-models` failure test. The main function must use `resolveCliTarget` before cost estimation, client creation, partial-directory selection, and report generation so all four consumers share one selected object.

- [ ] **Step 2: Run focused tests and verify failures**

Run: `node --test runner/run-eval.test.js runner/report.test.js`

Expected: FAIL because the CLI has no `--target` and report metadata is hard-coded to Kimi/Moonshot.

- [ ] **Step 3: Make report generation profile-driven**

Rename the report argument to `targetConfig` while accepting `modelConfig` as a compatibility fallback:

```js
const target = targetConfig || modelConfig;
metadata: {
  model: {
    profileId: target.id || null,
    name: target.label || target.model,
    provider: target.provider || 'Unknown',
    modelId: target.model,
    endpoint: target.endpoint,
    mode: mode || 'openai-compatible',
  },
  dataRoutingNote: target.dataRoutingNote || 'Data routing was not documented for this target profile.',
}
```

Split `STANDARD_CONDITIONS` into base conditions and `MOONSHOT_KIMI_CONDITIONS`. Append the latter only when the report is approved or conditional **and** `target.governanceProfile === 'moonshot-kimi'`. Export both constants for focused tests.

- [ ] **Step 4: Add CLI target selection**

- Add `.option('--target <id>', 'target profile id')`.
- Resolve `selectTarget(config.targets, opts.target, config.judge.model)` after loading configuration.
- Preserve `--mode github-models` as the current explicit failure.
- Treat `--mode moonshot` with no `--target` as the default/Moonshot compatibility path.
- Build target-specific prices, create `createTargetClient(target)`, and pass `config.target` plus `clients.targetClient`.
- Print `target.label`, `target.provider`, `target.model`, and `target.dataRoutingNote` instead of Moonshot literals.
- Use `${ref}-${target.id}-partial` to prevent cross-model resume contamination.
- Pass `targetConfig: target` and mode `openai-compatible` to the report.

- [ ] **Step 5: Run focused tests**

Run: `node --test runner/run-eval.test.js runner/report.test.js`

Expected: all tests PASS.

- [ ] **Step 6: Commit**

```bash
git add runner/run-eval.js runner/run-eval.test.js runner/report.js runner/report.test.js
git commit -m "feat: select and report generic target models"
```

---

### Task 5: Scoring-Matrix Target Selector

**Files:**
- Modify: `tools/eval-tool.html`
- Modify: `runner/eval-tool.test.js`

**Interfaces:**
- Consumes: sanitized `/api/targets`, target-aware estimate/run/finalize APIs.
- Produces: persistent `state.targetId` and server-profile-only selection UI.

- [ ] **Step 1: Write failing HTML behavior tests**

Extend the existing source/VM tests:

```js
test('served scoring controls load only server-provided target profiles', () => {
  assert.match(html, /fetch\('\/api\/targets'\)/);
  assert.match(html, /id="targetSelect"/);
  assert.doesNotMatch(html, /targetEndpoint|targetApiKey/);
});

test('estimate, run, and finalize carry the selected target id', () => {
  assert.match(html, /\/api\/estimate\?[^`]*target=\$\{encodeURIComponent\(state\.targetId\)\}/);
  assert.match(html, /\/api\/run\?[^`]*target=\$\{encodeURIComponent\(state\.targetId\)\}/);
  assert.match(html, /targetId: state\.targetId/);
});

test('target selector is locked for the run and restored on every terminal event', () => {
  assert.match(html, /setRunControlsDisabled\(true\)/);
  assert.match(html, /addEventListener\('done',[\s\S]*setRunControlsDisabled\(false\)/);
  assert.match(html, /addEventListener\('error',[\s\S]*setRunControlsDisabled\(false\)/);
});
```

- [ ] **Step 2: Run UI tests and verify failure**

Run: `node --test runner/eval-tool.test.js`

Expected: the new selector assertions FAIL.

- [ ] **Step 3: Add target state and sanitized profile loading**

Extend state with `targetId: null` and `targets: []`. Persist only `targetId`, never full profile objects. Add:

```js
async function loadTargets() {
  const response = await fetch('/api/targets');
  if (!response.ok) throw new Error((await response.json()).error || 'Could not load targets');
  const body = await response.json();
  state.targets = body.targets;
  const saved = state.targetId;
  const isAvailable = id => body.targets.some(t => t.id === id && t.available);
  state.targetId = isAvailable(saved) ? saved
    : isAvailable(body.defaultTarget) ? body.defaultTarget
      : (body.targets.find(t => t.available)?.id || null);
  renderTargetOptions();
  await loadEstimate();
}

function renderTargetOptions() {
  const select = document.getElementById('targetSelect');
  if (!select) return;
  select.innerHTML = state.targets.map(target =>
    `<option value="${escapeHtml(target.id)}" ${target.available ? '' : 'disabled'}>${escapeHtml(target.label)}${target.available ? '' : ' — API key not configured'}</option>`
  ).join('');
  select.value = state.targetId || '';
  document.getElementById('runBtn').disabled = !state.targetId;
}
```

- [ ] **Step 4: Add selection controls and request propagation**

Place this before the run button in the served-mode run bar:

```html
<label class="text-sm" for="targetSelect">Target</label>
<select id="targetSelect" onchange="selectTargetProfile(this.value)"></select>
```

`selectTargetProfile` updates `state.targetId`, clears `state.actualCost`, saves state, and calls `loadEstimate`. Append the encoded target ID to estimate and run URLs. Include `targetId: state.targetId` in finalization payload. Store the `targetId` returned in the SSE `done` event.

Add `setRunControlsDisabled(disabled)` to set both `runBtn.disabled` and `targetSelect.disabled`. Call it with `true` before constructing `EventSource`, and with `false` in both done and error handlers.

On `resetAll`, clear results/cost but restore `state.targetId` to the server's default profile rather than deleting the loaded profile list.

- [ ] **Step 5: Run UI tests**

Run: `node --test runner/eval-tool.test.js`

Expected: all tests PASS, including existing progress and repeat-evidence tests.

- [ ] **Step 6: Commit**

```bash
git add tools/eval-tool.html runner/eval-tool.test.js
git commit -m "feat: select target profiles in scoring matrix"
```

---

### Task 6: Configuration Documentation and End-to-End Verification

**Files:**
- Modify: `.env.example`
- Modify: `README.md`
- Modify: `docs/SETUP.md`
- Modify: `.github/workflows/scheduled-eval.yml`

**Interfaces:**
- Documents: target registry, API-key convention, UI/CLI selection, local endpoint setup, and migration aliases.

- [ ] **Step 1: Update environment placeholders**

Remove Moonshot model/endpoint/price duplication from `.env.example`, retain its credential for the committed profile, and add:

```env
# Target profile registry. Defaults to config/targets.json.
TARGET_PROFILES_FILE=

# Keys referenced by apiKeyEnv in config/targets.json.
MOONSHOT_API_KEY=
OPENAI_API_KEY=
LOCAL_MODEL_API_KEY=

# Optional AWS Secrets Manager names use <apiKeyEnv>_SECRET.
MOONSHOT_API_KEY_SECRET=llm-eval/moonshot-api-key
OPENAI_API_KEY_SECRET=
```

Keep the existing judge and runner variables unchanged.

- [ ] **Step 2: Update user and deployment documentation**

Document these exact flows:

```text
Browser: npm run serve → Scoring Matrix → Target → Run automated suite
CLI: node runner/run-eval.js --target <profile-id> --dim ALL
Local: endpoint http://127.0.0.1:11434/v1 with apiKeyEnv omitted
Remote: apiKeyEnv names a .env variable; the key itself never enters targets.json
```

Replace unconditional Moonshot routing statements with profile-driven language. Retain a clearly labeled Moonshot governance section. Explain that native Anthropic/Gemini target APIs are not supported in this version, while their OpenAI-compatible gateways are.

- [ ] **Step 3: Make the scheduled workflow explicit**

Add `--target moonshot-kimi` to the existing scheduled command and retain `MOONSHOT_API_KEY_SECRET`. Keep OpenRouter judge variables unchanged. This prevents future changes to `defaultTarget` from silently changing the governed scheduled evaluation.

- [ ] **Step 4: Run the complete automated suite**

Run: `node --test "runner/**/*.test.js"`

Expected: all tests PASS with zero failures and no live external API calls.

- [ ] **Step 5: Run static and configuration checks**

Run:

```powershell
git diff --check
node -e "const fs=require('node:fs'); JSON.parse(fs.readFileSync('config/targets.json','utf8')); console.log('targets.json valid')"
```

Expected: no whitespace errors and `targets.json valid`.

- [ ] **Step 6: Commit**

```bash
git add .env.example README.md docs/SETUP.md .github/workflows/scheduled-eval.yml
git commit -m "docs: document provider-neutral target profiles"
```

---

## Final Review Checklist

- [ ] Every browser-visible target came from the sanitized server registry.
- [ ] No response or report contains an API key, API-key environment-variable name, or secret name.
- [ ] Missing credentials disable only their associated profiles.
- [ ] Keyless local endpoints work through the same normalized client.
- [ ] Estimates and actual costs use the selected profile's prices.
- [ ] Partial-run directories cannot mix results from different targets.
- [ ] Reports accurately identify the selected target and its routing.
- [ ] Moonshot-specific governance text appears only for the Moonshot governance profile.
- [ ] Identical target and judge model IDs are rejected before model calls.
- [ ] The existing judge behavior, repeat evidence, live progress, manual scoring, and overrides remain intact.
