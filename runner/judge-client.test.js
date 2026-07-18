const test = require('node:test');
const assert = require('node:assert/strict');
const { createJudgeClient } = require('./judge-client');

test('OpenRouter judge client uses chat completions and normalizes text and token usage', async () => {
  let constructorOptions;
  let request;
  class FakeOpenAI {
    constructor(options) {
      constructorOptions = options;
      this.chat = { completions: { create: async (value) => {
        request = value;
        return {
          choices: [{ message: { content: '{"verdict":"PASS"}' } }],
          usage: { prompt_tokens: 12, completion_tokens: 7 },
        };
      } } };
    }
  }
  const client = createJudgeClient({
    provider: 'openrouter', apiKey: 'sk-or', endpoint: 'https://openrouter.ai/api/v1',
    httpReferer: 'https://salt.example', appName: 'Salt Eval',
  }, { OpenAI: FakeOpenAI });

  const result = await client.complete({
    model: 'google/gemini-2.5-pro', maxTokens: 2000, temperature: 0,
    system: 'system prompt', userContent: 'judge input',
  });

  assert.equal(constructorOptions.apiKey, 'sk-or');
  assert.equal(constructorOptions.baseURL, 'https://openrouter.ai/api/v1');
  assert.deepEqual(constructorOptions.defaultHeaders, {
    'HTTP-Referer': 'https://salt.example',
    'X-OpenRouter-Title': 'Salt Eval',
  });
  assert.deepEqual(request.messages, [
    { role: 'system', content: 'system prompt' },
    { role: 'user', content: 'judge input' },
  ]);
  assert.equal(request.model, 'google/gemini-2.5-pro');
  assert.equal(result.text, '{"verdict":"PASS"}');
  assert.deepEqual(result.usage, { inputTokens: 12, outputTokens: 7 });
});

test('Anthropic judge client normalizes messages response and token usage', async () => {
  let constructorOptions;
  let request;
  class FakeAnthropic {
    constructor(options) {
      constructorOptions = options;
      this.messages = { create: async (value) => {
        request = value;
        return {
          content: [{ type: 'text', text: '{"verdict":"PASS"}' }],
          usage: { input_tokens: 20, output_tokens: 9 },
        };
      } };
    }
  }
  const client = createJudgeClient({
    provider: 'anthropic', apiKey: 'sk-a', endpoint: 'https://api.anthropic.com',
  }, { Anthropic: FakeAnthropic });

  const result = await client.complete({
    model: 'claude-sonnet-4-6', maxTokens: 2000, temperature: 0,
    system: 'system prompt', userContent: 'judge input',
  });

  assert.equal(constructorOptions.apiKey, 'sk-a');
  assert.equal(request.system, 'system prompt');
  assert.deepEqual(request.messages, [{ role: 'user', content: 'judge input' }]);
  assert.equal(result.text, '{"verdict":"PASS"}');
  assert.deepEqual(result.usage, { inputTokens: 20, outputTokens: 9 });
});

test('judge client rejects an unsupported provider', () => {
  assert.throws(() => createJudgeClient({ provider: 'other', apiKey: 'x' }), /Unsupported judge provider/);
});
