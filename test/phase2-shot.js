'use strict';
// Visual check: open a long multi-heading doc and screenshot the full window so the new
// Document Navigator panel (outline + reading-progress) and content-search can be eyeballed.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildTree } = require('../src/shared/fileTree');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'mv-ud-')));
const PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'mvp2-'));
const doc = [
  '# Project Overview', 'Intro text.\n', '## Goals', 'g\n', '## Scope', 's\n',
  '## Architecture', 'a\n', '### Frontend', 'f\n', '### Backend', 'b\n',
  '## Database', 'd\n', '## API', 'api\n', '## Roadmap', 'r\n', '## Changelog', 'c\n',
].join('\n');
fs.writeFileSync(path.join(PROJ, 'overview.md'), doc);
fs.writeFileSync(path.join(PROJ, 'architecture.md'), '# Architecture\n\n## System\n\ntext rabbitmq broker.\n');

ipcMain.handle('fs:readTree', async (_e, root) => ({ root, name: 'JobHub', tree: await buildTree(root, 0) }));
ipcMain.handle('fs:readFile', async (_e, fp) => ({ content: fs.readFileSync(fp, 'utf8'), baseDir: path.dirname(fp), name: path.basename(fp) }));
ipcMain.handle('project:close', async () => {});

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1200, height: 820, show: false,
    webPreferences: { preload: path.join(__dirname, '..', 'src', 'preload', 'preload.js'), contextIsolation: true, sandbox: false } });
  const indexHtml = path.join(__dirname, '..', 'src', 'renderer', 'index.html');
  await win.loadFile(indexHtml);
  await win.webContents.executeJavaScript(`localStorage.setItem('markview.projects', ${JSON.stringify(JSON.stringify([PROJ]))}); true`);
  await win.loadFile(indexHtml);
  await new Promise((r) => setTimeout(r, 700));
  await win.webContents.executeJavaScript(`
    const r = [...document.querySelectorAll('.node-row[data-type="file"]')].find(e=>e.dataset.path.endsWith('overview.md'));
    if (r) r.dispatchEvent(new MouseEvent('mousedown',{button:0,bubbles:true})); true`);
  await new Promise((r) => setTimeout(r, 600));
  const img = await win.webContents.capturePage();
  const out = path.join(os.tmpdir(), 'mv-phase2.png');
  fs.writeFileSync(out, img.toPNG());
  console.log('shot:', out);
  fs.rmSync(PROJ, { recursive: true, force: true });
  win.destroy();
  app.exit(0);
}).catch((e) => { console.error(e); app.exit(3); });
