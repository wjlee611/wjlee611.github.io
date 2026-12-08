// One-shot migration of MDX fenced-code info strings to the
// Expressive Code meta format, then kept for re-runs (idempotent).
//
// Rules (opening fence lines only, fence state tracked):
//   1. ```diff-<lang>            -> ```diff lang="<lang>"
//   2. ```<lang>:<title>         -> ```<lang> title="<title>"
//   3. ```diff-<lang>:<title>    -> ```diff lang="<lang>" title="<title>"
// Everything after the title is preserved verbatim (e.g. " {4, 18}",
// " {7} showLineNumbers"). Files are otherwise untouched; CRLF/LF line
// endings are preserved exactly as found.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const postsDir = path.join(repoRoot, 'posts');

const FENCE_RE = /^(\s*)(`{3,})(.*)$/;

/**
 * Rewrite one opening-fence info string.
 * Returns the new info string, or null when no rule applies.
 */
function transformInfoString(info) {
  // head = first token (up to the first whitespace); tail keeps the rest
  // including the separating whitespace, verbatim.
  const wsIndex = info.search(/\s/);
  const head = wsIndex === -1 ? info : info.slice(0, wsIndex);
  const tail = wsIndex === -1 ? '' : info.slice(wsIndex);

  const colonIndex = head.indexOf(':');
  const langPart = colonIndex === -1 ? head : head.slice(0, colonIndex);
  const titlePart = colonIndex === -1 ? null : head.slice(colonIndex + 1);

  const isDiff = langPart.startsWith('diff-');
  const diffLang = isDiff ? langPart.slice('diff-'.length) : null;

  if (!isDiff && titlePart === null) return null; // plain language / ranges only

  let newHead;
  let rule;
  if (isDiff) {
    newHead = `diff lang="${diffLang}"`;
    if (titlePart !== null) {
      newHead += ` title="${titlePart}"`;
      rule = 'diff+title';
    } else {
      rule = 'diff';
    }
  } else {
    newHead = `${langPart} title="${titlePart}"`;
    rule = 'title';
  }
  return { info: newHead + tail, rule };
}

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.name.endsWith('.mdx')) out.push(full);
  }
  return out.sort();
}

const counts = { diff: 0, title: 0, 'diff+title': 0 };
let filesChanged = 0;
let fencesScanned = 0;

for (const file of walk(postsDir)) {
  const content = fs.readFileSync(file, 'utf8');
  // Split keeping separators so each line's original EOL is preserved.
  const parts = content.split(/(\r?\n)/);

  let inFence = false;
  let fenceLen = 0;
  let changed = false;

  for (let i = 0; i < parts.length; i += 2) {
    const m = parts[i].match(FENCE_RE);
    if (!m) continue;
    const [, indent, backticks, info] = m;
    if (!inFence) {
      // Opening fence: rewrite its info string when a rule applies.
      inFence = true;
      fenceLen = backticks.length;
      fencesScanned++;
      const result = transformInfoString(info);
      if (result) {
        parts[i] = indent + backticks + result.info;
        counts[result.rule]++;
        changed = true;
      }
    } else if (info.trim() === '' && backticks.length >= fenceLen) {
      // Closing fence.
      inFence = false;
    }
    // Inside a fence, any other fence-like line is code content: untouched.
  }

  if (changed) {
    filesChanged++;
    fs.writeFileSync(file, parts.join(''));
  }
}

console.log(`opening fences scanned: ${fencesScanned}`);
console.log(`rule diff-<lang>            -> diff lang="<lang>":        ${counts.diff}`);
console.log(`rule <lang>:<title>         -> <lang> title="<title>":   ${counts.title}`);
console.log(`rule diff-<lang>:<title>    -> diff lang title="<title>": ${counts['diff+title']}`);
console.log(`files changed: ${filesChanged}`);