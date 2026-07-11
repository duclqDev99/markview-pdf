'use strict';

// End-to-end test of the Documentation Book Export UI: opens the Book modal,
// adds two files to the book, sets a cover title, clicks Preview (asserting
// the combined HTML appears in the main preview iframe), then Export PDF
// (asserting a success toast with 'PDF saved' appears).
//
// The test runs its OWN Electron main process with mock book:* IPC handlers;
// the REAL preload is used so contextBridge / IPC wiring is exercised.
// The fs:* channels are real (via buildTree). Only book:buildHtml and
// pdf:exportBook are mocked.
//
// Run with: node_modules/.bin/electron test/bookexport-ui-test.js

const { app, BrowserWindow, ipcMain } = require('electron');
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { buildTree } = require('../src/shared/fileTree');

// Isolate userData so localStorage doesn't bleed between test runs.
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'mv-book-ud-')));

// Helper: write a file, creating directories as needed.
const mk = (p, c) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, c || '# Heading\n\nContent.\n');
};

// Seed a project with 3 Markdown files (2 in a subdirectory, 1 at root).
const PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-book-'));
mk(path.join(PROJ, 'README.md'),       '# Project Overview\n\nWelcome to this documentation.\n');
mk(path.join(PROJ, 'docs', 'api.md'),  '# API Reference\n\nEndpoints and schemas.\n');
mk(path.join(PROJ, 'docs', 'guide.md'),'# Getting Started\n\nInstallation and first steps.\n');

// ---- Real fs/project handlers (same pattern as all other tests) ----
ipcMain.handle('fs:readTree', async (_e, root) => {
  if (!root || typeof root !== 'string') return null;
  return { root, name: path.basename(root), tree: await buildTree(root, 0) };
});
ipcMain.handle('fs:readFile', async (_e, fp) => ({
  content: fs.readFileSync(fp, 'utf8'),
  baseDir: path.dirname(fp),
  name:    path.basename(fp),
}));
ipcMain.handle('project:close', async () => {});
ipcMain.handle('shell:showItem', async () => {});

// ---- Mock Book IPC handlers ----
// book:buildHtml — called by api.buildBookPreview(payload); returns a fixed HTML string
// so the test can assert the preview iframe picks it up.
ipcMain.handle('book:buildHtml', async (_e, payload) => {
  const files = (payload && payload.files) || [];
  return {
    html: '<html><body><h1>BOOK PREVIEW</h1><p>Files: ' +
          files.map((f) => path.basename(f.path)).join(', ') +
          '</p></body></html>',
  };
});

// pdf:exportBook — called by api.exportBook(payload); returns a mock success result.
ipcMain.handle('pdf:exportBook', async () => ({
  ok:   true,
  path: '/tmp/book.pdf',
}));

