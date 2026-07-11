'use strict';
// Visual check of the new AI Pack modal, Book Export modal, and the toolbar/overview button.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildTree } = require('../src/shared/fileTree');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'mv-ud-')));
const PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'mvp345-'));
const mk = (p, c) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); };
mk(path.join(PROJ, 'README.md'), '# JobHub\n\n## Overview\n\nA hiring platform.\n\n## Setup\n\nnpm i\n');
mk(path.join(PROJ, 'overview.md'), '# Project Overview\n\n## Goals\n\ng\n\n## Architecture\n\n### Frontend\n\nf\n\n## Database\n\nd\n');
mk(path.join(PROJ, 'docs', 'architecture.md'), '# Architecture\n\n## System\n\nrabbitmq broker and workers.\n');

ipcMain.handle('fs:readTree', async (_e, root) => ({ root, name: 'JobHub', tree: await buildTree(root, 0) }));
ipcMain.handle('fs:readFile', async (_e, fp) => ({ content: fs.readFileSync(fp, 'utf8'), baseDir: path.dirname(fp), name: path.basename(fp) }));
ipcMain.handle('project:close', async () => {});
// minimal AI mocks so the modal populates without real keys/network
ipcMain.handle('ai:listKeys', async () => ({ providers: { anthropic: false, openai: false, gemini: false } }));
ipcMain.handle('ai:buildPack', async (_e, { files }) => ({ markdown: '# Context Pack', totalTokens: 4200, files: (files || []).map((f) => ({ path: f.path, name: path.basename(f.path), tokens: 1400 })) }));
ipcMain.handle('ai:hasKey', async () => ({ has: false }));

const shoot = async (win, name) => {
  const img = await win.webContents.capturePage();
  const out = path.join(os.tmpdir(), name);
  fs.writeFileSync(out, img.toPNG());
  console.log('shot:', out);
};

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1400, height: 860, show: false,
    webPreferences: { preload: path.join(__dirname, '..', 'src', 'preload', 'preload.js'), contextIsolation: true, sandbox: false } });
  const indexHtml = path.join(__dirname, '..', 'src', 'renderer', 'index.html');
  await win.loadFile(indexHtml);
  await win.webContents.executeJavaScript(`localStorage.setItem('markview.projects', ${JSON.stringify(JSON.stringify([PROJ]))}); true`);
  await win.loadFile(indexHtml);
  await new Promise((r) => setTimeout(r, 800));
  await win.webContents.executeJavaScript(`
    const r=[...document.querySelectorAll('.node-row[data-type="file"]')].find(e=>e.dataset.path.endsWith('overview.md'));
    if(r) r.dispatchEvent(new MouseEvent('mousedown',{button:0,bubbles:true})); true`);
  await new Promise((r) => setTimeout(r, 500));
  await shoot(win, 'mv-toolbar.png');

  // AI Pack modal: open, add current file
  await win.webContents.executeJavaScript(`
    document.getElementById('aiBtn').click();
    setTimeout(()=>{ const a=document.getElementById('aiAddFile'); if(a) a.click(); }, 120); true`);
  await new Promise((r) => setTimeout(r, 500));
  await shoot(win, 'mv-aimodal.png');
  await win.webContents.executeJavaScript(`const m=document.getElementById('aiModal'); if(m&&m.open) m.close(); true`);
  await new Promise((r) => setTimeout(r, 200));

  // Book modal
  await win.webContents.executeJavaScript(`document.getElementById('bookBtn').click(); true`);
  await new Promise((r) => setTimeout(r, 500));
  await shoot(win, 'mv-bookmodal.png');

  fs.rmSync(PROJ, { recursive: true, force: true });
  win.destroy();
  app.exit(0);
}).catch((e) => { console.error(e); app.exit(3); });
