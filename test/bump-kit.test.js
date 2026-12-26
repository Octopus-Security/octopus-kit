'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const load = () => import('../scripts/bump-kit.mjs');

test('rewriteDep handles tarball and github: forms and leaves other deps alone', async () => {
  const { rewriteDep, currentTag, TARBALL } = await load();
  const a = '{"dependencies":{"express":"^4","octopus-kit":"https://codeload.github.com/Octopus-Security/octopus-kit/tar.gz/refs/tags/v0.1.0"}}';
  const out = rewriteDep(a, 'v0.2.0');
  assert.ok(out.includes(TARBALL('v0.2.0')) && out.includes('"express":"^4"'));
  assert.equal(currentTag(a), 'v0.1.0');
  const b = '{"dependencies":{"octopus-kit": "github:Octopus-Security/octopus-kit#v0.1.0"}}';
  assert.ok(rewriteDep(b, 'v0.2.0').includes('codeload.github.com'));
  assert.equal(rewriteDep('{"dependencies":{"express":"^4"}}', 'v0.2.0'), null);
});

test('an app pinned to a commit is seen and moved too, to a tag or to another commit', async () => {
  const { rewriteDep, currentTag, TARBALL } = await load();
  const old = '89fa6e1681c1ac1808974f591218f048b2689114', next = 'de8363387f4dcc6c7936930a12d56513f8ac023b';
  const a = `{"dependencies":{"octopus-kit":"https://codeload.github.com/Octopus-Security/octopus-kit/tar.gz/${old}"}}`;
  assert.equal(currentTag(a), old);
  assert.equal(currentTag(rewriteDep(a, next)), next);
  assert.ok(rewriteDep(a, next).includes(`/tar.gz/${next}"`));
  assert.ok(rewriteDep(a, 'v0.8.0').includes(TARBALL('v0.8.0')) && TARBALL('v0.8.0').endsWith('/refs/tags/v0.8.0'));
});
