'use strict';

// Markdown rendering pipeline shared by the preview (preload) and PDF export (main).
// Runs in a Node context, so it can `require` markdown-it/highlight.js and read local
// image files from disk. The SAME rendered HTML feeds both the on-screen preview iframe
// and the exported PDF, which is what guarantees WYSIWYG output.

const fs = require('fs');
const path = require('path');
const MarkdownIt = require('markdown-it');
const anchor = require('markdown-it-anchor');
const taskLists = require('markdown-it-task-lists');
const hljs = require('highlight.js');

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const md = new MarkdownIt({
  html: true, // allow raw HTML in markdown (common in README files)
  linkify: true,
  typographer: false,
  breaks: false,
  highlight(code, lang) {
    if (lang && hljs.getLanguage(lang)) {
      try {
        const out = hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
        return `<pre class="hljs"><code class="hljs language-${escapeHtml(lang)}">${out}</code></pre>`;
      } catch (_) {
        /* fall through to plain */
      }
    }
    return `<pre class="hljs"><code class="hljs">${escapeHtml(code)}</code></pre>`;
  },
});

md.use(anchor, {
  slugify: (s) =>
    encodeURIComponent(
      String(s)
        .trim()
        .toLowerCase()
        .replace(/[^\wÀ-￿\- ]/g, '')
        .replace(/\s+/g, '-')
    ),
});
md.use(taskLists, { enabled: true, label: true });

const MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
};

// Replace <img src="local/relative.png"> with base64 data URIs so images render
// identically in the sandboxed preview iframe and survive into the exported PDF
// (Chromium's printToPDF silently drops relative/file:// image paths otherwise).
function inlineLocalImages(html, baseDir) {
  if (!baseDir) return html;
  return html.replace(/(<img\b[^>]*?\ssrc=)(["'])(.*?)\2/gi, (match, prefix, quote, src) => {
    if (/^(https?:|data:|file:)/i.test(src)) return match; // leave remote/data/file URIs alone
    try {
      const decoded = decodeURIComponent(src.split(/[?#]/)[0]);
      const abs = path.isAbsolute(decoded) ? decoded : path.resolve(baseDir, decoded);
      const ext = path.extname(abs).toLowerCase();
      const mime = MIME[ext];
      if (!mime || !fs.existsSync(abs)) return match;
      const data = fs.readFileSync(abs);
      const b64 = mime === 'image/svg+xml'
        ? `data:image/svg+xml;utf8,${encodeURIComponent(data.toString('utf8'))}`
        : `data:${mime};base64,${data.toString('base64')}`;
      return `${prefix}${quote}${b64}${quote}`;
    } catch (_) {
      return match;
    }
  });
}

// Plain-text rendition of a heading's inline token, used for the TOC and cover title.
// Using inline.content would show raw markup (e.g. `## **Bold** `code`` -> "**Bold** `code`"),
// so we walk the parsed children and keep only visible text / code / image alt.
function headingText(inline) {
  if (!inline) return '';
  if (!inline.children) return inline.content || '';
  let out = '';
  for (const c of inline.children) {
    if (c.type === 'text' || c.type === 'code_inline' || c.type === 'image') out += c.content;
    else if (c.type === 'softbreak' || c.type === 'hardbreak') out += ' ';
  }
  return out.trim() || inline.content || '';
}

// Render markdown source -> { html, toc }.
// baseDir: directory of the source .md file, used to resolve relative image paths.
function render(source, baseDir) {
  const env = {};
  const tokens = md.parse(source || '', env);

  const toc = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'heading_open') {
      const level = Number(t.tag.slice(1));
      const inline = tokens[i + 1];
      const text = inline && inline.type === 'inline' ? headingText(inline) : '';
      const id = t.attrGet('id') || '';
      toc.push({ level, text, id });
    }
  }

  let html = md.renderer.render(tokens, md.options, env);
  html = inlineLocalImages(html, baseDir);
  return { html, toc };
}

// Namespace all id= and href=# references in a render() output so that multiple
// documents can be concatenated without heading-id collisions.
// rendered = { html, toc } as returned by render().
// prefix   = a short string (e.g. 'd0', 'd1') prepended to every id/slug.
// Returns a new { html, toc } with all ids rewritten to "<prefix>-<original>".
// The two regex patterns rewrite id= on ALL elements (heading anchors AND raw-HTML
// pass-throughs) and href="#…" same-document anchors — which is the intended/correct
// behavior for namespacing a self-contained doc.
function namespaceRenderOutput(rendered, prefix) {
  let html = rendered.html;
  // Rewrite  id="X"   ->  id="<prefix>-X"
  html = html.replace(/\bid="([^"]+)"/g, (_, id) => `id="${prefix}-${id}"`);
  // Rewrite  href="#X"  ->  href="#<prefix>-X"
  html = html.replace(/href="#([^"]+)"/g, (_, frag) => `href="#${prefix}-${frag}"`);
  // Rewrite toc item ids (field is named 'id' in the real render() output)
  const toc = (rendered.toc || []).map((item) =>
    Object.assign({}, item, { id: item.id ? `${prefix}-${item.id}` : item.id })
  );
  return { html, toc };
}

module.exports = { render, escapeHtml, namespaceRenderOutput };
