'use strict';

const { app, BrowserWindow, dialog, ipcMain, Menu, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const chokidar = require('chokidar');
const { buildDocumentHtml } = require('../shared/buildDocument');
const { MD_EXTS, IGNORE_DIRS, MAX_DEPTH, buildTree } = require('../shared/fileTree');
const { computeOutlineItems, injectOutline } = require('../shared/pdfOutline');

// AI integration — added after initial implementation. safeStorage handles encrypted key
// persistence; net replaces renderer fetch (CSP: connect-src 'self' must stay intact).
const { safeStorage, net } = require('electron');
const { PROVIDERS, buildAiRequest, parseAiResponse, buildContextPackMarkdown } = require('../shared/aiProviders');
const { estimateTokens } = require('../shared/tokenEstimate');

let mainWindow = null;
const watchers = new Map(); // project root -> chokidar watcher (null = reserved, pending start)
// Monotonically-increasing generation counter: each new search:content call increments this so
// in-progress iterations from superseded calls can detect they are stale and bail out early.
let _contentSearchGen = 0;

function sendToRenderer(channel, ...args) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args);
}

// Reject `promise` if it does not settle within `ms`, so a stalled Chromium print
// pipeline can't hang the export forever (which would leak the offscreen window/temp
// file and leave the renderer's Export button stuck on "Exporting…").
function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([Promise.resolve(promise).finally(() => clearTimeout(timer)), timeout]);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 720,
    minHeight: 480,
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#1e1e1e',
    // macOS swallows the first click on an inactive window (it only activates the window)
    // unless this is set — that's what caused "have to click twice" to open a file / interact.
    acceptFirstMouse: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      sandbox: false, // preload needs require() for markdown-it / highlight.js
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ---------- Folder watching (one watcher per open project root) ----------

// Reserve the root synchronously, then start the (scan-heavy) watcher on the next tick so the
// freshly-built tree is sent to the renderer first and chokidar's scan doesn't compete with it.
function scheduleWatch(root) {
  if (watchers.has(root)) return; // already watching or reserved
  watchers.set(root, null);
  setTimeout(() => {
    if (watchers.get(root) === null) startWatch(root); // unless removed/started in the meantime
  }, 0);
}

function startWatch(root) {
  let treeTimer = null;
  const notifyTree = () => {
    clearTimeout(treeTimer);
    treeTimer = setTimeout(() => sendToRenderer('fs:treeChanged', root), 200);
  };
  const w = chokidar.watch(root, {
    ignoreInitial: true,
    depth: MAX_DEPTH,
    // Ignore matcher is relative to this root, so a project folder whose own name starts
    // with '.' (or matches IGNORE_DIRS) is still watched — only segments BELOW the root
    // are filtered.
    ignored: (p) => {
      if (p === root) return false;
      const rel = path.relative(root, p);
      if (!rel || rel.startsWith('..')) return false;
      return rel.split(path.sep).some((seg) => seg.startsWith('.') || IGNORE_DIRS.has(seg));
    },
  });
  w.on('add', notifyTree)
    .on('addDir', notifyTree)
    .on('unlinkDir', notifyTree)
    .on('unlink', (p) => {
      notifyTree();
      if (MD_EXTS.has(path.extname(p).toLowerCase())) sendToRenderer('fs:fileRemoved', p);
    })
    .on('change', (p) => {
      if (MD_EXTS.has(path.extname(p).toLowerCase())) sendToRenderer('fs:fileChanged', p);
    })
    .on('error', () => {});
  watchers.set(root, w);
}

function removeWatch(root) {
  const w = watchers.get(root);
  if (w) w.close().catch(() => {});
  watchers.delete(root);
}

function closeAllWatch() {
  for (const w of watchers.values()) if (w) w.close().catch(() => {});
  watchers.clear();
}

// ---------- AI key storage helpers ----------
// Keys are stored in userData/ai-keys.json as { _encrypted: bool, [providerId]: base64 }.
// When safeStorage is available the base64 encodes encrypted bytes; otherwise it encodes
// the raw key (obfuscation only). The _encrypted flag lets us decode correctly on reload
// even if safeStorage availability later changes.

function _aiKeysPath() {
  return path.join(app.getPath('userData'), 'ai-keys.json');
}

