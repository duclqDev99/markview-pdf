'use strict';

// Regression test for the PDF-export failure caused by file-descriptor exhaustion.
//
// chokidar v4 dropped fsevents, so on macOS it opens one fs.watch (one descriptor) per
// watched FILE. Watching every file in a large project pushed the browser process to its
// RLIMIT_NOFILE; the offscreen export window could then no longer initialise its sandbox
// and loadFile() rejected with "ERR_FAILED (-2) loading 'file:///…/markview-*.html'".
//
// The tree only ever shows markdown, so the watcher must ignore non-markdown files while
// still noticing markdown edits and newly created markdown.
//
// Run with: node test/watch-fds-test.js

const fs = require('fs');
const os = require('os');
const path = require('path');
const chokidar = require('chokidar');
const { MD_EXTS, makeWatchIgnored } = require('../src/shared/fileTree');

const JUNK_FILES = 4000;
// Descriptors for the handful of directories are fine; one per junk file is not.
const MAX_FD_GROWTH = 500;

function openFdCount() {
  try {
    return fs.readdirSync('/dev/fd').length; // macOS/BSD: fds of the current process
  } catch (_) {
    return fs.readdirSync('/proc/self/fd').length; // Linux fallback
  }
}

function makeProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-watch-'));
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'guide.md'), '# Guide\n');

  // Mirrors the real trigger: a huge machine-generated cache dir that is not in IGNORE_DIRS.
  const cache = path.join(root, 'graphify-out', 'cache', 'ast', 'v0.8.44');
  fs.mkdirSync(cache, { recursive: true });
  for (let i = 0; i < JUNK_FILES; i++) {
    fs.writeFileSync(path.join(cache, `n${i}.json`), '{}');
  }
  return root;
}

function once(emitter, event, timeoutMs) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    const handler = (p) => {
      clearTimeout(timer);
      emitter.off(event, handler);
      resolve(p);
    };
    emitter.on(event, handler);
  });
}

// chokidar's 'ready' on macOS can fire a beat before every directory watcher is live, so a
// single write occasionally goes unseen. That race predates this test (the original ignore
// matcher shows it too), so retry rather than assert on one attempt — we are checking that
// markdown is not filtered out, not measuring chokidar's latency.
async function expectEvent(watcher, event, write, attempts = 3) {
  for (let i = 0; i < attempts; i++) {
    const seen = once(watcher, event, 3000);
    write(i);
    const got = await seen;
    if (got) return got;
  }
  return null;
}

async function run() {
  const root = makeProject();
  const failures = [];

  const before = openFdCount();
  const watcher = chokidar.watch(root, {
    ignoreInitial: true,
    depth: 12,
    ignored: makeWatchIgnored(root),
  });
  await new Promise((r) => watcher.once('ready', r));
  const after = openFdCount();
  const growth = after - before;

  console.log(`junk files: ${JUNK_FILES}`);
  console.log(`fd growth while watching: ${growth} (budget ${MAX_FD_GROWTH})`);
  if (growth > MAX_FD_GROWTH) {
    failures.push(`fd growth ${growth} exceeds budget ${MAX_FD_GROWTH} — watcher is holding a descriptor per file`);
  }

  // Behaviour that must survive the optimisation: markdown edits still fire.
  const changedPath = await expectEvent(watcher, 'change', (i) =>
    fs.writeFileSync(path.join(root, 'docs', 'guide.md'), `# Guide\n\nedited ${i}\n`));
  console.log(`markdown change detected: ${changedPath ? 'yes' : 'NO'}`);
  if (!changedPath || !MD_EXTS.has(path.extname(changedPath).toLowerCase())) {
    failures.push('editing a .md file did not emit a change event');
  }

  // A newly created markdown file must still show up so the tree can refresh.
  const addedPath = await expectEvent(watcher, 'add', (i) =>
    fs.writeFileSync(path.join(root, 'docs', `new-doc-${i}.md`), '# New\n'));
  console.log(`new markdown detected: ${addedPath ? 'yes' : 'NO'}`);
  if (!addedPath || !/^new-doc-\d+\.md$/.test(path.basename(addedPath))) {
    failures.push('creating a .md file did not emit an add event');
  }

  // The other half of the contract: a non-markdown file must NOT be watched, which is what
  // keeps the descriptor count bounded. Collect by extension — retries above can still be
  // delivering their own markdown 'add' events while this window is open.
  const nonMarkdown = [];
  const collect = (p) => {
    if (!MD_EXTS.has(path.extname(p).toLowerCase())) nonMarkdown.push(p);
  };
  watcher.on('add', collect);
  fs.writeFileSync(path.join(root, 'graphify-out', 'cache', 'ast', 'v0.8.44', 'late.json'), '{}');
  await new Promise((r) => setTimeout(r, 1500));
  watcher.off('add', collect);
  console.log(`non-markdown ignored: ${nonMarkdown.length ? 'NO — ' + nonMarkdown[0] : 'yes'}`);
  if (nonMarkdown.length) {
    failures.push(`watcher reported a non-markdown file: ${nonMarkdown[0]}`);
  }

  await watcher.close();
  fs.rmSync(root, { recursive: true, force: true });

  if (failures.length) {
    console.error('WATCH FD TEST: FAIL');
    failures.forEach((f) => console.error('  - ' + f));
    process.exit(1);
  }
  console.log('WATCH FD TEST: PASS');
}

run().catch((err) => {
  console.error('watch-fds-test error:', err);
  process.exit(3);
});
