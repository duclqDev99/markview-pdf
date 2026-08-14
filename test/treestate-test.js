'use strict';

// Unit test for the sidebar's collapse state (src/shared/treeState.js).
//
// The collapsed set used to be re-derived from the DOM on every render, which could not
// express "collapse everything" and did not survive a restart. treeState owns it as data
// instead: which paths are collapsible, how the set is pruned when a project is removed,
// and how it round-trips through localStorage.
//
// Run with: node test/treestate-test.js

const {
  collectCollapsiblePaths,
  pruneCollapsed,
  parseCollapsed,
  serializeCollapsed,
  isAllCollapsed,
} = require('../src/shared/treeState');

const failures = [];

function check(name, cond, detail) {
  console.log(`${cond ? 'ok  ' : 'FAIL'}  ${name}${cond || !detail ? '' : ' — ' + detail}`);
  if (!cond) failures.push(name + (detail ? ' — ' + detail : ''));
}

function eqSet(actual, expected) {
  const a = Array.from(actual).sort();
  const b = Array.from(expected).sort();
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

// Two projects; the second shares a folder NAME with the first to prove paths (not names)
// are what get tracked.
const PROJECTS = [
  {
    root: '/p1',
    name: 'p1',
    tree: [
      {
        name: 'docs',
        path: '/p1/docs',
        type: 'dir',
        children: [
          { name: 'a.md', path: '/p1/docs/a.md', type: 'file' },
          {
            name: 'deep',
            path: '/p1/docs/deep',
            type: 'dir',
            children: [{ name: 'b.md', path: '/p1/docs/deep/b.md', type: 'file' }],
          },
        ],
      },
      { name: 'root.md', path: '/p1/root.md', type: 'file' },
    ],
  },
  {
    root: '/p2',
    name: 'p2',
    tree: [
      {
        name: 'docs',
        path: '/p2/docs',
        type: 'dir',
        children: [{ name: 'c.md', path: '/p2/docs/c.md', type: 'file' }],
      },
    ],
  },
];

// ---- collectCollapsiblePaths: every project root and every directory, no files ----
{
  const all = collectCollapsiblePaths(PROJECTS);
  check(
    'collectCollapsiblePaths returns project roots and all nested dirs',
    eqSet(all, ['/p1', '/p1/docs', '/p1/docs/deep', '/p2', '/p2/docs']),
    JSON.stringify(Array.from(all))
  );
  check(
    'collectCollapsiblePaths never includes files',
    !Array.from(all).some((p) => p.endsWith('.md')),
    JSON.stringify(Array.from(all))
  );
  check('collectCollapsiblePaths tolerates no projects', eqSet(collectCollapsiblePaths([]), []));
  check('collectCollapsiblePaths tolerates a project with no tree', eqSet(collectCollapsiblePaths([{ root: '/x' }]), ['/x']));
}

// ---- isAllCollapsed: drives the toggle button's direction ----
{
  const all = collectCollapsiblePaths(PROJECTS);
  check('isAllCollapsed is true when every collapsible path is collapsed', isAllCollapsed(PROJECTS, all));
  check('isAllCollapsed is false when one dir is still open', !isAllCollapsed(PROJECTS, new Set(['/p1', '/p1/docs', '/p2', '/p2/docs'])));
  check('isAllCollapsed is false for an empty set', !isAllCollapsed(PROJECTS, new Set()));
  check('isAllCollapsed is false when there is nothing to collapse', !isAllCollapsed([], new Set()));
  check(
    'isAllCollapsed ignores stale paths from removed projects',
    isAllCollapsed(PROJECTS, new Set([...all, '/gone', '/gone/docs']))
  );
}

// ---- pruneCollapsed: removing a project must not leak its paths forever ----
{
  const set = new Set(['/p1', '/p1/docs', '/p1/docs/deep', '/p2', '/p2/docs']);
  const pruned = pruneCollapsed(set, '/p1');
  check('pruneCollapsed drops the removed root and its descendants', eqSet(pruned, ['/p2', '/p2/docs']), JSON.stringify(Array.from(pruned)));
  check('pruneCollapsed does not mutate the input set', set.size === 5);
  check(
    'pruneCollapsed keeps a sibling whose path merely shares a prefix',
    eqSet(pruneCollapsed(new Set(['/p1', '/p10/docs']), '/p1'), ['/p10/docs'])
  );
}

// ---- parse/serialize: what actually lands in localStorage ----
{
  check('parseCollapsed reads a JSON array into a Set', eqSet(parseCollapsed('["/a","/b"]'), ['/a', '/b']));
  check('parseCollapsed returns an empty Set for null', eqSet(parseCollapsed(null), []));
  check('parseCollapsed returns an empty Set for malformed JSON', eqSet(parseCollapsed('{oops'), []));
  check('parseCollapsed ignores non-array JSON', eqSet(parseCollapsed('{"a":1}'), []));
  check('parseCollapsed drops non-string entries', eqSet(parseCollapsed('["/a",7,null]'), ['/a']));
  const round = parseCollapsed(serializeCollapsed(new Set(['/a', '/b'])));
  check('serializeCollapsed round-trips through parseCollapsed', eqSet(round, ['/a', '/b']));
}

if (failures.length) {
  console.error('\nTREE STATE TEST: FAIL');
  failures.forEach((f) => console.error('  - ' + f));
  process.exit(1);
}
console.log('\nTREE STATE TEST: PASS');
