// Parity checker: compares the built `dist/` against the live baseline branch
// `origin/gh-pages`. Run from the repo root AFTER `npm run build`.
//
// Checks:
//   1. Pages   — every baseline *.html exists at dist/<path>.
//   2. Anchors — heading ids (h1–h6) match, as sets, on blog post pages.
//   3. Images  — every root-absolute <img src="/..."> in dist resolves to a
//                real file under dist/.
//   4. Links   — every root-absolute href="/..." (not "//") in dist resolves
//                to dist/index.html, dist/<path>.html, or dist/<path>; build
//                assets (/_astro/) and existing files with an extension are
//                skipped. Warning only — does not affect the exit code.
//
// Usage:
//   node scripts/compare-routes.mjs          # page-check every baseline html
//   node scripts/compare-routes.mjs --posts  # limit page+anchor checks to
//                                             # ^blog/<category>/<file>.html$
//
// Final line is exactly:
//   MISSING_PAGES=<n> ANCHOR_MISSING=<n> ANCHOR_EXTRA=<n> BROKEN_IMAGES=<n> BROKEN_LINKS=<n>
// Exits 1 when MISSING_PAGES, ANCHOR_MISSING, or BROKEN_IMAGES is non-zero
// (ANCHOR_EXTRA and BROKEN_LINKS are warnings only).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const distDir = path.join(repoRoot, 'dist');
const argv = process.argv.slice(2);
const postsOnly = argv.includes('--posts');

const POST_PAGE_RE = /^blog\/[^/]+\/[^/]+\.html$/;
const GIT_MAX_BUFFER = 128 * 1024 * 1024;

function git(args) {
  return execFileSync('git', args, {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: GIT_MAX_BUFFER,
  });
}

// Decode HTML entities in an attribute value. Numeric references first, then
// named ones, with `&amp;` last so double-encoded text is not over-decoded.
function decodeEntities(value) {
  let out = value;
  out = out.replace(/&#x([0-9a-fA-F]+);/g, (_, hex) =>
    String.fromCodePoint(parseInt(hex, 16)),
  );
  out = out.replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
  out = out.replace(/&quot;/g, '"');
  out = out.replace(/&apos;/g, "'");
  out = out.replace(/&lt;/g, '<');
  out = out.replace(/&gt;/g, '>');
  out = out.replace(/&amp;/g, '&');
  return out;
}

const HEADING_ID_RE = /<h[1-6]\b[^>]*\sid="([^"]*)"/g;
function extractHeadingIds(html) {
  const ids = [];
  let m;
  HEADING_ID_RE.lastIndex = 0;
  while ((m = HEADING_ID_RE.exec(html)) !== null) {
    ids.push(decodeEntities(m[1]));
  }
  return ids;
}

// --- 0. baseline inventory -------------------------------------------------
const lsTree = git(['-c', 'core.quotepath=off', 'ls-tree', '-r', '--name-only', 'origin/gh-pages']);
const baselineFiles = lsTree
  .split('\n')
  .map((l) => l.trim())
  .filter((l) => l.endsWith('.html'));

if (!fs.existsSync(distDir)) {
  console.error(`dist/ not found at ${distDir}. Run "npm run build" first.`);
  process.exit(1);
}

// --- 1. page check ----------------------------------------------------------
const pagesToCheck = postsOnly
  ? baselineFiles.filter((f) => POST_PAGE_RE.test(f))
  : baselineFiles;

let missingPages = 0;
for (const filePath of pagesToCheck) {
  if (!fs.existsSync(path.join(distDir, filePath))) {
    console.log(`MISSING PAGE: ${filePath}`);
    missingPages++;
  }
}

