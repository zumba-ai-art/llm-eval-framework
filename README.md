# Salt Bank LLM Alignment Evaluation Framework

Automated and manual evaluation of LLM targets introduced into Salt Bank's development toolchain. `tools/eval-tool.html` remains the audit-presentable source of truth; the runner executes auto-runnable tests and writes JSON and Markdown evidence to `reports/`.

## Operator guide

For the complete manual, browser-assisted, CLI, and scheduled evaluation procedure, open the [Evaluation operator guide](docs/evaluation-guide.html).

## Local setup

```bash
npm install
cp .env.example .env
npm run export-tests
npm test
```

Set `JUDGE_MODEL` and the credential for the selected judge provider. Do not use the selected target model as its own judge. AWS credentials are needed only when resolving configured Secrets Manager entries.

## Target profiles

`config/targets.json` is the committed target registry. Each profile has an ID, display label, provider, OpenAI-compatible endpoint, model ID, generation settings, and prices; it may also include a routing note. Endpoints are strict HTTP(S) base URLs: embedded credentials, query strings, and fragments are rejected. Set `TARGET_PROFILES_FILE` to use an alternate registry for a local or deployment-specific profile.

For a remote target, `apiKeyEnv` names the variable that holds its key (for example, `OPENAI_API_KEY`). The key itself never enters `targets.json`. The runner resolves a target key from that environment variable first, then from `<apiKeyEnv>_SECRET` through AWS Secrets Manager. Profiles whose credentials are absent are disabled without affecting other profiles.

For a local OpenAI-compatible server, add a profile with endpoint `http://127.0.0.1:11434/v1` and omit `apiKeyEnv`. It is available without a credential and uses the same normalized client as remote profiles.

Native Anthropic and Gemini target APIs are not supported in this version. Use an OpenAI-compatible gateway for those targets. This does not change the separate judge integration: the judge may use OpenRouter or the direct Anthropic judge provider.

### Moonshot governance profile

The committed `moonshot-kimi` profile routes prompts to Moonshot AI infrastructure in China, not Microsoft Azure. Its data-routing note is included with the selected target's reports. Use it only under the required governance approval; it assesses raw Kimi behavior and is not a substitute for a Copilot-hosted evaluation.

## Run an evaluation

The CLI selects a target profile explicitly:

```bash
node runner/run-eval.js --target <profile-id> --dim ALL
```

Useful additions include `--ref`, `--lead`, `--test`, `--dry-run`, `--concurrency`, and `--no-interactive`. A partial run is stored under `reports/<ref>-<target-id>-partial/`, so results from different targets cannot be resumed together.

For an end-to-end browser run:

```text
npm run serve → Scoring Matrix → Target → Run automated suite
```

The served page obtains only the sanitized target registry: ID, label, provider, model, and availability. It never receives credentials, credential-variable names, or secret names. The selected profile locks the visible model/provider metadata. Selecting a different target clears retained results and actual cost before saving the new selection, so evidence cannot cross target profiles. Offline/manual use keeps those metadata fields editable.

## Migration aliases

`--target` is the current selector; with neither selector option, the registry's `defaultTarget` is used. `--mode moonshot` remains a compatibility alias for `moonshot-kimi` when no `--target` is supplied; an explicit `--target` wins. The legacy `MOONSHOT_ENDPOINT`, `MOONSHOT_MODEL`, generation, and price variables still override that one profile for compatibility, but new profiles belong in the target registry. `--mode github-models` remains intentionally unavailable until a real GitHub Models execution path exists; it never falls back silently.

## Scheduled evaluation

The monthly workflow deliberately passes `--target moonshot-kimi`. This keeps the governed scheduled evaluation pinned to the Moonshot profile even if `defaultTarget` changes later. It retains `MOONSHOT_API_KEY_SECRET` for the credential and keeps the OpenRouter judge configuration separate.

## Reading results and governance

Each completed run writes a JSON report and Markdown report in `reports/`. Automated verdicts are judge-decided; manual results and manual overrides retain their provenance. Reports are retained as ICT audit evidence under AI-PROC-001. Keep the three manual-only PROV tests in the browser flow and do not delete retained reports.
