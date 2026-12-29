'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { createRouterLink, PATH, HELLO } = require('../server/router-link');

function setup(over = {}) {
  let kept = null, clock = 1_000_000, writes = 0; const routes = {};
  const app = Object.fromEntries(['get', 'post', 'delete'].map(m => [m, (p, fn) => { routes[`${m} ${p}`] = fn; }]));
  const link = createRouterLink({ id: 'demo', name: 'Demo', prefix: 'dmo', store: { get: () => kept, set: v => { kept = v; writes++; } }, now: () => clock, pages: [{ id: 'a' }], ...over });
  link.publicRoutes(app); link.ownerRoutes(app, { who: r => r.user });
  app.get('/x', link.byCode((q, s, who) => s.json({ who })));
  const call = async (key, { user, auth } = {}) => {
    const res = { code: 200, head: {}, set(k, v) { this.head[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; } };
    await routes[key]({ user, headers: auth ? { authorization: `Bearer ${auth}` } : {} }, res, e => { throw e; }); return res;
  };
  return { link, call, kept: () => kept, writes: () => writes, later: ms => { clock += ms; } };
}

test('the description is public and holds no code', async () => {
  const s = setup(); await s.call('post /api/router/code', { user: 'ann' });
  const r = await s.call(`get ${PATH}`); assert.equal(r.body.id, 'demo'); assert.equal(r.body.probe, HELLO); assert.doesNotMatch(JSON.stringify(r.body), /dmo_/);
});

test('a code works, is kept only as a hash, belongs to one person, and a new one ends the old one', async () => {
  const s = setup(); const make = async user => (await s.call('post /api/router/code', { user })).body.code;
  const a = await make('ann'), b = await make('bob');
  assert.match(a, /^dmo_[A-Za-z0-9_-]{43}$/); assert.ok(!s.kept().includes(a));
  assert.equal((await s.call('get /x', { auth: a })).body.who, 'ann'); assert.equal((await s.call('get /x', { auth: b })).body.who, 'bob');
  const a2 = await make('ann'); assert.equal((await s.call('get /x', { auth: a })).code, 401); assert.equal((await s.call(`get ${HELLO}`, { auth: a2 })).code, 200);
  await s.call('delete /api/router/code', { user: 'ann' });
  assert.equal((await s.call('get /x', { auth: a2 })).code, 401); assert.equal((await s.call('get /x', { auth: b })).code, 200);
});

test('no code, a wrong one, and no sign-in are refused', async () => {
  const s = setup(); await s.call('post /api/router/code', { user: 'ann' });
  for (const auth of [undefined, 'x', `dmo_${'a'.repeat(43)}`, `eea_${'a'.repeat(43)}`]) assert.equal((await s.call('get /x', { auth })).code, 401);
  assert.equal((await s.call('post /api/router/code')).code, 401);
});

test('use is written once a minute, and two codes made at once are both kept', async () => {
  const s = setup(); const [a, b] = await Promise.all(['ann', 'bob'].map(user => s.call('post /api/router/code', { user })));
  assert.equal((await s.call('get /x', { auth: a.body.code })).code, 200); assert.equal((await s.call('get /x', { auth: b.body.code })).code, 200);
  const n = s.writes(); await s.call('get /x', { auth: a.body.code }); assert.equal(s.writes(), n);
  s.later(61_000); await s.call('get /x', { auth: a.body.code }); assert.equal(s.writes(), n + 1);
});

test('a bad set-up is refused at the start', () => {
  for (const bad of [{ id: 'A' }, { prefix: 'toolong' }, { name: '' }, { store: null }]) assert.throws(() => setup(bad), /router-link/);
});
