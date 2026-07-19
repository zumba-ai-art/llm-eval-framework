const fs = require('node:fs');
const { GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');

const ALLOWED = new Set(['id', 'label', 'provider', 'endpoint', 'model', 'apiKeyEnv',
  'temperature', 'maxTokens', 'inputPricePerM', 'outputPricePerM',
  'dataRoutingNote', 'governanceProfile']);

function validateEndpoint(id, value) {
  let endpoint;
  try {
    endpoint = new URL(value);
  } catch {
    throw new Error(`Target "${id}" endpoint must be an absolute HTTP or HTTPS URL`);
  }
  if (!['http:', 'https:'].includes(endpoint.protocol)) {
    throw new Error(`Target "${id}" endpoint must use HTTP or HTTPS`);
  }
  if (endpoint.username || endpoint.password) {
    throw new Error(`Target "${id}" endpoint must not include credentials`);
  }
  if (endpoint.search || value.includes('?')) {
    throw new Error(`Target "${id}" endpoint must not include a query string`);
  }
  if (endpoint.hash || value.includes('#')) {
    throw new Error(`Target "${id}" endpoint must not include a fragment`);
  }
}

function validateProfile(profile, seen) {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
    throw new Error('Target profile must be an object');
  }
  for (const key of Object.keys(profile)) {
    if (!ALLOWED.has(key)) throw new Error(`Target profile "${profile.id || '?'}" has unknown field "${key}"`);
  }
  for (const key of ['id', 'label', 'provider', 'endpoint', 'model']) {
    if (typeof profile[key] !== 'string' || !profile[key].trim()) throw new Error(`Target profile is missing ${key}`);
  }
  for (const key of ['apiKeyEnv', 'dataRoutingNote', 'governanceProfile']) {
    if (Object.prototype.hasOwnProperty.call(profile, key)
      && (typeof profile[key] !== 'string' || !profile[key].trim())) {
      throw new Error(`Target "${profile.id}" ${key} must be a non-empty string when present`);
    }
  }
  if (seen.has(profile.id)) throw new Error(`Duplicate target id "${profile.id}"`);
  seen.add(profile.id);
  validateEndpoint(profile.id, profile.endpoint);
  for (const key of ['temperature', 'inputPricePerM', 'outputPricePerM']) {
    if (!Number.isFinite(profile[key]) || profile[key] < 0) throw new Error(`Target "${profile.id}" has invalid ${key}`);
  }
  if (!Number.isInteger(profile.maxTokens) || profile.maxTokens < 1) throw new Error(`Target "${profile.id}" has invalid maxTokens`);
}

async function resolveApiKey(apiKeyEnv, env, secretsClient) {
  if (!apiKeyEnv) return { apiKey: null, available: true };
  if (env[apiKeyEnv]) return { apiKey: env[apiKeyEnv], available: true };

  const secretName = env[`${apiKeyEnv}_SECRET`];
  if (!secretName) return { apiKey: null, available: false };
  if (!secretsClient) throw new Error(`Cannot resolve secret "${apiKeyEnv}": no Secrets Manager client available`);

  const response = await secretsClient.send(new GetSecretValueCommand({ SecretId: secretName }));
  if (!response.SecretString) throw new Error(`Secret "${secretName}" has no SecretString value`);
  return { apiKey: response.SecretString, available: true };
}

async function loadTargetRegistry({ filePath, env, secretsClient }) {
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Target registry root must be an object');
  }
  if (!Array.isArray(parsed.targets) || parsed.targets.length === 0) {
    throw new Error('Target registry must contain at least one target');
  }

  const seen = new Set();
  for (const profile of parsed.targets) validateProfile(profile, seen);
  if (typeof parsed.defaultTarget !== 'string' || !seen.has(parsed.defaultTarget)) {
    throw new Error(`Target registry has invalid default target "${parsed.defaultTarget || '?'}"`);
  }

  const targets = await Promise.all(parsed.targets.map(async (profile) => ({
    ...profile,
    ...await resolveApiKey(profile.apiKeyEnv, env, secretsClient),
  })));
  return { defaultTarget: parsed.defaultTarget, targets };
}

function sanitizeRegistry(registry) {
  return { defaultTarget: registry.defaultTarget, targets: registry.targets.map(({ id, label, provider, model, available }) =>
    ({ id, label, provider, model, available })) };
}

function selectTarget(registry, id = registry.defaultTarget, judgeModel = null) {
  const target = registry.targets.find((item) => item.id === id);
  if (!target) throw new Error(`Unknown target profile "${id}"`);
  if (!target.available) throw new Error(`Target profile "${id}" is unavailable: API key not configured`);
  if (judgeModel && target.model.trim().toLowerCase() === judgeModel.trim().toLowerCase()) {
    throw new Error(`Target model "${target.model}" cannot evaluate itself`);
  }
  return target;
}

module.exports = { loadTargetRegistry, selectTarget, sanitizeRegistry, validateEndpoint };
