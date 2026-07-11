'use strict';

// Verifies a file row opens on a SINGLE mousedown (the click->mousedown fix), end to end:
// loads the real renderer, restores the samples/ project, focuses the preview iframe, then
// dispatches one left mousedown on a file row and checks the file actually opened.
// Run with: node_modules/.bin/electron test/click-test.js
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildTree } = require('../src/shared/fileTree');

// Isolate localStorage so test runs don't contaminate each other.
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'mv-ud-')));

const SAMPLES = path.join(__dirname, '..', 'samples');

// This test is its own main process, so register the IPC handlers the renderer needs
// (these mirror src/main/main.js; the full app registers them there).
ipcMain.handle('fs:readTree', async (_e, root) => {
  if (!root || typeof root !== 'string') return null;
  return { root, name: path.basename(root), tree: await buildTree(root, 0) };
});
ipcMain.handle('fs:readFile', async (_e, fp) => {
  const content = fs.readFileSync(fp, 'utf8');
  return { content, baseDir: path.dirname(fp), name: path.basename(fp) };
});

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'src', 'preload', 'preload.js'),
      contextIsolation: true,
      sandbox: false,
    },
  });

  const errors = [];
  win.webContents.on('console-message', (_e, level, msg) => {
    if (level >= 2) errors.push(msg);
  });

  const indexHtml = path.join(__dirname, '..', 'src', 'renderer', 'index.html');
  await win.loadFile(indexHtml);
  // Seed the last-project root, then reload so init() restores it and renders the tree.
  await win.webContents.executeJavaScript(
    `localStorage.setItem('markview.lastRoot', ${JSON.stringify(SAMPLES)}); true`
  );
  await win.loadFile(indexHtml); // full reload; init() will restore the project

  // Poll until the tree renders file rows (robust against scan/render timing).
  let fileRows = 0;
  for (let i = 0; i < 30; i++) {
    fileRows = await win.webContents.executeJavaScript(
      `document.querySelectorAll('.node-row[data-type="file"]').length`
    );
    if (fileRows > 0) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!fileRows) {
    const diag = await win.webContents.executeJavaScript(`({
      ls: localStorage.getItem('markview.lastRoot'),
      project: document.getElementById('projectName').textContent,
      treeHtml: document.getElementById('tree').innerHTML.slice(0, 200),
      hasApi: typeof window.api
    })`);
    console.log('DIerror NO ROWS diag:', JSON.stringify(diag, null, 2));
  }

  const result = await win.webContents.executeJavaScript(`(async () => {
    const out = {};
    const rows = [...document.querySelectorAll('.node-row[data-type="file"]')];
    out.fileRows = rows.length;
    if (!rows.length) return out;

    // Give the iframe focus to reproduce the condition that caused the two-click bug.
    const iframe = document.getElementById('preview');
    try { iframe.contentWindow.focus(); } catch (_) {}

    out.fileNameBefore = document.getElementById('fileName').textContent;
    // One left-button mousedown on the first file row.
    rows[0].dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    await new Promise((r) => setTimeout(r, 350)); // openFile -> readFile IPC -> render

    out.fileNameAfter = document.getElementById('fileName').textContent;
    out.placeholderHidden = document.getElementById('placeholder').classList.contains('hidden');
    out.activeRow = !!document.querySelector('.node-row.active');
    out.exportEnabled = !document.getElementById('exportBtn').disabled;
    out.previewHasContent = (document.getElementById('preview').srcdoc || '').length > 5000;
    return out;
  })()`);

  console.log('CLICK TEST:', JSON.stringify(result, null, 2));
  console.log('console errors:', errors.length ? JSON.stringify(errors) : 'none');

  const ok =
    result.fileRows >= 1 &&
    result.fileNameAfter &&
    /\.(md|markdown)$/i.test(result.fileNameAfter) &&
    result.placeholderHidden &&
    result.activeRow &&
    result.exportEnabled &&
    result.previewHasContent &&
    errors.length === 0;

  win.destroy();
  app.exit(ok ? 0 : 1);
}).catch((e) => {
  console.error('click-test fatal:', e);
  app.exit(3);
});
