'use strict';

// Renders a project with nested folders and screenshots the window so the new sidebar
// icons (project = amber box, subfolders = blue, files = steel doc, active = white) can be
// eyeballed. Run with: node_modules/.bin/electron test/icon-shot.js
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildTree } = require('../src/shared/fileTree');

// Isolate localStorage so test runs don't contaminate each other.
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'mv-ud-')));

const PROJ = fs.mkdtempSync(path.join(os.tmpdir(), 'mvicons-'));
const mk = (p, c) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c || '# x'); };
mk(path.join(PROJ, 'README.md'));
mk(path.join(PROJ, 'docs', 'architecture', 'argon2.md'));
mk(path.join(PROJ, 'docs', 'architecture', 'docker.md'));
mk(path.join(PROJ, 'docs', 'releases', 'CHANGELOG.md'));
mk(path.join(PROJ, 'api-spec.md'));

ipcMain.handle('fs:readTree', async (_e, root) => ({ root, name: 'jobs', tree: await buildTree(root, 0) }));
ipcMain.handle('fs:readFile', async (_e, fp) => ({ content: fs.readFileSync(fp, 'utf8'), baseDir: path.dirname(fp), name: path.basename(fp) }));
ipcMain.handle('project:close', async () => {});

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 360,
    height: 760,
    show: false,
    webPreferences: { preload: path.join(__dirname, '..', 'src', 'preload', 'preload.js'), contextIsolation: true, sandbox: false },
  });
  const indexHtml = path.join(__dirname, '..', 'src', 'renderer', 'index.html');
  await win.loadFile(indexHtml);
  await win.webContents.executeJavaScript(`localStorage.setItem('markview.projects', ${JSON.stringify(JSON.stringify([PROJ]))}); true`);
  await win.loadFile(indexHtml);
  await new Promise((r) => setTimeout(r, 700));
  // open a file to show the active (white-icon) state
  await win.webContents.executeJavaScript(`
    const r = [...document.querySelectorAll('.node-row[data-type="file"]')].find(e=>e.dataset.path.endsWith('argon2.md'));
    if (r) r.dispatchEvent(new MouseEvent('mousedown',{button:0,bubbles:true})); true`);
  await new Promise((r) => setTimeout(r, 300));

  const img = await win.webContents.capturePage();
  const out = path.join(os.tmpdir(), 'mv-icons.png');
  fs.writeFileSync(out, img.toPNG());
  console.log('shot:', out);
  fs.rmSync(PROJ, { recursive: true, force: true });
  win.destroy();
  app.exit(0);
}).catch((e) => { console.error(e); app.exit(3); });
