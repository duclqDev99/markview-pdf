'use strict';

// End-to-end test for PDF bookmarks (outline) injection.
// Renders a long multi-heading markdown document in an offscreen BrowserWindow
// (javascript:true), collects heading positions via executeJavaScript, injects an
// /Outlines tree with pdfOutline, then validates the result with pdf-lib.
// Run with: node_modules/.bin/electron test/bookmarks-test.js
// Exits 0 on PASS, 1 on any failure.

const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PDFDocument, PDFName } = require('pdf-lib');
const { render } = require('../src/shared/markdown');
const { buildDocumentHtml } = require('../src/shared/buildDocument');
const { computeOutlineItems, injectOutline } = require('../src/shared/pdfOutline');

// Build a long markdown document with many h1/h2/h3 headings spread across
// enough paragraphs to push the rendered output well past a single PDF page.
function buildLongMarkdown() {
  // Three long paragraphs are repeated to bulk up each section so headings land
  // on distinct pages in the printed PDF.
  const para =
    'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor ' +
    'incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud ' +
    'exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat. Duis aute irure ' +
    'dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur. ' +
    'Excepteur sint occaecat cupidatat non proident, sunt in culpa qui officia deserunt mollit ' +
    'anim id est laborum.';

  const lines = [];
  for (let chapter = 1; chapter <= 6; chapter++) {
    lines.push(`# Chapter ${chapter}: Main Topic`);
    lines.push('');
    lines.push(para);
    lines.push('');
    lines.push(para);
    lines.push('');
    for (let section = 1; section <= 4; section++) {
      lines.push(`## Section ${chapter}.${section}`);
      lines.push('');
      // Several paragraphs per section to push content across page boundaries.
      for (let p = 0; p < 4; p++) {
        lines.push(para);
        lines.push('');
      }
      for (let sub = 1; sub <= 2; sub++) {
        lines.push(`### Subsection ${chapter}.${section}.${sub}`);
        lines.push('');
        lines.push(para);
        lines.push('');
        lines.push(para);
        lines.push('');
      }
    }
  }
  return lines.join('\n');
}

async function run() {
  const src = buildLongMarkdown();
  const { html, toc } = render(src, null);

  const opts = {
    theme: 'light',
    font: 'system',
    fontSize: 14,
    lineHeight: 1.5,
    paper: 'A4',
    margin: 'normal',
    showPageNumbers: false,
    showToc: false,
    showCover: false,
  };
  const doc = buildDocumentHtml(html, opts, { title: 'Bookmarks Test', toc });

  const tmpHtml = path.join(os.tmpdir(), 'markview-bookmarks-test.html');
  fs.writeFileSync(tmpHtml, doc, 'utf8');

  // javascript:true so executeJavaScript can query heading bounding rects.
  const win = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, javascript: true },
  });

  try {
    await win.loadFile(tmpHtml);
    await new Promise((r) => setTimeout(r, 300)); // let layout/fonts settle

    // Collect headings using exactly the same snippet as the main-process pdf:export handler.
    const headings = await win.webContents.executeJavaScript(
      "Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).map(function(h){var r=h.getBoundingClientRect();return {tag:h.tagName.toLowerCase(), id:h.id||'', text:(h.innerText||h.textContent||'').trim(), top:r.top + (window.scrollY||document.documentElement.scrollTop||0)};}).filter(function(h){return h.text;})"
    );

    if (!Array.isArray(headings) || headings.length === 0) {
      console.error('BOOKMARKS TEST: FAIL — no headings collected, got:', headings);
      app.exit(1);
      return;
    }
    console.log('Collected', headings.length, 'headings');

    const data = await win.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: false,
      headerTemplate: '<span></span>',
      footerTemplate: '<span></span>',
    });

    // Compute outline items and inject.
    const items = computeOutlineItems(headings, opts);
    if (items.length === 0) {
      console.error('BOOKMARKS TEST: FAIL — computeOutlineItems returned 0 items');
      app.exit(1);
      return;
    }
    console.log('Computed', items.length, 'outline items');

    const outlined = await injectOutline(data, items);

    // ---- Assertions -----------------------------------------------------------

    // 1. The resulting bytes must be loadable as a valid PDF.
    const pdfDoc = await PDFDocument.load(outlined);

    // 2. The document must have more than one page (proves the content is long enough).
    const pageCount = pdfDoc.getPageCount();
    if (pageCount < 2) {
      console.error('BOOKMARKS TEST: FAIL — expected >1 pages, got', pageCount);
      app.exit(1);
      return;
    }

    // 3. The catalog must carry an /Outlines entry (bookmarks were injected).
    const hasOutlines = pdfDoc.catalog.has(PDFName.of('Outlines'));
    if (!hasOutlines) {
      console.error('BOOKMARKS TEST: FAIL — catalog missing /Outlines entry');
      app.exit(1);
      return;
    }

    // 4. /PageMode must be /UseOutlines so viewers open the bookmarks panel.
    const pageMode = pdfDoc.catalog.get(PDFName.of('PageMode'));
    if (!pageMode || pageMode.toString() !== '/UseOutlines') {
      console.error('BOOKMARKS TEST: FAIL — /PageMode is not /UseOutlines, got', pageMode && pageMode.toString());
      app.exit(1);
      return;
    }

    console.log('BOOKMARKS TEST: PASS', { pages: pageCount, outlineItems: items.length });
    app.exit(0);
  } catch (err) {
    console.error('BOOKMARKS TEST: FAIL —', err);
    app.exit(1);
  } finally {
    if (!win.isDestroyed()) win.destroy();
    fs.unlink(tmpHtml, () => {});
  }
}

app.whenReady().then(run).catch((err) => {
  console.error('BOOKMARKS TEST: uncaught error:', err);
  app.exit(1);
});
