'use strict';

// Headless smoke test of the real renderer + preload wiring: loads index.html in an
// offscreen window with the production preload, then checks the api bridge is present,
// the option selects populated (proves init() ran without throwing), and that
// render()/buildPreview() work from the renderer context. Captures console errors.
// Run with: node_modules/.bin/electron test/boot-test.js

const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Isolate localStorage so test runs don't contaminate each other.
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'mv-ud-')));

const errors = [];

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'src', 'preload', 'preload.js'),
      contextIsolation: true,
      sandbox: false,
      nodeIntegration: false,
    },
  });

  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) errors.push('console: ' + message); // 2=warning,3=error
  });
  win.webContents.on('preload-error', (_e, p, err) => errors.push('preload-error: ' + err.message));
  win.webContents.on('render-process-gone', (_e, d) => errors.push('render-gone: ' + JSON.stringify(d)));

  await win.loadFile(path.join(__dirname, '..', 'src', 'renderer', 'index.html'));
  await new Promise((r) => setTimeout(r, 300));

  const summary = await win.webContents.executeJavaScript(`(() => {
    const out = {};
    try {
      out.hasApi = typeof window.api === 'object';
      out.themeOptions = document.getElementById('theme').options.length;
      out.fontOptions = document.getElementById('font').options.length;
      out.paperOptions = document.getElementById('paper').options.length;
      out.marginOptions = document.getElementById('margin').options.length;
      const r = window.api.render('# Hello\\n\\n- a\\n- b\\n\\n\\\`\\\`\\\`js\\nlet x=1;\\n\\\`\\\`\\\`', null);
      out.renderHtmlOk = typeof r.html === 'string' && r.html.includes('<h1');
      out.renderTocOk = Array.isArray(r.toc) && r.toc.length === 1;
      const doc = window.api.buildPreview(r.html, { theme:'ocean', paper:'A4', margin:'normal' }, { title:'t', toc:r.toc });
      out.previewOk = typeof doc === 'string' && doc.includes('data-theme="ocean"') && doc.length > 10000;
      out.exportBtnDisabled = document.getElementById('exportBtn').disabled;
    } catch (e) {
      out.error = String(e && e.stack || e);
    }
    return out;
  })()`);

  console.log('BOOT SUMMARY:', JSON.stringify(summary, null, 2));
  console.log('CONSOLE ERRORS/WARNINGS:', errors.length ? JSON.stringify(errors, null, 2) : 'none');

  const ok =
    summary.hasApi &&
    summary.themeOptions === 5 &&
    summary.fontOptions >= 5 &&
    summary.paperOptions === 2 &&
    summary.marginOptions === 4 &&
    summary.renderHtmlOk &&
    summary.renderTocOk &&
    summary.previewOk &&
    summary.exportBtnDisabled === true &&
    !summary.error;

  win.destroy();
  app.exit(ok ? 0 : 1);
}).catch((e) => {
  console.error('boot-test fatal:', e);
  app.exit(3);
});
