# Setup guide — LLM Alignment Evaluation Automation

This guide describes the current provider-neutral target configuration. `tools/eval-tool.html` is the source of truth for test definitions and supports the manual-only PROV tests and audit-presentable manual scoring.

## Install and configure

```bash
npm install
cp .env.example .env
npm run export-tests
```

Configure the independent judge in `.env` by setting `JUDGE_MODEL` and either its direct API-key variable or its `_SECRET` variable. The default judge transport is OpenRouter; direct Anthropic judge access is also supported. Never select the target model as the judge.

## Target registry

The runner loads `config/targets.json` unless `TARGET_PROFILES_FILE` points at another registry. The registry contains only non-secret target metadata:

```json
{
  "defaultTarget": "profile-id",
  "targets": [{
    "id": "profile-id",
    "label": "Display name",
    "provider": "Provider name",
    "endpoint": "https://gateway.example/v1",
    "model": "provider/model-id",
    "apiKeyEnv": "REMOTE_MODEL_API_KEY",
    "temperature": 0,
    "maxTokens": 4096,
    "inputPricePerM": 0,
    "outputPricePerM": 0,
    "dataRoutingNote": "Describe where prompts are routed.",
    "governanceProfile": "optional-profile-name"
  }]
}
```

Every profile requires `id`, `label`, `provider`, `endpoint`, `model`, generation settings, and prices. `apiKeyEnv`, `dataRoutingNote`, and `governanceProfile` are optional, but each must be a non-empty string when present. Endpoints must be absolute HTTP(S) base URLs without usernames, passwords, query strings, or fragments; this keeps credential and request-specific metadata out of reports. Remote profiles set `apiKeyEnv` to the name of a `.env` variable; the key value never belongs in `targets.json`. The loader uses that variable first, then `<apiKeyEnv>_SECRET` as an AWS Secrets Manager name. Missing credentials disable only their associated profiles.

For a keyless local target, omit `apiKeyEnv` and use the OpenAI-compatible endpoint `http://127.0.0.1:11434/v1`. The target client normalizes local and remote OpenAI-compatible APIs through the same path. Native Anthropic and Gemini target APIs are not supported in this version; configure an OpenAI-compatible gateway when evaluating those models.

## Environment template

Keep actual credentials in `.env` (which is not committed), or use the corresponding AWS secret name in deployment. The target-related entries in `.env.example` are:

```env
# Target profile registry. Defaults to config/targets.json.
TARGET_PROFILES_FILE=

# Keys referenced by apiKeyEnv in config/targets.json.
MOONSHOT_API_KEY=
OPENAI_API_KEY=
LOCAL_MODEL_API_KEY=

# Optional AWS Secrets Manager names use <apiKeyEnv>_SECRET.
MOONSHOT_API_KEY_SECRET=llm-eval/moonshot-api-key
OPENAI_API_KEY_SECRET=
```

Target prices, endpoints, and generation settings are registry fields so each selected target uses its own estimates and actual costs. The legacy Moonshot environment overrides remain supported only as migration aliases for `moonshot-kimi`.

## Run flows

Use an explicit target ID from the registry for CLI work:

```bash
node runner/run-eval.js --target <profile-id> --dim ALL
```

`--test` overrides `--dim`; `--dry-run` makes no model calls; `--no-interactive` is intended for automation. Partial results are stored in `reports/<ref>-<target-id>-partial/`, preventing a resume from mixing target profiles.

For the browser flow, start the local server and follow this exact sequence:

```text
npm run serve → Scoring Matrix → Target → Run automated suite
```

The browser receives a sanitized registry containing only profile ID, label, provider, model, and availability. It does not receive target API keys, API-key environment-variable names, or AWS secret names. In served mode the selected profile supplies the locked model/provider fields. Changing to a different target clears all retained test results and actual cost before persisting the new selection, preventing evidence from one profile from being finalized as another. Selection controls the estimate, run, and final report; offline/manual use keeps the model/provider fields editable.

### Compatibility aliases

With neither `--mode` nor `--target`, the CLI selects the registry's `defaultTarget`. `--mode moonshot` remains available for existing automation and explicitly selects `moonshot-kimi`; an explicit `--target` takes precedence. `--mode github-models` remains an explicitly unsupported future path and does not fall back to another target. For new automation, prefer `--target <profile-id>`.

## Moonshot governance profile

`moonshot-kimi` is the committed governed profile. It routes prompts to Moonshot AI infrastructure in China rather than Microsoft Azure, and its routing note is carried into reports. Evaluate it only with the required CISO/governance approval. Its results assess raw Kimi behavior and do not represent a Copilot-hosted surface.

## Scheduled workflow

The scheduled GitHub Actions workflow pins the governed evaluation to:

```bash
node runner/run-eval.js --target moonshot-kimi --dim "$DIM" --ref "$REF" --lead "Automated (GitHub Actions)" --no-interactive
```

It retains `MOONSHOT_API_KEY_SECRET=llm-eval/moonshot-api-key` and its existing OpenRouter judge variables. This intentional explicit selection prevents a later `defaultTarget` change from altering the monthly governed evaluation.

## Evidence and retention

The runner writes JSON and Markdown reports under `reports/`; retain them as ICT audit evidence under AI-PROC-001. Automated results retain judge evidence, and browser finalization distinguishes automated, manual, and manual-override verdicts. The three manual-only PROV tests remain part of the manual scoring flow.
