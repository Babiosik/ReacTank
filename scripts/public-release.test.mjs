// `node --test scripts/` — helpers of the public-release script.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditText, compileIgnore, forbiddenPath, looksSecret, stripPrivateBlocks } from './public-release.mjs';

test('.publicignore: directories, globs, anchoring, negation', () => {
  const ig = compileIgnore('# c\nideas/\n*.local.md\n/top.txt\ndocs/**/draft-*.md\n.github/workflows/deploy*.yml\nsecret*\n!secret-ok.md\n');
  for (const p of ['ideas/a.md', 'apps/ideas/x/y.ts', 'a.local.md', 'docs/x.local.md', 'top.txt', 'docs/draft-1.md', 'docs/a/b/draft-2.md', '.github/workflows/deploy-prod.yml', 'secret.txt'])
    assert.equal(ig(p), true, p);
  for (const p of ['ideas.md', 'my-ideas/a.md', 'a/top.txt', 'local.md', 'docs/final.md', '.github/workflows/ci.yml', 'secret-ok.md', 'README.md'])
    assert.equal(ig(p), false, p);
  assert.equal(compileIgnore('')('anything'), false);
});

test('private Markdown blocks are removed, unbalanced markers throw', () => {
  const md = '# T\n\nPublic.\n\n<!-- private:start -->\n## Dev\nsecret plan\n<!-- private:end -->\n\nMore.\n';
  const r = stripPrivateBlocks(md);
  assert.equal(r.changed, true);
  assert.equal(r.text, '# T\n\nPublic.\n\nMore.\n');
  assert.deepEqual(stripPrivateBlocks('plain\n'), { text: 'plain\n', changed: false });
  assert.throws(() => stripPrivateBlocks('<!-- private:start -->\nx\n', 'R.md'), /R\.md:1: .* never closed/);
  assert.throws(() => stripPrivateBlocks('x\n<!-- private:end -->\n'), /without/);
  assert.throws(() => stripPrivateBlocks('<!-- private:start -->\n<!-- private:start -->\n'), /nested/);
});

test('forbidden files by name', () => {
  for (const p of ['.env', 'apps/admin/.env.local', '.env.production', 'apps/admin/data/admin.db', 'x.sqlite', 'a.db-wal', 'certs/server.key', 'k.pem', 'id_rsa', 'service-account-prod.json'])
    assert.ok(forbiddenPath(p), p);
  for (const p of ['.env.example', 'apps/x/.env.sample', 'README.md', 'src/db/schema.ts', 'keys.ts', 'environment.ts']) assert.equal(forbiddenPath(p), null, p);
});

test('secret audit: tokens anywhere, env values, code literals outside tests', () => {
  const at = (path, text) => auditText(path, text).map((f) => f.slice(f.indexOf(': ') + 2));
  assert.deepEqual(at('a.ts', 'const k = "ghp_' + 'a'.repeat(36) + '";'), ['GitHub token']);
  // Fixtures are split so this file itself passes the audit.
  assert.deepEqual(at('test/a.test.ts', '-----BEGIN RSA ' + 'PRIVATE KEY-----'), ['private key']);
  assert.deepEqual(at('a.md', 'DATABASE_URL=libsql://user:' + 'hunter2pass@db.example'), ['credentials in a URL']);
  assert.deepEqual(at('.env.example', 'ADMIN_TOKEN=change-me-to-a-long-random-string\nAUTH_SECRET=\nADMIN_PASSWORD=change-me\nPORT=2567'), []);
  assert.deepEqual(at('.env.example', 'AUTH_SECRET=9f8e7d6c5b4a'), ['AUTH_SECRET has a value (use an empty value or a placeholder)']);
  assert.deepEqual(at('src/a.ts', "const c = { password: 'Tr0ub4dor&3xyz' };"), ['hard-coded secret-like value']);
  assert.deepEqual(at('src/a.ts', "const c = { password: 'Tr0ub4dor&3xyz' }; // public-audit: allow"), []);
  assert.deepEqual(at('e2e/fixture.ts', "password: 'e2e-Admin-pass-123'"), []);
  assert.deepEqual(at('src/storage.ts', "token: 'tanks.token',"), []);
  assert.equal(looksSecret('change-me-please-123'), false);
  assert.equal(looksSecret('aB3dE6gH9jK2mN5p'), true);
  assert.equal(looksSecret('a1b2c3d4e5f6a7b8c9d0e1f2a3b4'), true);
  assert.equal(looksSecret('localStorageKey'), false);
});
