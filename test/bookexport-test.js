'use strict';

// End-to-end test for the Documentation Book Export path (Electron main process).
// Verifies: render + namespaceRenderOutput per doc -> buildBookDocumentHtml ->
// offscreen window -> executeJavaScript heading collection -> printToPDF ->
// computeOutlineItems + injectOutline -> valid multi-page PDF with /Outlines.
// Also verifies that headings with the SAME text across docs get DISTINCT namespaced ids
// in the combined HTML (collision prevention).
// Run with: node_modules/.bin/electron test/bookexport-test.js

const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { PDFDocument, PDFName } = require('pdf-lib');
const { render, namespaceRenderOutput } = require('../src/shared/markdown');
const { buildBookDocumentHtml } = require('../src/shared/buildDocument');
const { computeOutlineItems, injectOutline } = require('../src/shared/pdfOutline');

// Both documents intentionally share heading text (Introduction, Methods) to prove
// that namespaceRenderOutput prevents id collisions in the combined output.
const DOC1_SRC = `# Introduction

This is the first document. It provides background and methodology.

Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor
incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud
exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat. Duis aute irure
dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur.

## Background

Excepteur sint occaecat cupidatat non proident, sunt in culpa qui officia deserunt
mollit anim id est laborum. Sed ut perspiciatis unde omnis iste natus error sit
voluptatem accusantium doloremque laudantium totam rem aperiam.

## Methods

Nam libero tempore cum soluta nobis eligendi optio cumque nihil impedit quo minus
id quod maxime placeat facere possimus omnis voluptas assumenda est omnis dolor
repellendus. Temporibus autem quibusdam et aut officiis debitis rerum necessitatibus.

### Step One

Nemo enim ipsam voluptatem quia voluptas sit aspernatur aut odit aut fugit, sed quia
consequuntur magni dolores eos qui ratione voluptatem sequi nesciunt.

### Step Two

Neque porro quisquam est qui dolorem ipsum quia dolor sit amet consectetur adipisci.
`;

const DOC2_SRC = `# Introduction

This is the second document, covering results and conclusions.

Pellentesque in ipsum id orci porta dapibus. Donec sollicitudin molestie malesuada.
Vivamus magna. Fusce posuere, magna sed pulvinar ultricies, purus lectus malesuada
libero, sit amet commodo magna eros quis urna. Nunc venenatis mauris eget massa.

## Methods

Vestibulum ante ipsum primis in faucibus orci luctus et ultrices posuere cubilia.
Curae; Donec velit neque, auctor sit amet aliquam vel, ullamcorper sit amet ligula.
Proin eget tortor risus. Cras ultricies ligula sed magna dictum porta.

## Results

Nulla porttitor accumsan tincidunt. Curabitur non nulla sit amet nisl tempus convallis
quis ac lectus. Praesent sapien massa, convallis a pellentesque nec, egestas non nisi.

### Data Analysis

Mauris blandit aliquet elit, eget tincidunt nibh pulvinar a. Donec rutrum congue leo
eget malesuada. Vivamus suscipit tortor eget felis porttitor volutpat.

## Conclusion

Sed porttitor lectus nibh. Cras ultricies ligula sed magna dictum porta pellentesque.
Nulla quis lorem ut libero malesuada feugiat, nunc venenatis mauris eget massa.
`;