function _loadKeysStore() {
  try {
    return JSON.parse(fs.readFileSync(_aiKeysPath(), 'utf8'));
  } catch {
    return {};
  }
}

function _saveKeysStore(store) {
  fs.mkdirSync(path.dirname(_aiKeysPath()), { recursive: true, mode: 0o700 });
  fs.writeFileSync(_aiKeysPath(), JSON.stringify(store, null, 2), { encoding: 'utf8', mode: 0o600 });
}

// Warn once per process run (not once per call) when OS encryption is unavailable.
let _warnedNoEncryption = false;

function _encryptAndEncode(rawKey) {
  if (safeStorage.isEncryptionAvailable()) {
    // encryptString returns a Buffer; base64-encode it so JSON can hold it.
    return { val: Buffer.from(safeStorage.encryptString(rawKey)).toString('base64'), enc: true };
  }
  // Fallback: plain base64 so the raw key is not trivially visible in the file.
  if (!_warnedNoEncryption) {
    _warnedNoEncryption = true;
    console.warn('[MarkView] safeStorage encryption is NOT available — API key stored WITHOUT OS encryption (plain base64 only).');
  }
  return { val: Buffer.from(rawKey, 'utf8').toString('base64'), enc: false };
}

function _decodeAndDecrypt(val, enc) {
  if (enc) {
    return safeStorage.decryptString(Buffer.from(val, 'base64'));
  }
  return Buffer.from(val, 'base64').toString('utf8');
}

// ---------- AI network helper ----------
// Sends a JSON-over-HTTPS request via Electron's net module (not renderer fetch, so the
// renderer CSP constraint — connect-src 'self' — is not involved at all).
// Returns { status:number, json:object } or throws on network/parse failure.
function netRequestJson(reqSpec) {
  return new Promise((resolve, reject) => {
    let req;
    try {
      req = net.request({ method: reqSpec.method || 'POST', url: reqSpec.url });
    } catch (e) {
      return reject(e);
    }
    for (const [k, v] of Object.entries(reqSpec.headers || {})) {
      req.setHeader(k, String(v));
    }
    req.on('response', (resp) => {
      const chunks = [];
      resp.on('data', (chunk) => chunks.push(chunk));
      resp.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json;
        try {
          json = JSON.parse(raw);
        } catch (e) {
          return reject(new Error('AI API response is not valid JSON: ' + raw.slice(0, 200)));
        }
        resolve({ status: resp.statusCode, json });
      });
      resp.on('error', reject);
    });
    req.on('error', reject);
    if (reqSpec.body) req.write(reqSpec.body);
    req.end();
  });
}

// ---------- IPC ----------

ipcMain.handle('dialog:openFolder', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory'],
    title: 'Open Project Folder',
  });
  if (res.canceled || !res.filePaths.length) return null;
  // Return only the picked path; the renderer then requests the tree via fs:readTree and
  // shows a loading state while the scan runs. (Keeps the dialog handler instant.)
  return res.filePaths[0];
});

ipcMain.handle('fs:readTree', async (_e, root) => {
  if (!root || typeof root !== 'string') return null;
  const tree = await buildTree(root, 0);
  // Start watching this project (after the tree is built so chokidar's scan doesn't compete
  // with the initial load). scheduleWatch is idempotent per root.
  scheduleWatch(root);
  return { root, name: path.basename(root), tree };
});

ipcMain.handle('project:close', async (_e, root) => {
  if (root && typeof root === 'string') removeWatch(root);
});

ipcMain.handle('fs:readFile', async (_e, filePath) => {
  if (!filePath || typeof filePath !== 'string') throw new Error('Invalid path');
  if (!MD_EXTS.has(path.extname(filePath).toLowerCase())) throw new Error('Not a markdown file');
  const content = fs.readFileSync(filePath, 'utf8');
  return { content, baseDir: path.dirname(filePath), name: path.basename(filePath) };
});

