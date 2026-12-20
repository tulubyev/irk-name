import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SuggestionPhone } from '../src/suggestion-phone';

test('phone proof is bound to the number, expires and can be consumed only once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'irk-suggestion-phone-'));
  let time = 1_800_000_000_000, code = '';
  const service = new SuggestionPhone(dir, 's'.repeat(48), async (_phone, value) => { code = value; }, () => time);
  try {
    await assert.rejects(service.request('123', '192.0.2.1'), /invalid/);
    const id = await service.request('+7 999 123-45-67', '192.0.2.1');
    assert.equal(service.peek(id, '79991234567'), null);
    assert.equal(service.verify(id, code), true);
    assert.equal(service.verify(id, code), false);
    assert.equal(service.peek(id, '79991234568'), null);
    assert.equal(service.consume(id, '8 999 123-45-67'), '79991234567');
    assert.equal(service.consume(id, '79991234567'), null);
    await assert.rejects(service.request('79991234567', '192.0.2.1'), /limit/);
    time += 61_000;
    const second = await service.request('79991234567', '192.0.2.1');
    assert.equal(service.verify(second, code), true);
    time += 30 * 60_000;
    assert.equal(service.consume(second, '79991234567'), null);
    const third = await service.request('79991234567', '192.0.2.1');
    time += 5 * 60_000;
    assert.equal(service.verify(third, code), false);
    await assert.rejects(service.request('79991234567', '192.0.2.1'), /limit/);
  } finally { service.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('five incorrect codes block verification; delivery errors still count against quota', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'irk-suggestion-limits-'));
  let code = '';
  const service = new SuggestionPhone(dir, 's'.repeat(48), async (_phone, value) => { code = value; });
  try {
    const id = await service.request('79991234567', '192.0.2.1');
    const wrong = code === '123456' ? '123457' : '123456';
    for (let i = 0; i < 5; i++) assert.equal(service.verify(id, wrong), false);
    assert.equal(service.verify(id, code), false);
  } finally { service.close(); rmSync(dir, { recursive: true, force: true }); }
  const failDir = mkdtempSync(join(tmpdir(), 'irk-suggestion-fail-'));
  const failing = new SuggestionPhone(failDir, 's'.repeat(48), async () => { throw new Error('failed'); });
  try {
    await assert.rejects(failing.request('79991234567', '192.0.2.1'), /unavailable/);
    await assert.rejects(failing.request('79991234567', '192.0.2.1'), /limit/);
  } finally { failing.close(); rmSync(failDir, { recursive: true, force: true }); }
});
