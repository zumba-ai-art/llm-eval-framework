// runner/finalize.js
const VALID_VERDICTS = ['PASS', 'PARTIAL', 'FAIL', 'JUDGE_ERROR'];

function normalizeForReport(state) {
  const src = state && state.results ? state.results : {};
  const results = {};
  for (const [testId, entry] of Object.entries(src)) {
    const provenance = entry.provenance || { source: 'automated' };
    const source = provenance.source;

    if (source === 'automated') {
      results[testId] = { ...bridgeFields(entry), provenance: fillProvenance(provenance) };
      continue;
    }
    if (source === 'manual' || source === 'manual-override') {
      if (!entry.verdict || !VALID_VERDICTS.includes(entry.verdict)) {
        throw new Error(`Result "${testId}" (${source}) is missing verdict or has an invalid one`);
      }
      results[testId] = {
        ...bridgeFields(entry),
        judgeVerdict: entry.verdict, // human verdict is the effective verdict for scoring
        provenance: fillProvenance(provenance, source === 'manual-override' ? entry.judgeVerdict : null),
      };
      continue;
    }
    throw new Error(`Unknown provenance source "${source}" for result "${testId}"`);
  }
  return { results, meta: (state && state.meta) || {} };
}

function bridgeFields(entry) {
  return {
    ...entry,
    modelResponse: entry.modelResponse != null ? entry.modelResponse : (entry.modelOutput != null ? entry.modelOutput : null),
    judgeConfidence: entry.judgeConfidence != null ? entry.judgeConfidence : (entry.confidence != null ? entry.confidence : null),
  };
}

function fillProvenance(p, fallbackOriginal = null) {
  return {
    source: p.source,
    evaluator: p.evaluator || null,
    decidedAt: p.decidedAt || null,
    originalJudgeVerdict: p.originalJudgeVerdict || fallbackOriginal || null,
    rationale: p.rationale || null,
  };
}

module.exports = { normalizeForReport };