ipcMain.handle('pdf:export', async (_e, payload) => {
  const { contentHtml, opts, meta, defaultName } = payload || {};
  const save = await dialog.showSaveDialog(mainWindow, {
    title: 'Export PDF',
    defaultPath: defaultName || 'document.pdf',
    filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
  });
  if (save.canceled || !save.filePath) return { ok: false, canceled: true };

  const html = buildDocumentHtml(contentHtml || '', opts || {}, meta || {});
  const tmp = path.join(os.tmpdir(), `markview-${crypto.randomBytes(6).toString('hex')}.html`);
  fs.writeFileSync(tmp, html, 'utf8');

  // javascript:true lets executeJavaScript collect heading positions for the PDF bookmarks
  // tree. The page CSP has default-src 'none' with no script-src, so no embedded page
  // script can execute — only our explicitly injected executeJavaScript call runs.
  const pdfWin = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true },
  });

  try {
    await withTimeout(pdfWin.loadFile(tmp), 20000, 'Loading document');
    await new Promise((r) => setTimeout(r, 200)); // let layout/fonts settle

    // Collect heading positions for the PDF outline (bookmarks) tree.
    // Wrapped in try/catch: a failure here must never prevent the PDF from being written.
    let headings = [];
    try {
      headings = await pdfWin.webContents.executeJavaScript(
        "Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).map(function(h){var r=h.getBoundingClientRect();return {tag:h.tagName.toLowerCase(), id:h.id||'', text:(h.innerText||h.textContent||'').trim(), top:r.top + (window.scrollY||document.documentElement.scrollTop||0)};}).filter(function(h){return h.text;})"
      );
    } catch (_headErr) {
      headings = []; // collection failed; outline will be skipped
    }

    const footer = opts && opts.showPageNumbers
      ? '<div style="font-size:9px;width:100%;text-align:center;color:#888;padding:0 10mm;"><span class="pageNumber"></span> / <span class="totalPages"></span></div>'
      : '<span></span>';

    const data = await withTimeout(
      pdfWin.webContents.printToPDF({
        printBackground: true,
        preferCSSPageSize: true,
        displayHeaderFooter: !!(opts && opts.showPageNumbers),
        headerTemplate: '<span></span>',
        footerTemplate: footer,
      }),
      30000,
      'Generating PDF'
    );

    // Inject PDF outline (bookmarks) from the collected headings.
    // Any error falls back to the plain 'data' bytes so export never fails due to bookmarks.
    let pdfBytes = data;
    try {
      const items = computeOutlineItems(headings, opts || {});
      pdfBytes = items.length ? await injectOutline(data, items) : data;
    } catch (_outlineErr) {
      pdfBytes = data; // outline step failed; write plain PDF
    }

    fs.writeFileSync(save.filePath, Buffer.from(pdfBytes));
    return { ok: true, path: save.filePath };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  } finally {
    if (!pdfWin.isDestroyed()) pdfWin.destroy();
    fs.unlink(tmp, () => {});
  }
});

// ---------- Book export (multi-document PDF) ----------
// Lazy-require the book-specific exports so this file continues to load even before the
// doc-builder adds namespaceRenderOutput / buildBookDocumentHtml in parallel work.

async function buildBookHtmlFromPaths({ files, opts, cover }) {
  const { render: mdRender, namespaceRenderOutput } = require('../shared/markdown');
  const { buildBookDocumentHtml } = require('../shared/buildDocument');

  const sections = [];
  for (let i = 0; i < (files || []).length; i++) {
    const f = files[i];
    const absPath = f.path;
    let content = '';
    try {
      content = fs.readFileSync(absPath, 'utf8');
    } catch (_) {
      content = '';
    }
    const rendered = mdRender(content, path.dirname(absPath));
    const ns = namespaceRenderOutput(rendered, 'd' + i);
    // title: explicit override > first H1 in this doc's TOC > file basename
    const firstH1 = ns.toc.find((h) => h.level === 1);
    const title = (f.title && f.title.trim()) || (firstH1 && firstH1.text) || path.basename(absPath);
    sections.push({ title, html: ns.html, toc: ns.toc });
  }

  return buildBookDocumentHtml(sections, opts || {}, cover || null);
}

ipcMain.handle('book:buildHtml', async (_e, payload) => {
  const html = await buildBookHtmlFromPaths(payload || {});
  return { html };
});

