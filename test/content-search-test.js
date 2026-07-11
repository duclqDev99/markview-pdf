'use strict';

// End-to-end test of the sidebar content search: switches to Content mode, types a
// distinctive word found in exactly one fixture file, verifies snippet rows appear with
// highlighted hits, that clicking a row opens the right file, and that switching back to
// File mode still works.  Mirrors the structure of search-test.js.
// Run with: node_modules/.bin/electron test/content-search-test.js

const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildTree } = require('../src/shared/fileTree');

// Isolate localStorage so test runs don't contaminate each other.
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'mv-cs-ud-')));

const mk = (p, c) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, c || '# x');
};

const PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-cs-'));
// Only intro.md contains the distinctive word so we can assert on the specific file.
mk(path.join(PROJ, 'intro.md'), '# Introduction\n\nThis is about rabbitmqxyz setup and configuration.\n');
mk(path.join(PROJ, 'other.md'), '# Other\n\nThis file has no special keywords.\n');
mk(path.join(PROJ, 'notes.md'), '# Notes\n\nSome notes here.\n');

ipcMain.handle('fs:readTree', async (_e, root) => {
  if (!root || typeof root !== 'string') return null;
  return { root, name: path.basename(root), tree: await buildTree(root, 0) };
});

ipcMain.handle('fs:readFile', async (_e, fp) => ({
  content: fs.readFileSync(fp, 'utf8'),
  baseDir: path.dirname(fp),
  name: path.basename(fp),
}));

ipcMain.handle('project:close', async () => {});

// Mirror of the preload bridge: api.searchContent calls ipcRenderer.invoke('search:content',
// { query, paths, searchId }) so the handler receives a single payload object.
ipcMain.handle('search:content', async (_e, { query, paths, searchId }) => {
  const q = (query || '').toLowerCase();
  const results = [];
  for (const filePath of (paths || [])) {
    let text;
    try {
      text = fs.readFileSync(filePath, 'utf8');
    } catch (_) {
      continue;
    }
    const lines = text.split('\n');
    const matches = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const idx = line.toLowerCase().indexOf(q);
      if (idx !== -1) {
        matches.push({ lineNum: i + 1, text: line, matchStart: idx, matchEnd: idx + q.length });
      }
    }
    if (matches.length) results.push({ path: filePath, matches });
  }
  return { searchId, results };
});

const J = JSON.stringify;

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 360,
    height: 760,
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
  await win.webContents.executeJavaScript(
    `localStorage.setItem('markview.projects', ${J(J([PROJ]))}); true`
  );
  await win.loadFile(indexHtml);

  // Wait until the project renders.
  for (let i = 0; i < 30; i++) {
    const n = await win.webContents.executeJavaScript(`document.querySelectorAll('.project').length`);
    if (n >= 1) break;
    await new Promise((r) => setTimeout(r, 100));
  }

  const out = await win.webContents.executeJavaScript(`(async () => {
    const r = {};
    const inp = document.getElementById('searchInput');
    const results = document.getElementById('searchResults');
    const tree = document.getElementById('tree');
    const btnContent = document.getElementById('searchModeContent');
    const btnFile = document.getElementById('searchModeFile');

    const type = async (v, waitMs) => {
      inp.value = v;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((res) => setTimeout(res, waitMs || 80));
    };

    // 1) Toggle elements exist and Files mode is active initially.
    r.toggleExists = !!btnContent && !!btnFile;
    r.fileActiveInitially = btnFile ? btnFile.classList.contains('active') : false;

    // 2) Switch to Content mode.
    btnContent.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    await new Promise((res) => setTimeout(res, 60));
    r.contentModeActive = btnContent.classList.contains('active');
    r.fileModeNotActive = !btnFile.classList.contains('active');

    // 3) Type the distinctive word; allow 600ms for the 300ms debounce + IPC round-trip.
    await type('rabbitmqxyz', 600);
    r.treeHidden = tree.classList.contains('hidden');
    r.resultsShown = !results.classList.contains('hidden');

    const rows = results.querySelectorAll('.search-result');
    r.rowCount = rows.length;
    r.hasAtLeastOneRow = rows.length >= 1;

    // 4) Every result row must have a .sr-snippet; at least one must contain .sr-hit.
    r.snippetExists = !!results.querySelector('.search-result .sr-snippet');
    r.hitInSnippet = !!results.querySelector('.search-result .sr-snippet .sr-hit');

    // 5) The row pointing at intro.md must be present (it's the only file with the word).
    const matchingRow = [...rows].find(
      (row) => row.dataset.path && row.dataset.path.endsWith('intro.md')
    );
    r.introMdRowExists = !!matchingRow;

    // 6) Click the matching row; verify #fileName updates.
    if (matchingRow) {
      matchingRow.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
      await new Promise((res) => setTimeout(res, 300));
    }
    r.fileNameAfterClick = document.getElementById('fileName').textContent;
    r.openedIntroMd = r.fileNameAfterClick === 'intro.md';

    // 7) Switch back to File mode and confirm name-based search still works.
    btnFile.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    await new Promise((res) => setTimeout(res, 60));
    r.backToFileMode = btnFile.classList.contains('active');
    r.contentModeNotActiveAfterSwitch = !btnContent.classList.contains('active');

    await type('notes', 80);
    const fileRows = results.querySelectorAll('.search-result');
    r.fileSearchWorks =
      fileRows.length >= 1 &&
      [...fileRows].some((row) => row.dataset.path && row.dataset.path.endsWith('notes.md'));

    return r;
  })()`);

  console.log('CONTENT SEARCH TEST:', JSON.stringify(out, null, 2));
  console.log('console errors:', errors.length ? J(errors) : 'none');

  const ok =
    out.toggleExists &&
    out.fileActiveInitially &&
    out.contentModeActive &&
    out.fileModeNotActive &&
    out.treeHidden &&
    out.resultsShown &&
    out.hasAtLeastOneRow &&
    out.snippetExists &&
    out.hitInSnippet &&
    out.introMdRowExists &&
    out.openedIntroMd &&
    out.backToFileMode &&
    out.contentModeNotActiveAfterSwitch &&
    out.fileSearchWorks &&
    errors.length === 0;

  fs.rmSync(PROJ, { recursive: true, force: true });
  win.destroy();
  app.exit(ok ? 0 : 1);
}).catch((e) => {
  console.error('content-search-test fatal:', e);
  app.exit(3);
});
