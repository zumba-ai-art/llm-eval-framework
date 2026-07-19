// runner/server.js
require('dotenv').config();
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const { estimateCost, partitionManualOnly, runEvaluation: realRunEvaluation } = require('./core');
const { buildJsonReport, writeReportFiles } = require('./report');
const { normalizeForReport } = require('./finalize');
const { createJudgeClient } = require('./judge-client');
const { selectTarget, sanitizeRegistry } = require('./target-registry');
const { createTargetClient } = require('./target-client');

function filterAuto(tests, dim) {
  const byDim = !dim || dim === 'ALL' ? tests : tests.filter((t) => t.dim === dim);
  return partitionManualOnly(byDim).auto;
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function createApp({
  config, tests, clients, runEvaluation = realRunEvaluation, targetClientFactory = createTargetClient, htmlPath, reportsDir,
}) {
  function selectedTarget(urlOrId) {
    const id = typeof urlOrId === 'string' ? urlOrId : urlOrId.searchParams.get('target');
    return selectTarget(config.targets, id || config.targets.defaultTarget, config.judge.model);
  }

  function configForTarget(target) {
    return {
      ...config,
      target,
      pricing: {
        ...config.pricing,
        targetInputPerM: target.inputPricePerM,
        targetOutputPerM: target.outputPricePerM,
      },
    };
  }

  function selectRequestTarget(res, urlOrId) {
    try {
      return selectedTarget(urlOrId);
    } catch (err) {
      sendJson(res, 400, { error: err.message });
      return null;
    }
  }

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(fs.readFileSync(htmlPath, 'utf8'));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/tests') {
        sendJson(res, 200, tests);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/targets') {
        sendJson(res, 200, sanitizeRegistry(config.targets));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/estimate') {
        const target = selectRequestTarget(res, url);
        if (!target) return;
        const auto = filterAuto(tests, url.searchParams.get('dim'));
        sendJson(res, 200, { ...estimateCost(auto, configForTarget(target).pricing), targetId: target.id });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/run') {
        const target = selectRequestTarget(res, url);
        if (!target) return;
        const dim = url.searchParams.get('dim');
        const ref = url.searchParams.get('ref') || `AI-EVAL-${Date.now()}`;
        const auto = filterAuto(tests, dim);
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        const partialDir = path.join(reportsDir, `${ref}-${target.id}-partial`);
        const { actualCost } = await runEvaluation({
          tests: auto,
          config: configForTarget(target),
          clients: { ...clients, targetClient: targetClientFactory(target) },
          partialDir,
          onProgress: (e) => { res.write(`event: test\ndata: ${JSON.stringify(e.result)}\n\n`); },
        });
        res.write(`event: done\ndata: ${JSON.stringify({ ref, targetId: target.id, actualCost })}\n\n`);
        res.end();
        return;
      }
      if (req.method === 'POST' && url.pathname === '/api/finalize') {
        const state = JSON.parse(await readBody(req));
        const target = selectRequestTarget(res, state.targetId || config.targets.defaultTarget);
        if (!target) return;
        const hasResults = state.results && typeof state.results === 'object'
          && Object.keys(state.results).length > 0;
        if (hasResults && state.resultsTargetId !== target.id) {
          sendJson(res, 400, {
            error: `Results target must be present and match selected target "${target.id}"`,
          });
          return;
        }
        const { results, meta } = normalizeForReport(state);
        const report = buildJsonReport({
          ref: meta.ref || `AI-EVAL-${Date.now()}`,
          lead: meta.lead || null,
          mode: 'openai-compatible',
          targetConfig: target,
          judgeConfig: config.judge,
          allTests: tests,
          results,
          generatedAt: new Date().toISOString(),
          actualCost: state.actualCost || null,
        });
        const baseName = `${report.metadata.ref}-final`;
        const { jsonPath, mdPath } = writeReportFiles(report, reportsDir, baseName);
        sendJson(res, 200, { ok: true, jsonPath, mdPath, verdict: report.summary.overallVerdict });
        return;
      }
      if (req.method === 'GET' && url.pathname.startsWith('/api/report/')) {
        const ref = path.basename(decodeURIComponent(url.pathname.replace('/api/report/', '')));
        const file = path.join(reportsDir, `${ref}-final.json`);
        if (!fs.existsSync(file)) { sendJson(res, 404, { error: 'not found' }); return; }
        sendJson(res, 200, JSON.parse(fs.readFileSync(file, 'utf8')));
        return;
      }
      sendJson(res, 404, { error: 'not found' });
    } catch (err) {
      if (res.headersSent) {
        // SSE already started — signal the error in-stream instead of re-sending headers
        res.write(`event: error\ndata: ${JSON.stringify({ error: err.message })}\n\n`);
        res.end();
      } else {
        sendJson(res, 500, { error: err.message });
      }
    }
  });
}

async function start() {
  const { loadConfig } = require('./config');
  const config = await loadConfig();
  const tests = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'test-suite', 'tests.json'), 'utf8'));
  const clients = {
    judgeClient: createJudgeClient(config.judge),
  };
  const port = parseInt(process.env.EVAL_SERVER_PORT || '4100', 10);
  const server = createApp({
    config, tests, clients,
    targetClientFactory: createTargetClient,
    htmlPath: path.join(__dirname, '..', 'tools', 'eval-tool.html'),
    reportsDir: path.join(__dirname, '..', 'reports'),
  });
  server.listen(port, () => {
    console.log(`Salt Bank eval frontend: http://localhost:${port}`);
    console.log(`Judge: ${config.judge.model} via ${config.judge.provider}`);
    const defaultTarget = config.targets.targets.find((target) => target.id === config.targets.defaultTarget);
    console.log(`DATA ROUTING: ${defaultTarget.dataRoutingNote}`);
  });
}

module.exports = { createApp, start };

if (require.main === module) {
  start().catch((err) => { console.error(err.stack || err.message); process.exitCode = 1; });
}
