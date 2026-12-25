'use strict';
/**
 * SQLite helpers for Sequelize apps. Zero dependencies (Sequelize is PASSED IN).
 *
 *   sqlitePragmas(sequelize, { wal, busyMs })   pragmas on EVERY new connection
 *   syncSafely(sequelize, { models, log })      tables and columns at start, never rebuilding a healthy table
 *   createUserDbCache(factory, { max })         LRU of per-user databases
 */

function pragmaSql({ wal = true, busyMs = 5000 } = {}) {
  const ms = Math.max(0, Math.floor(Number(busyMs)) || 0);
  return [
    wal ? 'PRAGMA journal_mode=WAL;' : null,
    `PRAGMA busy_timeout=${ms};`,
    wal ? 'PRAGMA synchronous=NORMAL;' : null,
  ].filter(Boolean).join(' ');
}

/**
 * Installs the pragmas on every connection the sqlite dialect hands out. Sequelize's sqlite
 * connection manager never fires the `afterConnect` hook (verified: it overrides getConnection
 * and skips the base class's connect path), so this wraps getConnection and tunes each new
 * handle once, tracked in a WeakSet. That covers the default connection AND the separate
 * per-transaction handles. busy_timeout and synchronous are per connection; journal_mode=WAL
 * persists in the file. WAL writes -wal and -shm beside the database, so it must sit in a
 * mounted directory; on a single-file bind mount pass `wal: false`.
 * Returns the SQL it will run. Call before the first query.
 */
function sqlitePragmas(sequelize, opts = {}) {
  const sql = pragmaSql(opts);
  const cm = sequelize.connectionManager;
  const orig = cm.getConnection.bind(cm);
  const tuned = new WeakSet();
  cm.getConnection = async function withPragmas(options) {
    const connection = await orig(options);
    if (!tuned.has(connection)) {
      tuned.add(connection);
      await new Promise((resolve, reject) => connection.exec(sql, (err) => (err ? reject(err) : resolve())));
    }
    return connection;
  };
  return sql;
}

