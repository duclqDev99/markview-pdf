'use strict';

// End-to-end test of multi-project management: restores two projects, checks both render,
// opens a file from the second, collapses one, then removes one and checks state persists.
// Run with: node_modules/.bin/electron test/multiproject-test.js
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildTree } = require('../src/shared/fileTree');

// Isolate localStorage so test runs don't contaminate each other.
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'mv-ud-')));

const SAMPLES = path.join(__dirname, '..', 'samples');
const OTHER = fs.mkdtempSync(path.join(os.tmpdir(), 'mvproj-'));
fs.writeFileSync(path.join(OTHER, 'notes.md'), '# Notes\n\nhello\n');

const closed = [];
ipcMain.handle('fs:readTree', async (_e, root) => {
  if (!root || typeof root !== 'string') return null;
  return { root, name: path.basename(root), tree: await buildTree(root, 0) };
});
ipcMain.handle('fs:readFile', async (_e, fp) => ({
  content: fs.readFileSync(fp, 'utf8'),
  baseDir: path.dirname(fp),
  name: path.basename(fp),
}));
ipcMain.handle('project:close', async (_e, root) => {
  closed.push(root);
});

const J = JSON.stringify;

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { preload: path.join(__dirname, '..', 'src', 'preload', 'preload.js'), contextIsolation: true, sandbox: false },
  });
  const errors = [];
  win.webContents.on('console-message', (_e, level, msg) => {
    if (level >= 2) errors.push(msg);
  });

  const indexHtml = path.join(__dirname, '..', 'src', 'renderer', 'index.html');
  await win.loadFile(indexHtml);
  await win.webContents.executeJavaScript(
    `localStorage.setItem('markview.projects', ${J(J([SAMPLES, OTHER]))}); true`
  );
  await win.loadFile(indexHtml);

  // Poll until both project sections render.
  let count = 0;
  for (let i = 0; i < 30; i++) {
    count = await win.webContents.executeJavaScript(`document.querySelectorAll('.project').length`);
    if (count >= 2) break;
    await new Promise((r) => setTimeout(r, 100));
  }

  const out = await win.webContents.executeJavaScript(`(async () => {
    const r = {};
    r.projectCount = document.querySelectorAll('.project').length;
    r.names = [...document.querySelectorAll('.project-header .label')].map((e) => e.textContent);
    r.fileRowsTotal = document.querySelectorAll('.node-row[data-type="file"]').length;

    // Open a file from the OTHER project (notes.md).
    const notes = [...document.querySelectorAll('.node-row[data-type="file"]')]
      .find((el) => el.dataset.path.endsWith('notes.md'));
    r.foundNotes = !!notes;
    if (notes) {
      notes.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
      await new Promise((res) => setTimeout(res, 300));
      r.openedFile = document.getElementById('fileName').textContent;
      r.previewHasContent = (document.getElementById('preview').srcdoc || '').length > 5000;
    }

    // Collapse the first project.
    const firstHeader = document.querySelector('.project-header');
    firstHeader.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    r.firstCollapsed = document.querySelector('.project-children').classList.contains('collapsed');

    // Remove the first project via its × button.
    const firstClose = document.querySelector('.proj-close');
    firstClose.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    await new Promise((res) => setTimeout(res, 150));
    r.projectCountAfterRemove = document.querySelectorAll('.project').length;
    r.savedProjects = JSON.parse(localStorage.getItem('markview.projects') || '[]').length;
    return r;
  })()`);

  console.log('MULTIPROJECT:', JSON.stringify(out, null, 2));
  console.log('closeProject IPC calls:', closed.length);
  console.log('console errors:', errors.length ? J(errors) : 'none');

  const ok =
    out.projectCount === 2 &&
    out.names.includes('samples') &&
    out.names.includes(path.basename(OTHER)) &&
    out.fileRowsTotal >= 3 && // welcome.md, codetable.md, notes.md
    out.foundNotes &&
    out.openedFile === 'notes.md' &&
    out.previewHasContent &&
    out.firstCollapsed === true &&
    out.projectCountAfterRemove === 1 &&
    out.savedProjects === 1 &&
    closed.length === 1 &&
    errors.length === 0;

  fs.rmSync(OTHER, { recursive: true, force: true });
  win.destroy();
  app.exit(ok ? 0 : 1);
}).catch((e) => {
  console.error('multiproject-test fatal:', e);
  app.exit(3);
});
