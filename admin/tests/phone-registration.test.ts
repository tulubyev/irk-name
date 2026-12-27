import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PhoneRegistration } from '../src/phone-registration';

test('phone registration issues one-time codes, persists users and limits attempts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'irk-phone-'));
  let time = 1_800_000_000_000, sent = '';
  const secret = 'a'.repeat(48);
  const service = new PhoneRegistration(dir, secret, async (_phone, code) => { sent = code; }, () => time);
  try {
    const challenge = await service.request('+7 999 123-45-67', '192.0.2.1');
    assert.match(sent, /^\d{6}$/);
    await assert.rejects(service.request('79991234567', '192.0.2.1'), /limit/);
    assert.equal(service.verify(challenge, sent === '123456' ? '123457' : '123456'), null);
    const token = service.verify(challenge, sent);
    assert.ok(token);
    assert.equal(service.user(token)?.phone, '79991234567');
    assert.equal(service.verify(challenge, sent), null);
    const other = new PhoneRegistration(dir, secret, async () => {}, () => time);
    try { assert.equal(other.user(token)?.phone, '79991234567'); } finally { other.close(); }
    service.logout(token); assert.equal(service.user(token), null);
    time += 61_000;
    const second = await service.request('79991234567', '192.0.2.1');
    for (let i = 0; i < 5; i++) assert.equal(service.verify(second, sent === '000000' ? '000001' : '000000'), null);
    assert.equal(service.verify(second, sent), null);
    time += 61_000;
    const third = await service.request('79991234567', '192.0.2.1');
    time += 5 * 60_000;
    assert.equal(service.verify(third, sent), null);
    await assert.rejects(service.request('79991234567', '192.0.2.1'), /limit/);
  } finally { service.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('delivery failure invalidates the challenge and still consumes quota', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'irk-phone-fail-'));
  const service = new PhoneRegistration(dir, 'b'.repeat(48), async () => { throw new Error('provider failed'); });
  try {
    await assert.rejects(service.request('79991234567', '192.0.2.2'), /unavailable/);
    await assert.rejects(service.request('79991234567', '192.0.2.2'), /limit/);
  } finally { service.close(); rmSync(dir, { recursive: true, force: true }); }
});
