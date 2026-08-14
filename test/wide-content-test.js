'use strict';

// Regression test for wide content being cut off in the exported PDF.
//
// github-markdown-css turns anything wider than the text column into a horizontal
// scroll region: `pre { overflow: auto }` with `pre > code { white-space: pre }`, and
// `table { display: block; width: max-content; overflow: auto }`. On screen you can
// scroll; on paper you cannot, so Chromium clipped everything past the right edge (and
// painted the scrollbar into the PDF). doc-print.css must make such content fit the
// page instead of scroll.
//
// The document is laid out in screen media on purpose: `.page` is exactly the paper box
// (paper width, @page margins as padding), so its content width equals the width
// printToPDF lays out at — measuring here is measuring the PDF.
//
// Run with: node_modules/.bin/electron test/wide-content-test.js

const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { render } = require('../src/shared/markdown');
const { buildDocumentHtml } = require('../src/shared/buildDocument');

// 1px covers sub-pixel rounding in getClientRects.
const TOLERANCE = 1;

const MD = [
  '# Wide content',
  '',
  '## ASCII diagram in a fenced block',
  '',
  '```',
  'Route (routes/api/V2/*.php)',
  '  → Controller (app/Http/Controllers/V2/…)     ← chỉ validate + gọi service + trả response, KHÔNG business logic',
  '    → Service (app/Services/V2/…)              ← toàn bộ business logic, transaction, orchestration ở đây',
  '      → Repository (app/Repositories/V2/…)     ← toàn bộ truy vấn DB, luôn eager-load để tránh N+1 query',
  '        → Model (app/Models/…)',
  '```',
  '',
  '## Unbreakable token in a fenced block',
  '',
  '```',
  'https://example.com/very/long/path/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa?token=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
  '```',
  '',
  '## Highlighted block with long lines',
  '',
  '```js',
  "const result = await repository.findAllActiveSubscriptionsForAccount(accountId, { includeCancelled: false, eagerLoad: ['plan', 'invoices', 'paymentMethods'] });",
  '```',
  '',
  '## Wide table',
  '',
  '| Column one is long | Column two is long | Column three is long | Column four is long | Column five is long | Column six is long | Column seven is long |',
  '|---|---|---|---|---|---|---|',
  '| value aaaaaaaaaaaa | value bbbbbbbbbbbb | value cccccccccccccc | value dddddddddddd | value eeeeeeeeeeee | value ffffffffffff | value gggggggggggg |',
  '',
  '## Narrow table (must NOT be stretched to full width)',
  '',
  '| A | B |',
  '|---|---|',
  '| 1 | 2 |',
  '',
  '## Long inline token in a paragraph',
  '',
  'Paragraph with `aVeryLongInlineCodeTokenThatCannotBeBrokenAtAnyWordBoundaryWhatsoever` inside.',
  '',
].join('\n');

// Widest rendered extent of an element's own content, measured with a Range so that
// inline content overflowing an `overflow: auto` box is still reported (scrollWidth is
// not reliable for inline `white-space: pre` content in Blink), plus the right edge of
// the element's content box.
const MEASURE = `(function () {
  function contentRight(el) {
    var r = document.createRange();
    r.selectNodeContents(el);
    var rects = Array.prototype.slice.call(r.getClientRects());
    var descendants = Array.prototype.slice.call(el.querySelectorAll('*'));
    descendants.forEach(function (d) {
      rects = rects.concat(Array.prototype.slice.call(d.getClientRects()));
    });
    if (!rects.length) return null;
    return rects.reduce(function (max, rc) { return rc.width ? Math.max(max, rc.right) : max; }, -Infinity);
  }
  function boxRight(el) {
    var cs = getComputedStyle(el);
    return el.getBoundingClientRect().right - parseFloat(cs.paddingRight || 0) - parseFloat(cs.borderRightWidth || 0);
  }
  var page = document.querySelector('.page');
  var pageCs = getComputedStyle(page);
  var pageRight = page.getBoundingClientRect().right - parseFloat(pageCs.paddingRight || 0);
  var out = { pageContentRight: pageRight, blocks: [] };
  document.querySelectorAll('.markdown-body pre, .markdown-body table, .markdown-body p').forEach(function (el) {
    var cs = getComputedStyle(el);
    var cr = contentRight(el);
    out.blocks.push({
      tag: el.tagName.toLowerCase(),
      text: (el.innerText || el.textContent || '').trim().slice(0, 40),
      contentRight: cr,
      boxRight: boxRight(el),
      pageRight: pageRight,
      widthPx: el.getBoundingClientRect().width,
      overflowX: cs.overflowX,
      whiteSpace: cs.whiteSpace,
      scrollOverflow: el.scrollWidth - el.clientWidth
    });
  });
  return JSON.stringify(out);
})()`;

