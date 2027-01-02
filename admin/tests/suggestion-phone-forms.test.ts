import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('form accepts only a verified, matching and unused phone proof', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'irk-suggestion-form-'));
  process.env.NODE_ENV = 'test';
  process.env.SUGGESTIONS_DIR = join(dir, 'suggestions');
  process.env.SUGGEST_PHONE_DATA_DIR = join(dir, 'phone');
  process.env.SUGGEST_PHONE_ENABLED = 'true';
  process.env.SUGGEST_PHONE_SECRET = 's'.repeat(48);
  process.env.SMS_RU_API_ID = 'test-only';
  process.env.FORMS_ORIGIN = 'https://irk.name';
  let code = '';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const body = init?.body as URLSearchParams;
    code = body.get('msg')!.slice(0, 6);
    return Response.json({ status: 'OK', status_code: 100, sms: { '79991234567': { status: 'OK', status_code: 100 } } });
  };
  try {
    const { app } = await import('../src/forms');
    const { list } = await import('../src/suggestions');
    const post = (path: string, values: Record<string, string>, origin = 'https://irk.name') => app.request(path, {
      method: 'POST', headers: { origin }, body: new URLSearchParams(values),
    });
    assert.equal((await post('/api/suggest/phone/send', { phone: '79991234567', consent: 'yes' }, 'https://example.org')).status, 403);
    assert.equal((await post('/api/suggest/phone/send', { phone: '79991234567' })).status, 400);
    const sent = await post('/api/suggest/phone/send', { phone: '79991234567', consent: 'yes' });
    assert.equal(sent.status, 200);
    const first = (await sent.json() as { challenge: string }).challenge;
    let challenge = first;
    for (let i = 0; i < 4; i++) {
      const again = await post('/api/suggest/phone/send', { phone: '79991234567', consent: 'yes' });
      assert.equal(again.status, 200);
      challenge = (await again.json() as { challenge: string }).challenge;
    }
    assert.equal((await post('/api/suggest/phone/send', { phone: '79991234567', consent: 'yes' })).status, 429);
    assert.equal((await post('/api/suggest/phone/verify', { challenge: first, code })).status, 400);
    const form = { personName: 'Фамилия Имя Отчество', senderName: 'Отправитель', senderEmail: 'reader@example.org', consent: 'on', senderPhone: '79991234567', phoneChallenge: challenge };
    assert.match((await post('/api/suggest/', form)).headers.get('location')!, /oshibka=phone/);
    assert.equal((await post('/api/suggest/phone/verify', { challenge, code })).status, 200);
    assert.match((await post('/api/suggest/', { ...form, senderPhone: '79991234568' })).headers.get('location')!, /oshibka=phone/);
    assert.equal((await post('/api/suggest/', form)).headers.get('location'), '/predlozhit/spasibo/');
    assert.equal((await list())[0].senderPhone, '79991234567');
    assert.equal((await list())[0].senderPhoneVerified, true);
    assert.match((await post('/api/suggest/', form)).headers.get('location')!, /oshibka=phone/);
    assert.equal((await post('/api/suggest/', { ...form, senderPhone: '', phoneChallenge: '' })).headers.get('location'), '/predlozhit/spasibo/');
    assert.match((await post('/api/suggest/', { ...form, senderPhone: '', phoneChallenge: '', senderName: '' })).headers.get('location')!, /oshibka=data/);
    assert.match((await post('/api/suggest/', { ...form, senderPhone: '', phoneChallenge: '', senderEmail: '' })).headers.get('location')!, /oshibka=data/);
    assert.match((await post('/api/suggest/', { ...form, senderPhone: '', phoneChallenge: '', senderEmail: 'bad' })).headers.get('location')!, /oshibka=data/);
    assert.match((await post('/api/suggest/', { ...form, senderPhone: '', phoneChallenge: '', personName: '' })).headers.get('location')!, /oshibka=data/);
  } finally { globalThis.fetch = originalFetch; rmSync(dir, { recursive: true, force: true }); }
});
