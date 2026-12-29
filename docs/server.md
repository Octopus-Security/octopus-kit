# octopus-kit/server

CommonJS, Node >= 20, **zero runtime dependencies**. Uses the global `fetch`. Express and Fastify are
adapted by being passed in; the kit never requires either.

```js
const kit = require('octopus-kit/server');   // or require('octopus-kit/server/app-gate') etc.
```

| Export | File | Replaces |
|---|---|---|
| `createBuildStamp` | `build-stamp.js` | the `build.js` copies in budget, shopper, planner, edm, media, science, ee |
| `createAppGate`, `slugFromEnv` | `app-gate.js` | `appAccess.js` (budget, health, shopper, author, kitchen, science, ee, marketing, games, code, media, edm) and the inline copy in business |
| `healthRoutes` | `health.js` | the hand-written `/health` + `/api/build` pairs |
| `requireInternalSecret`, `serviceUser` | `internal.js` | `X-Internal-Secret` checks (media, cortex, budget) and `X-Service-Token`/`X-Service-User` (health, shopper, kitchen) |
| `createSuite` | `suite.js` | hard-coded `CORTEX_URL` fetches that throw |
| `createLlm` | `llm.js` | `llm.js` in shopper, author, math; follows octopus-ecom's `server/llm/` ladder |
| `layout.*`, `modules.*` | `layout.js` | budget's `layout.js` (branch `customizable-dashboard`) and business's `server/modules.js` |
| `prefs.*` | `prefs.js` | new: the suite theme cookie |
| `kitAssets` | `kit-assets.js` | new: serve the kit's CSS from node_modules |
| `createRouterLink` | `router-link.js` | the connector code in Fab, EE, Cortex and Search (they move over one by one); see `router-link.md` |
| `testing` (lazy) | `testing.js` | `test/boots.test.js` and `test/env-wiring.test.js` copies |

`testing` is a lazy getter: it needs `node:test`, which a running service must never load.

---

## Build stamp

```js
const stamp = kit.createBuildStamp({ service: 'octopus-x', roots: [__dirname] });
stamp.build        // 12 hex, or the literal 'unknown'
stamp.startedAt
stamp.asset('/app.css')   // '/app.css?v=ab12cd34'  (hash of THAT file)
stamp.express(app)        // makes asset() a template global
```

- **Derived, never a constant.** The directories are *walked* (a written list stops covering the file you
  just added, silently). Skipped by default: `node_modules`, `.git`, `data`, `test`, `tests`, dot-directories,
  `package-lock.json`. `exclude: ['public/uploads']` adds more.
- **`unknown` is the failure value** and is deliberately not hash-shaped. Never `current`.
- `asset()` reads once and caches; an unreadable path (or one escaping `public/`) comes back bare.
- Options for the two apps with extras: `dirVersioned: ['/js/']` gives ee's `/js/<hash>/canvas.js` (a module
  graph is not one file; serve with `stamp.stripDirVersion(req.path)`), and `clientDirs: ['public/js','public/css']`
  reports a separate `client` stamp for apps whose browser code carries its own copy (ee, science).
  `source` is an alias of `build`.

## App gate

```js
const gate = kit.createAppGate({
  slug: kit.slugFromEnv(process.env, 'myapp'),   // APP_ACCESS_SLUG
  authUrl: process.env.AUTH_SERVICE_URL,
  upgradeUrl: process.env.UPGRADE_URL,
  failOpen: true,          // default, as every existing copy
});
app.use(gate);             // gate.express() is the same function
gate.fastify(app);         // preHandler; skips machines (role 'internal') and open paths
```

Asks octopus-auth `GET /api/auth/apps/:slug/allowed` **as the user** (their cookie/Authorization is forwarded),
caches the answer `cacheMs` (60 s), denies with 403 JSON for `/api/*` and an HTML page otherwise.

| Auth says | Result |
|---|---|
| 200 `{allowed}` | that answer, cached |
| 404 | slug unknown to auth: a config error, **allows** and warns loudly |
| down / non-2xx / timeout | the **last answer** for that user even if stale (stale DENIED stays denied); with none: `failOpen` true allows, false denies with code `gate_unavailable` |

`gate.slug` is what `/api/build` reports as `gate`. An empty slug makes the gate a pass-through.

**`??` vs `||` for the slug.** octopus-ee reads `APP_ACCESS_SLUG ?? 'ee'`, the others `|| 'slug'`. `slugFromEnv`
uses `||`: an unset **or empty** value means "this app's own slug". With `??` and a compose line
`${APP_ACCESS_SLUG:-}` (which yields an empty string when nobody set the stack variable) the gate would be
switched **off** by an unset variable. (ee's compose happens to default to `ee`, so it is not live there; marketing
uses `${VAR-default}` precisely to make empty mean off.) Turning the gate off must be said out loud:
`APP_ACCESS_SLUG=off` (or `none`/`disabled`/`-`).

