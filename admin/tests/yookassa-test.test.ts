import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BillingDb } from '../src/billing-db';
import { createTestPayment, refreshTestPayment, isConfigured, type TestSettings } from '../src/yookassa-test';

const requestId = 'c01379d3-1234-4a56-8b78-123456789012';
const otherId = 'c01379d3-1234-4a56-8b78-123456789013';
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'irk-yoo-test-'));
  const db = new BillingDb(dir);
  const id = db.save({ name: 'Тест', phone: '', personSlug: '', note: '', periodStart: '', periodEnd: '' });
  return { db, id, close: () => { db.close(); rmSync(dir, { recursive: true, force: true }); } };
}
const settings = (fetcher: typeof fetch): TestSettings => ({ enabled: true, shopId: '12345', secret: 'test_secret', origin: 'https://irk.name', fetcher });
function payment(status = 'pending', value = '5000.00') {
  return { id: 'payment-123', test: true, status, paid: status === 'succeeded', amount: { value, currency: 'RUB' }, metadata: { customer_id: '1', request_id: requestId, purpose: 'first' }, confirmation: { confirmation_url: 'https://yoomoney.ru/checkout/payments/test' } };
}

test('disabled, malformed or non-test key never creates a payment', async () => {
  const f = fixture(); let calls = 0;
  try {
    assert.equal(isConfigured({ ...settings(fetch), origin: 'not-url' }), false);
    await assert.rejects(createTestPayment(f.db, f.id, 'first', requestId, { ...settings(fetch), enabled: false }), /test_unavailable/);
    assert.equal(f.db.payments(f.id).length, 0);
    const fake: typeof fetch = async () => { calls++; return Response.json({}); };
    await assert.rejects(createTestPayment(f.db, f.id, 'first', requestId, { ...settings(fake), secret: 'live_secret' }), /test_unavailable/);
    assert.equal(calls, 0);
    assert.equal(f.db.payments(f.id).length, 0);
  } finally { f.close(); }
});

test('test payment uses fixed tariff and idempotency, and cannot be duplicated by another form', async () => {
  const f = fixture(); const keys: string[] = []; let posts = 0;
  const fake: typeof fetch = async (input, init) => {
    posts++; const headers = new Headers(init?.headers); keys.push(headers.get('Idempotence-Key') ?? '');
    const body = JSON.parse(String(init?.body)); assert.deepEqual(body.amount, { value: '5000.00', currency: 'RUB' });
    assert.equal(body.metadata.request_id, requestId); return Response.json(payment());
  };
  try {
    const a = await createTestPayment(f.db, f.id, 'first', requestId, settings(fake));
    assert.equal(a.status, 'pending'); assert.equal(a.provider_id, 'payment-123');
    const b = await createTestPayment(f.db, f.id, 'first', otherId, settings(fake));
    assert.equal(b.id, a.id); assert.equal(posts, 1); assert.deepEqual(keys, [requestId]);
  } finally { f.close(); }
});

test('renewal uses the fixed 3000-ruble tariff', async () => {
  const f = fixture();
  const fake: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body));
    assert.deepEqual(body.amount, { value: '3000.00', currency: 'RUB' });
    return Response.json({ ...payment('pending', '3000.00'), metadata: { customer_id: String(f.id), request_id: requestId, purpose: 'renewal' } });
  };
  try { const result = await createTestPayment(f.db, f.id, 'renewal', requestId, settings(fake)); assert.equal(result.amount_rub, 3000); }
  finally { f.close(); }
});

test('ambiguous errors retry with the same idempotency key and stop after the safe window', async () => {
  const f = fixture(); const keys: string[] = []; let posts = 0;
  const fake: typeof fetch = async (input, init) => {
    keys.push(new Headers(init?.headers).get('Idempotence-Key') ?? '');
    if (++posts === 1) throw new Error('timeout');
    return Response.json(payment());
  };
  try {
    await assert.rejects(createTestPayment(f.db, f.id, 'first', requestId, settings(fake), 100000), /provider_unavailable/);
    assert.equal(f.db.payments(f.id)[0].status, 'unknown');
    const result = await createTestPayment(f.db, f.id, 'first', otherId, settings(fake), 100001);
    assert.equal(result.status, 'pending'); assert.deepEqual(keys, [requestId, requestId]);
    const g = fixture();
    try { g.db.startPayment(g.id, 'first', requestId, 100000); await assert.rejects(createTestPayment(g.db, g.id, 'first', requestId, settings(fake), 100000 + 23 * 3600000), /manual_reconciliation/); } finally { g.close(); }
  } finally { f.close(); }
});

test('provider response must match test flag, amount, ownership and safe confirmation domain', async () => {
  for (const bad of [ { ...payment(), test: false }, payment('pending', '3000.00'), { ...payment(), metadata: { customer_id: '9', request_id: requestId, purpose: 'first' } }, { ...payment(), confirmation: { confirmation_url: 'https://evil.example/' } } ]) {
    const f = fixture();
    const fake: typeof fetch = async () => Response.json(bad);
    try { await assert.rejects(createTestPayment(f.db, f.id, 'first', requestId, settings(fake)), /provider_invalid/); assert.equal(f.db.payments(f.id)[0].status, 'unknown'); } finally { f.close(); }
  }
});

test('refresh checks provider before marking success and never starts a subscription', async () => {
  const f = fixture(); let status = 'pending';
  const fake: typeof fetch = async () => Response.json(payment(status));
  try {
    const initial = await createTestPayment(f.db, f.id, 'first', requestId, settings(fake));
    status = 'succeeded';
    const result = await refreshTestPayment(f.db, f.id, initial.id, settings(fake));
    assert.equal(result.status, 'succeeded');
    assert.equal(f.db.get(f.id)?.period_start, '');
    status = 'pending'; await assert.rejects(refreshTestPayment(f.db, f.id, initial.id, settings(fake)), /invalid/);
  } finally { f.close(); }
});
