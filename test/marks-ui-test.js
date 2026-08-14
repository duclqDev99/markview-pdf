'use strict';

// End-to-end test for the two sidebar additions, driven through the real renderer:
//
//   1. "Collapse all" — one toggle that closes every project and folder, reopens them all
//      on a second press, and whose state survives a reload.
//   2. Marked files — star a file to keep it in a MARKED list together with how far you had
//      read it, so reopening resumes at that heading instead of the top of the document.
//
// Mirrors the structure of docnav-test.js (isolated userData, a real temp project, the app's
// own index.html + preload).
// Run with: node_modules/.bin/electron test/marks-ui-test.js

const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildTree } = require('../src/shared/fileTree');

// Isolate localStorage so test runs don't contaminate each other.
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'mv-marks-ud-')));

const mk = (p, c) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, c || '# x');
};

const PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-marks-'));

// Nested folders so "collapse all" has something to close at more than one level.
const PARA = Array(25).fill('Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor.').join(' ');
const LONG_MD = [
  '# Long Document',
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
  '## Section C',
  '',
  PARA,
  '',
  '## Section D',
  '',
  PARA,
].join('\n');

mk(path.join(PROJ, 'docs', 'deep', 'long.md'), LONG_MD);
mk(path.join(PROJ, 'docs', 'other.md'), '# Other\n\nshort file');
mk(path.join(PROJ, 'top.md'), '# Top\n\nshort file');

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

// Shared browser-side helpers, injected into every evaluated block.
const HELPERS = `
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const containers = () => [...document.querySelectorAll('.project-children, .node-children')];
  const allCollapsed = () => containers().length > 0 && containers().every((c) => c.classList.contains('collapsed'));
  const noneCollapsed = () => containers().every((c) => !c.classList.contains('collapsed'));
  // No-op on a missing element so an unimplemented control reports as a failed assertion
  // rather than aborting the whole run.
  const click = (el) => el && el.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
  const fileRow = (name) => [...document.querySelectorAll('.node-row[data-type="file"]')]
    .find((e) => e.dataset.path && e.dataset.path.endsWith(name));
  const markItems = () => [...document.querySelectorAll('#marksList .mark-item')];
  const stored = (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (_) { return null; } };
  const previewReady = async () => {
    for (let i = 0; i < 40; i++) {
      try {
        const f = document.getElementById('preview');
        if (f.contentDocument && f.contentDocument.readyState === 'complete' && f.contentDocument.querySelector('.markdown-body')) break;
      } catch (_) {}
      await sleep(100);
    }
    await sleep(250);
  };
`;

