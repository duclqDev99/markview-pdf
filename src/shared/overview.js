'use strict';

// Shared utilities for the AI Overview Generator feature.
// Pure/deterministic: no Date.now/new Date — callers supply the date argument.
// No Electron APIs: safe to require from tests under plain Node.

const path = require('path');

// Key file name prefixes (checked case-insensitively against the full file name).
const KEY_PREFIXES = ['readme', 'agents', 'claude', 'contributing', 'changelog'];

// Maximum number of source files returned by collectOverviewSources.
const MAX_SOURCES = 20;

// Returns true if the file name starts with one of the recognised key prefixes.
function isKeyFile(name) {
  const lower = name.toLowerCase();
  return KEY_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

// Recursively collect all file nodes from a subtree into `result`.
function collectAllFiles(nodes, result) {
  for (const node of nodes) {
    if (node.type === 'file') {
      result.push(node);
    } else if (node.type === 'dir' && Array.isArray(node.children)) {
      collectAllFiles(node.children, result);
    }
  }
}

// Build a { path, name, relPath } source descriptor from a file node and a
// known project root.  relPath falls back to node.name if path.relative fails.
function makeSource(node, root) {
  let relPath;
  try {
    relPath = path.relative(root, node.path);
  } catch (_) {
    relPath = node.name;
  }
  return { path: node.path, name: node.name, relPath };
}

// collectOverviewSources(tree) -> [{ path, name, relPath }]
//
// tree   = the array returned by buildTree(rootDir) — each item is a top-level
//          child of the project root with shape {type,name,path,children?}.
//
// Selection rules (processed in priority order):
//   1. Root-level files whose names start with a key prefix (case-insensitive):
//      README*, AGENTS*, CLAUDE*, CONTRIBUTING*, CHANGELOG*.
//   2. All files (at any depth) inside any top-level directory named "docs"
//      (case-insensitive).
// Results are deduped by path, ordered key-files-first then docs-files, and
// capped at 20 entries.
function collectOverviewSources(tree) {
  if (!Array.isArray(tree) || tree.length === 0) return [];

  // Derive the project root from the path of the first top-level node.
  const root = path.dirname(tree[0].path);

  // 1. Root-level key files (preserve tree order, which buildTree sorts by name).
  const keyFiles = [];
  for (const node of tree) {
    if (node.type === 'file' && isKeyFile(node.name)) {
      keyFiles.push(makeSource(node, root));
    }
  }

  // 2. All files under top-level "docs" directories.
  const docsFiles = [];
  for (const node of tree) {
    if (node.type === 'dir' && node.name.toLowerCase() === 'docs' && Array.isArray(node.children)) {
      const collected = [];
      collectAllFiles(node.children, collected);
      for (const f of collected) {
        docsFiles.push(makeSource(f, root));
      }
    }
  }

  // Combine, dedup, cap.
  const seen = new Set();
  const result = [];
  for (const src of [...keyFiles, ...docsFiles]) {
    if (!seen.has(src.path) && result.length < MAX_SOURCES) {
      seen.add(src.path);
      result.push(src);
    }
  }
  return result;
}

// buildOverviewMarkdown({ projectName, date, files }) -> string
//
// Produces a deterministic markdown overview document.
//   projectName  string  — the project's display name.
//   date         string  — ISO date string supplied by the caller (e.g. '2026-06-16').
//   files        Array   — [{ relPath: string, headings: [{level: number, text: string}] }]
//
// Output structure:
//   # <projectName> — Project Overview
//   _Generated <date>_
//   ## Documents
//     - <relPath>
//       - <H1 text>        (indented 2 × level spaces)
//         - <H2 text>
//   ## Structure
//   <n> document(s) included.
function buildOverviewMarkdown({ projectName, date, files }) {
  const lines = [];

  lines.push(`# ${projectName} — Project Overview`);
  lines.push('');
  lines.push(`_Generated ${date}_`);
  lines.push('');
  lines.push('## Documents');
  lines.push('');

  const fileList = Array.isArray(files) ? files : [];
  for (const file of fileList) {
    lines.push(`- ${file.relPath}`);
    if (Array.isArray(file.headings)) {
      for (const h of file.headings) {
        // Indent by heading level: level 1 → 2 spaces, level 2 → 4 spaces, etc.
        const indent = '  '.repeat(h.level);
        lines.push(`${indent}- ${h.text}`);
      }
    }
  }

  lines.push('');
  lines.push('## Structure');
  lines.push('');
  const n = fileList.length;
  lines.push(`${n} document${n !== 1 ? 's' : ''} included.`);
  lines.push('');

  return lines.join('\n');
}

// buildOverviewPrompt({ projectName, files }) -> string
//
// Constructs a prompt that instructs an LLM to produce a project overview
// grounded only in the supplied documents.
//   projectName  string  — the project's display name.
//   files        Array   — [{ relPath: string, content: string }]
//                          (content may be pre-truncated by the caller)
//
// Each file is embedded as:
//   ### FILE: <relPath>
//   <content>
function buildOverviewPrompt({ projectName, files }) {
  const parts = [];

  parts.push(
    `You are writing a concise, accurate project overview for "${projectName}".`
  );
  parts.push(
    'Ground your response ONLY in the documents provided below — do not invent ' +
    'information not found in them. Cite specific file names when referencing details.'
  );
  parts.push('');
  parts.push('Write a markdown overview with exactly these four sections:');
  parts.push('- **Purpose**: What this project does and why it exists.');
  parts.push('- **Architecture**: How it is structured (key components, layers, technologies).');
  parts.push('- **Key Documents**: A brief description of the most important files/docs provided.');
  parts.push('- **Getting Started**: How to install, configure, and run the project.');
  parts.push('');
  parts.push('Documents:');
  parts.push('');

  const fileList = Array.isArray(files) ? files : [];
  for (const file of fileList) {
    parts.push(`### FILE: ${file.relPath}`);
    parts.push(file.content || '');
    parts.push('');
  }

  return parts.join('\n');
}

module.exports = { collectOverviewSources, buildOverviewMarkdown, buildOverviewPrompt };
