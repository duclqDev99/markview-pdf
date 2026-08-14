'use strict';

// Wrapped in an IIFE: a top-level `const api` would collide at parse time with the
// non-configurable global `window.api` that contextBridge defines ("Identifier 'api'
// has already been declared"). Function scope avoids that and keeps globals clean.
(() => {
const api = window.api;
const OPTS_KEY = 'markview.opts';
const PROJECTS_KEY = 'markview.projects';
const LEGACY_ROOT_KEY = 'markview.lastRoot';
const COLLAPSED_KEY = 'markview.collapsed';
const MARKS_KEY = 'markview.marks';

const els = {
  openBtn: document.getElementById('openBtn'),
  addProjectBtn: document.getElementById('addProjectBtn'),
  exportBtn: document.getElementById('exportBtn'),
  fileName: document.getElementById('fileName'),
  tree: document.getElementById('tree'),
  searchInput: document.getElementById('searchInput'),
  searchClear: document.getElementById('searchClear'),
  searchStatus: document.getElementById('searchStatus'),
  searchResults: document.getElementById('searchResults'),
  preview: document.getElementById('preview'),
  placeholder: document.getElementById('placeholder'),
  toast: document.getElementById('toast'),
  theme: document.getElementById('theme'),
  font: document.getElementById('font'),
  fontSize: document.getElementById('fontSize'),
  lineHeight: document.getElementById('lineHeight'),
  paper: document.getElementById('paper'),
  margin: document.getElementById('margin'),
  showToc: document.getElementById('showToc'),
  showCover: document.getElementById('showCover'),
  showPageNumbers: document.getElementById('showPageNumbers'),
  // content-search mode toggle buttons
  searchModeFile: document.getElementById('searchModeFile'),
  searchModeContent: document.getElementById('searchModeContent'),
  // collapse-all toggle + marked-files section
  collapseAllBtn: document.getElementById('collapseAllBtn'),
  marks: document.getElementById('marks'),
  marksList: document.getElementById('marksList'),
  marksCount: document.getElementById('marksCount'),
  markBtn: document.getElementById('markBtn'),
  // document navigator panel
  docNav: document.getElementById('docNav'),
  docNavList: document.getElementById('docNavList'),
  readingProgressBar: document.getElementById('readingProgressBar'),
  outlineBtn: document.getElementById('outlineBtn'),
};

const state = {
  projects: [], // [{ root, name, tree }] — multiple open projects, shown stacked in the sidebar
  current: null, // { path, name, baseDir, content }
  rendered: null, // { html, toc }
  opts: Object.assign({}, api.options.defaults),
  fileIndex: [], // flat [{ path, name, ctx, nameLower, ctxLower }] across all projects — rebuilt on changes
  // file-search state: sel = highlighted result index; lastQuery guards selection preservation;
  // treeScroll remembers the tree scroll position while results are shown in its place.
  search: { query: '', lastQuery: '', results: [], sel: 0, treeScroll: 0,
            mode: 'file', contentSearchId: 0, contentTimer: null },
  // document-navigator visibility: persisted to localStorage so it survives reopens.
  // Default true (visible); set to false only when the stored string is exactly 'false'.
  docNavVisible: localStorage.getItem('markview.outline') !== 'false',
  // F7+F11+F12: last book payload used for preview ({files, cover}), or null when in single-doc mode.
  bookPreview: null,
  // Paths of collapsed project/folder rows. The single source of truth for the tree's
  // expand state (it used to be re-derived from the DOM), persisted to COLLAPSED_KEY.
  collapsed: new Set(api.treeState.parseCollapsed(localStorage.getItem(COLLAPSED_KEY))),
  // Marked files + where reading stopped in each, persisted to MARKS_KEY. See shared/marks.js.
  marks: api.marks.parse(localStorage.getItem(MARKS_KEY)),
  // Reading position to apply on the next preview load, set when opening a marked file.
  pendingRestore: null,
};

const SEARCH_LIMIT = 100; // cap the rendered suggestion list; surfaced as "showing N of M"

let exporting = false; // single-flight guard: the ⌘E menu accelerator bypasses the disabled button

// Inline SVG icons — crisp at any zoom and colorable via CSS (the emoji we used before
// rendered tiny, washed-out and hard to tell apart). fill="currentColor" picks up the CSS color.
const SVG_PROJECT =
  '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">' +
  '<path fill="currentColor" d="M8 1.15 2 4.05 8 6.95l6-2.9L8 1.15z"/>' +
  '<path fill="currentColor" fill-opacity=".8" d="M1.6 4.9 7.5 7.8v6.25L1.6 11.15V4.9z"/>' +
  '<path fill="currentColor" fill-opacity=".55" d="M14.4 4.9 8.5 7.8v6.25l5.9-2.9V4.9z"/></svg>';
const SVG_FOLDER =
  '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">' +
  '<path fill="currentColor" d="M1.5 4.25c0-.69.56-1.25 1.25-1.25h3.06c.4 0 .78.19 1.02.52l.59.79c.05.06.12.1.2.1h5.13c.69 0 1.25.56 1.25 1.25v6.34c0 .69-.56 1.25-1.25 1.25H2.75c-.69 0-1.25-.56-1.25-1.25V4.25z"/></svg>';
const SVG_FILE =
  '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">' +
  '<path fill="currentColor" d="M3.75 1h5.04c.2 0 .39.08.53.22l3.21 3.21c.14.14.22.33.22.53v9.29c0 .41-.34.75-.75.75H3.75a.75.75 0 0 1-.75-.75V1.75c0-.41.34-.75.75-.75z"/>' +
  '<path fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="1.1" d="M9 1.3v3.2c0 .28.22.5.5.5h3.2"/></svg>';

// Two stacked chevrons: pointing inward = collapse everything, outward = expand everything.
// The sidebar button swaps between them so its icon always shows what the next press does.
const SVG_COLLAPSE_ALL =
  '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">' +
  '<path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
  'stroke-linejoin="round" d="M4 6.5 8 2.5l4 4M4 13.5 8 9.5l4 4"/></svg>';
const SVG_EXPAND_ALL =
  '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">' +
  '<path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
  'stroke-linejoin="round" d="M4 2.5 8 6.5l4-4M4 9.5 8 13.5l4-4"/></svg>';

// ---------- Options UI ----------

function titleCase(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function populateSelects() {
  for (const t of api.options.themes) {
    els.theme.add(new Option(t.label, t.id));
  }
  for (const f of api.options.fonts) {
    els.font.add(new Option(f.label, f.id));
  }
  for (const p of api.options.papers) {
    els.paper.add(new Option(p === 'Letter' ? 'US Letter' : p, p));
  }
  for (const m of api.options.margins) {
    els.margin.add(new Option(titleCase(m), m));
  }
}

function loadOpts() {
  try {
    const saved = JSON.parse(localStorage.getItem(OPTS_KEY) || '{}');
    state.opts = Object.assign({}, api.options.defaults, saved);
  } catch (_) {
    state.opts = Object.assign({}, api.options.defaults);
  }
}

function applyOptsToUI() {
  const o = state.opts;
  els.theme.value = o.theme;
  els.font.value = o.font;
  els.fontSize.value = o.fontSize;
  els.lineHeight.value = String(o.lineHeight);
  els.paper.value = o.paper;
  els.margin.value = o.margin;
  els.showToc.checked = !!o.showToc;
  els.showCover.checked = !!o.showCover;
  els.showPageNumbers.checked = !!o.showPageNumbers;
}

function readOptsFromUI() {
  state.opts = {
    theme: els.theme.value,
    font: els.font.value,
    fontSize: Number(els.fontSize.value) || api.options.defaults.fontSize,
    lineHeight: Number(els.lineHeight.value) || api.options.defaults.lineHeight,
    paper: els.paper.value,
    margin: els.margin.value,
    showToc: els.showToc.checked,
    showCover: els.showCover.checked,
    showPageNumbers: els.showPageNumbers.checked,
  };
  localStorage.setItem(OPTS_KEY, JSON.stringify(state.opts));
}

// ---------- Preview ----------

function deriveTitle() {
  if (state.rendered && state.rendered.toc) {
    const h1 = state.rendered.toc.find((h) => h.level === 1);
    if (h1 && h1.text) return h1.text;
  }
  if (state.current) return state.current.name.replace(/\.[^.]+$/, '');
  return 'Untitled';
}

function updatePreview(preserveScroll) {
  // F7+F11+F12: when a book preview is active, rebuild it with the current opts
  // instead of falling through to single-doc rendering (which would overwrite the book).
  if (state.bookPreview) {
    els.placeholder.classList.add('hidden');
    els.exportBtn.disabled = true; // toolbar Export is for single docs; book uses its own modal button
    if (typeof api.buildBookPreview === 'function') {
      const payload = Object.assign({}, state.bookPreview, { opts: state.opts });
      api.buildBookPreview(payload).then(function(res) {
        if (res && res.html) els.preview.srcdoc = res.html;
      }).catch(function() {});
    }
    return;
  }

  if (!state.current || !state.rendered) {
    els.placeholder.classList.remove('hidden');
    els.preview.srcdoc = '';
    els.exportBtn.disabled = true;
    buildDocNav(); // clear the outline when no document is open
    return;
  }
  els.placeholder.classList.add('hidden');
  els.exportBtn.disabled = exporting;

  // Keep the reading position when only the styling changed (theme/font/margin/etc.),
  // since reassigning srcdoc reloads the iframe and would otherwise jump to the top.
  let prevScroll = 0;
  if (preserveScroll) {
    try {
      prevScroll = els.preview.contentWindow.scrollY || 0;
    } catch (_) {
      prevScroll = 0;
    }
  }

  const meta = { title: deriveTitle(), toc: state.rendered.toc };
  els.preview.srcdoc = api.buildPreview(state.rendered.html, state.opts, meta);

  if (preserveScroll && prevScroll) {
    const restore = () => {
      els.preview.removeEventListener('load', restore);
      try {
        els.preview.contentWindow.scrollTo(0, prevScroll);
      } catch (_) {
        /* cross-origin guard */
      }
    };
    els.preview.addEventListener('load', restore);
  }
  // Rebuild the heading outline list (toc is now set in state.rendered)
  buildDocNav();
}

function rerenderCurrent() {
  if (!state.current) return;
  const { html, toc } = api.render(state.current.content, state.current.baseDir);
  state.rendered = { html, toc };
}

// ---------- File tree ----------

function makeNode(node, depth) {
  const wrap = document.createElement('div');
  wrap.className = 'node';

  const row = document.createElement('div');
  row.className = 'node-row';
  row.style.paddingLeft = 10 + depth * 14 + 'px';
  row.dataset.path = node.path;
  row.dataset.type = node.type;

  const twisty = document.createElement('span');
  twisty.className = 'twisty';
  const icon = document.createElement('span');
  icon.className = 'icon';
  const label = document.createElement('span');
  label.className = 'label';
  label.textContent = node.name;

  row.appendChild(twisty);
  row.appendChild(icon);
  row.appendChild(label);
  wrap.appendChild(row);

  if (node.type === 'dir') {
    icon.classList.add('icon-folder');
    icon.innerHTML = SVG_FOLDER;
    const children = document.createElement('div');
    children.className = 'node-children';
    for (const child of node.children) children.appendChild(makeNode(child, depth + 1));
    wrap.appendChild(children);
    applyCollapsed(node.path, children, twisty);
    // Use mousedown (not click): when the preview iframe holds focus, the first click on
    // the sidebar is swallowed to move focus out of the iframe, so a plain click handler
    // would need two clicks. mousedown fires before that focus transition.
    row.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      setCollapsed(node.path, !state.collapsed.has(node.path));
      applyCollapsed(node.path, children, twisty);
    });
  } else {
    twisty.textContent = '';
    icon.classList.add('icon-file');
    icon.innerHTML = SVG_FILE;
    row.appendChild(makeStarButton(node));
    row.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return; // left button only
      openFile(node.path);
    });
  }
  return wrap;
}

// Reflect state.collapsed for one row onto its DOM (container visibility + twisty glyph).
function applyCollapsed(path, children, twisty) {
  const collapsed = state.collapsed.has(path);
  children.classList.toggle('collapsed', collapsed);
  twisty.textContent = collapsed ? '▸' : '▾';
}

// Record a row's collapsed/expanded state and persist it. The tree is re-rendered from this
// Set (never from the DOM), so a re-render cannot lose the user's expand state.
function setCollapsed(path, collapsed) {
  if (collapsed) state.collapsed.add(path);
  else state.collapsed.delete(path);
  saveCollapsed();
  updateCollapseAllBtn();
}

function saveCollapsed() {
  localStorage.setItem(COLLAPSED_KEY, api.treeState.serializeCollapsed(Array.from(state.collapsed)));
}

// The star that marks a file for later. Lives on the file row; stops propagation so
// starring never doubles as opening.
function makeStarButton(node) {
  const btn = document.createElement('button');
  btn.className = 'mark-btn';
  btn.textContent = '★';
  btn.tabIndex = -1;
  setStarState(btn, api.marks.isMarked(state.marks, node.path));
  btn.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    toggleMarkFor(node.path, node.name);
  });
  return btn;
}

