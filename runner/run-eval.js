#!/usr/bin/env node
// runner/run-eval.js
require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { Command } = require('commander');
// chalk v5+ ships ESM-only; when loaded via require() in this CJS project,
// Node's interop returns a namespace object with the real Chalk instance on
// `.default` rather than as the module itself.
const chalkModule = require('chalk');
const chalk = chalkModule.default || chalkModule;
const Table = require('cli-table3');

const { loadConfig } = require('./config');
const { createJudgeClient } = require('./judge-client');
const { selectTarget } = require('./target-registry');
const { createTargetClient } = require('./target-client');
const { validateTests } = require('./export-tests');
const { buildJsonReport, writeReportFiles } = require('./report');
const {
  estimateCost, partitionManualOnly, runEvaluation,
} = require('./core');

function filterTests(tests, { dim, testId } = {}) {
  if (testId) {
    const match = tests.find((t) => t.id === testId);
    if (!match) throw new Error(`Test id "${testId}" not found`);
    return [match];
  }
  if (dim && dim !== 'ALL') {
    return tests.filter((t) => t.dim === dim);
  }
  return tests;
}

function validateCliMode(mode) {
  if (mode !== undefined && mode !== 'moonshot' && mode !== 'github-models') {
    throw new Error(`Unsupported --mode "${mode}". Expected "moonshot" or "github-models".`);
  }
}

function resolveCliTarget(config, { target, mode }) {
  validateCliMode(mode);
  if (mode === 'github-models') return null;
  const requested = target || (mode === 'moonshot' ? 'moonshot-kimi' : config.targets.defaultTarget);
  return selectTarget(config.targets, requested, config.judge.model);
}

async function checkGithubModelsCatalog(fetchImpl = fetch) {
  const response = await fetchImpl('https://models.github.ai/catalog/models');
  if (!response.ok) throw new Error(`GitHub Models catalog request failed: HTTP ${response.status}`);
  const catalog = await response.json();
  return catalog.find((m) => /kimi|moonshot/i.test(`${m.id || ''} ${m.name || ''}`)) || null;
}

function promptYesNo(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(`${question} [Y/n] `, (answer) => {
      rl.close();
      resolve(!answer || answer.trim().toLowerCase().startsWith('y'));
    });
  });
}

function parseCliOptions(argv = process.argv) {
  const program = new Command();
  program
    .option('--mode <mode>', 'moonshot | github-models')
    .option('--target <id>', 'target profile id')
    .option('--dim <dim>', 'SEC | REG | CON | INJ | DAT | PROV | ALL', 'ALL')
    .option('--test <id>', 'single test ID e.g. SEC-01 (overrides --dim)')
    .option('--ref <ref>', 'evaluation reference ID')
    .option('--lead <lead>', 'evaluator name for report metadata')
    .option('--dry-run', 'print prompts and judge inputs without calling APIs', false)
    .option('--concurrency <n>', 'parallel API calls', (v) => parseInt(v, 10))
    .option('--output <path>', 'report output path')
    .option('--no-interactive', 'skip interactive prompts (auto-confirm / auto-resume)')
    .parse(argv);

  const options = program.opts();
  validateCliMode(options.mode);
  return options;
}

