'use strict';

// Marked files — the sidebar's "reading bookmarks".
//
// A mark is a file the user starred together with how far they had read it, so reopening
// resumes where they stopped instead of jumping to the top. Every function is pure and
// returns a new list, which keeps the renderer's state transitions obvious and lets this
// run under plain Node.
//
// Shape: { path, name, root, headingId, scroll, ratio, updatedAt }
//   headingId  id of the heading nearest the top of the viewport — survives a font/size
//              change, unlike a raw pixel offset, so it is tried first when restoring
//   scroll     pixel offset, the fallback when the heading is gone (edited document)
//   ratio      0..1 reading progress, shown as a percentage in the list

const path = require('path');

// Well past any plausible working set; the cap only exists so a long-lived install cannot
// grow the stored list without bound.
const MAX_MARKS = 200;

// A file counts as finished slightly before 1 so a document scrolled to its very bottom
// never reads "99%".
const DONE_RATIO = 0.98;

function clamp01(n) {
  const v = Number(n);
  if (!isFinite(v)) return 0;
  return Math.min(1, Math.max(0, v));
}

function atLeast0(n) {
  const v = Number(n);
  if (!isFinite(v)) return 0;
  return Math.max(0, v);
}

function normalize(entry) {
  if (!entry || typeof entry.path !== 'string' || !entry.path) return null;
  return {
    path: entry.path,
    name: typeof entry.name === 'string' && entry.name ? entry.name : path.basename(entry.path),
    root: typeof entry.root === 'string' ? entry.root : '',
    headingId: typeof entry.headingId === 'string' ? entry.headingId : '',
    scroll: atLeast0(entry.scroll),
    ratio: clamp01(entry.ratio),
    updatedAt: Number(entry.updatedAt) || 0,
  };
}

function findMark(list, filePath) {
  for (const m of list || []) {
    if (m && m.path === filePath) return m;
  }
  return null;
}

function isMarked(list, filePath) {
  return !!findMark(list, filePath);
}

// Star an unmarked file, or unstar a marked one. New marks go to the front; the cap drops
// the oldest.
function toggleMark(list, entry, now) {
  const current = list || [];
  if (isMarked(current, entry && entry.path)) {
    return current.filter((m) => m.path !== entry.path);
  }
  const mark = normalize(Object.assign({}, entry, { updatedAt: now }));
  if (!mark) return current.slice();
  return [mark, ...current].slice(0, MAX_MARKS);
}

// Record how far the user has read a marked file. Unmarked files are left alone — reading
// position is a thing you opt into by starring. Order is preserved on purpose: the list
// must not reshuffle under the cursor while scrolling.
function setPosition(list, filePath, position, now) {
  const p = position || {};
  return (list || []).map((m) => {
    if (m.path !== filePath) return m;
    return Object.assign({}, m, {
      scroll: 'scroll' in p ? atLeast0(p.scroll) : m.scroll,
      ratio: 'ratio' in p ? clamp01(p.ratio) : m.ratio,
      headingId: typeof p.headingId === 'string' && p.headingId ? p.headingId : m.headingId,
      updatedAt: Number(now) || m.updatedAt,
    });
  });
}

// Drop the marks belonging to a project the user just removed. Marks stored before `root`
// existed fall back to a path comparison.
function pruneByRoot(list, root) {
  const prefix = root.endsWith('/') ? root : root + '/';
  const under = (value) => value === root || (typeof value === 'string' && value.startsWith(prefix));
  return (list || []).filter((m) => !(m.root ? under(m.root) : under(m.path)));
}

// Read the persisted value. Anything unexpected yields an empty list: a corrupted key must
// never break the sidebar.
function parseMarks(raw) {
  if (!raw) return [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (_) {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.map(normalize).filter(Boolean).slice(0, MAX_MARKS);
}

function serializeMarks(list) {
  return JSON.stringify(list || []);
}

// '' when untouched, else a whole percentage — never '0%', which would read as "not read"
// for a file the user has in fact started.
function progressLabel(mark) {
  const ratio = mark ? clamp01(mark.ratio) : 0;
  if (!ratio) return '';
  if (ratio >= DONE_RATIO) return '100%';
  return Math.max(1, Math.round(ratio * 100)) + '%';
}

module.exports = {
  MAX_MARKS,
  DONE_RATIO,
  parseMarks,
  serializeMarks,
  findMark,
  isMarked,
  toggleMark,
  setPosition,
  pruneByRoot,
  progressLabel,
};
