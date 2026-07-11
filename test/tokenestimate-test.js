'use strict';

// Plain-node test (no test framework) for src/shared/tokenEstimate.js.
// Run: node test/tokenestimate-test.js
// Exits 0 on full pass, 1 on any failure.

const path = require('path');
const { estimateTokens, formatTokens } = require(
  path.join(__dirname, '..', 'src', 'shared', 'tokenEstimate')
);

let passed = 0;
let failed = 0;

function check(label, condition) {
  if (condition) {
    passed++;
  } else {
    console.error('FAIL:', label);
    failed++;
  }
}

// ── estimateTokens: edge / non-string inputs ───────────────────────────────
check('empty string returns 0',   estimateTokens('') === 0);
check('null returns 0',           estimateTokens(null) === 0);
check('undefined returns 0',      estimateTokens(undefined) === 0);
check('number arg returns 0',     estimateTokens(42) === 0);
check('object arg returns 0',     estimateTokens({}) === 0);

// ── estimateTokens: English paragraph ballpark ────────────────────────────
// Requirement: result must be in [0.5 * words*1.3 … 2 * words*1.3].
const para =
  'The quick brown fox jumps over the lazy dog. ' +
  'Pack my box with five dozen liquor jugs. ' +
  'How vexingly quick daft zebras jump.';
const wordCount = para.split(/\s+/).filter(Boolean).length;
const paraTokens = estimateTokens(para);
const lo = Math.floor(wordCount * 1.3 * 0.5);
const hi = Math.ceil(wordCount * 1.3 * 2);
check(
  'English para tokens (' + paraTokens + ') in sane range [' + lo + '..' + hi + '] for ' + wordCount + ' words',
  paraTokens >= lo && paraTokens <= hi
);

// ── estimateTokens: monotonic (longer text -> not fewer tokens) ────────────
const short  = 'Hello world';
const medium = 'Hello world, this is a slightly longer sentence with punctuation.';
const long   = medium + ' ' + medium + ' And even more text appended to make this clearly the longest.';
check('monotonic: short <= medium',   estimateTokens(short) <= estimateTokens(medium));
check('monotonic: medium <= long',    estimateTokens(medium) <= estimateTokens(long));
check('strictly longer gives more',   estimateTokens(long) > estimateTokens(short));

// ── estimateTokens: CJK strings ───────────────────────────────────────────
// Pure CJK: every char should count as a token, so result >= char count.
const cjkStr   = '日本語テスト文章'; // 日本語テスト文章
const cjkCount = (cjkStr.match(/[　-鿿＀-￯]/g) || []).length;
const cjkToks  = estimateTokens(cjkStr);
check('CJK-only string: token count (' + cjkToks + ') === CJK char count (' + cjkCount + ')',
  cjkToks === cjkCount);
check('CJK char count equals string length (' + cjkStr.length + ')',
  cjkCount === cjkStr.length);

// Mixed CJK + Latin: result must be >= the CJK char count alone.
const mixed     = '日本語 Hello World テスト';
const mixedCjk  = (mixed.match(/[　-鿿＀-￯]/g) || []).length;
const mixedToks = estimateTokens(mixed);
check('Mixed CJK+Latin: tokens (' + mixedToks + ') >= CJK chars (' + mixedCjk + ')',
  mixedToks >= mixedCjk);

// Full-width forms (＀-￯) are also counted.
const fullwidth = 'Ｈｅｌｌｏ'; // ＨｅｌｌｏEFF
const fwCount   = (fullwidth.match(/[　-鿿＀-￯]/g) || []).length;
check('Full-width: all 5 chars detected as CJK-class', fwCount === 5);
check('Full-width: estimateTokens >= char count',
  estimateTokens(fullwidth) >= fwCount);

// ── formatTokens ──────────────────────────────────────────────────────────
check('formatTokens(0) === "~0"',          formatTokens(0) === '~0');
check('formatTokens(1) === "~1"',          formatTokens(1) === '~1');
check('formatTokens(512) === "~512"',      formatTokens(512) === '~512');
check('formatTokens(999) === "~999"',      formatTokens(999) === '~999');
check('formatTokens(1000) === "~1.0k"',    formatTokens(1000) === '~1.0k');
check('formatTokens(1234) === "~1.2k"',    formatTokens(1234) === '~1.2k');
check('formatTokens(1234) starts "~1.2k"', formatTokens(1234).startsWith('~1.2k'));
check('formatTokens(5500) === "~5.5k"',    formatTokens(5500) === '~5.5k');
check('formatTokens(9000) === "~9.0k"',    formatTokens(9000) === '~9.0k');
check('formatTokens(10000) === "~10k"',    formatTokens(10000) === '~10k');
check('formatTokens(13000) === "~13k"',    formatTokens(13000) === '~13k');
check('formatTokens(100000) === "~100k"',  formatTokens(100000) === '~100k');

// ── Final result ──────────────────────────────────────────────────────────
if (failed === 0) {
  console.log('TOKENESTIMATE TEST: PASS (' + passed + ' checks)');
  process.exit(0);
} else {
  console.error('TOKENESTIMATE TEST: FAIL (' + failed + ' failed, ' + passed + ' passed)');
  process.exit(1);
}
