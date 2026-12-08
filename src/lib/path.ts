/**
 * Normalize a route path into the clean, extension-less form used for
 * canonical URLs and active-nav matching:
 *
 * - strip a trailing `.html` (build-time URLs look like `/blog/index.html`)
 * - strip a trailing `/index` (e.g. `/blog/index` → `/blog`)
 * - strip a trailing `/` (except at the root)
 * - empty result → `/`
 *
 * Examples:
 *   normalizePath('/index.html')         → '/'
 *   normalizePath('/blog/index.html')    → '/blog'
 *   normalizePath('/blog/flutter/lerp')  → '/blog/flutter/lerp'
 */
export function normalizePath(p: string): string {
  let out = p.replace(/\.html$/, '');
  out = out.replace(/\/index$/, '');
  if (out.length > 1) out = out.replace(/\/$/, '');
  if (out === '') out = '/';
  return out;
}