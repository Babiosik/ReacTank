#!/usr/bin/env node
/**
 * `pnpm publish:public <version> "<description>" [--from <ref>] [--dry-run]`
 *
 * Releases the committed state of `main` (or `--from`) to the public portfolio repo:
 *   1. builds a squashed snapshot: one commit on the local `public` branch per release
 *      (the first one is an orphan), message `v<version>: <description>`;
 *   2. drops the paths listed in `.publicignore` (gitignore syntax) and the
 *      `<!-- private:start -->` ... `<!-- private:end -->` blocks of Markdown files;
 *   3. audits the snapshot for secrets (env / DB / key files, tokens, passwords) and
 *   4. for old turret ids / names (same check as `packages/shared/test/legacy.test.ts`);
 *      any finding stops the release;
 *   5. shows what changed since the previous release and pushes to the remote `public`
 *      (branch `main`) ONLY after an explicit "так" / "y". Then the local `public` branch
 *      moves and a private tag `release/v<version>` marks the released source commit.
 *
 * Everything happens in git objects and a temporary index: the working tree, the
 * current branch and `main` are never touched. Cancelling leaves no trace.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { findLegacyTraces } from '../packages/shared/src/config/legacy-ids.ts';
import { auditText, compileIgnore, forbiddenPath, isBinary, stripPrivateBlocks } from './public-release.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REMOTE = 'public';
const REMOTE_BRANCH = 'main';
const BRANCH = 'refs/heads/public';
const IGNORE_FILE = '.publicignore';

// ------------------------------------------------------------------ helpers

function git(args, opts = {}) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...opts }).trim();
}

function tryGit(args) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

function fail(msg) {
  console.error(`\n✖ ${msg}`);
  process.exit(1);
}

/** Reads many blobs in one `git cat-file --batch` call: sha -> Buffer. */
function readBlobs(shas) {
  const unique = [...new Set(shas)];
  const out = execFileSync('git', ['cat-file', '--batch'], { cwd: ROOT, input: unique.join('\n') + '\n', maxBuffer: 1024 * 1024 * 1024 });
  const blobs = new Map();
  let pos = 0;
  for (const sha of unique) {
    const nl = out.indexOf(0x0a, pos);
    const [got, type, size] = out.subarray(pos, nl).toString().split(' ');
    if (got !== sha || type !== 'blob') throw new Error(`cat-file: unexpected header for ${sha}`);
    const start = nl + 1;
    blobs.set(sha, out.subarray(start, start + Number(size)));
    pos = start + Number(size) + 1;
  }
  return blobs;
}

function parseArgs(argv) {
  const opts = { from: 'main', dryRun: false, positional: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--from') opts.from = argv[++i];
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--') continue;
    else opts.positional.push(a);
  }
  return opts;
}

// --------------------------------------------------------------------- main

const opts = parseArgs(process.argv.slice(2));
const [rawVersion, description] = opts.positional;
if (opts.help || !rawVersion || !description) {
  console.log('Usage: pnpm publish:public <version> "<description>" [--from <ref>] [--dry-run]');
  console.log('Example: pnpm publish:public 0.8.0 "Turret rename, settings menu"');
  process.exit(opts.help ? 0 : 1);
}
const version = rawVersion.replace(/^v/, '');
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) fail(`version "${rawVersion}" is not x.y.z`);
const subject = `v${version}: ${description.trim()}`;

const source = tryGit(['rev-parse', '--verify', '-q', `${opts.from}^{commit}`]);
if (!source) fail(`unknown ref "${opts.from}"`);
const parent = tryGit(['rev-parse', '--verify', '-q', `${BRANCH}^{commit}`]);
const hasRemote = tryGit(['remote', 'get-url', REMOTE]) !== null;
if (!hasRemote && !opts.dryRun) fail(`no remote "${REMOTE}". Add it first: git remote add ${REMOTE} <url of the public repo>  (or use --dry-run)`);
if (parent && git(['log', '--format=%s', BRANCH]).split('\n').some((s) => s.startsWith(`v${version}:`))) fail(`v${version} is already released`);
if (tryGit(['rev-parse', '--verify', '-q', `refs/tags/release/v${version}`])) fail(`tag release/v${version} already exists`);
if (git(['status', '--porcelain'])) console.log('! The working tree has uncommitted changes: they are NOT released (only committed ' + opts.from + ').');

console.log(`Releasing ${opts.from} @ ${source.slice(0, 8)} as "${subject}"${parent ? '' : ' (first release, orphan commit)'}\n`);

// 1-2. Source tree minus .publicignore, Markdown without private blocks.
const ignoreText = tryGit(['show', `${source}:${IGNORE_FILE}`]) ?? '';
if (!ignoreText) console.log(`! ${IGNORE_FILE} is missing in ${opts.from}: nothing is excluded by path.`);
const isIgnored = compileIgnore(ignoreText);

const entries = git(['ls-tree', '-r', '-z', '--full-tree', source])
  .split('\0')
  .filter(Boolean)
  .map((line) => {
    const [meta, file] = line.split('\t');
    const [mode, type, sha] = meta.split(' ');
    return { mode, type, sha, file };
  });
