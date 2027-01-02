import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SuggestionPhone } from '../src/suggestion-phone';
import { PhoneRegistration } from '../src/phone-registration';

for (const Service of [SuggestionPhone, PhoneRegistration]) {
  test(`${Service.name}: five sends per number per five minutes; only latest code remains valid`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'irk-sms-window-'));
    let now = 1_800_000_000_000, code = '', count = 0;
    const service = new Service(dir, 's'.repeat(48), async (_phone, value) => { code = value; count++; }, () => now);
    try {
      const first = await service.request('79991234567', '192.0.2.1');
      const firstCode = code;
      let last = first;
      for (let i = 1; i < 5; i++) last = await service.request('79991234567', '192.0.2.1');
      await assert.rejects(service.request('79991234567', '192.0.2.2'), /limit/);
      assert.equal(count, 5);
      assert.ok(!service.verify(first, firstCode));
      assert.ok(service.verify(last, code));
      now += 5 * 60_000 - 1;
      await assert.rejects(service.request('79991234567', '192.0.2.1'), /limit/);
      now++;
      await service.request('79991234567', '192.0.2.1');
      assert.equal(count, 6);
    } finally { service.close(); rmSync(dir, { recursive: true, force: true }); }
  });
}

test('concurrent requests across instances cannot exceed the phone quota', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'irk-sms-concurrent-'));
  let sent = 0;
  const sender = async () => { sent++; };
  const a = new SuggestionPhone(dir, 's'.repeat(48), sender);
  const b = new SuggestionPhone(dir, 's'.repeat(48), sender);
  try {
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => (i % 2 ? a : b).request('79991234567', '192.0.2.1')));
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 5);
    assert.equal(sent, 5);
  } finally { a.close(); b.close(); rmSync(dir, { recursive: true, force: true }); }
});
