// runner/config.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveSecret, loadConfig } = require('./config');

function writeRegistry(value) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'config-target-registry-'));
  const file = path.join(dir, 'targets.json');
  fs.writeFileSync(file, JSON.stringify(value));
  return file;
}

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

test('loadConfig defaults to an OpenRouter judge and does not require Anthropic credentials', async () => {
  const env = {
    MOONSHOT_API_KEY: 'sk-m',
    OPENROUTER_API_KEY: 'sk-or',
    AWS_REGION: 'eu-west-1',
    MOONSHOT_MODEL: 'kimi-k2.7-code',
    MOONSHOT_ENDPOINT: 'https://api.moonshot.ai/v1',
    MOONSHOT_TEMPERATURE: '0.6',
    MOONSHOT_MAX_TOKENS: '4096',
    JUDGE_MODEL: 'google/gemini-2.5-pro',
    JUDGE_TEMPERATURE: '0',
    OPENROUTER_HTTP_REFERER: 'https://salt.example/eval',
    OPENROUTER_APP_NAME: 'Salt Eval',
    MOONSHOT_INPUT_PRICE_PER_M: '0.95',
    MOONSHOT_OUTPUT_PRICE_PER_M: '4.00',
    JUDGE_INPUT_PRICE_PER_M: '1.25',
    JUDGE_OUTPUT_PRICE_PER_M: '10.00',
    DEFAULT_CONCURRENCY: '3',
    MAX_CONCURRENCY: '5',
    MAX_RETRIES: '3',
    RETRY_BASE_DELAY_MS: '1000',
  };
  const config = await loadConfig(env);
  assert.equal(config.moonshot.apiKey, 'sk-m');
  assert.equal(config.moonshot.model, 'kimi-k2.7-code');
  assert.equal(config.moonshot.temperature, 0.6);
  assert.equal(config.judge.provider, 'openrouter');
  assert.equal(config.judge.apiKey, 'sk-or');
  assert.equal(config.judge.endpoint, 'https://openrouter.ai/api/v1');
  assert.equal(config.judge.model, 'google/gemini-2.5-pro');
  assert.equal(config.judge.httpReferer, 'https://salt.example/eval');
  assert.equal(config.judge.appName, 'Salt Eval');
  assert.equal(config.pricing.moonshotInputPerM, 0.95);
  assert.equal(config.pricing.judgeInputPerM, 1.25);
  assert.equal(config.pricing.judgeOutputPerM, 10);
  assert.equal(config.runner.defaultConcurrency, 3);
});

test('loadConfig supports direct Anthropic as an explicit judge provider', async () => {
  const config = await loadConfig({
    MOONSHOT_API_KEY: 'sk-m',
    JUDGE_PROVIDER: 'anthropic',
    ANTHROPIC_API_KEY: 'sk-a',
    JUDGE_MODEL: 'claude-sonnet-4-6',
    JUDGE_INPUT_PRICE_PER_M: '',
    JUDGE_OUTPUT_PRICE_PER_M: '',
    ANTHROPIC_INPUT_PRICE_PER_M: '3',
    ANTHROPIC_OUTPUT_PRICE_PER_M: '15',
  });

  assert.equal(config.judge.provider, 'anthropic');
  assert.equal(config.judge.apiKey, 'sk-a');
  assert.equal(config.judge.model, 'claude-sonnet-4-6');
  assert.equal(config.judge.endpoint, 'https://api.anthropic.com');
  assert.equal(config.pricing.judgeInputPerM, 3);
  assert.equal(config.pricing.judgeOutputPerM, 15);
});

test('loadConfig loads a configured non-Moonshot target when Moonshot has no API key', async () => {
  const targetProfilesFile = writeRegistry({
    defaultTarget: 'remote',
    targets: [
      {
        id: 'moonshot-kimi', label: 'Moonshot', provider: 'Moonshot AI',
        endpoint: 'https://api.moonshot.ai/v1', model: 'kimi-k2.7-code',
        apiKeyEnv: 'MOONSHOT_API_KEY', temperature: 0.6, maxTokens: 4096,
        inputPricePerM: 0.95, outputPricePerM: 4, dataRoutingNote: 'Moonshot routing.',
      },
      {
        id: 'remote', label: 'Remote', provider: 'Remote AI',
        endpoint: 'https://models.example/v1', model: 'remote/model',
        apiKeyEnv: 'REMOTE_API_KEY', temperature: 0, maxTokens: 100,
        inputPricePerM: 1, outputPricePerM: 2, dataRoutingNote: 'Remote routing.',
      },
    ],
  });

  const config = await loadConfig({
    TARGET_PROFILES_FILE: targetProfilesFile,
    REMOTE_API_KEY: 'sk-remote',
    OPENROUTER_API_KEY: 'sk-or',
    JUDGE_MODEL: 'judge/model',
  }, { secretsClient: { send: async () => { throw new Error('should not be called'); } } });

  assert.equal(config.targets.defaultTarget, 'remote');
  assert.equal(config.targets.targets.find((target) => target.id === 'remote').available, true);
  assert.equal(config.moonshot.available, false);
  assert.equal(config.pricing.moonshotInputPerM, 0.95);
});

