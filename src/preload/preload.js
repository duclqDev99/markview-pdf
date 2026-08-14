'use strict';

// Secure bridge between the sandboxed renderer and Node-backed capabilities.
// Markdown rendering + preview-document building run here (preload has require), so the
// renderer never touches the filesystem or Node directly. The SAME builders are used by
// the main process for PDF export, which keeps the preview and the exported PDF identical.

const { contextBridge, ipcRenderer } = require('electron');
const { render } = require('../shared/markdown');
const { buildDocumentHtml } = require('../shared/buildDocument');
const { THEMES, FONTS, MARGINS, PAPERS, DEFAULTS } = require('../shared/options');
// AI provider list exposed so the renderer can build pickers; request/key logic stays in main.
const { PROVIDERS } = require('../shared/aiProviders');
// Sidebar state rules (collapsed folders, marked files). Pure functions, so they run here
// rather than round-tripping to main. Sets never cross contextBridge — arrays do — so the
// Set-based treeState API is adapted to arrays at this boundary.
const treeState = require('../shared/treeState');
const marks = require('../shared/marks');

contextBridge.exposeInMainWorld('api', {
  // --- project / files (round-trip to main) ---
  openFolder: () => ipcRenderer.invoke('dialog:openFolder'),
  readTree: (root) => ipcRenderer.invoke('fs:readTree', root),
  readFile: (filePath) => ipcRenderer.invoke('fs:readFile', filePath),
  closeProject: (root) => ipcRenderer.invoke('project:close', root),
  exportPdf: (payload) => ipcRenderer.invoke('pdf:export', payload),
  showItemInFolder: (p) => ipcRenderer.invoke('shell:showItem', p),
  searchContent: (query, paths, searchId) => ipcRenderer.invoke('search:content', { query, paths, searchId }),

  // --- local rendering (runs in preload, no IPC) ---
  render: (markdown, baseDir) => render(markdown, baseDir),
  buildPreview: (contentHtml, opts, meta) => buildDocumentHtml(contentHtml, opts, meta),

  // --- sidebar state rules (pure, run in preload; arrays in, arrays out) ---
  treeState: {
    collapsiblePaths: (projects) => Array.from(treeState.collectCollapsiblePaths(projects)),
    isAllCollapsed: (projects, collapsed) => treeState.isAllCollapsed(projects, new Set(collapsed)),
    pruneCollapsed: (collapsed, root) => Array.from(treeState.pruneCollapsed(new Set(collapsed), root)),
    parseCollapsed: (raw) => Array.from(treeState.parseCollapsed(raw)),
    serializeCollapsed: (collapsed) => treeState.serializeCollapsed(collapsed),
  },
  marks: {
    parse: (raw) => marks.parseMarks(raw),
    serialize: (list) => marks.serializeMarks(list),
    find: (list, filePath) => marks.findMark(list, filePath),
    isMarked: (list, filePath) => marks.isMarked(list, filePath),
    toggle: (list, entry, now) => marks.toggleMark(list, entry, now),
    setPosition: (list, filePath, position, now) => marks.setPosition(list, filePath, position, now),
    pruneByRoot: (list, root) => marks.pruneByRoot(list, root),
    progressLabel: (mark) => marks.progressLabel(mark),
  },

  // --- styling option metadata for building the UI controls ---
  options: {
    themes: THEMES,
    fonts: FONTS,
    margins: Object.keys(MARGINS),
    papers: Object.keys(PAPERS),
    defaults: DEFAULTS,
  },

  // --- events from main ---
  onTreeChanged: (cb) => ipcRenderer.on('fs:treeChanged', (_e, root) => cb(root)),
  onFileChanged: (cb) => ipcRenderer.on('fs:fileChanged', (_e, p) => cb(p)),
  onFileRemoved: (cb) => ipcRenderer.on('fs:fileRemoved', (_e, p) => cb(p)),
  onMenuOpenFolder: (cb) => ipcRenderer.on('menu:openFolder', () => cb()),
  onMenuExport: (cb) => ipcRenderer.on('menu:export', () => cb()),
  onMenuSearch: (cb) => ipcRenderer.on('menu:search', () => cb()),

  // --- AI: encrypted key management (main-process store, raw key never returned here) ---
  saveAiKey: (provider, key) => ipcRenderer.invoke('ai:saveKey', { provider, key }),
  hasAiKey: (provider) => ipcRenderer.invoke('ai:hasKey', { provider }),
  listAiKeys: () => ipcRenderer.invoke('ai:listKeys'),
  deleteAiKey: (provider) => ipcRenderer.invoke('ai:deleteKey', { provider }),
  // Extended config for providers that have more than just a token (e.g. Claude gateway URL).
  // saveConfig: token is optional (omit/empty to keep existing); url+model overwrite when provided.
  // getConfig:  returns { hasToken, url, model } — NEVER the raw token.
  saveConfig: (payload) => ipcRenderer.invoke('ai:saveConfig', payload),
  getConfig: (provider) => ipcRenderer.invoke('ai:getConfig', { provider }),

  // --- AI: API call (main process sends the HTTP request; renderer CSP stays 'self') ---
  callAi: (payload) => ipcRenderer.invoke('ai:callApi', payload),

  // --- AI: context pack assembly (main reads files; pure assembly in aiProviders.js) ---
  buildPack: (payload) => ipcRenderer.invoke('ai:buildPack', payload),

  // --- AI: provider/model metadata for UI pickers (no keys, no buildAiRequest) ---
  aiProviders: PROVIDERS,

  // --- Book export: multi-document PDF (main process builds + prints) ---
  buildBookPreview: (payload) => ipcRenderer.invoke('book:buildHtml', payload),
  exportBook: (payload) => ipcRenderer.invoke('pdf:exportBook', payload),

  // --- AI Overview Generator (main reads project files + optional AI call) ---
  generateOverview: (payload) => ipcRenderer.invoke('overview:generate', payload),
});