const quote = (name) => '`' + String(name).replace(/`/g, '``') + '`';
const tableOf = (m) => { const t = m.getTableName(); return typeof t === 'string' ? t : t.tableName; };
const key = (cols) => [...cols].sort().join('\0');

/** The unique rules a model asks for, as lists of column names. */
function declaredUniques(model) {
  const column = (f) => { const n = typeof f === 'string' ? f : f.name || f.attribute; return (model.rawAttributes[n] && model.rawAttributes[n].field) || n; };
  const out = [];
  for (const ix of model.options.indexes || []) if (ix.unique || ix.type === 'UNIQUE') out.push(ix.fields.map(column));
  for (const u of Object.values(model.uniqueKeys || {})) out.push(u.fields.map(column));
  for (const [n, a] of Object.entries(model.rawAttributes)) if (a.unique === true) out.push([a.field || n]);
  return out;
}

/**
 * Creates missing tables, columns and indexes. Use it at every start INSTEAD of `sync({ alter: true })`.
 *
 * WHY: on SQLite, `alter` copies each table out, DROPS it and copies it back, at every single start. Found 2026-12-25:
 *   - dropping a parent table runs its foreign keys. Author lost the link from every citation to its essay, and every
 *     row of a table that cascades, each time it started;
 *   - a unique rule over two columns comes back as one unique rule PER COLUMN. Budget then refused a second paycheck
 *     from the same job, and Games a second recipe for the same game.
 *
 * This never rebuilds a healthy table. A table already damaged in the second way is rebuilt once, in one transaction,
 * with every row and every extra column kept; if anything about it fails, the table stays exactly as it was and the app
 * still starts. What it does NOT do is change an existing column (its type, or whether it may be empty): write that
 * migration by hand. A new column must be nullable or have a plain default, else it is added as nullable.
 *
 * Returns { created, added, repaired }: table names, "table.column" names, table names.
 */
async function syncSafely(sequelize, { models, log = console } = {}) {
  let list = models;
  if (!list) { list = []; sequelize.modelManager.forEachModel((m) => { if (m) list.push(m); }); } // parents first
  const done = { created: [], added: [], repaired: [] };
  const rows = async (sql, options) => (await sequelize.query(sql, options))[0];
  const tables = async () => new Set((await rows("SELECT name FROM sqlite_master WHERE type = 'table'")).map((r) => r.name));
  const have = await tables();

  for (const model of list) {
    const table = tableOf(model);
    if (!have.has(table)) { await model.sync(); done.created.push(table); continue; }
    const columns = new Set((await rows(`PRAGMA table_info(${quote(table)})`)).map((c) => c.name));
    for (const [name, attr] of Object.entries(model.rawAttributes)) {
      const field = attr.field || name;
      if (columns.has(field) || attr.type.key === 'VIRTUAL') continue;
      const plain = ['string', 'number', 'boolean'].includes(typeof attr.defaultValue);
      if (attr.allowNull === false && !plain) log.warn(`[db] ${table}.${field} has no plain default, so it was added as a column that may be empty`);
      await sequelize.getQueryInterface().addColumn(table, field, {
        type: attr.type, allowNull: !(attr.allowNull === false && plain), ...(plain && { defaultValue: attr.defaultValue }),
      });
      done.added.push(`${table}.${field}`);
    }
    try { if (await repairUniques(sequelize, model, { rows, log })) done.repaired.push(table); } catch (err) {
      log.error(`[db] ${table} still has a wrong unique rule, and could not be repaired: ${err.message}. Its rows are untouched.`);
    }
    await model.sync(); // no options: an existing table only gains the indexes it lacks
  }
  return done;
}

/** Removes a unique rule that covers only PART of a declared one. True when the table was repaired. */
async function repairUniques(sequelize, model, { rows, log }) {
  const table = tableOf(model);
  const declared = declaredUniques(model);
  const wanted = new Set(declared.map(key));
  const uniques = [];
  const indexes = await rows(`PRAGMA index_list(${quote(table)})`);
  for (const ix of indexes) {
    if (!ix.unique || ix.origin === 'pk') continue;
    uniques.push({ ...ix, cols: (await rows(`PRAGMA index_info(${quote(ix.name)})`)).map((c) => c.name) });
  }
  const wrong = uniques.filter((u) => !wanted.has(key(u.cols)) && declared.some((d) => d.length > u.cols.length && u.cols.every((c) => d.includes(c))));
  if (!wrong.length) return false;

  // Dropping a table runs the foreign keys that point at it, which is the very loss this file is about.
  for (const { name } of await rows("SELECT name FROM sqlite_master WHERE type = 'table'")) {
    if (name !== table && (await rows(`SELECT "table" AS parent FROM pragma_foreign_key_list(${sequelize.escape(name)})`)).some((f) => f.parent === table)) throw new Error(`${name} points at it`);
  }

  const old = `${table}__before_repair`;
  await sequelize.transaction({ type: 'IMMEDIATE' }, async (transaction) => {
    const q = (sql) => rows(sql, { transaction });
    const kept = await q(`SELECT name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL AND tbl_name = ${sequelize.escape(table)}`);
    const before = await q(`PRAGMA table_info(${quote(table)})`);
    await q(`ALTER TABLE ${quote(table)} RENAME TO ${quote(old)}`);
    for (const ix of kept) await q(`DROP INDEX ${quote(ix.name)}`);
    await model.sync({ transaction });
    const now = new Set((await q(`PRAGMA table_info(${quote(table)})`)).map((c) => c.name));
    for (const c of before) if (!now.has(c.name)) await q(`ALTER TABLE ${quote(table)} ADD COLUMN ${quote(c.name)} ${c.type}`);
    const cols = before.map((c) => quote(c.name)).join(', ');
    await q(`INSERT INTO ${quote(table)} (${cols}) SELECT ${cols} FROM ${quote(old)}`);
    const count = async (t) => (await q(`SELECT COUNT(*) AS n FROM ${quote(t)}`))[0].n;
    if (await count(table) !== await count(old)) throw new Error('not every row was copied');
    await q(`DROP TABLE ${quote(old)}`);
    const names = new Set((await q(`PRAGMA index_list(${quote(table)})`)).map((i) => i.name));
    const bad = new Set(wrong.map((w) => w.name));
    for (const ix of kept) if (!names.has(ix.name) && !bad.has(ix.name)) await q(ix.sql);
  });
  log.warn(`[db] repaired ${table}: it wrongly allowed only one row per ${wrong.map((w) => w.cols.join('+')).join(' and per ')}. Every row was kept.`);
  return true;
}

async function closeInstance(inst) {
  try {
    if (inst && typeof inst.close === 'function') await inst.close();
    else if (inst && inst.sequelize && typeof inst.sequelize.close === 'function') await inst.sequelize.close();
  } catch { /* closing is best effort */ }
}

/**
 * LRU cache of per-user database instances.
 *
 * `factory(key)` builds (or returns a promise of) an instance. The key must ALREADY be
 * validated by the caller (the cache never sanitises it). Use `cache.use(key, fn)` so the
 * instance is reference-counted: an evicted instance that a request is still using is
 * closed only after the last release, never under it. `cache.get` / `acquire` are the
 * lower-level forms; every `acquire` must be paired with its `release`.
 */
function createUserDbCache(factory, { max = 200 } = {}) {
  if (typeof factory !== 'function') throw new TypeError('factory must be a function');
  const limit = Math.max(1, Math.floor(max) || 1);
  const map = new Map(); // key -> entry; insertion order = recency (oldest first)

  function evict() {
    for (const [key, e] of map) {
      if (map.size <= limit) break;
      map.delete(key);
      e.evicted = true;
      if (e.refs === 0) e.promise.then(closeInstance, () => {});
    }
  }

  async function acquire(key) {
    let e = map.get(key);
    if (e) { map.delete(key); map.set(key, e); } // touch
    else {
      e = { refs: 0, evicted: false };
      e.promise = Promise.resolve().then(() => factory(key));
      e.promise.catch(() => { if (map.get(key) === e) map.delete(key); });
      map.set(key, e);
      evict();
    }
    e.refs++;
    let db;
    try { db = await e.promise; } catch (err) { e.refs--; throw err; }
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      e.refs--;
      if (e.evicted && e.refs === 0) closeInstance(db);
    };
    return { db, release };
  }

  async function use(key, fn) {
    const { db, release } = await acquire(key);
    try { return await fn(db); } finally { release(); }
  }

  async function get(key) {
    const { db, release } = await acquire(key);
    release();
    return db;
  }

  async function clear() {
    const entries = [...map.values()];
    map.clear();
    for (const e of entries) {
      e.evicted = true;
      if (e.refs === 0) await e.promise.then(closeInstance, () => {});
    }
  }

  return { acquire, use, get, clear, get size() { return map.size; }, has: (k) => map.has(k) };
}

module.exports = { sqlitePragmas, syncSafely, createUserDbCache, pragmaSql };
