'use strict';
/**
 * router-link.js — an app's connector for Octopus Router, kept in the app.
 *
 * Router ships no connector for our apps. It reads the app's own description at /.well-known/octopus-router.json, shows
 * the person what it will do, and draws the pages in it (Router: server/extensions.js, page "My apps"). So an app gets a
 * page in Router, or changes it, without a change in Router. docs/router-link.md has every field.
 *
 *   const link = kit.createRouterLink({ id: 'ecom', name: 'Octopus Ecom', prefix: 'ecr', store, gives, make, page, pages });
 *   link.publicRoutes(app);                    // BEFORE the login: the description, and a yes or no for a code
 *   app.get('/api/router/things', link.byCode((req, res, who) => res.json({ items })));   // BEFORE the login too
 *   link.ownerRoutes(app, { who: req => req.user.username });    // BEHIND the login: make a code, turn it off
 *
 * `store` is { get(): string|null, set(string) }, sync or async: one value the app keeps where it keeps its settings.
 *
 * What must hold: the description is public, so it holds no data, no address of a server and no code. A code is shown
 * once and only its SHA-256 is kept; a new one ends the old one. A code opens only the routes wrapped in byCode, never
 * the rest of the app. test/server-router-link.test.js.
 */
const crypto = require('node:crypto');

const PATH = '/.well-known/octopus-router.json';
const HELLO = '/api/router/hello';
const hash = code => crypto.createHash('sha256').update(code).digest('hex');

function createRouterLink({ id, name, prefix, store, gives = '', make = '', page = '/', pages = [], version = 1, now = Date.now }) {
  if (!/^[a-z][a-z0-9-]{1,30}$/.test(id || '')) throw new Error('router-link: id must be a short lower-case name');
  if (!/^[a-z]{3}$/.test(prefix || '')) throw new Error('router-link: prefix must be three small letters');
  if (!name || !store || typeof store.get !== 'function' || typeof store.set !== 'function') throw new Error('router-link: name and store are needed');
  const CODE = new RegExp(`^Bearer (${prefix}_[A-Za-z0-9_-]{43})$`);
  const manifest = Object.freeze({ router: 1, id, name, version, prefix, gives, make, page, probe: HELLO, pages });

  // { person: { hash, made, used } }
  const read = async () => { try { return Object.assign(Object.create(null), JSON.parse(await store.get() || '{}')); } catch { return Object.create(null); } };
  let last = Promise.resolve();                                    // one change at a time, or two at once lose one
  const change = fn => { last = last.catch(() => {}).then(async () => { const all = await read(); fn(all); await store.set(JSON.stringify(all)); }); return last; };

  async function whose(req) {
    const code = CODE.exec(req.headers?.authorization || '')?.[1];
    if (!code) return null;
    const h = hash(code), hit = Object.entries(await read()).find(([, c]) => c && c.hash === h);
    if (!hit) return null;
    if (!(now() - hit[1].used < 60_000)) await change(all => { if (all[hit[0]]?.hash === h) all[hit[0]].used = now(); });   // once a minute is enough to write
    return hit[0];
  }

  /** A route that only a code opens: fn(req, res, who). */
  const byCode = fn => async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store');
      const who = await whose(req);
      if (who === null) { res.status(401).json({ ok: false, error: `This code does not work any more. Make a new one in ${name}.` }); return; }
      await fn(req, res, who);
    } catch (e) { next(e); }
  };

  function publicRoutes(app) {
    app.get(PATH, (_req, res) => { res.set('Cache-Control', 'no-cache'); res.json(manifest); });
    app.get(HELLO, byCode((_req, res) => { res.json({ ok: true, app: id }); }));
  }

  function ownerRoutes(app, { who }) {
    const own = fn => async (req, res, next) => {
      try {
        res.set('Cache-Control', 'no-store');
        const w = who(req);
        if (!w) { res.status(401).json({ ok: false, error: 'Sign in first.' }); return; }
        await fn(req, res, String(w));
      } catch (e) { next(e); }
    };
    app.get('/api/router/code', own(async (_req, res, w) => { const c = (await read())[w]; res.json({ ok: true, on: Boolean(c), usedAt: c?.used || null }); }));
    app.post('/api/router/code', own(async (_req, res, w) => {
      const code = `${prefix}_${crypto.randomBytes(32).toString('base64url')}`;
      await change(all => { all[w] = { hash: hash(code), made: now(), used: null }; });
      res.status(201); res.json({ ok: true, code });
    }));
    app.delete('/api/router/code', own(async (_req, res, w) => { await change(all => { delete all[w]; }); res.json({ ok: true }); }));
  }

  return { manifest, byCode, publicRoutes, ownerRoutes };
}

module.exports = { createRouterLink, PATH, HELLO };
