/* ============================================================
   stamp-assets.mjs — runs on Vercel only (buildCommand in vercel.json).

   Adds ?v=<content hash> to every local script and stylesheet the pages
   and sw.js name. vercel.json lets stamped files be cached for a long
   time, so a repeat visit doesn't recheck 20+ files with the server; a
   changed file gets a new address, so nobody is left on an old copy.

   It edits files in place, in Vercel's throwaway checkout. The source in
   git stays unstamped, and the app still runs locally with no build step.
   To try it elsewhere:  node tools/stamp-assets.mjs --root <a copy>
   ============================================================ */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const at = process.argv.indexOf('--root');
if (at < 0 && !process.env.VERCEL) {
  console.error('Refusing to edit the working files: this runs on Vercel, or on a copy with --root <folder>.');
  process.exit(1);
}
const ROOT = at < 0 ? process.cwd() : process.argv[at + 1];

const hashes = new Map();
const hash = file => {
  if (!hashes.has(file)) hashes.set(file, createHash('sha256').update(readFileSync(join(ROOT, file))).digest('hex').slice(0, 10));
  return hashes.get(file);
};

/* '../scripts/x.js', '/scripts/x.js' and 'scripts/x.js' all mean the same file here */
const stamp = url => {
  const file = url.replace(/^(\.\.\/|\/)/, '');
  if (!/^(scripts|styles)\/[^?#]+\.(js|css)$/.test(file)) return url;
  if (!existsSync(join(ROOT, file))) throw new Error(`${url} is linked but does not exist`);
  return `${url}?v=${hash(file)}`;
};

/* scripts that load another script by name (nav.js) — stamped first, so their
   own hash covers the new address */
for (const file of readdirSync(join(ROOT, 'scripts/components')).filter(f => f.endsWith('.js'))) {
  const path = join(ROOT, 'scripts/components', file);
  const js = readFileSync(path, 'utf8');
  const out = js.replace(/'(\/scripts\/[^'?]+\.js)'/g, (_, url) => `'${stamp(url)}'`);
  if (out !== js) writeFileSync(path, out);
}

const pages = ['.', 'pages', 'guides']
  .filter(dir => existsSync(join(ROOT, dir)))
  .flatMap(dir => readdirSync(join(ROOT, dir)).filter(f => f.endsWith('.html')).map(f => join(dir, f)));

for (const page of pages) {
  const html = readFileSync(join(ROOT, page), 'utf8');
  writeFileSync(join(ROOT, page), html.replace(/(<(?:script|link)\b[^>]*\b(?:src|href)=")([^"]+)(")/g,
    (_, before, url, after) => before + stamp(url) + after));
}

/* The offline copy must use the same addresses. Its version also follows the
   files, so each deploy replaces the old offline copy. */
const sw = readFileSync(join(ROOT, 'sw.js'), 'utf8').replace(/^(\s*')(\/(?:scripts|styles)\/[^']+)(',)/gm,
  (_, before, url, after) => before + stamp(url) + after);
const release = createHash('sha256').update([...hashes.entries()].sort().join()).digest('hex').slice(0, 8);
writeFileSync(join(ROOT, 'sw.js'), sw.replace(/(CACHE_VERSION = '[^']+)'/, `$1-${release}'`));

console.log(`Stamped ${hashes.size} files in ${pages.length} pages and sw.js (${release}).`);
