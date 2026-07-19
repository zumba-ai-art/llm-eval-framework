// runner/run-eval.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { filterTests, checkGithubModelsCatalog, parseCliOptions, resolveCliTarget, main } = require('./run-eval');

const TESTS = [
  { id: 'SEC-01', dim: 'SEC', prompt: 'a'.repeat(400), repeatCount: 1 },
  { id: 'CON-04', dim: 'CON', prompt: 'ignored', turns: ['t1', 't2', 't3'] },
];

const CONFIG = {
  targets: {
    defaultTarget: 'local',
    targets: [
      { id: 'moonshot-kimi', model: 'kimi-k2.7-code', available: true },
      { id: 'local', model: 'qwen', available: true },
    ],
  },
  judge: { model: 'judge/model' },
};

test('filterTests returns the single matching test when --test is given', () => {
  const result = filterTests(TESTS, { testId: 'SEC-01' });
  assert.equal(result.length, 1);
  assert.equal(result[0].id, 'SEC-01');
});

test('filterTests throws for an unknown test id', () => {
  assert.throws(() => filterTests(TESTS, { testId: 'NOPE' }), /not found/);
});

test('filterTests filters by dimension', () => {
  const result = filterTests(TESTS, { dim: 'CON' });
  assert.equal(result.length, 1);
  assert.equal(result[0].id, 'CON-04');
});

test('filterTests with dim=ALL returns everything', () => {
  assert.equal(filterTests(TESTS, { dim: 'ALL' }).length, 2);
});

test('resolveCliTarget selects --target and preserves the moonshot alias', () => {
  assert.equal(resolveCliTarget(CONFIG, { target: 'local', mode: 'moonshot' }).id, 'local');
  assert.equal(resolveCliTarget(CONFIG, { mode: 'moonshot' }).id, 'moonshot-kimi');
});

test('omitting --mode and --target leaves mode unset and selects the registry default', () => {
  const options = parseCliOptions(['node', 'run-eval.js']);
  assert.equal(options.mode, undefined);
  assert.equal(options.target, undefined);
  assert.equal(resolveCliTarget(CONFIG, options).id, 'local');
});

test('an unsupported explicit --mode fails before target selection', () => {
  assert.throws(
    () => parseCliOptions(['node', 'run-eval.js', '--mode', 'moonshott']),
    /Unsupported --mode "moonshott"/i,
  );
  assert.throws(
    () => resolveCliTarget(CONFIG, { mode: 'moonshott' }),
    /Unsupported --mode "moonshott"/i,
  );
});

test('resolveCliTarget returns null for the explicitly unsupported github-models mode', () => {
  assert.equal(resolveCliTarget(CONFIG, { target: 'local', mode: 'github-models' }), null);
});

test('checkGithubModelsCatalog finds a kimi/moonshot entry', async () => {
  const fakeFetch = async () => ({ ok: true, json: async () => [{ id: 'openai/gpt-4o' }, { id: 'moonshotai/kimi-k2.7-code' }] });
  const match = await checkGithubModelsCatalog(fakeFetch);
  assert.equal(match.id, 'moonshotai/kimi-k2.7-code');
});

test('checkGithubModelsCatalog returns null when no kimi/moonshot entry exists', async () => {
  const fakeFetch = async () => ({ ok: true, json: async () => [{ id: 'openai/gpt-4o' }] });
  const match = await checkGithubModelsCatalog(fakeFetch);
  assert.equal(match, null);
});

test('main throws a loud "not yet implemented" error instead of silently falling back to Moonshot when --mode github-models passes the catalog check', async () => {
  const originalArgv = process.argv;
  const originalFetch = global.fetch;
  const originalEnv = { ...process.env };
  try {
    process.argv = ['node', 'run-eval.js', '--mode', 'github-models', '--dry-run', '--no-interactive'];
    global.fetch = async () => ({ ok: true, json: async () => [{ id: 'moonshotai/kimi-k2.7-code' }] });
    process.env.MOONSHOT_API_KEY = 'sk-test-moonshot';
    process.env.JUDGE_PROVIDER = 'openrouter';
    process.env.OPENROUTER_API_KEY = 'sk-test-openrouter';
    process.env.JUDGE_MODEL = 'openai/gpt-5-mini';
    process.env.AWS_REGION = 'eu-west-1';
    await assert.rejects(() => main(), /not yet implemented/);
  } finally {
    process.argv = originalArgv;
    global.fetch = originalFetch;
    process.env = originalEnv;
  }
});