async function run() {
  const tmpDir = os.tmpdir();
  const file1 = path.join(tmpDir, `bookexport-doc1-${process.pid}.md`);
  const file2 = path.join(tmpDir, `bookexport-doc2-${process.pid}.md`);
  fs.writeFileSync(file1, DOC1_SRC, 'utf8');
  fs.writeFileSync(file2, DOC2_SRC, 'utf8');

  // ---- 1. Render each doc and apply namespace prefix ----
  const rendered1 = render(DOC1_SRC, tmpDir);
  const rendered2 = render(DOC2_SRC, tmpDir);

  const ns1 = namespaceRenderOutput(rendered1, 'd0');
  const ns2 = namespaceRenderOutput(rendered2, 'd1');

  // ---- 2. Build sections; derive title from first H1 in toc ----
  const firstH1_1 = ns1.toc.find((h) => h.level === 1);
  const firstH1_2 = ns2.toc.find((h) => h.level === 1);
  const sections = [
    { title: (firstH1_1 && firstH1_1.text) || 'Document 1', html: ns1.html, toc: ns1.toc },
    { title: (firstH1_2 && firstH1_2.text) || 'Document 2', html: ns2.html, toc: ns2.toc },
  ];

  const opts = {
    theme: 'light',
    font: 'system',
    fontSize: 14,
    lineHeight: 1.6,
    paper: 'A4',
    margin: 'normal',
    showPageNumbers: true,
    showToc: true,
    showCover: true,
  };
  const coverMeta = { title: 'Book', version: '1.0' };

  // ---- 3. Build the combined book HTML ----
  const html = buildBookDocumentHtml(sections, opts, coverMeta);

  // ---- 4. Verify namespacing: both d0- and d1- ids must appear distinctly ----
  if (!html.includes('id="d0-') || !html.includes('id="d1-')) {
    console.error('BOOKEXPORT TEST: FAIL — namespaced ids missing from combined HTML');
    console.error('  has d0- ids:', html.includes('id="d0-'));
    console.error('  has d1- ids:', html.includes('id="d1-'));
    app.exit(1);
    return;
  }

  // Both docs had "Introduction" as a heading -> slug "introduction".
  // Namespacing must produce DISTINCT ids d0-introduction and d1-introduction.
  if (!html.includes('id="d0-introduction') || !html.includes('id="d1-introduction')) {
    console.error('BOOKEXPORT TEST: FAIL — expected both id="d0-introduction" and id="d1-introduction"');
    console.error('  d0-introduction present:', html.includes('id="d0-introduction'));
    console.error('  d1-introduction present:', html.includes('id="d1-introduction'));
    app.exit(1);
    return;
  }

  // ---- 5. Write temp HTML and render in offscreen window ----
  const tmpHtml = path.join(tmpDir, `bookexport-${process.pid}.html`);
  fs.writeFileSync(tmpHtml, html, 'utf8');

  const win = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true },
  });

  try {
    await win.loadFile(tmpHtml);
    await new Promise((r) => setTimeout(r, 200)); // let layout/fonts settle

    // ---- 6. Collect headings for the PDF outline (same snippet as pdf:export in main.js) ----
    let headings = [];
    try {
      headings = await win.webContents.executeJavaScript(
        "Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).map(function(h){var r=h.getBoundingClientRect();return {tag:h.tagName.toLowerCase(), id:h.id||'', text:(h.innerText||h.textContent||'').trim(), top:r.top + (window.scrollY||document.documentElement.scrollTop||0)};}).filter(function(h){return h.text;})"
      );
    } catch (_headErr) {
      headings = []; // collection failed; outline will be skipped
    }

    // ---- 7. printToPDF ----
    const data = await win.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate:
        '<div style="font-size:9px;width:100%;text-align:center;color:#888;padding:0 10mm;"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
    });

    // ---- 8. computeOutlineItems + injectOutline ----
    let pdfBytes = data;
    try {
      const items = computeOutlineItems(headings, opts);
      pdfBytes = items.length ? await injectOutline(data, items) : data;
    } catch (_outlineErr) {
      pdfBytes = data; // outline step failed; write plain PDF
    }

    // ---- 9. Validate: valid PDF header ----
    const header = Buffer.from(pdfBytes).slice(0, 5).toString('latin1');
    if (header !== '%PDF-') {
      console.error('BOOKEXPORT TEST: FAIL — not a valid PDF, header:', JSON.stringify(header));
      app.exit(1);
      return;
    }

    // ---- 10. Validate: >1 page ----
    const resultDoc = await PDFDocument.load(pdfBytes);
    const pageCount = resultDoc.getPageCount();
    if (pageCount <= 1) {
      console.error('BOOKEXPORT TEST: FAIL — expected >1 pages, got', pageCount);
      app.exit(1);
      return;
    }

    // ---- 11. Validate: catalog has /Outlines ----
    if (!resultDoc.catalog.has(PDFName.of('Outlines'))) {
      console.error('BOOKEXPORT TEST: FAIL — catalog missing /Outlines (headings collected:', headings.length, ')');
      app.exit(1);
      return;
    }

    console.log(
      'BOOKEXPORT TEST: PASS (pages:', pageCount + ',',
      'headings:', headings.length + ',',
      'html size:', html.length + ')'
    );
    app.exit(0);
  } catch (err) {
    console.error('BOOKEXPORT TEST: FAIL —', (err && err.message) || err);
    app.exit(1);
  } finally {
    if (!win.isDestroyed()) win.destroy();
    fs.unlink(tmpHtml, () => {});
    fs.unlink(file1, () => {});
    fs.unlink(file2, () => {});
  }
}

app.whenReady().then(run).catch((err) => {
  console.error('BOOKEXPORT TEST: uncaught error:', err);
  app.exit(1);
});