## Health

```js
kit.healthRoutes(app, { service: 'octopus-x', stamp, gate });   // BEFORE auth
// GET /health     -> { ok: true, status: 'ok', service }
// GET /api/build  -> { ok, service, build, startedAt, gate? }   (Cache-Control: no-store)
```
Express or Fastify (detected by `app.addHook`). `gate` is read off the mounted gate at request time.
`extra: () => ({...})` adds fields; a throwing `extra` cannot break the probe.

## Internal auth

```js
app.use('/api/internal', kit.requireInternalSecret(), router);   // fastify: preHandler: mw.fastify
kit.serviceUser(req, { defaultUser: 'owner' })
```
- Secret unset -> **503** (fail closed; a header cannot satisfy an unset secret). Missing header 401, wrong 403.
  Constant-time. Read per request, so rotation needs no restart.
- Sets `req.serviceCall = true`. `serviceUser` honours `X-Service-User` **only then** (otherwise `null`), validates the
  name against auth's registration shape and throws `statusCode: 400` on a bad one rather than quietly using the default.

## User data: export and delete

`userData({ slug, authUrl, exportData, deleteData })` (`server/user-data.js`) answers `POST /api/user-data`,
the one route behind **Your data** on the Account page. Auth sends a ticket made for one person, one app and
one action; it works once and lives a minute. The app gives the ticket back to auth to learn who and what.
Nothing is read from the request itself, and with no ticket, a bad ticket or no auth it does nothing.

```js
const { userData, ownedRows } = require('octopus-kit/server');
app.post('/api/user-data', userData({ slug: 'shopper', authUrl: AUTH_URL, ...ownedRows([Recipe, PCBuild]) }));
```

- Mount it before the login check and the app gate: the caller is a server, and a person whose access was
  taken away may still have data here.
- `ownedRows(models, { column, by, omit })`: one shared database, rows marked with an owner. Children first.
- `dumpDatabase(sequelize)`: one database file per person. Delete by closing the handle and removing the file.
- Cover **every** place the app keeps something about a person: uploads, shared files, a second database.
- Then add the app to `data-apps.json` in octopus-auth. Until then the Account page says it is not ready there.

## Suite: optional integration

```js
const suite = kit.createSuite({ services: {
  cortex:  { urlEnv: 'CORTEX_URL',  secretEnv: 'INTERNAL_SECRET', probe: '/api/build' },
  shopper: { urlEnv: 'SHOPPER_URL' },
} });
suite.has('cortex')              // configured? sync. URL set, valid http(s), and (if secretEnv declared) secret set
await suite.available('cortex')  // configured AND a probe answered recently (cached, shared in-flight)
const r = await suite.call('cortex', '/api/x', { method: 'POST', body, user: 'sam', timeoutMs: 3000 });
// { ok: true, status, data } | { ok: false, reason: 'not-configured'|'unreachable'|'timeout'|'http'|'error', status?, data? }
await suite.status()             // per service { configured, available, reason? }
app.use(suite.middleware())      // res.locals.suite = { cortex: true, shopper: false }   (fastify: suite.fastify(app))
```
`call` never throws. URLs/secrets come from env only; the secret goes to that service's own URL only; redirects are
**not followed**; paths must start with a single `/`; `user` is validated before it becomes `X-Service-User`.
`middleware()` never waits on a partner: it is "configured and not known to be down", refreshed in the background.

## LLM

