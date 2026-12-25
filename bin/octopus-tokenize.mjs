#!/usr/bin/env node
// octopus-tokenize: move an app's stylesheet off colour literals and onto the kit tokens.
//
//   npx octopus-tokenize public/style.css --app shopper            report what it would change
//   npx octopus-tokenize public/style.css --app shopper --write    rewrite the file in place
//   npx octopus-tokenize app.css --app ee --keep '^\.bb-|\.wire'   leave drawing rules alone
//
// For each colour literal (#rgb, #rrggbb, #rrggbbaa, rgb(), rgba()) it picks the kit token whose DARK value is
// nearest (OKLab distance), from the tokens that make sense for that property:
//   color                -> text, muted, dim, accent, accent-ink and the four status colours
//   background*          -> bg, surface, surface-2, surface-3, accent and the status colours
//   border*, outline*    -> border, surface-3, muted, dim, accent and the status colours
//   anything else        -> all of them (fill and stroke only with --svg, since SVG is usually a drawing)
// An alpha below 1 becomes color-mix(in srgb, var(--o-x) N%, transparent), so a tint follows the theme too.
// The app's accent (--app <slug>, from tokens/accents.json) counts as --o-accent.
//
// It leaves a literal alone, and lists it as "kept", when nothing is near enough (--max, default 0.1), when the
// rule's selector matches --keep, or when the declaration's line carries the comment `tokenize-keep`. A kept
// literal is a decision for a person: a real brand colour (a store's logo orange), part of a drawing (a wire,
// a board), or a colour the kit is missing. Dark-only apps go dark-first: the tokens' dark values are what an
// app written for a dark page was matched against, and the light theme then follows for free.
//
// --map overrides the matching where the app means something the distance cannot see:
//   --map '#2ecc71=accent,#e67e22=warn'   this literal is that token
//   --map 'success=accent'                every result that would be --o-success (plain or tint) is the accent
// (in budget and health the old green is the brand colour, so it goes to the accent, not to success).
//
// Exit code: 0, or 1 with --check when anything would change (for CI).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const KIT = join(dirname(fileURLToPath(import.meta.url)), '..');

// ---- colour maths ------------------------------------------------------------------------------------------
export function parseColour(s) {
  s = s.trim().toLowerCase();
  let m = s.match(/^#([0-9a-f]{3,8})$/);
  if (m) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = [...h].map(c => c + c).join('');
    if (h.length !== 6 && h.length !== 8) return null;
    const n = i => parseInt(h.slice(i, i + 2), 16);
    return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 };
  }
  m = s.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)$/);
  if (m) {
    let a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return { r: +m[1], g: +m[2], b: +m[3], a };
  }
  return null;
}

