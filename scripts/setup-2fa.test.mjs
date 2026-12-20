import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const script = fileURLToPath(new URL('../admin/setup-2fa.mjs', import.meta.url));
test('setup writes private, random credentials outside git and does not print them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'irk-enroll-'));
  try {
    const output = execFileSync(process.execPath, [script, '--out-dir', join(root, 'first')], { encoding: 'utf8' });
    const env = await readFile(join(root, 'first', 'admin-2fa.env'), 'utf8');
    const secret = env.match(/^ADMIN_TOTP_SECRET=(.+)$/m)[1];
    const recovery = await readFile(join(root, 'first', 'recovery-codes.txt'), 'utf8');
    assert.match(secret, /^[A-Z2-7]{32}$/);
    const codes = recovery.trim().split('\n');
    assert.equal(codes.length, 10); assert.equal(new Set(codes).size, 10);
    assert.ok(!output.includes(secret) && codes.every(code => !output.includes(code)));
    for (const name of ['admin-2fa.env', 'recovery-codes.txt', 'enroll.txt']) assert.equal((await stat(join(root, 'first', name))).mode & 0o777, 0o600);
    const second = execFileSync(process.execPath, [script, '--out-dir', join(root, 'second')]);
    assert.ok(second.length > 0);
    assert.notEqual(await readFile(join(root, 'second', 'admin-2fa.env'), 'utf8'), env);
    assert.notEqual(spawnSync(process.execPath, [script, '--out-dir', join(root, 'first')]).status, 0);
    assert.equal(await readFile(join(root, 'first', 'admin-2fa.env'), 'utf8'), env);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test('setup refuses to create secrets inside the repository', () => {
  assert.notEqual(spawnSync(process.execPath, [script, '--out-dir', fileURLToPath(new URL('../.test-2fa-secrets', import.meta.url))]).status, 0);
});
