'use strict';

// End-to-end test for the AI Overview Generator UI.
// Verifies that:
//   - An 'Overview' button appears on the project header.
//   - Clicking it shows a popover with 'Quick overview (offline)'.
//   - Choosing Quick sets #fileName to an Overview name.
//   - #preview.srcdoc contains 'Project Overview'.
//   - #placeholder is hidden and #exportBtn is enabled.
//   - No .node-row.active exists in the tree (virtual doc doesn't match any row).
//   - No console errors.
//
// The 'overview:generate' IPC handler is mocked; fs handlers are real (via buildTree).
// Run with: node_modules/.bin/electron test/overview-ui-test.js

const { app, BrowserWindow, ipcMain } = require('electron');
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { buildTree } = require('../src/shared/fileTree');

// Isolate userData so localStorage doesn't bleed between test runs.
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'mv-ov-ud-')));

// Helper: write a file, creating parent dirs as needed.
const mk = (p, c) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, c || '');
};

// Seed a project with a README so the file index is non-empty.
const PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-ov-'));
mk(path.join(PROJ, 'README.md'), '# Test Project\n\nA sample project for overview testing.\n');
mk(path.join(PROJ, 'intro.md'), '# Introduction\n\nSome content.\n');

// ---- Real fs/project handlers ----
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

// ---- Mock overview:generate — returns a deterministic overview markdown ----
// The content matches what buildOverviewMarkdown would produce, so assertions
// against 'Project Overview' in the preview srcdoc are reliable.
ipcMain.handle('overview:generate', async () => ({
  ok:       true,
  markdown: '# JobHub — Project Overview\n\n_Generated 2026-06-16_\n\n## Documents\n\n- README.md\n  - Test Project\n\n## Structure\n\n1 document included.\n',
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

  // Wait until the project section renders (up to 3 s).
  for (let i = 0; i < 30; i++) {
    const n = await win.webContents.executeJavaScript(
      `document.querySelectorAll('.project').length`
    );
    if (n >= 1) break;
    await new Promise((r) => setTimeout(r, 100));
  }

  // Wait a bit more for injectOverviewButtons to run (it fires after restoreProjects resolves).
  await new Promise((r) => setTimeout(r, 200));

  // Run the full scenario in the renderer.
  const out = await win.webContents.executeJavaScript(`(async () => {
    const r = {};

    // ── Step 1: find the Overview button ────────────────────────────────────
    const overviewBtn = document.querySelector('.proj-overview');
    r.overviewBtnExists = !!overviewBtn;
    r.overviewBtnText   = overviewBtn ? overviewBtn.textContent : '';

    if (!overviewBtn) return r;

    // ── Step 2: click it — expect a popover to appear ───────────────────────
    overviewBtn.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    await new Promise((res) => setTimeout(res, 150));

    const popover = document.querySelector('.proj-overview-menu');
    r.popoverExists = !!popover;

    // ── Step 3: find the Quick choice and click it ───────────────────────────
    const choices = popover ? popover.querySelectorAll('.proj-overview-choice') : [];
    r.choiceCount = choices.length;
    const quickBtn = choices[0]; // 'Quick overview (offline)'
    r.quickChoiceText = quickBtn ? quickBtn.textContent : '';
    r.quickChoiceExists = !!quickBtn;

    if (quickBtn) {
      quickBtn.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
      // Wait for the async generateOverview IPC + openVirtualDoc + preview render.
      await new Promise((res) => setTimeout(res, 600));
    }

    // ── Assertions after generation ──────────────────────────────────────────
    const fileNameEl  = document.getElementById('fileName');
    r.fileName        = fileNameEl ? fileNameEl.textContent : '';
    r.fileNameHasOverview = r.fileName.includes('Overview');

    const preview = document.getElementById('preview');
    const srcdoc  = preview ? (preview.srcdoc || '') : '';
    r.previewSrcdocLength   = srcdoc.length;
    r.previewHasProjectOverview = srcdoc.includes('Project Overview');

    const placeholder = document.getElementById('placeholder');
    r.placeholderHidden = placeholder ? placeholder.classList.contains('hidden') : false;

    const exportBtn = document.getElementById('exportBtn');
    r.exportBtnEnabled = exportBtn ? !exportBtn.disabled : false;

    // Virtual doc must NOT mark any real tree row as active.
    const activeRows = document.querySelectorAll('.node-row.active');
    r.activeRowCount  = activeRows.length;
    r.noActiveTreeRow = activeRows.length === 0;

    return r;
  })()`);

  console.log('OVERVIEW UI TEST:', JSON.stringify(out, null, 2));
  console.log('console errors:', errors.length ? J(errors) : 'none');

  const ok =
    out.overviewBtnExists &&
    out.popoverExists &&
    out.choiceCount >= 2 &&
    out.quickChoiceExists &&
    out.fileNameHasOverview &&
    out.previewHasProjectOverview &&
    out.placeholderHidden &&
    out.exportBtnEnabled &&
    out.noActiveTreeRow &&
    errors.length === 0;

  console.log('RESULT:', ok ? 'PASS' : 'FAIL');

  // Clean up temp dirs.
  fs.rmSync(PROJ, { recursive: true, force: true });
  win.destroy();
  app.exit(ok ? 0 : 1);
}).catch((e) => {
  console.error('overview-ui-test fatal:', e);
  app.exit(3);
});