function oklab({ r, g, b }) {
  const lin = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
          1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
          0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
}
export function distance(c1, c2) {
  const [a, b] = [oklab(c1), oklab(c2)];
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

// ---- the kit's dark palette ----------------------------------------------------------------------------------
export function darkPalette(app) {
  const css = readFileSync(join(KIT, 'tokens', 'tokens.css'), 'utf8');
  const block = css.slice(css.indexOf('{') + 1, css.indexOf('}'));
  const pal = {};
  for (const m of block.matchAll(/--o-([a-z0-9-]+):\s*(#[0-9a-f]{3,8})\s*;/gi)) pal[m[1]] = parseColour(m[2]);
  if (app) {
    const acc = JSON.parse(readFileSync(join(KIT, 'tokens', 'accents.json'), 'utf8'))[app];
    if (!acc) throw new Error(`no accent for app "${app}" in tokens/accents.json`);
    pal.accent = parseColour(acc.dark.accent);
    pal['accent-hover'] = parseColour(acc.dark.hover);
    pal['accent-ink'] = parseColour(acc.dark.ink);
  }
  return pal;
}

const STATUS = ['accent', 'success', 'warn', 'danger', 'info'];
const GROUPS = {
  color: ['text', 'muted', 'dim', 'accent-ink', ...STATUS],
  background: ['bg', 'surface', 'surface-2', 'surface-3', ...STATUS],
  border: ['border', 'surface-3', 'muted', 'dim', ...STATUS],
};
function groupFor(prop, svg) {
  if (prop === 'color' || prop === 'caret-color' || prop === '-webkit-text-fill-color' || prop === 'text-decoration-color') return GROUPS.color;
  if (prop.startsWith('background')) return GROUPS.background;
  if (prop.startsWith('border') || prop.startsWith('outline') || prop === 'column-rule-color') return GROUPS.border;
  if (prop === 'fill' || prop === 'stroke') return svg ? null : undefined;
  if (prop.startsWith('--')) return undefined;   // a custom property is a decision: report, don't guess
  return null;                                    // null = every token
}

const chroma = c => { const [, a, b] = oklab(c); return Math.hypot(a, b); };
const hue = c => { const [, a, b] = oklab(c); return Math.atan2(b, a) * 180 / Math.PI; };
const hueGap = (h1, h2) => { const d = Math.abs(h1 - h2) % 360; return d > 180 ? 360 - d : d; };
const CHROMATIC = 0.03;   // below this a colour reads as grey
const TINTED = 0.04;      // above this a dark background reads as a tint of some hue, not a cool grey

// The nearest token, never crossing grey <-> coloured: a grey that happens to sit near a pale accent is still a grey.
export function nearest(colour, pal, names, max) {
  let best = null;
  const k = chroma(colour), grey = k < CHROMATIC;
  for (const n of names || Object.keys(pal)) {
    if (!pal[n] || /^(shadow|scrim)/.test(n)) continue;
    const kt = chroma(pal[n]);
    if ((k < CHROMATIC && kt > 2 * CHROMATIC) || (kt < CHROMATIC && k > 2 * CHROMATIC)) continue;
    const d = distance(colour, pal[n]);
    if (!best || d < best.d) best = { name: n, d };
  }
  if (best && best.d <= max) return best;
  // A lighter or deeper shade of a status colour (a pale red error text, #ff9ba0) is still that status colour:
  // match by hue when the hue is close, as long as it is not wildly off in lightness.
  if (!grey && names) {
    const h = hue(colour);
    let byHue = null;
    for (const n of names.filter(n => STATUS.includes(n))) {
      const t = pal[n]; if (!t || chroma(t) < 0.05) continue;
      const g = hueGap(h, hue(t)), d = distance(colour, t);
      if (g < 25 && d < 0.2 && (!byHue || g < byHue.g)) byHue = { name: n, d, g };
    }
    if (byHue) return byHue;
  }
  return null;
}

// A dark tint of a status colour (a warning box's #2a2418): the status token mixed into the surface, so the
// tint keeps its hue and follows the theme. Only for backgrounds and borders.
export function tint(colour, pal, base) {
  // The kit's greys are cool (bluish), so a cool grey is a grey however blue it looks; a faint warm, red or
  // green cast is a tint. Past TINTED anything is a tint.
  const k = chroma(colour);
  if (k < 0.012 || (k < TINTED && hueGap(hue(colour), hue(pal[base])) < 40)) return null;
  const L = oklab(colour)[0], h = hue(colour);
  let best = null;
  for (const n of STATUS) {
    const t = pal[n]; if (!t || chroma(t) < 0.05) continue;
    const g = hueGap(h, hue(t));
    if (g < 40 && (!best || g < best.g)) best = { name: n, g, t };
  }
  if (!best) return null;
  const Lb = oklab(pal[base])[0], Lt = oklab(best.t)[0];
  if (Lt - Lb < 0.05 || L > Lt) return null;
  const pct = Math.round(Math.min(90, Math.max(5, 100 * (L - Lb) / (Lt - Lb))));
  return { name: best.name, base, pct };
}

function replacement(tok, a) {
  if (a >= 0.999) return `var(--o-${tok})`;
  return `color-mix(in srgb, var(--o-${tok}) ${Math.round(a * 100)}%, transparent)`;
}

const LITERAL = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g;

// ---- the CSS walk ---------------------------------------------------------------------------------------------
// Blanks comments (same length, so offsets hold), then walks blocks, keeping the selector of each declaration block.
export function parseMap(spec) {
  const lit = new Map(), tok = new Map();
  for (const pair of String(spec || '').split(',').map(x => x.trim()).filter(Boolean)) {
    const [k, v] = pair.split('=').map(x => x.trim());
    if (!k || !v) throw new Error(`bad --map entry "${pair}"`);
    const c = parseColour(k);
    if (c) lit.set(`${c.r},${c.g},${c.b}`, v.replace(/^--o-/, ''));
    else tok.set(k.replace(/^--o-/, ''), v.replace(/^--o-/, ''));
  }
  return { lit, tok };
}

export function tokenize(css, { app, keep, svg = false, max = 0.1, map } = {}) {
  const pal = darkPalette(app);
  const { lit: litMap, tok: tokMap } = parseMap(map);
  const rename = n => tokMap.get(n) || n;
  const keepRe = keep ? new RegExp(keep) : null;
  const masked = css.replace(/\/\*[\s\S]*?\*\//g, c => c.replace(/[^\n]/g, ' '));
  const edits = [], kept = [];
  const lineOf = i => css.slice(0, i).split('\n').length;
  const stack = [];
  let start = 0;
  for (let i = 0; i < masked.length; i++) {
    const ch = masked[i];
    if (ch === '{') { stack.push({ sel: masked.slice(start, i).trim(), body: i + 1 }); start = i + 1; }
    else if (ch === '}') {
      const top = stack.pop();
      if (top && !/^@/.test(top.sel)) {
        const body = masked.slice(top.body, i);
        if (!body.includes('{')) scanBlock(top.sel, top.body, body);
      }
      start = i + 1;
    } else if (ch === ';' && !stack.length) start = i + 1;
  }

  function scanBlock(sel, off, body) {
    let p = 0;
    for (const decl of body.split(';')) {
      const at = off + p; p += decl.length + 1;
      const m = decl.match(/^\s*([-a-zA-Z]+)\s*:([\s\S]*)$/);
      if (!m) continue;
      const prop = m[1].toLowerCase();
      const valOff = at + decl.indexOf(':') + 1;
      const value = m[2];
      const line = lineOf(at + decl.search(/\S/));
      const rawLine = css.split('\n')[line - 1] || '';
      for (const lit of value.matchAll(LITERAL)) {
        const where = { line, sel, prop, literal: lit[0] };
        if ((keepRe && keepRe.test(sel)) || /tokenize-keep/.test(rawLine)) { kept.push({ ...where, why: 'kept by --keep or tokenize-keep' }); continue; }
        const c = parseColour(lit[0]);
        if (!c) continue;
        const group = groupFor(prop, svg);
        if (group === undefined) { kept.push({ ...where, why: prop.startsWith('--') ? 'custom property' : 'fill/stroke (use --svg)' }); continue; }
        const at = valOff + lit.index, len = lit[0].length;
        const forced = litMap.get(`${c.r},${c.g},${c.b}`);
        if (forced) { edits.push({ ...where, at, len, to: replacement(forced, c.a), d: 'map' }); continue; }
        const best = nearest(c, pal, group, max);
        const tinted = (group === GROUPS.background || group === GROUPS.border) && c.a >= 0.999 && (!best || !STATUS.includes(best.name))
          ? tint(c, pal, group === GROUPS.border ? 'border' : 'surface') : null;
        if (tinted) { edits.push({ ...where, at, len, to: `color-mix(in srgb, var(--o-${rename(tinted.name)}) ${tinted.pct}%, var(--o-${tinted.base}))`, d: 'tint' }); continue; }
        if (!best) { kept.push({ ...where, why: 'no token near enough' }); continue; }
        edits.push({ ...where, at, len, to: replacement(rename(best.name), c.a), d: +best.d.toFixed(3) });
      }
    }
  }

  let out = css;
  for (const e of [...edits].sort((a, b) => b.at - a.at)) out = out.slice(0, e.at) + e.to + out.slice(e.at + e.len);
  return { css: out, edits, kept };
}

// ---- CLI ------------------------------------------------------------------------------------------------------
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const flag = n => { const i = args.indexOf(n); return i >= 0 ? (args.splice(i, 1), true) : false; };
  const opt = n => { const i = args.indexOf(n); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v; };
  const write = flag('--write'), check = flag('--check'), svg = flag('--svg'), quiet = flag('--quiet');
  const app = opt('--app'), keep = opt('--keep'), max = opt('--max'), map = opt('--map');
  const files = args;
  if (!files.length || files.some(f => !existsSync(f))) {
    console.error('usage: octopus-tokenize <file.css>... [--app slug] [--keep selector-regex] [--svg] [--max 0.1] [--map \'#hex=token,token=token\'] [--write|--check]');
    process.exit(2);
  }
  let changed = 0;
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    const r = tokenize(src, { app, keep, svg, map, max: max ? +max : undefined });
    changed += r.edits.length;
    if (!quiet) {
      for (const e of r.edits) console.log(`${f}:${e.line}  ${e.prop}: ${e.literal} -> ${e.to}  (${e.d})`);
      for (const k of r.kept) console.log(`${f}:${k.line}  kept ${k.prop}: ${k.literal}  (${k.why})`);
    }
    console.log(`${f}: ${r.edits.length} to change, ${r.kept.length} kept`);
    if (write && r.edits.length) writeFileSync(f, r.css);
  }
  if (check && changed) process.exit(1);
}
