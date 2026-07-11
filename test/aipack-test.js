'use strict';

// Plain-node unit test for buildContextPackMarkdown in src/shared/aiProviders.js.
// Run: node test/aipack-test.js
// Exits 0 on full pass, 1 on any failure.

const path = require('path');
const { buildContextPackMarkdown } = require(
  path.join(__dirname, '..', 'src', 'shared', 'aiProviders')
);
const { estimateTokens } = require(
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

// ── Fixture data ──────────────────────────────────────────────────────────────
const files = [
  { name: 'README.md', content: '# Hello\n\nThis is the readme.', tokens: 10 },
  { name: 'notes.md', content: '## Notes\n\nSome important notes here.', tokens: 9 },
];

// ── Full options: instructions + manifest ─────────────────────────────────────
const full = buildContextPackMarkdown({
  files,
  instructions: 'Summarize the documents.',
  includeManifest: true,
});

check('returns markdown string', typeof full.markdown === 'string' && full.markdown.length > 0);
check('returns totalTokens as positive number', typeof full.totalTokens === 'number' && full.totalTokens > 0);
check('returns files array', Array.isArray(full.files));
check('files array length matches input', full.files.length === files.length);
check('files[0].name is README.md', full.files[0].name === 'README.md');
check('files[0].tokens is number', typeof full.files[0].tokens === 'number');
check('files[1].name is notes.md', full.files[1].name === 'notes.md');
// files summary does NOT include content or path (those stay in the caller)
check('files summary has no content key', !('content' in full.files[0]));
check('files summary has no path key', !('path' in full.files[0]));

// Markdown structure
const md = full.markdown;
check('has # Context Pack header', md.startsWith('# Context Pack'));
check('has ## Instructions section', md.includes('## Instructions'));
check('instructions content present', md.includes('Summarize the documents.'));
check('has ## Manifest section', md.includes('## Manifest'));
check('manifest lists README.md', md.includes('README.md'));
check('manifest lists notes.md', md.includes('notes.md'));
check('manifest has token display (~)', md.includes('~'));
check('has --- separator', md.includes('---'));
check('has ## FILE: README.md', md.includes('## FILE: README.md'));
check('has ## FILE: notes.md', md.includes('## FILE: notes.md'));
check('includes README content', md.includes('# Hello'));
check('includes notes content', md.includes('## Notes'));

// totalTokens must equal estimateTokens of the assembled blob (not the sum of input tokens)
check('totalTokens === estimateTokens(markdown)', full.totalTokens === estimateTokens(full.markdown));

// ── No instructions ───────────────────────────────────────────────────────────
const noInstr = buildContextPackMarkdown({ files, includeManifest: true });
check('no instructions: no ## Instructions heading', !noInstr.markdown.includes('## Instructions'));
check('no instructions: still has ## Manifest', noInstr.markdown.includes('## Manifest'));
check('no instructions: still has file sections', noInstr.markdown.includes('## FILE:'));
check('no instructions: totalTokens correct', noInstr.totalTokens === estimateTokens(noInstr.markdown));

// ── No manifest ───────────────────────────────────────────────────────────────
const noManifest = buildContextPackMarkdown({ files, instructions: 'Hello', includeManifest: false });
check('no manifest: no ## Manifest heading', !noManifest.markdown.includes('## Manifest'));
check('no manifest: still has ## Instructions', noManifest.markdown.includes('## Instructions'));
check('no manifest: still has file sections', noManifest.markdown.includes('## FILE:'));

// ── Empty files array ─────────────────────────────────────────────────────────
const emptyFiles = buildContextPackMarkdown({ files: [] });
check('empty files: returns markdown', typeof emptyFiles.markdown === 'string');
check('empty files: has header', emptyFiles.markdown.includes('# Context Pack'));
check('empty files: no FILE sections', !emptyFiles.markdown.includes('## FILE:'));
check('empty files: totalTokens >= 0', emptyFiles.totalTokens >= 0);
check('empty files: files is []', Array.isArray(emptyFiles.files) && emptyFiles.files.length === 0);

// ── No args (default) ─────────────────────────────────────────────────────────
const noArgs = buildContextPackMarkdown();
check('no args: returns markdown string', typeof noArgs.markdown === 'string');
check('no args: files is []', noArgs.files.length === 0);

// ── Instructions with whitespace-only string is suppressed ────────────────────
const wsInstr = buildContextPackMarkdown({ files, instructions: '   ', includeManifest: false });
check('whitespace-only instructions suppressed', !wsInstr.markdown.includes('## Instructions'));

// ── Manifest omitted when files is empty even if includeManifest=true ─────────
const noManifestEmpty = buildContextPackMarkdown({ files: [], includeManifest: true });
check('manifest omitted when files empty', !noManifestEmpty.markdown.includes('## Manifest'));

// ── File content appears after its FILE header ────────────────────────────────
const readmeIdx = md.indexOf('## FILE: README.md');
const readmeContentIdx = md.indexOf('# Hello');
check('README content comes after its FILE header', readmeContentIdx > readmeIdx);

// ── Order preserved ───────────────────────────────────────────────────────────
const idxReadme = md.indexOf('## FILE: README.md');
const idxNotes  = md.indexOf('## FILE: notes.md');
check('README section before notes section', idxReadme < idxNotes);

// ── Single-file pack ─────────────────────────────────────────────────────────
const single = buildContextPackMarkdown({
  files: [{ name: 'only.md', content: 'Just me.', tokens: 3 }],
  includeManifest: true,
});
check('single file: manifest lists it', single.markdown.includes('only.md'));
check('single file: FILE section present', single.markdown.includes('## FILE: only.md'));
check('single file: content present', single.markdown.includes('Just me.'));

// ── Final result ──────────────────────────────────────────────────────────────
if (failed === 0) {
  console.log('AIPACK TEST: PASS (' + passed + ' checks)');
  process.exit(0);
} else {
  console.error('AIPACK TEST: FAIL (' + failed + ' failed, ' + passed + ' passed)');
  process.exit(1);
}
