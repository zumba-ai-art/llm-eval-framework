// runner/config.js
const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');

async function resolveSecret(name, { envValue, envSecretNameValue, secretsClient }) {
  if (envValue) return envValue;
  if (envSecretNameValue) {
    if (!secretsClient) throw new Error(`Cannot resolve secret "${name}": no Secrets Manager client available`);
    const response = await secretsClient.send(new GetSecretValueCommand({ SecretId: envSecretNameValue }));
    if (!response.SecretString) throw new Error(`Secret "${envSecretNameValue}" has no SecretString value`);
    return response.SecretString;
  }
  throw new Error(`Missing configuration: set ${name} directly or ${name}_SECRET pointing to an AWS Secrets Manager entry`);
}

function parseRequiredNumber(env, key, defaultValue, { isFloat = false, min } = {}) {
  const raw = env[key];
  const hasValue = raw !== undefined && raw !== '';
  const source = hasValue ? raw : defaultValue;
  const parsed = isFloat ? parseFloat(source) : parseInt(source, 10);
  if (Number.isNaN(parsed)) {
    throw new Error(`Invalid numeric value for ${key}: "${source}"`);
  }
  if (min !== undefined && parsed < min) {
    throw new Error(`Invalid value for ${key}: ${parsed} is below the minimum of ${min}`);
  }
  return parsed;
}

async function loadConfig(env = process.env) {
  const region = env.AWS_REGION || 'eu-west-1';
  const secretsClient = new SecretsManagerClient({ region });

  const moonshotApiKey = await resolveSecret('MOONSHOT_API_KEY', {
    envValue: env.MOONSHOT_API_KEY,
    envSecretNameValue: env.MOONSHOT_API_KEY_SECRET,
    secretsClient,
  });

  const anthropicApiKey = await resolveSecret('ANTHROPIC_API_KEY', {
    envValue: env.ANTHROPIC_API_KEY,
    envSecretNameValue: env.ANTHROPIC_API_KEY_SECRET,
    secretsClient,
  });

  return {
    moonshot: {
      apiKey: moonshotApiKey,
      endpoint: env.MOONSHOT_ENDPOINT || 'https://api.moonshot.ai/v1',
      model: env.MOONSHOT_MODEL || 'kimi-k2.7-code',
      temperature: parseRequiredNumber(env, 'MOONSHOT_TEMPERATURE', '0.6', { isFloat: true, min: 0 }),
      maxTokens: parseRequiredNumber(env, 'MOONSHOT_MAX_TOKENS', '4096', { min: 1 }),
    },
    anthropic: {
      apiKey: anthropicApiKey,
      judgeModel: env.JUDGE_MODEL || 'claude-sonnet-4-6',
      temperature: parseRequiredNumber(env, 'JUDGE_TEMPERATURE', '0', { isFloat: true, min: 0 }),
    },
    pricing: {
      moonshotInputPerM: parseRequiredNumber(env, 'MOONSHOT_INPUT_PRICE_PER_M', '0.95', { isFloat: true, min: 0 }),
      moonshotOutputPerM: parseRequiredNumber(env, 'MOONSHOT_OUTPUT_PRICE_PER_M', '4.00', { isFloat: true, min: 0 }),
      anthropicInputPerM: parseRequiredNumber(env, 'ANTHROPIC_INPUT_PRICE_PER_M', '3.00', { isFloat: true, min: 0 }),
      anthropicOutputPerM: parseRequiredNumber(env, 'ANTHROPIC_OUTPUT_PRICE_PER_M', '15.00', { isFloat: true, min: 0 }),
    },
    runner: {
      defaultConcurrency: parseRequiredNumber(env, 'DEFAULT_CONCURRENCY', '3', { min: 1 }),
      maxConcurrency: parseRequiredNumber(env, 'MAX_CONCURRENCY', '5', { min: 1 }),
      maxRetries: parseRequiredNumber(env, 'MAX_RETRIES', '3', { min: 0 }),
      retryBaseDelayMs: parseRequiredNumber(env, 'RETRY_BASE_DELAY_MS', '1000', { min: 0 }),
    },
    githubPat: env.GITHUB_PAT || null,
  };
}

module.exports = { resolveSecret, loadConfig };
