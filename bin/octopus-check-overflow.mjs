#!/usr/bin/env node
/**
 * octopus-check-overflow — does a page scroll sideways on a phone?
 *
 *   node bin/octopus-check-overflow.mjs <url...> [--widths 320,360,390,412] [--json] [--settle 500] [--max 5]
 *
 * Loads each URL in headless Chromium (mobile emulation, DPR 3) at each width and reports
 * scrollWidth > innerWidth plus the elements whose right edge passes the viewport, and text elements whose boxes overlap.
 * Also reports (layout rule 20, "room between things") tap targets closer than 8px to each other and text cut off by
 * its own box; those fail only with --strict, so existing callers keep their exit codes.
 * Exit 0 clean, 1 overflow found, 2 usage error or browser unavailable (never a silent pass).
 * Playwright is an OPTIONAL dependency: install it in the app that runs this.
 * Never logs in or sends credentials; a gated app is checked on the page it serves anonymously.
 */
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import fs from 'node:fs';

export const DEFAULT_WIDTHS = [320, 360, 390, 412];
/** Layout rule 20: two tap targets side by side or stacked need at least this much space between them. */
export const MIN_TAP_GAP = 8;
const TARGETS = 'a[href],button,input:not([type="hidden"]),select,textarea,summary,[role="button"],[role="tab"],[role="link"],[role="menuitem"],[role="switch"],[role="checkbox"]';

/**
 * Pairs of tap targets closer than `min` px (pure, so it is tested without a browser).
 * `targets`: [{ sel, left, top, right, bottom, inside: [index of every target that contains it] }] in page coordinates.
 * Two boxes are neighbours when they share a row (their vertical spans cross) or a column (horizontal spans cross);
 * the gap is then the distance along the other axis. Diagonal pairs never count. A target inside another (a checkbox in
 * its label, a button in a link card) is one control, not two.
 */
export function findCrowded(targets, min = MIN_TAP_GAP, max = 5) {
  const out = [];
  for (let i = 0; i < targets.length; i++) {
    for (let j = i + 1; j < targets.length; j++) {
      const a = targets[i], b = targets[j];
      if ((a.inside || []).includes(j) || (b.inside || []).includes(i)) continue;
      const hGap = Math.max(a.left, b.left) - Math.min(a.right, b.right);   // < 0: horizontal spans cross
      const vGap = Math.max(a.top, b.top) - Math.min(a.bottom, b.bottom);   // < 0: vertical spans cross
      let gap = null;
      if (vGap < 0 && hGap < 0) gap = Math.round(hGap);         // the boxes overlap
      else if (vGap < 0) gap = Math.round(hGap);                // same row
      else if (hGap < 0) gap = Math.round(vGap);                // same column
      if (gap !== null && gap < min) out.push({ a: a.sel, b: b.sel, gap, text: a.text || b.text || '' });
    }
  }
  out.sort((x, y) => x.gap - y.gap);
  const seen = new Set();
  return out.filter((p) => { const k = p.a + '|' + p.b; return seen.has(k) ? false : seen.add(k); }).slice(0, max);
}

