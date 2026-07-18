# OpenRouter Judge Provider Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make OpenRouter the default configurable judge provider while retaining direct Anthropic support.

**Architecture:** Add a normalized judge client factory that hides OpenRouter/OpenAI and Anthropic SDK response differences. Move runtime configuration to a provider-neutral `config.judge` object and pass `judgeClient` through the runner. Preserve provider/model metadata in reports.

**Tech Stack:** Node.js 22, OpenAI SDK, Anthropic SDK, node:test, dotenv.

## Global Constraints

- Never log or report API keys or secret names.
- Default `JUDGE_PROVIDER` is `openrouter`.
- OpenRouter defaults to `https://openrouter.ai/api/v1`.
- Existing direct Anthropic configuration remains supported.
- Existing scoring, retry, policy-normalization, and repeated-run behavior must remain unchanged.

---

### Task 1: Provider-neutral configuration

**Files:**
- Modify: `.env.example`
- Modify: `runner/config.js`
- Test: `runner/config.test.js`

**Interfaces:**
- Produces: `config.judge = { provider, apiKey, endpoint, model, temperature, httpReferer, appName }`
- Produces: `config.pricing.judgeInputPerM` and `config.pricing.judgeOutputPerM`

- [ ] Add failing tests for OpenRouter defaults, direct Anthropic compatibility, and provider-specific credential requirements.
- [ ] Run `node --test runner/config.test.js` and confirm the new tests fail.
- [ ] Resolve only the selected provider's secret and construct `config.judge`.
- [ ] Run `node --test runner/config.test.js` and confirm all tests pass.

### Task 2: Normalized judge client

**Files:**
- Create: `runner/judge-client.js`
- Create: `runner/judge-client.test.js`
- Modify: `runner/judge.js`
- Test: `runner/judge.test.js`

**Interfaces:**
- Produces: `createJudgeClient(config, dependencies?)`
- Produces client method `complete({ model, maxTokens, temperature, system, userContent }) -> { text, usage }`
- `callJudge` consumes `judgeClient` without provider-specific SDK knowledge.

- [ ] Add failing tests for normalized OpenRouter and Anthropic request/response handling.
- [ ] Run the focused tests and confirm failures.
- [ ] Implement the factory and refactor `callJudge` to use `complete()`.
- [ ] Run focused tests and confirm all pass.

### Task 3: Runner, server, cost, and report integration

**Files:**
- Modify: `runner/core.js`
- Modify: `runner/run-eval.js`
- Modify: `runner/server.js`
- Modify: `runner/report.js`
- Test: `runner/core.test.js`
- Test: `runner/server.test.js`
- Test: `runner/report.test.js`

**Interfaces:**
- `runEvaluation` consumes `clients.judgeClient` and `config.judge`.
- Reports expose `metadata.judge = { provider, model, endpoint }`.

- [ ] Add failing integration and metadata tests.
- [ ] Replace Anthropic-specific names with judge-neutral names and instantiate the selected provider through the factory.
- [ ] Update estimates and actual costs to use judge-neutral pricing.
- [ ] Run focused tests and confirm all pass.

### Task 4: Operational documentation and verification

**Files:**
- Modify: `README.md`
- Modify: `.env.example`

- [ ] Document OpenRouter setup, model-slug format, optional attribution headers, and Anthropic fallback.
- [ ] Run `node --test "runner/**/*.test.js"` and require zero failures.
- [ ] Run `git diff --check` and require no whitespace errors.