const J = JSON.stringify;

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width:  900,
    height: 700,
    show:   false,
    webPreferences: {
      preload:          path.join(__dirname, '..', 'src', 'preload', 'preload.js'),
      contextIsolation: true,
      sandbox:          false,
    },
  });

  // Collect renderer-side console errors (level >= 2 = warning/error).
  const errors = [];
  win.webContents.on('console-message', (_e, level, msg) => {
    if (level >= 2) errors.push(msg);
  });

  const indexHtml = path.join(__dirname, '..', 'src', 'renderer', 'index.html');

  // First load seeds localStorage with the test project root.
  await win.loadFile(indexHtml);
  await win.webContents.executeJavaScript(
    `localStorage.setItem('markview.projects', ${J(J([PROJ]))}); true`
  );
  // Second load picks up the seeded project (restoreProjects reads localStorage on init).
  await win.loadFile(indexHtml);

  // Wait until the project's file tree appears.
  for (let i = 0; i < 40; i++) {
    const n = await win.webContents.executeJavaScript(
      `document.querySelectorAll('.project').length`
    );
    if (n >= 1) break;
    await new Promise((r) => setTimeout(r, 100));
  }

  // Give the file index time to build.
  await new Promise((r) => setTimeout(r, 200));

  // Run the full test scenario inside the renderer via executeJavaScript.
  const out = await win.webContents.executeJavaScript(`(async () => {
    const r = {};

    // ── Step 1: assert bookBtn exists in the toolbar ──────────────────────────
    const bookBtn = document.getElementById('bookBtn');
    r.bookBtnExists = !!bookBtn;

    // ── Step 2: open the Book modal ───────────────────────────────────────────
    if (bookBtn) bookBtn.click();
    await new Promise((res) => setTimeout(res, 150));

    const modal = document.getElementById('bookModal');
    r.modalOpen = !!(modal && modal.open);

    // ── Step 3: assert the picker shows files from the seeded project ─────────
    const pickerRows = document.querySelectorAll('.book-picker-row');
    r.pickerRowCount = pickerRows.length;
    r.pickerHasFiles = pickerRows.length >= 2;

    // ── Step 4: add the first two files in the picker ────────────────────────
    const addBtns = document.querySelectorAll('.book-picker-add-btn');
    r.addBtnCount = addBtns.length;
    if (addBtns[0]) addBtns[0].click();
    await new Promise((res) => setTimeout(res, 50));
    if (addBtns[1]) addBtns[1].click();
    await new Promise((res) => setTimeout(res, 50));

    // ── Step 5: assert the selected list now has 2 rows ──────────────────────
    const selectedRows = document.querySelectorAll('.book-selected-row');
    r.selectedCount = selectedRows.length;
    r.selectedHasTwo = selectedRows.length >= 2;

    // ── Step 6: set a cover title ─────────────────────────────────────────────
    const titleInput = document.getElementById('bookCoverTitle');
    r.titleInputExists = !!titleInput;
    if (titleInput) titleInput.value = 'My Test Book';

    // ── Step 7: assert date field was auto-filled ─────────────────────────────
    const dateInput = document.getElementById('bookCoverDate');
    r.dateInputExists = !!dateInput;
    r.dateAutoFilled = !!(dateInput && dateInput.value && dateInput.value.length === 10);

    // ── Step 8: click Export PDF… ─────────────────────────────────────────────
    // (Export first so the modal stays open; Preview closes it)
    const exportBtn = document.getElementById('bookExportBtn');
    r.exportBtnExists = !!exportBtn;
    if (exportBtn) exportBtn.click();
    await new Promise((res) => setTimeout(res, 600)); // wait for IPC + toast

    // ── Step 9: assert the success toast contains 'PDF saved' ────────────────
    const toastEl = document.getElementById('toast');
    r.toastExists = !!toastEl;
    r.toastText  = toastEl ? toastEl.textContent : '';
    r.toastOk    = r.toastText.includes('PDF saved');
    r.toastVisible = !!(toastEl && toastEl.classList.contains('show'));

    // ── Step 10: click Preview ────────────────────────────────────────────────
    // The modal is still open (Export does not close it).
    const previewBtn = document.getElementById('bookPreviewBtn');
    r.previewBtnExists = !!previewBtn;
    if (previewBtn) previewBtn.click();
    await new Promise((res) => setTimeout(res, 600)); // wait for IPC

    // ── Step 11: assert preview iframe contains 'BOOK PREVIEW' ───────────────
    // previewBook() sets els.preview.srcdoc to the returned HTML.
    const previewIframe = document.getElementById('preview');
    r.previewSrcdoc = previewIframe ? previewIframe.srcdoc : '';
    r.previewHasBook = r.previewSrcdoc.includes('BOOK PREVIEW');

    // ── Step 12: assert modal was closed by Preview ───────────────────────────
    r.modalClosedAfterPreview = !(modal && modal.open);

    // ── Step 13: verify picker Add buttons reflect in-book state ─────────────
    // Re-open the modal and check that the 2 added files now show as 'Added'.
    if (document.getElementById('bookBtn')) document.getElementById('bookBtn').click();
    await new Promise((res) => setTimeout(res, 100));
    const addedBtns = document.querySelectorAll('.book-picker-add-btn:disabled');
    r.inBookCount = addedBtns.length;
    r.pickerReflectsAdded = r.inBookCount >= 2;

    // Close the modal.
    const closeBtn = document.getElementById('bookClose');
    if (closeBtn) closeBtn.click();

    return r;
  })()`);

  console.log('BOOKEXPORT UI TEST:', JSON.stringify(out, null, 2));
  console.log('console errors:', errors.length ? J(errors) : 'none');

  const ok =
    out.bookBtnExists &&
    out.modalOpen &&
    out.pickerHasFiles &&
    out.addBtnCount >= 2 &&
    out.selectedHasTwo &&
    out.titleInputExists &&
    out.dateInputExists &&
    out.dateAutoFilled &&
    out.exportBtnExists &&
    out.toastExists &&
    out.toastOk &&
    out.toastVisible &&
    out.previewBtnExists &&
    out.previewHasBook &&
    out.modalClosedAfterPreview &&
    out.pickerReflectsAdded &&
    errors.length === 0;

  // Clean up temp dirs.
  fs.rmSync(PROJ, { recursive: true, force: true });
  win.destroy();
  app.exit(ok ? 0 : 1);
}).catch((e) => {
  console.error('bookexport-ui-test fatal:', e);
  app.exit(3);
});
