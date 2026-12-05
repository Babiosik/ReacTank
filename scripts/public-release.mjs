/**
 * Pure helpers of the public-release script (`publish-public.mjs`): `.publicignore`
 * matching, private Markdown blocks, the secret audit. No git, no I/O: tested by
 * `public-release.test.mjs` (`node --test scripts/`).
 */

// ------------------------------------------------------------- .publicignore

/**
 * Compiles `.publicignore` (gitignore syntax: `#` comments, `!` negation, trailing `/` = directory,
 * a `/` inside = anchored to the repo root, `*`, `?`, `**`). Returns `path -> excluded?` for
 * repo-relative file paths with `/`; the last matching rule wins.
 */
export function compileIgnore(text) {
  const rules = [];
  for (const raw of text.split(/\r?\n/)) {
    let p = raw.trim();
    if (!p || p.startsWith('#')) continue;
    const negate = p.startsWith('!');
    if (negate) p = p.slice(1);
    const dirOnly = p.endsWith('/');
    if (dirOnly) p = p.replace(/\/+$/, '');
    const anchored = p.includes('/');
    p = p.replace(/^\//, '');
    const body = globToRegex(p);
    const prefix = anchored ? '^' : '^(?:.*/)?';
    const suffix = dirOnly ? '/.*$' : '(?:/.*)?$';
    rules.push({ negate, re: new RegExp(prefix + body + suffix) });
  }
  return (path) => {
    let excluded = false;
    for (const r of rules) if (r.re.test(path)) excluded = !r.negate;
    return excluded;
  };
}

function globToRegex(glob) {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') {
        out += '(?:.*/)?';
        i += 2;
      } else {
        out += '.*';
        i += 1;
      }
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return out;
}

// --------------------------------------------------------- private Markdown

export const PRIVATE_START = '<!-- private:start -->';
export const PRIVATE_END = '<!-- private:end -->';

/**
 * Drops `<!-- private:start -->` ... `<!-- private:end -->` blocks (marker lines included) from a
 * Markdown text. Throws on unbalanced / nested markers. `changed` = something was removed.
 */
export function stripPrivateBlocks(text, path = 'file') {
  const lines = text.split('\n');
  const out = [];
  let open = -1;
  lines.forEach((line, i) => {
    const t = line.trim();
    if (t === PRIVATE_START) {
      if (open >= 0) throw new Error(`${path}:${i + 1}: nested ${PRIVATE_START} (opened at line ${open + 1})`);
      open = i;
    } else if (t === PRIVATE_END) {
      if (open < 0) throw new Error(`${path}:${i + 1}: ${PRIVATE_END} without ${PRIVATE_START}`);
      open = -1;
    } else if (open < 0) out.push(line);
  });
  if (open >= 0) throw new Error(`${path}:${open + 1}: ${PRIVATE_START} is never closed`);
  // Collapse the blank lines a removed block leaves behind.
  const result = out.join('\n').replace(/\n{3,}/g, '\n\n');
  return { text: result, changed: out.length !== lines.length };
}

// -------------------------------------------------------------- secret audit

/** A line containing this marker is skipped by the content audit (for a reviewed false positive). */
export const AUDIT_ALLOW = 'public-audit: allow';

const FORBIDDEN_NAMES = [
  [/^\.env(\..+)?$/, 'env file'],
  [/\.(db|sqlite|sqlite3|db-journal|db-wal|db-shm)$/i, 'database file'],
  [/\.(pem|key|p12|pfx|jks|keystore)$/i, 'key / certificate file'],
  [/^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/, 'SSH key'],
  [/^(credentials|service-account)[\w-]*\.json$/i, 'credentials file'],
];
const ALLOWED_ENV_NAMES = new Set(['.env.example', '.env.sample', '.env.template']);

/** Why a file must never be public, judging by its path alone (or null). */
export function forbiddenPath(path) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (ALLOWED_ENV_NAMES.has(name)) return null;
  for (const [re, what] of FORBIDDEN_NAMES) if (re.test(name)) return what;
  return null;
}

/** Tokens with a recognisable shape: always a finding, in any file (tests included). */
const TOKEN_PATTERNS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
  [/\bgh[pousr]_[A-Za-z0-9]{36,}/, 'GitHub token'],
  [/\bgithub_pat_[A-Za-z0-9_]{40,}/, 'GitHub token'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'AWS access key'],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{24,}/, 'API secret key'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, 'Slack token'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, 'Google API key'],
  [/_authToken\s*=\s*\S+/, 'npm auth token'],
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"`]+:[^\s/@'"`]+@/i, 'credentials in a URL'],
];

/** `NAME=value` lines (.env style) with a secret-ish name. */
const ENV_LINE = /^\s*(?:export\s+)?([A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY)[A-Z0-9_]*)\s*=\s*(.*)$/;
const PLACEHOLDER = /change[-_]?me|example|placeholder|your[-_ ]|xxx|<[^>]*>|\$\{|\.\.\./i;

/** `password: 'value'` / `token = "value"` in code; only judged outside tests. */
const CODE_ASSIGN = /\b(?:password|passwd|pwd|secret|token|api[_-]?key|auth[_-]?secret)\w*['"]?\s*[:=]\s*['"`]([^'"`\s]{8,})['"`]/gi;
const TEST_PATH = /(^|\/)(test|tests|e2e|__tests__|fixtures?)\/|\.(test|spec)\.[cm]?[jt]sx?$/;

/** Looks like a real random secret rather than a word, key name or placeholder. */
export function looksSecret(value) {
  if (PLACEHOLDER.test(value)) return false;
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((re) => re.test(value)).length;
  if (classes >= 3 && value.length >= 12) return true;
  return value.length >= 24 && /[0-9]/.test(value) && /^[A-Za-z0-9+/=_-]+$/.test(value);
}

/** Audit findings (`path:line: what`) for one text file. */
export function auditText(path, text) {
  const findings = [];
  const isTest = TEST_PATH.test(path);
  text.split('\n').forEach((line, i) => {
    if (line.includes(AUDIT_ALLOW)) return;
    const at = `${path}:${i + 1}`;
    for (const [re, what] of TOKEN_PATTERNS) if (re.test(line)) findings.push(`${at}: ${what}`);
    const env = ENV_LINE.exec(line);
    if (env) {
      const value = env[2].trim().replace(/^['"]|['"]$/g, '');
      if (value && !PLACEHOLDER.test(value)) findings.push(`${at}: ${env[1]} has a value (use an empty value or a placeholder)`);
    }
    if (!isTest) {
      for (const m of line.matchAll(CODE_ASSIGN)) if (looksSecret(m[1])) findings.push(`${at}: hard-coded secret-like value`);
    }
  });
  return findings;
}

/** A blob is treated as binary (skipped by content checks) if it has a NUL byte near the start. */
export function isBinary(buf) {
  return buf.subarray(0, 8000).includes(0);
}