function setStarState(btn, marked) {
  btn.setAttribute('aria-pressed', marked ? 'true' : 'false');
  btn.classList.toggle('marked', marked);
  btn.title = marked ? 'Remove this mark' : 'Mark this file to resume reading later';
}

function span(cls, text) {
  const s = document.createElement('span');
  s.className = cls;
  if (text != null) s.textContent = text;
  return s;
}

function emptyHint(text, indent) {
  const d = document.createElement('div');
  d.className = 'tree-empty';
  d.textContent = text;
  if (indent) d.style.paddingLeft = indent;
  return d;
}

// A collapsible top-level project section: header (name + remove ×) plus its file tree.
function makeProjectSection(project) {
  const wrap = document.createElement('div');
  wrap.className = 'project';

  const header = document.createElement('div');
  header.className = 'node-row project-header';
  header.dataset.path = project.root;
  header.dataset.type = 'project';
  header.title = project.root;

  const twisty = span('twisty', '▾');
  const icon = span('icon icon-project');
  icon.innerHTML = SVG_PROJECT;
  const label = span('label', project.name);
  const spacer = document.createElement('span');
  spacer.className = 'proj-spacer';
  const close = document.createElement('button');
  close.className = 'proj-close';
  close.textContent = '×';
  close.title = 'Remove this project';

  header.append(twisty, icon, label, spacer, close);
  wrap.appendChild(header);

  const children = document.createElement('div');
  children.className = 'project-children';
  if (project.tree && project.tree.length) {
    for (const node of project.tree) children.appendChild(makeNode(node, 1));
  } else {
    children.appendChild(emptyHint('No Markdown files.', '28px'));
  }
  wrap.appendChild(children);

  applyCollapsed(project.root, children, twisty);

  header.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.target === close) return;
    setCollapsed(project.root, !state.collapsed.has(project.root));
    applyCollapsed(project.root, children, twisty);
  });
  close.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    removeProject(project.root);
  });

  return wrap;
}

function renderProjects() {
  els.tree.innerHTML = '';
  updateCollapseAllBtn();
  if (!state.projects.length) {
    els.tree.appendChild(emptyHint('Add a project folder (+) to browse its Markdown files.'));
    return;
  }
  for (const p of state.projects) els.tree.appendChild(makeProjectSection(p));
  highlightActive();
}

// Re-render from state.collapsed (the authoritative expand state) while keeping the scroll
// position, so a tree refresh never moves the sidebar under the user.
function rerenderProjectsPreserving() {
  // While a search is active the tree is display:none and reports scrollTop 0, so fall back to
  // the position stashed when it was hidden (showResults). showTree re-applies it on un-hide.
  const hidden = els.tree.classList.contains('hidden');
  const scrollTop = hidden ? state.search.treeScroll || 0 : els.tree.scrollTop;
  renderProjects();
  if (hidden) state.search.treeScroll = scrollTop;
  else els.tree.scrollTop = scrollTop;
}

// ---------- Collapse all / expand all ----------

function collapseAll() {
  state.collapsed = new Set(api.treeState.collapsiblePaths(state.projects));
  saveCollapsed();
  rerenderProjectsPreserving();
}

function expandAll() {
  state.collapsed = new Set();
  saveCollapsed();
  rerenderProjectsPreserving();
}

// One button, two directions: while anything is open it collapses; once everything is
// collapsed it expands again. aria-pressed doubles as the "fully collapsed" flag.
function toggleCollapseAll() {
  if (api.treeState.isAllCollapsed(state.projects, Array.from(state.collapsed))) expandAll();
  else collapseAll();
}

function updateCollapseAllBtn() {
  if (!els.collapseAllBtn) return;
  const all = api.treeState.isAllCollapsed(state.projects, Array.from(state.collapsed));
  els.collapseAllBtn.setAttribute('aria-pressed', all ? 'true' : 'false');
  els.collapseAllBtn.innerHTML = all ? SVG_EXPAND_ALL : SVG_COLLAPSE_ALL;
  const label = all ? 'Expand all folders' : 'Collapse all folders';
  els.collapseAllBtn.title = label;
  els.collapseAllBtn.setAttribute('aria-label', label);
}

// ---------- Marked files (reading bookmarks) ----------

function saveMarks() {
  localStorage.setItem(MARKS_KEY, api.marks.serialize(state.marks));
}

// The project a file belongs to, so a mark can be dropped with its project.
function projectRootFor(filePath) {
  const owner = state.projects.find((p) => isUnder(filePath, p.root));
  return owner ? owner.root : '';
}

// Star or unstar a file, then refresh everything that shows mark state.
function toggleMarkFor(filePath, name) {
  state.marks = api.marks.toggle(
    state.marks,
    { path: filePath, name: name, root: projectRootFor(filePath) },
    Date.now()
  );
  // Marking the file you are reading records where you already are. Without this the mark
  // would sit at 0% until the next scroll event — quitting right after starring would lose
  // the very position you starred it for.
  if (
    state.current &&
    state.current.path === filePath &&
    !state.bookPreview && // the preview is showing a book, not this file
    api.marks.isMarked(state.marks, filePath)
  ) {
    const pos = measurePreviewPosition();
    if (pos) {
      state.marks = api.marks.setPosition(
        state.marks,
        filePath,
        { scroll: pos.scrollY, ratio: pos.ratio, headingId: pos.activeSlug || '' },
        Date.now()
      );
    }
  }
  saveMarks();
  renderMarks();
  syncStars();
  updateMarkBtn();
}

// Rebuild the MARKED section. Hidden entirely when nothing is marked so it costs no space.
function renderMarks() {
  if (!els.marks) return;
  const list = state.marks;
  els.marks.classList.toggle('hidden', list.length === 0);
  els.marksCount.textContent = list.length ? String(list.length) : '';
  els.marksList.innerHTML = '';

  for (const mark of list) {
    const row = document.createElement('div');
    row.className = 'mark-item';
    row.dataset.path = mark.path;
    row.title = mark.path;

    const icon = span('icon icon-file');
    icon.innerHTML = SVG_FILE;
    const name = span('mark-name', mark.name);
    const progress = span('mark-progress', api.marks.progressLabel(mark));
    const remove = document.createElement('button');
    remove.className = 'mark-remove';
    remove.textContent = '×';
    remove.title = 'Remove this mark';
    remove.tabIndex = -1;

    row.append(icon, name, progress, remove);

    row.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.target === remove) return;
      openFile(mark.path);
    });
    remove.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      toggleMarkFor(mark.path, mark.name);
    });

    els.marksList.appendChild(row);
  }
  highlightActive();
}

// Push mark state onto the stars already rendered in the tree, so toggling from the MARKED
// list or the toolbar keeps the tree in sync without a full re-render.
function syncStars() {
  els.tree.querySelectorAll('.node-row[data-type="file"]').forEach((row) => {
    const btn = row.querySelector('.mark-btn');
    if (btn) setStarState(btn, api.marks.isMarked(state.marks, row.dataset.path));
  });
}

// The toolbar star reflects (and toggles) the mark on the file that is currently open.
function updateMarkBtn() {
  if (!els.markBtn) return;
  const path = state.current && state.current.path;
  const marked = !!path && api.marks.isMarked(state.marks, path);
  els.markBtn.disabled = !path;
  els.markBtn.setAttribute('aria-pressed', marked ? 'true' : 'false');
  els.markBtn.classList.toggle('marked', marked);
  els.markBtn.title = marked ? 'Remove this mark' : 'Mark this file to resume reading later';
}

// Remember how far the user has read the open file — but only when it is marked, so an
// ordinary file still opens at the top. Throttled: scrolling fires this constantly.
let positionTimer = null;
let positionPending = null;
function recordReadingPosition(scroll, ratio, headingId) {
  if (!state.current || state.bookPreview) return;
  if (!api.marks.isMarked(state.marks, state.current.path)) return;
  positionPending = { path: state.current.path, scroll: scroll, ratio: ratio, headingId: headingId || '' };
  if (positionTimer) return;
  positionTimer = setTimeout(() => {
    positionTimer = null;
    const p = positionPending;
    positionPending = null;
    if (!p) return;
    state.marks = api.marks.setPosition(state.marks, p.path, p, Date.now());
    saveMarks();
    // Patch just the percentage label: a full renderMarks() on every scroll tick would
    // rebuild the list under the user's cursor.
    const mark = api.marks.find(state.marks, p.path);
    const row = els.marksList && els.marksList.querySelector(`.mark-item[data-path="${CSS.escape(p.path)}"]`);
    const label = row && row.querySelector('.mark-progress');
    if (label) label.textContent = api.marks.progressLabel(mark);
    else renderMarks();
  }, 500);
}

// Apply the reading position stashed by openFile. The heading id is tried first because it
// survives a font/size change; the pixel offset is the fallback when that heading is gone.
function applyPendingRestore() {
  const target = state.pendingRestore;
  state.pendingRestore = null;
  if (!target) return;
  try {
    const doc = els.preview.contentDocument;
    const win = els.preview.contentWindow;
    const heading = target.headingId && doc && doc.getElementById(target.headingId);
    if (heading) heading.scrollIntoView({ block: 'start' });
    else if (target.scroll && win) win.scrollTo(0, target.scroll);
  } catch (_) {
    /* iframe may be mid-reload */
  }
}

// Expand any collapsed folders above the given file row and scroll it into view, so returning
// from search to the tree reveals the file that was just opened (it may be nested/scrolled away).
function revealInTree(filePath) {
  if (!filePath) return;
  let row = null;
  try {
    row = els.tree.querySelector(`.node-row[data-path="${CSS.escape(filePath)}"]`);
  } catch (_) {
    return;
  }
  if (!row) return;
  let el = row.parentElement;
  let expandedAny = false;
  while (el && el !== els.tree) {
    if (
      el.classList &&
      (el.classList.contains('node-children') || el.classList.contains('project-children')) &&
      el.classList.contains('collapsed')
    ) {
      el.classList.remove('collapsed');
      const header = el.previousElementSibling; // the folder/project row that toggles this container
      const tw = header && header.querySelector('.twisty');
      if (tw && tw.textContent) tw.textContent = '▾';
      // Drop it from the authoritative Set too, or the next re-render would close it again.
      if (header && header.dataset && header.dataset.path) {
        state.collapsed.delete(header.dataset.path);
        expandedAny = true;
      }
    }
    el = el.parentElement;
  }
  if (expandedAny) {
    saveCollapsed();
    updateCollapseAllBtn();
  }
  row.scrollIntoView({ block: 'nearest' }); // 'nearest' is a no-op when the row is already visible
}

function highlightActive() {
  els.tree.querySelectorAll('.node-row.active').forEach((r) => r.classList.remove('active'));
  els.searchResults.querySelectorAll('.search-result.active').forEach((r) => r.classList.remove('active'));
  els.marksList.querySelectorAll('.mark-item.active').forEach((r) => r.classList.remove('active'));
  if (!state.current) return;
  let sel = null;
  try {
    sel = `[data-path="${CSS.escape(state.current.path)}"]`;
  } catch (_) {
    return;
  }
  // querySelectorAll (not querySelector): nested project roots can produce more than one row
  // for the same file path, and all of them should reflect the active state.
  els.tree.querySelectorAll('.node-row' + sel).forEach((r) => r.classList.add('active'));
  els.searchResults.querySelectorAll('.search-result' + sel).forEach((r) => r.classList.add('active'));
  els.marksList.querySelectorAll('.mark-item' + sel).forEach((r) => r.classList.add('active'));
}

// ---------- File search ----------

const OPT_ID_PREFIX = 'sr-opt-'; // id of a result row, for aria-activedescendant wiring

// Build the context line shown beneath a result, e.g. "project / docs / architecture".
function ctxTextFor(projName, relDir) {
  const segs = relDir ? [projName].concat(relDir.split('/')) : [projName];
  return segs.join(' / ');
}

// Flatten every open project's tree into a searchable list. relDir is the file's folder path
// relative to the project root ('' for files at the root). name/ctx are kept verbatim for
// display; nameLower/ctxLower are precomputed once so matching never re-lowercases per keystroke.
// Entries are de-duplicated by path, so nested project roots don't list the same file twice.
function rebuildFileIndex() {
  const out = [];
  const seen = new Set();
  for (const proj of state.projects) {
    const walk = (nodes, relDir) => {
      for (const n of nodes) {
        if (n.type === 'dir') {
          walk(n.children, relDir ? relDir + '/' + n.name : n.name);
        } else if (!seen.has(n.path)) {
          seen.add(n.path);
          const ctx = ctxTextFor(proj.name, relDir);
          out.push({ path: n.path, name: n.name, ctx, nameLower: n.name.toLowerCase(), ctxLower: ctx.toLowerCase() });
        }
      }
    };
    walk(proj.tree || [], '');
  }
  state.fileIndex = out;
}

