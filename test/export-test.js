'use strict';

// Headless end-to-end check of the PDF export path: build the same document the preview
// uses, render it in an offscreen window, printToPDF, and validate the output file.
// Run with: node_modules/.bin/electron test/export-test.js

const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { render } = require('../src/shared/markdown');
const { buildDocumentHtml } = require('../src/shared/buildDocument');

async function run() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'samples', 'welcome.md'), 'utf8');
  const { html, toc } = render(src, path.join(__dirname, '..', 'samples'));
  const opts = {
    theme: 'light',
    font: 'merriweather',
    fontSize: 15,
    lineHeight: 1.6,
    paper: 'A4',
    margin: 'normal',
    showPageNumbers: true,
    showToc: true,
    showCover: true,
  };
  const doc = buildDocumentHtml(html, opts, { title: 'Sample', toc });

  const tmpHtml = path.join(os.tmpdir(), 'markview-test.html');
  fs.writeFileSync(tmpHtml, doc, 'utf8');

  const win = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, javascript: false },
  });
  await win.loadFile(tmpHtml);
  await new Promise((r) => setTimeout(r, 200));

  const data = await win.webContents.printToPDF({
    printBackground: true,
    preferCSSPageSize: true,
    displayHeaderFooter: true,
    headerTemplate: '<span></span>',
    footerTemplate:
      '<div style="font-size:9px;width:100%;text-align:center;color:#888;"><span class="pageNumber"></span> / <span class="totalPages"></span></div>',
  });

  const out = path.join(__dirname, '..', 'samples', 'welcome.export-test.pdf');
  fs.writeFileSync(out, data);

  const header = data.slice(0, 5).toString('latin1');
  const ok = header === '%PDF-' && data.length > 3000;
  console.log('PDF bytes:', data.length, 'header:', header, '->', ok ? 'VALID' : 'INVALID');
  console.log('written:', out);
  win.destroy();
  fs.unlink(tmpHtml, () => {});
  app.exit(ok ? 0 : 2);
}

app.whenReady().then(run).catch((err) => {
  console.error('export-test error:', err);
  app.exit(3);
});
