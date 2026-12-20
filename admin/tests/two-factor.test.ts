import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TwoFactor, generateTotp, recoveryHash, validateTwoFactorOptions, configureTwoFactor } from '../src/two-factor';
const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const recovery = '01234567-89abcdef-01234567-89abcdef';
const time = 1700000000000;
const hashes = [recoveryHash(recovery)];
async function fixture(fn: (f: TwoFactor, path: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'irk-2fa-'));
  try { const path = join(dir, 'state.json'); await fn(new TwoFactor({ secret, recoveryHashes: hashes, stateFile: path }), path); }
  finally { await rm(dir, { recursive: true, force: true }); }
}
test('TOTP matches SHA1 vectors from RFC 6238', () => {
  for (const [seconds, expected] of [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']] as const) assert.equal(generateTotp(secret, seconds * 1000, 8), expected);
});
test('OTP accepts one step of clock skew and rejects replay across restart', async () => {
  await fixture(async (f, path) => {
    assert.equal(await f.verifyAndConsume(generateTotp(secret, time - 30000), time), true);
    assert.equal(await f.verifyAndConsume(generateTotp(secret, time), time), true);
    assert.equal(await f.verifyAndConsume(generateTotp(secret, time), time), false);
    const restarted = new TwoFactor({ secret, recoveryHashes: hashes, stateFile: path });
    assert.equal(await restarted.verifyAndConsume(generateTotp(secret, time), time), false);
    assert.equal(await restarted.verifyAndConsume(generateTotp(secret, time + 30000), time), true);
    assert.equal(await restarted.verifyAndConsume(generateTotp(secret, time), time), false);
    const body = await readFile(path, 'utf8');
    assert.ok(!body.includes(secret) && !body.includes(recovery));
  });
});
test('wrong, malformed and expired OTPs fail', async () => {
  await fixture(async f => {
    for (const input of ['', '123', '1234567', 'not-an-otp', generateTotp(secret, time - 90000)]) assert.equal(await f.verifyAndConsume(input, time), false);
  });
});
test('recovery codes are single use, also across concurrent instances and restart', async () => {
  await fixture(async (f, path) => {
    const second = new TwoFactor({ secret, recoveryHashes: hashes, stateFile: path });
    const outcomes = await Promise.all([f.verifyAndConsume(recovery, time), second.verifyAndConsume(recovery, time)]);
    assert.deepEqual(outcomes.sort(), [false, true]);
    assert.equal(await new TwoFactor({ secret, recoveryHashes: hashes, stateFile: path }).verifyAndConsume(recovery.toUpperCase(), time), false);
  });
});
test('used recovery codes stay used after secret rotation', async () => {
  await fixture(async (f, path) => {
    assert.equal(await f.verifyAndConsume(recovery, time), true);
    assert.equal(await new TwoFactor({ secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', recoveryHashes: hashes, stateFile: path }).verifyAndConsume(recovery, time), false);
  });
});
test('corrupt state fails closed', async () => {
  await fixture(async (f, path) => {
    await writeFile(path, '{bad-json');
    await assert.rejects(() => f.verifyAndConsume(recovery, time));
    await writeFile(path, JSON.stringify({ version: 1, lastStep: -1, usedRecovery: 'bad' }));
    await assert.rejects(() => f.verifyAndConsume(recovery, time));
  });
});
test('enabled 2FA requires a valid secret and unique recovery hashes', () => {
  assert.throws(() => validateTwoFactorOptions({ secret: '', recoveryHashes: hashes }));
  assert.throws(() => validateTwoFactorOptions({ secret: 'NOT-A-REAL-SECRET', recoveryHashes: hashes }));
  assert.throws(() => validateTwoFactorOptions({ secret, recoveryHashes: [] }));
  assert.throws(() => validateTwoFactorOptions({ secret, recoveryHashes: ['plaintext'] }));
  assert.throws(() => validateTwoFactorOptions({ secret, recoveryHashes: [hashes[0], hashes[0]] }));
});


test('configuration rejects an invalid enable flag and missing required settings', () => {
  assert.equal(configureTwoFactor({}, '/tmp/test-auth').required, false);
  assert.throws(() => configureTwoFactor({ ADMIN_2FA_REQUIRED: 'typo' }, '/tmp/test-auth'));
  assert.throws(() => configureTwoFactor({ ADMIN_2FA_REQUIRED: 'true' }, '/tmp/test-auth'));
  const configured = configureTwoFactor({ ADMIN_2FA_REQUIRED: 'true', ADMIN_TOTP_SECRET: secret, ADMIN_RECOVERY_HASHES: hashes.join(',') }, '/tmp/test-auth');
  assert.equal(configured.required, true);
  assert.equal(configured.stateFile, '/tmp/test-auth/2fa-state.json');
});

test('queued verification uses current time rather than request arrival time', async () => {
  await fixture(async f => {
    const original = Date.now;
    try {
      Date.now = () => time;
      const pending = f.verifyAndConsume(generateTotp(secret, time));
      Date.now = () => time + 120000;
      assert.equal(await pending, false);
    } finally { Date.now = original; }
  });
});
