# Provider-Neutral Target Models Design

## Purpose

Generalize the model under evaluation so the suite can test any service that exposes an OpenAI-compatible chat-completions API. The evaluator remains independently configurable through the existing OpenRouter or Anthropic judge abstraction.

The browser UI must allow a user to select among server-defined target profiles. It must never accept arbitrary endpoints or expose credentials.

## Scope

The first version supports OpenAI-compatible target endpoints, including Moonshot, OpenAI, OpenRouter, Groq, Together, and local Ollama or vLLM deployments configured with an OpenAI-compatible API.

Native Anthropic and Gemini target adapters are outside this version. They can be introduced later behind the same target-client interface without changing the UI or evaluation core.

## Profile Registry

Target models are declared in `config/targets.json`. This file is safe to commit because it contains only configuration and names of environment variables, never secret values.

Example:

```json
{
  "defaultTarget": "moonshot-kimi",
  "targets": [
    {
      "id": "moonshot-kimi",
      "label": "Kimi K2.7 Code — Moonshot",
      "provider": "Moonshot AI",
      "endpoint": "https://api.moonshot.ai/v1",
      "model": "kimi-k2.7-code",
      "apiKeyEnv": "MOONSHOT_API_KEY",
      "temperature": 0.6,
      "maxTokens": 4096,
      "inputPricePerM": 0.95,
      "outputPricePerM": 4.0,
      "dataRoutingNote": "Prompts are routed to Moonshot AI infrastructure.",
      "governanceProfile": "moonshot-kimi"
    },
    {
      "id": "local-model",
      "label": "Local model",
      "provider": "Local",
      "endpoint": "http://127.0.0.1:11434/v1",
      "model": "model-name",
      "temperature": 0,
      "maxTokens": 4096,
      "inputPricePerM": 0,
      "outputPricePerM": 0,
      "dataRoutingNote": "Prompts remain on the configured local endpoint."
    }
  ]
}
```

`apiKeyEnv` is optional for keyless local services. When present, its value names the direct API-key environment variable. The corresponding AWS Secrets Manager variable is derived by appending `_SECRET`, for example `OPENAI_API_KEY_SECRET`. This preserves the current direct-value-then-secret-name resolution order.

The registry path defaults to `config/targets.json` and may be changed server-side with `TARGET_PROFILES_FILE`. The browser cannot change it.

## Validation and Availability

The registry is structurally validated at startup. Startup fails with a precise error for:

- A missing or duplicate profile ID.
- A missing label, provider, endpoint, or model.
- An endpoint that is not an absolute HTTP or HTTPS URL.
- Invalid temperature, token limit, or price values.
- A missing or invalid default target.
- Unknown profile fields that would otherwise conceal configuration mistakes.

Credential availability is evaluated separately. A structurally valid profile with a missing API key is retained as unavailable rather than preventing other profiles from working. Keyless profiles are available without a credential. Secret values and secret-variable names are never returned to the browser.

When a run starts, the server rejects a target whose model identifier equals the configured judge model identifier, using a case-insensitive comparison. This enforces the existing policy that the evaluated model cannot judge itself.

## Server Architecture

Introduce a target registry module responsible for loading, validating, sanitizing, and resolving profiles. Introduce a target client factory that creates the OpenAI SDK client for the selected endpoint and normalizes chat-completion text and token usage.

The evaluation core receives neutral names:

- `targetClient` instead of `moonshotClient`.
- `config.target` instead of `config.moonshot`.
- `targetInputPerM` and `targetOutputPerM` instead of Moonshot-specific pricing names.

The target-client interface remains small enough for future native adapters:

```js
targetClient.complete({ messages, model, temperature, maxTokens })
// => { text, usage: { inputTokens, outputTokens } }
```

Repeat tests, multi-turn accumulation, retry behavior, concurrency, partial recovery, judge normalization, and progress events remain unchanged.

## HTTP API and UI

Add `GET /api/targets`. It returns:

