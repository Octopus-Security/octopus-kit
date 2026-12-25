'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { userData, ownedRows } = require('../server/user-data');
const { fakeRes, silent } = require('./helpers');

const TICKET = 'a'.repeat(64);
const answer = (status, body) => async () => ({ status, ok: status < 300, json: async () => body });
const yes = action => answer(200, { success: true, username: 'sam', userId: 7, action });

function make(fetchImpl, over = {}) {
  const calls = [];
  const h = userData({
    slug: 'demo', authUrl: 'http://auth/', fetchImpl, log: silent,
    exportData: async who => { calls.push(['export', who]); return { notes: [1] }; },
    deleteData: async who => { calls.push(['delete', who]); return { notes: 1 }; }, ...over,
  });
  return { calls, ask: async (headers = { 'x-data-ticket': TICKET }, extra = {}) => { const res = fakeRes(); await h({ headers, ...extra }, res); return res; } };
}

test('the person and the action come from auth, never from the request', async () => {
  let sent;
  const m = make(async (url, o) => { sent = { url, body: JSON.parse(o.body) }; return yes('export')(); });
  const res = await m.ask(undefined, { body: { username: 'alex', action: 'delete' }, query: { username: 'alex' } });
  assert.equal(sent.url, 'http://auth/api/auth/data-ticket/redeem');
  assert.deepEqual(sent.body, { ticket: TICKET, app: 'demo' });
  assert.deepEqual(m.calls, [['export', { username: 'sam', userId: 7 }]]);
  assert.deepEqual(res.body, { userData: 1, app: 'demo', action: 'export', data: { notes: [1] } });
  assert.equal(res.headers['Cache-Control'], 'no-store');
});

test('delete answers with counts', async () => {
  const m = make(yes('delete'));
  assert.deepEqual((await m.ask()).body.deleted, { notes: 1 });
});

test('nothing happens without a good ticket', async () => {
  let asked = 0;
  const none = make(async () => { asked++; return yes('delete')(); });
  assert.equal((await none.ask({})).code, 401);
  assert.equal((await none.ask({ 'x-data-ticket': '../../x' })).code, 401);
  assert.equal(asked, 0, 'auth is not asked about something that cannot be a ticket');

  const cases = [
    [answer(403, {}), 403], [answer(500, {}), 503], [async () => { throw new Error('down'); }, 503],
    [answer(200, {}), 403], [answer(200, { success: true, username: '', action: 'delete' }), 403],
    [answer(200, { success: true, username: 'sam', action: 'other' }), 403],
    [answer(200, { success: false, username: 'sam', action: 'delete' }), 403],
  ];
  for (const [f, code] of cases) {
    const m = make(f);
    assert.equal((await m.ask()).code, code);
    assert.deepEqual(m.calls, []);
  }
  const lost = make(yes('delete'), { authUrl: '' });
  assert.equal((await lost.ask()).code, 503);
  assert.deepEqual(lost.calls, []);
});

test('a failure says so and does not leak why', async () => {
  const res = await make(yes('delete'), { deleteData: async () => { throw new Error('SQLITE_BUSY /data/sam.db'); } }).ask();
  assert.equal(res.code, 500);
  assert.ok(!JSON.stringify(res.body).includes('SQLITE'));
});

test('ownedRows only ever touches the rows of that person', async () => {
  const seen = [];
  const sequelize = { transaction: fn => fn('tx') };
  const model = name => ({
    name, sequelize, getTableName: () => name,
    findAll: async o => { seen.push(['find', name, o]); return [{ toJSON: () => ({ id: 1 }) }]; },
    destroy: async o => { seen.push(['destroy', name, o]); return 2; },
  });
  const r = ownedRows([{ model: model('child'), where: async who => ({ parent: `of ${who.username}` }) }, { model: model('parent'), column: 'userId', by: 'userId' }], { omit: ['token'] });
  assert.deepEqual(await r.exportData({ username: 'sam', userId: 7 }), { child: [{ id: 1 }], parent: [{ id: 1 }] });
  assert.deepEqual(await r.deleteData({ username: 'sam', userId: 7 }), { child: 2, parent: 2 });
  assert.deepEqual(seen, [
    ['find', 'child', { where: { parent: 'of sam' }, attributes: { exclude: ['token'] } }],
    ['find', 'parent', { where: { userId: 7 }, attributes: { exclude: ['token'] } }],
    ['destroy', 'child', { where: { parent: 'of sam' }, transaction: 'tx' }],
    ['destroy', 'parent', { where: { userId: 7 }, transaction: 'tx' }],
  ]);
  const byName = ownedRows([model('notes')]);
  for (const who of [{}, { username: '' }, { username: null }]) await assert.rejects(byName.deleteData(who), /no person/);
});
