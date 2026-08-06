'use strict';

// Recursive Markdown file-tree scanner, shared by the main process and unit tests.
// Pure fs/path (no Electron), so it can be exercised directly under Node.

const fs = require('fs');
const path = require('path');

const MD_EXTS = new Set(['.md', '.markdown', '.mdown', '.mkd']);

// Directories that practically never contain docs the user wants to browse. Skipping them
// keeps the scan (and the file watcher) fast on real projects.
const IGNORE_DIRS = new Set([
  'node_modules', '.git', '.svn', '.hg', 'dist', 'out', 'build', 'target',
  '.next', '.nuxt', '.svelte-kit', '.cache', '.turbo', '.parcel-cache',
  'coverage', 'vendor', 'Pods', 'Carthage', '.venv', 'venv', '__pycache__',
  '.pytest_cache', '.mypy_cache', '.tox', '.gradle', '.idea', '.dart_tool',
  '.expo', '.terraform', '.serverless', 'bower_components',
]);

const MAX_DEPTH = 12;

// chokidar hands us stats for most entries it walks; fall back to an lstat only for the
// few it doesn't, so a directory whose name contains a dot ('v0.8.44') is never mistaken
// for a file.
function isFilePath(p, stats) {
  if (stats) return stats.isFile();
  try {
    return fs.lstatSync(p).isFile();
  } catch (_) {
    return false; // vanished mid-scan — let chokidar deal with it
  }
}

// Predicate for chokidar's `ignored` option, extracted here so it can be tested without
// booting Electron. Returns true for paths the watcher should skip.
function makeWatchIgnored(root) {
  return (p, stats) => {
    if (p === root) return false;
    const rel = path.relative(root, p);
    if (!rel || rel.startsWith('..')) return false;
    if (rel.split(path.sep).some((seg) => seg.startsWith('.') || IGNORE_DIRS.has(seg))) return true;
    // chokidar v4 has no fsevents backend, so every watched FILE costs one descriptor.
    // The tree only ever lists markdown, so watching anything else buys nothing — and a
    // large generated directory (an AST cache, a build output not in IGNORE_DIRS) would
    // otherwise walk the process into RLIMIT_NOFILE. Once there, Chromium can no longer
    // start the sandboxed offscreen window used for PDF export and loadFile() fails with
    // ERR_FAILED (-2). Directories stay watched so new markdown is still noticed.
    if (isFilePath(p, stats)) return !MD_EXTS.has(path.extname(p).toLowerCase());
    return false;
  };
}

// Returns a sorted tree of { name, path, type:'dir', children } | { name, path, type:'file' }.
// Empty directories (no markdown descendants) are pruned. Subdirectories are scanned
// concurrently — ~3x faster than sequential awaits on wide trees (readdir calls share
// libuv's threadpool, so this doesn't exhaust file descriptors).
async function buildTree(dir, depth = 0) {
  let entries;
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (_) {
    return [];
  }
  const subdirs = [];
  const files = [];
  for (const ent of entries) {
    const name = ent.name;
    if (name.startsWith('.')) continue;
    const full = path.join(dir, name);
    if (ent.isDirectory()) {
      if (IGNORE_DIRS.has(name) || depth >= MAX_DEPTH) continue;
      subdirs.push({ name, full });
    } else if (ent.isFile()) {
      if (MD_EXTS.has(path.extname(name).toLowerCase())) {
        files.push({ name, path: full, type: 'file' });
      }
    }
  }
  const childResults = await Promise.all(subdirs.map((s) => buildTree(s.full, depth + 1)));
  const dirs = [];
  subdirs.forEach((s, i) => {
    if (childResults[i].length) dirs.push({ name: s.name, path: s.full, type: 'dir', children: childResults[i] });
  });
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  dirs.sort(byName);
  files.sort(byName);
  return [...dirs, ...files];
}

module.exports = { MD_EXTS, IGNORE_DIRS, MAX_DEPTH, makeWatchIgnored, buildTree };
