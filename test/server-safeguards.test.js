'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const kit = require('../server');

function res() {
  const h = {}; const cookies = [];
  return { h, cookies, statusCode: 200, ended: false,
    setHeader(k, v) { h[k.toLowerCase()] = v; }, append(k, v) { if (k === 'Set-Cookie') cookies.push(v); },
    status(c) { this.statusCode = c; return this; }, end() { this.ended = true; } };
}

test('secureHeaders sets the set, HSTS only on https, no-store on request', () => {
  const m = kit.secureHeaders({ noStore: true });
  const r = res(); let nexted = false;
  m({ secure: true }, r, () => { nexted = true; });
  assert.ok(nexted);
  assert.equal(r.h['x-content-type-options'], 'nosniff');
  assert.equal(r.h['x-frame-options'], 'DENY');
  assert.match(r.h['content-security-policy'], /frame-ancestors 'none'/);
  assert.ok(!/script-src/.test(r.h['content-security-policy']), 'must not restrict scripts');
  assert.match(r.h['strict-transport-security'], /max-age=/);
  assert.equal(r.h['cache-control'], 'no-store');
  const plain = res(); m({ secure: false }, plain, () => {});
  assert.equal(plain.h['strict-transport-security'], undefined);
});

test('idleTimeout: starts a window, keeps it, expires after idleMs, rejects forgery and other users', () => {
  let t = 1_000_000; let expired = 0;
  const m = kit.idleTimeout({ idleMs: 60_000, secret: 's', now: () => t, onExpire: (q, s) => { expired++; s.status(401).end(); } });
  const cookieOf = r => r.cookies.at(-1).split(';')[0];
  const call = (user, cookie) => { const r = res(); let n = false; m({ user: user && { username: user }, headers: { cookie }, secure: true }, r, () => { n = true; }); return { r, n }; };

  const first = call('a'); assert.ok(first.n); const c1 = cookieOf(first.r);
  t += 20_000; const second = call('a', c1); assert.ok(second.n);
  assert.equal(second.r.cookies.length, 0, 'inside the refresh interval nothing is re-sent');
  t += 61_000; const late = call('a', c1); assert.equal(late.n, false); assert.equal(expired, 1);
  assert.match(late.r.cookies[0], /Max-Age=0/);
  // someone else's cookie, and a tampered one, are not honoured: they just start a fresh window
  const other = call('b', c1); assert.ok(other.n); assert.notEqual(cookieOf(other.r), c1);
  const forged = call('a', 'o_idle=1.AAAA'); assert.ok(forged.n);
  // anonymous requests are untouched
  const anon = call(null); assert.ok(anon.n); assert.equal(anon.r.cookies.length, 0);
});

test('idleTimeout with a sign-in time: an expired window cannot be reopened without signing in again', () => {
  let t = 10_000_000; let expired = 0;
  const m = kit.idleTimeout({ idleMs: 60_000, secret: 's', now: () => t, onExpire: (q, s) => { expired++; s.status(401).end(); } });
  const cookieOf = r => r.cookies.at(-1).split(';')[0];
  const call = (iatMs, cookie, method = 'GET') => { const r = res(); let n = false;
    m({ method, user: { username: 'a', iat: Math.floor(iatMs / 1000) }, headers: { cookie }, secure: true }, r, () => { n = true; }); return { r, n }; };
  const signIn = t;
  const c1 = cookieOf(call(signIn).r);
  t += 31_000; const busy = call(signIn, c1); assert.ok(busy.n, 'use inside the window keeps it');
  const c2 = cookieOf(busy.r);
  t += 61_000;
  const late = call(signIn, c2, 'POST'); assert.equal(late.n, false); assert.equal(expired, 1);
  const marker = cookieOf(late.r); assert.match(marker, /^o_idle=x\d+\./, 'the expiry is kept, not cleared');
  // the next request with the expiry marker is still refused: before the fix it started a new window
  const again = call(signIn, marker, 'POST'); assert.equal(again.n, false);
  assert.match(late.r.cookies.at(-1), /Max-Age=691200/, 'the expiry survives closing the browser');
  // a forged marker cannot sign anyone out, and a forged stamp is only a missing one
  assert.ok(call(signIn, 'o_idle=x99999999999999.AAAA').n);
  // a sign-in newer than the expiry starts a fresh window
  t += 5_000; const fresh = call(t, marker); assert.ok(fresh.n, 'signing in again works');
});

test('idleTimeout: the first visit starts a window however old the sign-in is', () => {
  const t = 1_700_000_000_000; let expired = 0;
  const m = kit.idleTimeout({ idleMs: 60_000, secret: 's', now: () => t, onExpire: () => { expired++; } });
  for (const cookie of [undefined, 'o_idle=garbage', 'other=1']) {
    const r = res(); let n = false;
    m({ user: { username: 'a', iat: t / 1000 - 6 * 86400 }, headers: { cookie }, secure: true }, r, () => { n = true; });
    assert.ok(n, String(cookie)); assert.match(r.cookies[0], /^o_idle=\d+\./);
  }
  assert.equal(expired, 0);
});

test('tokenIssuedAt reads iat and never throws', () => {
  const jwt = p => `h.${Buffer.from(JSON.stringify(p)).toString('base64url')}.s`;
  assert.equal(kit.tokenIssuedAt(jwt({ iat: 1700000000 })), 1700000000000);
  for (const bad of [null, undefined, '', 'x', 'a.b.c', jwt({}), jwt({ iat: 'soon' })]) assert.equal(kit.tokenIssuedAt(bad), null);
});

test('safeError drops the message, which may quote client data', () => {
  const e = new Error('UNIQUE constraint failed: Client.name = "Jane Doe"'); e.code = 'SQLITE_CONSTRAINT';
  const out = kit.safeError(e);
  assert.ok(!out.includes('Jane'));
  assert.match(out, /^Error SQLITE_CONSTRAINT/);
  assert.equal(kit.safeError(null), 'non-error thrown');
});

test('auditLine is one JSON line with no content field', () => {
  const lines = []; kit.auditLine({ actor: 'u', action: 'client.view', target: 'abc' }, l => lines.push(l), () => 0);
  assert.equal(lines.length, 1);
  const j = JSON.parse(lines[0].replace('[audit] ', ''));
  assert.deepEqual(Object.keys(j).sort(), ['action', 'actor', 'at', 'ok', 'target']);
});