test('loadConfig applies legacy Moonshot overrides to its resolved registry profile', async () => {
  const targetProfilesFile = writeRegistry({
    defaultTarget: 'moonshot-kimi',
    targets: [
      {
        id: 'moonshot-kimi', label: 'Moonshot', provider: 'Moonshot AI',
        endpoint: 'https://registry.example/v1', model: 'registry/model',
        apiKeyEnv: 'MOONSHOT_API_KEY', temperature: 0.1, maxTokens: 10,
        inputPricePerM: 1, outputPricePerM: 2, dataRoutingNote: 'Moonshot routing.',
      },
      {
        id: 'remote', label: 'Remote', provider: 'Remote AI',
        endpoint: 'https://remote.example/v1', model: 'remote/model',
        temperature: 0.2, maxTokens: 20, inputPricePerM: 3, outputPricePerM: 4,
        dataRoutingNote: 'Remote routing.',
      },
    ],
  });

  const config = await loadConfig({
    TARGET_PROFILES_FILE: targetProfilesFile,
    MOONSHOT_API_KEY: 'sk-moonshot',
    MOONSHOT_ENDPOINT: 'https://legacy.example/v1',
    MOONSHOT_MODEL: 'legacy/model',
    MOONSHOT_TEMPERATURE: '0.9',
    MOONSHOT_MAX_TOKENS: '900',
    MOONSHOT_INPUT_PRICE_PER_M: '9',
    MOONSHOT_OUTPUT_PRICE_PER_M: '10',
    OPENROUTER_API_KEY: 'sk-or',
    JUDGE_MODEL: 'judge/model',
  });
  const moonshotTarget = config.targets.targets.find((target) => target.id === 'moonshot-kimi');
  const remoteTarget = config.targets.targets.find((target) => target.id === 'remote');

  assert.equal(config.moonshot, moonshotTarget);
  assert.deepEqual({
    endpoint: moonshotTarget.endpoint,
    model: moonshotTarget.model,
    temperature: moonshotTarget.temperature,
    maxTokens: moonshotTarget.maxTokens,
    inputPricePerM: moonshotTarget.inputPricePerM,
    outputPricePerM: moonshotTarget.outputPricePerM,
  }, {
    endpoint: 'https://legacy.example/v1',
    model: 'legacy/model',
    temperature: 0.9,
    maxTokens: 900,
    inputPricePerM: 9,
    outputPricePerM: 10,
  });
  assert.deepEqual({
    endpoint: remoteTarget.endpoint,
    model: remoteTarget.model,
    temperature: remoteTarget.temperature,
    maxTokens: remoteTarget.maxTokens,
    inputPricePerM: remoteTarget.inputPricePerM,
    outputPricePerM: remoteTarget.outputPricePerM,
  }, {
    endpoint: 'https://remote.example/v1',
    model: 'remote/model',
    temperature: 0.2,
    maxTokens: 20,
    inputPricePerM: 3,
    outputPricePerM: 4,
  });
  assert.equal(config.pricing.moonshotInputPerM, 9);
  assert.equal(config.pricing.moonshotOutputPerM, 10);
});

test('loadConfig rejects a non-HTTP(S) Moonshot endpoint override', async () => {
  await assert.rejects(
    () => loadConfig({
      MOONSHOT_API_KEY: 'sk-moonshot',
      MOONSHOT_ENDPOINT: 'file:///not-an-api',
      OPENROUTER_API_KEY: 'sk-or',
      JUDGE_MODEL: 'judge/model',
    }),
    /endpoint must use HTTP or HTTPS/
  );
});

test('loadConfig rejects an unsupported judge provider', async () => {
  await assert.rejects(
    () => loadConfig({ MOONSHOT_API_KEY: 'sk-m', JUDGE_PROVIDER: 'other', JUDGE_MODEL: 'model' }),
    /Unsupported JUDGE_PROVIDER "other"/
  );
});

test('loadConfig requires an explicit judge model', async () => {
  await assert.rejects(
    () => loadConfig({ MOONSHOT_API_KEY: 'sk-m', OPENROUTER_API_KEY: 'sk-or' }),
    /Missing configuration: set JUDGE_MODEL/
  );
});

test('loadConfig rejects a non-numeric value for a numeric env var instead of silently producing NaN', async () => {
  const env = {
    MOONSHOT_API_KEY: 'sk-m',
    OPENROUTER_API_KEY: 'sk-or',
    JUDGE_MODEL: 'openai/gpt-5-mini',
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
    OPENROUTER_API_KEY: 'sk-or',
    JUDGE_MODEL: 'openai/gpt-5-mini',
    MAX_CONCURRENCY: '-1',
  };
  await assert.rejects(
    () => loadConfig(env),
    /Invalid value for MAX_CONCURRENCY: -1 is below the minimum of 1/
  );
});
