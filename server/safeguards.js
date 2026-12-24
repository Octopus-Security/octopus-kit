'use strict';
/**
 * safeguards — the mechanical half of the HIPAA technical safeguards (45 CFR 164.312), for any app
 * that holds a person's health or client data. Zero dependencies; Express is PASSED IN by the app,
 * never required here. Map and status per app: octopus-vault/compliance/HIPAA.md.
 *
 *   secureHeaders()  response headers: nosniff, no framing, HSTS on https, no referrer leak, CSP that
 *                    only locks down framing/base/forms/objects (it does NOT restrict scripts, so an
 *                    inline theme-boot tag keeps working). `noStore` adds Cache-Control: no-store.
 *   idleTimeout()    automatic logoff (164.312(a)(2)(iii)): a signed, HttpOnly "last seen" cookie; a
 *                    request more than `idleMs` after the previous one is refused via `onExpire`.
 *   safeError()      an error as a log line WITHOUT its message. Database and validation errors quote
 *                    the offending value, which for these apps is client data.
 *   auditLine()      one JSON log line for "who did what to which record", content never included.
 *
 * What this does not do: encrypt anything, or decide who may see a record. Those stay with the app.
 */

const crypto = require('crypto');

function secureHeaders({ noStore = false, hsts = true, frame = 'DENY', referrer = 'same-origin', csp = true } = {}) {
  const policy = csp === true
    ? "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'"
    : (csp || '');
  return function secureHeadersMiddleware(req, res, next) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', frame);
    res.setHeader('Referrer-Policy', referrer);
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    if (policy) res.setHeader('Content-Security-Policy', policy);
    if (hsts && req.secure) res.setHeader('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
    if (noStore) res.setHeader('Cache-Control', 'no-store');
    next();
  };
}

function readCookie(header, name) {
  if (typeof header !== 'string') return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

// How long an expiry is remembered: longer than a sign-in lasts (7 days).
const MARK_SECONDS = 8 * 24 * 60 * 60;

/** When a JWT was issued, in ms, or null. Reads only: the caller has already verified the token. */
function tokenIssuedAt(token) {
  try {
    const { iat } = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'));
    return Number.isFinite(iat) ? iat * 1000 : null;
  } catch { return null; }
}

/**
 * Place AFTER the middleware that sets req.user and BEFORE the routes. `secret` should come from the
 * environment; without one a random per-process secret is used, so a restart invalidates every
 * "last seen" cookie.
 *
 * `issuedAt(req)` is when this sign-in happened, in ms (default: the session's JWT `iat`, from
 * `req.user.iat` in seconds; an app that keeps only the token passes `req => tokenIssuedAt(token)`).
 * When it is known, an expired window can only be reopened by a sign-in NEWER than the expiry: the
 * expiry is kept in a signed cookie that outlives the browser session, so a second click, a no-script
 * POST or a restarted browser cannot undo the logoff.
 *
 * A request with NO valid cookie starts a window, however old the sign-in is. Sign-ins last days and
 * are shared by every app, so counting from the sign-in signed people out of everything the first time
 * they opened this app (owner, 2026-12-24). It bounds an unattended browser; it is not a defence
 * against someone who already holds the session and edits its cookies.
 */
function idleTimeout({
  idleMs = 15 * 60 * 1000, secret, cookie = 'o_idle', now = Date.now, refreshMs = 30 * 1000,
  userOf = req => req.user && req.user.username,
  issuedAt = req => (req.user && Number.isFinite(Number(req.user.iat)) ? Number(req.user.iat) * 1000 : null),
  onExpire,
} = {}) {
  const key = secret || crypto.randomBytes(32).toString('hex');
  const sign = (user, ts) => crypto.createHmac('sha256', key).update(`${user}\n${ts}`).digest('base64url');
  const flags = req => `Path=/; HttpOnly; SameSite=Lax${req.secure ? '; Secure' : ''}`;
  const clear = (req, res) => res.append('Set-Cookie', `${cookie}=; Max-Age=0; ${flags(req)}`);
  const stamp = (req, res, user, t) => res.append('Set-Cookie', `${cookie}=${t}.${sign(user, t)}; ${flags(req)}`);
  // "x<ts>": the window expired at ts. Signed like a stamp, so it cannot be forged or moved.
  const mark = (req, res, user, t) => res.append('Set-Cookie', `${cookie}=x${t}.${sign(user, `x${t}`)}; Max-Age=${MARK_SECONDS}; ${flags(req)}`);
  const valid = (user, ts, mac) => !!mac && mac.length === sign(user, ts).length
    && crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(sign(user, ts)));
  return function idleTimeoutMiddleware(req, res, next) {
    const user = userOf(req);
    if (!user) return next();
    const t = now();
    const iss = issuedAt(req);
    const expire = (at) => {
      if (iss == null) clear(req, res); else mark(req, res, user, at);
      return onExpire ? onExpire(req, res, next) : res.status(401).end();
    };
    const raw = readCookie(req.headers.cookie, cookie);
    if (raw) {
      const [ts, mac] = raw.split('.');
      if (ts && ts[0] === 'x' && valid(user, ts, mac)) {
        const expiredAt = Number(ts.slice(1));
        if (iss != null && iss > expiredAt) { stamp(req, res, user, t); return next(); } // signed in again
        if (iss == null) { stamp(req, res, user, t); return next(); }                   // cannot tell: old behaviour
        return expire(expiredAt);
      }
      const last = Number(ts);
      if (Number.isFinite(last) && valid(user, ts, mac)) {
        if (t - last > idleMs) return expire(t);
        if (t - last > refreshMs) stamp(req, res, user, t);
        return next();
      }
    }
    // No valid cookie: first use here, or IDLE_SECRET changed. A new window, never a logoff.
    stamp(req, res, user, t);
    return next();
  };
}

/** `Name CODE` plus the stack frames, with the message (and so any quoted value) removed. */
function safeError(err) {
  if (!err || typeof err !== 'object') return 'non-error thrown';
  const head = `${err.name || 'Error'}${err.code ? ` ${String(err.code).slice(0, 40)}` : ''}`;
  const frames = String(err.stack || '').split('\n').filter(l => /^\s+at /.test(l)).slice(0, 8);
  return [head, ...frames].join('\n');
}

/** { at, actor, action, target, ok } as one line. `target` is an id or hash, never content. */
function auditLine({ actor, action, target = null, ok = true }, log = console.log, now = Date.now) {
  log(`[audit] ${JSON.stringify({ at: new Date(now()).toISOString(), actor, action, target, ok })}`);
}

module.exports = { secureHeaders, idleTimeout, tokenIssuedAt, safeError, auditLine, readCookie };
