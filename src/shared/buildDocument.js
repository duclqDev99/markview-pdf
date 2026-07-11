'use strict';

// Builds a complete, standalone HTML document from rendered markdown + styling options.
// The exact same output is used for the preview iframe (preload) and the offscreen PDF
// export (main) — this shared builder is what makes the export WYSIWYG.

const fs = require('fs');
const path = require('path');
const { FONTS, MONO_STACK, MARGINS, PAPERS, DEFAULTS } = require('./options');

const ROOT = path.resolve(__dirname, '..', '..');
const NM = path.join(ROOT, 'node_modules');

function readFileSafe(p) {
  try {
    return fs.readFileSync(p, 'utf8');
  } catch (_) {
    console.warn('[buildDocument] missing asset:', p);
    return '';
  }
}

// Prefix every selector in a (flat, no @-rule) stylesheet with `scope`. Used to confine a
// highlight.js theme to one data-theme without rewriting the upstream file by hand.
function scopeCss(css, scope) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\})([^{}]+)\{/g, (m, close, selectors) => {
      const scoped = selectors
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => `${scope} ${s}`)
        .join(', ');
      return `${close}\n${scoped} {`;
    });
}

let CACHE = null;
function loadAssets() {
  if (CACHE) return CACHE;
  const githubBase = readFileSafe(path.join(NM, 'github-markdown-css', 'github-markdown-light.css'));
  const hljsLight = readFileSafe(path.join(NM, 'highlight.js', 'styles', 'github.css'));
  const hljsDarkRaw = readFileSafe(path.join(NM, 'highlight.js', 'styles', 'github-dark.css'));
  const hljsDark = hljsDarkRaw ? scopeCss(hljsDarkRaw, "body[data-theme='dark']") : '';
  const docTheme = readFileSafe(path.join(__dirname, 'doc-theme.css'));
  const docPrint = readFileSafe(path.join(__dirname, 'doc-print.css'));
  CACHE = { githubBase, hljsLight, hljsDark, docTheme, docPrint };
  return CACHE;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normalizeOptions(opts) {
  const o = Object.assign({}, DEFAULTS, opts || {});
  o.fontSize = Math.min(28, Math.max(9, Number(o.fontSize) || DEFAULTS.fontSize));
  o.lineHeight = Math.min(3, Math.max(1, Number(o.lineHeight) || DEFAULTS.lineHeight));
  if (!PAPERS[o.paper]) o.paper = DEFAULTS.paper;
  if (!(o.margin in MARGINS)) o.margin = DEFAULTS.margin;
  return o;
}

function buildToc(toc) {
  if (!toc || !toc.length) return '';
  const items = toc
    .filter((h) => h.id && h.level <= 4)
    .map((h) => {
      const indent = (h.level - 1) * 16;
      return `<li style="padding-left:${indent}px"><a href="#${h.id}">${escapeHtml(h.text)}</a></li>`;
    })
    .join('\n');
  return `<nav class="doc-toc"><h2>Table of Contents</h2><ul>${items}</ul></nav>`;
}

function buildCover(title) {
  let dateStr = '';
  try {
    dateStr = new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  } catch (_) {
    dateStr = '';
  }
  return `<section class="cover"><h1>${escapeHtml(title || 'Untitled')}</h1><div class="cover-meta">${escapeHtml(
    dateStr
  )}</div></section>`;
}

// Private: build the shared CSS + page-size declarations used by all document types.
// Returns a dynamicCss string and a paper object.
function computeLayout(o) {
  const paper = PAPERS[o.paper];
  const marginMm = MARGINS[o.margin];
  let marginBottom = marginMm;
  if (o.showPageNumbers && marginBottom < 14) marginBottom = 14; // room for the page-number footer
  const fontStack = (FONTS.find((f) => f.id === o.font) || FONTS[0]).stack;
  const dynamicCss = `
    :root { color-scheme: ${o.theme === 'dark' ? 'dark' : 'light'}; }
    .markdown-body { font-family: ${fontStack}; font-size: ${o.fontSize}px; line-height: ${o.lineHeight}; }
    .markdown-body code, .markdown-body pre, .markdown-body tt, .markdown-body kbd { font-family: ${MONO_STACK}; }
    @page { size: ${paper.css}; margin: ${marginMm}mm ${marginMm}mm ${marginBottom}mm ${marginMm}mm; }
    @media screen {
      .page { width: ${paper.width}; min-height: ${paper.height}; padding: ${marginMm}mm; }
    }
  `;
  return { dynamicCss, paper };
}

// Private: assemble a complete standalone HTML document. innerHtml is placed inside
// <div class="page">. All CSS/CSP/theme machinery is shared across document types.
// NOTE: The document CSP must NEVER include a script-src that would allow page
// scripts. The offscreen PDF window runs javascript:true ONLY to let our
// executeJavaScript collect heading positions; page-embedded scripts stay blocked
// by default-src 'none'.
function buildHtmlPage(o, assets, innerHtml) {
  const { dynamicCss } = computeLayout(o);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: file: https: http: blob:; font-src data: file:;">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>${assets.githubBase}</style>
<style>${assets.hljsLight}</style>
<style>${assets.hljsDark}</style>
<style>${assets.docTheme}</style>
<style>${assets.docPrint}</style>
<style>${dynamicCss}</style>
</head>
<body class="doc-body" data-theme="${escapeHtml(o.theme)}">
  <div class="page">
    ${innerHtml}
  </div>
</body>
</html>`;
}

// contentHtml: rendered markdown body HTML. opts: styling options (see options.js).
// meta: { title, toc } used for the optional cover page and table of contents.
function buildDocumentHtml(contentHtml, opts, meta) {
  const o = normalizeOptions(opts);
  const m = meta || {};
  const assets = loadAssets();

  const cover = o.showCover ? buildCover(m.title) : '';
  const toc = o.showToc ? buildToc(m.toc) : '';

  return buildHtmlPage(o, assets, `${cover}
    ${toc}
    <article class="markdown-body">
${contentHtml}
    </article>`);
}

// ---------------------------------------------------------------------------
// Book export helpers
// ---------------------------------------------------------------------------

// Build a rich cover page from coverMeta = { title, subtitle?, version?, author?, date?, logo? }
// where logo is a data: URL string or null.
function buildBookCover(coverMeta) {
  if (!coverMeta || !coverMeta.title) return '';
  const cm = coverMeta;
  let html = '<section class="cover book-cover">';
  if (cm.logo) {
    html += `<div class="cover-logo"><img src="${cm.logo}" alt="logo"></div>`;
  }
  html += `<h1>${escapeHtml(cm.title)}</h1>`;
  if (cm.subtitle) {
    html += `<div class="cover-subtitle">${escapeHtml(cm.subtitle)}</div>`;
  }
  const metaParts = [];
  if (cm.version) metaParts.push(`v${escapeHtml(cm.version)}`);
  if (cm.author) metaParts.push(escapeHtml(cm.author));
  let dateStr = cm.date ? escapeHtml(cm.date) : '';
  if (!dateStr) {
    try {
      dateStr = new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
    } catch (_) {
      dateStr = '';
    }
  }
  if (dateStr) metaParts.push(dateStr);
  if (metaParts.length) {
    html += `<div class="cover-meta">${metaParts.join(' · ')}</div>`;
  }
  html += '</section>';
  return html;
}

// Build a combined table-of-contents for all sections.
// sections = [{ title, html, toc:[{level,text,id}] }]  (toc already namespaced)
// Section titles link to injected #book-section-<index> anchors; within-section
// headings are indented under their section title.
function buildBookToc(sections) {
  if (!sections || !sections.length) return '';
  const items = [];
  sections.forEach((sec, i) => {
    const secTitle = escapeHtml(sec.title || '');
    items.push(
      `<li style="padding-left:0px"><a href="#book-section-${i}"><strong>${secTitle}</strong></a></li>`
    );
    (sec.toc || [])
      .filter((h) => h.id && h.level <= 4)
      .forEach((h) => {
        const indent = h.level * 16; // level 1 -> 16px, level 2 -> 32px, …
        items.push(
          `<li style="padding-left:${indent}px"><a href="#${h.id}">${escapeHtml(h.text)}</a></li>`
        );
      });
  });
  if (!items.length) return '';
  return `<nav class="doc-toc"><h2>Table of Contents</h2><ul>${items.join('\n')}</ul></nav>`;
}

// Build a complete HTML document combining multiple pre-namespaced sections.
//
// sections   = [{ title:string, html:string, toc:[{level,text,id}] }]
//              html + toc MUST already be namespaced via namespaceRenderOutput.
// opts       = the standard options object (theme, font, fontSize, …, showToc, showCover, showPageNumbers).
// coverMeta  = { title, subtitle?, version?, author?, date?, logo? } | null
//              Cover is rendered when opts.showCover is truthy OR coverMeta.title is non-empty.
//
// Output structure:
//   [cover page]  optional
//   [combined TOC page]  optional
//   section-0 title h1 + content
//   <div class="book-doc-break"></div>   ← forced page break between sections
//   section-1 title h1 + content
//   …
function buildBookDocumentHtml(sections, opts, coverMeta) {
  const o = normalizeOptions(opts);
  const assets = loadAssets();

  const showCover = o.showCover || (coverMeta && coverMeta.title);
  const cover = showCover ? buildBookCover(coverMeta) : '';
  const toc = o.showToc ? buildBookToc(sections) : '';

  const sectionParts = (sections || []).map((sec, i) => {
    const titleHtml = `<h1 id="book-section-${i}" class="book-section-title">${escapeHtml(sec.title || '')}</h1>`;
    return `${titleHtml}\n<article class="markdown-body">\n${sec.html || ''}\n</article>`;
  });

  const bodyContent = sectionParts.join('\n<div class="book-doc-break"></div>\n');

  return buildHtmlPage(o, assets, `${cover}
    ${toc}
    ${bodyContent}`);
}

module.exports = { buildDocumentHtml, buildBookDocumentHtml, normalizeOptions };
