'use strict';
// The static layout checker: each rule must fire on a known-bad sample and stay quiet on the known-good one.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const BIN = path.resolve(__dirname, '..', 'bin', 'octopus-check-layout.mjs');
function scan(files, args = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-'));
  for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); }
  const r = spawnSync(process.execPath, [BIN, dir, '--json', ...args], { encoding: 'utf8' });
  const out = JSON.parse(r.stdout || '[]')[0];
  return { status: r.status, rules: out ? out.findings.map((f) => f.rule) : [], findings: out ? out.findings : [] };
}
const GOOD_HEAD = '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">';
const KIT_ISH = 'html{background:#000}body{overflow-x:clip;overflow-wrap:break-word;min-height:100dvh;background:#000}code,kbd{overflow-wrap:anywhere}img,video,svg{max-width:100%}';

test('usage: no directory is exit 2', () => {
  assert.equal(spawnSync(process.execPath, [BIN], { encoding: 'utf8' }).status, 2);
});

test('a clean page with the base rules passes', () => {
  const r = scan({ 'a.css': KIT_ISH, 'v.html': `<html><head>${GOOD_HEAD}</head></html>` });
  assert.deepEqual(r.rules, []);
  assert.equal(r.status, 0);
});

test('viewport: missing viewport-fit, zoom blocking and fixed width are errors; initial-scale=1.0 is fine', () => {
  const bad = (c) => scan({ 'a.css': KIT_ISH, 'v.html': `<meta name="viewport" content="${c}">` });
  assert.ok(bad('width=device-width, initial-scale=1').rules.includes('viewport-cover'));
  assert.ok(bad('width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover').rules.includes('viewport-zoom'));
  assert.ok(bad('width=1024').rules.includes('viewport-zoom'));
  assert.equal(bad('width=device-width, initial-scale=1.0, viewport-fit=cover').rules.length, 0);
  assert.equal(bad('width=device-width, initial-scale=1').status, 1);
});

test('word-break: break-all is an error; overflow-wrap: anywhere is not', () => {
  assert.ok(scan({ 'a.css': KIT_ISH + '.x{word-break:break-all}' }).rules.includes('break-all'));
  assert.ok(!scan({ 'a.css': KIT_ISH + '.x{overflow-wrap:anywhere}' }).rules.includes('break-all'));
});

test('the squeezed-column grid: an auto track beside a flexible one warns, and layout-ok silences it', () => {
  const css = KIT_ISH + '.row{display:grid;grid-template-columns:minmax(0,1fr) auto}';
  assert.ok(scan({ 'a.css': css }).rules.includes('grid-auto-track'));
  assert.ok(!scan({ 'a.css': KIT_ISH + '/* layout-ok: grid-auto-track (children placed explicitly) */\n.row{display:grid;grid-template-columns:minmax(0,1fr) auto}' }).rules.includes('grid-auto-track'));
  assert.ok(!scan({ 'a.css': KIT_ISH + '.row{display:grid;grid-template-columns:minmax(0,1fr)}' }).rules.includes('grid-auto-track'));
});

test('a nowrap th/dt label column warns nowrap-label (rule 16); an ellipsised one does not', () => {
  assert.ok(scan({ 'a.css': KIT_ISH + '.kv th{white-space:nowrap}' }).rules.includes('nowrap-label'));
  assert.ok(scan({ 'a.css': KIT_ISH + 'dl dt{white-space:nowrap}' }).rules.includes('nowrap-label'));
  assert.ok(!scan({ 'a.css': KIT_ISH + '.kv th{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' }).rules.includes('nowrap-label'));
  assert.ok(!scan({ 'a.css': KIT_ISH + '.kv th{font-weight:500}' }).rules.includes('nowrap-label'));
});

test('rule 20: a fixed height with overflow hidden on a text box warns fixed-height-clip; min-height, ellipsis, clamp, icons and screen-reader text do not', () => {
  const has = (css) => scan({ 'a.css': KIT_ISH + css }).rules.includes('fixed-height-clip');
  assert.ok(has('.card-title{height:40px;overflow:hidden}'));
  assert.ok(has('.btn{height:2.5rem;overflow-y:hidden}'));
  assert.ok(!has('.card-title{min-height:40px;overflow:hidden}'));
  assert.ok(!has('.card-title{height:40px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'));
  assert.ok(!has('.card-title{height:40px;overflow:hidden;-webkit-line-clamp:2}'));
  assert.ok(!has('.btn-icon{height:40px;overflow:hidden}'));
  assert.ok(!has('.sr-label{height:1px;overflow:hidden}'));
  assert.ok(!has('.panel{height:40px;overflow:hidden}'));
});