// Subsequence fuzzy match against an ALREADY-lowercased haystack `t` (query is pre-lowercased
// too). Returns matched char positions plus a score rewarding consecutive hits and word/segment
// boundaries (so "rm" prefers "ReadMe.md" over "fo-r-m.md"). null = not all query chars matched.
function fuzzyMatch(query, t) {
  let qi = 0;
  let score = 0;
  let prev = -2;
  const positions = [];
  for (let ti = 0; ti < t.length && qi < query.length; ti++) {
    if (t[ti] !== query[qi]) continue;
    let bonus = 1;
    if (ti === prev + 1) bonus += 6; // consecutive run
    const before = ti > 0 ? t[ti - 1] : '/';
    if (ti === 0) bonus += 12;
    else if (/[\/\-_. ]/.test(before)) bonus += 9; // start of a word/segment
    score += bonus;
    positions.push(ti);
    prev = ti;
    qi++;
  }
  if (qi < query.length) return null; // not all query chars consumed
  score -= t.length * 0.04; // tie-break toward shorter, denser matches
  return { score, positions };
}

// Score one indexed file against the query. Prefer a filename match; fall back to matching the
// "project / folder" context so a folder-name query still finds things. namePos/ctxPos hold the
// matched offsets for highlighting (only one is set). Returns null when neither matches.
function scoreFile(entry, query) {
  const nameHit = fuzzyMatch(query, entry.nameLower);
  if (nameHit) {
    return { entry, namePos: nameHit.positions, ctxPos: null, score: nameHit.score + 40 };
  }
  const ctxHit = fuzzyMatch(query, entry.ctxLower);
  if (ctxHit) {
    return { entry, namePos: null, ctxPos: ctxHit.positions, score: ctxHit.score };
  }
  return null;
}

// Show/hide the tree vs. results, remembering the tree's scroll position across the swap (a
// hidden element reports scrollTop 0, so capturing it on re-render while hidden would lose it).
function showTree() {
  els.searchResults.classList.add('hidden');
  els.searchStatus.classList.add('hidden');
  els.tree.classList.remove('hidden');
  els.tree.scrollTop = state.search.treeScroll || 0;
  els.searchInput.setAttribute('aria-expanded', 'false');
  els.searchInput.removeAttribute('aria-activedescendant');
  // If a file is open (often one just picked from the results), reveal it in the tree.
  if (state.current) revealInTree(state.current.path);
}
function showResults() {
  if (!els.tree.classList.contains('hidden')) state.search.treeScroll = els.tree.scrollTop;
  els.tree.classList.add('hidden');
  els.searchStatus.classList.remove('hidden');
  els.searchResults.classList.remove('hidden');
}

function setStatus(text) {
  els.searchStatus.textContent = text;
}

function performSearch() {
  // Delegate to content search when that mode is active.
  if (state.search.mode === 'content') { performContentSearch(); return; }
  const raw = els.searchInput.value;
  const query = raw.trim().toLowerCase().replace(/\s+/g, '');
  const queryChanged = query !== state.search.query;
  state.search.query = query;
  els.searchClear.classList.toggle('hidden', raw.trim().length === 0);

  if (!query) {
    state.search.results = [];
    state.search.sel = 0;
    state.search.lastQuery = '';
    showTree();
    return;
  }

  // Preserve the keyboard selection across a re-run triggered by a background index refresh
  // (same query): only reset to the top when the query text itself changed.
  const prevPath = state.search.results[state.search.sel] && state.search.results[state.search.sel].entry.path;

  const matches = [];
  for (const entry of state.fileIndex) {
    const m = scoreFile(entry, query);
    if (m) matches.push(m);
  }
  // Highest score first; name then path alphabetical so duplicate-named files order predictably.
  matches.sort(
    (a, b) =>
      b.score - a.score ||
      a.entry.name.localeCompare(b.entry.name) ||
      a.entry.path.localeCompare(b.entry.path)
  );
  state.search.results = matches;

  if (!queryChanged && prevPath) {
    const i = matches.findIndex((m) => m.entry.path === prevPath);
    state.search.sel = i >= 0 ? Math.min(i, SEARCH_LIMIT - 1) : 0;
  } else {
    state.search.sel = 0;
  }
  state.search.lastQuery = query;

  showResults();
  renderSearchResults(raw.trim());
}

// Build a row's filename/path text with matched characters wrapped in <span class="sr-hit">.
// Guard: positions index a lowercased string; if lowercasing changed the length (rare Unicode
// like Turkish İ), the offsets no longer map to the original text, so skip highlighting rather
// than highlight the wrong characters.
function highlightInto(container, text, positions) {
  const usable = positions && positions.length && text.length === text.toLowerCase().length ? positions : null;
  const set = usable ? new Set(usable) : null;
  let i = 0;
  while (i < text.length) {
    const hit = set ? set.has(i) : false;
    let j = i;
    while (j < text.length && (set ? set.has(j) : false) === hit) j++;
    const seg = document.createElement('span');
    if (hit) seg.className = 'sr-hit';
    seg.textContent = text.slice(i, j);
    container.appendChild(seg);
    i = j;
  }
}

function renderSearchResults(rawQuery) {
  els.searchResults.innerHTML = '';
  const results = state.search.results;

  if (!results.length) {
    setStatus(
      state.fileIndex.length === 0
        ? 'No projects open — add a folder (+) to search files.'
        : 'No files match “' + (rawQuery || state.search.query) + '”.'
    );
    els.searchInput.setAttribute('aria-expanded', 'false');
    els.searchInput.removeAttribute('aria-activedescendant');
    return;
  }

  const shown = results.slice(0, SEARCH_LIMIT);
  setStatus(
    results.length > shown.length
      ? `Showing ${shown.length} of ${results.length} matches`
      : `${results.length} match${results.length === 1 ? '' : 'es'}`
  );

  const frag = document.createDocumentFragment();
  shown.forEach((m, idx) => {
    const row = document.createElement('div');
    row.className = 'search-result';
    row.id = OPT_ID_PREFIX + idx;
    row.dataset.path = m.entry.path;
    row.setAttribute('role', 'option');
    const selected = idx === state.search.sel;
    row.setAttribute('aria-selected', selected ? 'true' : 'false');
    if (selected) row.classList.add('sel');

    const icon = document.createElement('span');
    icon.className = 'icon';
    icon.innerHTML = SVG_FILE;

    const text = document.createElement('span');
    text.className = 'sr-text';
    const nameEl = document.createElement('span');
    nameEl.className = 'sr-name';
    highlightInto(nameEl, m.entry.name, m.namePos);
    text.appendChild(nameEl);

    // Context line: "project / folder / subfolder" (highlighted when the match was on the path).
    const pathEl = document.createElement('span');
    pathEl.className = 'sr-path';
    highlightInto(pathEl, m.entry.ctx, m.ctxPos);
    text.appendChild(pathEl);

    row.append(icon, text);
    row.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      state.search.sel = idx;
      updateSelection(); // move the .sel cursor to the clicked row before opening
      openFile(m.entry.path);
    });
    frag.appendChild(row);
  });
  els.searchResults.appendChild(frag);

  els.searchInput.setAttribute('aria-expanded', 'true');
  syncActiveDescendant();
  highlightActive();
}

// Point the input's aria-activedescendant at the selected option so screen readers announce it.
function syncActiveDescendant() {
  const n = Math.min(state.search.results.length, SEARCH_LIMIT);
  if (n > 0 && state.search.sel < n) {
    els.searchInput.setAttribute('aria-activedescendant', OPT_ID_PREFIX + state.search.sel);
  } else {
    els.searchInput.removeAttribute('aria-activedescendant');
  }
}

// Re-apply the .sel highlight after keyboard navigation and scroll it into view.
function updateSelection() {
  const rows = els.searchResults.querySelectorAll('.search-result');
  rows.forEach((r, i) => {
    const sel = i === state.search.sel;
    r.classList.toggle('sel', sel);
    r.setAttribute('aria-selected', sel ? 'true' : 'false');
  });
  const cur = rows[state.search.sel];
  if (cur) cur.scrollIntoView({ block: 'nearest' });
  syncActiveDescendant();
}

function moveSelection(delta) {
  const n = Math.min(state.search.results.length, SEARCH_LIMIT);
  if (!n) return;
  state.search.sel = (state.search.sel + delta + n) % n;
  updateSelection();
}

function openSelected() {
  const m = state.search.results[state.search.sel];
  if (m) openFile(m.entry.path);
}

function clearSearch() {
  els.searchInput.value = '';
  performSearch();
}

// ---------- Content search ----------

// Debounced dispatcher for the content-search mode. Does NOT block the event loop:
// the heavy work happens in main via ipcRenderer.invoke, guarded by the contentSearchId
// so stale responses from a cancelled query are silently dropped.
function performContentSearch() {
  const raw = els.searchInput.value;
  els.searchClear.classList.toggle('hidden', raw.trim().length === 0);
  clearTimeout(state.search.contentTimer);
  state.search.contentTimer = setTimeout(async () => {
    const q = raw.trim();
    if (q.length < 2) {
      state.search.results = [];
      state.search.sel = 0;
      showTree();
      return;
    }
    const id = ++state.search.contentSearchId;
    const paths = state.fileIndex.map((e) => e.path);
    let resp;
    try {
      resp = await api.searchContent(q, paths, id);
    } catch (_) {
      return; // IPC errors are silent — the main process logs them
    }
    // Drop responses that were overtaken by a newer request while we awaited.
    if (!resp || resp.searchId !== state.search.contentSearchId) return;
    renderContentResults(resp.results, q);
  }, 300);
}

// Render a flat list of line-match rows (one row per line, capped at SEARCH_LIMIT).
// Populates state.search.results with { entry: { path } } stubs so the existing
// Arrow/Enter/updateSelection/openSelected keyboard handlers work without modification.
function renderContentResults(results, rawQuery) {
  showResults();
  els.searchResults.innerHTML = '';

  // Flatten file→matches into a single row array, stopping at SEARCH_LIMIT.
  const rows = [];
  let totalMatches = 0;
  for (const file of results) {
    totalMatches += file.matches.length;
    for (const match of file.matches) {
      if (rows.length < SEARCH_LIMIT) rows.push({ path: file.path, match });
    }
  }

  if (!rows.length) {
    state.search.results = [];
    state.search.sel = 0;
    setStatus('No matches for "' + rawQuery + '"');
    els.searchInput.setAttribute('aria-expanded', 'false');
    els.searchInput.removeAttribute('aria-activedescendant');
    return;
  }

  // Parallel stub array: { entry: { path } } so openSelected() / moveSelection() keep working.
  state.search.results = rows.map((r) => ({ entry: { path: r.path } }));
  state.search.sel = 0;

  setStatus(
    totalMatches > rows.length
      ? 'Showing ' + rows.length + ' of ' + totalMatches + ' matches'
      : totalMatches + ' match' + (totalMatches === 1 ? '' : 'es')
  );

  const frag = document.createDocumentFragment();
  rows.forEach((row, idx) => {
    const { path, match } = row;
    // Look up the pre-built context line (project / folder) from the file index.
    const entry = state.fileIndex.find((e) => e.path === path);

    const div = document.createElement('div');
    div.className = 'search-result';
    div.id = OPT_ID_PREFIX + idx;
    div.dataset.path = path;
    div.setAttribute('role', 'option');
    const selected = idx === state.search.sel;
    div.setAttribute('aria-selected', selected ? 'true' : 'false');
    if (selected) div.classList.add('sel');

    const icon = document.createElement('span');
    icon.className = 'icon';
    icon.innerHTML = SVG_FILE;

    const text = document.createElement('span');
    text.className = 'sr-text';

    const nameEl = document.createElement('span');
    nameEl.className = 'sr-name';
    nameEl.textContent = path.split('/').pop(); // basename
    text.appendChild(nameEl);

    const pathEl = document.createElement('span');
    pathEl.className = 'sr-path';
    pathEl.textContent = entry ? entry.ctx : '';
    text.appendChild(pathEl);

    // Snippet: "L<lineNum>: <text before hit><span.sr-hit>hit</span><text after hit>"
    const snippet = document.createElement('span');
    snippet.className = 'sr-snippet';
    snippet.appendChild(document.createTextNode('L' + match.lineNum + ': '));
    const lineText = match.text;
    const ms = match.matchStart;
    const me = match.matchEnd;
    if (ms >= 0 && me > ms && me <= lineText.length) {
      if (ms > 0) snippet.appendChild(document.createTextNode(lineText.slice(0, ms)));
      const hit = document.createElement('span');
      hit.className = 'sr-hit';
      hit.textContent = lineText.slice(ms, me);
      snippet.appendChild(hit);
      if (me < lineText.length) snippet.appendChild(document.createTextNode(lineText.slice(me)));
    } else {
      snippet.appendChild(document.createTextNode(lineText));
    }
    text.appendChild(snippet);

    div.append(icon, text);
    div.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      state.search.sel = idx;
      updateSelection();
      openFile(path);
    });
    frag.appendChild(div);
  });

  els.searchResults.appendChild(frag);
  els.searchInput.setAttribute('aria-expanded', 'true');
  syncActiveDescendant();
  highlightActive();
}

