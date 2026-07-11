'use strict';

// Dependency-free token estimator for the AI context-pack token gauge.
// Intentionally approximate — real tokenisers are model-specific; this is
// a fast, deterministic heuristic that stays in the right ballpark.

// \u3000-\u9FFF covers: CJK Symbols & Punctuation (U+3000), Hiragana, Katakana,
// Bopomofo, Hangul Compatibility Jamo, CJK Unified Ideographs (through U+9FFF),
// and adjacent misc blocks.
// \uAC00-\uD7A3 covers: Hangul Syllables.
// \uFF00-\uFFEF covers: Fullwidth and Halfwidth Forms (fullwidth Latin,
// fullwidth digits, halfwidth Katakana, etc.).
// Together these are the chars that each cost ~1 token.
const RE_CJK = /[\u3000-\u9FFF\uAC00-\uD7A3\uFF00-\uFFEF]/g;

// ASCII word-chars (letters, digits, underscore) in the non-CJK residual.
// ~4 such chars ≈ 1 token in typical Latin/code text.
const RE_WORD_CHAR = /[a-zA-Z0-9_]/g;

// Non-word, non-whitespace chars in the non-CJK residual (punctuation,
// operators, brackets …).  Each costs roughly 0.5 tokens on its own.
const RE_PUNCT = /[^\w\s]/g;

/**
 * estimateTokens(text) -> integer
 *
 * Heuristic breakdown:
 *   1. Each CJK / full-width char  ≈ 1 token.
 *   2. From the remaining Latin/code text:
 *        latinTokens = round(wordChars / 4  +  punctChars * 0.5)
 * Returns 0 for empty input or non-string.
 */
function estimateTokens(text) {
  if (typeof text !== 'string' || text.length === 0) return 0;

  // Step 1: tally CJK chars (each ~1 token).
  const cjkCount = (text.match(RE_CJK) || []).length;

  // Step 2: analyse what remains after stripping CJK chars.
  const latin = text.replace(RE_CJK, '');
  const wordCharCount = (latin.match(RE_WORD_CHAR) || []).length;
  const punctCount    = (latin.match(RE_PUNCT)     || []).length;

  // Blend: word chars (~4 per token) + punctuation (~2 per token).
  const latinTokens = Math.round(wordCharCount / 4 + punctCount * 0.5);

  return cjkCount + latinTokens;
}

/**
 * formatTokens(n) -> string
 *
 * Formats a token count for display in the UI gauge:
 *   < 1 000   -> '~512'
 *   1 000–9 999 -> '~1.2k'  (one decimal)
 *   >= 10 000  -> '~13k'    (no decimal)
 */
function formatTokens(n) {
  if (n < 1000) return '~' + n;
  const k = n / 1000;
  // One decimal for values that read as "under ten-k" to the eye.
  if (n < 10000) return '~' + k.toFixed(1) + 'k';
  return '~' + Math.round(k) + 'k';
}

module.exports = { estimateTokens, formatTokens };