test('fixed widths, negative margins, inputs under 16px, 100vh without dvh', () => {
  const r = scan({ 'a.css': '.a{width:480px}.ok{width:480px;max-width:100%}.b{margin-left:-24px}.c{margin:-2px}input{font-size:14px}.d{min-height:100vh}' });
  assert.ok(r.rules.includes('fixed-width'));
  assert.equal(r.findings.filter((f) => f.rule === 'fixed-width').length, 1);
  assert.equal(r.findings.filter((f) => f.rule === 'neg-margin').length, 1);
  assert.ok(r.rules.includes('input-font') && r.rules.includes('vh-no-dvh'));
});

test('project-level base rules are missing -> warnings, none of which fail the run unless --strict', () => {
  const r = scan({ 'a.css': '.x{color:red}' });
  for (const k of ['p-body-clip', 'p-html-bg', 'p-wrap', 'p-code-wrap', 'p-media-max', 'p-dvh']) assert.ok(r.rules.includes(k), k);
  assert.equal(r.status, 0);
  assert.equal(scan({ 'a.css': '.x{color:red}' }, ['--strict']).status, 1);
});

test('inline <style> in a template is scanned', () => {
  assert.ok(scan({ 'v.ejs': `${GOOD_HEAD}<style>.x{word-break:break-all}</style>`, 'a.css': KIT_ISH }).rules.includes('break-all'));
});

test('a phone-only or !important 16px input rule clears the smaller sizes; interactive-widget in the viewport is allowed', () => {
  const small = KIT_ISH + 'input{font-size:14px}.q input{font-size:13px}';
  assert.ok(scan({ 'a.css': small }).rules.includes('input-font'));
  const fixed = small + '@media (max-width:640px){input:not([type="checkbox"]), select, textarea{font-size:16px !important}}';
  assert.ok(!scan({ 'a.css': fixed }).rules.includes('input-font'));
  assert.equal(scan({ 'a.css': KIT_ISH, 'v.html': '<meta name="viewport" content="width=device-width, initial-scale=1.0, interactive-widget=resizes-content, viewport-fit=cover">' }).rules.length, 0);
});

// 2026-12-14: most apps depend on octopus-kit for its server helpers and never load base.css. The old
// package.json shortcut skipped rules 1-7 for all of them (kitchen was missing 5 and 7 behind it).
test('depending on the kit is not linking it: package.json alone does not skip the base rules', () => {
  const r = scan({ 'package.json': '{"dependencies":{"octopus-kit":"x"}}', 'a.css': '.x{color:red}' });
  assert.ok(r.rules.includes('p-code-wrap'));
});

test('a real base.css link skips the base rules, however the app writes it', () => {
  for (const files of [
    { 'v.ejs': `${GOOD_HEAD}<link rel="stylesheet" href="<%= kit('/ui/base.css') %>">` },
    { 'v.html': `${GOOD_HEAD}<link rel="stylesheet" href="/kit/ui/base.css">` },
    { 'main.tsx': "import 'octopus-kit/ui/base.css'" },
    { 'csp.js': "{ file: 'base.css', fallback: '/kit/ui/base.css' }" },
  ]) assert.deepEqual(scan({ ...files, 'a.css': '.x{color:red}' }).rules, [], Object.keys(files)[0]);
});

test('overflow hidden on body counts for rule 2 (a full-screen app that never scrolls the page)', () => {
  const css = KIT_ISH.replace('overflow-x:clip;', '');
  assert.ok(scan({ 'a.css': css }).rules.includes('p-body-clip'));
  assert.ok(!scan({ 'a.css': `html,body{overflow:hidden}${css}` }).rules.includes('p-body-clip'));
  assert.ok(!scan({ 'a.css': `body{overflow-x:hidden}${css}` }).rules.includes('p-body-clip'));
});