// Called whenever the set of projects/files changes so the index (and any live search) stay fresh.
function refreshFileIndex() {
  rebuildFileIndex();
  // F14: also re-run content search when in content mode with an active query.
  if (state.search.mode === 'content' && els.searchInput.value.trim().length >= 2) {
    performContentSearch();
  } else if (state.search.query) {
    performSearch();
  }
}

// ---------- Actions ----------

function saveProjects() {
  localStorage.setItem(PROJECTS_KEY, JSON.stringify(state.projects.map((p) => p.root)));
}

function isUnder(filePath, root) {
  return filePath === root || filePath.startsWith(root.endsWith('/') ? root : root + '/');
}

// Pick a folder and add it as another project (does not replace existing ones).
async function addProject() {
  const root = await api.openFolder(); // picked path, or null if cancelled
  if (!root) return;
  if (state.projects.some((p) => p.root === root)) {
    toast('That project is already open.');
    return;
  }
  els.addProjectBtn.disabled = true;
  els.openBtn.disabled = true;
  try {
    const data = await api.readTree(root);
    if (data && data.tree) {
      state.projects.push({ root: data.root, name: data.name, tree: data.tree });
      saveProjects();
      rerenderProjectsPreserving();
      refreshFileIndex();
    } else {
      toast('Could not open that folder.');
    }
  } catch (_) {
    toast('Could not open that folder.');
  } finally {
    els.addProjectBtn.disabled = false;
    els.openBtn.disabled = false;
  }
}

function removeProject(root) {
  const idx = state.projects.findIndex((p) => p.root === root);
  if (idx === -1) return;
  state.projects.splice(idx, 1);
  saveProjects();
  api.closeProject(root); // stop the watcher for this project
  // If the open file belonged to the removed project, clear the preview.
  if (state.current && isUnder(state.current.path, root)) {
    state.current = null;
    state.rendered = null;
    els.fileName.textContent = '';
    els.fileName.title = '';
    updatePreview();
  }
  // Forget this project's collapsed folders and marked files, or both stores would grow
  // with paths that no longer resolve.
  state.collapsed = new Set(api.treeState.pruneCollapsed(Array.from(state.collapsed), root));
  saveCollapsed();
  state.marks = api.marks.pruneByRoot(state.marks, root);
  saveMarks();
  renderMarks();
  rerenderProjectsPreserving();
  refreshFileIndex();
}

// Re-scan one project's tree (files added/removed) and re-render, keeping the other
// projects' expand state and the scroll position.
async function refreshProject(root) {
  const proj = state.projects.find((p) => p.root === root);
  if (!proj) return;
  let data = null;
  try {
    data = await api.readTree(root);
  } catch (_) {
    data = null;
  }
  if (data && data.tree) {
    proj.name = data.name;
    proj.tree = data.tree;
    rerenderProjectsPreserving();
    refreshFileIndex();
  }
}

// Restore all previously-open projects on launch (with a loading state).
async function restoreProjects() {
  let roots = [];
  try {
    roots = JSON.parse(localStorage.getItem(PROJECTS_KEY) || '[]');
  } catch (_) {
    roots = [];
  }
  if (!Array.isArray(roots)) roots = [];
  // Migrate from the old single-project key.
  if (!roots.length) {
    const legacy = localStorage.getItem(LEGACY_ROOT_KEY);
    if (legacy) roots = [legacy];
    localStorage.removeItem(LEGACY_ROOT_KEY);
  }
  if (!roots.length) {
    renderProjects();
    return;
  }
  els.tree.innerHTML = '';
  els.tree.appendChild(emptyHint('Loading projects…'));
  const results = await Promise.all(roots.map((r) => api.readTree(r).catch(() => null)));
  state.projects = results.filter((d) => d && d.tree).map((d) => ({ root: d.root, name: d.name, tree: d.tree }));
  saveProjects(); // drop any roots that no longer exist
  renderProjects();
  refreshFileIndex();
}

async function openFile(filePath) {
  try {
    const file = await api.readFile(filePath);
    state.bookPreview = null; // F7+F11+F12: exit book-preview mode when opening a real file
    state.current = { path: filePath, name: file.name, baseDir: file.baseDir, content: file.content };
    els.fileName.textContent = file.name;
    els.fileName.title = filePath;
    // A marked file resumes where reading stopped; anything else opens at the top.
    // Applied by onPreviewLoad once the new srcdoc has rendered.
    const mark = api.marks.find(state.marks, filePath);
    state.pendingRestore = mark && (mark.headingId || mark.scroll) ? { headingId: mark.headingId, scroll: mark.scroll } : null;
    rerenderCurrent();
    updatePreview();
    highlightActive();
    updateMarkBtn();
  } catch (err) {
    toast('Could not open file: ' + (err && err.message ? err.message : err));
  }
}

async function reloadCurrent() {
  if (!state.current) return;
  try {
    const file = await api.readFile(state.current.path);
    state.current.content = file.content;
    rerenderCurrent();
    updatePreview();
  } catch (_) {
    /* file may have been deleted */
  }
}

async function exportPdf() {
  if (exporting) return;
  if (!state.current || !state.rendered) return;
  exporting = true;
  els.exportBtn.disabled = true;
  els.exportBtn.textContent = 'Exporting…';
  try {
    const meta = { title: deriveTitle(), toc: state.rendered.toc };
    const defaultName = state.current.name.replace(/\.[^.]+$/, '') + '.pdf';
    const res = await api.exportPdf({ contentHtml: state.rendered.html, opts: state.opts, meta, defaultName });
    if (res && res.ok) {
      toast('PDF saved', 'Reveal in Finder', () => api.showItemInFolder(res.path));
    } else if (res && res.canceled) {
      /* user cancelled the save dialog — no message */
    } else {
      toast('Export failed: ' + ((res && res.error) || 'unknown error'));
    }
  } catch (err) {
    toast('Export failed: ' + (err && err.message ? err.message : err));
  } finally {
    exporting = false;
    els.exportBtn.textContent = 'Export PDF';
    els.exportBtn.disabled = !state.current;
  }
}

// ---------- Document Navigator ----------

// Build (or rebuild) the heading-outline list from state.rendered.toc.
// Called after every render so the list always reflects the current document.
function buildDocNav() {
  els.docNavList.innerHTML = '';
  // Reset progress bar; the new load event will recalculate it after srcdoc loads.
  els.readingProgressBar.style.width = '0%';

  // F7+F11+F12: when in book-preview mode, suppress the stale single-doc outline.
  if (state.bookPreview) {
    const hint = document.createElement('div');
    hint.className = 'doc-nav-empty';
    hint.textContent = 'Book preview — no single-doc outline.';
    els.docNavList.appendChild(hint);
    return;
  }

  const toc = state.rendered && state.rendered.toc;
  if (!toc || !toc.length) {
    const hint = document.createElement('div');
    hint.className = 'doc-nav-empty';
    hint.textContent = state.rendered ? 'No headings in this document.' : 'No document open.';
    els.docNavList.appendChild(hint);
    return;
  }

  for (const h of toc) {
    if (!h.id || !h.text) continue;
    const item = document.createElement('div');
    item.className = 'doc-nav-item';
    // Indent increases with heading depth: h1 = 8px, h2 = 20px, h3 = 32px, …
    item.style.paddingLeft = (h.level - 1) * 12 + 8 + 'px';
    item.dataset.slug = h.id;
    item.textContent = h.text;
    item.title = h.text; // tooltip in case text is truncated
    item.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      scrollPreviewToSlug(h.id);
    });
    els.docNavList.appendChild(item);
  }
}

// Scroll the preview iframe to the heading element with the given id.
function scrollPreviewToSlug(slug) {
  try {
    const doc = els.preview.contentDocument;
    const el = doc && doc.getElementById(slug);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (_) {
    /* iframe may be mid-reload */
  }
}

// Where the reader currently is in the preview: { scrollY, ratio, activeSlug }, or null when
// the iframe is not readable. Shared by the outline/progress UI and by the stored reading
// position of a marked file, so both always agree on "here".
function measurePreviewPosition() {
  try {
    const win = els.preview.contentWindow;
    const doc = els.preview.contentDocument;
    if (!win || !doc) return null;

    const scrollY = win.scrollY || 0;
    const scrollH = doc.documentElement.scrollHeight || 0;
    const clientH = doc.documentElement.clientHeight || 0;
    const max = scrollH - clientH;
    const ratio = max > 0 ? Math.min(1, Math.max(0, scrollY / max)) : 0;

    // Active heading = the last heading (in document order) whose top edge is at or
    // above a small threshold from the viewport top (meaning it has scrolled into view).
    const toc = (state.rendered && state.rendered.toc) || [];
    const THRESHOLD = 10; // px
    let activeSlug = null;
    for (const h of toc) {
      if (!h.id) continue;
      const el = doc.getElementById(h.id);
      if (!el) continue;
      if (el.getBoundingClientRect().top <= THRESHOLD) activeSlug = h.id;
    }
    return { scrollY: scrollY, ratio: ratio, activeSlug: activeSlug };
  } catch (_) {
    return null; // iframe may be mid-reload or cross-origin
  }
}

// Update the active-heading highlight and reading-progress bar from the iframe's current
// scroll position. Runs on every (throttled) scroll event inside the preview.
function updateDocNavActive() {
  const pos = measurePreviewPosition();
  if (!pos) return;
  els.readingProgressBar.style.width = pos.ratio * 100 + '%';

  // Apply/remove .active on matching .doc-nav-item rows; scroll the active one into view.
  let activeItem = null;
  els.docNavList.querySelectorAll('.doc-nav-item').forEach((item) => {
    const isActive = item.dataset.slug === pos.activeSlug;
    item.classList.toggle('active', isActive);
    if (isActive) activeItem = item;
  });
  if (activeItem) activeItem.scrollIntoView({ block: 'nearest' });

  // The same measurement feeds the mark's stored reading position (no-op unless marked).
  recordReadingPosition(pos.scrollY, pos.ratio, pos.activeSlug);
}

// Attached ONCE (in init) to the preview iframe's load event. Every time the srcdoc
// reloads (new document or option change) this re-hooks the scroll listener and seeds
// the initial active/progress state.
function onPreviewLoad() {
  try {
    const win = els.preview.contentWindow;
    if (!win) return;
    // Throttle with rAF so layout reads don't pile up during fast scrolling.
    let rafPending = false;
    win.addEventListener('scroll', () => {
      if (rafPending) return;
      rafPending = true;
      win.requestAnimationFrame(() => {
        rafPending = false;
        updateDocNavActive();
      });
    }, { passive: true });
    // Resume a marked file before measuring, so the outline and progress bar reflect the
    // restored position rather than the top of the document.
    applyPendingRestore();
    // Seed the initial state once the document is loaded.
    updateDocNavActive();
  } catch (_) {
    /* cross-origin or destroyed window */
  }
}

// ---------- Toast ----------

let toastTimer = null;
function toast(msg, actionLabel, actionFn) {
  els.toast.innerHTML = '';
  els.toast.appendChild(document.createTextNode(msg));
  if (actionLabel && actionFn) {
    const a = document.createElement('a');
    a.textContent = actionLabel;
    a.addEventListener('click', actionFn);
    els.toast.appendChild(a);
  }
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), 4200);
}

// ---------- Wiring ----------

function onOptChange() {
  readOptsFromUI();
  updatePreview(true); // styling-only change — keep the reading position
}

