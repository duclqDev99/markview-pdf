'use strict';

// End-to-end test of the AI Context Pack UI: opens the AI modal, adds the current file
// to the pack (asserting token chips appear), sends an AI request (asserting the mock
// response is displayed), and saves a key for Anthropic (asserting the status dot flips).
//
// The test runs its OWN Electron main process with mock ai:* IPC handlers; the REAL
// preload is used so api.aiProviders populates for real and CSP/contextBridge wiring is
// exercised. Only the ai ipc channels are mocked — fs:* channels are real (via buildTree).
//
// Run with: node_modules/.bin/electron test/aipack-ui-test.js

const { app, BrowserWindow, ipcMain } = require('electron');
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { buildTree } = require('../src/shared/fileTree');

// Isolate userData so localStorage doesn't bleed between test runs.
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'mv-ai-ud-')));

// Helper: write a file, creating directories as needed.
const mk = (p, c) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, c || '# Context\n\nSome content here.\n');
};

// Seed a single project with one Markdown file to open and add to the pack.
const PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-ai-'));
mk(path.join(PROJ, 'context.md'), '# Context Pack Test\n\nThis file is used for AI pack testing.\n');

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

// ---- Mock AI IPC handlers ----
// These replace what the real main process (built in parallel) would provide.
// Only the channels defined here are exercised by this test.

// Track saved keys in-process so ai:hasKey reflects ai:saveKey writes.
const savedKeys = { anthropic: false, openai: false, gemini: false };

// ai:buildPack — returns a minimal pack object with per-file token stubs.
ipcMain.handle('ai:buildPack', async (_e, payload) => {
  const files = (payload && payload.files) || [];
  return {
    markdown:    '# Context Pack\n\n' + files.map((f) => '## ' + path.basename(f.path)).join('\n\n'),
    totalTokens: 1234,
    files: files.map((f) => ({
      path:   f.path,
      name:   path.basename(f.path),
      tokens: 100,
    })),
  };
});

// ai:listKeys — all keys start as not-set.
ipcMain.handle('ai:listKeys', async () => ({
  providers: { anthropic: savedKeys.anthropic, openai: savedKeys.openai, gemini: savedKeys.gemini },
}));

// ai:saveKey — mark the provider's key as saved.
ipcMain.handle('ai:saveKey', async (_e, { provider, key }) => {
  if (provider && key && Object.prototype.hasOwnProperty.call(savedKeys, provider)) {
    savedKeys[provider] = true;
  }
  return { ok: true };
});

// ai:hasKey — reflect the in-memory state.
ipcMain.handle('ai:hasKey', async (_e, { provider }) => ({
  has: !!(provider && savedKeys[provider]),
}));

// ai:callApi — return a fixed mock AI response.
ipcMain.handle('ai:callApi', async () => ({
  ok:   true,
  text: 'MOCK AI RESPONSE',
}));

// ai:deleteKey — used by Clear buttons; not exercised by this test but registered so
// any accidental click doesn't produce an unhandled-invocation error.
ipcMain.handle('ai:deleteKey', async (_e, { provider }) => {
  if (provider && Object.prototype.hasOwnProperty.call(savedKeys, provider)) {
    savedKeys[provider] = false;
  }
  return { ok: true };
});

// ai:saveConfig — new multi-field save for Claude (url + token + model).
// Sets savedKeys.anthropic when a non-empty token is provided so ai:hasKey stays consistent.
ipcMain.handle('ai:saveConfig', async (_e, { provider, token }) => {
  if (provider === 'anthropic' && token && typeof token === 'string' && token.trim()) {
    savedKeys.anthropic = true;
  }
  return { ok: true, encrypted: true };
});