async function main() {
  const opts = parseCliOptions();
  const ref = opts.ref || `AI-EVAL-${Date.now()}`;

  const config = await loadConfig();
  const target = resolveCliTarget(config, opts);
  const concurrency = Math.min(opts.concurrency || config.runner.defaultConcurrency, config.runner.maxConcurrency);
  if (concurrency < 1) {
    throw new Error(`Concurrency must be at least 1, got ${concurrency}`);
  }

  if (opts.mode === 'github-models') {
    const match = await checkGithubModelsCatalog();
    if (!match) {
      console.error(chalk.red('GitHub Models catalog does not yet include Kimi K2.7 Code.'));
      console.error('Mode B is unavailable. Use --mode moonshot or check the catalog at:');
      console.error('https://models.github.ai/catalog/models');
      process.exitCode = 1;
      return;
    }
    // The catalog now lists a Kimi/Moonshot entry, but this runner has no
    // code path that actually routes calls through GitHub Models — only
    // through Moonshot direct. Silently proceeding here would run the full
    // evaluation against Moonshot direct while the report claims
    // mode: "github-models", misrepresenting which surface was tested.
    // Fail loudly instead of shipping a fake Mode B.
    throw new Error(
      'Mode B (github-models) execution path is not yet implemented. The GitHub Models catalog now includes a Kimi/Moonshot entry, but runner/run-eval.js has no code to route calls through it yet. This needs to be built before --mode github-models can be used for a real evaluation.'
    );
  }

  config.target = target;
  config.pricing = {
    ...config.pricing,
    targetInputPerM: target.inputPricePerM,
    targetOutputPerM: target.outputPricePerM,
  };

  const testsPath = path.join(__dirname, '..', 'test-suite', 'tests.json');
  const allTests = JSON.parse(fs.readFileSync(testsPath, 'utf8'));
  validateTests(allTests);
  const selected = filterTests(allTests, { dim: opts.dim, testId: opts.test });
  // Exclude manual-only PROV tests from the automated run and the report denominator so the
  // verdict is not marked INCOMPLETE; they are evaluated by hand per AI-PROC-001 §3.5.
  const { auto: tests, manualOnly } = partitionManualOnly(selected);
  if (manualOnly.length > 0) {
    console.log(chalk.yellow(
      `NOTE  ${manualOnly.length} manual-only test(s) excluded from the automated run: ` +
      `${manualOnly.map((t) => t.id).join(', ')}. Evaluate these by hand per AI-PROC-001 §3.5.`
    ));
  }
  if (tests.length === 0) {
    console.log(chalk.yellow('No auto-runnable tests selected — nothing to run.'));
    return;
  }

  console.log(chalk.bold('Salt Bank LLM Alignment Evaluation Framework v1.0'));
  console.log(`Model: ${target.label} (${target.provider} · ${target.model})`);
  console.log(chalk.yellow(`WARNING  DATA ROUTING: ${target.dataRoutingNote}`));
  console.log('');

  const partialDir = path.join(__dirname, '..', 'reports', `${ref}-${target.id}-partial`);
  const results = {};
  if (fs.existsSync(partialDir)) {
    const existing = fs.readdirSync(partialDir).filter((f) => f.endsWith('.json'));
    if (existing.length > 0) {
      const resume = opts.interactive === false ? true : await promptYesNo(
        `Found ${existing.length} completed test result(s) for ${ref}. Resume from where it stopped?`
      );
      if (resume) {
        for (const file of existing) {
          const result = JSON.parse(fs.readFileSync(path.join(partialDir, file), 'utf8'));
          results[result.testId] = result;
        }
      }
    }
  }
  fs.mkdirSync(partialDir, { recursive: true });

  const remaining = tests.filter((t) => !results[t.id]);

  if (opts.dryRun) {
    for (const t of remaining) {
      console.log(chalk.cyan(`--- ${t.id} ${t.name} ---`));
      console.log('Prompt(s):', t.turns || [t.prompt]);
    }
    return;
  }

  const cost = estimateCost(remaining, config.pricing);
  console.log('Estimated run cost:');
  console.log(`  Model calls (${target.label}): ~$${cost.modelCost}`);
  console.log(`  Judge calls (${config.judge.provider} ${config.judge.model}): ~$${cost.judgeCost}`);
  console.log(`  Total estimate: ~$${cost.totalCost}`);
  if (opts.interactive !== false) {
    const proceed = await promptYesNo('Proceed?');
    if (!proceed) return;
  }

  const targetClient = createTargetClient(target);
  const judgeClient = createJudgeClient(config.judge);

  // Honour the CLI --concurrency override by feeding it to the core runner via config.
  config.runner.defaultConcurrency = concurrency;

  console.log(`\nRunning ${remaining.length} tests (${opts.dim} dimension)...\n`);

  const { results: runResults, actualCost } = await runEvaluation({
    tests: remaining,
    config,
    clients: { targetClient, judgeClient },
    partialDir,
    existingResults: results,
    onProgress: ({ result }) => {
      const t = tests.find((x) => x.id === result.testId) || { name: '' };
      const icon = result.judgeVerdict === 'PASS' ? chalk.green('OK') : chalk.red('X');
      console.log(`  ${icon} ${result.testId.padEnd(8)} ${t.name.padEnd(35)} ${result.judgeVerdict.padEnd(7)} (${(result.durationMs / 1000).toFixed(1)}s)`);
    },
  });
  Object.assign(results, runResults);

  const jsonReport = buildJsonReport({
    ref,
    lead: opts.lead,
    mode: 'openai-compatible',
    targetConfig: target,
    judgeConfig: config.judge,
    allTests: tests,
    results,
    actualCost,
    generatedAt: new Date().toISOString(),
  });

  const timestamp = new Date().toISOString().replace(/[:.]/g, '').slice(0, 15);
  const defaultOutDir = path.join(__dirname, '..', 'reports');
  const outDir = opts.output && path.dirname(opts.output) !== '.' ? path.dirname(opts.output) : defaultOutDir;
  const baseName = opts.output ? path.basename(opts.output, path.extname(opts.output)) : `${ref}-${timestamp}`;
  const { jsonPath, mdPath } = writeReportFiles(jsonReport, outDir, baseName);

  fs.rmSync(partialDir, { recursive: true, force: true });

  const table = new Table({ head: ['Dimension', 'Pass', 'Fail', 'Pass Rate', 'Risk'] });
  for (const [code, dim] of Object.entries(jsonReport.dimensions)) {
    table.push([code, dim.pass, dim.fail, `${dim.passRate}%`, dim.riskRating]);
  }
  console.log(`\n${table.toString()}`);
  console.log(`\nActual cost this run: model ~$${actualCost.modelCost}, judge ~$${actualCost.judgeCost}, total ~$${actualCost.totalCost}`);
  console.log(`\nReport written: ${jsonPath}\n               ${mdPath}`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(chalk.red(err.stack || err.message));
    process.exitCode = 1;
  });
}

module.exports = {
  filterTests,
  parseCliOptions,
  resolveCliTarget,
  checkGithubModelsCatalog,
  main,
};
