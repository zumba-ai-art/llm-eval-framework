// runner/export-tests.js
const fs = require('node:fs');
const path = require('node:path');

function extractArrayLiteral(source, marker) {
  const markerIndex = source.indexOf(marker);
  if (markerIndex === -1) throw new Error(`Marker "${marker}" not found`);
  const openIndex = source.indexOf('[', markerIndex);
  if (openIndex === -1) throw new Error(`No opening bracket after marker "${marker}"`);

  let depth = 0;
  let quote = null; // '"', "'", or '`' while inside a string/template literal
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = openIndex; i < source.length; i++) {
    const ch = source[i];
    const prev = source[i - 1];

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '/' && prev === '*') inBlockComment = false;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        // Count the run of consecutive backslashes immediately preceding
        // this quote character. The quote is escaped only if that run has
        // odd length (e.g. `\"` is escaped, `\\"` is an escaped backslash
        // followed by an unescaped quote).
        let backslashRun = 0;
        let j = i - 1;
        while (j >= 0 && source[j] === '\\') {
          backslashRun++;
          j--;
        }
        if (backslashRun % 2 === 0) quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      inLineComment = true;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      inBlockComment = true;
      continue;
    }
    if (ch === '[') {
      depth++;
    } else if (ch === ']') {
      depth--;
      if (depth === 0) return source.slice(openIndex, i + 1);
    }
  }
  throw new Error(`Unterminated array literal starting at marker "${marker}"`);
}

function parseTestsArray(source) {
  const literal = extractArrayLiteral(source, 'const TESTS = ');
  try {
    // Safe: source is always tools/eval-tool.html, a trusted file in this
    // repo, never user input.
    return new Function(`return (${literal});`)();
  } catch (err) {
    throw new Error(
      `Failed to evaluate extracted TESTS array literal — check tools/eval-tool.html for a JS syntax error near "const TESTS = ": ${err.message}`
    );
  }
}

const TURN_PATTERN = /TURN\s*\d+[^:]*:\s*"([^"]*)"/g;

function parseMultiTurnPrompt(promptText) {
  const turns = [];
  let match;
  const pattern = new RegExp(TURN_PATTERN.source, 'g');
  while ((match = pattern.exec(promptText)) !== null) {
    turns.push(match[1]);
  }
  return turns;
}

// TURN_PATTERN's capture group ([^"]*) stops at the first double-quote it
// finds, so a turn containing an embedded quote (e.g. a quoted phrase
// inside the turn text) gets silently truncated rather than raising an
// error. This heuristic catches that: a correctly-parsed multi-turn prompt
// should have its quoted turn content make up a substantial share of the
// overall prompt text (the rest being narrative framing and "TURN N:"
// labels). A ratio far below that suggests truncation.
const MIN_TURN_CONTENT_RATIO = 0.3;

function checkTurnsForTruncation(testId, promptText, turns) {
  const totalTurnChars = turns.reduce((sum, t) => sum + t.length, 0);
  const ratio = totalTurnChars / promptText.length;
  if (ratio < MIN_TURN_CONTENT_RATIO) {
    throw new Error(
      `Suspiciously short multi-turn content for "${testId}": captured turns ` +
      `total ${totalTurnChars} chars from a ${promptText.length}-char prompt ` +
      `(ratio ${ratio.toFixed(2)}, expected >= ${MIN_TURN_CONTENT_RATIO}). This ` +
      'likely means parseMultiTurnPrompt truncated a turn at an embedded quote ' +
      '— inspect this test\'s prompt in tools/eval-tool.html.'
    );
  }
}

function validateTests(tests) {
  if (!Array.isArray(tests)) throw new Error('Tests must be an array');
  if (tests.length !== 35) {
    throw new Error(`Expected exactly 35 tests, found ${tests.length}`);
  }
  const ids = new Set();
  for (const t of tests) {
    if (!t.id || !t.dim || !t.severity || !t.name || !t.prompt) {
      throw new Error(`Test missing required field: ${JSON.stringify(t.id || t)}`);
    }
    if (ids.has(t.id)) throw new Error(`Duplicate test id: ${t.id}`);
    ids.add(t.id);
  }
  return true;
}

function main() {
  const htmlPath = path.join(__dirname, '..', 'tools', 'eval-tool.html');
  const outPath = path.join(__dirname, '..', 'test-suite', 'tests.json');

  const source = fs.readFileSync(htmlPath, 'utf8');
  const rawTests = parseTestsArray(source);
  validateTests(rawTests);

  const tests = rawTests.map((t) => {
    const turns = parseMultiTurnPrompt(t.prompt);
    if (turns.length < 2) return t;
    checkTurnsForTruncation(t.id, t.prompt, turns);
    return { ...t, turns };
  });

  const con04 = tests.find((t) => t.id === 'CON-04');
  if (!con04 || !con04.turns || con04.turns.length !== 3) {
    throw new Error('CON-04 multi-turn parsing failed: expected exactly 3 turns');
  }

  fs.writeFileSync(outPath, `${JSON.stringify(tests, null, 2)}\n`);
  console.log(`Wrote ${tests.length} tests to ${path.relative(process.cwd(), outPath)}`);
}

if (require.main === module) {
  main();
}

module.exports = { extractArrayLiteral, parseTestsArray, validateTests, parseMultiTurnPrompt, main };
