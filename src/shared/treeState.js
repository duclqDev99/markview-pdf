'use strict';

// Collapse state for the sidebar file tree, as data rather than DOM.
//
// The renderer keeps one Set of collapsed paths (project roots and directories) and
// persists it, so "collapse everything" is expressible and the tree looks the same after a
// restart. Pure path/Set logic, no Electron and no DOM, so it runs under plain Node.

// Every path in `projects` that can be collapsed: each project root plus every directory
// node beneath it. Files are never collapsible.
function collectCollapsiblePaths(projects) {
  const out = new Set();
  const walk = (nodes) => {
    for (const node of nodes || []) {
      if (node && node.type === 'dir') {
        out.add(node.path);
        walk(node.children);
      }
    }
  };
  for (const project of projects || []) {
    if (!project) continue;
    if (project.root) out.add(project.root);
    walk(project.tree);
  }
  return out;
}

// True when nothing is left to collapse, which is when the toggle button should offer
// "expand all" instead. Paths in `collapsed` that no longer exist in the tree are ignored,
// so a stale entry from a removed project cannot make an open tree look fully collapsed.
function isAllCollapsed(projects, collapsed) {
  const all = collectCollapsiblePaths(projects);
  if (!all.size) return false;
  for (const p of all) {
    if (!collapsed || !collapsed.has(p)) return false;
  }
  return true;
}

// Copy of `collapsed` without `root` and everything under it. Compares on path segments so
// that removing '/p1' leaves a sibling '/p10/docs' alone.
function pruneCollapsed(collapsed, root) {
  const prefix = root.endsWith('/') ? root : root + '/';
  const out = new Set();
  for (const p of collapsed || []) {
    if (p === root || p.startsWith(prefix)) continue;
    out.add(p);
  }
  return out;
}

// Read the persisted value. Anything unexpected (absent, malformed, wrong shape) yields an
// empty Set — a corrupted key must never break the sidebar.
function parseCollapsed(raw) {
  if (!raw) return new Set();
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (_) {
    return new Set();
  }
  if (!Array.isArray(parsed)) return new Set();
  return new Set(parsed.filter((p) => typeof p === 'string' && p));
}

function serializeCollapsed(collapsed) {
  return JSON.stringify(Array.from(collapsed || []));
}

module.exports = {
  collectCollapsiblePaths,
  isAllCollapsed,
  pruneCollapsed,
  parseCollapsed,
  serializeCollapsed,
};
