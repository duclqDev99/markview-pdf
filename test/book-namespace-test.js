'use strict';

// Plain-node integration test for:
//   src/shared/markdown.js  ->  namespaceRenderOutput
//   src/shared/buildDocument.js  ->  buildBookDocumentHtml, buildDocumentHtml (regression)
//
// Run with: node test/book-namespace-test.js
// Exits 0 on PASS, 1 on any failure.

const path = require('path');
const { render, namespaceRenderOutput } = require(path.join(__dirname, '..', 'src', 'shared', 'markdown'));
const { buildBookDocumentHtml, buildDocumentHtml } = require(path.join(__dirname, '..', 'src', 'shared', 'buildDocument'));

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

// ---- 1. Render two small docs that both contain a heading slugging to "overview" ----

const src0 = '# Overview\n\nFirst document overview section.\n\n## Details\n\nSome detail.';
const src1 = '# Overview\n\nSecond document overview section.\n\n## Notes\n\nSome notes.';

const rendered0 = render(src0, null);
const rendered1 = render(src1, null);

// Both should have an 'overview' id in their raw HTML.
check('rendered0.html contains id="overview"', rendered0.html.includes('id="overview"'));
check('rendered1.html contains id="overview"', rendered1.html.includes('id="overview"'));

// Both toc arrays should have an item with id 'overview'.
check('rendered0.toc has overview id', (rendered0.toc || []).some((h) => h.id === 'overview'));
check('rendered1.toc has overview id', (rendered1.toc || []).some((h) => h.id === 'overview'));

// ---- 2. Namespace the two outputs ----

const ns0 = namespaceRenderOutput(rendered0, 'd0');
const ns1 = namespaceRenderOutput(rendered1, 'd1');

// After namespacing, ids should be distinct.
check('ns0.html has id="d0-overview"',  ns0.html.includes('id="d0-overview"'));
check('ns1.html has id="d1-overview"',  ns1.html.includes('id="d1-overview"'));

// Original ids must NOT appear in the namespaced output.
check('ns0.html does NOT have id="overview" (raw)', !ns0.html.includes('id="overview"'));
check('ns1.html does NOT have id="overview" (raw)', !ns1.html.includes('id="overview"'));

// href="#X" links should also be rewritten.
check('ns0.html has href="#d0-overview" or no overview href',
  !ns0.html.includes('href="#overview"'));
check('ns1.html has href="#d1-overview" or no overview href',
  !ns1.html.includes('href="#overview"'));

// Toc slug/id fields should be namespaced.
const toc0Overview = (ns0.toc || []).find((h) => h.text === 'Overview');
const toc1Overview = (ns1.toc || []).find((h) => h.text === 'Overview');
check('ns0 toc Overview id === "d0-overview"', toc0Overview && toc0Overview.id === 'd0-overview');
check('ns1 toc Overview id === "d1-overview"', toc1Overview && toc1Overview.id === 'd1-overview');

// The two namespaced ids are distinct from each other.
check('d0-overview !== d1-overview',
  toc0Overview && toc1Overview && toc0Overview.id !== toc1Overview.id);

// Toc level and text should be preserved.
check('ns0 toc Overview level is 1', toc0Overview && toc0Overview.level === 1);
check('ns0 toc has Details entry', (ns0.toc || []).some((h) => h.text === 'Details' && h.id === 'd0-details'));

// ---- 3. Build book HTML from both sections ----

const sec0 = { title: 'Introduction',   html: ns0.html, toc: ns0.toc };
const sec1 = { title: 'API Reference',  html: ns1.html, toc: ns1.toc };
const coverMeta = { title: 'My Book', version: '1.0', author: 'Me' };
const opts = { theme: 'light', paper: 'A4', margin: 'normal', showToc: true, showCover: true };

const bookHtml = buildBookDocumentHtml([sec0, sec1], opts, coverMeta);

check('buildBookDocumentHtml returns a string', typeof bookHtml === 'string');
check('book html contains <!doctype html>', bookHtml.toLowerCase().includes('<!doctype html>'));

// Cover title present.
check('book html contains cover title "My Book"', bookHtml.includes('My Book'));

// At least one book-doc-break.
check('book html contains book-doc-break', bookHtml.includes('book-doc-break'));

// Section content from both docs present.
check('book html contains ns0 content', bookHtml.includes('First document overview section'));
check('book html contains ns1 content', bookHtml.includes('Second document overview section'));

// Section title h1s injected.
check('book html contains section title "Introduction"',  bookHtml.includes('Introduction'));
check('book html contains section title "API Reference"', bookHtml.includes('API Reference'));

// Combined TOC present (showToc: true).
check('book html contains doc-toc class', bookHtml.includes('doc-toc'));

// Namespaced id anchors preserved in output.
check('book html retains d0-overview id', bookHtml.includes('id="d0-overview"'));
check('book html retains d1-overview id', bookHtml.includes('id="d1-overview"'));

// ---- 4. Regression: buildDocumentHtml still works for a single doc ----

const { html: singleHtml, toc: singleToc } = render('# Hello World\n\nContent here.', null);
const singleDoc = buildDocumentHtml(singleHtml, { theme: 'light', paper: 'A4', margin: 'normal' }, { title: 'Test', toc: singleToc });

check('buildDocumentHtml returns a string', typeof singleDoc === 'string');
check('buildDocumentHtml has <!doctype html>', singleDoc.toLowerCase().includes('<!doctype html>'));
check('buildDocumentHtml includes content', singleDoc.includes('Content here'));
check('buildDocumentHtml has markdown-body class', singleDoc.includes('markdown-body'));
check('buildDocumentHtml has doc-body class', singleDoc.includes('doc-body'));

// ---- 5. buildBookDocumentHtml with showCover: false but coverMeta.title set ----
// Cover should still appear because coverMeta has a title.
const noOptCoverHtml = buildBookDocumentHtml(
  [sec0],
  { theme: 'light', paper: 'A4', margin: 'normal', showCover: false },
  { title: 'Implicit Cover' }
);
check('cover shown when coverMeta.title set even if showCover:false',
  noOptCoverHtml.includes('Implicit Cover'));

// ---- 6. buildBookDocumentHtml with empty sections ----
const emptyBook = buildBookDocumentHtml([], opts, null);
check('empty sections produces valid HTML', typeof emptyBook === 'string' && emptyBook.includes('<!doctype html>'));

// ---- Result ----
if (failed === 0) {
  console.log('BOOK-NAMESPACE TEST: PASS (' + passed + ' checks)');
  process.exit(0);
} else {
  console.error('BOOK-NAMESPACE TEST: FAIL (' + failed + ' failed, ' + passed + ' passed)');
  process.exit(1);
}
