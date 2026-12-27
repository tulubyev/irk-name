import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = await mkdtemp(join(tmpdir(), 'irk-billing-admin-'));
process.env.ADMIN_PASSWORD_HASH = 'test';
process.env.ADMIN_SESSION_SECRET = 'x'.repeat(64);
process.env.ADMIN_STORE = 'fs';
process.env.ADMIN_FS_ROOT = dir;
process.env.BILLING_DATA_DIR = join(dir, 'billing');
process.env.REGISTRATION_DATA_DIR = join(dir, 'registration');
const { app } = await import('../src/app');
const { createSession } = await import('../src/auth');
const { config } = await import('../src/config');
const { billingDb } = await import('../src/billing-db');
const { testPaymentsPage } = await import('../src/views');
after(async () => { billingDb().close(); await rm(dir, { recursive: true, force: true }); });

test('billing and test payment routes require authentication and 2FA', async () => {
  assert.equal((await app.request('https://irk.name/admin/billing')).status, 302);
  assert.equal((await app.request('https://irk.name/admin/billing/customers/1/payments')).status, 302);
  const cookie = `irkadmin=${createSession()}`;
  assert.equal((await app.request('https://irk.name/admin/billing', { headers: { cookie } })).status, 403);
  assert.equal((await app.request('https://irk.name/admin/billing/customers/1/payments/create', { method: 'POST', headers: { origin: 'https://other.invalid', cookie }, body: new URLSearchParams({}) })).status, 403);
});

test('admin can create and edit a customer without implying payment', async () => {
  const before = config.twoFactor.required;
  config.twoFactor.required = true;
  try {
    const cookie = `irkadmin=${createSession()}`;
    const post = (values: Record<string, string>) => app.request('https://irk.name/admin/billing/customers/save', { method: 'POST', headers: { origin: 'https://irk.name', cookie }, body: new URLSearchParams(values) });
    const values = { name: 'Ирина', phone: '79991234567', personSlug: '', note: '', periodStart: '', periodEnd: '' };
    assert.equal((await post(values)).status, 303);
    const saved = billingDb().list()[0]; assert.equal(saved.name, 'Ирина');
    assert.equal((await post({ ...values, id: String(saved.id), name: 'Анна' })).status, 303);
    assert.equal(billingDb().get(saved.id)?.name, 'Анна');
    assert.equal(billingDb().payments(saved.id).length, 0);
  } finally { config.twoFactor.required = before; }
});

test('authenticated test payment can be created and checked without activating a period', async () => {
  const before = config.twoFactor.required, originalFetch = globalThis.fetch;
  process.env.YOOKASSA_TEST_ENABLED = 'true';
  process.env.YOOKASSA_TEST_SHOP_ID = '12345';
  process.env.YOOKASSA_TEST_SECRET_KEY = 'test_example_secret';
  config.twoFactor.required = true;
  let captured: Record<string, unknown> | undefined;
  let status = 'pending';
  globalThis.fetch = async (input, init) => {
    assert.match(String(input), /^https:\/\/api\.yookassa\.ru\/v3\/payments/);
    if (init?.method === 'POST') captured = JSON.parse(String(init.body)) as Record<string, unknown>;
    assert.ok(captured);
    return Response.json({ id: 'test-payment-1', test: true, status, paid: status === 'succeeded', amount: { value: '5000.00', currency: 'RUB' }, metadata: captured.metadata, confirmation: { confirmation_url: 'https://yoomoney.ru/checkout/test' } });
  };
  try {
    const id = billingDb().save({ name: 'Тестовый клиент', phone: '', personSlug: '', note: '', periodStart: '', periodEnd: '' });
    const cookie = `irkadmin=${createSession()}`;
    const headers = { origin: 'https://irk.name', cookie };
    const requestId = 'c01379d3-1234-4a56-8b78-123456789012';
    const created = await app.request(`https://irk.name/admin/billing/customers/${id}/payments/create`, { method: 'POST', headers, body: new URLSearchParams({ purpose: 'first', requestId }) });
    assert.equal(created.status, 303);
    assert.match(created.headers.get('location') ?? '', /payment=ready/);
    const attempt = billingDb().payments(id)[0]; assert.equal(attempt.status, 'pending');
    status = 'succeeded';
    const refreshed = await app.request(`https://irk.name/admin/billing/customers/${id}/payments/${attempt.id}/refresh`, { method: 'POST', headers, body: new URLSearchParams() });
    assert.equal(refreshed.status, 303);
    assert.equal(billingDb().payment(attempt.id)?.status, 'succeeded');
    assert.equal(billingDb().get(id)?.period_start, '');
  } finally {
    config.twoFactor.required = before; globalThis.fetch = originalFetch;
    delete process.env.YOOKASSA_TEST_ENABLED; delete process.env.YOOKASSA_TEST_SHOP_ID; delete process.env.YOOKASSA_TEST_SECRET_KEY;
  }
});

test('test payment page escapes customer and never exposes secrets', async () => {
  const html = String(await testPaymentsPage({ id: 1, name: '<script>', phone: '', person_slug: '', note: '', period_start: '', period_end: '' }, [], false, 'a', 'b'));
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /тестовый магазин/i);
  assert.match(html, /не активируют размещение/i);
});