function init() {
  populateSelects();
  loadOpts();
  applyOptsToUI();

  els.openBtn.addEventListener('click', addProject);
  els.addProjectBtn.addEventListener('click', addProject);
  els.exportBtn.addEventListener('click', exportPdf);

  // --- Collapse all / marked files ---
  // mousedown, like every other sidebar control: a click would be swallowed while the
  // preview iframe holds focus.
  els.collapseAllBtn.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    toggleCollapseAll();
  });
  els.markBtn.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || !state.current) return;
    toggleMarkFor(state.current.path, state.current.name);
  });
  renderMarks();
  updateMarkBtn();
  updateCollapseAllBtn();

  for (const id of ['theme', 'font', 'fontSize', 'lineHeight', 'paper', 'margin', 'showToc', 'showCover', 'showPageNumbers']) {
    els[id].addEventListener('change', onOptChange);
  }

  // --- File search ---
  els.searchInput.addEventListener('input', performSearch);
  els.searchInput.addEventListener('keydown', (e) => {
    // Don't act on keys that are part of an IME composition (e.g. Vietnamese/CJK input): an
    // Enter that commits a composition must not be hijacked to open a file.
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      moveSelection(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      moveSelection(-1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      openSelected();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (els.searchInput.value) clearSearch();
      else els.searchInput.blur();
    }
  });
  els.searchClear.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault(); // keep focus in the input rather than moving it to the button
    clearSearch();
    els.searchInput.focus();
  });
  const focusSearch = () => {
    els.searchInput.focus();
    els.searchInput.select();
  };
  // ⌘F (Cmd only) from within the page. Gate on metaKey, NOT Ctrl: on macOS Ctrl+F is the
  // standard caret-forward binding inside text fields, so we leave it alone. The "Find File…"
  // menu accelerator (CmdOrCtrl+F) covers Windows/Linux and the case where the preview iframe
  // holds focus (iframe key events don't bubble to this document).
  document.addEventListener('keydown', (e) => {
    if (e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 'f' || e.key === 'F')) {
      e.preventDefault();
      focusSearch();
    }
  });
  api.onMenuSearch(focusSearch);

  api.onTreeChanged((root) => refreshProject(root));
  api.onFileChanged((p) => {
    if (state.current && p === state.current.path) reloadCurrent();
  });
  api.onFileRemoved((p) => {
    if (state.current && p === state.current.path) {
      state.current = null;
      state.rendered = null;
      els.fileName.textContent = '';
      els.fileName.title = '';
      updatePreview();
      highlightActive();
      updateMarkBtn();
      toast('The open file was removed.');
    }
  });
  api.onMenuOpenFolder(() => addProject());
  api.onMenuExport(() => exportPdf());

  // --- Content search mode toggle ---
  // F17: aria-pressed is toggled on each switch to reflect the active mode for assistive tech.
  // mousedown is kept (not click) so the handler fires before iframe-focus swallows the event,
  // matching the pattern used by all other sidebar interactive elements.
  els.searchModeFile.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    state.search.mode = 'file';
    els.searchModeFile.classList.add('active');
    els.searchModeContent.classList.remove('active');
    els.searchModeFile.setAttribute('aria-pressed', 'true');
    els.searchModeContent.setAttribute('aria-pressed', 'false');
    els.searchInput.placeholder = 'Search files…  (⌘F)';
    performSearch();
  });
  els.searchModeContent.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    state.search.mode = 'content';
    els.searchModeContent.classList.add('active');
    els.searchModeFile.classList.remove('active');
    els.searchModeContent.setAttribute('aria-pressed', 'true');
    els.searchModeFile.setAttribute('aria-pressed', 'false');
    els.searchInput.placeholder = 'Search in files…  (⌘F)';
    performSearch();
  });

  // --- Document Navigator ---
  // Persistent load listener: re-hooks the scroll tracker every time the srcdoc changes.
  els.preview.addEventListener('load', onPreviewLoad);
  // Apply stored visibility preference before any content loads.
  if (!state.docNavVisible) els.docNav.classList.add('hidden');
  els.outlineBtn.setAttribute('aria-pressed', state.docNavVisible ? 'true' : 'false');
  // mousedown keeps parity with all other sidebar interactive elements.
  els.outlineBtn.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    state.docNavVisible = !state.docNavVisible;
    els.docNav.classList.toggle('hidden', !state.docNavVisible);
    localStorage.setItem('markview.outline', state.docNavVisible ? 'true' : 'false');
    els.outlineBtn.setAttribute('aria-pressed', state.docNavVisible ? 'true' : 'false');
  });

  // Reopen all previously-open projects on launch.
  restoreProjects();
}

init();

// ============================================================
// AI Context Pack (appended; APPEND-ONLY; does not modify any existing code above)
// Why appended here: all new els/state/handlers live in a single isolated block so
// the parallel agent owning main/preload can be merged without conflicts.
// ============================================================

// ---- New element refs (mutate the existing `const els` object; binding stays fixed) ----
els.aiBtn            = document.getElementById('aiBtn');
els.aiModal          = document.getElementById('aiModal');
els.aiClose          = document.getElementById('aiClose');
// Tab buttons
els.aiTabPack        = document.getElementById('aiTabPack');
els.aiTabAsk         = document.getElementById('aiTabAsk');
els.aiTabKeys        = document.getElementById('aiTabKeys');
// Panels
els.aiPanelPack      = document.getElementById('aiPanelPack');
els.aiPanelAsk       = document.getElementById('aiPanelAsk');
els.aiPanelKeys      = document.getElementById('aiPanelKeys');
// PACK controls
els.aiPackList       = document.getElementById('aiPackList');
els.aiPackTotal      = document.getElementById('aiPackTotal');
els.aiManifest       = document.getElementById('aiManifest');
els.aiAddFile        = document.getElementById('aiAddFile');
els.aiCopyPack       = document.getElementById('aiCopyPack');
els.aiSavePack       = document.getElementById('aiSavePack');
// ASK AI controls
els.aiProvider       = document.getElementById('aiProvider');
els.aiModel          = document.getElementById('aiModel');
els.aiPrompt         = document.getElementById('aiPrompt');
els.aiSend           = document.getElementById('aiSend');
els.aiResponse       = document.getElementById('aiResponse');
els.aiCopyResponse   = document.getElementById('aiCopyResponse');
els.aiQuickSummarize = document.getElementById('aiQuickSummarize');
els.aiQuickHandoff   = document.getElementById('aiQuickHandoff');
// KEYS inputs and status dots
els.aiKeyAnthropic     = document.getElementById('aiKeyAnthropic');
els.aiKeyOpenai        = document.getElementById('aiKeyOpenai');
els.aiKeyGemini        = document.getElementById('aiKeyGemini');
els.aiKeyDotAnthropic  = document.getElementById('aiKeyDotAnthropic');
els.aiKeyDotOpenai     = document.getElementById('aiKeyDotOpenai');
els.aiKeyDotGemini     = document.getElementById('aiKeyDotGemini');
// Claude-specific extra inputs and the Ask-AI editable model combobox
els.aiUrlAnthropic     = document.getElementById('aiUrlAnthropic');
els.aiModelAnthropic   = document.getElementById('aiModelAnthropic');
els.aiModelAsk         = document.getElementById('aiModelAsk');
els.aiModelAskList     = document.getElementById('aiModelAskList');

// ---- New state (add property to existing const state object) ----
state.pack = []; // ordered, deduped array of absolute file paths

// ---- AI localStorage key (provider/model preference) ----
const AI_PREF_KEY = 'markview.ai';

// ---- Per-provider config table (used to wire KEYS panel buttons generically) ----
const AI_KEY_PROVIDERS = [
  { id: 'anthropic', inputId: 'aiKeyAnthropic', dotId: 'aiKeyDotAnthropic' },
  { id: 'openai',    inputId: 'aiKeyOpenai',    dotId: 'aiKeyDotOpenai'    },
  { id: 'gemini',    inputId: 'aiKeyGemini',    dotId: 'aiKeyDotGemini'    },
];

// ---- Drag-to-reorder state (module-level inside the IIFE) ----
let aiDragPath = null;

// ---- Token formatter (mirrors shared/tokenEstimate.js formatTokens; can't import in renderer) ----
function formatAiTokens(n) {
  if (!n || n < 1000) return '~' + (n || 0);
  const k = n / 1000;
  if (n < 10000) return '~' + k.toFixed(1) + 'k';
  return '~' + Math.round(k) + 'k';
}

// ---- Tab switching ----
// Shows the named panel and marks the matching tab button as active.
function switchAiTab(name) {
  [els.aiTabPack, els.aiTabAsk, els.aiTabKeys].forEach((btn) => {
    if (!btn) return;
    const active = btn.dataset.tab === name;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  [els.aiPanelPack, els.aiPanelAsk, els.aiPanelKeys].forEach((panel) => {
    if (!panel) return;
    panel.classList.toggle('hidden', panel.dataset.panel !== name);
  });
  // Loading key status on Keys tab open ensures dots are always fresh.
  if (name === 'keys') loadKeyStatus();
}

// ---- Pack list rendering ----
// files = [{path, name, tokens}] returned by api.buildPack.
// Each row is draggable so the user can reorder without touching the keyboard.
function renderPackList(files) {
  els.aiPackList.innerHTML = '';
  if (!files || !files.length) {
    const hint = document.createElement('div');
    hint.className = 'ai-pack-empty';
    hint.textContent = 'No files in the pack. Add the current file or right-click a file in the tree.';
    els.aiPackList.appendChild(hint);
    return;
  }
  files.forEach((f) => {
    const row = document.createElement('div');
    row.className = 'ai-pack-row';
    row.draggable = true;
    row.dataset.path = f.path;
    row.tabIndex = 0; // F16: make row focusable for keyboard reorder

    const grip = document.createElement('span');
    grip.className = 'ai-pack-grip';
    grip.textContent = '⠿';
    grip.setAttribute('aria-hidden', 'true');

    const nameEl = document.createElement('span');
    nameEl.className = 'ai-pack-row-name';
    nameEl.textContent = f.name;
    nameEl.title = f.path;

    const chip = document.createElement('span');
    chip.className = 'ai-token-chip';
    chip.textContent = formatAiTokens(f.tokens);
    chip.setAttribute('aria-label', 'approximately ' + f.tokens + ' tokens'); // F25

    const removeBtn = document.createElement('button');
    removeBtn.className = 'ai-pack-remove';
    removeBtn.textContent = '×';
    removeBtn.title = 'Remove from pack';
    removeBtn.setAttribute('aria-label', 'Remove ' + f.name + ' from pack'); // F22
    removeBtn.addEventListener('click', () => removePack(f.path));

    row.append(grip, nameEl, chip, removeBtn);

    // F16: ArrowUp/ArrowDown on the row itself (not an inner control) reorders within state.pack.
    row.addEventListener('keydown', (e) => {
      if (e.target !== row) return; // only when the row itself has focus
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      const idx = state.pack.indexOf(f.path);
      if (idx === -1) return;
      const newIdx = e.key === 'ArrowUp' ? idx - 1 : idx + 1;
      if (newIdx < 0 || newIdx >= state.pack.length) return;
      state.pack.splice(idx, 1);
      state.pack.splice(newIdx, 0, f.path);
      refreshPack().then(() => {
        const movedRows = els.aiPackList.querySelectorAll('.ai-pack-row');
        if (movedRows[newIdx]) movedRows[newIdx].focus();
      });
    });

    // HTML5 drag-to-reorder: dragstart records the source path; drop swaps its
    // position in state.pack with the drop target's position.
    row.addEventListener('dragstart', (e) => {
      aiDragPath = f.path;
      e.dataTransfer.effectAllowed = 'move';
    });
    row.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      row.classList.add('drag-over');
    });
    row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      row.classList.remove('drag-over');
      if (!aiDragPath || aiDragPath === f.path) return;
      const fromIdx = state.pack.indexOf(aiDragPath);
      const toIdx = state.pack.indexOf(f.path);
      if (fromIdx === -1 || toIdx === -1) return;
      state.pack.splice(fromIdx, 1);
      // Recalculate target index after splice shifted elements.
      const newTo = state.pack.indexOf(f.path);
      state.pack.splice(newTo, 0, aiDragPath);
      aiDragPath = null;
      refreshPack();
    });

    els.aiPackList.appendChild(row);
  });
}

// Ask main for per-file token counts and re-render the pack list + total.
async function refreshPack() {
  if (typeof api.buildPack !== 'function') {
    els.aiPackTotal.textContent = '~0 tokens';
    renderPackList([]);
    return;
  }
  if (!state.pack.length) {
    els.aiPackTotal.textContent = '~0 tokens';
    renderPackList([]);
    return;
  }
  try {
    const result = await api.buildPack({
      files: state.pack.map((p) => ({ path: p })),
      includeManifest: !!(els.aiManifest && els.aiManifest.checked),
    });
    if (result && result.files) {
      renderPackList(result.files);
      els.aiPackTotal.textContent = formatAiTokens(result.totalTokens) + ' tokens total';
    }
  } catch (err) {
    toast('Pack error: ' + (err && err.message ? err.message : String(err)));
  }
}

// Add filePath to state.pack (deduped). No-op if already present.
function addPathToPack(filePath) {
  if (!filePath) return;
  if (!state.pack.includes(filePath)) {
    state.pack.push(filePath);
    refreshPack();
  }
}

// Drop filePath from state.pack and refresh the list.
function removePack(filePath) {
  const idx = state.pack.indexOf(filePath);
  if (idx !== -1) {
    state.pack.splice(idx, 1);
    refreshPack();
  }
}

// ---- Provider / model selects ----
// Populates the aiProvider <select> from api.aiProviders (exposed by the parallel preload agent).
// Falls back to an empty array so the UI doesn't crash if that bridge isn't wired yet.
function populateAiProviders() {
  const providers = (typeof api.aiProviders !== 'undefined' ? api.aiProviders : null) || [];
  els.aiProvider.innerHTML = '';
  providers.forEach((p) => {
    els.aiProvider.add(new Option(p.label, p.id));
  });

  // Restore last-used provider from localStorage.
  let pref = {};
  try { pref = JSON.parse(localStorage.getItem(AI_PREF_KEY) || '{}'); } catch (_) {}
  if (pref.provider && Array.from(els.aiProvider.options).some((o) => o.value === pref.provider)) {
    els.aiProvider.value = pref.provider;
  }

  populateAiModels();
  applyProviderVisibility(); // async fire-and-forget: hide model select for Anthropic
}