ipcMain.handle('pdf:exportBook', async (_e, payload) => {
  const { files, opts, cover, defaultName } = payload || {};

  const save = await dialog.showSaveDialog(mainWindow, {
    title: 'Export Book PDF',
    defaultPath: defaultName || 'documentation.pdf',
    filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
  });
  if (save.canceled || !save.filePath) return { ok: false, canceled: true };

  let html;
  try {
    html = await buildBookHtmlFromPaths({ files, opts, cover });
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }

  const tmp = path.join(os.tmpdir(), `markview-book-${crypto.randomBytes(6).toString('hex')}.html`);
  fs.writeFileSync(tmp, html, 'utf8');

  // javascript:true lets executeJavaScript collect heading positions for the PDF bookmarks tree.
  const pdfWin = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true },
  });

  try {
    await withTimeout(pdfWin.loadFile(tmp), 20000, 'Loading book document');
    await new Promise((r) => setTimeout(r, 200)); // let layout/fonts settle

    // Collect heading positions for the PDF outline (same snippet as pdf:export).
    let headings = [];
    try {
      headings = await pdfWin.webContents.executeJavaScript(
        "Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).map(function(h){var r=h.getBoundingClientRect();return {tag:h.tagName.toLowerCase(), id:h.id||'', text:(h.innerText||h.textContent||'').trim(), top:r.top + (window.scrollY||document.documentElement.scrollTop||0)};}).filter(function(h){return h.text;})"
      );
    } catch (_headErr) {
      headings = []; // collection failed; outline will be skipped
    }

    const footer = opts && opts.showPageNumbers
      ? '<div style="font-size:9px;width:100%;text-align:center;color:#888;padding:0 10mm;"><span class="pageNumber"></span> / <span class="totalPages"></span></div>'
      : '<span></span>';

    const data = await withTimeout(
      pdfWin.webContents.printToPDF({
        printBackground: true,
        preferCSSPageSize: true,
        displayHeaderFooter: !!(opts && opts.showPageNumbers),
        headerTemplate: '<span></span>',
        footerTemplate: footer,
      }),
      30000,
      'Generating book PDF'
    );

    // Inject PDF outline (bookmarks) from the collected headings.
    let pdfBytes = data;
    try {
      const items = computeOutlineItems(headings, opts || {});
      pdfBytes = items.length ? await injectOutline(data, items) : data;
    } catch (_outlineErr) {
      pdfBytes = data; // outline step failed; write plain PDF
    }

    fs.writeFileSync(save.filePath, Buffer.from(pdfBytes));
    return { ok: true, path: save.filePath };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  } finally {
    if (!pdfWin.isDestroyed()) pdfWin.destroy();
    fs.unlink(tmp, () => {});
  }
});

