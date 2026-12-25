'use strict';
/**
 * user-data.js — "give me my data" and "delete my data", answered the same way by every app.
 *
 * The person asks once, on the Account page of octopus-auth, with their password and code.
 * Auth then calls each app they ticked:
 *
 *   auth -> app    POST /api/user-data         X-Data-Ticket: <64 hex>
 *   app  -> auth   POST /api/auth/data-ticket/redeem   { ticket, app: <slug> }
 *                  -> { success, username, userId, action: 'export' | 'delete' }
 *   app  -> auth   { userData: 1, app, action, data }  or  { userData: 1, app, action, deleted }
 *
 * WHY A TICKET and not X-Internal-Secret: many services share that secret, so any one of them,
 * once broken into, could empty everybody's account in every app. A ticket is made for one
 * person, one app and one action, works once, and lives a minute. The app never reads a name
 * from the request: who and what come only from auth.
 *
 * FAILS CLOSED: no ticket is 401, a ticket auth does not know is 403, auth unreachable is 503.
 *
 *   app.post('/api/user-data', userData({ slug: 'shopper', authUrl, ...ownedRows([Recipe, PCBuild]) }));
 *
 * Mount it BEFORE the login check, the app gate and any same-site guard: the caller is a server
 * with no session, and somebody whose access was taken away may still have their data.
 */

const TICKET_RE = /^[a-f0-9]{64}$/;
const ACTIONS = new Set(['export', 'delete']);

/**
 * @param {object} o
 * @param {string} o.slug       this app in hub-apps.json
 * @param {string} o.authUrl    octopus-auth, as this container reaches it
 * @param {(who:{username:string,userId:number})=>Promise<object>} o.exportData  JSON-able data
 * @param {(who:{username:string,userId:number})=>Promise<object>} o.deleteData  counts, e.g. { recipes: 3 }
 */
function userData({ slug, authUrl, exportData, deleteData, timeoutMs = 5000, fetchImpl, log = console } = {}) {
  if (!slug) throw new Error('userData: slug is required');
  if (typeof exportData !== 'function' || typeof deleteData !== 'function') throw new Error('userData: exportData and deleteData are required');
  const doFetch = fetchImpl || ((...a) => fetch(...a));
  const base = String(authUrl || '').replace(/\/+$/, '');

  return async function userDataRoute(req, res) {
    const say = (status, body) => res.status(status).json({ userData: 1, app: slug, ...body });
    res.set('Cache-Control', 'no-store');
    const ticket = String((req.headers && req.headers['x-data-ticket']) || '');
    if (!TICKET_RE.test(ticket)) return say(401, { error: 'A data ticket is required.' });

    let who;
    try {
      if (!base) throw new Error('no authUrl configured');
      const r = await doFetch(`${base}/api/auth/data-ticket/redeem`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, redirect: 'manual',
        body: JSON.stringify({ ticket, app: slug }), signal: AbortSignal.timeout(timeoutMs),
      });
      if (r.status === 403) return say(403, { error: 'This ticket is not valid.' });
      if (!r.ok) throw new Error(`auth answered ${r.status}`);
      who = await r.json();
    } catch (err) {
      log.warn(`[user-data] could not check a ticket (${err.message})`);
      return say(503, { error: 'Sign-in could not be reached.' });
    }
    // An answer that does not name a person and an action is not a yes.
    if (!who || who.success !== true || typeof who.username !== 'string' || !who.username || !ACTIONS.has(who.action)) {
      return say(403, { error: 'This ticket is not valid.' });
    }

    const person = { username: who.username, userId: who.userId };
    try {
      if (who.action === 'export') return say(200, { action: 'export', data: await exportData(person) });
      const deleted = await deleteData(person);
      log.log(`[user-data] deleted one account's data: ${JSON.stringify(deleted)}`);
      return say(200, { action: 'delete', deleted });
    } catch (err) {
      log.error(`[user-data] ${who.action} failed: ${err.message}`);
      return say(500, { action: who.action, error: 'It did not work. Nothing was finished.' });
    }
  };
}

const nameOf = m => { const t = m.getTableName ? m.getTableName() : m.name; return typeof t === 'string' ? t : t.tableName; };

/**
 * For an app that keeps everybody in one database and marks rows with a column.
 * Deletes in one transaction, in the order given: list children before parents.
 * An entry may be { model, column, by, omit } or { model, where: async (who, transaction) => ({...}) }.
 * `omit` leaves columns out of the export (a token, a password hash).
 */
function ownedRows(models, { column = 'owner', by = 'username', omit = [] } = {}) {
  const list = models.map(m => (m.model ? m : { model: m }));
  if (!list.length) throw new Error('ownedRows: no models');
  const plain = rows => rows.map(r => (typeof r.toJSON === 'function' ? r.toJSON() : r));
  const where = async (e, who, transaction) => {
    if (e.where) return e.where(who, transaction);
    const v = who[e.by || by];
    // A missing value would match every row that has no owner.
    if (v === undefined || v === null || v === '') throw new Error('no person to match');
    return { [e.column || column]: v };
  };
  return {
    async exportData(who) {
      const out = {};
      for (const e of list) {
        const drop = e.omit || omit;
        out[nameOf(e.model)] = plain(await e.model.findAll({ where: await where(e, who), ...(drop.length && { attributes: { exclude: drop } }) }));
      }
      return out;
    },
    async deleteData(who) {
      return list[0].model.sequelize.transaction(async transaction => {
        const out = {};
        for (const e of list) out[nameOf(e.model)] = await e.model.destroy({ where: await where(e, who, transaction), transaction });
        return out;
      });
    },
  };
}

/** Every row of every table, for an app that gives each person their own database file. */
async function dumpDatabase(sequelize, { omit = {} } = {}) {
  const out = {};
  for (const m of Object.values(sequelize.models)) {
    const drop = omit[m.name] || [];
    out[nameOf(m)] = (await m.findAll(drop.length ? { attributes: { exclude: drop } } : {})).map(r => (typeof r.toJSON === 'function' ? r.toJSON() : r));
  }
  return out;
}

module.exports = { userData, ownedRows, dumpDatabase };