async function waitForProject(win) {
  for (let i = 0; i < 40; i++) {
    const n = await win.webContents.executeJavaScript(`document.querySelectorAll('.project').length`);
    if (n >= 1) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

app.whenReady()
  .then(async () => {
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
    await win.webContents.executeJavaScript(`localStorage.setItem('markview.projects', ${J(J([PROJ]))}); true`);
    await win.loadFile(indexHtml);
    if (!(await waitForProject(win))) {
      console.error('project never rendered in the sidebar');
      app.exit(3);
      return;
    }

    // ---- Phase A: collapse all ----
    const a = await win.webContents.executeJavaScript(`(async () => {
      ${HELPERS}
      const r = {};
      const btn = document.getElementById('collapseAllBtn');
      r.buttonExists = !!btn;
      if (!btn) return r;

      r.expandedInitially = noneCollapsed();

      click(btn);
      await sleep(120);
      r.everythingCollapsed = allCollapsed();
      r.projectItselfCollapsed = [...document.querySelectorAll('.project-children')].every((c) => c.classList.contains('collapsed'));
      r.buttonPressedAfterCollapse = btn.getAttribute('aria-pressed') === 'true';
      const persisted = stored('markview.collapsed') || [];
      // project root + docs + docs/deep
      r.persistedCount = persisted.length;
      r.persistedEnough = persisted.length >= 3;
      r.persistedHasDeep = persisted.some((p) => p.endsWith('/docs/deep'));

      click(btn);
      await sleep(120);
      r.everythingExpanded = noneCollapsed();
      r.buttonPressedAfterExpand = btn.getAttribute('aria-pressed') === 'false';
      r.persistedEmptyAfterExpand = (stored('markview.collapsed') || []).length === 0;
      return r;
    })()`);

    // ---- Phase B: star a file, record a reading position, resume from it ----
    const b = await win.webContents.executeJavaScript(`(async () => {
      ${HELPERS}
      const r = {};
      const marks = document.getElementById('marks');
      const marksList = document.getElementById('marksList');
      const markBtn = document.getElementById('markBtn');
      const fileName = document.getElementById('fileName');
      r.marksSectionExists = !!marks && !!marksList;
      r.toolbarStarExists = !!markBtn;
      if (!r.marksSectionExists || !r.toolbarStarExists) return r;

      r.marksHiddenWhenEmpty = marks.classList.contains('hidden');

      const row = fileRow('long.md');
      r.foundFileRow = !!row;
      if (!row) return r;
      const star = row.querySelector('.mark-btn');
      r.rowStarExists = !!star;
      if (!star) return r;

      // --- 1) Starring from the tree adds it to MARKED without opening the file ---
      click(star);
      await sleep(150);
      r.markCountAfterStar = markItems().length;
      r.markListShowsFile = markItems().some((el) => /long\\.md/.test(el.textContent));
      r.marksVisibleAfterStar = !marks.classList.contains('hidden');
      r.starDidNotOpenFile = fileName.textContent === '';
      r.rowStarPressed = star.getAttribute('aria-pressed') === 'true';

      // --- 2) Reading position is recorded while scrolling a marked file ---
      click(row);
      await previewReady();
      r.openedMarkedFile = /long\\.md/.test(fileName.title || '');
      r.toolbarStarPressedForMarked = markBtn.getAttribute('aria-pressed') === 'true';

      const pw = document.getElementById('preview').contentWindow;
      pw.scrollTo(0, 1400);
      pw.dispatchEvent(new Event('scroll'));
      await sleep(900); // past the save throttle

      const saved = (stored('markview.marks') || [])[0] || {};
      r.savedScroll = saved.scroll;
      r.savedRatio = saved.ratio;
      r.savedHeadingId = saved.headingId;
      r.positionScrollSaved = saved.scroll > 0;
      r.positionRatioSaved = saved.ratio > 0;
      r.positionHeadingSaved = !!saved.headingId;

      // --- 3) Another file resets the toolbar star and is unaffected by the mark ---
      click(fileRow('top.md'));
      await previewReady();
      r.toolbarStarUnpressedForOther = markBtn.getAttribute('aria-pressed') === 'false';
      let otherScroll = 0;
      try { otherScroll = document.getElementById('preview').contentWindow.scrollY || 0; } catch (_) {}
      r.unmarkedFileOpensAtTop = otherScroll === 0;

      // --- 4) Opening from MARKED resumes at the stored heading ---
      const item = markItems().find((el) => el.dataset.path && el.dataset.path.endsWith('long.md'));
      r.foundMarkItem = !!item;
      if (!item) return r;
      r.markItemShowsProgress = /%/.test((item.querySelector('.mark-progress') || {}).textContent || '');
      click(item);
      await previewReady();
      await sleep(300);

      let resumedScroll = 0;
      let headingTop = null;
      try {
        const w = document.getElementById('preview').contentWindow;
        const d = document.getElementById('preview').contentDocument;
        resumedScroll = w.scrollY || 0;
        const h = saved.headingId && d.getElementById(saved.headingId);
        if (h) headingTop = h.getBoundingClientRect().top;
      } catch (_) {}
      r.resumedScroll = resumedScroll;
      r.resumedNotAtTop = resumedScroll > 0;
      r.headingTop = headingTop;
      // The stored heading should sit at the top of the viewport after resuming.
      r.resumedAtSavedHeading = headingTop !== null && Math.abs(headingTop) <= 24;

      // --- 5) The × on a MARKED row unstars the file ---
      const again = markItems().find((el) => el.dataset.path && el.dataset.path.endsWith('long.md'));
      const remove = again && again.querySelector('.mark-remove');
      r.removeButtonExists = !!remove;
      if (remove) {
        click(remove);
        await sleep(150);
        r.markCountAfterRemove = markItems().length;
        r.marksHiddenAfterRemove = marks.classList.contains('hidden');
        r.toolbarStarUnpressedAfterRemove = markBtn.getAttribute('aria-pressed') === 'false';
      }

      // --- 6) Re-star via the toolbar so the reload below has something to restore ---
      click(markBtn);
      await sleep(150);
      r.markCountAfterToolbarStar = markItems().length;
      return r;
    })()`);

    // ---- Phase C: both pieces of state survive a reload ----
    await win.webContents.executeJavaScript(`(async () => {
      ${HELPERS}
      click(document.getElementById('collapseAllBtn'));
      await sleep(150);
      return true;
    })()`);
    await win.loadFile(indexHtml);
    await waitForProject(win);

    const c = await win.webContents.executeJavaScript(`(async () => {
      ${HELPERS}
      await sleep(300);
      const r = {};
      const btn = document.getElementById('collapseAllBtn');
      const marks = document.getElementById('marks');
      r.stillCollapsedAfterReload = allCollapsed();
      r.buttonStillPressed = !!btn && btn.getAttribute('aria-pressed') === 'true';
      r.markSurvivedReload = markItems().some((el) => /long\\.md/.test(el.textContent));
      r.marksVisibleAfterReload = !!marks && !marks.classList.contains('hidden');
      const saved = (stored('markview.marks') || [])[0] || {};
      r.positionSurvivedReload = saved.ratio > 0 && !!saved.headingId;
      return r;
    })()`);

    const out = { collapse: a, marks: b, reload: c };
    console.log('MARKS UI TEST:', JSON.stringify(out, null, 2));
    console.log('console errors:', errors.length ? J(errors) : 'none');

    const expectTrue = [
      ['collapse.buttonExists', a.buttonExists],
      ['collapse.expandedInitially', a.expandedInitially],
      ['collapse.everythingCollapsed', a.everythingCollapsed],
      ['collapse.projectItselfCollapsed', a.projectItselfCollapsed],
      ['collapse.buttonPressedAfterCollapse', a.buttonPressedAfterCollapse],
      ['collapse.persistedEnough', a.persistedEnough],
      ['collapse.persistedHasDeep', a.persistedHasDeep],
      ['collapse.everythingExpanded', a.everythingExpanded],
      ['collapse.buttonPressedAfterExpand', a.buttonPressedAfterExpand],
      ['collapse.persistedEmptyAfterExpand', a.persistedEmptyAfterExpand],

      ['marks.marksSectionExists', b.marksSectionExists],
      ['marks.toolbarStarExists', b.toolbarStarExists],
      ['marks.marksHiddenWhenEmpty', b.marksHiddenWhenEmpty],
      ['marks.foundFileRow', b.foundFileRow],
      ['marks.rowStarExists', b.rowStarExists],
      ['marks.markListShowsFile', b.markListShowsFile],
      ['marks.marksVisibleAfterStar', b.marksVisibleAfterStar],
      ['marks.starDidNotOpenFile', b.starDidNotOpenFile],
      ['marks.rowStarPressed', b.rowStarPressed],
      ['marks.openedMarkedFile', b.openedMarkedFile],
      ['marks.toolbarStarPressedForMarked', b.toolbarStarPressedForMarked],
      ['marks.positionScrollSaved', b.positionScrollSaved],
      ['marks.positionRatioSaved', b.positionRatioSaved],
      ['marks.positionHeadingSaved', b.positionHeadingSaved],
      ['marks.toolbarStarUnpressedForOther', b.toolbarStarUnpressedForOther],
      ['marks.unmarkedFileOpensAtTop', b.unmarkedFileOpensAtTop],
      ['marks.foundMarkItem', b.foundMarkItem],
      ['marks.markItemShowsProgress', b.markItemShowsProgress],
      ['marks.resumedNotAtTop', b.resumedNotAtTop],
      ['marks.resumedAtSavedHeading', b.resumedAtSavedHeading],
      ['marks.removeButtonExists', b.removeButtonExists],
      ['marks.marksHiddenAfterRemove', b.marksHiddenAfterRemove],
      ['marks.toolbarStarUnpressedAfterRemove', b.toolbarStarUnpressedAfterRemove],

      ['reload.stillCollapsedAfterReload', c.stillCollapsedAfterReload],
      ['reload.buttonStillPressed', c.buttonStillPressed],
      ['reload.markSurvivedReload', c.markSurvivedReload],
      ['reload.marksVisibleAfterReload', c.marksVisibleAfterReload],
      ['reload.positionSurvivedReload', c.positionSurvivedReload],
    ];

    const failures = expectTrue.filter(([, v]) => !v).map(([k]) => k);
    if (b.markCountAfterStar !== 1) failures.push('marks.markCountAfterStar=' + b.markCountAfterStar);
    if (b.markCountAfterRemove !== 0) failures.push('marks.markCountAfterRemove=' + b.markCountAfterRemove);
    if (b.markCountAfterToolbarStar !== 1) failures.push('marks.markCountAfterToolbarStar=' + b.markCountAfterToolbarStar);
    if (errors.length) failures.push('console errors: ' + J(errors));

    fs.rmSync(PROJ, { recursive: true, force: true });
    win.destroy();

    if (failures.length) {
      console.error('MARKS UI TEST: FAIL');
      failures.forEach((f) => console.error('  - ' + f));
      app.exit(1);
      return;
    }
    console.log('MARKS UI TEST: PASS');
    app.exit(0);
  })
  .catch((e) => {
    console.error('marks-ui-test fatal:', e);
    app.exit(3);
  });
