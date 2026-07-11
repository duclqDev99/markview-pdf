'use strict';

// handlers-test.js
//
// Regression test that loads the REAL main.js (not a mock) and asserts:
//   1. Every expected IPC channel is actually registered (no "No handler registered" errors).
//   2. A true end-to-end book export produces a valid multi-page PDF with /Outlines.
//
// Root-cause guard: the original bug was a stale main process — the handler existed in
// source but the running process was an old build. No existing test caught this because
// every other test either rebuilt the pipeline directly or mocked the IPC handlers.
// This test loads main.js itself so it fails immediately if any handle() call is missing.
//
// Run with: node_modules/.bin/electron test/handlers-test.js

const electron = require('electron');
const { app, BrowserWindow } = electron;
const fs   = require('fs');
const os   = require('os');
const path = require('path');

// ── 1. Isolate userData so no production state bleeds in ──────────────────────────
const udDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-handlers-ud-'));
app.setPath('userData', udDir);

// ── 2. Stub dialog BEFORE requiring main.js ────────────────────────────────────────
// main.js destructures `dialog` from require('electron') at load time; because the
// CommonJS cache is shared, mutating electron.dialog.show* here is visible to main.js.
// Initial stub: everything returns "canceled" so registration checks finish instantly.
electron.dialog.showSaveDialog = async () => ({ canceled: true, filePath: undefined });
electron.dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });

// ── 3. Load the REAL main.js ───────────────────────────────────────────────────────
// This synchronously registers every ipcMain.handle channel and queues createWindow()
// on app.whenReady (registered before our own whenReady callback below).
require('../src/main/main.js');

// ── Markdown content for the E2E export ───────────────────────────────────────────
// Both docs share heading text "Introduction" (slug: introduction) and "Overview"
// (slug: overview) to prove the namespace prefix distinguishes them in the combined HTML.
const DOC1_SRC = [
  '# Introduction',
  '',
  'First document introduction. Lorem ipsum dolor sit amet consectetur adipiscing elit.',
  'Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim',
  'veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo.',
  '',
  '## Overview',
  '',
  'Overview section of document one. Duis aute irure dolor in reprehenderit in voluptate',
  'velit esse cillum dolore eu fugiat nulla pariatur. Excepteur sint occaecat cupidatat.',
  '',
  '## Details',
  '',
  'Detailed content for document one. Nam libero tempore cum soluta nobis eligendi optio',
  'cumque nihil impedit quo minus id quod maxime placeat facere possimus omnis voluptas.',
].join('\n');

const DOC2_SRC = [
  '# Introduction',
  '',
  'Second document introduction. Pellentesque in ipsum id orci porta dapibus donec.',
  'Vivamus magna fusce posuere magna sed pulvinar ultricies purus lectus malesuada.',
  '',
  '## Overview',
  '',
  'Overview section of document two. Vestibulum ante ipsum primis in faucibus orci',
  'luctus et ultrices posuere cubilia curae. Donec velit neque auctor sit amet ligula.',
  '',
  '## Results',
  '',
  'Results section of document two. Nulla porttitor accumsan tincidunt curabitur non',
  'nulla sit amet nisl tempus convallis quis ac lectus praesent sapien massa.',
].join('\n');