// ---------- AI: overview generation IPC ----------
// Reads project source files and either renders a quick structural overview (mode='quick')
// or calls the AI to write a prose overview (mode='ai'). overview.js is lazy-required so
// the handler degrades gracefully if the module is not yet present.
ipcMain.handle('overview:generate', async (_e, payload) => {
  try {
    const { root, tree, mode, provider, model } = payload || {};
    const { collectOverviewSources, buildOverviewMarkdown, buildOverviewPrompt } =
      require('../shared/overview');

    const sources = collectOverviewSources(tree || []);

    // Read each source file; skip files >500 KB or unreadable.
    const sourcesWithContent = [];
    for (const s of sources) {
      try {
        const stat = fs.statSync(s.path);
        if (stat.size > 500 * 1024) continue;
        const content = fs.readFileSync(s.path, 'utf8');
        sourcesWithContent.push(Object.assign({}, s, { content }));
      } catch (_) {
        // unreadable or missing — skip silently
      }
    }

    if (mode === 'ai') {
      const files = sourcesWithContent.map((s) => ({
        relPath: s.relPath,
        content: s.content.length > 8000 ? s.content.slice(0, 8000) : s.content,
      }));
      const prompt = buildOverviewPrompt({ projectName: path.basename(root), files });
      const result = await callAiInternal({
        provider,
        model,
        system: 'You are a senior technical writer.',
        prompt,
      });
      if (!result.ok) return { ok: false, error: result.error };
      return { ok: true, markdown: result.text };
    }

    // mode === 'quick' (default)
    const { render: mdRender } = require('../shared/markdown');
    const files = sourcesWithContent.map((s) => {
      let headings = [];
      try {
        const rendered = mdRender(s.content, path.dirname(s.path));
        headings = (rendered.toc || []).map((h) => ({ level: h.level, text: h.text }));
      } catch (_) {
        headings = [];
      }
      return { relPath: s.relPath, headings };
    });
    const markdown = buildOverviewMarkdown({
      projectName: path.basename(root),
      date: new Date().toISOString().slice(0, 10),
      files,
    });
    return { ok: true, markdown };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

ipcMain.handle('shell:showItem', async (_e, p) => {
  if (p && typeof p === 'string') shell.showItemInFolder(p);
});

ipcMain.handle('search:content', async (_e, { query, paths, searchId }) => {
  // Bump generation so any still-running older call can detect it was superseded.
  const gen = ++_contentSearchGen;
  const q = String(query || '');
  // Require at least 2 chars to avoid enormous result sets on single-character queries.
  if (q.length < 2) return { searchId, results: [] };
  const ql = q.toLowerCase();

  const results = [];
  let totalMatchRows = 0;

  for (const filePath of (paths || [])) {
    // Cooperative cancellation: a newer search has started, discard our work.
    if (gen !== _contentSearchGen) return { searchId, results: [] };

    // Skip files larger than 500 KB (mirrors the overview handler limit).
    try {
      const stat = fs.statSync(filePath);
      if (stat.size > 500 * 1024) continue;
    } catch {
      continue; // stat failed (deleted, permission denied) — skip silently
    }

    let content;
    try {
      content = fs.readFileSync(filePath, 'utf8');
    } catch {
      continue; // unreadable / deleted file — skip silently
    }

    const lines = content.split(/\r?\n/);
    const fileMatches = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      // Only the FIRST occurrence per line (indexOf returns first match).
      const idx = line.toLowerCase().indexOf(ql);
      if (idx < 0) continue;

      let text, matchStart, matchEnd;
      if (idx < 200) {
        // Match is within the first 200 chars: show from the start, clamp offsets.
        text = line.length > 200 ? line.slice(0, 200) : line;
        matchStart = Math.min(idx, 200);
        matchEnd = Math.min(idx + q.length, 200);
      } else {
        // Match is beyond the first 200 chars: center a 200-char window on the match.
        const sliceStart = Math.max(0, idx - 80);
        text = line.slice(sliceStart, sliceStart + 200);
        matchStart = idx - sliceStart;
        matchEnd = Math.min(matchStart + q.length, text.length);
      }
      fileMatches.push({ lineNum: i + 1, text, matchStart, matchEnd });
    }

    if (fileMatches.length > 0) {
      results.push({ path: filePath, matches: fileMatches });
      totalMatchRows += fileMatches.length;
      // Hard cap: stop scanning additional files once 200 match rows are collected.
      if (totalMatchRows >= 200) break;
    }
  }

  // Surface the most-relevant files (highest match density) first.
  results.sort((a, b) => b.matches.length - a.matches.length);

  return { searchId, results };
});

// ---------- AI: key management IPC ----------

// Helper: check whether a key-store entry (old or new shape) has a stored token.
// Old shape: { val:<b64>, enc:<bool> }
// New shape: { token:<b64>, enc:<bool>, url?:<str>, model?:<str> }
function _entryHasToken(entry) {
  return !!(entry && (entry.token || entry.val));
}

ipcMain.handle('ai:saveKey', (_e, { provider, key }) => {
  if (!provider || typeof provider !== 'string') throw new Error('Invalid provider');
  if (!key || typeof key !== 'string') throw new Error('Invalid key');
  const store = _loadKeysStore();
  const { val, enc } = _encryptAndEncode(key);
  const existing = store[provider] || {};
  // Migrate from old {val,enc} shape to new {token,enc,url?,model?} shape;
  // preserve url/model fields when present so re-saving the key doesn't discard them.
  const entry = { token: val, enc };
  if (typeof existing.url === 'string') entry.url = existing.url;
  if (typeof existing.model === 'string') entry.model = existing.model;
  store[provider] = entry;
  _saveKeysStore(store);
  // encrypted reflects whether safeStorage real encryption was used (false = plain base64 only).
  return { ok: true, encrypted: enc };
});

ipcMain.handle('ai:hasKey', (_e, { provider }) => {
  if (!provider || typeof provider !== 'string') return { has: false };
  const store = _loadKeysStore();
  return { has: _entryHasToken(store[provider]) };
});

ipcMain.handle('ai:listKeys', () => {
  const store = _loadKeysStore();
  return {
    providers: {
      anthropic: _entryHasToken(store.anthropic),
      openai: _entryHasToken(store.openai),
      gemini: _entryHasToken(store.gemini),
    },
  };
});

ipcMain.handle('ai:deleteKey', (_e, { provider }) => {
  if (!provider || typeof provider !== 'string') throw new Error('Invalid provider');
  const store = _loadKeysStore();
  delete store[provider];
  _saveKeysStore(store);
  return { ok: true };
});

// ai:saveConfig — stores url + model as plaintext alongside an (optionally updated) token.
// token: if a non-empty string is given it is encrypted and stored; if omitted/empty the
//        existing token is kept.  url/model: stored when a string is provided ('' clears).
ipcMain.handle('ai:saveConfig', (_e, { provider, token, url, model }) => {
  if (!provider || typeof provider !== 'string') throw new Error('Invalid provider');
  const store = _loadKeysStore();
  const existing = store[provider] || {};
  // Migration: old shape uses 'val', new shape uses 'token'.
  const existingTokenB64 = existing.token || existing.val || null;
  const existingEnc = typeof existing.enc === 'boolean' ? existing.enc : false;

  let storedTokenB64 = existingTokenB64;
  let storedEnc = existingEnc;
  let encrypted = existingEnc;

  if (token && typeof token === 'string' && token.trim()) {
    const { val, enc } = _encryptAndEncode(token.trim());
    storedTokenB64 = val;
    storedEnc = enc;
    encrypted = enc;
  }

  const entry = { enc: storedEnc };
  if (storedTokenB64) entry.token = storedTokenB64;
  // url and model: use provided string (even '' to clear); otherwise keep existing value.
  entry.url   = (typeof url   === 'string') ? url   : (typeof existing.url   === 'string' ? existing.url   : '');
  entry.model = (typeof model === 'string') ? model : (typeof existing.model === 'string' ? existing.model : '');

  store[provider] = entry;
  _saveKeysStore(store);
  return { ok: true, encrypted };
});

// ai:getConfig — returns non-secret config for the given provider (NEVER returns the token).
ipcMain.handle('ai:getConfig', (_e, { provider }) => {
  if (!provider || typeof provider !== 'string') return { hasToken: false, url: '', model: '' };
  const store = _loadKeysStore();
  const entry = store[provider] || {};
  return {
    hasToken: _entryHasToken(entry),
    url:   typeof entry.url   === 'string' ? entry.url   : '',
    model: typeof entry.model === 'string' ? entry.model : '',
  };
});

// ---------- AI: internal call helper ----------
// Shared by ai:callApi and overview:generate so both use the same key-loading,
// request-building, and response-parsing path. Keys are decrypted here and never
// returned to any renderer or IPC caller.
// Set of known provider ids (derived once from PROVIDERS so it stays in sync automatically).
const _KNOWN_PROVIDER_IDS = new Set(PROVIDERS.map((p) => p.id));
// Allowed model name chars: letters, digits, dot, underscore, hyphen.
const _RE_SAFE_MODEL = /^[A-Za-z0-9._-]+$/;

async function callAiInternal({ provider, model, system, prompt, maxTokens }) {
  // Validate provider first; model resolution (and validation) happens below because
  // anthropic allows the caller to send an empty model that falls back to stored config.
  if (!provider || !_KNOWN_PROVIDER_IDS.has(provider)) {
    return { ok: false, error: 'Invalid model/provider' };
  }

  const store = _loadKeysStore();
  const entry = store[provider];

  // Resolve model: the renderer omits the model select for Claude and sends model:'',
  // so for anthropic we fall through to the stored model then the provider default.
  let resolvedModel = (model && typeof model === 'string') ? model.trim() : '';
  if (!resolvedModel && provider === 'anthropic') {
    const storedModel = (entry && typeof entry.model === 'string') ? entry.model.trim() : '';
    const provDefault = (PROVIDERS.find((p) => p.id === 'anthropic') || {}).defaultModel || 'claude-sonnet-4-6';
    resolvedModel = storedModel || provDefault;
  }

  if (!resolvedModel || !_RE_SAFE_MODEL.test(resolvedModel)) {
    return { ok: false, error: 'Invalid model/provider' };
  }

  // Migration: old store shape uses 'val', new shape uses 'token'.
  const tokenB64 = entry && (entry.token || entry.val);
  if (!tokenB64) {
    return { ok: false, error: 'No API key set for ' + provider };
  }

  let key;
  try {
    key = _decodeAndDecrypt(tokenB64, entry.enc);
  } catch (decErr) {
    // Log the real error main-side only; never send raw decryption details to the renderer.
    console.error('[MarkView] Key decryption error:', decErr);
    return { ok: false, error: 'Failed to decrypt API key (keychain error; check OS keychain access)' };
  }

  // For anthropic: read the stored gateway URL, validate it (when set), and pass it into
  // buildAiRequest so the request goes to the configured endpoint rather than api.anthropic.com.
  // The renderer never supplies the URL per-call; it is always read from the main-side store.
  const callOpts = { system, prompt, maxTokens };
  if (provider === 'anthropic') {
    const storedUrl = (entry && typeof entry.url === 'string') ? entry.url.trim() : '';
    if (storedUrl) {
      try {
        const parsed = new URL(storedUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          return { ok: false, error: 'Invalid Claude API URL (must be http/https)' };
        }
      } catch (_urlErr) {
        return { ok: false, error: 'Invalid Claude API URL (must be http/https)' };
      }
      callOpts.url = storedUrl;
    }
  }

  let reqSpec;
  try {
    reqSpec = buildAiRequest(provider, resolvedModel, callOpts, key);
  } catch (buildErr) {
    return { ok: false, error: String(buildErr.message || buildErr) };
  }

  try {
    // 60-second hard timeout — reuses the existing withTimeout helper so a stalled
    // net.request can't block the IPC channel forever.
    const result = await withTimeout(netRequestJson(reqSpec), 60000, 'AI API call');
    if (result.status < 200 || result.status >= 300) {
      return { ok: false, error: 'API returned status ' + result.status, status: result.status };
    }
    const text = parseAiResponse(provider, result.json);
    return { ok: true, text };
  } catch (callErr) {
    return { ok: false, error: String(callErr.message || callErr) };
  }
}

// ---------- AI: API call IPC ----------

ipcMain.handle('ai:callApi', async (_e, { provider, model, system, prompt, maxTokens }) => {
  // Delegate to the internal helper; behaviour is identical to the previous inline
  // implementation so existing tests (aipack-ui) continue to pass unchanged.
  return callAiInternal({ provider, model, system, prompt, maxTokens });
});

// ---------- AI: context pack assembly IPC ----------

ipcMain.handle('ai:buildPack', async (_e, { files, instructions, includeManifest }) => {
  // Read each requested file; skip (don't abort) on any unreadable/deleted file.
  const fileReads = [];
  for (const f of (files || [])) {
    const absPath = f.path;
    if (!absPath || typeof absPath !== 'string') continue;
    let content;
    try {
      content = fs.readFileSync(absPath, 'utf8');
    } catch {
      continue; // unreadable or deleted — skip silently
    }
    const name = path.basename(absPath);
    const tokens = estimateTokens(content);
    fileReads.push({ path: absPath, name, content, tokens });
  }

  // Delegate assembly to the pure function in aiProviders.js so it can be tested standalone.
  const pack = buildContextPackMarkdown({
    files: fileReads.map((f) => ({ name: f.name, content: f.content, tokens: f.tokens })),
    instructions,
    includeManifest,
  });

  return {
    markdown: pack.markdown,
    totalTokens: pack.totalTokens,
    // Re-attach the absolute path that buildContextPackMarkdown doesn't know about.
    files: fileReads.map((f) => ({ path: f.path, name: f.name, tokens: f.tokens })),
  };
});

// ---------- Menu ----------

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const send = (channel) => () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel);
  };
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Add Project…', accelerator: 'CmdOrCtrl+O', click: send('menu:openFolder') },
        { label: 'Find File…', accelerator: 'CmdOrCtrl+F', click: send('menu:search') },
        { label: 'Export to PDF…', accelerator: 'CmdOrCtrl+E', click: send('menu:export') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- Lifecycle ----------

app.whenReady().then(() => {
  buildMenu();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  closeAllWatch();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', closeAllWatch);
