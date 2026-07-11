'use strict';

// End-to-end test of the sidebar file search: restores two projects, types queries into the
// search box, and checks the suggestion list filters/highlights correctly, that keyboard nav
// (↓ + Enter) opens the highlighted file, that ⌘F focuses the box, and that clearing restores
// the tree. Also writes a screenshot so the suggestion styling can be eyeballed.
// Run with: node_modules/.bin/electron test/search-test.js
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildTree } = require('../src/shared/fileTree');

// Isolate localStorage so test runs don't contaminate each other.
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'mv-ud-')));

const mk = (p, c) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, c || '# x');
};

const PROJ_A = fs.mkdtempSync(path.join(os.tmpdir(), 'mvsa-'));
mk(path.join(PROJ_A, 'README.md'));
mk(path.join(PROJ_A, 'api-spec.md'));
mk(path.join(PROJ_A, 'docs', 'architecture', 'argon2.md'));
mk(path.join(PROJ_A, 'docs', 'architecture', 'docker.md'));
mk(path.join(PROJ_A, 'docs', 'releases', 'CHANGELOG.md'));

const PROJ_B = fs.mkdtempSync(path.join(os.tmpdir(), 'mvsb-'));
mk(path.join(PROJ_B, 'notes.md'));
mk(path.join(PROJ_B, 'guide.md'));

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
    width: 360,
    height: 760,
    show: false,
    webPreferences: { preload: path.join(__dirname, '..', 'src', 'preload', 'preload.js'), contextIsolation: true, sandbox: false },
  });
  const errors = [];
  win.webContents.on('console-message', (_e, level, msg) => {
    if (level >= 2) errors.push(msg);
  });

  const indexHtml = path.join(__dirname, '..', 'src', 'renderer', 'index.html');
  await win.loadFile(indexHtml);
  await win.webContents.executeJavaScript(`localStorage.setItem('markview.projects', ${J(J([PROJ_A, PROJ_B]))}); true`);
  await win.loadFile(indexHtml);

  // Wait until both projects render.
  for (let i = 0; i < 30; i++) {
    const n = await win.webContents.executeJavaScript(`document.querySelectorAll('.project').length`);
    if (n >= 2) break;
    await new Promise((r) => setTimeout(r, 100));
  }

  const out = await win.webContents.executeJavaScript(`(async () => {
    const r = {};
    const inp = document.getElementById('searchInput');
    const results = document.getElementById('searchResults');
    const tree = document.getElementById('tree');
    const type = async (v) => {
      inp.value = v;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((res) => setTimeout(res, 60));
    };
    const key = async (k) => {
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
      await new Promise((res) => setTimeout(res, 80));
    };
    const paths = () => [...results.querySelectorAll('.search-result')].map((e) => e.dataset.path);

    // 1) Name match: "argon" -> only argon2.md, with highlighted chars in the name.
    await type('argon');
    r.treeHiddenWhileSearching = tree.classList.contains('hidden');
    r.resultsShown = !results.classList.contains('hidden');
    const argonPaths = paths();
    r.argonCount = argonPaths.length;
    r.argonIsArgon2 = argonPaths.length === 1 && argonPaths[0].endsWith('argon2.md');
    r.argonHasHighlight = !!results.querySelector('.search-result .sr-name .sr-hit');

    // ARIA combobox wiring: expanded, activedescendant points at the selected option, which
    // carries aria-selected="true".
    r.argonExpanded = inp.getAttribute('aria-expanded');
    r.argonActiveDesc = inp.getAttribute('aria-activedescendant');
    const argonSel = results.querySelector('.search-result.sel');
    r.argonSelAria = !!(argonSel && argonSel.id === r.argonActiveDesc && argonSel.getAttribute('aria-selected') === 'true');
    // Status line lives OUTSIDE the listbox and reports the match count.
    r.statusInListbox = !!results.querySelector('.search-status, .search-count');
    r.argonStatus = document.getElementById('searchStatus').textContent;

    // 2) Path match: "arch" -> the two files under docs/architecture (matched on folder path).
    await type('arch');
    const archNames = [...results.querySelectorAll('.search-result')].map((e) => e.dataset.path.split('/').pop()).sort();
    r.archNames = archNames;
    r.archPathHighlight = !!results.querySelector('.search-result .sr-path .sr-hit');

    // 3) Cross-project: "md" matches files in BOTH projects.
    await type('md');
    const allPaths = paths();
    r.mdFromA = allPaths.some((p) => p.startsWith(${J(PROJ_A)}));
    r.mdFromB = allPaths.some((p) => p.startsWith(${J(PROJ_B)}));

    // 4) Keyboard nav: "do" -> docker.md ranks first (name match). ↓ then Enter opens result #2.
    await type('do');
    r.doFirstIsDocker = (paths()[0] || '').endsWith('docker.md');
    await key('ArrowDown');
    const selRow = results.querySelector('.search-result.sel');
    r.selIndexIsSecond = selRow === results.querySelectorAll('.search-result')[1];
    const expectPath = selRow ? selRow.dataset.path : null;
    await key('Enter');
    await new Promise((res) => setTimeout(res, 250)); // openFile -> readFile -> render
    r.openedExpected = expectPath ? document.getElementById('fileName').textContent === expectPath.split('/').pop() : false;
    r.openedRowActive = !!results.querySelector('.search-result.active');
    r.previewHasContent = (document.getElementById('preview').srcdoc || '').length > 5000;

    // 5) No-match state: status (not a listbox row) shows the message, echoing the RAW query
    // (original case/spacing), with no option rows and aria-expanded back to false.
    await type('Zz Qq');
    const statusEl = document.getElementById('searchStatus');
    r.noMatchStatus = statusEl.textContent;
    r.noMatchRows = results.querySelectorAll('.search-result').length;
    r.noMatchExpanded = inp.getAttribute('aria-expanded');

    // 6) Clear button restores the tree (and has an accessible name).
    r.clearAria = document.getElementById('searchClear').getAttribute('aria-label');
    document.getElementById('searchClear').dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
    await new Promise((res) => setTimeout(res, 60));
    r.afterClearValue = inp.value;
    r.afterClearTreeVisible =
      !tree.classList.contains('hidden') && results.classList.contains('hidden') && statusEl.classList.contains('hidden');
    r.afterClearExpanded = inp.getAttribute('aria-expanded');

    // 7) Cmd+F focuses + selects the search box; bare Ctrl+F must NOT (macOS caret binding).
    inp.blur();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true }));
    r.cmdFFocuses = document.activeElement === inp;
    inp.blur();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true }));
    r.ctrlFIgnored = document.activeElement !== inp;

    // 8) Reveal-in-tree: collapse the 'docs' folder, open a file nested under it from search,
    // then clear — the tree should expand the collapsed ancestors so the open file is revealed.
    const docsRow = [...tree.querySelectorAll('.node-row[data-type="dir"]')].find(
      (e) => e.querySelector('.label') && e.querySelector('.label').textContent === 'docs'
    );
    r.foundDocsRow = !!docsRow;
    if (docsRow) {
      docsRow.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
      await new Promise((res) => setTimeout(res, 30));
      r.docsCollapsed = docsRow.parentElement.querySelector('.node-children').classList.contains('collapsed');

      await type('argon'); // single result: argon2.md (under docs/architecture)
      const argonRow = results.querySelector('.search-result');
      argonRow.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
      await new Promise((res) => setTimeout(res, 250));

      // Clear -> showTree -> revealInTree should expand the collapsed ancestors.
      document.getElementById('searchClear').dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
      await new Promise((res) => setTimeout(res, 60));

      const activeTreeRow = tree.querySelector('.node-row.active');
      r.revealActivePath = activeTreeRow ? activeTreeRow.dataset.path : null;
      let anc = activeTreeRow ? activeTreeRow.parentElement : null;
      let anyCollapsed = false;
      while (anc && anc !== tree) {
        if (anc.classList && anc.classList.contains('collapsed')) anyCollapsed = true;
        anc = anc.parentElement;
      }
      r.revealNoCollapsedAncestor = !!activeTreeRow && !anyCollapsed;
    }

    return r;
  })()`);

  console.log('SEARCH TEST:', JSON.stringify(out, null, 2));
  console.log('console errors:', errors.length ? J(errors) : 'none');

  // Screenshot a populated search for visual review.
  await win.webContents.executeJavaScript(`(async () => {
    const inp = document.getElementById('searchInput');
    inp.value = 'do';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 80));
  })()`);
  await new Promise((r) => setTimeout(r, 150));
  const img = await win.webContents.capturePage();
  const shot = path.join(os.tmpdir(), 'mv-search.png');
  fs.writeFileSync(shot, img.toPNG());
  console.log('shot:', shot);

  const ok =
    out.treeHiddenWhileSearching &&
    out.resultsShown &&
    out.argonCount === 1 &&
    out.argonIsArgon2 &&
    out.argonHasHighlight &&
    out.argonExpanded === 'true' &&
    out.argonActiveDesc === 'sr-opt-0' &&
    out.argonSelAria &&
    out.statusInListbox === false &&
    /1 match\b/.test(out.argonStatus) &&
    out.archNames.length === 2 &&
    out.archNames.includes('argon2.md') &&
    out.archNames.includes('docker.md') &&
    out.archPathHighlight &&
    out.mdFromA &&
    out.mdFromB &&
    out.doFirstIsDocker &&
    out.selIndexIsSecond &&
    out.openedExpected &&
    out.openedRowActive &&
    out.previewHasContent &&
    /No files match/.test(out.noMatchStatus) &&
    out.noMatchStatus.includes('Zz Qq') &&
    out.noMatchRows === 0 &&
    out.noMatchExpanded === 'false' &&
    out.clearAria === 'Clear search' &&
    out.afterClearValue === '' &&
    out.afterClearTreeVisible &&
    out.afterClearExpanded === 'false' &&
    out.cmdFFocuses &&
    out.ctrlFIgnored &&
    out.foundDocsRow &&
    out.docsCollapsed &&
    /argon2\.md$/.test(out.revealActivePath || '') &&
    out.revealNoCollapsedAncestor &&
    errors.length === 0;

  fs.rmSync(PROJ_A, { recursive: true, force: true });
  fs.rmSync(PROJ_B, { recursive: true, force: true });
  win.destroy();
  app.exit(ok ? 0 : 1);
}).catch((e) => {
  console.error('search-test fatal:', e);
  app.exit(3);
});
