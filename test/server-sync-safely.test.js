'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
let S; try { S = require('sequelize'); require('sqlite3'); } catch { /* skipped below */ }
const { syncSafely } = require('../server');
const skip = S ? false : 'sequelize or sqlite3 is not installed';
const quiet = { warn() {}, error() {}, log() {} };

function open(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-sync-'));
  const db = new S.Sequelize({ dialect: 'sqlite', storage: path.join(dir, 'x.db'), logging: false });
  t.after(async () => { await db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const D = S.DataTypes;
  const Essay = db.define('Essay', { title: D.STRING });
  const Citation = db.define('Citation', { text: D.STRING });
  const Check = db.define('Check', { score: D.INTEGER, essayId: { type: D.INTEGER, allowNull: false } });
  Essay.hasMany(Citation, { foreignKey: 'essayId' }); Citation.belongsTo(Essay, { foreignKey: 'essayId' });
  Essay.hasMany(Check, { foreignKey: 'essayId' }); Check.belongsTo(Essay, { foreignKey: 'essayId' });
  const Pay = db.define('Pay', { source: { type: D.INTEGER, allowNull: false }, day: { type: D.STRING, allowNull: false }, code: { type: D.STRING, unique: true } },
    { indexes: [{ unique: true, fields: ['source', 'day'] }, { fields: ['day'] }] });
  return { db, D, Essay, Citation, Check, Pay };
}
const uniques = async (db, table) => {
  const out = [];
  for (const ix of (await db.query(`PRAGMA index_list('${table}')`))[0].filter((i) => i.unique)) out.push((await db.query(`PRAGMA index_info('${ix.name}')`))[0].map((c) => c.name).join('+'));
  return out.sort();
};

test('starting again and again keeps every row and every link', { skip }, async (t) => {
  const { db, Essay, Citation, Check, Pay } = open(t);
  assert.deepEqual((await syncSafely(db)).created.sort(), ['Checks', 'Citations', 'Essays', 'Pays']);
  const e = await Essay.create({ title: 'a' });
  await Citation.create({ essayId: e.id }); await Check.create({ essayId: e.id });
  await Pay.bulkCreate([{ source: 1, day: 'a', code: 'x' }, { source: 1, day: 'b', code: 'y' }, { source: 2, day: 'a' }]);
  for (let i = 0; i < 3; i++) assert.deepEqual(await syncSafely(db), { created: [], added: [], repaired: [] });
  assert.equal(await Citation.count({ where: { essayId: e.id } }), 1);
  assert.equal(await Check.count(), 1);
  assert.equal(await Pay.count(), 3);
  await assert.rejects(Pay.create({ source: 1, day: 'a' }), /unique|Validation/i);
});

test('a table that alter damaged is repaired once, with its rows, extra columns and indexes', { skip }, async (t) => {
  const { db, Pay } = open(t);
  await db.sync(); await db.sync({ alter: true });
  assert.ok((await uniques(db, 'Pays')).includes('source'), 'alter no longer does this: this helper can go');
  await db.query('ALTER TABLE Pays ADD COLUMN old_note TEXT');
  await db.query('CREATE INDEX by_hand ON Pays (old_note)');
  await Pay.create({ id: 7, source: 1, day: 'a', code: 'x' });
  await db.query("UPDATE Pays SET old_note = 'keep me'");
  const said = [];
  assert.deepEqual((await syncSafely(db, { log: { ...quiet, warn: (m) => said.push(m) } })).repaired, ['Pays']);
  assert.match(said.join(), /repaired Pays/);
  assert.deepEqual(await uniques(db, 'Pays'), ['code', 'source+day']);
  await Pay.create({ source: 1, day: 'b' });
  const [r] = (await db.query('SELECT * FROM Pays WHERE id = 7'))[0];
  assert.equal(r.old_note, 'keep me'); assert.equal(r.code, 'x');
  const names = (await db.query("SELECT name FROM sqlite_master WHERE name = 'by_hand' OR name LIKE '%before_repair'"))[0].map((x) => x.name);
  assert.deepEqual(names, ['by_hand']);
  assert.deepEqual((await syncSafely(db)).repaired, []);
});

test('a repair that cannot work changes nothing, and the app still starts', { skip }, async (t) => {
  const { db, D, Pay } = open(t);
  await db.sync(); await db.sync({ alter: true });
  await Pay.create({ source: 1, day: 'a' });
  const Slip = db.define('Slip', { payId: { type: D.INTEGER, references: { model: 'Pays', key: 'id' }, onDelete: 'CASCADE' } });
  await Slip.sync(); await Slip.create({ payId: 1 });
  const said = [];
  assert.deepEqual((await syncSafely(db, { log: { ...quiet, error: (m) => said.push(m) } })).repaired, []);
  assert.match(said.join(), /Slips points at it/);
  assert.equal(await Pay.count(), 1); assert.equal(await Slip.count(), 1);
});

test('missing columns are added to a table that has rows', { skip }, async (t) => {
  const { db, D, Essay } = open(t);
  await db.sync(); await Essay.create({ title: 'a' });
  const More = db.define('Essay', { title: D.STRING, words: D.INTEGER, kind: { type: D.STRING, allowNull: false, defaultValue: 'plain' }, must: { type: D.STRING, allowNull: false }, seen: { type: D.DATE, defaultValue: D.NOW } });
  const { added } = await syncSafely(db, { models: [More], log: quiet });
  assert.deepEqual(added, ['Essays.words', 'Essays.kind', 'Essays.must', 'Essays.seen']);
  assert.deepEqual((({ title, words, kind, must }) => ({ title, words, kind, must }))((await More.findOne()).toJSON()), { title: 'a', words: null, kind: 'plain', must: null });
});