test('native-check: a box the browser draws is an error until the app draws it or links the kit', () => {
  const page = `<html><head>${GOOD_HEAD}</head><label><input name="a" type="checkbox"> A</label></html>`;
  const draw = 'input[type="checkbox"], input[type="radio"] { -webkit-appearance: none; appearance: none; }';
  assert.deepEqual(scan({ 'a.css': KIT_ISH, 'v.html': page }).rules, ['native-check']);
  assert.equal(scan({ 'a.css': KIT_ISH, 'v.html': page }).status, 1);
  assert.deepEqual(scan({ 'a.css': KIT_ISH + draw, 'v.html': page }).rules, []);
  assert.deepEqual(scan({ 'v.html': page.replace('</head>', '<link rel="stylesheet" href="/kit/ui/base.css"></head>') }).rules, []);
  assert.deepEqual(scan({ 'a.css': KIT_ISH + draw.replace('input[type="checkbox"], ', ''), 'v.html': page }).rules, ['native-check'], 'drawing only radios is not enough');
  assert.deepEqual(scan({ 'a.css': KIT_ISH, 'v.html': page.replace('name="a"', 'hidden') }).rules, [], 'a hidden box is not a control');
  assert.deepEqual(scan({ 'a.css': KIT_ISH, 'c.jsx': 'const A = () => <input type="radio" onChange={() => go()} />;' }).rules, ['native-check'], 'jsx too');
  assert.ok(scan({ 'a.css': KIT_ISH + draw + 'input[type="checkbox"] { appearance: auto; }' }).rules.includes('native-check'), 'giving it back to the browser');
});

test('native-dialog: a browser pop-up in a page or browser script is an error, a server function of that name is not', () => {
  const rules = (files) => scan({ 'a.css': KIT_ISH, ...files }).rules.filter((r) => r === 'native-dialog').length;
  assert.equal(rules({ 'views/a.ejs': '<button onclick="return confirm(\'Delete?\')">x</button>' }), 1);
  assert.equal(rules({ 'client/a.jsx': 'if (!window.confirm(ask)) return;\nconst n = window.prompt("Name");' }), 2);
  assert.equal(rules({ 'public/a.js': 'alert(`x`);' }), 1);
  assert.equal(rules({ 'server/bot.js': "alert('to the admins');", 'public/b.js': "const alert = m => toast(m); alert('mine');" }), 0, 'their own functions');
  assert.equal(rules({ 'public/a.js': "// window.confirm('x')\n/* alert('x') */\noDialog.confirm({ title: 'x' });\nawait confirm(payload);" }), 0, 'comments, the kit, a local function handed a value');
  assert.equal(rules({ 'public/a.js': "// layout-ok: native-dialog\nwindow.confirm('x');" }), 0, 'on purpose');
});

test('bare-link: a link standing alone must look pressable, one in a sentence is fine', () => {
  const css = `${KIT_ISH} .row a { min-height: 44px; } .page td > a { padding: 8px; } .plain { color: red; } .boxy { padding: 8px; }`;
  const n = (html, file = 'views/a.ejs') => scan({ 'a.css': css, [file]: html }).rules.filter((r) => r === 'bare-link').length;
  for (const bad of ['<p><a href="/x">Open</a></p>', '<li><a class="plain" href="/x"><%= t.name %></a></li>', '<p><a href="/a">A</a> · <a href="/b">B</a></p>', '<div class="page"><a href="/x">Open</a></div>']) assert.ok(n(bad) > 0, bad);
  for (const ok of ['<p>Read <a href="/x">the page</a> first.</p>', '<p><a class="o-btn" href="/x">Open</a></p>', '<ul class="row"><li><a href="/x">Open</a></li></ul>', '<p><a class="boxy" href="/x">Open</a></p>',
    '<table><tr><td><a href="/x">Open</a></td></tr></table>', '<h2><a href="/x">Title</a></h2>', '<a class="site-brand" href="/">Name</a>', '<a href="/x"><img src="a.png" alt="A"></a>', '<p class="crumb"><a href="/x">Back</a></p>',
    '<%# layout-ok: bare-link %>\n<p><a href="/x">Open</a></p>', '<p><a class="from-elsewhere" href="/x">Open</a></p>']) assert.equal(n(ok), 0, ok);
  assert.equal(n('const A = () => <div><a href="/x">Open</a></div>;', 'src/a.jsx'), 1, 'jsx');
  assert.equal(n('const A = () => <div>{on && <a className="o-btn" href="/x">Open</a>}</div>;', 'src/a.jsx'), 0);
  assert.equal(n('<p><a href="/x">Open</a></p>', 'views/emails/a.ejs'), 0, 'an email');
});

test('bare-url: a web address is never the words of a link', () => {
  const n = (html) => scan({ 'a.css': KIT_ISH, 'views/a.ejs': html }).rules.filter((r) => r === 'bare-url').length;
  assert.equal(n('<p>See <a href="https://x.example/a">https://x.example/a</a> first.</p>'), 1);
  assert.equal(n('<p>See <a href="<%= p.url %>"><%= p.url %></a> first.</p>'), 1);
  assert.equal(n('<p>See <a href="https://x.example/a">the page</a>, or <a href="<%= p.url %>"><%= p.name %></a>.</p>'), 0);
});
