# MarkView PDF

A macOS desktop app to **open project folders, browse their Markdown (`.md`) files, read them
rendered like a page, and export to PDF** — what you see in the preview is exactly what the
exported PDF looks like (WYSIWYG) — that has grown into a **documentation workspace for AI
projects**: full-text search, a document outline, professional PDF books with bookmarks, and
AI-assisted context packs / overviews.

Inspired by [markdownutils.com/markdown-to-pdf](https://markdownutils.com/markdown-to-pdf/),
but as a native-feeling local project viewer instead of a single paste-box web tool.

## Install (macOS)

Apple Silicon Mac — paste one line into **Terminal**, nothing to download by hand:

```bash
curl -fsSL https://raw.githubusercontent.com/duclqDev99/markview-pdf/main/install.sh | bash
```

This fetches the latest build, installs **MarkView PDF.app** into `/Applications`, and opens it.

**Why a command instead of double-clicking a `.dmg`?** The app is not yet signed/notarized with an
Apple Developer ID, so a *browser-downloaded* `.dmg`/`.app` gets a `com.apple.quarantine` flag and
macOS Gatekeeper blocks it (*"app is damaged"* / *"cannot verify developer"*). `curl` never sets
that flag, and the installer also strips it (`xattr -dr com.apple.quarantine`), so the app just runs.

<details>
<summary>Prefer to download the file manually?</summary>

1. Download `MarkView-PDF-arm64.zip` from the
   [latest release](https://github.com/duclqDev99/markview-pdf/releases/latest).
2. Unzip and move **MarkView PDF.app** to `/Applications`.
3. Clear the quarantine flag so Gatekeeper allows it:
   ```bash
   xattr -dr com.apple.quarantine "/Applications/MarkView PDF.app"
   ```
</details>

> Only an **arm64 (Apple Silicon)** build is published so far. Intel (x64) just needs an
> `npx electron-builder --mac --x64 zip` build uploaded to the release — the installer already
> auto-selects the right asset from your CPU architecture (`uname -m`).

## Features (core)

- **Multiple projects** → add several project folders (toolbar **Add Project…** / sidebar **+**);
  each appears as a collapsible section in the sidebar (VS Code multi-root style) with a **×** to
  remove it. The open set is remembered and restored on relaunch.
- Each project shows a recursive tree of all `.md` / `.markdown` files (ignores `node_modules`,
  `.git`, `dist`, build/dependency dirs, dotfiles, …); the scan runs in parallel for speed.
- **File search** (sidebar box / **⌘F**) → fuzzy-matches file names across *all* open projects and
  shows live suggestions with the matched characters highlighted, the project/folder context, and a
  match count; ↑/↓ to navigate, **Enter** to open, **Esc** to clear.
- **Rendered preview** on a real page frame (A4 / US Letter) with GitHub-flavored Markdown:
  tables, task lists, fenced code blocks with **syntax highlighting**, blockquotes, images.
- **5 themes** — Light, Dark, Sepia, Minimal, Ocean.
- **Typography** — 9 font choices, adjustable size and line spacing.
- **Page setup** — paper size (A4 / Letter) and margin presets (None / Narrow / Normal / Wide).
- **Export extras** (toggleable) — cover page, auto table of contents, page numbers.
- **Export to PDF** — exact same HTML/CSS pipeline as the preview, so the PDF matches.
- **Live reload** — the preview and tree refresh when files change on disk.
- **Local-first** — browsing, search, rendering and PDF export are 100% local & offline. The
  optional AI features (below) are the only thing that ever touches the network, and only when
  *you* add an API key.

## Features (documentation workspace)

- **Global content search** — flip the sidebar search to **Content** mode to full-text search
  *inside* every `.md` file across all open projects, with line-number snippets and the match
  highlighted (Node `fs` scan in the main process, debounced, cancellable).
- **Document Navigator** — a right-hand **Outline** panel (toggle in the toolbar) showing the open
  document's heading tree; click to scroll, the active heading follows your scroll, and a
  reading-progress bar shows how far down you are.
- **Collapse all** — one toggle in the sidebar header closes every project and folder (and reopens
  them all on a second press), so a large tree can be folded down to a list of project names. The
  expand state is remembered across relaunches.
- **Marked files** — star a file (row hover, or the ★ next to the file name in the toolbar) to pin
  it to a **MARKED** section above the tree together with **how far you have read it**. Reopening a
  marked file resumes where you stopped instead of at the top; unmarked files still open at the top.
  The position is stored as the nearest heading plus a pixel offset and restored by heading first,
  so it survives a font or paper-size change.
- **PDF bookmarks** — exported PDFs get a real clickable outline/bookmark tree built from the
  document headings (hand-rolled with `pdf-lib`, since Chromium's `generateDocumentOutline` is
  broken on Electron 33/macOS).
- **Documentation Book Export** — pick an ordered set of files (cross-project), add a cover page
  (title / subtitle / version / author / date / logo), and export **one** paginated PDF with a
  combined table of contents and a unified bookmark tree.
- **AI Context Pack** *(optional, API-integrated)* — queue files into a pack with a live token
  estimate, then **Copy**/**Save** the assembled markdown, or **Ask AI** a question with the pack
  as context. Supports Claude (Anthropic), ChatGPT (OpenAI) and Gemini.
- **AI Overview Generator** — one click on a project generates a project overview, either **Quick**
  (offline, assembled deterministically from your README/docs headings) or **AI-enhanced** (a
  written summary grounded in those docs), opened as a virtual document you can export.

> AI features keep your key safe: it is stored encrypted via Electron `safeStorage` and never
> leaves the main process; every API call is made by main via `net.request`, so the renderer's
> Content-Security-Policy stays locked to `connect-src 'self'` (the renderer never makes network
> calls itself).

## Architecture (WYSIWYG by construction)

```
samples/foo.md
      │ read (main: fs:readFile)
      ▼
src/shared/markdown.js   render(md, baseDir) → { html, toc }   (markdown-it + highlight.js,
      │                                                          local images inlined as base64)
      ├──────────────► preview iframe (preload: buildPreview → iframe.srcdoc)
      │
      └──────────────► PDF export (main: offscreen window → webContents.printToPDF)
                         both call the SAME src/shared/buildDocument.js → identical HTML
```

The single shared `buildDocumentHtml()` (used by both the preview and the exporter) is what
guarantees the exported PDF is pixel-identical to the on-screen preview. PDF generation uses
Chromium's `printToPDF` with `preferCSSPageSize` (CSS `@page` drives size/margins) and
`printBackground` (themes render correctly).

| Process    | Responsibility |
| ---------- | -------------- |
| **main**   | window, menu, open-folder dialog, recursive `.md` tree, `chokidar` watch, **content search** (`fs`), **PDF export + bookmarks** (offscreen window + `printToPDF` + `pdf-lib` outline), **book export**, **AI key storage** (`safeStorage`) + **AI calls** (`net.request`), overview generation, save dialog |
| **preload**| exposes a safe `window.api` via `contextBridge`; runs markdown rendering + preview-document building (has `require`) |
| **renderer** | UI only — sidebar tree, search, outline panel, AI/book modals, config bar, preview `<iframe srcdoc>`; no Node/filesystem/network access |

## Run (development)

```bash
npm install
npm start
```

Then **Add Project…** (⌘O), pick a folder with `.md` files (add as many as you like), click one,
adjust the controls, and **Export PDF** (⌘E). Try the included `samples/` folder.

> **Dev note:** Electron does not hot-reload the **main** process. After editing `src/main/main.js`
> (or `src/preload`/`src/shared`), fully quit and re-run `npm start` — pressing ⌘R only reloads the
> renderer and will leave the old main-process IPC handlers in place.

## Packaging a release (maintainers)

`package.json` builds both a `.dmg` and a `.zip` via `electron-builder`
(`artifactName: MarkView-PDF-${arch}.${ext}`). To ship a new version:

```bash
npm run dist                                   # → dist/MarkView-PDF-arm64.dmg + .zip
# (Intel too, if needed) npx electron-builder --mac --x64 zip

gh release create v0.2.0 dist/MarkView-PDF-arm64.zip \
  -R duclqDev99/markview-pdf \
  --title "MarkView PDF v0.2.0" --notes "…"
```

`install.sh` pulls from `releases/latest/download/`, so the newest release automatically becomes the
target of the install command above — no need to edit the script. Builds are currently **unsigned**
(the curl installer + quarantine strip is what makes them run); signing/notarization is optional
future work (see below).

## Project layout

```
src/
  main/main.js            Electron main process (IPC, dialogs, watch, printToPDF)
  preload/preload.js      contextBridge API; markdown render + preview build
  shared/
    markdown.js           markdown-it pipeline + highlight.js + TOC + image inlining + namespaceRenderOutput (book)
    buildDocument.js      standalone HTML builder (shared by preview & export) + buildBookDocumentHtml
    options.js            themes / fonts / margins / paper presets (single source of truth)
    pdfOutline.js         hand-rolled pdf-lib PDF bookmark/outline injection (heading → page)
    tokenEstimate.js      dependency-free token estimator for the AI context pack
    aiProviders.js        Claude/OpenAI/Gemini request builders + context-pack assembly
    overview.js           project-overview source collection + markdown/prompt builders
    doc-theme.css         per-theme colour overlays
    doc-print.css         page frame + page-break / pagination rules
  renderer/
    index.html            app shell (+ AI & book <dialog> modals, outline panel)
    js/renderer.js        UI logic (tree, search, outline, AI pack, book export, overview, preview, export)
    styles/app.css        application chrome (never styles the document)
samples/                  example markdown to try
test/                     headless checks (boot wiring, PDF export, search, AI, book, …) run via electron
```

## Verification

Headless checks (no GUI window needed):

```bash
# Pure-node unit tests
node test/tree-test.js              # file-tree scanner (ignore rules, pruning, sort)
node test/pdfoutline-test.js        # PDF bookmark/outline injection (pdf-lib)
node test/tokenestimate-test.js     # token estimator
node test/airequest-test.js         # AI provider request/response builders
node test/aipack-test.js            # context-pack assembly
node test/overview-test.js          # overview source collection + builders
node test/book-namespace-test.js    # heading-id namespacing + book HTML assembly

# Electron integration tests (offscreen, no GUI)
node_modules/.bin/electron test/boot-test.js           # preload bridge + renderer init wiring
node_modules/.bin/electron test/click-test.js          # open a file on a single mousedown
node_modules/.bin/electron test/multiproject-test.js   # add/open/collapse/remove multiple projects
node_modules/.bin/electron test/export-test.js         # end-to-end PDF export → valid multi-page PDF
node_modules/.bin/electron test/content-test.js        # rich-content PDF export
node_modules/.bin/electron test/search-test.js         # sidebar file-name search (filter, highlight, keys, clear)
node_modules/.bin/electron test/content-search-test.js # full-text content search + snippets
node_modules/.bin/electron test/bookmarks-test.js      # exported PDF carries a bookmark outline
node_modules/.bin/electron test/docnav-test.js         # document navigator outline + scroll + progress
node_modules/.bin/electron test/aipack-ui-test.js      # AI pack modal: add file, token estimate, ask, keys
node_modules/.bin/electron test/bookexport-test.js     # multi-doc book → single PDF with outline
node_modules/.bin/electron test/bookexport-ui-test.js  # book modal: pick/reorder/cover/preview/export
node_modules/.bin/electron test/overview-ui-test.js    # project overview → virtual document
node_modules/.bin/electron test/handlers-test.js       # real main.js registers every IPC channel + book export e2e
```

## Known limitations / future work

- **Packaged but not signed/notarized** — distributed as an unsigned `.zip`/`.dmg` via the
  [one-line installer](#install-macos), which strips the Gatekeeper quarantine flag. A proper
  Apple Developer ID (code signing + notarization, ~$99/yr) is still pending; until then a
  browser-downloaded build must be de-quarantined manually.
- **No math (KaTeX) or mermaid diagrams** yet — deliberately out of the MVP; both are cheap to
  add later in the same renderer pipeline.
- **No paginated preview polyfill** — the on-screen preview is a continuous page-width column;
  the exported PDF is truly paginated. Adding Paged.js would make the preview show real page breaks.
- **PDF bookmark page accuracy** is approximate — heading→page mapping is derived from layout
  offsets (`offsetTop`), so a bookmark can land ±1 page near a page boundary on long documents.
- **AI token counts are estimates** (no exact public Claude tokenizer ships offline); shown as
  `~N tokens`.
- Editor mode (paste/type with live preview), backlinks/document-graph, and recents/favorites are
  candidate next features.

## License

MIT