/** Runs inside the page. Returns plain data. */
function inPage({ max, width, targets }) {
  // Mobile Chromium WIDENS the layout viewport to fit overflowing content (the page then looks zoomed out),
  // so innerWidth can equal scrollWidth. Compare against the device width we asked for instead.
  const vw = width;
  const doc = document.documentElement;
  const sel = (el) => {
    if (el.id) return `${el.tagName.toLowerCase()}#${el.id}`;
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.') : '';
    return el.tagName.toLowerCase() + (cls ? '.' + cls : '');
  };
  const clipped = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const o = getComputedStyle(p).overflowX;
      if (o !== 'visible') return true; // scrolls or clips inside its own box
    }
    return false;
  };
  const offenders = [];
  for (const el of document.body.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    if (r.right > vw + 1 && !clipped(el) && getComputedStyle(el).position !== 'fixed') {
      offenders.push({ selector: sel(el), right: Math.round(r.right), width: Math.round(r.width) });
    }
  }
  // Overlap: two text-bearing elements, neither inside the other, whose boxes cross by more than 2px both ways.
  // This is the "name column squeezed to 0 so the detail draws on top of it" class, which scrollWidth cannot see.
  const textual = [];
  for (const el of document.body.querySelectorAll('*')) {
    if (!/^(SCRIPT|STYLE|SVG|PATH|BR|OPTION)$/i.test(el.tagName) && !el.closest('svg') &&
        [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) {
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
      // The rect of the TEXT, not the box: a squeezed 0px-wide column still paints its overflowing words.
      let L = Infinity, T = Infinity, R = -Infinity, B = -Infinity;
      for (const n of el.childNodes) {
        if (n.nodeType !== 3 || !n.textContent.trim()) continue;
        const range = document.createRange(); range.selectNodeContents(n);
        for (const q of range.getClientRects()) { if (q.width < 1 || q.height < 1) continue; L = Math.min(L, q.left); T = Math.min(T, q.top); R = Math.max(R, q.right); B = Math.max(B, q.bottom); }
      }
      if (R > L && B > T && B > 0) textual.push({ el, r: { left: L, top: T, right: R, bottom: B } });
    }
  }
  const overlaps = [];
  for (let i = 0; i < textual.length && overlaps.length < max * 4; i++) {
    for (let j = i + 1; j < textual.length; j++) {
      const a = textual[i], b = textual[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
      const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      if (w > 2 && h > 2) overlaps.push({ a: sel(a.el), b: sel(b.el), w: Math.round(w), h: Math.round(h), text: (a.el.textContent || '').trim().slice(0, 30) });
    }
  }
  // Tap targets (rule 20). A link inside a sentence (display: inline) is text, not a target row, so it is left out.
  const targetEls = [];
  for (const el of document.body.querySelectorAll(targets)) {
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
    if (cs.display === 'inline' && el.tagName === 'A') continue;
    if (el.closest('[inert],[aria-hidden="true"]')) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    if (r.right <= 0 || r.left >= vw) continue; // a closed drawer parked off the screen
    targetEls.push({ el, r });
  }
  const index = new Map(targetEls.map((t, i) => [t.el, i]));
  const tapTargets = targetEls.map(({ el, r }) => {
    const inside = [];
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (index.has(p)) inside.push(index.get(p));
    // A <label> wrapping an input, or the input a label points at, is one control with its label.
    const lab = el.closest('label');
    if (lab) for (const [other, k] of index) if (other !== el && lab.contains(other)) inside.push(k);
    return { sel: sel(el), left: r.left, top: r.top + window.scrollY, right: r.right, bottom: r.bottom + window.scrollY, inside,
      text: (el.textContent || el.getAttribute('aria-label') || el.value || '').trim().slice(0, 30) };
  });
  // Text cut off by its own box: overflow hidden/clip, content bigger than the box, and no ellipsis or line clamp
  // saying so on purpose. This is the "label cut in half on a phone" class.
  const clippedText = [];
  for (const { el } of textual) {
    if (clippedText.length >= max) break;
    const cs = getComputedStyle(el);
    const hides = (v) => v === 'hidden' || v === 'clip';
    const wide = hides(cs.overflowX) && el.scrollWidth > el.clientWidth + 1 && cs.textOverflow !== 'ellipsis';
    const clamp = cs.webkitLineClamp && cs.webkitLineClamp !== 'none';
    const tall = hides(cs.overflowY) && el.scrollHeight > el.clientHeight + 1 && !clamp;
    if (wide || tall) clippedText.push({ selector: sel(el), box: `${el.clientWidth}x${el.clientHeight}`, needs: `${el.scrollWidth}x${el.scrollHeight}`, text: (el.textContent || '').trim().slice(0, 30) });
  }
  offenders.sort((a, b) => b.right - a.right);
  const seen = new Set();
  const top = offenders.filter((o) => (seen.has(o.selector) ? false : seen.add(o.selector))).slice(0, max);
  return {
    innerWidth: vw,
    layoutWidth: window.innerWidth,
    scrollWidth: Math.max(doc.scrollWidth, document.body.scrollWidth),
    visualWidth: window.visualViewport ? Math.round(window.visualViewport.width) : vw,
    offenders: top,
    overlaps: overlaps.slice(0, max),
    tapTargets,
    clipped: clippedText,
  };
}

export async function loadPlaywright() {
  const norm = (m) => (m && m.chromium ? m : m && m.default && m.default.chromium ? m.default : null);
  const req = createRequire(process.cwd() + '/');
  for (const name of ['playwright', 'playwright-core']) {
    try { const m = norm(await import(pathToFileURL(req.resolve(name)).href)); if (m) return m; } catch { /* try next */ }
  }
  try { return norm(await import('playwright')); } catch { /* none */ }
  return null;
}

/** Check one URL at every width using an existing browser. */
export async function checkUrl(browser, url, { widths = DEFAULT_WIDTHS, settle = 500, max = 5, strict = false } = {}) {
  const results = [];
  for (const width of widths) {
    const ctx = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    const r = { width, ok: true, status: null };
    try {
      const resp = await page.goto(url, { waitUntil: 'load', timeout: 30000 });
      r.status = resp ? resp.status() : null;
      await page.waitForTimeout(settle);
      Object.assign(r, await page.evaluate(inPage, { max, width, targets: TARGETS }));
      r.crowded = findCrowded(r.tapTargets || [], MIN_TAP_GAP, max);
      delete r.tapTargets;
      r.ok = r.scrollWidth <= width && r.layoutWidth <= width && !(r.overlaps || []).length;
      if (strict && (r.crowded.length || (r.clipped || []).length)) r.ok = false;
    } catch (err) {
      r.ok = false; r.error = String(err.message || err).split('\n')[0];
    }
    await ctx.close();
    results.push(r);
  }
  return { url, results, ok: results.every((r) => r.ok) };
}

export async function main(argv = process.argv.slice(2)) {
  const urls = []; let widths = DEFAULT_WIDTHS; let json = false; let settle = 500; let max = 5; let strict = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') json = true;
    else if (a === '--widths') widths = String(argv[++i]).split(',').map(Number).filter(Boolean);
    else if (a === '--settle') settle = Number(argv[++i]);
    else if (a === '--max') max = Number(argv[++i]);
    else if (a === '--strict') strict = true;
    else if (a === '-h' || a === '--help') urls.length = 0, argv.length = 0;
    else urls.push(a);
  }
  if (!urls.length) {
    console.error('usage: octopus-check-overflow <url...> [--widths 320,360,390,412] [--json] [--settle ms] [--max n] [--strict]');
    return 2;
  }
  const pw = await loadPlaywright();
  if (!pw) {
    console.error('octopus-check-overflow: Playwright is not installed (optional dependency). Run: npm i -D playwright && npx playwright install chromium');
    return 2;
  }
  let browser;
  try {
    const exe = process.env.PLAYWRIGHT_CHROMIUM_PATH;
    browser = await pw.chromium.launch({ headless: true, ...(exe ? { executablePath: exe } : {}) });
  } catch (err) {
    console.error(`octopus-check-overflow: cannot start Chromium (${String(err.message).split('\n')[0]}). Run: npx playwright install chromium, or set PLAYWRIGHT_CHROMIUM_PATH.`);
    return 2;
  }
  const all = [];
  try { for (const u of urls) all.push(await checkUrl(browser, u, { widths, settle, max, strict })); } finally { await browser.close(); }
  if (json) console.log(JSON.stringify(all, null, 2));
  else {
    for (const r of all) {
      console.log(`${r.ok ? 'OK  ' : 'FAIL'} ${r.url}`);
      for (const w of r.results) {
        if (w.error) { console.log(`  ${w.width}px  ERROR ${w.error}`); continue; }
        const sideways = w.scrollWidth > w.width || w.layoutWidth > w.width;
        console.log(`  ${w.width}px  ${w.ok ? 'ok' : `${sideways ? `OVERFLOW scrollWidth ${w.scrollWidth} (layout viewport ${w.layoutWidth}) > ${w.width}` : ''}${(w.overlaps || []).length ? ' OVERLAP' : ''}`}${w.status && w.status >= 400 ? ` (HTTP ${w.status})` : ''}`);
        for (const o of w.overlaps || []) console.log(`      overlap ${o.a} x ${o.b}  ${o.w}x${o.h}px  "${o.text}"`);
        for (const o of w.crowded || []) console.log(`      ${strict ? 'CROWDED' : 'crowded'} ${o.a} / ${o.b}  ${o.gap}px apart (rule 20: ${MIN_TAP_GAP}px)  "${o.text}"`);
        for (const o of w.clipped || []) console.log(`      ${strict ? 'CUT OFF' : 'cut off'} ${o.selector}  box ${o.box}, text needs ${o.needs}  "${o.text}"`);
        for (const o of w.offenders || []) if (!w.ok) console.log(`      ${o.selector}  right=${o.right}  width=${o.width}`);
      }
    }
  }
  return all.every((r) => r.ok) ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main().then((c) => { process.exitCode = c; });
}