// --- 2. anchor check (blog post pages only) --------------------------------
let anchorMissing = 0;
let anchorExtra = 0;
const postPages = baselineFiles.filter((f) => POST_PAGE_RE.test(f));
for (const filePath of postPages) {
  const distPath = path.join(distDir, filePath);
  if (!fs.existsSync(distPath)) continue; // already reported as a missing page
  const baselineHtml = git(['show', `origin/gh-pages:${filePath}`]);
  const distHtml = fs.readFileSync(distPath, 'utf8');
  const baselineIds = new Set(extractHeadingIds(baselineHtml));
  const distIds = new Set(extractHeadingIds(distHtml));
  const missing = [...baselineIds].filter((id) => !distIds.has(id));
  const extra = [...distIds].filter((id) => !baselineIds.has(id));
  if (missing.length) {
    console.log(`ANCHOR MISSING in ${filePath}: ${missing.join(', ')}`);
    anchorMissing += missing.length;
  }
  if (extra.length) {
    console.log(`ANCHOR EXTRA in ${filePath}: ${extra.join(', ')}`);
    anchorExtra += extra.length;
  }
}

// --- 3. image check (every dist/**/*.html) ---------------------------------
function walkHtml(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkHtml(full));
    else if (entry.name.endsWith('.html')) out.push(full);
  }
  return out;
}

const IMG_SRC_RE = /<img\b[^>]*?\bsrc=(?:"([^"]*)"|'([^']*)')/gi;
let brokenImages = 0;
for (const htmlFile of walkHtml(distDir)) {
  const html = fs.readFileSync(htmlFile, 'utf8');
  const relPage = path.relative(distDir, htmlFile).replace(/\\/g, '/');
  let m;
  IMG_SRC_RE.lastIndex = 0;
  while ((m = IMG_SRC_RE.exec(html)) !== null) {
    const raw = m[1] ?? m[2];
    if (!raw || !raw.startsWith('/') || raw.startsWith('//')) continue;
    const stripped = raw.split(/[?#]/)[0];
    let decoded;
    try {
      decoded = decodeURI(stripped);
    } catch {
      decoded = stripped;
    }
    const target = path.join(distDir, decoded.replace(/^\//, ''));
    if (!fs.existsSync(target)) {
      console.log(`BROKEN IMAGE in ${relPage}: ${raw}`);
      brokenImages++;
    }
  }
}

// --- 4. link check (every dist/**/*.html) ----------------------------------
const HREF_RE = /\bhref=(?:"([^"]*)"|'([^']*)')/gi;
let brokenLinks = 0;
for (const htmlFile of walkHtml(distDir)) {
  const html = fs.readFileSync(htmlFile, 'utf8');
  const relPage = path.relative(distDir, htmlFile).replace(/\\/g, '/');
  let m;
  HREF_RE.lastIndex = 0;
  while ((m = HREF_RE.exec(html)) !== null) {
    const raw = m[1] ?? m[2];
    if (!raw || !raw.startsWith('/') || raw.startsWith('//')) continue;
    if (raw.startsWith('/_astro/')) continue; // build assets
    const stripped = raw.split(/[?#]/)[0];
    let decoded;
    try {
      decoded = decodeURI(stripped);
    } catch {
      decoded = stripped;
    }
    const relTarget = decoded.replace(/^\//, '');
    if (relTarget === '') {
      if (!fs.existsSync(path.join(distDir, 'index.html'))) {
        console.log(`BROKEN LINK in ${relPage}: ${raw}`);
        brokenLinks++;
      }
      continue;
    }
    // Assets with a file extension that exist are not pages.
    if (path.extname(relTarget) && fs.existsSync(path.join(distDir, relTarget))) {
      continue;
    }
    const exists =
      fs.existsSync(path.join(distDir, `${relTarget}.html`)) ||
      fs.existsSync(path.join(distDir, relTarget));
    if (!exists) {
      console.log(`BROKEN LINK in ${relPage}: ${raw}`);
      brokenLinks++;
    }
  }
}

// --- summary ---------------------------------------------------------------
console.log(
  `MISSING_PAGES=${missingPages} ANCHOR_MISSING=${anchorMissing} ANCHOR_EXTRA=${anchorExtra} BROKEN_IMAGES=${brokenImages} BROKEN_LINKS=${brokenLinks}`,
);
process.exit(missingPages || anchorMissing || brokenImages ? 1 : 0);