// ── 4. Run all assertions after app is ready ──────────────────────────────────────
app.whenReady().then(async () => {
  // main.js's whenReady handler ran first (registered before ours) and called
  // createWindow() synchronously. Poll until the window appears (should be immediate).
  let win = null;
  for (let i = 0; i < 60; i++) {
    const wins = BrowserWindow.getAllWindows();
    if (wins.length > 0) { win = wins[0]; break; }
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!win) {
    console.error('HANDLERS TEST: FAIL — main window was never created');
    app.exit(1);
    return;
  }

  // Wait for the renderer to finish loading index.html.
  if (win.webContents.isLoading()) {
    await new Promise((r) => win.webContents.once('did-finish-load', r));
  }
  // Extra settling time for renderer async init (restoreProjects, etc.).
  await new Promise((r) => setTimeout(r, 400));

  // ══════════════════════════════════════════════════════════════════════════════
  // PART 1 — Registration checks
  // Invoke each channel through window.api; fail only if the error contains
  // "No handler registered" (meaning ipcMain.handle was never called for it).
  // Any other error (auth missing, canceled, bad args) is treated as "ok" because
  // the handler IS registered — it just rejected for a domain reason.
  // ══════════════════════════════════════════════════════════════════════════════

  const regCheck = await win.webContents.executeJavaScript(`(async () => {
    const results = {};

    async function check(name, fn) {
      try {
        await fn();
        results[name] = 'ok';
      } catch (e) {
        const msg = String((e && e.message) ? e.message : e);
        if (msg.includes('No handler registered')) {
          results[name] = 'NO_HANDLER: ' + msg;
        } else {
          // Other errors are acceptable — handler is registered, just rejected for
          // a domain reason (e.g., canceled dialog, empty files, missing AI key).
          results[name] = 'ok';
        }
      }
    }

    // pdf:export — dialog stubbed to canceled → {ok:false,canceled:true}
    await check('pdf:export', () =>
      window.api.exportPdf({ contentHtml: '<p>x</p>', opts: {}, meta: {}, defaultName: 't.pdf' })
    );

    // pdf:exportBook — dialog stubbed to canceled → {ok:false,canceled:true}
    await check('pdf:exportBook', () =>
      window.api.exportBook({ files: [], opts: {}, cover: {}, defaultName: 'b.pdf' })
    );

    // book:buildHtml — empty files → {html:'...'}
    await check('book:buildHtml', () =>
      window.api.buildBookPreview({ files: [], opts: {}, cover: {} })
    );

    // search:content — short query returns [] results (length < 2 → fast path)
    await check('search:content', () =>
      window.api.searchContent('zz', [], 1)
    );

    // ai:listKeys — no args → {providers:{anthropic:bool,...}}
    await check('ai:listKeys', () =>
      window.api.listAiKeys()
    );

    // ai:buildPack — empty files → {markdown:'...', totalTokens:0, files:[]}
    await check('ai:buildPack', () =>
      window.api.buildPack({ files: [] })
    );

    // overview:generate — empty tree, quick mode → {ok:true, markdown:'...'}
    await check('overview:generate', () =>
      window.api.generateOverview({ root: '', tree: [], mode: 'quick' })
    );

    return results;
  })()`);

  console.log('HANDLERS TEST: registration results:', JSON.stringify(regCheck, null, 2));

  const regFailures = Object.entries(regCheck).filter(([, v]) => v.startsWith('NO_HANDLER'));
  if (regFailures.length > 0) {
    for (const [ch, msg] of regFailures) {
      console.error(`HANDLERS TEST: FAIL — channel "${ch}" not registered — ${msg}`);
    }
    app.exit(1);
    return;
  }
  console.log('HANDLERS TEST: all', Object.keys(regCheck).length, 'channels registered OK');

  // ══════════════════════════════════════════════════════════════════════════════
  // PART 2 — True end-to-end book export
  // Create real .md files on disk, override the save dialog to return a real
  // output path, call exportBook through the real handler, then validate the PDF
  // bytes in the main process using pdf-lib.
  // ══════════════════════════════════════════════════════════════════════════════

  const e2eDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-handlers-e2e-'));
  const f1     = path.join(e2eDir, 'doc1.md');
  const f2     = path.join(e2eDir, 'doc2.md');
  const outPdf = path.join(e2eDir, 'output.pdf');

  fs.writeFileSync(f1, DOC1_SRC, 'utf8');
  fs.writeFileSync(f2, DOC2_SRC, 'utf8');

  // Override dialog so the handler writes to our temp output path.
  electron.dialog.showSaveDialog = async () => ({ canceled: false, filePath: outPdf });

  const exportPayload = {
    files: [{ path: f1 }, { path: f2 }],
    opts: {
      theme: 'light',
      paper: 'A4',
      margin: 'normal',
      showToc: true,
      showCover: true,
      showPageNumbers: true,
    },
    cover: { title: 'Test Book', version: '1.0' },
    defaultName: 'book.pdf',
  };

  let exportResult;
  try {
    // executeJavaScript awaits the Promise returned by exportBook.
    // The handler may take up to ~30 s (printToPDF timeout).
    exportResult = await win.webContents.executeJavaScript(
      `window.api.exportBook(${JSON.stringify(exportPayload)})`
    );
  } catch (e) {
    console.error('HANDLERS TEST: FAIL — exportBook threw unexpectedly:', (e && e.message) || e);
    app.exit(1);
    return;
  }

  console.log('HANDLERS TEST: exportBook result:', JSON.stringify(exportResult));

  if (!exportResult || !exportResult.ok) {
    console.error('HANDLERS TEST: FAIL — exportBook did not return ok:true —', JSON.stringify(exportResult));
    app.exit(1);
    return;
  }

  if (exportResult.path !== outPdf) {
    console.error('HANDLERS TEST: FAIL — returned path mismatch; expected', outPdf, 'got', exportResult.path);
    app.exit(1);
    return;
  }

  // ── Assert file exists ────────────────────────────────────────────────────────
  if (!fs.existsSync(outPdf)) {
    console.error('HANDLERS TEST: FAIL — output PDF not found at', outPdf);
    app.exit(1);
    return;
  }

  const pdfBuf = fs.readFileSync(outPdf);

  // ── Assert valid PDF header ───────────────────────────────────────────────────
  const header = pdfBuf.slice(0, 5).toString('latin1');
  if (header !== '%PDF-') {
    console.error('HANDLERS TEST: FAIL — output is not a valid PDF; header:', JSON.stringify(header));
    app.exit(1);
    return;
  }

  // ── Parse with pdf-lib; assert >1 page and /Outlines in catalog ──────────────
  const { PDFDocument, PDFName } = require('pdf-lib');
  let pdfDoc;
  try {
    pdfDoc = await PDFDocument.load(pdfBuf);
  } catch (e) {
    console.error('HANDLERS TEST: FAIL — pdf-lib could not parse output:', (e && e.message) || e);
    app.exit(1);
    return;
  }

  const pageCount = pdfDoc.getPageCount();
  if (pageCount <= 1) {
    console.error('HANDLERS TEST: FAIL — expected >1 pages, got', pageCount);
    app.exit(1);
    return;
  }

  if (!pdfDoc.catalog.has(PDFName.of('Outlines'))) {
    console.error('HANDLERS TEST: FAIL — PDF catalog missing /Outlines');
    app.exit(1);
    return;
  }

  // ── All checks passed ─────────────────────────────────────────────────────────
  console.log(
    'HANDLERS TEST: PASS' +
    ' | channels checked: ' + Object.keys(regCheck).length +
    ' | PDF pages: ' + pageCount +
    ' | /Outlines: present' +
    ' | PDF bytes: ' + pdfBuf.length
  );

  // Clean up temp dirs.
  try { fs.rmSync(e2eDir, { recursive: true, force: true }); } catch (_) {}
  try { fs.rmSync(udDir,  { recursive: true, force: true }); } catch (_) {}

  app.exit(0);
}).catch((e) => {
  console.error('HANDLERS TEST: uncaught error:', (e && e.stack) || e);
  app.exit(3);
});