```json
{
  "defaultTarget": "moonshot-kimi",
  "targets": [
    {
      "id": "moonshot-kimi",
      "label": "Kimi K2.7 Code — Moonshot",
      "provider": "Moonshot AI",
      "model": "kimi-k2.7-code",
      "available": true
    }
  ]
}
```

The response excludes endpoints, API-key values, API-key environment-variable names, secret names, prices, and internal governance configuration.

Target selection is passed only as a registered profile ID:

- `GET /api/estimate?target=<profile-id>`
- `GET /api/run?target=<profile-id>`

Unknown, unavailable, or judge-identical targets return a clear client-safe error before model calls begin. The server never accepts an endpoint or model supplied by the browser.

The scoring-matrix page shows a target selector adjacent to the automated-run controls. The default profile is preselected. Unavailable profiles are visible but disabled and marked `API key not configured`. The selector is disabled while a run is active and enabled again after completion, failure, or reset. The selected value persists across ordinary page refreshes consistently with the existing local UI state, while reset restores the configured default.

Cost estimates are recalculated for the selected target before confirmation.

## CLI and Compatibility

Add `--target <profile-id>` to the CLI. When omitted, it uses the registry's `defaultTarget`.

The existing `--mode moonshot` invocation remains a deprecated compatibility alias for the Moonshot profile during migration. The unimplemented `github-models` mode continues to fail explicitly; it must not silently route to another provider.

Existing Moonshot environment variables continue to work through the initial Moonshot profile. Code consumers that use the older `config.moonshot` or `moonshotClient` names receive a temporary compatibility bridge while tests and integrations migrate. New code uses neutral names exclusively.

## Reports and Governance

Reports record the selected target profile's:

- Profile ID and display label.
- Provider, model, and endpoint.
- Data-routing disclosure.
- Target token usage and cost calculation.

Report generation no longer assumes Moonshot. The current Moonshot-specific data-routing warning and additional governance conditions are emitted only when `governanceProfile` is `moonshot-kimi`. Other profiles use their own routing disclosure and do not inherit claims about China, Moonshot, Kimi, or model-specific legal conditions.

Historical report schemas remain readable. Reports remain on schema version `1.1`; the generalized target metadata replaces no required field and is added through backward-compatible optional fields.

## Error Handling

- Invalid registries fail at startup rather than failing during an evaluation.
- Missing credentials disable only the associated profile.
- Unknown or unavailable selections fail before any test prompt is sent.
- Retryable provider failures retain the existing exponential-backoff behavior.
- A provider failure during a test produces the existing recoverable per-test error result and progress event.
- Reports retain the target identity even when a run is incomplete.

## Testing

Automated tests cover:

- Registry loading and strict schema validation.
- Duplicate IDs, invalid default IDs, malformed endpoints, and invalid numeric fields.
- Direct API-key resolution, Secrets Manager resolution, and keyless local profiles.
- Sanitized `/api/targets` responses with no secret-related fields.
- Disabled profiles and client-safe selection errors.
- Target selection for estimates, streamed runs, CLI runs, and reports.
- Generic target-client normalization for text, reasoning-content fallback, and token usage.
- Multi-turn and repeated runs through the neutral client interface.
- Per-profile price calculation and routing disclosures.
- Conditional Moonshot governance language.
- Identical target/judge model rejection.
- Browser selector defaulting, persistence, disabled state during runs, failure recovery, and reset behavior.
- Backward compatibility for the existing Moonshot invocation.

The complete existing test suite must remain green. No verification test should call a live external model API.

## Security Boundaries

- The UI can select only server-declared profile IDs.
- API keys are resolved and used only on the server.
- Sanitized profile responses contain no endpoint or secret configuration.
- Registry endpoints are trusted deployment configuration, not request input.
- Reports may include endpoints for auditability but never credentials or secret names.
- The runner rejects self-evaluation by identical target and judge model identifiers.

## Success Criteria

A user can define multiple OpenAI-compatible target profiles, restart the server, select any available profile in the scoring-matrix UI, run or estimate the suite, and receive a report that accurately identifies that target and its routing. Switching targets requires no code changes and no browser handling of credentials. Existing Moonshot evaluations continue to work during migration.