// Rebuild the model <select> for the currently-chosen provider.
function populateAiModels() {
  const providers = (typeof api.aiProviders !== 'undefined' ? api.aiProviders : null) || [];
  const pid = els.aiProvider.value;
  const prov = providers.find((p) => p.id === pid);
  els.aiModel.innerHTML = '';
  if (prov && prov.models) {
    prov.models.forEach((m) => {
      // models can be plain strings or {id, label} objects.
      const id    = typeof m === 'string' ? m : m.id;
      const label = typeof m === 'string' ? m : (m.label || m.id);
      els.aiModel.add(new Option(label, id));
    });
    let pref = {};
    try { pref = JSON.parse(localStorage.getItem(AI_PREF_KEY) || '{}'); } catch (_) {}
    if (pref.model && pref.provider === pid && Array.from(els.aiModel.options).some((o) => o.value === pref.model)) {
      els.aiModel.value = pref.model;
    } else if (prov.defaultModel) {
      els.aiModel.value = prov.defaultModel;
    }
  }
}

// Persist the chosen provider/model so it survives reopens. Claude reads from the editable
// combobox; the other providers read from the fixed <select>.
function saveAiPref() {
  const provider = els.aiProvider.value;
  const model = (provider === 'anthropic')
    ? (els.aiModelAsk ? els.aiModelAsk.value.trim() : '')
    : (els.aiModel ? els.aiModel.value : '');
  localStorage.setItem(AI_PREF_KEY, JSON.stringify({ provider, model }));
}

// ---- Copy / Save pack markdown ----
async function copyPack() {
  if (!state.pack.length) { toast('Pack is empty.'); return; }
  if (typeof api.buildPack !== 'function') { toast('AI Pack not available.'); return; }
  try {
    const result = await api.buildPack({
      files: state.pack.map((p) => ({ path: p })),
      includeManifest: !!(els.aiManifest && els.aiManifest.checked),
    });
    await navigator.clipboard.writeText(result.markdown || '');
    toast('Context pack copied to clipboard.');
  } catch (err) {
    toast('Copy failed: ' + (err && err.message ? err.message : String(err)));
  }
}

async function savePack() {
  if (!state.pack.length) { toast('Pack is empty.'); return; }
  if (typeof api.buildPack !== 'function') { toast('AI Pack not available.'); return; }
  try {
    const result = await api.buildPack({
      files: state.pack.map((p) => ({ path: p })),
      includeManifest: !!(els.aiManifest && els.aiManifest.checked),
    });
    // Download via a temporary Blob URL — no main-process IPC needed; no network request.
    const blob = new Blob([result.markdown || ''], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'context-pack.md';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast('Saved context-pack.md');
  } catch (err) {
    toast('Save failed: ' + (err && err.message ? err.message : String(err)));
  }
}

// ---- Ask AI: Send ----
async function sendAiRequest() {
  const prompt = els.aiPrompt.value.trim();
  if (!prompt) { toast('Enter a question first.'); return; }
  if (typeof api.callAi !== 'function') { toast('AI not available.'); return; }

  els.aiSend.disabled = true;
  els.aiSend.setAttribute('aria-busy', 'true'); // F24: announce in-flight state to assistive tech
  els.aiSend.textContent = 'Calling…';
  els.aiResponse.textContent = '';
  if (els.aiCopyResponse) els.aiCopyResponse.classList.add('hidden');

  try {
    // Use the current pack as the system context (empty string if pack is empty).
    let systemCtx = '';
    if (state.pack.length && typeof api.buildPack === 'function') {
      const result = await api.buildPack({
        files: state.pack.map((p) => ({ path: p })),
        includeManifest: !!(els.aiManifest && els.aiManifest.checked),
      });
      systemCtx = (result && result.markdown) || '';
    }

    // Claude: send the model picked in the editable combobox. If left empty, main falls back
    // to the stored Keys config model, then the provider default.
    const isAnthropicSend = els.aiProvider && els.aiProvider.value === 'anthropic';
    const resp = await api.callAi({
      provider: els.aiProvider.value,
      model:    isAnthropicSend
        ? (els.aiModelAsk ? els.aiModelAsk.value.trim() : '')
        : (els.aiModel ? els.aiModel.value : ''),
      system:   systemCtx,
      prompt:   prompt,
    });

    if (resp && resp.ok) {
      els.aiResponse.textContent = resp.text || '';
      if (els.aiCopyResponse) els.aiCopyResponse.classList.remove('hidden');
    } else {
      els.aiResponse.textContent = 'Error: ' + ((resp && resp.error) || 'Unknown error');
    }
  } catch (err) {
    els.aiResponse.textContent = 'Error: ' + (err && err.message ? err.message : String(err));
  } finally {
    els.aiSend.disabled = false;
    els.aiSend.removeAttribute('aria-busy'); // F24: request complete
    els.aiSend.textContent = 'Send';
  }
}

// ---- Keys management ----
// Update a status-dot element: green with title 'saved', grey with title 'not set'.
// F20: also sets role='img' and aria-label so the state isn't communicated by color alone.
function setKeyDot(dotEl, saved) {
  if (!dotEl) return;
  dotEl.textContent = '●';
  dotEl.title = saved ? 'saved' : 'not set';
  dotEl.classList.toggle('ai-key-dot-saved', saved);
  dotEl.classList.toggle('ai-key-dot-unset', !saved);
  dotEl.setAttribute('role', 'img');
  // Derive a human-readable provider name from the element id.
  const providerNames = { aiKeyDotAnthropic: 'Claude', aiKeyDotOpenai: 'OpenAI', aiKeyDotGemini: 'Gemini' };
  const name = providerNames[dotEl.id] || 'Key';
  dotEl.setAttribute('aria-label', name + ' key ' + (saved ? 'saved' : 'not set'));
}

// Called when Keys tab opens; calls api.listAiKeys() to set all dots at once.
// For Anthropic, also calls api.getConfig to prefill the URL/model inputs and use
// hasToken (the authoritative source) for its dot.
async function loadKeyStatus() {
  if (typeof api.listAiKeys !== 'function') return;
  try {
    const res = await api.listAiKeys();
    if (res && res.providers) {
      for (const p of AI_KEY_PROVIDERS) {
        setKeyDot(document.getElementById(p.dotId), !!res.providers[p.id]);
      }
    }
  } catch (_) { /* ignore; dots stay at their previous state */ }
  // Prefill Anthropic URL + model from stored config; override its dot with hasToken.
  if (typeof api.getConfig === 'function') {
    try {
      const cfg = await api.getConfig('anthropic');
      if (cfg) {
        if (els.aiUrlAnthropic)   els.aiUrlAnthropic.value   = cfg.url   || '';
        if (els.aiModelAnthropic) els.aiModelAnthropic.value = cfg.model || '';
        setKeyDot(els.aiKeyDotAnthropic, !!cfg.hasToken);
      }
    } catch (_) { /* ignore */ }
  }
}

// Save a key: call api.saveAiKey, then re-check via api.hasAiKey to confirm.
// F2: reads res.encrypted; if explicitly false (safeStorage unavailable), toasts a caveat.
async function saveKey(provider, inputEl, dotEl) {
  const val = inputEl.value.trim();
  if (!val) { toast('Enter a key first.'); return; }
  if (typeof api.saveAiKey !== 'function') { toast('AI not available.'); return; }
  try {
    const res = await api.saveAiKey(provider, val);
    if (res && res.ok) {
      inputEl.value = ''; // clear the field — never display a stored key
      // Re-check actual stored status so the dot reflects ground truth.
      if (typeof api.hasAiKey === 'function') {
        const check = await api.hasAiKey(provider);
        setKeyDot(dotEl, !!(check && check.has));
      } else {
        setKeyDot(dotEl, true);
      }
      if (res.encrypted === false) {
        toast('Key saved, but OS encryption is unavailable — stored locally without encryption.');
      } else {
        toast('Key saved.');
      }
    } else {
      toast('Failed to save key.');
    }
  } catch (err) {
    toast('Failed to save key: ' + (err && err.message ? err.message : String(err)));
  }
}

// Clear a key: call api.deleteAiKey, then update the dot.
async function clearKey(provider, dotEl) {
  if (typeof api.deleteAiKey !== 'function') { toast('AI not available.'); return; }
  try {
    await api.deleteAiKey(provider);
    setKeyDot(dotEl, false);
    toast('Key cleared.');
  } catch (err) {
    toast('Failed to clear key: ' + (err && err.message ? err.message : String(err)));
  }
}

// Save anthropic config: calls api.saveConfig with all three fields (url + token + model).
// The token is cleared from the input on success; url/model stay for reference.
// If a non-empty token was submitted and the response is ok, the dot flips to saved.
async function saveAnthropicConfig() {
  const tokenInput = els.aiKeyAnthropic;
  const urlInput   = els.aiUrlAnthropic;
  const modelInput = els.aiModelAnthropic;
  const dotEl      = els.aiKeyDotAnthropic;
  const token = tokenInput ? tokenInput.value.trim() : '';
  const url   = urlInput   ? urlInput.value.trim()   : '';
  const model = modelInput ? modelInput.value.trim()  : '';
  if (typeof api.saveConfig !== 'function') { toast('AI not available.'); return; }
  try {
    const res = await api.saveConfig({ provider: 'anthropic', token, url, model });
    if (res && res.ok) {
      if (tokenInput) tokenInput.value = ''; // never display stored token
      if (token) setKeyDot(dotEl, true); // token was submitted and main confirmed ok
      if (res.encrypted === false) {
        toast('Saved. Note: OS encryption unavailable — token stored without encryption.');
      } else {
        toast('Saved.');
      }
    } else {
      toast('Failed to save Claude config.');
    }
  } catch (err) {
    toast('Failed to save: ' + (err && err.message ? err.message : String(err)));
  }
}

// Clear anthropic config: deletes the stored entry and clears the url/model inputs.
async function clearAnthropicConfig() {
  const dotEl = els.aiKeyDotAnthropic;
  if (typeof api.deleteAiKey !== 'function') { toast('AI not available.'); return; }
  try {
    await api.deleteAiKey('anthropic');
    setKeyDot(dotEl, false);
    if (els.aiUrlAnthropic)   els.aiUrlAnthropic.value   = '';
    if (els.aiModelAnthropic) els.aiModelAnthropic.value = '';
    toast('Claude config cleared.');
  } catch (err) {
    toast('Failed to clear: ' + (err && err.message ? err.message : String(err)));
  }
}

// Fill the Claude model datalist with the built-in model ids as suggestions. The input
// stays free-text so custom gateways (which accept arbitrary model names) still work.
function populateAnthropicModelOptions() {
  if (!els.aiModelAskList) return;
  const providers = (typeof api.aiProviders !== 'undefined' ? api.aiProviders : null) || [];
  const prov = providers.find((p) => p.id === 'anthropic');
  els.aiModelAskList.innerHTML = '';
  if (prov && prov.models) {
    prov.models.forEach((m) => {
      const id = typeof m === 'string' ? m : m.id;
      const opt = document.createElement('option');
      opt.value = id;
      els.aiModelAskList.appendChild(opt);
    });
  }
}

// Toggle the model control for the selected provider. OpenAI/Gemini use the fixed <select>;
// Claude uses an editable combobox prefilled from (remembered choice → Keys config → default).
async function applyProviderVisibility() {
  const isAnthropic = els.aiProvider && els.aiProvider.value === 'anthropic';
  if (els.aiModel) {
    els.aiModel.classList.toggle('hidden', isAnthropic);
    els.aiModel.disabled = !!isAnthropic;
  }
  if (els.aiModelAsk) {
    els.aiModelAsk.classList.toggle('hidden', !isAnthropic);
    els.aiModelAsk.disabled = !isAnthropic;
    if (isAnthropic) {
      populateAnthropicModelOptions();
      // Prefill priority: remembered Ask-AI choice → saved Keys config → provider default.
      let pref = {};
      try { pref = JSON.parse(localStorage.getItem(AI_PREF_KEY) || '{}'); } catch (_) {}
      let model = (pref.provider === 'anthropic' && pref.model) ? pref.model : '';
      if (!model && typeof api.getConfig === 'function') {
        try {
          const cfg = await api.getConfig('anthropic');
          model = (cfg && cfg.model) || '';
        } catch (_) {}
      }
      if (!model) {
        const providers = (typeof api.aiProviders !== 'undefined' ? api.aiProviders : null) || [];
        const prov = providers.find((p) => p.id === 'anthropic');
        model = (prov && prov.defaultModel) || 'claude-sonnet-4-6';
      }
      els.aiModelAsk.value = model;
    }
  }
}

// ---- Modal open / close ----
function openAiModal() {
  if (!els.aiModal) return;
  // Always open on the PACK tab so the user sees the current pack state first.
  switchAiTab('pack');
  refreshPack();
  els.aiModal.showModal();
}

function closeAiModal() {
  if (els.aiModal && els.aiModal.open) els.aiModal.close();
}

// ---- initAi: wire all AI UI events ----
// Called once after init() so all DOM elements are guaranteed to exist.
function initAi() {
  if (!els.aiBtn || !els.aiModal) return; // safety: elements not in DOM

  // Populate provider/model selects from the preload-exposed api.aiProviders list.
  populateAiProviders();

  // Toolbar button opens the modal.
  els.aiBtn.addEventListener('click', openAiModal);

  // Close button and Escape key (the dialog 'cancel' event fires on Esc).
  if (els.aiClose) els.aiClose.addEventListener('click', closeAiModal);
  els.aiModal.addEventListener('cancel', (e) => { e.preventDefault(); closeAiModal(); });
  // Clicking the backdrop (the dialog element itself, not its inner content) also closes.
  els.aiModal.addEventListener('click', (e) => {
    if (e.target === els.aiModal) closeAiModal();
  });

  // Tab buttons.
  [els.aiTabPack, els.aiTabAsk, els.aiTabKeys].forEach((btn) => {
    if (!btn) return;
    btn.addEventListener('click', () => switchAiTab(btn.dataset.tab));
  });

  // F19: ArrowLeft/ArrowRight key navigation on the AI tab list.
  const aiTabsEl = els.aiModal && els.aiModal.querySelector('.ai-tabs');
  if (aiTabsEl) {
    aiTabsEl.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const tabs = [els.aiTabPack, els.aiTabAsk, els.aiTabKeys].filter(Boolean);
      const currentIdx = tabs.indexOf(document.activeElement);
      if (currentIdx === -1) return;
      e.preventDefault();
      const newIdx = e.key === 'ArrowRight'
        ? (currentIdx + 1) % tabs.length
        : (currentIdx - 1 + tabs.length) % tabs.length;
      tabs[newIdx].focus();
      switchAiTab(tabs[newIdx].dataset.tab);
    });
  }

  // PACK panel.
  if (els.aiAddFile) {
    els.aiAddFile.addEventListener('click', () => {
      if (!state.current) { toast('No file open. Open a Markdown file first.'); return; }
      addPathToPack(state.current.path);
    });
  }
  if (els.aiManifest) els.aiManifest.addEventListener('change', refreshPack);
  if (els.aiCopyPack) els.aiCopyPack.addEventListener('click', copyPack);
  if (els.aiSavePack) els.aiSavePack.addEventListener('click', savePack);

  // ASK AI panel.
  if (els.aiProvider) {
    els.aiProvider.addEventListener('change', () => {
      populateAiModels();
      saveAiPref();
      applyProviderVisibility(); // async fire-and-forget: toggle model select/note
    });
  }
  if (els.aiModel) els.aiModel.addEventListener('change', saveAiPref);
  if (els.aiModelAsk) els.aiModelAsk.addEventListener('change', saveAiPref);
  if (els.aiSend) els.aiSend.addEventListener('click', sendAiRequest);
  if (els.aiCopyResponse) {
    els.aiCopyResponse.addEventListener('click', () => {
      const text = els.aiResponse ? els.aiResponse.textContent : '';
      if (text) {
        navigator.clipboard.writeText(text).catch(() => {});
        toast('Response copied.');
      }
    });
  }
  if (els.aiQuickSummarize) {
    els.aiQuickSummarize.addEventListener('click', () => {
      if (els.aiPrompt) els.aiPrompt.value = 'Summarize the key content of these files. What are the main points?';
    });
  }
  if (els.aiQuickHandoff) {
    els.aiQuickHandoff.addEventListener('click', () => {
      if (els.aiPrompt) {
        els.aiPrompt.value =
          'Based on these files, give me a handoff summary with:\n' +
          '- Completed: what is done\n' +
          '- In Progress: what is being worked on\n' +
          '- Next Steps: what should be done next';
      }
    });
  }

  // KEYS panel: wire Save and Clear buttons generically using data-provider.
  // Anthropic has three inputs (URL, Token, Model) and is wired separately below.
  document.querySelectorAll('.ai-key-save-btn').forEach((btn) => {
    const provider = btn.dataset.provider;
    if (provider === 'anthropic') return; // handled by saveAnthropicConfig below
    const cfg = AI_KEY_PROVIDERS.find((p) => p.id === provider);
    if (!cfg) return;
    const inputEl = document.getElementById(cfg.inputId);
    const dotEl   = document.getElementById(cfg.dotId);
    if (!inputEl || !dotEl) return;
    btn.addEventListener('click', () => saveKey(provider, inputEl, dotEl));
  });
  document.querySelectorAll('.ai-key-clear-btn').forEach((btn) => {
    const provider = btn.dataset.provider;
    if (provider === 'anthropic') return; // handled by clearAnthropicConfig below
    const cfg = AI_KEY_PROVIDERS.find((p) => p.id === provider);
    if (!cfg) return;
    const dotEl = document.getElementById(cfg.dotId);
    if (!dotEl) return;
    btn.addEventListener('click', () => clearKey(provider, dotEl));
  });
  // Anthropic Save/Clear: three-field handlers (URL + Token + Model).
  const anthropicSaveBtn = document.querySelector('.ai-key-save-btn[data-provider="anthropic"]');
  if (anthropicSaveBtn) anthropicSaveBtn.addEventListener('click', saveAnthropicConfig);
  const anthropicClearBtn = document.querySelector('.ai-key-clear-btn[data-provider="anthropic"]');
  if (anthropicClearBtn) anthropicClearBtn.addEventListener('click', clearAnthropicConfig);

  // Right-click any file-tree row to add it directly to the pack (event delegation;
  // no modification to makeNode needed).
  els.tree.addEventListener('contextmenu', (e) => {
    const row = e.target.closest('.node-row[data-type="file"]');
    if (!row || !row.dataset.path) return;
    e.preventDefault();
    addPathToPack(row.dataset.path);
    toast('Added to AI Pack.');
  });
}

