'use strict';

// End-to-end test of the Document Navigator (outline) panel: heading list is built from
// the rendered TOC, clicking an item scrolls the preview, the reading-progress bar updates,
// and the Outline toggle button shows/hides the panel. Mirrors the structure of search-test.js.
// Run with: node_modules/.bin/electron test/docnav-test.js

const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildTree } = require('../src/shared/fileTree');

// Isolate localStorage so test runs don't contaminate each other.
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'mv-dn-ud-')));

const mk = (p, c) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, c || '# x');
};

const PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-dn-'));

// A long document with many headings and enough body text to make the page scrollable.
const PARA = Array(25).fill('Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor.').join(' ');
const LONG_MD = [
  '# Document Title',
  '',
  PARA,
  '',
  '## Section A',
  '',
  PARA,
  '',
  '## Section B',
  '',
  PARA,
  '',
  '### Sub-section B1',
  '',
  PARA,
  '',
  '## Section C',
  '',
  PARA,
  '',
  '## Section D',
  '',
  PARA,
  '',
  '## Section E',
  '',
  PARA,
].join('\n');

mk(path.join(PROJ, 'long.md'), LONG_MD);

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

const J = JSON.stringify;

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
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

  // Wait until the project renders in the sidebar.
  for (let i = 0; i < 30; i++) {
    const n = await win.webContents.executeJavaScript(`document.querySelectorAll('.project').length`);
    if (n >= 1) break;
    await new Promise((r) => setTimeout(r, 100));
  }

  const out = await win.webContents.executeJavaScript(`(async () => {
    const r = {};
    const tree = document.getElementById('tree');
    const docNavList = document.getElementById('docNavList');
    const docNav = document.getElementById('docNav');
    const outlineBtn = document.getElementById('outlineBtn');
    const progressBar = document.getElementById('readingProgressBar');

    // --- 1) Open the file from the tree ---
    const fileRow = [...tree.querySelectorAll('.node-row[data-type="file"]')]
      .find((e) => e.dataset.path && e.dataset.path.endsWith('long.md'));
    r.foundFileRow = !!fileRow;
    if (fileRow) {
      fileRow.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    }

    // Wait for the preview iframe to fully load the rendered document.
    await new Promise((res) => {
      let attempts = 0;
      const check = () => {
        attempts++;
        try {
          const iframe = document.getElementById('preview');
          if (
            iframe.contentDocument &&
            iframe.contentDocument.readyState === 'complete' &&
            iframe.contentDocument.querySelector('.markdown-body')
          ) {
            return res();
          }
        } catch (_) {}
        if (attempts < 40) setTimeout(check, 100);
        else res(); // timeout fallback
      };
      setTimeout(check, 150);
    });
    // Allow the load listener + buildDocNav to finish.
    await new Promise((res) => setTimeout(res, 300));

    // --- 2) #docNavList must have >= 4 .doc-nav-item entries matching the headings ---
    const items = docNavList.querySelectorAll('.doc-nav-item');
    r.itemCount = items.length;
    r.hasEnoughItems = items.length >= 4;

    const texts = [...items].map((el) => el.textContent.trim());
    r.hasA = texts.some((t) => /Section A/.test(t));
    r.hasB = texts.some((t) => /Section B/.test(t));
    r.hasB1 = texts.some((t) => /B1/.test(t));
    r.hasC = texts.some((t) => /Section C/.test(t));

    // --- 3) Click a later heading and verify the iframe scrolled ---
    const laterItem = [...items].find((el) => /Section [CDE]/.test(el.textContent));
    r.foundLaterItem = !!laterItem;
    if (laterItem) {
      laterItem.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
      // Allow smooth scroll to finish.
      await new Promise((res) => setTimeout(res, 900));
    }

    let scrollY = 0;
    try {
      scrollY = document.getElementById('preview').contentWindow.scrollY || 0;
    } catch (_) {}
    r.scrollY = scrollY;
    r.scrolledDown = scrollY > 0;

    // --- 4) Reading-progress bar must have a non-zero % width ---
    // Trigger scroll event so updateDocNavActive fires (the rAF may have already run).
    try {
      const previewWin = document.getElementById('preview').contentWindow;
      previewWin.dispatchEvent(new Event('scroll'));
    } catch (_) {}
    await new Promise((res) => setTimeout(res, 80));

    const barWidth = progressBar.style.width;
    r.progressBarWidth = barWidth;
    r.progressBarHasPercent = typeof barWidth === 'string' && barWidth.endsWith('%') && barWidth !== '0%';

    // --- 5) Toggle outline button hides/shows #docNav ---
    r.docNavVisibleInitially = !docNav.classList.contains('hidden');
    outlineBtn.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    await new Promise((res) => setTimeout(res, 60));
    r.docNavHiddenAfterToggle = docNav.classList.contains('hidden');
    r.outlineBtnPressedFalse = outlineBtn.getAttribute('aria-pressed') === 'false';

    // Toggle back on.
    outlineBtn.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    await new Promise((res) => setTimeout(res, 60));
    r.docNavVisibleAfterToggleBack = !docNav.classList.contains('hidden');
    r.outlineBtnPressedTrue = outlineBtn.getAttribute('aria-pressed') === 'true';

    return r;
  })()`);

  console.log('DOCNAV TEST:', JSON.stringify(out, null, 2));
  console.log('console errors:', errors.length ? J(errors) : 'none');

  const ok =
    out.foundFileRow &&
    out.hasEnoughItems &&
    out.hasA &&
    out.hasB &&
    out.hasB1 &&
    out.hasC &&
    out.foundLaterItem &&
    out.scrolledDown &&
    out.progressBarHasPercent &&
    out.docNavVisibleInitially &&
    out.docNavHiddenAfterToggle &&
    out.outlineBtnPressedFalse &&
    out.docNavVisibleAfterToggleBack &&
    out.outlineBtnPressedTrue &&
    errors.length === 0;

  fs.rmSync(PROJ, { recursive: true, force: true });
  win.destroy();
  app.exit(ok ? 0 : 1);
}).catch((e) => {
  console.error('docnav-test fatal:', e);
  app.exit(3);
});