const excluded = [];
const kept = [];
for (const e of entries) {
  if (e.type !== 'blob') fail(`${e.file}: ${e.type} entries (submodules) are not supported`);
  (isIgnored(e.file) ? excluded : kept).push(e);
}

const blobs = readBlobs(kept.filter((e) => e.mode !== '120000').map((e) => e.sha));
const stripped = [];
const problems = [];
for (const e of kept) {
  const why = forbiddenPath(e.file);
  if (why) problems.push(`${e.file}: ${why} must never be public (add it to ${IGNORE_FILE} or untrack it)`);
  if (e.mode === '120000') continue; // symlink: its target path is not content
  const buf = blobs.get(e.sha);
  if (isBinary(buf)) continue;
  let text = buf.toString('utf8');
  if (e.file.endsWith('.md')) {
    try {
      const r = stripPrivateBlocks(text, e.file);
      if (r.changed) {
        text = r.text;
        e.sha = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: ROOT, input: text, encoding: 'utf8' }).trim();
        stripped.push(e.file);
      }
    } catch (err) {
      problems.push(err.message);
    }
  }
  // 3-4. Audits on the exact content that would be published.
  problems.push(...auditText(e.file, text));
  problems.push(...findLegacyTraces(e.file, text));
}

console.log(`Files: ${kept.length} published, ${excluded.length} excluded by ${IGNORE_FILE}${stripped.length ? `, private blocks removed from ${stripped.join(', ')}` : ''}`);
if (excluded.length) console.log('  excluded: ' + excluded.map((e) => e.file).join(', '));
if (problems.length) {
  console.error(`\n✖ Audit failed (${problems.length}). Nothing was committed or pushed.\n`);
  for (const p of problems) console.error('  ' + p);
  console.error(`\nFix the source (or exclude the path in ${IGNORE_FILE}), commit, run again. A reviewed false positive: put "public-audit: allow" on that line.`);
  process.exit(1);
}
console.log('Audit: no secrets, no old turret ids / names.\n');

// 5a. Tree + commit objects through a temporary index (nothing visible changes yet).
const tmpIndex = path.join(git(['rev-parse', '--absolute-git-dir']), 'public-release.index');
rmSync(tmpIndex, { force: true });
let tree;
try {
  const env = { ...process.env, GIT_INDEX_FILE: tmpIndex };
  const info = kept.map((e) => `${e.mode} ${e.sha}\t${e.file}`).join('\0') + '\0';
  execFileSync('git', ['update-index', '--add', '-z', '--index-info'], { cwd: ROOT, env, input: info });
  tree = git(['write-tree'], { env });
} finally {
  rmSync(tmpIndex, { force: true });
}
if (parent && git(['rev-parse', `${parent}^{tree}`]) === tree) {
  console.log('Nothing changed since the last public release. Done.');
  process.exit(0);
}
const commit = git(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', subject]);

// 5b. Review.
function showSummary() {
  if (parent) {
    console.log(`Changes since ${git(['log', '-1', '--format=%s', parent])}:\n`);
    console.log(git(['-c', 'core.quotepath=off', 'diff', '--stat=120', '--find-renames', parent, commit]));
  } else {
    const top = new Map();
    for (const e of kept) {
      const k = e.file.includes('/') ? e.file.slice(0, e.file.indexOf('/') + 1) : e.file;
      top.set(k, (top.get(k) ?? 0) + 1);
    }
    console.log('First snapshot contents:');
    for (const [k, n] of top) console.log(`  ${k.padEnd(28)} ${n} file${n === 1 ? '' : 's'}`);
  }
}
showSummary();

if (opts.dryRun) {
  console.log(`\nDry run: commit ${commit.slice(0, 8)} was built but not recorded; nothing pushed.`);
  process.exit(0);
}

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
let answer = '';
for (;;) {
  answer = (await rl.question(`\nPush "${subject}" to ${REMOTE}/${REMOTE_BRANCH}? [так / y = push, d = full diff, anything else = cancel] `)).trim().toLowerCase();
  if (answer !== 'd') break;
  if (parent) spawnSync('git', ['-c', 'core.quotepath=off', '--no-pager', 'diff', '--find-renames', parent, commit], { cwd: ROOT, stdio: 'inherit' });
  else console.log(kept.map((e) => '  ' + e.file).join('\n'));
}
rl.close();
if (answer !== 'так' && answer !== 'y' && answer !== 'yes') {
  console.log('Cancelled: nothing pushed, the public branch is unchanged.');
  process.exit(0);
}

// 5c. Push first; only a successful push moves the local branch and tags the source.
const push = spawnSync('git', ['push', REMOTE, `${commit}:refs/heads/${REMOTE_BRANCH}`], { cwd: ROOT, stdio: 'inherit' });
if (push.status !== 0) fail('push failed: the local public branch is unchanged, fix the problem and run again.');
git(['update-ref', '-m', `publish:public ${subject}`, BRANCH, commit, parent ?? '0'.repeat(40)]);
git(['tag', '-a', `release/v${version}`, source, '-m', `Public release ${subject}`]);
console.log(`\n✔ Published ${subject}: public @ ${commit.slice(0, 8)}, source tagged release/v${version} (private tag, not pushed).`);
