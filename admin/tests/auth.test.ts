import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, scryptSync } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { generateTotp, recoveryHash } from '../src/two-factor';
const dir = await mkdtemp(join(tmpdir(), 'irk-auth-'));
after(() => rm(dir, { recursive: true, force: true }));
const password = 'integration-test-password';
const salt = Buffer.from('integration-salt');
process.env.ADMIN_PASSWORD_HASH = `scrypt:16384:8:1:${salt.toString('base64')}:${scryptSync(password, salt, 64).toString('base64')}`;
process.env.ADMIN_SESSION_SECRET = 'x'.repeat(64);
process.env.ADMIN_STORE = 'fs';
process.env.ADMIN_FS_ROOT = dir;
process.env.ADMIN_MEDIA_STORE = 'off';
process.env.ADMIN_2FA_REQUIRED = 'true';
process.env.ADMIN_TOTP_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
process.env.ADMIN_RECOVERY_HASHES = recoveryHash('01234567-89abcdef-01234567-89abcdef');
process.env.ADMIN_AUTH_DIR = join(dir, 'auth');
process.env.SUGGESTIONS_DIR = join(dir, 'suggestions');
const { app } = await import('../src/app');
const { createSession, verifySession } = await import('../src/auth');
const { config } = await import('../src/config');
const suggestions = await import('../src/suggestions');
const login = (values: Record<string, string>, ip = '127.0.0.1', origin = 'https://irk.name') => app.request('https://irk.name/admin/login', {
  method: 'POST', headers: { origin, 'x-forwarded-for': ip }, body: new URLSearchParams(values),
});
test('login form requires a second factor; anonymous admin access redirects', async () => {
  const response = await app.request('https://irk.name/admin/login');
  assert.match(await response.text(), /name="code"/);
  assert.equal((await app.request('https://irk.name/admin/new')).status, 302);
  const missing = await login({ password }, '127.0.0.2');
  assert.equal(missing.status, 401);
  assert.equal(missing.headers.get('set-cookie'), null);
});
test('correspondence endpoints require authentication and reject cross-origin requests', async () => {
  const url = 'https://irk.name/admin/predlozheniya/1797746921476-98d8c9b9/mail/send';
  const sameOrigin = await app.request(url, { method: 'POST', headers: { origin: 'https://irk.name' }, body: new URLSearchParams({ body: 'test' }) });
  assert.equal(sameOrigin.status, 302);
  const crossOrigin = await app.request(url, { method: 'POST', headers: { origin: 'https://example.org' }, body: new URLSearchParams({ body: 'test' }) });
  assert.equal(crossOrigin.status, 403);
});
test('a configured second factor is required for correspondence and disabled mail sends nothing', async () => {
  const id = await suggestions.save({ personName: 'Имя', years: '', activity: '', place: '', about: 'Описание', sources: 'Источник', photo: '', senderName: '', senderEmail: 'reader@example.org', consent: true, consentPolicy: 'test' });
  const url = `https://irk.name/admin/predlozheniya/${id}/mail/send`;
  const request = () => app.request(url, { method: 'POST', headers: { origin: 'https://irk.name', cookie: `irkadmin=${createSession()}` }, body: new URLSearchParams({ body: 'Текст', requestId: 'a'.repeat(32) }) });
  const disabled = await request();
  assert.equal(disabled.status, 303);
  assert.match(disabled.headers.get('location')!, /mail=disabled/);
  config.twoFactor.required = false;
  try { assert.equal((await request()).status, 403); } finally { config.twoFactor.required = true; }
});
test('password can be shown and hidden without weakening the login CSP or changing its value', async () => {
  const response = await app.request('https://irk.name/admin/login');
  const body = await response.text();
  assert.match(body, /id="password" name="password" type="password"/);
  assert.match(body, /class="password-field"[\s\S]*id="password"[\s\S]*id="show-password"[^>]*type="button"[^>]*hidden[\s\S]*<svg/);
  assert.doesNotMatch(body, />Показать пароль<\/button>/);
  assert.match(body, /name="code"/);
  assert.match(body, /Панель администратора/);
  assert.doesNotMatch(body, /админка irk\.name|irk\.name · админка/);
  const script = body.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script);
  const hash = createHash('sha256').update(script).digest('base64');
  const csp = response.headers.get('content-security-policy') ?? '';
  assert.ok(csp.includes(`script-src 'sha256-${hash}'`));
  assert.ok(!csp.match(/script-src[^;]*'unsafe-inline'/));

  const password = { type: 'password', value: 'sample-password' };
  let handler = () => {};
  const attrs: Record<string, string> = {};
  const toggle = {
    hidden: true,
    addEventListener: (_event: string, fn: () => void) => { handler = fn; },
    setAttribute: (key: string, value: string) => { attrs[key] = value; },
  };
  runInNewContext(script, { document: { getElementById: (id: string) => id === 'password' ? password : toggle } });
  assert.equal(toggle.hidden, false);
  handler(); assert.equal(password.type, 'text'); assert.equal(password.value, 'sample-password');
  assert.equal(attrs['aria-label'], 'Скрыть пароль'); assert.equal(attrs['title'], 'Скрыть пароль'); assert.equal(attrs['aria-pressed'], 'true');
  handler(); assert.equal(password.type, 'password'); assert.equal(password.value, 'sample-password');
  assert.equal(attrs['aria-label'], 'Показать пароль'); assert.equal(attrs['title'], 'Показать пароль'); assert.equal(attrs['aria-pressed'], 'false');
});
test('password and fresh OTP create a session, but OTP replay does not', async () => {
  const code = generateTotp(process.env.ADMIN_TOTP_SECRET!);
  const response = await login({ password, code }, '127.0.0.3');
  assert.equal(response.status, 302);
  const cookie = response.headers.get('set-cookie')!;
  assert.match(cookie, /HttpOnly/); assert.match(cookie, /Secure/); assert.match(cookie, /SameSite=Strict/);
  assert.equal((await app.request('https://irk.name/admin/new', { headers: { cookie: cookie.split(';')[0] } })).status, 200);
  assert.equal((await login({ password, code }, '127.0.0.4')).status, 401);
});
test('recovery requires password, is single use, and CSRF is rejected', async () => {
  const code = '01234567-89abcdef-01234567-89abcdef';
  assert.equal((await login({ password: 'wrong', code }, '127.0.0.5')).status, 401);
  assert.equal((await login({ password, code }, '127.0.0.5', 'https://other.invalid')).status, 403);
  assert.equal((await login({ password, code }, '127.0.0.5')).status, 302);
  assert.equal((await login({ password, code }, '127.0.0.6')).status, 401);
});
test('five failed attempts lock both authentication factors', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await login({ password, code: 'bad' }, '127.0.0.7')).status, 401);
  assert.equal((await login({ password, code: generateTotp(process.env.ADMIN_TOTP_SECRET!) }, '127.0.0.7')).status, 429);
});
test('rotating or disabling the second factor revokes sessions', () => {
  const token = createSession(); assert.equal(verifySession(token), true);
  config.twoFactor.secret += 'A'; assert.equal(verifySession(token), false); config.twoFactor.secret = process.env.ADMIN_TOTP_SECRET!;
  config.twoFactor.required = false; assert.equal(verifySession(token), false); config.twoFactor.required = true;
  assert.equal(verifySession(token + 'x'), false);
  assert.equal(verifySession(token + '.extra'), false);
});

test('concurrent attempts cannot bypass the per-IP login limit', async () => {
  const responses = await Promise.all(Array.from({ length: 8 }, () => login({ password, code: 'bad' }, '127.0.0.8')));
  assert.equal(responses.filter(r => r.status === 401).length, 5);
  assert.equal(responses.filter(r => r.status === 429).length, 3);
});
