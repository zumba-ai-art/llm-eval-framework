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
        usage: response.usage
          ? {
            inputTokens: response.usage.prompt_tokens || 0,
            outputTokens: response.usage.completion_tokens || 0,
          }
          : null,
      };
    },
  };
}

module.exports = { createTargetClient };
