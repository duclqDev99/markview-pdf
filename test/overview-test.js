'use strict';

// Plain-node test for src/shared/overview.js
// Run: node test/overview-test.js
// Exits 0 on full pass, 1 on any failure.

const path = require('path');
const {
  collectOverviewSources,
  buildOverviewMarkdown,
  buildOverviewPrompt,
} = require(path.join(__dirname, '..', 'src', 'shared', 'overview'));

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

// ── Fake project tree ───────────────────────────────────────────────────────
// Mirrors the shape returned by buildTree(): dirs sorted before files, each
// node has { type, name, path, children? }.  We use a Unix-style fake root so
// path.relative() produces predictable forward-slash relPaths.
const ROOT = '/fake/project';

const fakeTree = [
  // Dirs first (buildTree sort order)
  {
    type: 'dir', name: 'docs', path: `${ROOT}/docs`,
    children: [
      { type: 'file', name: 'api.md',   path: `${ROOT}/docs/api.md` },
      { type: 'file', name: 'guide.md', path: `${ROOT}/docs/guide.md` },
    ],
  },
  {
    type: 'dir', name: 'src', path: `${ROOT}/src`,
    children: [
      // Should NOT be selected — not a key file and not under docs/
      { type: 'file', name: 'internals.md', path: `${ROOT}/src/internals.md` },
    ],
  },
  // Files (sorted)
  { type: 'file', name: 'AGENTS.md',  path: `${ROOT}/AGENTS.md` },
  { type: 'file', name: 'README.md',  path: `${ROOT}/README.md` },
  { type: 'file', name: 'notes.md',   path: `${ROOT}/notes.md` },  // non-key, should be excluded
];

// ── collectOverviewSources ─────────────────────────────────────────────────
const sources    = collectOverviewSources(fakeTree);
const relPaths   = sources.map((s) => s.relPath);
const docsApiRel = ['docs/api.md', `docs${path.sep}api.md`];

check('returns array',             Array.isArray(sources));
check('picks README.md',           relPaths.includes('README.md'));
check('picks AGENTS.md',           relPaths.includes('AGENTS.md'));
check('picks docs/api.md',         docsApiRel.some((p) => relPaths.includes(p)));
check('picks docs/guide.md',       relPaths.some((p) => p.endsWith('guide.md') && p.includes('docs')));
check('excludes non-key notes.md', !relPaths.includes('notes.md'));
check('excludes src/internals.md', !relPaths.some((p) => p.includes('internals')));
check('result count is 4',         sources.length === 4);
check('result count <= 20',        sources.length <= MAX_SOURCES_CHECK());
check('each source has path',      sources.every((s) => typeof s.path === 'string' && s.path.length > 0));
check('each source has name',      sources.every((s) => typeof s.name === 'string' && s.name.length > 0));
check('each source has relPath',   sources.every((s) => typeof s.relPath === 'string' && s.relPath.length > 0));

// Key files must appear before docs/ files in the result.
const agentsIdx  = relPaths.indexOf('AGENTS.md');
const readmeIdx  = relPaths.indexOf('README.md');
const docsApiIdx = relPaths.findIndex((p) => docsApiRel.includes(p));
check('AGENTS.md precedes docs/api.md', agentsIdx !== -1 && docsApiIdx !== -1 && agentsIdx < docsApiIdx);
check('README.md precedes docs/api.md', readmeIdx !== -1 && docsApiIdx !== -1 && readmeIdx < docsApiIdx);

// Empty tree edge case.
check('empty tree returns []', JSON.stringify(collectOverviewSources([])) === '[]');
check('null-ish tree returns []', JSON.stringify(collectOverviewSources(null)) === '[]');

// Helper used above — avoids referencing internal constant directly.
function MAX_SOURCES_CHECK() { return 20; }

