'use strict';

// Unit test for the file-tree scanner. Plain Node: `node test/tree-test.js`
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildTree } = require('../src/shared/fileTree');

function mk(p, content) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content || '');
}

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mvtree-'));
  mk(path.join(root, 'a.md'), '# a');
  mk(path.join(root, 'b.txt'), 'not markdown');
  mk(path.join(root, 'sub', 'c.md'), '# c');
  mk(path.join(root, 'zsub', 'deep', 'd.markdown'), '# d');
  fs.mkdirSync(path.join(root, 'empty'), { recursive: true });
  mk(path.join(root, 'node_modules', 'x.md'), '# should be ignored');
  mk(path.join(root, '.hidden', 'h.md'), '# should be ignored');
  mk(path.join(root, 'dist', 'y.md'), '# should be ignored');

  const tree = await buildTree(root, 0);
  const names = tree.map((n) => `${n.type}:${n.name}`);

  const checks = {
    'dirs before files, sorted': JSON.stringify(names) === JSON.stringify(['dir:sub', 'dir:zsub', 'file:a.md']),
    'sub contains c.md': tree.find((n) => n.name === 'sub')?.children?.[0]?.name === 'c.md',
    'nested .markdown found': tree.find((n) => n.name === 'zsub')?.children?.[0]?.children?.[0]?.name === 'd.markdown',
    'empty dir pruned': !tree.some((n) => n.name === 'empty'),
    'node_modules ignored': !tree.some((n) => n.name === 'node_modules'),
    'dotdir ignored': !tree.some((n) => n.name === '.hidden'),
    'dist ignored': !tree.some((n) => n.name === 'dist'),
    'non-md excluded': !tree.some((n) => n.name === 'b.txt'),
  };

  let ok = true;
  for (const [k, v] of Object.entries(checks)) {
    console.log((v ? 'PASS' : 'FAIL') + ' - ' + k);
    if (!v) ok = false;
  }
  console.log('top-level:', JSON.stringify(names));
  fs.rmSync(root, { recursive: true, force: true });
  process.exit(ok ? 0 : 1);
})();