// ai:getConfig — return non-secret config for a provider (never returns the token).
ipcMain.handle('ai:getConfig', async (_e, { provider }) => {
  return { hasToken: !!(provider && savedKeys[provider]), url: '', model: '' };
});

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

  // First load seeds localStorage with our test project root.
  await win.loadFile(indexHtml);
  await win.webContents.executeJavaScript(
    `localStorage.setItem('markview.projects', ${J(J([PROJ]))}); true`
  );
  // Second load picks up the seeded project (restoreProjects reads localStorage on init).
  await win.loadFile(indexHtml);

  // Wait until the project's file tree appears.
  for (let i = 0; i < 30; i++) {
    const n = await win.webContents.executeJavaScript(`document.querySelectorAll('.project').length`);
    if (n >= 1) break;
    await new Promise((r) => setTimeout(r, 100));
  }

  // Run the full test scenario inside the renderer via executeJavaScript.
  const out = await win.webContents.executeJavaScript(`(async () => {
    const r = {};

    // ── Step 1: open a file so state.current is set ──────────────────────────
    const fileRow = document.querySelector('.node-row[data-type="file"]');
    r.fileRowExists = !!fileRow;
    if (fileRow) {
      fileRow.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
      await new Promise((res) => setTimeout(res, 300)); // wait for readFile + render
    }
    r.fileNameSet = document.getElementById('fileName').textContent.length > 0;

    // ── Step 2: open the AI modal ─────────────────────────────────────────────
    const aiBtn = document.getElementById('aiBtn');
    r.aiBtnExists = !!aiBtn;
    if (aiBtn) aiBtn.click();
    await new Promise((res) => setTimeout(res, 100));

    const modal = document.getElementById('aiModal');
    r.modalOpen = !!(modal && modal.open);

    // ── Step 3: click 'Add current file' ─────────────────────────────────────
    const addBtn = document.getElementById('aiAddFile');
    r.addFileBtnExists = !!addBtn;
    if (addBtn) addBtn.click();
    await new Promise((res) => setTimeout(res, 400)); // wait for async buildPack

    // ── Step 4: assert pack list has 1 row with a token chip ──────────────────
    const packList = document.getElementById('aiPackList');
    const packRows = packList ? packList.querySelectorAll('.ai-pack-row') : [];
    r.packRowCount = packRows.length;
    r.packHasTokenChip = packList ? !!packList.querySelector('.ai-token-chip') : false;
    // Token chip text should match formatAiTokens(100) = '~100'
    const chipText = packList ? (packList.querySelector('.ai-token-chip') || {}).textContent : '';
    r.chipText = chipText;
    r.chipTextOk = chipText === '~100';

    // Total should show the aggregated token count from the mock (totalTokens: 1234 → '~1.2k tokens total')
    const packTotal = document.getElementById('aiPackTotal');
    r.packTotalExists = !!packTotal;
    const totalText = packTotal ? packTotal.textContent : '';
    r.packTotalText = totalText;
    r.packTotalNonEmpty = totalText.length > 0 && totalText !== '~0 tokens';

    // ── Step 5: switch to Ask AI tab ─────────────────────────────────────────
    const tabAsk = document.getElementById('aiTabAsk');
    r.tabAskExists = !!tabAsk;
    if (tabAsk) tabAsk.click();
    await new Promise((res) => setTimeout(res, 50));

    // Panel visibility: Ask panel should be visible, Pack panel hidden
    const panelPack = document.getElementById('aiPanelPack');
    const panelAsk  = document.getElementById('aiPanelAsk');
    r.panelSwitchOk = !!(panelAsk && !panelAsk.classList.contains('hidden')) &&
                      !!(panelPack && panelPack.classList.contains('hidden'));

    // ── Step 6: fill prompt and click Send ────────────────────────────────────
    const promptEl = document.getElementById('aiPrompt');
    r.promptExists = !!promptEl;
    if (promptEl) promptEl.value = 'What does this code do?';

    const sendBtn = document.getElementById('aiSend');
    r.sendBtnExists = !!sendBtn;
    if (sendBtn) sendBtn.click();
    await new Promise((res) => setTimeout(res, 500)); // wait for buildPack + callAi

    // ── Step 7: assert response area shows the mock AI text ───────────────────
    const responseEl = document.getElementById('aiResponse');
    r.responseElExists = !!responseEl;
    const responseText = responseEl ? responseEl.textContent : '';
    r.responseText = responseText;
    r.responseIsMock = responseText === 'MOCK AI RESPONSE';

    // ── Step 8: switch to Keys tab ────────────────────────────────────────────
    const tabKeys = document.getElementById('aiTabKeys');
    r.tabKeysExists = !!tabKeys;
    if (tabKeys) tabKeys.click();
    await new Promise((res) => setTimeout(res, 300)); // wait for loadKeyStatus IPC

    // ── Step 9: check initial dot is 'not set' ────────────────────────────────
    const dotAnthropic = document.getElementById('aiKeyDotAnthropic');
    r.dotExists = !!dotAnthropic;
    r.dotInitialTitle = dotAnthropic ? dotAnthropic.title : '';
    r.dotInitialNotSaved = r.dotInitialTitle === 'not set';

    // ── Step 10: fill url, token, model and click Save (Claude three-field config) ──────
    const urlInput = document.getElementById('aiUrlAnthropic');
    r.urlInputExists = !!urlInput;
    if (urlInput) urlInput.value = 'https://api.example.com';

    const keyInput = document.getElementById('aiKeyAnthropic');
    r.keyInputExists = !!keyInput;
    if (keyInput) keyInput.value = 'sk-ant-test-key-xyz';

    const modelInput = document.getElementById('aiModelAnthropic');
    r.modelInputExists = !!modelInput;
    if (modelInput) modelInput.value = 'claude-test-model';

    const saveBtn = document.querySelector('.ai-key-save-btn[data-provider="anthropic"]');
    r.saveBtnExists = !!saveBtn;
    if (saveBtn) saveBtn.click();
    await new Promise((res) => setTimeout(res, 300)); // wait for saveConfig

    // ── Step 11: assert dot flipped to 'saved' ────────────────────────────────
    r.dotAfterSaveTitle = dotAnthropic ? dotAnthropic.title : '';
    r.dotSaved = r.dotAfterSaveTitle === 'saved';
    r.dotHasSavedClass = dotAnthropic ? dotAnthropic.classList.contains('ai-key-dot-saved') : false;

    return r;
  })()`);

  console.log('AIPACK UI TEST:', JSON.stringify(out, null, 2));
  console.log('console errors:', errors.length ? J(errors) : 'none');

  const ok =
    out.fileRowExists &&
    out.fileNameSet &&
    out.aiBtnExists &&
    out.modalOpen &&
    out.addFileBtnExists &&
    out.packRowCount === 1 &&
    out.packHasTokenChip &&
    out.chipTextOk &&
    out.packTotalExists &&
    out.packTotalNonEmpty &&
    out.tabAskExists &&
    out.panelSwitchOk &&
    out.promptExists &&
    out.sendBtnExists &&
    out.responseElExists &&
    out.responseIsMock &&
    out.tabKeysExists &&
    out.dotExists &&
    out.dotInitialNotSaved &&
    out.urlInputExists &&
    out.keyInputExists &&
    out.modelInputExists &&
    out.saveBtnExists &&
    out.dotSaved &&
    out.dotHasSavedClass &&
    errors.length === 0;

  // Clean up temp dirs.
  fs.rmSync(PROJ, { recursive: true, force: true });
  win.destroy();
  app.exit(ok ? 0 : 1);
}).catch((e) => {
  console.error('aipack-ui-test fatal:', e);
  app.exit(3);
});
