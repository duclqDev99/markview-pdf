'use strict';

// Render a content-only PDF (no cover/TOC) so page 1 shows the actual markdown rendering
// for visual inspection. Run with: node_modules/.bin/electron test/content-test.js
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { render } = require('../src/shared/markdown');
const { buildDocumentHtml } = require('../src/shared/buildDocument');

async function run() {
  const srcName = process.argv[2] || 'welcome.md';
  const theme = process.argv[3] || 'light';
  const src = fs.readFileSync(path.join(__dirname, '..', 'samples', srcName), 'utf8');
  const { html, toc } = render(src, path.join(__dirname, '..', 'samples'));
  const opts = { theme, font: 'system', fontSize: 15, lineHeight: 1.6, paper: 'A4', margin: 'normal' };
  const doc = buildDocumentHtml(html, opts, { title: 'Sample', toc });
  const tmpHtml = path.join(os.tmpdir(), 'markview-content-test.html');
  fs.writeFileSync(tmpHtml, doc, 'utf8');
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
  await win.loadFile(tmpHtml);
  await new Promise((r) => setTimeout(r, 200));
  const data = await win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true });
  const outName = srcName.replace(/\.[^.]+$/, '') + '.' + theme + '.test.pdf';
  fs.writeFileSync(path.join(__dirname, '..', 'samples', outName), data);
  console.log('content pdf bytes:', data.length);
  win.destroy();
  app.exit(0);
}
app.whenReady().then(run).catch((e) => { console.error(e); app.exit(3); });
