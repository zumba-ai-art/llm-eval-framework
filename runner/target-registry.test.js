const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadTargetRegistry, selectTarget, sanitizeRegistry } = require('./target-registry');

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

test('rejects endpoint credentials, query strings, and fragments', async (t) => {
  const cases = [
    ['username', 'https://user@models.example/v1', /must not include credentials/i],
    ['password', 'https://user:secret@models.example/v1', /must not include credentials/i],
    ['query', 'https://models.example/v1?tenant=salt', /must not include a query/i],
    ['fragment', 'https://models.example/v1#production', /must not include a fragment/i],
  ];
  for (const [name, endpoint, message] of cases) {
    await t.test(name, async () => {
      await assert.rejects(() => loadTargetRegistry({ filePath: writeRegistry({
        defaultTarget: 'a', targets: [profile({ id: 'a', endpoint })],
      }), env: {}, secretsClient: null }), message);
    });
  }
});

test('reports malformed and relative endpoints with the target id and absolute HTTP(S) constraint', async (t) => {
  for (const [name, endpoint] of [
    ['malformed', 'not a URL'],
    ['relative', '/v1/chat/completions'],
  ]) {
    await t.test(name, async () => {
      await assert.rejects(() => loadTargetRegistry({ filePath: writeRegistry({
        defaultTarget: 'a', targets: [profile({ id: 'a', endpoint })],
      }), env: {}, secretsClient: null }), /Target "a" endpoint must be an absolute HTTP or HTTPS URL/i);
    });
  }
});

test('rejects optional profile fields unless they are non-empty strings when present', async (t) => {
  const cases = [
    ['apiKeyEnv number', { apiKeyEnv: 42 }],
    ['apiKeyEnv blank', { apiKeyEnv: '  ' }],
    ['dataRoutingNote boolean', { dataRoutingNote: false }],
    ['dataRoutingNote blank', { dataRoutingNote: '' }],
    ['governanceProfile array', { governanceProfile: [] }],
    ['governanceProfile blank', { governanceProfile: '\t' }],
  ];
  for (const [name, overrides] of cases) {
    await t.test(name, async () => {
      const field = Object.keys(overrides)[0];
      await assert.rejects(() => loadTargetRegistry({ filePath: writeRegistry({
        defaultTarget: 'a', targets: [profile({ id: 'a', ...overrides })],
      }), env: {}, secretsClient: null }), new RegExp(`${field}.*non-empty string`, 'i'));
    });
  }
});

test('rejects an invalid default target id', async () => {
  await assert.rejects(() => loadTargetRegistry({ filePath: writeRegistry({
    defaultTarget: 'missing', targets: [profile({ id: 'a' })],
  }), env: {}, secretsClient: null }), /invalid default target "missing"/i);
});

test('rejects invalid generation and pricing numbers', async (t) => {
  const cases = [
    ['temperature type', { temperature: '0' }, /invalid temperature/i],
    ['temperature range', { temperature: -0.1 }, /invalid temperature/i],
    ['input price', { inputPricePerM: -1 }, /invalid inputPricePerM/i],
    ['output price', { outputPricePerM: '2' }, /invalid outputPricePerM/i],
    ['maxTokens zero', { maxTokens: 0 }, /invalid maxTokens/i],
    ['maxTokens fractional', { maxTokens: 1.5 }, /invalid maxTokens/i],
  ];
  for (const [name, overrides, message] of cases) {
    await t.test(name, async () => {
      await assert.rejects(() => loadTargetRegistry({ filePath: writeRegistry({
        defaultTarget: 'a', targets: [profile({ id: 'a', ...overrides })],
      }), env: {}, secretsClient: null }), message);
    });
  }
});

test('rejects an identical target and judge model after trimming and case normalization', async () => {
  const registry = await loadTargetRegistry({ filePath: writeRegistry({
    defaultTarget: 'same', targets: [profile({ id: 'same', model: '  OpenAI/GPT-5  ' })],
  }), env: {}, secretsClient: null });
  assert.throws(() => selectTarget(registry, 'same', ' openai/gpt-5 '), /cannot evaluate itself/i);
});