// ── collectOverviewSources: cap at 20 ─────────────────────────────────────
// Build a fake tree with >20 key files.
const bigTree = [];
for (let i = 1; i <= 25; i++) {
  bigTree.push({ type: 'file', name: `README${i}.md`, path: `/fake/big/README${i}.md` });
}
check('caps at 20', collectOverviewSources(bigTree).length === 20);

// ── buildOverviewMarkdown ──────────────────────────────────────────────────
const mdSingleFile = buildOverviewMarkdown({
  projectName: 'JobHub',
  date: '2026-06-16',
  files: [
    {
      relPath: 'README.md',
      headings: [
        { level: 1, text: 'JobHub' },
        { level: 2, text: 'Setup' },
      ],
    },
  ],
});

check('md: returns string',                     typeof mdSingleFile === 'string');
check('md: contains title',                     mdSingleFile.includes('# JobHub — Project Overview'));
check('md: contains generated date',            mdSingleFile.includes('2026-06-16'));
check('md: contains relPath bullet',            mdSingleFile.includes('- README.md'));
check('md: H1 indented 2 spaces',              mdSingleFile.includes('  - JobHub'));
check('md: H2 indented 4 spaces',              mdSingleFile.includes('    - Setup'));
check('md: contains Documents section',         mdSingleFile.includes('## Documents'));
check('md: contains Structure section',         mdSingleFile.includes('## Structure'));
check('md: singular "document" for count 1',   mdSingleFile.includes('1 document'));
check('md: singular not plural',               !mdSingleFile.includes('1 documents'));

// Determinism: same inputs must produce identical output.
const mdAgain = buildOverviewMarkdown({
  projectName: 'JobHub',
  date: '2026-06-16',
  files: [
    {
      relPath: 'README.md',
      headings: [
        { level: 1, text: 'JobHub' },
        { level: 2, text: 'Setup' },
      ],
    },
  ],
});
check('md: deterministic', mdSingleFile === mdAgain);

// Multiple files — count and plural form.
const mdMulti = buildOverviewMarkdown({
  projectName: 'X',
  date: '2026-01-01',
  files: [
    { relPath: 'a.md', headings: [] },
    { relPath: 'b.md', headings: [{ level: 3, text: 'Appendix' }] },
  ],
});
check('md: plural "documents" for count 2',    mdMulti.includes('2 documents'));
check('md: H3 indented 6 spaces',              mdMulti.includes('      - Appendix'));
check('md: includes both file relPaths',        mdMulti.includes('a.md') && mdMulti.includes('b.md'));

// ── buildOverviewPrompt ────────────────────────────────────────────────────
const promptOut = buildOverviewPrompt({
  projectName: 'JobHub',
  files: [
    { relPath: 'README.md',    content: '# JobHub\nA job tracking app.' },
    { relPath: 'docs/api.md',  content: '## API\nREST endpoints.' },
  ],
});

check('prompt: returns string',                 typeof promptOut === 'string');
check('prompt: contains project name',          promptOut.includes('JobHub'));
check('prompt: contains FILE marker for README', promptOut.includes('### FILE: README.md'));
check('prompt: contains FILE marker for api',   promptOut.includes('### FILE: docs/api.md'));
check('prompt: embeds README content',          promptOut.includes('A job tracking app.'));
check('prompt: embeds api.md content',          promptOut.includes('REST endpoints.'));
check('prompt: mentions Purpose',               promptOut.includes('Purpose'));
check('prompt: mentions Architecture',          promptOut.includes('Architecture'));
check('prompt: mentions Key Documents',         promptOut.includes('Key Documents'));
check('prompt: mentions Getting Started',       promptOut.includes('Getting Started'));
check('prompt: instructs grounding in docs',    promptOut.toLowerCase().includes('only'));

// ── Final result ───────────────────────────────────────────────────────────
if (failed === 0) {
  console.log('OVERVIEW TEST: PASS (' + passed + ' checks)');
  process.exit(0);
} else {
  console.error('OVERVIEW TEST: FAIL (' + failed + ' failed, ' + passed + ' passed)');
  process.exit(1);
}
