import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const source = fileURLToPath(new URL('../deploy.sh', import.meta.url));
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'irk-deploy-test-'));
  const repo = join(root, 'repo'), bin = join(root, 'bin'), log = join(root, 'docker.log');
  mkdirSync(repo); mkdirSync(bin);
  copyFileSync(source, join(repo, 'deploy.sh'));
  mkdirSync(join(repo, 'admin', 'src'), { recursive: true });
  writeFileSync(join(repo, 'admin', 'src', 'two-factor.ts'), '// test fixture\n');
  writeFileSync(join(repo, 'tracked.txt'), 'original\n');
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: repo, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr); return r.stdout.trim();
  };
  git('init', '-q'); git('config', 'user.name', 'test'); git('config', 'user.email', 'test@example.invalid');
  git('add', 'deploy.sh', 'tracked.txt', 'admin/src/two-factor.ts'); git('commit', '-qm', 'fixture');
  const sha = git('rev-parse', 'HEAD');
  writeFileSync(join(bin, 'docker'), `#!/bin/sh
echo "$*" >> "$DEPLOY_TEST_LOG"
case "$*" in
  *"config --format json"*) printf '%s' "$DEPLOY_TEST_CONFIG";;
  *"build web admin"*) [ "$DEPLOY_TEST_BUILD_FAIL" != 1 ];;
esac
`, { mode: 0o755 });
  const good = { services: { admin: { environment: {
    ADMIN_2FA_REQUIRED: 'true', ADMIN_TOTP_SECRET: 'fake-totp-secret',
    ADMIN_RECOVERY_HASHES: 'fake-recovery-hash', ADMIN_SESSION_SECRET: 'x'.repeat(40),
    ADMIN_PASSWORD_HASH: 'fake-hash', GITHUB_TOKEN: 'test-secret-do-not-print',
  } } } };
  const run = (args, config = good, extra = {}) => spawnSync('bash', ['deploy.sh', ...args], {
    cwd: repo, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, DEPLOY_TEST_LOG: log, DEPLOY_TEST_CONFIG: JSON.stringify(config), ...extra },
  });
  const calls = () => { try { return readFileSync(log, 'utf8').trim().split('\n'); } catch { return []; } };
  return { root, repo, sha, good, run, calls };
}

test('deploys only intended services after SHA and 2FA checks', () => {
  const f = fixture();
  try {
    const r = f.run([f.sha]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(f.calls(), [
      'compose --profile admin config --format json',
      'compose --profile admin build web admin traffic',
      'compose --profile admin up -d --no-deps --no-build traffic web forms admin',
      'compose --profile admin ps web forms admin traffic',
    ]);
    assert.ok(!r.stdout.includes('test-secret-do-not-print'));
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('rejects missing/wrong SHA, dirty files and disabled 2FA before deployment', () => {
  const f = fixture();
  try {
    assert.notEqual(f.run([]).status, 0);
    assert.notEqual(f.run(['0'.repeat(40)]).status, 0);
    assert.deepEqual(f.calls(), []);
    writeFileSync(join(f.repo, 'tracked.txt'), 'changed\n');
    assert.notEqual(f.run([f.sha]).status, 0);
    assert.deepEqual(f.calls(), []);
    writeFileSync(join(f.repo, 'tracked.txt'), 'original\n');
    const disabled = structuredClone(f.good);
    disabled.services.admin.environment.ADMIN_2FA_REQUIRED = 'false';
    const result = f.run([f.sha], disabled);
    assert.notEqual(result.status, 0);
    assert.deepEqual(f.calls(), ['compose --profile admin config --format json']);
    assert.ok(!result.stderr.includes('test-secret-do-not-print'));
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('a failed build does not recreate containers', () => {
  const f = fixture();
  try {
    const r = f.run([f.sha], f.good, { DEPLOY_TEST_BUILD_FAIL: '1' });
    assert.notEqual(r.status, 0);
    assert.deepEqual(f.calls(), ['compose --profile admin config --format json', 'compose --profile admin build web admin traffic']);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

test('rejects a clean commit without the 2FA implementation', () => {
  const f = fixture();
  try {
    rmSync(join(f.repo, 'admin', 'src', 'two-factor.ts'));
    const commit = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', 'commit', '-qam', 'remove 2fa'], { cwd: f.repo, encoding: 'utf8' });
    assert.equal(commit.status, 0, commit.stderr);
    const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: f.repo, encoding: 'utf8' });
    assert.equal(head.status, 0, head.stderr);
    const result = f.run([head.stdout.trim()]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /нет реализации 2FA/);
    assert.deepEqual(f.calls(), []);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
