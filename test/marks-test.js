'use strict';

// Unit test for marked files ("reading bookmarks") — src/shared/marks.js.
//
// A mark is a file the user starred plus where they had read to, so reopening it resumes
// instead of jumping to the top. This covers the data rules: toggling, recording a reading
// position, list order, the cap, pruning when a project is removed, and the localStorage
// round-trip. No Electron, no DOM.
//
// Run with: node test/marks-test.js

const {
  MAX_MARKS,
  parseMarks,
  serializeMarks,
  findMark,
  isMarked,
  toggleMark,
  setPosition,
  pruneByRoot,
  progressLabel,
} = require('../src/shared/marks');

const failures = [];

function check(name, cond, detail) {
  console.log(`${cond ? 'ok  ' : 'FAIL'}  ${name}${cond || !detail ? '' : ' — ' + detail}`);
  if (!cond) failures.push(name + (detail ? ' — ' + detail : ''));
}

const A = { path: '/p1/docs/a.md', root: '/p1', name: 'a.md' };
const B = { path: '/p1/docs/b.md', root: '/p1', name: 'b.md' };
const C = { path: '/p2/c.md', root: '/p2', name: 'c.md' };

// ---- toggleMark ----
{
  const one = toggleMark([], A, 1000);
  check('toggleMark adds a file that was not marked', one.length === 1 && one[0].path === A.path);
  check('a new mark carries its project root', one[0].root === '/p1');
  check('a new mark carries a display name', one[0].name === 'a.md');
  check('a new mark records when it was touched', one[0].updatedAt === 1000);
  check('a new mark has no reading position yet', one[0].scroll === 0 && one[0].ratio === 0 && one[0].headingId === '');

  const off = toggleMark(one, A, 2000);
  check('toggleMark removes a file that was already marked', off.length === 0);
  check('toggleMark does not mutate the input list', one.length === 1);

  const named = toggleMark([], { path: '/p1/docs/derived.md', root: '/p1' }, 1000);
  check('toggleMark derives the display name from the path when absent', named[0].name === 'derived.md');
}

// ---- order: newest first, and reading progress must not reshuffle the list ----
{
  let list = toggleMark([], A, 1000);
  list = toggleMark(list, B, 2000);
  check('the most recently marked file comes first', list[0].path === B.path && list[1].path === A.path);

  const moved = setPosition(list, A.path, { scroll: 500, ratio: 0.5 }, 3000);
  check(
    'recording a reading position keeps the list order stable',
    moved[0].path === B.path && moved[1].path === A.path,
    moved.map((m) => m.name).join(',')
  );
}

// ---- setPosition ----
{
  const list = toggleMark([], A, 1000);
  const at = setPosition(list, A.path, { scroll: 1234.6, ratio: 0.68, headingId: 'sec-2' }, 5000);
  check('setPosition stores the scroll offset', at[0].scroll === 1234.6);
  check('setPosition stores the progress ratio', at[0].ratio === 0.68);
  check('setPosition stores the nearest heading id', at[0].headingId === 'sec-2');
  check('setPosition refreshes updatedAt', at[0].updatedAt === 5000);
  check('setPosition does not mutate the input list', list[0].scroll === 0);

  check('setPosition ignores a file that is not marked', setPosition(list, '/nope.md', { scroll: 9 }, 5000)[0].scroll === 0);
  check('setPosition clamps a ratio above 1', setPosition(list, A.path, { ratio: 3 }, 1)[0].ratio === 1);
  check('setPosition clamps a negative ratio', setPosition(list, A.path, { ratio: -2 }, 1)[0].ratio === 0);
  check('setPosition clamps a negative scroll', setPosition(list, A.path, { scroll: -50 }, 1)[0].scroll === 0);
  check('setPosition keeps the previous heading when none is given', setPosition(at, A.path, { scroll: 10 }, 1)[0].headingId === 'sec-2');
}

