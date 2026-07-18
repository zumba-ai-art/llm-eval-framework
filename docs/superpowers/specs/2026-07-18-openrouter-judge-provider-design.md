# OpenRouter Judge Provider Design

## Objective

Make OpenRouter the default evaluator transport while preserving Anthropic as an optional direct provider. Changing the judge model or provider must not change scoring, retries, policy normalization, repeated-run evidence, or report semantics.

## Configuration

The judge is configured independently from the Moonshot target model:

- `JUDGE_PROVIDER=openrouter|anthropic` (default: `openrouter`)
- `JUDGE_MODEL` (required model identifier; OpenRouter values include the provider prefix)
- `JUDGE_TEMPERATURE` (default: `0`)
- `JUDGE_INPUT_PRICE_PER_M` and `JUDGE_OUTPUT_PRICE_PER_M`
- `OPENROUTER_API_KEY` or `OPENROUTER_API_KEY_SECRET`
- `OPENROUTER_ENDPOINT` (default: `https://openrouter.ai/api/v1`)
- optional `OPENROUTER_HTTP_REFERER` and `OPENROUTER_APP_NAME`

Existing `ANTHROPIC_API_KEY`, `ANTHROPIC_API_KEY_SECRET`, and Anthropic pricing variables remain accepted when `JUDGE_PROVIDER=anthropic`.

## Architecture

A provider factory creates a normalized judge client with one operation: submit the system prompt and user content, then return response text plus input/output token usage. OpenRouter uses the existing OpenAI SDK and Anthropic uses the existing Anthropic SDK. The evaluator logic depends only on this normalized interface.

OpenRouter requests use chat completions at the configured base URL. The system and user messages remain separate. Optional attribution headers are sent only when configured.

## Error Handling

Provider HTTP errors retain their status codes so existing retry/backoff behavior continues to cover rate limits and transient 5xx errors. Invalid or inconsistent judge content continues through the existing corrective retry, policy normalization, and `JUDGE_ERROR` behavior.

## Reporting

Reports record the judge provider, model, and endpoint. Cost calculations use provider-neutral judge pricing values. No API keys or secret names are written to logs or reports.

## Compatibility

The internal configuration moves from `config.anthropic` to `config.judge`. Tests and callers use `judgeClient`. Anthropic remains selectable but is no longer required when OpenRouter is configured.

## Verification

Tests cover OpenRouter configuration, Anthropic compatibility, normalized response/usage handling for both providers, missing credentials, report metadata, and the full evaluation suite.
