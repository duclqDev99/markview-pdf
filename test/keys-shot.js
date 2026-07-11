'use strict';
// Visual check of the AI Keys tab — Claude now has URL / Token / Model inputs.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildTree } = require('../src/shared/fileTree');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'mv-ud-')));
const PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'mvkeys-'));
fs.writeFileSync(path.join(PROJ, 'README.md'), '# JobHub\n\nhi\n');

ipcMain.handle('fs:readTree', async (_e, root) => ({ root, name: 'JobHub', tree: await buildTree(root, 0) }));
ipcMain.handle('fs:readFile', async (_e, fp) => ({ content: fs.readFileSync(fp, 'utf8'), baseDir: path.dirname(fp), name: path.basename(fp) }));
ipcMain.handle('project:close', async () => {});
ipcMain.handle('ai:listKeys', async () => ({ providers: { anthropic: true, openai: false, gemini: false } }));
ipcMain.handle('ai:getConfig', async (_e, { provider }) => provider === 'anthropic'
  ? ({ hasToken: true, url: 'https://gateway.mycorp.example/v1/messages', model: 'claude-sonnet-4-6' })
  : ({ hasToken: false, url: '', model: '' }));
ipcMain.handle('ai:hasKey', async () => ({ has: false }));

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1400, height: 860, show: false,
    webPreferences: { preload: path.join(__dirname, '..', 'src', 'preload', 'preload.js'), contextIsolation: true, sandbox: false } });
  const indexHtml = path.join(__dirname, '..', 'src', 'renderer', 'index.html');
  await win.loadFile(indexHtml);
  await win.webContents.executeJavaScript(`localStorage.setItem('markview.projects', ${JSON.stringify(JSON.stringify([PROJ]))}); true`);
  await win.loadFile(indexHtml);
  await new Promise((r) => setTimeout(r, 700));
  await win.webContents.executeJavaScript(`
    document.getElementById('aiBtn').click();
    setTimeout(()=>{ const k=document.getElementById('aiTabKeys'); if(k) k.click(); }, 150); true`);
  await new Promise((r) => setTimeout(r, 600));
  const img = await win.webContents.capturePage();
  const out = path.join(os.tmpdir(), 'mv-keys.png');
  fs.writeFileSync(out, img.toPNG());
  console.log('shot:', out);
  fs.rmSync(PROJ, { recursive: true, force: true });
  win.destroy();
  app.exit(0);
}).catch((e) => { console.error(e); app.exit(3); });
