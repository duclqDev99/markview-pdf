'use strict';

// Plain-node integration test for src/shared/pdfOutline.js.
// Run with: node test/pdfoutline-test.js
// Exits 0 on PASS, 1 on any failure.

const { PDFDocument, PDFName } = require('pdf-lib');
const { computeOutlineItems, injectOutline } = require('../src/shared/pdfOutline');

async function run() {
  // ---- 1. Build a minimal 3-page PDF to inject outlines into ---------------
  const srcDoc = await PDFDocument.create();
  srcDoc.addPage([595.28, 841.89]);   // page 0  (A4 in pts)
  srcDoc.addPage([595.28, 841.89]);   // page 1
  srcDoc.addPage([595.28, 841.89]);   // page 2
  const srcBytes = await srcDoc.save();

  // ---- 2. computeOutlineItems: fake headings spanning multiple pages --------
  // Use A4/normal opts (297mm height, 20mm margin each side ->
  //   contentHeightPx = (297 - 40) * 96/25.4 ~= 967px per page)
  const opts = { paper: 'A4', margin: 'normal' };

  // Lay out headings so they land on pages 0, 1, 2.
  const PX_PER_MM = 96 / 25.4;
  const contentH = (297 - 40) * PX_PER_MM;   // ~967 px

  const headings = [
    { tag: 'h1', id: 'intro',   text: 'Introduction',  top: 0 },              // page 0
    { tag: 'h2', id: 'bg',      text: 'Background',    top: contentH * 0.5 }, // page 0
    { tag: 'h2', id: 'scope',   text: 'Scope',         top: contentH * 0.9 }, // page 0
    { tag: 'h1', id: 'methods', text: 'Methods',       top: contentH * 1.1 }, // page 1
    { tag: 'h3', id: 'step1',   text: 'Step One',      top: contentH * 1.3 }, // page 1
    { tag: 'h1', id: 'results', text: 'Results',       top: contentH * 2.1 }, // page 2
    { tag: 'h2', id: 'data',    text: '',              top: contentH * 2.5 }, // skip: empty
  ];

  const items = computeOutlineItems(headings, opts);

  // Should have 6 items (empty-text heading excluded).
  if (items.length !== 6) {
    console.error('FAIL: expected 6 outline items, got', items.length);
    process.exit(1);
  }

  // Verify levels and page assignments.
  const expected = [
    { title: 'Introduction', level: 1, pageIndex: 0 },
    { title: 'Background',   level: 2, pageIndex: 0 },
    { title: 'Scope',        level: 2, pageIndex: 0 },
    { title: 'Methods',      level: 1, pageIndex: 1 },
    { title: 'Step One',     level: 3, pageIndex: 1 },
    { title: 'Results',      level: 1, pageIndex: 2 },
  ];
  for (let i = 0; i < expected.length; i++) {
    const got = items[i];
    const exp = expected[i];
    if (got.title !== exp.title || got.level !== exp.level || got.pageIndex !== exp.pageIndex) {
      console.error('FAIL: item', i, 'expected', exp, 'got', got);
      process.exit(1);
    }
  }

  // ---- 3. injectOutline: inject into the 3-page PDF -------------------------
  const resultBytes = await injectOutline(srcBytes, items);

  if (!(resultBytes instanceof Uint8Array) && !Buffer.isBuffer(resultBytes)) {
    console.error('FAIL: injectOutline did not return bytes');
    process.exit(1);
  }

  // ---- 4. Reload result PDF and verify catalog + page count ----------------
  const resultDoc = await PDFDocument.load(resultBytes);

  if (resultDoc.getPageCount() !== 3) {
    console.error('FAIL: expected 3 pages after outline injection, got', resultDoc.getPageCount());
    process.exit(1);
  }

  const hasOutlines = resultDoc.catalog.has(PDFName.of('Outlines'));
  if (!hasOutlines) {
    console.error('FAIL: catalog missing /Outlines entry');
    process.exit(1);
  }

  const pageMode = resultDoc.catalog.get(PDFName.of('PageMode'));
  if (!pageMode || pageMode.toString() !== '/UseOutlines') {
    console.error('FAIL: /PageMode is not /UseOutlines, got', pageMode && pageMode.toString());
    process.exit(1);
  }

  // ---- 5. Verify the document still saves cleanly --------------------------
  const finalBytes = await resultDoc.save();
  if (!finalBytes || finalBytes.length < 500) {
    console.error('FAIL: re-saved PDF suspiciously small:', finalBytes && finalBytes.length);
    process.exit(1);
  }

  // ---- 6. injectOutline with empty items returns original bytes unchanged ---
  const unchanged = await injectOutline(srcBytes, []);
  if (unchanged !== srcBytes) {
    console.error('FAIL: empty items should return original bytes reference');
    process.exit(1);
  }

  // ---- 7. injectOutline error path returns original bytes ------------------
  // Pass garbage that will cause PDFDocument.load to throw.
  const garbage = new Uint8Array([1, 2, 3, 4, 5]);
  const fallback = await injectOutline(garbage, items);
  if (fallback !== garbage) {
    console.error('FAIL: error path should return original pdfBytes');
    process.exit(1);
  }

  console.log('PDFOUTLINE TEST: PASS');
  process.exit(0);
}

run().catch((err) => {
  console.error('PDFOUTLINE TEST: uncaught error:', err);
  process.exit(1);
});
