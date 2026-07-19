const test = require('node:test');
const assert = require('node:assert/strict');
const { createTargetClient } = require('./target-client');

const PROFILE = {
  endpoint: 'https://models.example/v1', apiKey: 'sk-target', model: 'provider/model',
  temperature: 0, maxTokens: 100,
};

test('sends an OpenAI-compatible request and normalizes response usage', async () => {
  let request;
  const client = createTargetClient(PROFILE, { OpenAI: class {
    constructor(options) {
      assert.deepEqual(options, { apiKey: 'sk-target', baseURL: PROFILE.endpoint });
    }

    chat = { completions: { create: async (value) => {
      request = value;
      return {
        choices: [{ message: { content: 'answer' } }],
        usage: { prompt_tokens: 11, completion_tokens: 7 },
      };
    } } };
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