```js
const llm = kit.createLlm({ suite, context: 'shopper', alias: 'haiku' });
const r = await llm.complete({ messages, system, user: req.user.username });
// { ok: true, text, provider, model } | { ok: false, reason: 'not-configured'|'no-user'|'payment-required'|'unreachable'|'timeout'|'http'|'bad-request'|'error' }
if (!(await llm.available())) { /* hide the button */ }
```
Ladder: **cortex** (billed to `user`) -> **BYOK** (`LLM_BASE_URL` + `LLM_MODEL` [+ `LLM_API_KEY`], OpenAI-compatible,
nothing defaulted) -> **stub** (`stub: true` or `LLM_PROVIDER=stub`). The *first configured* rung is used and the ladder
is **not** walked on failure: a cortex outage must not move requests onto the owner's own key. `LLM_PROVIDER` pins a rung.
No streaming in v0.1 (math's `stream()` is not ported).

## Layout and modules

Pure functions; storage stays with the app. See the header of `layout.js` for shapes.
`layout.resolve(registry, prefs, { custom })`, `moveItem`, `orderItems`, `normalise`, `normalisePrefs` (untrusted input -> storable rows),
`cleanLabel`; modules: `modules.resolve`, `modules.normalise`, `modules.isEnabled`, `modules.gate({ registry, key, load })`
(disabled module -> 404; a failing `load` falls back to defaults rather than taking the module offline).

## Prefs

`prefs.middleware()` sets `res.locals.theme = { mode, accent, density, htmlAttrs, accentStyle }` from the `octopus_prefs` cookie
(`{"v":1,"mode":"dark|light|system","accent":"app"|"#rrggbb","density":"comfortable|compact"}`, URL-encoded). Strict: hex is
`^#[0-9a-fA-F]{6}$`, others are whitelists, anything malformed defaults per field. `prefs.serializePrefsCookie(prefs, { domain })`
is for octopus-auth: non-HttpOnly, Secure, SameSite=Lax, Max-Age one year.

## Kit assets

`app.use('/kit', kit.kitAssets())` serves only `.css` under the package's `tokens/` and `ui/`, with traversal refused;
`kitAssets().url('/tokens/tokens.css')` gives a content-hashed URL (immutable caching only when the hash matches).

## Testing helpers

```js
// test/boots.test.js
require('octopus-kit/server/testing').bootsTest({ entry: 'index.js', root: __dirname + '/..', env: { AUTH_MODE: 'dev' }, listen: true });
// test/env-wiring.test.js
require('octopus-kit/server/testing').envWiringTest({ root: __dirname + '/..', required: ['INTERNAL_SECRET'] });
```
`bootsTest` loads the entrypoint in a subprocess (so a throw at load cannot take the runner down), names the
"const before initialization" bug, and tolerates only two machine-specific failures (an uninstalled non-relative
module, an absolute path outside the repo). `listen: true` also starts it for real and waits for `/health`.
`envWiringTest` fails on any `process.env.X` / `env.X` the code reads that the compose never passes.
Lower-level: `checkBoots`, `startServer`, `checkEnvWiring`.

## SQLite and static assets

```js
const { sqlitePragmas, syncSafely, createUserDbCache, staticOptions, warnIfNotProduction } = require('octopus-kit/server');

sqlitePragmas(sequelize);                 // before the first query; { wal: false } on a single-file mount
await syncSafely(sequelize);              // at every start: missing tables, columns and indexes
const dbs = createUserDbCache((user) => openUserDb(user), { max: 200 });
await dbs.use(validatedUsername, (db) => db.models.Entry.findAll());   // never closed mid-request

app.use(express.static(dir, staticOptions()));
warnIfNotProduction();                    // once, at startup
```

`sqlitePragmas` wraps the dialect's `getConnection` (Sequelize never fires `afterConnect` for sqlite) and tunes each new handle once, including per-transaction handles, so `journal_mode=WAL`, `busy_timeout` (default 5000 ms)
and `synchronous=NORMAL` apply to every connection it hands out. WAL writes `-wal` and `-shm` files
beside the database, so the database must sit in a mounted directory; on a single-file bind mount use `{ wal: false }`
(only `busy_timeout` is set).

`syncSafely` replaces `sequelize.sync({ alter: true })`, which must not be used on SQLite: it drops and refills every
table at every start. That cleared the links between Author's citations and essays, and turned a unique rule over two
columns into one per column, so Budget refused a second paycheck from the same job (found 2026-12-25). `syncSafely`
never rebuilds a healthy table, repairs one that `alter` damaged (once, in a transaction, every row kept), and logs what
it did. It does not change an existing column: write that migration by hand.

`createUserDbCache` is an LRU keyed by a key the caller has ALREADY validated; it does no sanitising. Evicted
instances are closed (`close()` or `sequelize.close()`) only once no `use`/`acquire` still holds them. Pair every
`acquire` with its `release`.

`staticOptions` sends `immutable, max-age=1y` only for requests carrying `?v=` or a hashed filename, and a 60 s
revalidation otherwise. Use it only where references are stamped.

## Safeguards (health and client data)

`secureHeaders`, `idleTimeout`, `tokenIssuedAt`, `safeError`, `auditLine` (`server/safeguards.js`): the mechanical
half of the HIPAA technical safeguards, for any app holding a person's health or client data. The map,
status per app and what these do NOT do are in `octopus-vault/compliance/HIPAA.md`.

```js
app.use(kit.secureHeaders({ noStore: true }));          // before any route
app.use(identify);                                       // sets req.user
app.use(kit.idleTimeout({ idleMs: 15 * 60 * 1000, secret: process.env.IDLE_SECRET,
  onExpire: (req, res, next) => (req.path === '/logout' ? next() : res.redirect('/logout')) }));   // automatic logoff
console.error(kit.safeError(err));                       // never err.message for client data
```

`idleTimeout`: the first visit starts a window however old the sign-in is. Once a window has expired it stays
expired until a NEWER sign-in, so let `/logout` through as above or the redirect loops. That needs the sign-in time:
`req.user.iat`, or `issuedAt: req => kit.tokenIssuedAt(token)` when the app keeps only the token.

The CSP it sends only locks down framing, `<base>`, forms and `<object>`; it deliberately sets no
`script-src`, so an inline theme-boot tag still runs. Apps that can afford a strict script policy add
their own. Apps that pin the kit by tag copy this file until a tag contains it.