async function run() {
  const failures = [];
  const { html, toc } = render(MD, __dirname);
  const opts = {
    theme: 'light',
    font: 'merriweather',
    fontSize: 15,
    lineHeight: 1.6,
    paper: 'A4',
    margin: 'normal',
    showPageNumbers: false,
    showToc: false,
    showCover: false,
  };
  const doc = buildDocumentHtml(html, opts, { title: 'Wide content', toc });
  const tmpHtml = path.join(os.tmpdir(), 'markview-wide-content-test.html');
  fs.writeFileSync(tmpHtml, doc, 'utf8');

  // Wider than A4 (794px) so the paper box, not the viewport, sets the content width.
  const win = new BrowserWindow({
    show: false,
    width: 1200,
    height: 1200,
    webPreferences: { sandbox: true, contextIsolation: true, javascript: true },
  });
  await win.loadFile(tmpHtml);
  await new Promise((r) => setTimeout(r, 300));

  const measured = JSON.parse(await win.webContents.executeJavaScript(MEASURE));
  const blocks = measured.blocks;

  const pres = blocks.filter((b) => b.tag === 'pre');
  const tables = blocks.filter((b) => b.tag === 'table');
  if (pres.length < 3) failures.push(`expected at least 3 <pre> blocks, measured ${pres.length}`);
  if (tables.length < 2) failures.push(`expected at least 2 <table> blocks, measured ${tables.length}`);

  // 1. Nothing may render past its own content box — that is what gets clipped on paper.
  blocks.forEach((b) => {
    if (b.contentRight === null) return;
    const overflow = b.contentRight - b.boxRight;
    const label = `<${b.tag}> "${b.text}"`;
    console.log(
      `${b.tag.padEnd(5)} overflow=${overflow.toFixed(1).padStart(7)}px  ` +
        `overflow-x=${b.overflowX.padEnd(7)} white-space=${b.whiteSpace.padEnd(9)} ${JSON.stringify(b.text)}`
    );
    if (overflow > TOLERANCE) {
      failures.push(`${label} renders ${overflow.toFixed(1)}px past its content box — clipped in the PDF`);
    }
  });

  // 2. No block may become a horizontal scroll region: on paper there is no scrolling,
  //    and Chromium paints the scrollbar into the PDF.
  blocks.forEach((b) => {
    if (b.scrollOverflow > TOLERANCE) {
      failures.push(
        `<${b.tag}> "${b.text}" is horizontally scrollable (scrollWidth exceeds clientWidth by ` +
          `${b.scrollOverflow}px) — unreachable in the PDF`
      );
    }
  });

  // 3. Nothing may cross the page's content edge (the @page margin box).
  blocks.forEach((b) => {
    if (b.contentRight === null) return;
    const past = b.contentRight - b.pageRight;
    if (past > TOLERANCE) {
      failures.push(`<${b.tag}> "${b.text}" renders ${past.toFixed(1)}px past the page margin`);
    }
  });

  // 4. Fitting wide tables must not stretch narrow ones to the full text column.
  const narrow = tables[tables.length - 1];
  if (narrow && narrow.widthPx > measured.pageContentRight * 0.5) {
    failures.push(
      `narrow table was stretched to ${narrow.widthPx.toFixed(0)}px — it should keep its natural width`
    );
  }

  win.destroy();
  fs.unlink(tmpHtml, () => {});

  if (failures.length) {
    console.error('WIDE CONTENT TEST: FAIL');
    failures.forEach((f) => console.error('  - ' + f));
    app.exit(1);
    return;
  }
  console.log('WIDE CONTENT TEST: PASS');
  app.exit(0);
}

app.whenReady()
  .then(run)
  .catch((err) => {
    console.error('wide-content-test error:', err);
    app.exit(3);
  });
