// runner/config.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveSecret, loadConfig } = require('./config');

test('resolveSecret returns the direct env value without touching Secrets Manager', async () => {
  const value = await resolveSecret('MOONSHOT_API_KEY', {
    envValue: 'sk-local-dev',
    envSecretNameValue: undefined,
    secretsClient: { send: async () => { throw new Error('should not be called'); } },
  });
  assert.equal(value, 'sk-local-dev');
});

test('resolveSecret fetches from Secrets Manager when only the secret name is set', async () => {
  const fakeClient = {
    send: async (command) => {
      assert.equal(command.input.SecretId, 'llm-eval/moonshot-api-key');
      return { SecretString: 'sk-from-aws' };
    },
  };
  const value = await resolveSecret('MOONSHOT_API_KEY', {
    envValue: undefined,
    envSecretNameValue: 'llm-eval/moonshot-api-key',
    secretsClient: fakeClient,
  });
  assert.equal(value, 'sk-from-aws');
});

test('resolveSecret throws a clear error when neither is set', async () => {
  await assert.rejects(
    () => resolveSecret('MOONSHOT_API_KEY', { envValue: undefined, envSecretNameValue: undefined, secretsClient: null }),
    /Missing configuration: set MOONSHOT_API_KEY/
  );
});

test('loadConfig assembles moonshot/anthropic/pricing/runner sections from env using direct values', async () => {
  const env = {
    MOONSHOT_API_KEY: 'sk-m',
    ANTHROPIC_API_KEY: 'sk-a',
    AWS_REGION: 'eu-west-1',
    MOONSHOT_MODEL: 'kimi-k2.7-code',
    MOONSHOT_ENDPOINT: 'https://api.moonshot.ai/v1',
    MOONSHOT_TEMPERATURE: '0.6',
    MOONSHOT_MAX_TOKENS: '4096',
    JUDGE_MODEL: 'claude-sonnet-4-6',
    JUDGE_TEMPERATURE: '0',
    MOONSHOT_INPUT_PRICE_PER_M: '0.95',
    MOONSHOT_OUTPUT_PRICE_PER_M: '4.00',
    ANTHROPIC_INPUT_PRICE_PER_M: '3.00',
    ANTHROPIC_OUTPUT_PRICE_PER_M: '15.00',
    DEFAULT_CONCURRENCY: '3',
    MAX_CONCURRENCY: '5',
    MAX_RETRIES: '3',
    RETRY_BASE_DELAY_MS: '1000',
  };
  const config = await loadConfig(env);
  assert.equal(config.moonshot.apiKey, 'sk-m');
  assert.equal(config.moonshot.model, 'kimi-k2.7-code');
  assert.equal(config.moonshot.temperature, 0.6);
  assert.equal(config.anthropic.apiKey, 'sk-a');
  assert.equal(config.anthropic.judgeModel, 'claude-sonnet-4-6');
  assert.equal(config.pricing.moonshotInputPerM, 0.95);
  assert.equal(config.runner.defaultConcurrency, 3);
});

test('loadConfig rejects a non-numeric value for a numeric env var instead of silently producing NaN', async () => {
  const env = {
    MOONSHOT_API_KEY: 'sk-m',
    ANTHROPIC_API_KEY: 'sk-a',
    MOONSHOT_TEMPERATURE: 'banana',
  };
  await assert.rejects(
    () => loadConfig(env),
    /Invalid numeric value for MOONSHOT_TEMPERATURE: "banana"/
  );
});

test('loadConfig rejects an out-of-range value for a numeric env var with a minimum bound', async () => {
  const env = {
    MOONSHOT_API_KEY: 'sk-m',
    ANTHROPIC_API_KEY: 'sk-a',
    MAX_CONCURRENCY: '-1',
  };
  await assert.rejects(
    () => loadConfig(env),
    /Invalid value for MAX_CONCURRENCY: -1 is below the minimum of 1/
  );
});
