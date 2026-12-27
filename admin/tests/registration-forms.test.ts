import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir = await mkdtemp(join(tmpdir(), 'irk-registration-'));
process.env.NODE_ENV = 'test';
process.env.FORMS_ORIGIN = 'https://irk.name';
process.env.REGISTRATION_DATA_DIR = join(dir, 'registration');
process.env.SUGGESTIONS_DIR = join(dir, 'suggestions');
process.env.PHONE_REGISTRATION_ENABLED = 'true';
process.env.PHONE_REGISTRATION_SECRET = 'test-secret-'.repeat(4);
process.env.SMS_RU_API_ID = 'mock-key';
const { app } = await import('../src/forms');
const { registeredPhones } = await import('../src/billing-db');
const { registration } = await import('../src/phone-registration');
after(async () => { registration()?.close(); await rm(dir, { recursive: true, force: true }); });
test('phone endpoints require consent and origin, then establish a secure session', async () => {
  const originalFetch = globalThis.fetch;
  let code = '';
  globalThis.fetch = async (_url, init) => {
    const form = new URLSearchParams(String(init?.body));
    code = form.get('msg')?.match(/\d{6}/)?.[0] ?? '';
    return Response.json({ status: 'OK', status_code: 100, sms: { '79991234567': { status: 'OK', status_code: 100 } } });
  };
  const post = (path: string, origin: string, fields: Record<string, string>, cookie = '') => app.request(`https://irk.name/api/suggest/registration/${path}`, {
    method: 'POST', headers: { origin, cookie }, body: new URLSearchParams(fields),
  });
  try {
    assert.equal((await post('send', 'https://bad.invalid', { phone: '79991234567', consent: 'yes' })).status, 403);
    assert.equal((await post('send', 'https://irk.name', { phone: '79991234567' })).status, 400);
    const sent = await post('send', 'https://irk.name', { phone: '79991234567', consent: 'yes' });
    assert.equal(sent.status, 200);
    const { challenge } = await sent.json() as { challenge: string };
    assert.equal((await post('verify', 'https://irk.name', { challenge, code: 'not-valid' })).status, 400);
    const verified = await post('verify', 'https://irk.name', { challenge, code });
    assert.equal(verified.status, 200);
    const cookie = verified.headers.get('set-cookie')!;
    assert.match(cookie, /HttpOnly/); assert.match(cookie, /Secure/); assert.match(cookie, /SameSite=Strict/);
    assert.equal((await post('verify', 'https://irk.name', { challenge, code })).status, 400);
    const session = cookie.split(';')[0];
    const me = await app.request('https://irk.name/api/suggest/registration/me', { headers: { cookie: session } });
    assert.equal((await me.json() as { phone: string }).phone, '79991234567');
    assert.equal(registeredPhones()[0]?.phone, '79991234567');
    assert.equal((await post('logout', 'https://irk.name', {}, session)).status, 200);
    const afterLogout = await app.request('https://irk.name/api/suggest/registration/me', { headers: { cookie: session } });
    assert.equal((await afterLogout.json() as { phone: string | null }).phone, null);
  } finally { globalThis.fetch = originalFetch; }
});