// ---- findMark / isMarked ----
{
  const list = toggleMark(toggleMark([], A, 1), B, 2);
  check('findMark returns the matching mark', findMark(list, A.path).name === 'a.md');
  check('findMark returns null when absent', findMark(list, '/nope.md') === null);
  check('findMark tolerates a null list', findMark(null, A.path) === null);
  check('isMarked is true for a marked file', isMarked(list, B.path));
  check('isMarked is false for an unmarked file', !isMarked(list, C.path));
}

// ---- cap ----
{
  let list = [];
  for (let i = 0; i < MAX_MARKS + 5; i++) {
    list = toggleMark(list, { path: `/p1/f${i}.md`, root: '/p1' }, i);
  }
  check(`the list is capped at ${MAX_MARKS}`, list.length === MAX_MARKS, String(list.length));
  check('the cap drops the oldest marks, not the newest', list[0].path === `/p1/f${MAX_MARKS + 4}.md`);
  check('the oldest mark is gone once the cap is hit', !isMarked(list, '/p1/f0.md'));
}

// ---- pruneByRoot ----
{
  let list = toggleMark(toggleMark(toggleMark([], A, 1), B, 2), C, 3);
  const pruned = pruneByRoot(list, '/p1');
  check('pruneByRoot drops every mark of the removed project', pruned.length === 1 && pruned[0].path === C.path);
  check('pruneByRoot does not mutate the input list', list.length === 3);
  check(
    'pruneByRoot keeps a project whose root merely shares a prefix',
    pruneByRoot(toggleMark([], { path: '/p10/x.md', root: '/p10' }, 1), '/p1').length === 1
  );
  check(
    'pruneByRoot falls back to the path when a mark has no root',
    pruneByRoot([{ path: '/p1/legacy.md', name: 'legacy.md' }], '/p1').length === 0
  );
}

// ---- parse / serialize ----
{
  let list = toggleMark([], A, 1000);
  list = setPosition(list, A.path, { scroll: 42, ratio: 0.5, headingId: 'h' }, 2000);
  const round = parseMarks(serializeMarks(list));
  check('marks round-trip through storage', round.length === 1 && round[0].scroll === 42 && round[0].headingId === 'h');

  check('parseMarks returns an empty list for null', parseMarks(null).length === 0);
  check('parseMarks returns an empty list for malformed JSON', parseMarks('{oops').length === 0);
  check('parseMarks ignores non-array JSON', parseMarks('{"a":1}').length === 0);
  check('parseMarks drops entries without a path', parseMarks('[{"name":"x"},{"path":"/ok.md"}]').length === 1);
  check('parseMarks repairs a missing ratio', parseMarks('[{"path":"/ok.md"}]')[0].ratio === 0);
  check('parseMarks clamps a stored ratio above 1', parseMarks('[{"path":"/ok.md","ratio":9}]')[0].ratio === 1);
  check('parseMarks derives a missing name', parseMarks('[{"path":"/dir/ok.md"}]')[0].name === 'ok.md');
  check('parseMarks enforces the cap', parseMarks(JSON.stringify(Array.from({ length: MAX_MARKS + 3 }, (_, i) => ({ path: '/f' + i })))).length === MAX_MARKS);
}

// ---- progressLabel ----
{
  check('progressLabel is empty when nothing has been read', progressLabel({ ratio: 0 }) === '');
  check('progressLabel rounds to a whole percent', progressLabel({ ratio: 0.684 }) === '68%');
  check('progressLabel never shows 0% for a barely-started file', progressLabel({ ratio: 0.002 }) === '1%');
  check('progressLabel reports a finished file as 100%', progressLabel({ ratio: 0.99 }) === '100%');
  check('progressLabel tolerates a missing mark', progressLabel(null) === '');
}

if (failures.length) {
  console.error('\nMARKS TEST: FAIL');
  failures.forEach((f) => console.error('  - ' + f));
  process.exit(1);
}
console.log('\nMARKS TEST: PASS');