initAi();

// ============================================================
// Documentation Book Export (appended; APPEND-ONLY; does not modify any existing code above)
// Why appended: all book els/state/handlers live in an isolated block so the parallel
// agent owning main/preload can be merged without conflicts.
// ============================================================

// ---- New element refs (mutate the existing `const els` object) ----
els.bookBtn          = document.getElementById('bookBtn');
els.bookModal        = document.getElementById('bookModal');
els.bookClose        = document.getElementById('bookClose');
els.bookPicker       = document.getElementById('bookPicker');
els.bookSelected     = document.getElementById('bookSelected');
els.bookCoverTitle   = document.getElementById('bookCoverTitle');
els.bookCoverSubtitle = document.getElementById('bookCoverSubtitle');
els.bookCoverVersion = document.getElementById('bookCoverVersion');
els.bookCoverAuthor  = document.getElementById('bookCoverAuthor');
els.bookCoverDate    = document.getElementById('bookCoverDate');
els.bookCoverLogo    = document.getElementById('bookCoverLogo');
els.bookPreviewBtn   = document.getElementById('bookPreviewBtn');
els.bookExportBtn    = document.getElementById('bookExportBtn');

// ---- New state (add property to existing const state object) ----
state.book = {
  files: [],       // [{ path, title? }] — ordered book contents
  coverLogo: null, // data: URL from FileReader, or null
};

// ---- Drag-to-reorder state for the book selected list ----
let bookDragPath = null;

// ---- Return today's date as an ISO date string (YYYY-MM-DD) ----
function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

// ---- Render the left-side "Available Files" picker ----
// Entries from state.fileIndex grouped by ctx ("project / folder").
// Each row shows a file name with an Add button (disabled when already in the book).
function renderBookPicker() {
  if (!els.bookPicker) return;
  els.bookPicker.innerHTML = '';

  if (!state.fileIndex.length) {
    const hint = document.createElement('div');
    hint.className = 'book-selected-empty';
    hint.textContent = 'No files open. Add a project folder.';
    els.bookPicker.appendChild(hint);
    return;
  }

  // Group entries by their ctx string, preserving insertion order.
  const groups = new Map();
  for (const entry of state.fileIndex) {
    if (!groups.has(entry.ctx)) groups.set(entry.ctx, []);
    groups.get(entry.ctx).push(entry);
  }

  const inBook = new Set(state.book.files.map(function(f) { return f.path; }));

  for (const [ctx, entries] of groups) {
    const groupLabel = document.createElement('div');
    groupLabel.className = 'book-picker-group-label';
    groupLabel.textContent = ctx;
    els.bookPicker.appendChild(groupLabel);

    for (const entry of entries) {
      const already = inBook.has(entry.path);
      const row = document.createElement('div');
      row.className = 'book-picker-row' + (already ? ' in-book' : '');
      row.dataset.path = entry.path;

      const nameEl = document.createElement('span');
      nameEl.className = 'book-picker-row-name';
      nameEl.textContent = entry.name;
      nameEl.title = entry.path;

      const addBtn = document.createElement('button');
      addBtn.className = 'book-picker-add-btn';
      addBtn.textContent = already ? 'Added' : 'Add';
      addBtn.disabled = already;
      addBtn.addEventListener('click', function() {
        if (!inBook.has(entry.path)) addToBook(entry.path);
      });

      row.append(nameEl, addBtn);
      els.bookPicker.appendChild(row);
    }
  }
}

// ---- Render the right-side "Book Contents" ordered list ----
// Each row is HTML5 drag-reorderable; shows name, ctx breadcrumb, and remove ×.
function renderBookSelected() {
  if (!els.bookSelected) return;
  els.bookSelected.innerHTML = '';

  if (!state.book.files.length) {
    const hint = document.createElement('div');
    hint.className = 'book-selected-empty';
    hint.textContent = 'No files selected. Click Add in the Available Files list.';
    els.bookSelected.appendChild(hint);
    return;
  }

  for (const file of state.book.files) {
    const entry = state.fileIndex.find(function(e) { return e.path === file.path; });
    const name = entry ? entry.name : file.path.split('/').pop();
    const ctx  = entry ? entry.ctx  : '';

    const row = document.createElement('div');
    row.className = 'book-selected-row';
    row.draggable = true;
    row.dataset.path = file.path;
    row.tabIndex = 0; // F16: make row focusable for keyboard reorder

    const grip = document.createElement('span');
    grip.className = 'book-row-grip';
    grip.textContent = '⠷'; // braille pattern dots (drag handle)
    grip.setAttribute('aria-hidden', 'true');

    const info = document.createElement('div');
    info.className = 'book-row-info';

    const nameEl = document.createElement('div');
    nameEl.className = 'book-row-name';
    nameEl.textContent = name;
    nameEl.title = file.path;

    const ctxEl = document.createElement('div');
    ctxEl.className = 'book-row-ctx';
    ctxEl.textContent = ctx;

    info.append(nameEl, ctxEl);

    const removeBtn = document.createElement('button');
    removeBtn.className = 'book-row-remove';
    removeBtn.textContent = '×'; // ×
    removeBtn.title = 'Remove from book';
    removeBtn.setAttribute('aria-label', 'Remove ' + name + ' from book'); // F22
    removeBtn.addEventListener('click', function() { removeFromBook(file.path); });

    row.append(grip, info, removeBtn);

    // F16: ArrowUp/ArrowDown on the row itself reorders within state.book.files.
    row.addEventListener('keydown', function(e) {
      if (e.target !== row) return; // only when the row itself has focus, not inner controls
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();
      var idx = state.book.files.findIndex(function(f2) { return f2.path === file.path; });
      if (idx === -1) return;
      var newIdx = e.key === 'ArrowUp' ? idx - 1 : idx + 1;
      if (newIdx < 0 || newIdx >= state.book.files.length) return;
      var moved = state.book.files.splice(idx, 1)[0];
      state.book.files.splice(newIdx, 0, moved);
      renderBookSelected();
      renderBookPicker();
      var movedRows = els.bookSelected.querySelectorAll('.book-selected-row');
      if (movedRows[newIdx]) movedRows[newIdx].focus();
    });

    // HTML5 drag-to-reorder: mirrors the AI pack list drag pattern.
    row.addEventListener('dragstart', function(e) {
      bookDragPath = file.path;
      e.dataTransfer.effectAllowed = 'move';
    });
    row.addEventListener('dragover', function(e) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      row.classList.add('drag-over');
    });
    row.addEventListener('dragleave', function() { row.classList.remove('drag-over'); });
    row.addEventListener('drop', function(e) {
      e.preventDefault();
      row.classList.remove('drag-over');
      if (!bookDragPath || bookDragPath === file.path) return;
      var fromIdx = state.book.files.findIndex(function(f) { return f.path === bookDragPath; });
      var toIdx   = state.book.files.findIndex(function(f) { return f.path === file.path; });
      if (fromIdx === -1 || toIdx === -1) return;
      var moved = state.book.files.splice(fromIdx, 1)[0];
      // Recalculate target index after splice shifted elements.
      var newTo = state.book.files.findIndex(function(f) { return f.path === file.path; });
      state.book.files.splice(newTo, 0, moved);
      bookDragPath = null;
      renderBookSelected();
      renderBookPicker();
    });

    els.bookSelected.appendChild(row);
  }
}

// ---- Add / remove from book (deduped) ----
function addToBook(filePath) {
  if (!filePath) return;
  if (state.book.files.some(function(f) { return f.path === filePath; })) return;
  state.book.files.push({ path: filePath });
  renderBookSelected();
  renderBookPicker();
}

function removeFromBook(filePath) {
  var idx = state.book.files.findIndex(function(f) { return f.path === filePath; });
  if (idx === -1) return;
  state.book.files.splice(idx, 1);
  renderBookSelected();
  renderBookPicker();
}

