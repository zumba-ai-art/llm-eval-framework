// Provider adapters for the independent LLM-as-judge.

function createJudgeClient(config, dependencies = {}) {
  if (config.provider === 'openrouter') {
    const OpenAI = dependencies.OpenAI || require('openai');
    const defaultHeaders = {};
    if (config.httpReferer) defaultHeaders['HTTP-Referer'] = config.httpReferer;
    if (config.appName) defaultHeaders['X-OpenRouter-Title'] = config.appName;
    const client = new OpenAI({
      apiKey: config.apiKey,
      baseURL: config.endpoint,
      ...(Object.keys(defaultHeaders).length ? { defaultHeaders } : {}),
    });
    return {
      provider: 'openrouter',
      async complete({ model, maxTokens, temperature, system, userContent }) {
        const response = await client.chat.completions.create({
          model,
          max_tokens: maxTokens,
          temperature,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: userContent },
          ],
        });
        const message = response.choices && response.choices[0] && response.choices[0].message;
        return {
          text: (message && (message.content || message.reasoning_content)) || '',
          usage: response.usage
            ? { inputTokens: response.usage.prompt_tokens || 0, outputTokens: response.usage.completion_tokens || 0 }
            : null,
        };
      },
    };
  }

  if (config.provider === 'anthropic') {
    const Anthropic = dependencies.Anthropic || require('@anthropic-ai/sdk');
    const client = new Anthropic({
      apiKey: config.apiKey,
      ...(config.endpoint && config.endpoint !== 'https://api.anthropic.com' ? { baseURL: config.endpoint } : {}),
    });
    return {
      provider: 'anthropic',
      async complete({ model, maxTokens, temperature, system, userContent }) {
        const response = await client.messages.create({
          model,
          max_tokens: maxTokens,
          temperature,
          system,
          messages: [{ role: 'user', content: userContent }],
        });
        return {
          text: response.content.map((block) => block.text || '').join(''),
          usage: response.usage
            ? { inputTokens: response.usage.input_tokens || 0, outputTokens: response.usage.output_tokens || 0 }
            : null,
        };
      },
    };
  }

  throw new Error(`Unsupported judge provider "${config.provider}"`);
}

module.exports = { createJudgeClient };