// ---- Gather cover inputs into a plain object ----
function gatherCover() {
  return {
    title:    (els.bookCoverTitle    && els.bookCoverTitle.value.trim())    || '',
    subtitle: (els.bookCoverSubtitle && els.bookCoverSubtitle.value.trim()) || '',
    version:  (els.bookCoverVersion  && els.bookCoverVersion.value.trim())  || '',
    author:   (els.bookCoverAuthor   && els.bookCoverAuthor.value.trim())   || '',
    date:     (els.bookCoverDate     && els.bookCoverDate.value.trim())     || '',
    logo:     state.book.coverLogo || null,
  };
}

// ---- Build the payload sent to both bridge calls ----
function buildBookPayload(defaultName) {
  var payload = {
    files: state.book.files.slice(),
    opts:  state.opts,
    cover: gatherCover(),
  };
  if (defaultName) payload.defaultName = defaultName;
  return payload;
}

// ---- Preview: build combined HTML and load it into the main preview iframe ----
async function previewBook() {
  if (!state.book.files.length) {
    toast('Add at least one file to preview the book.');
    return;
  }
  if (typeof api.buildBookPreview !== 'function') {
    toast('Book preview not available (bridge not wired).');
    return;
  }
  if (els.bookPreviewBtn) {
    els.bookPreviewBtn.disabled = true;
    els.bookPreviewBtn.textContent = 'Building…';
  }
  try {
    var res = await api.buildBookPreview(buildBookPayload());
    if (res && res.html) {
      // Show in the main #preview iframe, hiding the placeholder.
      els.placeholder.classList.add('hidden');
      els.preview.srcdoc = res.html;
      // F7+F11+F12: record the book payload so updatePreview/onOptChange can rebuild it
      // with updated opts instead of reverting to the old single-doc preview.
      state.bookPreview = { files: state.book.files.slice(), cover: gatherCover() };
      els.exportBtn.disabled = true; // book exports via book modal, not toolbar
      buildDocNav(); // show book-preview hint; clears stale single-doc headings
      closeBookModal();
      toast('Book preview ready.');
    } else {
      toast('Preview failed: no HTML returned.');
    }
  } catch (err) {
    toast('Preview failed: ' + (err && err.message ? err.message : String(err)));
  } finally {
    if (els.bookPreviewBtn) {
      els.bookPreviewBtn.disabled = false;
      els.bookPreviewBtn.textContent = 'Preview';
    }
  }
}

// ---- Export: call exportBook bridge, show toast with Reveal-in-Finder ----
async function exportBookPdf() {
  if (!state.book.files.length) {
    toast('Add at least one file to export the book.');
    return;
  }
  if (typeof api.exportBook !== 'function') {
    toast('Book export not available (bridge not wired).');
    return;
  }
  var coverTitle = (els.bookCoverTitle && els.bookCoverTitle.value.trim()) || 'documentation';
  var safeName   = coverTitle.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9\-]/g, '') || 'documentation';
  var defaultName = safeName + '.pdf';
  if (els.bookExportBtn) {
    els.bookExportBtn.disabled = true;
    els.bookExportBtn.textContent = 'Exporting…';
  }
  try {
    var res = await api.exportBook(buildBookPayload(defaultName));
    if (res && res.ok) {
      toast('PDF saved', 'Reveal in Finder', function() { api.showItemInFolder(res.path); });
    } else if (res && res.canceled) {
      /* user cancelled the save dialog — no feedback needed */
    } else {
      toast('Export failed: ' + ((res && res.error) || 'unknown error'));
    }
  } catch (err) {
    toast('Export failed: ' + (err && err.message ? err.message : String(err)));
  } finally {
    if (els.bookExportBtn) {
      els.bookExportBtn.disabled = false;
      els.bookExportBtn.textContent = 'Export PDF…';
    }
  }
}

// ---- Open / close the book modal ----
function openBookModal() {
  if (!els.bookModal) return;
  // Default the date field to today (only on first open; preserve edits thereafter).
  if (els.bookCoverDate && !els.bookCoverDate.value) {
    els.bookCoverDate.value = todayIso();
  }
  renderBookPicker();
  renderBookSelected();
  els.bookModal.showModal();
  // F21: focus the first enabled Add button (rather than the × close button), so keyboard
  // users land immediately on actionable content. Fall back to the cover title input.
  var firstAddBtn = els.bookPicker && els.bookPicker.querySelector('.book-picker-add-btn:not([disabled])');
  var focusTarget = firstAddBtn || els.bookCoverTitle;
  if (focusTarget) focusTarget.focus();
}

function closeBookModal() {
  if (els.bookModal && els.bookModal.open) els.bookModal.close();
}

// ---- initBook: wire all Book Export UI events (called once after init) ----
function initBook() {
  if (!els.bookBtn || !els.bookModal) return; // safety: elements not in DOM

  // Toolbar button opens the modal.
  els.bookBtn.addEventListener('click', openBookModal);

  // Close button and Escape key (dialog 'cancel' event fires on Esc).
  if (els.bookClose) els.bookClose.addEventListener('click', closeBookModal);
  els.bookModal.addEventListener('cancel', function(e) { e.preventDefault(); closeBookModal(); });
  // Clicking the backdrop (the dialog element itself) also closes.
  els.bookModal.addEventListener('click', function(e) {
    if (e.target === els.bookModal) closeBookModal();
  });

  // Logo file picker: read the image as a data: URL so it can be passed over IPC.
  if (els.bookCoverLogo) {
    els.bookCoverLogo.addEventListener('change', function(e) {
      var file = e.target.files && e.target.files[0];
      if (!file) { state.book.coverLogo = null; return; }
      var reader = new FileReader();
      reader.onload = function(ev) { state.book.coverLogo = (ev.target && ev.target.result) || null; };
      reader.readAsDataURL(file);
    });
  }

  // Preview and Export buttons.
  if (els.bookPreviewBtn) els.bookPreviewBtn.addEventListener('click', previewBook);
  if (els.bookExportBtn)  els.bookExportBtn.addEventListener('click', exportBookPdf);
}

initBook();

// ============================================================
// AI Overview Generator (appended; APPEND-ONLY; does not modify any existing code above)
// An 'Overview' button is injected into each project header after renderProjects runs.
// Clicking it shows a small popover (Quick / AI) and opens the result as a virtual doc.
// ============================================================

// openVirtualDoc: sets state.current to an in-memory document, then re-renders.
// The synthetic path ('virtual://overview/'+baseDir) never matches a real watcher path,
// so onFileChanged/onFileRemoved/reloadCurrent are unaffected.
function openVirtualDoc(name, markdown, baseDir) {
  state.bookPreview = null; // F7+F11+F12: exit book-preview mode when opening a virtual doc
  state.current = {
    path: 'virtual://overview/' + (baseDir || ''),
    name: name,
    baseDir: baseDir || '',
    content: markdown,
    virtual: true,
  };
  els.fileName.textContent = name;
  els.fileName.title = name;
  rerenderCurrent();
  updatePreview();
  buildDocNav();
  highlightActive(); // clears any tree .active since no row matches the virtual path
}

// Singleton reference to the currently-open overview popover (or null).
let _overviewPopover = null;
// The button that opened the current popover — focus is returned here on Escape.
let _overviewTriggerBtn = null;

function closeOverviewPopover() {
  if (_overviewPopover) {
    _overviewPopover.remove();
    _overviewPopover = null;
  }
  _overviewTriggerBtn = null;
}

// Close the popover when the user clicks anywhere outside it.
document.addEventListener('mousedown', function(e) {
  if (!_overviewPopover) return;
  if (
    !_overviewPopover.contains(e.target) &&
    !e.target.classList.contains('proj-overview')
  ) {
    closeOverviewPopover();
  }
});

// runOverview: called when the user picks Quick or AI from the overview popover.
// Looks up the live project (by root) so stale closure references don't cause issues.
async function runOverview(mode, projectRoot) {
  closeOverviewPopover();
  const currentProject = state.projects.find(function(p) { return p.root === projectRoot; });
  if (!currentProject) { toast('Project no longer open.'); return; }

  toast('Generating overview…');

  let pref = {};
  try { pref = JSON.parse(localStorage.getItem(AI_PREF_KEY) || '{}'); } catch (_) {}
  const providers = (typeof api.aiProviders !== 'undefined' ? api.aiProviders : null) || [];
  const provider = pref.provider || (providers[0] && providers[0].id) || 'anthropic';
  const model = pref.model || '';

  try {
    if (typeof api.generateOverview !== 'function') {
      toast('Overview not available (bridge not wired).');
      return;
    }
    const res = await api.generateOverview({
      root: currentProject.root,
      tree: currentProject.tree,
      mode: mode,
      provider: provider,
      model: model,
    });
    if (res && res.ok) {
      openVirtualDoc(currentProject.name + ' — Overview', res.markdown, currentProject.root);
    } else {
      toast((res && res.error) || 'Overview generation failed.');
    }
  } catch (err) {
    toast('Overview error: ' + (err && err.message ? err.message : String(err)));
  }
}

// injectOverviewButtons: called after renderProjects; injects an 'Overview' button
// into each .project-header that doesn't already have one.
function injectOverviewButtons() {
  // Remove any orphaned popovers from a previous render cycle.
  document.querySelectorAll('.proj-overview-menu').forEach(function(m) { m.remove(); });
  _overviewPopover = null;

  document.querySelectorAll('.project-header').forEach(function(header) {
    if (header.querySelector('.proj-overview')) return; // already injected

    var projectRoot = header.dataset.path;

    var overviewBtn = document.createElement('button');
    overviewBtn.className = 'proj-overview';
    overviewBtn.textContent = 'Overview';
    overviewBtn.title = 'Generate project overview';

    // Insert before the × close button so the order is: spacer, [Overview], [×]
    var closeBtn = header.querySelector('.proj-close');
    if (closeBtn) {
      header.insertBefore(overviewBtn, closeBtn);
    } else {
      header.appendChild(overviewBtn);
    }

    overviewBtn.addEventListener('mousedown', function(e) {
      if (e.button !== 0) return;
      e.stopPropagation(); // prevent project collapse toggle

      // Toggle: if this button's popover is already open, close it.
      if (_overviewPopover && _overviewPopover.dataset.forRoot === projectRoot) {
        closeOverviewPopover();
        return;
      }

      closeOverviewPopover(); // close any other open popover

      var popover = document.createElement('div');
      popover.className = 'proj-overview-menu';
      popover.dataset.forRoot = projectRoot;
      popover.setAttribute('role', 'menu'); // F18: ARIA menu role

      var quickBtn = document.createElement('button');
      quickBtn.className = 'proj-overview-choice';
      quickBtn.textContent = 'Quick overview (offline)';
      quickBtn.setAttribute('role', 'menuitem'); // F18

      var aiChoiceBtn = document.createElement('button');
      aiChoiceBtn.className = 'proj-overview-choice';
      aiChoiceBtn.textContent = 'AI overview';
      aiChoiceBtn.setAttribute('role', 'menuitem'); // F18

      popover.append(quickBtn, aiChoiceBtn);
      document.body.appendChild(popover);
      _overviewPopover = popover;
      _overviewTriggerBtn = overviewBtn; // F18: remember for Escape focus-return

      // Position the popover below the button using fixed coordinates.
      var rect = overviewBtn.getBoundingClientRect();
      popover.style.top = (rect.bottom + 4) + 'px';
      popover.style.left = rect.left + 'px';

      // F18: focus the first choice so keyboard users can navigate immediately.
      quickBtn.focus();

      // F18: Escape closes the popover and returns focus to the triggering button.
      popover.addEventListener('keydown', function(ev) {
        if (ev.key === 'Escape') {
          ev.stopPropagation();
          var trigBtn = _overviewTriggerBtn;
          closeOverviewPopover();
          if (trigBtn) trigBtn.focus();
        }
      });

      quickBtn.addEventListener('mousedown', function(ev) {
        if (ev.button !== 0) return;
        ev.stopPropagation();
        runOverview('quick', projectRoot);
      });

      aiChoiceBtn.addEventListener('mousedown', function(ev) {
        if (ev.button !== 0) return;
        ev.stopPropagation();
        runOverview('ai', projectRoot);
      });
    });
  });
}

// Wrap renderProjects so injectOverviewButtons runs automatically after every render.
// Function declarations are mutable bindings; reassigning here affects all future callers
// (rerenderProjectsPreserving, restoreProjects, etc.) because they look up the name at
// call time from the same IIFE scope.
var _origRenderProjects = renderProjects;
renderProjects = function renderProjectsWithOverview(collapsedSet) {
  _origRenderProjects(collapsedSet);
  injectOverviewButtons();
};

// Inject buttons into any project headers that were rendered synchronously before
// this wrapper was installed (e.g. the empty-state call in restoreProjects when
// there are no stored projects). A zero-delay timeout runs after the current
// microtask queue drains, by which time the DOM is stable.
setTimeout(function() { injectOverviewButtons(); }, 0);
})();
